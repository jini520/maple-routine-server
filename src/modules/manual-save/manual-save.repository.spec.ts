import { randomUUID } from 'node:crypto'

import { Logger } from '@nestjs/common'

import { sha256Hex } from '../../common/hash'
import { accountSettings, bossDrops, bossProfitEntries } from '../../database/schema'
import {
  describeDb,
  insertNexonAccount,
  insertRecordReferences,
  openTestDb,
  type RecordReferences,
  type TestDb,
} from '../../database/test-db'
import type { IdentityContext } from '../identity/identity.guard'
import type { SyncTableName } from '../sync/sync.dto'
import { lockOwners } from '../users/owner-locks'
import { ManualSaveRepository } from './manual-save.repository'

const M_ME = sha256Hex('m-me')
const M_SUB = sha256Hex('m-sub')
const M_OTHER = sha256Hex('m-other')
const O_ME = sha256Hex('o-me')
const O_SUB = sha256Hex('o-sub')

const BOSS_TABLES: readonly SyncTableName[] = ['bossProfitEntries', 'bossDrops']

describeDb('ManualSaveRepository', () => {
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let repo: ManualSaveRepository
  let ref: RecordReferences
  let me: IdentityContext

  /** 처치한 수익 건. 기본은 내 캐릭터가 이번 주 루시드 하드를 잡은 줄이다. */
  const entry = (over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    mapleId: M_ME,
    ocid: O_ME,
    bossDifficultyId: ref.hard,
    periodCode: 'W202647',
    worldId: ref.worldId,
    crystalPriceMeso: 300,
    crystalReceivedMeso: 150,
    splitType: 'even',
    partySize: 2,
    splitShareMillipercent: null,
    splitFeePercent: null,
    splitFeeFollowsMvpGrade: false,
    clearedDate: '2026-11-20',
    clearRecordedBy: 'auto',
    ...over,
  })
  /** 가격을 적은 드롭 */
  const drop = (profitEntryId: string, over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    profitEntryId,
    itemId: ref.itemId,
    category: 'equipment',
    priceStatus: 'entered',
    salePriceMeso: 1_000,
    saleReceivedMeso: 500,
    pricedAt: '2026-11-20T03:00:00Z',
    saleFeePercent: null,
    saleFeeFollowsMvpGrade: false,
    splitType: 'even',
    partySize: 2,
    splitShareMillipercent: null,
    splitFeePercent: null,
    splitFeeFollowsMvpGrade: false,
    ...over,
  })
  const upsert = (table: string, row: object) => ({ table, action: 'upsert', row })
  const remove = (table: string, row: object) => ({ table, action: 'delete', row })
  const entryIds = async () =>
    (await db.select({ id: bossProfitEntries.id }).from(bossProfitEntries)).map((row) => row.id)

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    repo = new ManualSaveRepository(db)
  })
  beforeEach(async () => {
    await truncate()
    ref = await insertRecordReferences(db)
    const mine = await insertNexonAccount(db, [M_ME, M_SUB])
    await insertNexonAccount(db, [M_OTHER])
    me = { userId: mine.userId, source: 'login', nexonAccountId: mine.nexonAccountId }
  })
  afterAll(() => close())

  it('여러 표의 기록을 한 번에 적고, 남은 줄의 id 를 보낸 차례로 돌려준다', async () => {
    const cleared = entry()
    const dropped = drop(cleared.id)

    const outcome = await repo.save(
      me,
      [upsert('bossProfitEntries', cleared), upsert('bossDrops', dropped)],
      BOSS_TABLES,
    )

    expect(outcome).toEqual({
      ok: true,
      results: [
        { recordId: cleared.id, id: cleared.id },
        { recordId: dropped.id, id: dropped.id },
      ],
    })
    expect(await entryIds()).toEqual([cleared.id])
    expect(await db.select({ id: bossDrops.id }).from(bossDrops)).toEqual([{ id: dropped.id }])
  })

  // 드롭 저장이 수익 건만 남기고 드롭을 잃으면 기기는 저장에 실패했다고 알렸는데 서버에는 반만 남는다.
  it('뒤 기록이 거절되면 앞 기록도 적지 않고, 거절된 기록과 코드를 돌려준다', async () => {
    const existing = entry({ ocid: O_SUB, mapleId: M_SUB })
    await repo.save(me, [upsert('bossProfitEntries', existing)], BOSS_TABLES)
    const fresh = entry()
    const conflicting = entry({ ocid: O_SUB, mapleId: M_SUB, crystalReceivedMeso: 1 })

    const outcome = await repo.save(
      me,
      [upsert('bossProfitEntries', fresh), upsert('bossProfitEntries', conflicting)],
      BOSS_TABLES,
    )

    expect(outcome).toMatchObject({
      ok: false,
      kind: 'rejected',
      recordId: conflicting.id,
      code: 'duplicate_record',
    })
    expect(await entryIds()).toEqual([existing.id])
  })

  // 넥슨이 준 처치를 다른 기기가 먼저 올렸으면 이 기기의 수익 건은 그 줄로 합쳐진다. 드롭이 보낸 id 를 그대로 가리키면 가리키는
  // 줄이 없어 저장 전체가 거절된다.
  it('앞 기록이 먼저 있던 줄로 합쳐지면, 뒤 기록이 가리키는 id 를 남은 줄의 id 로 바꿔 적는다', async () => {
    const first = entry()
    await repo.save(me, [upsert('bossProfitEntries', first)], BOSS_TABLES)
    const same = entry()
    const dropped = drop(same.id)

    const outcome = await repo.save(
      me,
      [upsert('bossProfitEntries', same), upsert('bossDrops', dropped)],
      BOSS_TABLES,
    )

    expect(outcome).toEqual({
      ok: true,
      results: [
        { recordId: same.id, id: first.id },
        { recordId: dropped.id, id: dropped.id },
      ],
    })
    expect(await entryIds()).toEqual([first.id])
    expect(
      await db.select({ id: bossDrops.id, entry: bossDrops.profitEntryId }).from(bossDrops),
    ).toEqual([{ id: dropped.id, entry: first.id }])
  })

  // 기기는 답을 못 받으면 같은 요청을 한 번 더 보낸다. 첫 요청이 들어가 있었어도 같은 답이 와야 저장된 것으로 마친다.
  it('같은 요청을 다시 받아도 같은 답을 하고 줄이 늘지 않는다', async () => {
    const cleared = entry()
    const records = [
      upsert('bossProfitEntries', cleared),
      upsert('bossDrops', drop(cleared.id)),
      upsert('accountSettings', { dataStartDate: '2026-11-24' }),
    ]
    const tables: SyncTableName[] = [...BOSS_TABLES, 'accountSettings']

    const first = await repo.save(me, records, tables)
    const again = await repo.save(me, records, tables)

    expect(first.ok).toBe(true)
    expect(again).toEqual(first)
    expect(await entryIds()).toEqual([cleared.id])
    expect(await db.select({ id: bossDrops.id }).from(bossDrops)).toHaveLength(1)
    expect(await db.select({ id: accountSettings.id }).from(accountSettings)).toHaveLength(1)
  })

  // 다시 보낸 요청이 같은 답을 받지 못하는 경우다. 앞 요청이 적은 처치 전 수익 건을 서버가 드롭을 모으며 곧바로 지웠다. 기기는 닫고
  // 받아서 서버에 남은 것을 본다. 지운 줄을 받아 주면 기기에만 남는 수익 건이 생긴다.
  it('처치한 수익 건이 있는 묶음에 처치 전 수익 건과 드롭을 적은 요청을 다시 받으면 지운 기록으로 거절하고, 앞 요청이 적은 드롭은 남는다', async () => {
    const cleared = entry()
    await repo.save(me, [upsert('bossProfitEntries', cleared)], BOSS_TABLES)
    const before = entry({
      bossDifficultyId: ref.normal,
      crystalPriceMeso: null,
      crystalReceivedMeso: null,
      splitType: null,
      partySize: null,
      clearedDate: null,
      clearRecordedBy: null,
      splitFeeFollowsMvpGrade: true,
    })
    const dropped = drop(before.id)
    const records = [upsert('bossProfitEntries', before), upsert('bossDrops', dropped)]

    const first = await repo.save(me, records, BOSS_TABLES)
    const again = await repo.save(me, records, BOSS_TABLES)

    expect(first.ok).toBe(true)
    expect(again).toEqual(
      expect.objectContaining({ ok: false, kind: 'rejected', code: 'record_deleted' }),
    )
    expect(
      await db
        .select({
          id: bossDrops.id,
          entry: bossDrops.profitEntryId,
          deletedAt: bossDrops.deletedAt,
        })
        .from(bossDrops),
    ).toEqual([{ id: dropped.id, entry: cleared.id, deletedAt: null }])
  })

  it('지우기도 같은 요청에서 함께 적는다', async () => {
    const cleared = entry()
    const dropped = drop(cleared.id)
    await repo.save(
      me,
      [upsert('bossProfitEntries', cleared), upsert('bossDrops', dropped)],
      BOSS_TABLES,
    )

    const outcome = await repo.save(
      me,
      [remove('bossDrops', { id: dropped.id }), remove('bossProfitEntries', { id: cleared.id })],
      BOSS_TABLES,
    )

    expect(outcome).toEqual({
      ok: true,
      results: [
        { recordId: dropped.id, id: dropped.id },
        { recordId: cleared.id, id: cleared.id },
      ],
    })
    const [left] = await db
      .select({ deletedAt: bossProfitEntries.deletedAt })
      .from(bossProfitEntries)
    expect(left?.deletedAt).not.toBeNull()
  })

  // 기기는 표의 차례대로 실어서 직접 완료 취소가 수익 건 지우기를 드롭 지우기보다 먼저 보낸다. 수익 건을 지우면 그 드롭이
  // 함께 지워지고, 뒤에 온 드롭 지우기는 이미 지운 줄을 만난다.
  it('수익 건 지우기가 그 드롭의 지우기보다 먼저 와도 둘 다 받는다', async () => {
    const cleared = entry()
    const dropped = drop(cleared.id)
    await repo.save(
      me,
      [upsert('bossProfitEntries', cleared), upsert('bossDrops', dropped)],
      BOSS_TABLES,
    )

    const outcome = await repo.save(
      me,
      [remove('bossProfitEntries', { id: cleared.id }), remove('bossDrops', { id: dropped.id })],
      BOSS_TABLES,
    )

    expect(outcome.ok).toBe(true)
    const [left] = await db.select({ deletedAt: bossDrops.deletedAt }).from(bossDrops)
    expect(left?.deletedAt).not.toBeNull()
  })

  it('그 경로가 받지 않는 표의 기록이 있으면 아무것도 적지 않는다', async () => {
    const cleared = entry()

    const outcome = await repo.save(
      me,
      [
        upsert('bossProfitEntries', cleared),
        upsert('accountSettings', { dataStartDate: '2026-11-24' }),
      ],
      BOSS_TABLES,
    )

    expect(outcome).toMatchObject({ ok: false, kind: 'invalid', recordId: null })
    expect('reason' in outcome ? outcome.reason : '').toContain('accountSettings')
    expect(await entryIds()).toEqual([])
  })

  it('모양이 틀린 기록이 있으면 아무것도 적지 않는다', async () => {
    const cleared = entry()
    const broken = entry({ partySize: 0 })

    const outcome = await repo.save(
      me,
      [upsert('bossProfitEntries', cleared), upsert('bossProfitEntries', broken)],
      BOSS_TABLES,
    )

    expect(outcome).toMatchObject({ ok: false, kind: 'invalid', recordId: broken.id })
    expect(await entryIds()).toEqual([])
  })

  it('남의 메이플 ID 의 기록은 maple_id_not_registered 로 거절한다', async () => {
    const theirs = entry({ mapleId: M_OTHER })

    const outcome = await repo.save(me, [upsert('bossProfitEntries', theirs)], BOSS_TABLES)

    expect(outcome).toMatchObject({
      ok: false,
      kind: 'rejected',
      code: 'maple_id_not_registered',
    })
  })

  // 저장의 거절은 409 · 400 으로 답해 요청 로그에 상태 코드만 남는다. 어느 표가 어떤 코드로 거절됐는지는 여기서 남긴다.
  it('거절하거나 받지 않은 저장은 그 기록의 표 · 코드 · 사유를 로그에 남기고, 받은 저장과 시간 한도를 넘긴 저장은 남기지 않는다', async () => {
    const logged = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    try {
      const existing = entry()
      await repo.save(me, [upsert('bossProfitEntries', existing)], BOSS_TABLES)
      await repo.save(
        me,
        [upsert('bossProfitEntries', entry({ ocid: O_SUB, mapleId: M_SUB }))],
        BOSS_TABLES,
        Date.now() - 1,
      )
      expect(logged).not.toHaveBeenCalled()

      await repo.save(
        me,
        [
          upsert('bossProfitEntries', entry({ ocid: O_SUB, mapleId: M_SUB })),
          upsert('bossProfitEntries', { ...existing, id: randomUUID(), crystalReceivedMeso: 1 }),
        ],
        BOSS_TABLES,
      )
      await repo.save(me, [upsert('accountSettings', { dataStartDate: '2026-11-24' })], BOSS_TABLES)

      expect(logged.mock.calls).toEqual([
        [
          {
            rejected: [
              {
                table: 'bossProfitEntries',
                code: 'duplicate_record',
                reason: '함께 있을 수 없는 기록이 이미 있다',
                count: 1,
              },
            ],
          },
          '저장 거절',
        ],
        [
          {
            rejected: [
              {
                table: 'accountSettings',
                code: null,
                reason: '이 경로가 받지 않는 표다',
                count: 1,
              },
            ],
          },
          '저장 거절',
        ],
      ])
    } finally {
      logged.mockRestore()
    }
  })

  // 기록마다 따로 잠그면 두 저장이 서로가 쥔 주인을 기다려 Postgres 가 하나를 끊는다. 한 번에 정렬해 잠가야 둘 다 끝난다.
  it('주인이 다른 기록을 서로 반대 차례로 실은 두 저장이 함께 와도 둘 다 받는다', async () => {
    for (let round = 0; round < 5; round += 1) {
      const period = `W2026${String(10 + round)}`
      const mine = () => entry({ periodCode: period })
      const subs = () => entry({ periodCode: period, mapleId: M_SUB, ocid: O_SUB })
      const [a, b, c, d] = [mine(), subs(), subs(), mine()]

      const outcomes = await Promise.all([
        repo.save(
          me,
          [upsert('bossProfitEntries', a), upsert('bossProfitEntries', b)],
          BOSS_TABLES,
        ),
        repo.save(
          me,
          [upsert('bossProfitEntries', c), upsert('bossProfitEntries', d)],
          BOSS_TABLES,
        ),
      ])

      expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true])
    }
  })

  // 기기는 10초를 기다리고 실패로 알린다. 그 뒤에 서버가 적으면 실패라고 알린 기록이 나타난다.
  describe('시간 한도', () => {
    it('자리를 기다리느라 한도를 이미 넘긴 저장은 적지 않고 넘겼다고 답한다', async () => {
      const outcome = await repo.save(
        me,
        [upsert('bossProfitEntries', entry())],
        BOSS_TABLES,
        Date.now() - 1,
      )

      expect(outcome).toEqual({ ok: false, kind: 'overdue' })
      expect(await entryIds()).toEqual([])
    })

    it('다른 쓰기가 쥔 주인을 기다리다 한도를 넘기면 아무것도 적지 않고 넘겼다고 답하며, 그 뒤의 저장은 받는다', async () => {
      let letGo: () => void = () => undefined
      let held: () => void = () => undefined
      const holding = new Promise<void>((resolve) => (held = resolve))
      const other = db.transaction(async (tx) => {
        await lockOwners(tx, [{ type: 'maple_id', hash: M_ME }], 'write')
        held()
        await new Promise<void>((resolve) => (letGo = resolve))
      })
      await holding
      const cleared = entry()

      const outcome = await repo.save(
        me,
        [upsert('bossProfitEntries', cleared)],
        BOSS_TABLES,
        Date.now() + 300,
      )
      letGo()
      await other

      expect(outcome).toEqual({ ok: false, kind: 'overdue' })
      expect(await entryIds()).toEqual([])
      expect((await repo.save(me, [upsert('bossProfitEntries', cleared)], BOSS_TABLES)).ok).toBe(
        true,
      )
    })
  })
})
