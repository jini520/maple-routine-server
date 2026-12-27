import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import { sha256 } from '../../common/hash'
import * as schema from '../../database/schema'
import { nexonAccounts, nexonSessions, users } from '../../database/schema'
import { describeDb, openTestDb, TEST_DATABASE_URL, type TestDb } from '../../database/test-db'
import { SESSION_IDENTITY_TTL_MS, SessionsRepository } from './sessions.repository'

describeDb('SessionsRepository', () => {
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let repo: SessionsRepository
  let userId: string
  let nexonAccountId: string
  let pool: Pool
  let queries: string[]

  const future = () => new Date(Date.now() + 60_000)

  function input(hash = 's') {
    return {
      hash: sha256(hash),
      userId,
      platform: 'ios' as const,
      sealedAccessToken: Buffer.from('a'),
      accessExpiresAt: future(),
      sealedRefreshToken: Buffer.from('r'),
      refreshExpiresAt: future(),
    }
  }
  /** 저장소가 보낸 질의 가운데 세션 표를 읽은 수 */
  const reads = () => queries.filter((query) => query.startsWith('select')).length
  /** 저장소가 보는 시각을 ms 만큼 뒤로 옮긴다. DB 연결의 타이머는 그대로 둔다. */
  const pass = (ms: number) => {
    const now = Date.now()
    jest.spyOn(Date, 'now').mockReturnValue(now + ms)
  }
  const lastUsedAt = async (id: string) =>
    (await db.select().from(nexonSessions).where(eq(nexonSessions.id, id)))[0].lastUsedAt

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    pool = new Pool({ connectionString: TEST_DATABASE_URL })
  })
  beforeEach(async () => {
    await truncate()
    queries = []
    // 담아 둔 신원이 테스트 사이에 남지 않게 저장소를 새로 만든다.
    repo = new SessionsRepository(
      drizzle(pool, { schema, logger: { logQuery: (query) => queries.push(query) } }),
    )
    const [user] = await db.insert(users).values({}).returning({ id: users.id })
    userId = user.id
    const [account] = await db
      .insert(nexonAccounts)
      .values({ userId, uidHash: 'uid-1', referralCode: 'AAAA-BBBB-CCCC' })
      .returning({ id: nexonAccounts.id })
    nexonAccountId = account.id
  })
  afterEach(() => jest.restoreAllMocks())
  afterAll(async () => {
    await pool.end()
    await close()
  })

  it('세션으로 찾은 신원은 세션 줄과 그 사람의 로그인 계정 줄 · 삭제 예약 시각이고, 모르는 hash 는 null 이다', async () => {
    const { id } = await repo.create(input())

    expect(await repo.findIdentity(sha256('s'))).toEqual({
      id,
      userId,
      platform: 'ios',
      nexonAccountId,
      deletionRequestedAt: null,
    })
    expect(await repo.findIdentity(sha256('nope'))).toBeNull()
  })

  // 로그인 없이 쓰던 계정 줄은 uid 가 없다. 세션은 로그인 계정 줄로만 적는다.
  it('그 사람에게 로그인 계정 줄이 없으면 신원의 넥슨 계정이 비어 있다', async () => {
    await db.update(nexonAccounts).set({ uidHash: null, referralCode: null })
    await repo.create(input())

    expect((await repo.findIdentity(sha256('s')))?.nexonAccountId).toBeNull()
  })

  // 로그인한 요청마다 신원을 찾느라 DB 를 네 번 오갔다. 앱을 켤 때 한 대가 보내는 요청 열여섯 건이 같은 세션이다.
  it('60초 안의 같은 세션은 DB 를 한 번만 읽고, 함께 처음 온 요청도 한 번만 읽으며, 60초가 지나면 다시 읽는다', async () => {
    await repo.create(input())
    queries = []

    await Promise.all([repo.findIdentity(sha256('s')), repo.findIdentity(sha256('s'))])
    pass(SESSION_IDENTITY_TTL_MS - 1)
    await repo.findIdentity(sha256('s'))
    expect(queries).toHaveLength(1)

    pass(1)
    await repo.findIdentity(sha256('s'))
    expect(reads()).toBe(2)
  })

  // 모르는 값을 담으면 지어낸 값을 계속 보내 서버 메모리를 채울 수 있다.
  it('모르는 세션은 담지 않아 물을 때마다 DB 를 읽는다', async () => {
    await repo.findIdentity(sha256('nope'))
    await repo.findIdentity(sha256('nope'))

    expect(reads()).toBe(2)
  })

  // 담아 두면 예약을 취소한 뒤에도 60초 동안 쓰기가 403 이다.
  it('삭제를 예약한 사람의 세션은 담지 않아, 취소하면 다음 요청부터 예약이 없다', async () => {
    await repo.create(input())
    await db.update(users).set({ deletionRequestedAt: new Date('2026-12-01T00:00:00Z') })
    expect((await repo.findIdentity(sha256('s')))?.deletionRequestedAt).toEqual(
      new Date('2026-12-01T00:00:00Z'),
    )

    await db.update(users).set({ deletionRequestedAt: null })

    expect((await repo.findIdentity(sha256('s')))?.deletionRequestedAt).toBeNull()
  })

  it('updateTokens 는 토큰과 만료 시각을 갈아 끼운다', async () => {
    const { id } = await repo.create(input())
    const later = new Date(Date.now() + 3_600_000)

    await repo.updateTokens(id, {
      sealedAccessToken: Buffer.from('a2'),
      accessExpiresAt: later,
      sealedRefreshToken: Buffer.from('r2'),
      refreshExpiresAt: later,
    })

    const row = await repo.findById(id)
    expect(row?.sealedAccessToken.toString()).toBe('a2')
    expect(row?.sealedRefreshToken.toString()).toBe('r2')
    expect(row?.accessExpiresAt.getTime()).toBe(later.getTime())
  })

  // 요청마다 고치면 요청마다 쓰기와 커밋이 하나씩 늘어난다. 이 시각은 오래 쓰지 않은 세션을 가려내는 데만 쓴다.
  it('세션을 마지막으로 쓴 시각은 신원을 DB 에서 읽을 때 10분이 지났으면 고치고, 그 안이면 두며, 모르는 세션에는 아무것도 고치지 않는다', async () => {
    const { id } = await repo.create(input())
    const ago = (minutes: number) =>
      db
        .update(nexonSessions)
        .set({ lastUsedAt: sql`now() - make_interval(mins => ${minutes})` })
        .where(eq(nexonSessions.id, id))

    await ago(9)
    const recent = await lastUsedAt(id)
    await repo.findIdentity(sha256('s'))
    expect(await lastUsedAt(id)).toEqual(recent)

    await ago(11)
    pass(SESSION_IDENTITY_TTL_MS)
    queries = []
    await repo.findIdentity(sha256('s'))
    expect(Date.now() - SESSION_IDENTITY_TTL_MS - (await lastUsedAt(id)).getTime()).toBeLessThan(
      5_000,
    )

    queries = []
    await repo.findIdentity(sha256('nope'))
    expect(queries.filter((query) => query.startsWith('update'))).toEqual([])
  })

  // 지운 세션이 담아 둔 신원으로 60초 더 지나가면 로그아웃한 기기와 탈퇴를 예약한 사람의 요청이 받아들여진다.
  it('세션을 지우면 담아 둔 신원도 지워, 로그아웃 · 계정 삭제 예약 · 토큰 거절 · 세션 정리 뒤의 요청은 모르는 세션이다', async () => {
    const [other] = await db.insert(users).values({}).returning({ id: users.id })
    const { id: byId } = await repo.create(input('by-id'))
    await repo.create(input('by-hash'))
    await repo.create({ ...input('by-user'), userId: other.id })
    await repo.create({ ...input('expired'), refreshExpiresAt: new Date(Date.now() + 1_000) })
    await repo.create(input('kept'))
    const all = ['by-id', 'by-hash', 'by-user', 'expired', 'kept']
    for (const hash of all) expect(await repo.findIdentity(sha256(hash))).not.toBeNull()

    await repo.delete(byId)
    await repo.deleteByHash(sha256('by-hash'))
    await repo.deleteByUserId(other.id)
    await db
      .update(nexonSessions)
      .set({ refreshExpiresAt: sql`now() - interval '1 second'` })
      .where(eq(nexonSessions.hash, sha256('expired')))
    expect(await repo.deleteExpired()).toBe(1)

    queries = []
    const found = []
    for (const hash of all) found.push((await repo.findIdentity(sha256(hash))) !== null)
    expect(found).toEqual([false, false, false, false, true])
    // 남은 세션은 담아 둔 것을 그대로 쓴다.
    expect(reads()).toBe(4)
  })
})
