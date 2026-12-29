import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import * as schema from '../../database/schema'
import { describeDb, openTestDb, TEST_DATABASE_URL } from '../../database/test-db'
import { lockOwners, type RecordOwner } from './owner-locks'
import { ownerWrites } from './owner-writes'

describeDb('기록 주인의 잠금', () => {
  const queries: string[] = []
  let pool: Pool

  beforeAll(async () => {
    // 변경 번호의 순번은 마이그레이션이 만든다.
    await (await openTestDb()).close()
    pool = new Pool({ connectionString: TEST_DATABASE_URL })
  })
  afterAll(() => pool.end())

  // 받기마다 주인 수만큼 문장을 보내면 그만큼 DB 연결을 오래 쥔다. 하나로 줄이다가 주인을 빠뜨리면 받기가 쓰기 사이에서 줄을 놓친다.
  it('주인이 여럿이어도 문장 하나로 모두 잠그고, 주인이 없으면 묻지 않는다', async () => {
    const db = drizzle(pool, { schema, logger: { logQuery: (query) => queries.push(query) } })
    const owners: RecordOwner[] = [
      ...['a', 'b', 'c', 'a'].map((hash) => ({ type: 'maple_id' as const, hash })),
      { type: 'nexon_account', id: 'a' },
    ]

    const taken = await db.transaction(async (tx) => {
      queries.length = 0
      await lockOwners(tx, owners, 'read')
      const statements = queries.length
      await lockOwners(tx, [], 'read')
      const held = await tx.execute<{ mode: string; n: number }>(
        sql`SELECT mode, count(*)::int AS n FROM pg_locks
             WHERE locktype = 'advisory' AND pid = pg_backend_pid() GROUP BY mode`,
      )
      return { statements, afterEmpty: queries.length - 1, held: held.rows }
    })

    expect(taken).toEqual({ statements: 1, afterEmpty: 1, held: [{ mode: 'ShareLock', n: 4 }] })
  })

  // 올리기는 기록 한 건마다 주인을 잠근다. 번호를 따로 물으면 올리는 기록마다 DB 를 한 번 더 오간다.
  it('쓰기도 문장 하나로 모두 잠근다', async () => {
    const db = drizzle(pool, { schema, logger: { logQuery: (query) => queries.push(query) } })
    const owners: RecordOwner[] = [
      { type: 'maple_id', hash: 'a' },
      { type: 'maple_id', hash: 'b' },
      { type: 'nexon_account', id: 'a' },
    ]

    const taken = await db.transaction(async (tx) => {
      queries.length = 0
      await lockOwners(tx, owners, 'write')
      const statements = queries.length
      const held = await tx.execute<{ mode: string; n: number }>(
        sql`SELECT mode, count(*)::int AS n FROM pg_locks
             WHERE locktype = 'advisory' AND pid = pg_backend_pid() GROUP BY mode`,
      )
      return { statements, held: held.rows }
    })

    expect(taken).toEqual({ statements: 1, held: [{ mode: 'ExclusiveLock', n: 3 }] })
  })

  // 잠그기 전에 받은 번호를 적으면, 그사이에 받기를 끝낸 기기의 번호가 더 커서 이 쓰기를 바뀐 것으로 알지 못한다.
  it('쓰기는 잠금을 쥔 뒤에 받은 변경 번호를 그 주인의 것으로 적는다', async () => {
    const db = drizzle(pool, { schema })
    const owner: RecordOwner = { type: 'maple_id', hash: `waited-${Date.now()}` }
    let release = (): void => undefined
    const released = new Promise<void>((resolve) => (release = resolve))
    let reading = (): void => undefined
    const read = new Promise<void>((resolve) => (reading = resolve))
    const reader = db.transaction(async (tx) => {
      await lockOwners(tx, [owner], 'read')
      reading()
      await released
    })
    await read
    const writer = db.transaction((tx) => lockOwners(tx, [owner], 'write'))
    for (;;) {
      const waiting = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
      )
      if (waiting.rows[0]?.n === 1) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const whileWaiting = await pool.query<{ seq: string }>(
      `SELECT nextval('record_change_seq') AS seq`,
    )
    release()
    await Promise.all([reader, writer])

    expect(ownerWrites.changedAfter(owner, Number(whileWaiting.rows[0]?.seq))).toBe(true)
  })
})
