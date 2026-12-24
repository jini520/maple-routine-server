import { randomUUID } from 'node:crypto'

import { sha256Hex } from '../../common/hash'
import {
  describeDb,
  insertNexonAccount,
  insertRecordReferences,
  openTestDb,
  type RecordReferences,
  type TestDb,
} from '../../database/test-db'
import type { IdentityContext } from '../identity/identity.guard'
import { SyncPushRepository } from './push.repository'
import { SyncSummaryRepository } from './summary.repository'

const M_ME = sha256Hex('m-me')
const M_SUB = sha256Hex('m-sub')
const M_OTHER = sha256Hex('m-other')

describeDb('SyncSummaryRepository', () => {
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let summaries: SyncSummaryRepository
  let pushes: SyncPushRepository
  let ref: RecordReferences
  let me: IdentityContext
  let other: IdentityContext

  const upsert = (table: string, row: object) => ({ table, action: 'upsert', row })
  const remove = (table: string, row: object) => ({ table, action: 'delete', row })
  const push = async (identity: IdentityContext, ...records: object[]) => {
    const results = await pushes.push(identity, records)
    if (results.some((r) => !r.ok)) throw new Error(JSON.stringify(results))
  }
  const entry = (periodCode: string, over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    mapleId: M_ME,
    ocid: sha256Hex('o-me'),
    bossDifficultyId: periodCode.startsWith('M') ? ref.monthly : ref.hard,
    periodCode,
    worldId: null,
    crystalPriceMeso: 300,
    crystalReceivedMeso: 150,
    splitType: 'even',
    partySize: 2,
    splitFeeFollowsMvpGrade: false,
    clearedDate: null,
    clearRecordedBy: 'auto',
    ...over,
  })
  const notCleared = {
    crystalPriceMeso: null,
    crystalReceivedMeso: null,
    clearRecordedBy: null,
    splitFeeFollowsMvpGrade: true,
  }
  const drop = (profitEntryId: string) => ({
    id: randomUUID(),
    profitEntryId,
    itemId: ref.itemId,
    category: 'equipment',
    priceStatus: 'pending',
    saleFeeFollowsMvpGrade: false,
    splitFeeFollowsMvpGrade: false,
  })
  const total = (historyDate: string, itemName = '가') => ({
    id: randomUUID(),
    mapleId: M_ME,
    ocid: sha256Hex('o-me'),
    historyDate,
    category: 'cube_reset',
    itemName,
    attemptCount: 1,
    attemptCostMeso: 1,
    destroyDefenceCostMeso: 0,
    worldId: null,
    superiorCostMeso: null,
    fromStar: null,
    toStar: null,
    isEventWorld: false,
  })
  const spend = (date: string, over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    mapleId: M_ME,
    categoryId: ref.categoryId,
    date,
    recordedAt: `${date}T03:00:00Z`,
    items: [{ itemName: '품목', amountMeso: -1 }],
    ...over,
  })

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    summaries = new SyncSummaryRepository(db)
    pushes = new SyncPushRepository(db)
  })
  beforeEach(async () => {
    await truncate()
    ref = await insertRecordReferences(db)
    const mine = await insertNexonAccount(db, [M_ME, M_SUB])
    const theirs = await insertNexonAccount(db, [M_OTHER])
    me = { userId: mine.userId, source: 'login', nexonAccountId: mine.nexonAccountId }
    other = { userId: theirs.userId, source: 'key', nexonAccountId: theirs.nexonAccountId }
  })
  afterAll(() => close())

  // 화살표는 처치한 기록이 있는 기간으로 건너뛴다. 숨은 메이플 ID 는 기기만 알아 메이플 ID 마다 나눠 준다.
  it('메이플 ID 마다 처치한 수익 건의 기간과 월간 보스를 잡은 날을 싣고, 처치 전 줄 · 지운 줄 · 남의 줄은 뺀다', async () => {
    const gone = entry('W202645')
    await push(
      me,
      upsert('bossProfitEntries', entry('W202647')),
      upsert('bossProfitEntries', entry('W202647', { ocid: sha256Hex('o-me-2') })),
      upsert('bossProfitEntries', entry('W202646', notCleared)),
      upsert('bossProfitEntries', gone),
      remove('bossProfitEntries', { id: gone.id }),
      upsert(
        'bossProfitEntries',
        entry('M202609', { mapleId: M_SUB, ocid: sha256Hex('o-sub'), clearedDate: '2026-09-01' }),
      ),
    )
    await push(
      other,
      upsert('bossProfitEntries', entry('W202640', { mapleId: M_OTHER, ocid: sha256Hex('o-x') })),
    )

    const { periods } = await summaries.summary(me)

    expect(periods).toEqual({
      [M_ME]: { codes: ['W202647'], monthlyClearedDates: [] },
      [M_SUB]: { codes: ['M202609'], monthlyClearedDates: ['2026-09-01'] },
    })
  })

  // 기기의 `getCacheDataCounts` 와 같은 것을 센다. 데이터 삭제는 서버의 것까지 지운다.
  it('데이터 삭제가 지울 건수를 기기와 같은 기준으로 센다', async () => {
    const cleared = entry('W202647')
    const splitOnly = entry('W202646', notCleared)
    const gone = spend('2026-10-01')
    await push(
      me,
      upsert('bossProfitEntries', cleared),
      upsert('bossProfitEntries', splitOnly),
      upsert('bossDrops', drop(cleared.id)),
      ...[total('2026-10-01'), total('2026-10-01', '나'), total('2026-10-02')].map((t) =>
        upsert('enhancementTotals', t),
      ),
      ...[spend('2026-10-02'), gone].map((e) => upsert('cashbookEntries', e)),
      remove('cashbookEntries', { id: gone.id }),
      upsert('inventoryItems', {
        id: randomUUID(),
        mapleId: M_ME,
        worldId: ref.worldId,
        itemId: ref.itemId,
        cashbookItemTypeId: ref.consumableTypeId,
        addedQuantity: 1,
      }),
    )

    expect((await summaries.summary(me)).counts).toEqual({
      bossClears: 1,
      bossDrops: 1,
      cashbookEntries: 2,
      enhancementDays: 2,
    })
  })

  // 기록 시작일은 손으로 적은 기록이 숨지 않는 날까지만 고른다. 잡은 날을 모르면 그 기간의 첫날로 본다.
  it('가장 이른 가계부 기록의 날과, 드롭을 적었거나 직접 완료한 처치의 가장 이른 날을 싣는다', async () => {
    const early = entry('W202630')
    const manual = entry('W202640', { clearRecordedBy: 'manual' })
    const dropped = entry('W202641', { clearedDate: '2026-10-09' })
    await push(
      me,
      ...[early, manual, dropped].map((e) => upsert('bossProfitEntries', e)),
      upsert('bossDrops', drop(dropped.id)),
      ...['2026-10-05', '2026-09-03'].map((date) => upsert('cashbookEntries', spend(date))),
    )

    expect((await summaries.summary(me)).earliestHandEntries).toEqual({
      cashbookDate: '2026-09-03',
      bossDate: '2026-10-01',
    })
  })

  it('기록이 없으면 빈 값이다', async () => {
    expect(await summaries.summary(me)).toEqual({
      periods: {},
      counts: { bossClears: 0, bossDrops: 0, cashbookEntries: 0, enhancementDays: 0 },
      earliestHandEntries: { cashbookDate: null, bossDate: null },
    })
  })
})
