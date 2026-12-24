import { randomUUID } from 'node:crypto'

import { sha256Hex } from '../../common/hash'
import { enhancementTotals } from '../../database/schema'
import {
  describeDb,
  insertNexonAccount,
  insertRecordReferences,
  openTestDb,
  type RecordReferences,
  type TestDb,
} from '../../database/test-db'
import type { IdentityContext } from '../identity/identity.guard'
import { DeletedRowsRepository } from './deleted-rows.repository'
import { PULL_ROW_LIMIT, type PullResponse, SyncPullRepository } from './pull.repository'
import { SyncPushRepository } from './push.repository'
import { type PullBody, pullBody } from './sync.dto'

const M_ME = sha256Hex('m-me')
const O_ME = sha256Hex('o-me')

/** 이번 주 목요일. 11월 26일 주(W202648)는 12월 2일까지라 11월과 12월에 걸친다. */
const THIS_WEEK = '2026-11-26'

describeDb('SyncPullRepository 의 받는 범위', () => {
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let pulls: SyncPullRepository
  let pushes: SyncPushRepository
  let ref: RecordReferences
  let me: IdentityContext

  const upsert = (table: string, row: object) => ({ table, action: 'upsert', row })
  const remove = (table: string, row: object) => ({ table, action: 'delete', row })
  const push = async (...records: object[]) => {
    const results = await pushes.push(me, records)
    if (results.some((r) => !r.ok)) throw new Error(JSON.stringify(results))
  }
  const entry = (periodCode: string, over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    mapleId: M_ME,
    ocid: O_ME,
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
  const drop = (profitEntryId: string, over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    profitEntryId,
    itemId: ref.itemId,
    category: 'equipment',
    priceStatus: 'pending',
    saleFeeFollowsMvpGrade: false,
    splitFeeFollowsMvpGrade: false,
    ...over,
  })
  const total = (historyDate: string) => ({
    id: randomUUID(),
    mapleId: M_ME,
    ocid: O_ME,
    historyDate,
    category: 'cube_reset',
    itemName: '아케인셰이드 클로',
    attemptCount: 2,
    attemptCostMeso: 900_000,
    destroyDefenceCostMeso: 0,
    worldId: null,
    superiorCostMeso: null,
    fromStar: null,
    toStar: null,
    isEventWorld: false,
  })
  const settle = (historyDate: string) =>
    upsert('enhancementSettledDays', { mapleId: M_ME, apiType: 'cube', historyDate })
  const spend = (date: string, inventoryItemId: string | null = null) => ({
    id: randomUUID(),
    mapleId: M_ME,
    categoryId: ref.categoryId,
    date,
    recordedAt: `${date}T03:00:00Z`,
    items: [{ itemName: '품목', amountMeso: -1, inventoryItemId }],
  })
  const stock = () => ({
    id: randomUUID(),
    mapleId: M_ME,
    worldId: ref.worldId,
    itemId: ref.itemId,
    cashbookItemTypeId: ref.consumableTypeId,
    addedQuantity: 1,
  })

  const pull = (body: Partial<PullBody>) => pulls.pull(me, { cursors: { mapleIds: {} }, ...body })
  const scopeOf = (over: Partial<NonNullable<PullBody['scope']>> = {}) => ({
    base: true,
    from: THIS_WEEK,
    weeks: [],
    whole: [],
    ...over,
  })
  const idsOf = (response: PullResponse, table: keyof PullResponse['records']) =>
    (response.records[table] ?? []).map((row) => row.id as string).sort()
  const sorted = (...rows: { id: string }[]) => rows.map((row) => row.id).sort()
  const rangesOf = (response: PullResponse) =>
    (response.records.enhancementSettledDays ?? []).map((row) => [row.fromDate, row.toDate])

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    pulls = new SyncPullRepository(db, new DeletedRowsRepository(db))
    pushes = new SyncPushRepository(db)
  })
  beforeEach(async () => {
    await truncate()
    ref = await insertRecordReferences(db)
    const mine = await insertNexonAccount(db, [M_ME])
    me = { userId: mine.userId, source: 'login', nexonAccountId: mine.nexonAccountId }
  })
  afterAll(() => close())

  // 새 기기는 앱을 여는 데 쓰는 표와 이번 주의 기록만 받는다. 지난 기록은 그 페이지를 열 때 받는다.
  it('처음 받을 때는 from 의 주부터의 기록과 그 주가 걸친 달의 월간 보스만 싣고, 나누지 않는 표는 전부 싣는다', async () => {
    const now = entry('W202648')
    const next = entry('W202649')
    const before = entry('W202647')
    const november = entry('M202611')
    const december = entry('M202612')
    const october = entry('M202610')
    const totals = ['2026-11-25', '2026-11-26', '2026-12-10'].map(total)
    const days = ['2026-11-25', '2026-11-30'].map((date) => spend(date))
    await push(
      upsert('mvpGradeHistory', { id: randomUUID(), mapleId: M_ME, fromDate: '2025-01-02' }),
      upsert('accountSettings', { trackingType: 'manual' }),
      ...[now, next, before, november, december, october].map((e) =>
        upsert('bossProfitEntries', e),
      ),
      ...totals.map((t) => upsert('enhancementTotals', t)),
      ...days.map((d) => upsert('cashbookEntries', d)),
      upsert('inventoryItems', stock()),
    )

    const response = await pull({ scope: scopeOf() })

    expect(idsOf(response, 'bossProfitEntries')).toEqual(sorted(now, next, november, december))
    expect(idsOf(response, 'enhancementTotals')).toEqual(sorted(totals[1], totals[2]))
    expect(idsOf(response, 'cashbookEntries')).toEqual(sorted(days[1]))
    expect(response.records.inventoryItems).toBeUndefined()
    expect(response.records.mvpGradeHistory).toHaveLength(1)
    expect(response.records.accountSettings).toHaveLength(1)
  })

  // 범위 밖의 줄을 빼고도 번호를 끝까지 올려야 같은 줄을 받기마다 다시 훑지 않는다.
  it('범위 밖의 줄을 빼도 번호는 순번의 지금 값으로 올리고, 남은 줄 수도 범위 안만 센다', async () => {
    const now = entry('W202648')
    await push(upsert('bossProfitEntries', now), upsert('bossProfitEntries', entry('W202640')))

    const all = await pull({ count: true })
    const scoped = await pull({ scope: scopeOf(), count: true })

    expect(scoped.cursors.mapleIds).toEqual(all.cursors.mapleIds)
    expect([all.remaining, scoped.remaining]).toEqual([
      { bossProfitEntries: 2 },
      { bossProfitEntries: 1 },
    ])
  })

  // 페이지를 열 때의 채우기다. 앱을 여는 데 쓰는 표는 이미 받아 싣지 않는다.
  it('채우기는 적은 주와 그 주가 걸친 달의 기록만 싣고 나누지 않는 표와 가계부는 싣지 않는다', async () => {
    const week = entry('W202640')
    const month = entry('M202610')
    const inWeek = total('2026-10-07')
    await push(
      upsert('accountSettings', { trackingType: 'manual' }),
      upsert('mvpGradeHistory', { id: randomUUID(), mapleId: M_ME, fromDate: '2025-01-02' }),
      ...[week, month, entry('W202641'), entry('M202611'), entry('W202648')].map((e) =>
        upsert('bossProfitEntries', e),
      ),
      ...[inWeek, total('2026-10-08')].map((t) => upsert('enhancementTotals', t)),
      upsert('cashbookEntries', spend('2026-10-07')),
    )

    const response = await pull({
      scope: { base: false, from: null, weeks: ['2026-10-01'], whole: [] },
    })

    expect(Object.keys(response.records).sort()).toEqual(['bossProfitEntries', 'enhancementTotals'])
    expect(idsOf(response, 'bossProfitEntries')).toEqual(sorted(week, month))
    expect(idsOf(response, 'enhancementTotals')).toEqual([inWeek.id])
  })

  // 구간을 통째로 실으면 받지 않은 주의 날까지 굳은 날이 되어, 기기가 그 날의 합계를 비운 채 다시 받지 않는다.
  it('굳은 날 구간은 범위의 주로 자른다', async () => {
    await push(
      ...['2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-15'].map(settle),
    )

    const response = await pull({
      scope: { base: false, from: null, weeks: ['2026-10-01', '2026-10-15'], whole: [] },
    })

    expect(rangesOf(response)).toEqual([
      ['2026-10-06', '2026-10-07'],
      ['2026-10-15', '2026-10-15'],
    ])
  })

  // 지운 드롭의 수익 건을 빼면 드롭을 지운 뒤 그 수익 건의 바뀐 값이 드롭을 다 받은 기기에 오지 않는다.
  it('드롭 묶음은 주와 상관없이 드롭 전부와, 지운 드롭까지 드롭이 있던 수익 건을 싣는다', async () => {
    const withDrop = entry('W202640')
    const withGone = entry('W202641')
    const kept = drop(withDrop.id)
    const gone = drop(withGone.id)
    await push(
      ...[withDrop, withGone, entry('W202642')].map((e) => upsert('bossProfitEntries', e)),
      upsert('bossDrops', kept),
      upsert('bossDrops', gone),
      remove('bossDrops', { id: gone.id }),
    )

    const response = await pull({
      scope: { base: false, from: null, weeks: [], whole: ['drops'] },
    })

    expect(idsOf(response, 'bossDrops')).toEqual([kept.id])
    expect(idsOf(response, 'bossProfitEntries')).toEqual(sorted(withDrop, withGone))
  })

  // 드롭을 다 받은 기기에 받지 않은 주의 드롭이 새로 생기면, 앞 번호의 수익 건은 이 기기에 없다.
  it('실은 드롭이 가리키는 수익 건은 번호가 앞에 있어도 함께 싣는다', async () => {
    const old = entry('W202640')
    await push(upsert('bossProfitEntries', old))
    const { cursors } = await pull({ scope: scopeOf({ whole: ['drops'] }) })
    const late = drop(old.id)
    await push(upsert('bossDrops', late))

    const response = await pull({ cursors, scope: scopeOf({ whole: ['drops'] }) })

    expect(idsOf(response, 'bossDrops')).toEqual([late.id])
    expect(idsOf(response, 'bossProfitEntries')).toEqual([old.id])
  })

  // 옮긴 뒤에는 그 수익 건을 가리키는 드롭이 없다. 지운 표시를 안 실으면 옛 수익 건이 기기에 남는다.
  it('드롭이 다른 수익 건으로 옮겨져 지워진 수익 건은 범위 밖이어도 지운 표시를 싣는다', async () => {
    const before = entry('W202640', {
      bossDifficultyId: ref.normal,
      crystalPriceMeso: null,
      crystalReceivedMeso: null,
      clearRecordedBy: null,
      splitType: null,
      partySize: null,
      splitFeeFollowsMvpGrade: true,
    })
    const moved = drop(before.id)
    await push(upsert('bossProfitEntries', before), upsert('bossDrops', moved))
    const first = await pull({ scope: scopeOf({ whole: ['drops'] }) })
    expect(idsOf(first, 'bossProfitEntries')).toEqual([before.id])
    const cleared = entry('W202640', { clearRecordedBy: 'manual' })
    await push(upsert('bossProfitEntries', cleared))

    const response = await pull({ cursors: first.cursors, scope: scopeOf({ whole: ['drops'] }) })

    const deletedOf = (response.records.bossProfitEntries ?? []).map((row) => [
      row.id,
      row.deletedAt !== null,
    ])
    expect(new Map(deletedOf as [string, boolean][])).toEqual(
      new Map([
        [before.id, true],
        [cleared.id, false],
      ]),
    )
  })

  // 다른 기기가 이번 주의 기록을 지난달로 옮겼을 때 범위 밖이라고 빼면 이 기기에는 이번 주의 옛 기록이 남는다.
  it('가계부 묶음은 번호가 있으면 날짜와 상관없이 싣고, 품목이 가리키는 인벤토리 줄은 번호가 앞에 있어도 싣는다', async () => {
    const item = stock()
    const moved = spend('2026-11-27')
    await push(upsert('inventoryItems', item), upsert('cashbookEntries', moved))
    const first = await pull({ scope: scopeOf() })
    await push(
      upsert('cashbookEntries', { ...moved, ...spend('2026-10-05', item.id), id: moved.id }),
    )

    const response = await pull({ cursors: first.cursors, scope: scopeOf() })

    expect(first.records.inventoryItems).toBeUndefined()
    expect(response.records.cashbookEntries?.map((row) => [row.id, row.date])).toEqual([
      [moved.id, '2026-10-05'],
    ])
    expect(idsOf(response, 'inventoryItems')).toEqual([item.id])
  })

  it('가계부 묶음을 다 받는 채우기는 가계부 기록 · 인벤토리 · 기억한 레벨만 싣는다', async () => {
    const days = ['2025-03-01', '2026-11-27'].map((date) => spend(date))
    const item = stock()
    await push(
      ...days.map((d) => upsert('cashbookEntries', d)),
      upsert('inventoryItems', item),
      upsert('bossProfitEntries', entry('W202648')),
      upsert('enhancementTotals', total('2026-11-27')),
    )

    const response = await pull({
      scope: { base: false, from: null, weeks: [], whole: ['cashbook'] },
    })

    expect(Object.keys(response.records).sort()).toEqual(['cashbookEntries', 'inventoryItems'])
    expect(idsOf(response, 'cashbookEntries')).toEqual(sorted(...days))
    expect(idsOf(response, 'inventoryItems')).toEqual([item.id])
  })

  // 이어 받는 번호는 0 이 아니다. 평소의 받기처럼 다루면 그 번호 뒤의 가계부 기록이 전부 실린다.
  it('상한을 넘은 채우기를 응답의 번호로 이어 받아도 범위가 같다', async () => {
    await push(upsert('enhancementTotals', total('2026-10-02')))
    const [stored] = await db.select().from(enhancementTotals)
    await db.insert(enhancementTotals).values(
      Array.from({ length: PULL_ROW_LIMIT }, (_, n) => ({
        ...stored,
        id: randomUUID(),
        itemName: `장비 ${n}`,
        changeSeq: undefined,
      })),
    )
    await push(upsert('cashbookEntries', spend('2026-10-02')))
    const scope: PullBody['scope'] = {
      base: false,
      from: null,
      weeks: ['2026-10-01'],
      whole: [],
    }

    const first = await pull({ scope })
    const rest = await pull({ cursors: first.cursors, scope })

    expect([first.hasMore, first.records.enhancementTotals?.length]).toEqual([true, PULL_ROW_LIMIT])
    expect([rest.hasMore, rest.records]).toEqual([
      false,
      { enhancementTotals: [expect.objectContaining({ itemName: `장비 ${PULL_ROW_LIMIT - 1}` })] },
    ])
  })
})

describe('받기 몸의 scope', () => {
  // 1.1.0+6 까지의 앱은 scope 를 보내지 않고 전부 받는다.
  it('scope 가 없는 몸을 받고, 목요일이 아닌 주는 거절한다', () => {
    const scope = { base: true, from: THIS_WEEK, weeks: ['2026-10-01'], whole: ['cashbook'] }

    expect(pullBody.parse({}).scope).toBeUndefined()
    expect(pullBody.parse({ scope }).scope).toEqual(scope)
    expect(pullBody.safeParse({ scope: { ...scope, weeks: ['2026-10-02'] } }).success).toBe(false)
    expect(pullBody.safeParse({ scope: { ...scope, from: '2026-11-27' } }).success).toBe(false)
  })
})
