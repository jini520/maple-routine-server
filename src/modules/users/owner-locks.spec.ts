import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import * as schema from '../../database/schema'
import { describeDb, TEST_DATABASE_URL } from '../../database/test-db'
import { lockOwners, type RecordOwner } from './owner-locks'

describeDb('기록 주인의 잠금', () => {
  const queries: string[] = []
  let pool: Pool

  beforeAll(() => {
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
})
