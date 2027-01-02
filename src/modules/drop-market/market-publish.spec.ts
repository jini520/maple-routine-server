import { randomUUID } from 'node:crypto'

import { eq, type AnyColumn } from 'drizzle-orm'

import {
  dropSalePrices,
  items,
  marketJudgements,
  marketReferencePrices,
  marketResponses,
  maspiBasketItems,
  maspiDailyCloses,
  ringLevelItems,
  tradeGroups,
  users,
  worlds,
} from '../../database/schema'
import {
  describeDb,
  itemGroupId,
  openTestDb,
  saleItemId,
  type TestDb,
} from '../../database/test-db'
import { shiftDay } from './daily-reference'
import { MarketDailyRepository } from './market-daily.repository'
import { MarketPublishService } from './market-publish.service'

const EOK = 100_000_000

describeDb('MarketPublishService', () => {
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let repo: MarketDailyRepository
  let service: MarketPublishService
  const item: Record<string, string> = {}
  const world: Record<string, string> = {}
  const person: Record<string, string> = {}
  let generalGroup: string

  async function trade(
    who: string,
    day: string,
    priceMeso: number,
    over: { itemKey?: string; world?: string; ringLevel?: number | null } = {},
  ) {
    await db.insert(dropSalePrices).values({
      id: randomUUID(),
      userId: person[who],
      itemId: await saleItemId(
        db,
        item[over.itemKey ?? 'ring'],
        over.ringLevel === undefined ? 4 : over.ringLevel,
      ),
      salePriceMeso: priceMeso,
      worldId: world[over.world ?? 'scania'],
      pricedAt: new Date(`${day}T12:00:00+09:00`),
    })
  }

  /** from ~ to 날마다 세 사람이 같은 값에 판다. 기준 기간에는 두 사람이 더 판다. */
  async function steadyMarket(
    from: string,
    to: string,
    price: number,
    over: { itemKey?: string; world?: string; ringLevel?: number | null } = {},
  ) {
    for (let d = from; d <= to; d = shiftDay(d, 1)) {
      for (const who of ['a', 'b', 'c']) await trade(who, d, price, over)
      if (d <= '2026-10-28') for (const who of ['d', 'e']) await trade(who, d, price, over)
    }
  }

  /** from ~ to 날마다 다섯 사람이 같은 값에 판다. 이 기간이 기준 기간이면 바스켓에 든다. */
  async function fullMarket(from: string, to: string, price: number, itemKey = 'ring') {
    const over = itemKey === 'ring' ? {} : { itemKey, ringLevel: null }
    for (let d = from; d <= to; d = shiftDay(d, 1)) {
      for (const who of ['a', 'b', 'c', 'd', 'e']) await trade(who, d, price, over)
    }
  }

  async function closeOf(day: string): Promise<number | undefined> {
    return (await repo.maspiBetween(day, day))[0]?.close
  }

  /** 바스켓 줄 전부. 달 · 아이템 차례다. */
  async function basketRows() {
    return db
      .select()
      .from(maspiBasketItems)
      .orderBy(maspiBasketItems.month, maspiBasketItems.basePriceMeso)
  }

  /** from ~ to 날마다 여덟 사람이 기준가 둘레에 판다. 7일 표가 8개라 범위가 선다. */
  async function crowdMarket(from: string, to: string, price: number) {
    const spread = [0.99, 0.995, 1, 1, 1, 1.005, 1.01, 1.02]
    for (let d = from; d <= to; d = shiftDay(d, 1)) {
      for (const [i, who] of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].entries())
        await trade(who, d, Math.round(price * spread[i]))
    }
  }

  /** 연마석이 12/17 앞에는 스카니아에서 8억, 그 뒤로는 일반 월드 둘을 합쳐 세 사람이 5억에 팔린다. */
  async function whetstoneMarket() {
    const whetstone = { itemKey: 'whetstone', ringLevel: null }
    await steadyMarket('2026-12-14', '2026-12-16', 8 * EOK, whetstone)
    for (const day of ['2026-12-17', '2026-12-18']) {
      await trade('a', day, 5 * EOK, whetstone)
      for (const who of ['b', 'c']) await trade(who, day, 5 * EOK, { ...whetstone, world: 'bera' })
    }
  }

  /** 선택 상자가 12/17 앞의 엿새는 30억, 그 뒤로는 18억에 팔린다. */
  async function boxMarket() {
    const box = { itemKey: 'mitra_rage_selection_box', ringLevel: null }
    await steadyMarket('2026-12-11', '2026-12-16', 30 * EOK, box)
    await steadyMarket('2026-12-17', '2026-12-18', 18 * EOK, box)
  }

  /** 기준가 줄 전부. 다시 낸 줄은 새 줄이라 줄 id 와 만든 시각은 뺀다. */
  async function allReferences() {
    return db
      .select({
        date: marketReferencePrices.date,
        itemId: marketReferencePrices.itemId,
        scopeType: marketReferencePrices.scopeType,
        scopeId: marketReferencePrices.scopeId,
        source: marketReferencePrices.source,
        referencePriceMeso: marketReferencePrices.referencePriceMeso,
        rangeLowMeso: marketReferencePrices.rangeLowMeso,
        fenceLowMeso: marketReferencePrices.fenceLowMeso,
        fenceHighMeso: marketReferencePrices.fenceHighMeso,
        freshDate: marketReferencePrices.freshDate,
      })
      .from(marketReferencePrices)
      .orderBy(marketReferencePrices.date, marketReferencePrices.itemId)
  }

  /** 그 아이템의 기준가 줄 id. 지웠다가 다시 낸 줄은 값이 같아도 id 가 다르다. */
  async function referenceIds(itemKey: string) {
    const rows = await db
      .select({ id: marketReferencePrices.id })
      .from(marketReferencePrices)
      .where(eq(marketReferencePrices.itemId, item[itemKey]))
      .orderBy(marketReferencePrices.date)
    return rows.map((r) => r.id)
  }

  function basketRow(worldKey: string) {
    return {
      itemId: item.whetstone,
      scopeType: 'world' as const,
      scopeId: world[worldKey],
      month: '2026-10-01',
      indexWeight: 0.1,
    }
  }

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    repo = new MarketDailyRepository(db)
    service = new MarketPublishService(repo)
  })
  beforeEach(async () => {
    await truncate()
    for (const who of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'x']) {
      ;[{ id: person[who] }] = await db.insert(users).values({}).returning({ id: users.id })
    }
    const itemRows = await db
      .insert(items)
      .values([
        { key: 'ring', name: '반지', isDrop: true },
        // 소비 묶음의 아이템은 2026-12-17 거래부터 센다. 선택 상자는 묶음이 소비여도 모두 센다.
        {
          key: 'whetstone',
          name: '연마석',
          groupId: await itemGroupId(db, 'boss_loot'),
          isDrop: true,
        },
        {
          key: 'mitra_rage_selection_box',
          name: '선택 상자',
          groupId: await itemGroupId(db, 'box'),
          isDrop: true,
        },
      ])
      .returning({ id: items.id, key: items.key })
    for (const r of itemRows) item[r.key] = r.id
    const [general, heliosEos] = await db
      .insert(tradeGroups)
      .values([
        { key: 'general', name: '일반 월드' },
        { key: 'helios_eos', name: '에오스 · 핼리오스' },
      ])
      .returning({ id: tradeGroups.id })
    const worldRows = await db
      .insert(worlds)
      .values([
        { key: 'scania', name: '스카니아', sortOrder: 0, tradeGroupId: general?.id },
        { key: 'bera', name: '베라', sortOrder: 1, tradeGroupId: general?.id },
        { key: 'eos', name: '에오스', sortOrder: 2, tradeGroupId: heliosEos?.id },
      ])
      .returning({ id: worlds.id, key: worlds.key })
    for (const r of worldRows) world[r.key] = r.id
    generalGroup = general.id
  })
  afterEach(() => jest.restoreAllMocks())
  afterAll(() => close())

  it('처음 채우면 기준 기간 첫날의 MASPI 가 10,000 이고, 응답에는 판 사람 수와 기준가의 근거가 없다', async () => {
    await steadyMarket('2026-10-22', '2026-11-05', 30 * EOK)

    await service.backfill('2026-11-05')

    const [base] = await db
      .select()
      .from(maspiDailyCloses)
      .where(sqlDay(maspiDailyCloses.date, '2026-10-22'))
    expect(base.close).toBeCloseTo(10_000)
    const list = await repo.latestResponse('items')
    const body = JSON.parse(list?.body ?? '{}') as {
      equipment: { itemKey: string; price: number; grade: string }[]
    }
    expect(body.equipment).toEqual([
      expect.objectContaining({ itemKey: 'ring', price: 30 * EOK, grade: 'many' }),
    ])
    expect(list?.body).not.toMatch(/voters|source|persons|fresh/)
  })

  // 1.1.0 까지의 앱은 목록의 `consumable.world` 가 글자여야 읽는다.
  it('소비 시세는 2026-12-17 뒤의 줄만 거래권으로 모아 내고, 14일이 차기 전에도 목록에 선다', async () => {
    await whetstoneMarket()

    await service.backfill('2026-12-18')

    const refs = await allReferences()
    expect(refs.map((r) => [r.date, r.scopeId, r.referencePriceMeso])).toEqual([
      ['2026-12-17', generalGroup, 5 * EOK],
      ['2026-12-18', generalGroup, 5 * EOK],
    ])
    const list = JSON.parse((await repo.latestResponse('items'))?.body ?? '{}') as {
      consumable: unknown
    }
    expect(list.consumable).toMatchObject({
      world: 'general',
      items: [{ itemKey: 'whetstone', price: 5 * EOK, spark: [5 * EOK, 5 * EOK] }],
    })
    expect(await repo.latestResponse('item:whetstone:general')).not.toBeNull()
  })

  // 상자는 묶음이 소비지만 2026-12-17 앞에도 거래권으로 쟀다. 그 앞을 빼면 몇 달 치 시세가 그래프에서 사라진다.
  it('고르면 장비가 나오는 상자는 장비 목록에 서고, 시세도 장비처럼 2026-12-17 앞의 줄부터 센다', async () => {
    await boxMarket()

    await service.backfill('2026-12-18')

    const list = JSON.parse((await repo.latestResponse('items'))?.body ?? '{}') as {
      equipment: unknown
      consumable: { items: unknown }
    }
    expect(list.equipment).toMatchObject([
      {
        itemKey: 'mitra_rage_selection_box',
        price: 18 * EOK,
        spark: [...Array<number>(6).fill(30 * EOK), 18 * EOK, 18 * EOK],
      },
    ])
    expect(list.consumable.items).toEqual([])
  })

  it('소비만 다시 내면 월드마다 재던 줄이 사라지고, 장비 · 상자의 기준가 · 판정 · 이미 낸 MASPI 는 그대로다. 다시 돌려도 같다', async () => {
    await steadyMarket('2026-10-22', '2026-10-28', 30 * EOK)
    await steadyMarket('2026-12-15', '2026-12-18', 30 * EOK)
    await whetstoneMarket()
    await boxMarket()
    await service.backfill('2026-12-18')
    const refs = await allReferences()
    const boxIds = await referenceIds('mitra_rage_selection_box')
    const judgements = await db.select().from(marketJudgements)
    const maspi = await db.select().from(maspiDailyCloses)
    const response = await repo.latestResponse('items')
    // 월드마다 재던 때의 기준가와 바스켓, 그것으로 만든 응답이 남아 있던 상태.
    await db.delete(marketReferencePrices).where(eq(marketReferencePrices.itemId, item.whetstone))
    await db.insert(marketReferencePrices).values(
      ['2026-12-16', '2026-12-17', '2026-12-18'].map((date) => ({
        date,
        itemId: item.whetstone,
        scopeType: 'world' as const,
        scopeId: world.scania,
        source: 'today' as const,
        referencePriceMeso: 8 * EOK,
        fenceLowMeso: 6 * EOK,
        fenceHighMeso: 10 * EOK,
        freshDate: date,
      })),
    )
    await db.insert(maspiBasketItems).values([
      { ...basketRow('scania'), basePriceMeso: 8 * EOK, voterCount: 1 },
      { ...basketRow('bera'), basePriceMeso: 2 * EOK, voterCount: 1 },
    ])
    await db.update(marketResponses).set({ body: '{}', etag: '"old"' })

    for (let run = 0; run < 2; run++) {
      await service.recomputeConsumables()

      expect(await allReferences()).toEqual(refs)
      expect(await referenceIds('mitra_rage_selection_box')).toEqual(boxIds)
      expect(await db.select().from(marketJudgements)).toEqual(judgements)
      expect(await db.select().from(maspiDailyCloses)).toEqual(maspi)
      expect(await repo.latestResponse('items')).toEqual(response)
      const basket = await db
        .select()
        .from(maspiBasketItems)
        .where(eq(maspiBasketItems.itemId, item.whetstone))
      // 8억과 2억의 로그 평균은 4억이다. 월드마다 구한 등락비를 같은 무게로 평균하던 것과 같은 값을 낸다.
      expect(basket).toEqual([
        expect.objectContaining({
          scopeType: 'trade_group',
          scopeId: generalGroup,
          basePriceMeso: 4 * EOK,
          voterCount: 2,
          indexWeight: 0.1,
        }),
      ])
    }
  })

  // 처음 바스켓을 그대로 쓰면 그 뒤에 나온 보스 드롭이 지수에 들어오지 않는다.
  it('달이 바뀐 날 앞 달의 마지막 목요일 ~ 수요일로 바스켓을 다시 정하고, 그날 지수는 튀지 않는다', async () => {
    await fullMarket('2026-10-22', '2026-11-15', 30 * EOK)
    // 반지가 반값이 되어 지수가 10,000 을 떠난 뒤 상자가 나온다.
    await fullMarket('2026-11-16', '2026-12-04', 15 * EOK)
    await fullMarket('2026-11-16', '2026-12-01', 20 * EOK, 'mitra_rage_selection_box')
    await fullMarket('2026-12-02', '2026-12-04', 24 * EOK, 'mitra_rage_selection_box')
    await service.backfill('2026-11-30')
    const first = await basketRows()
    const closes = await db.select().from(maspiDailyCloses).orderBy(maspiDailyCloses.date)

    await service.catchUp('2026-12-01')

    const basket = await basketRows()
    expect(basket.map((b) => [b.month, b.itemId, b.basePriceMeso])).toEqual([
      ['2026-10-01', item.ring, 30 * EOK],
      ['2026-12-01', item.ring, 15 * EOK],
      ['2026-12-01', item.mitra_rage_selection_box, 20 * EOK],
    ])
    expect(basket.slice(0, 1)).toEqual(first)
    expect(closes.at(-1)?.close).toBeLessThan(9_000)
    expect(await closeOf('2026-12-01')).toBe(closes.at(-1)?.close)
    expect(
      (await db.select().from(maspiDailyCloses).orderBy(maspiDailyCloses.date)).slice(0, -1),
    ).toEqual(closes)

    // 반지는 그대로이고 상자만 오른다. 새 바스켓으로 내야 지수가 따라 오르고, 같은 달에는 다시 정하지 않는다.
    await service.catchUp('2026-12-04')

    expect(await closeOf('2026-12-04')).toBeGreaterThan(closes.at(-1)?.close ?? 0)
    expect(await basketRows()).toEqual(basket)
  })

  // 바스켓이 비면 종가가 끊기고, 다음 날부터 이어 붙일 전날 값이 없어 지수가 다시 서지 않는다.
  it('기준 기간에 다섯 명 이상이 판 아이템이 없으면 앞 바스켓으로 이어 간다', async () => {
    await steadyMarket('2026-10-22', '2026-12-02', 30 * EOK)
    await service.backfill('2026-11-30')
    const basket = await basketRows()

    await service.catchUp('2026-12-02')

    expect(await closeOf('2026-12-02')).toBe(await closeOf('2026-11-30'))
    expect(await basketRows()).toEqual(basket)
  })

  // 기준가를 먼저 남기면 그날이 낸 날로 적혀 다시 돌지 않고, 종가가 빈 채로 지수가 끊긴다.
  it('바스켓을 정하다 실패하면 그날을 낸 날로 남기지 않아, 다시 돌리면 종가까지 난다', async () => {
    await fullMarket('2026-10-22', '2026-12-01', 30 * EOK)
    await service.backfill('2026-11-30')
    jest.spyOn(repo, 'saveBasket').mockRejectedValueOnce(new Error('연결 끊김'))

    await expect(service.catchUp('2026-12-01')).rejects.toThrow('연결 끊김')
    expect(await repo.ranDays()).not.toContain('2026-12-01')

    await service.catchUp('2026-12-01')

    expect(await closeOf('2026-12-01')).toBe(await closeOf('2026-11-30'))
  })

  // 거래가 끊긴 시세의 마지막 응답을 그대로 주면, 몇 주 전 값이 지금 시세로 읽힌다.
  it('마지막으로 낸 날에 신뢰 시세가 아니게 된 아이템의 지난 응답은 주지 않는다', async () => {
    await steadyMarket('2026-10-22', '2026-11-05', 30 * EOK)
    await service.backfill('2026-11-05')
    expect(await repo.latestResponse('item:ring:general')).not.toBeNull()

    await service.catchUp('2026-11-20')

    expect(await repo.latestResponse('items')).not.toBeNull()
    expect(await repo.latestResponse('item:ring:general')).toBeNull()
  })

  it('낸 날은 뒤늦은 줄이 와도 다시 계산하지 않고, 하루 작업은 끝내지 않은 날만 낸다', async () => {
    await steadyMarket('2026-10-22', '2026-11-05', 30 * EOK)
    await service.backfill('2026-11-05')
    const before = await db
      .select()
      .from(marketReferencePrices)
      .where(sqlDay(marketReferencePrices.date, '2026-11-03'))

    // 지난 날짜로 줄을 보내도 이미 낸 11/03 은 바뀌지 않는다.
    for (const who of ['x', 'd', 'e']) await trade(who, '2026-11-03', 90 * EOK)
    await service.catchUp('2026-11-06')

    const after = await db
      .select()
      .from(marketReferencePrices)
      .where(sqlDay(marketReferencePrices.date, '2026-11-03'))
    expect(after).toEqual(before)
    expect(await repo.ranDays()).toContain('2026-11-06')
    await expect(service.backfill('2026-11-06')).rejects.toThrow()
  })

  it('7일 표가 8개면 범위가 서고, 유지한 날은 마지막 새 기준가 날의 범위를 그대로 둔다', async () => {
    await crowdMarket('2026-11-01', '2026-11-05', 30 * EOK)

    // 11/06 · 11/07 은 3일 표로 새 기준가가 서고, 11/08 은 3일 안에 거래가 없어 유지한다.
    await service.backfill('2026-11-08')

    const [fresh] = await db
      .select()
      .from(marketReferencePrices)
      .where(sqlDay(marketReferencePrices.date, '2026-11-07'))
    const [kept] = await db
      .select()
      .from(marketReferencePrices)
      .where(sqlDay(marketReferencePrices.date, '2026-11-08'))
    expect(fresh.rangeLowMeso).not.toBeNull()
    expect(kept.source).toBe('kept')
    expect([kept.rangeLowMeso, kept.rangeHighMeso]).toEqual([
      fresh.rangeLowMeso,
      fresh.rangeHighMeso,
    ])
  })

  it('지난 날의 범위를 다시 계산해도 기준가 · 판정 · MASPI 는 그대로이고, 마지막 날의 응답을 다시 만든다', async () => {
    await crowdMarket('2026-10-22', '2026-11-05', 30 * EOK)
    await service.backfill('2026-11-05')
    const days = await db.select().from(marketReferencePrices)
    const judgements = await db.select().from(marketJudgements)
    const maspi = await db.select().from(maspiDailyCloses)
    const response = await repo.latestResponse('items')
    // 옛 방식의 범위와 그것으로 만든 응답이 남아 있던 상태.
    await db.update(marketReferencePrices).set({ rangeLowMeso: 1, rangeHighMeso: 1 })
    await db.update(marketResponses).set({ body: '{}', etag: '"old"' })

    await service.recomputeRanges()

    expect(await db.select().from(marketReferencePrices)).toEqual(days)
    expect(await db.select().from(marketJudgements)).toEqual(judgements)
    expect(await db.select().from(maspiDailyCloses)).toEqual(maspi)
    expect(await repo.latestResponse('items')).toEqual(response)
  })

  // 반지는 레벨마다 아이템 줄이 따로 있다. 앱은 레벨 아이템의 key 로 시세를 부르고, 레벨 조각은 열쇠에 없다.
  it('반지 줄은 그 레벨의 아이템 줄로 재고, 응답의 열쇠와 아이템 key 도 레벨 아이템이다', async () => {
    const [level] = await db
      .insert(items)
      .values({ key: 'ring_lv4', name: '반지 lv.4', isDrop: true })
      .returning({ id: items.id })
    await db
      .insert(ringLevelItems)
      .values({ itemId: level.id, ringItemId: item.ring, ringLevel: 4 })
    await steadyMarket('2026-10-22', '2026-11-05', 30 * EOK)

    await service.backfill('2026-11-05')

    const refs = await db.select().from(marketReferencePrices)
    expect(new Set(refs.map((r) => r.itemId))).toEqual(new Set([level.id]))
    expect(refs[0]).toMatchObject({ scopeType: 'trade_group' })
    const list = JSON.parse((await repo.latestResponse('items'))?.body ?? '{}') as {
      equipment: { itemKey: string }[]
    }
    expect(list.equipment.map((e) => e.itemKey)).toEqual(['ring_lv4'])
    expect(await repo.latestResponse('item:ring_lv4:general')).not.toBeNull()
    expect(JSON.stringify(list)).not.toContain('ringLevel')
  })

  // 판정은 직전 30일 신뢰도를 세는 데만 쓴다. 사람 줄이 없는 익명 줄은 그 값을 물려받을 사람이 없다.
  it('판정은 사람 줄마다 남기고, 사람 줄이 없는 줄의 판정은 남기지 않는다', async () => {
    await steadyMarket('2026-11-01', '2026-11-03', 30 * EOK)
    await db.insert(dropSalePrices).values({
      id: randomUUID(),
      itemId: item.ring,
      salePriceMeso: 30 * EOK,
      worldId: world.scania,
      pricedAt: new Date('2026-11-03T12:00:00+09:00'),
    })

    await service.backfill('2026-11-03')

    const judged = await db
      .select()
      .from(marketJudgements)
      .where(sqlDay(marketJudgements.date, '2026-11-03'))
    expect(new Set(judged.map((j) => j.userId))).toEqual(new Set([person.a, person.b, person.c]))
  })

  // 저장된 두 종가의 차이로 내야 보이는 두 종가와 전일 대비가 어긋나지 않는다.
  it('MASPI 의 전일 대비는 응답에 실린 두 종가의 차이다', async () => {
    await steadyMarket('2026-10-22', '2026-11-05', 30 * EOK)
    await service.backfill('2026-11-05')
    await db
      .update(maspiDailyCloses)
      .set({ close: 10_123.45 })
      .where(sqlDay(maspiDailyCloses.date, '2026-11-04'))
    await db
      .update(maspiDailyCloses)
      .set({ close: 10_200.12 })
      .where(sqlDay(maspiDailyCloses.date, '2026-11-05'))

    await service.buildResponses('2026-11-05')

    const maspi = JSON.parse((await repo.latestResponse('maspi'))?.body ?? '{}') as {
      close: number
      change: number
    }
    expect(maspi).toMatchObject({ close: 10_200.12, change: 76.67 })
  })

  // 옛 DB 를 옮길 때 응답 저장 줄은 옮기지 않는다. 다음 하루 작업 전까지 앱이 시세를 못 받지 않게 다시 만든다.
  it('응답이 하나도 없어도 마지막으로 낸 날의 응답을 다시 만든다', async () => {
    await steadyMarket('2026-10-22', '2026-11-05', 30 * EOK)
    await service.backfill('2026-11-05')
    const before = await repo.latestResponse('items')
    await db.delete(marketResponses)

    await expect(service.rebuildLatestResponses()).resolves.toBe('2026-11-05')

    expect(await repo.latestResponse('items')).toEqual(before)
  })

  it('같은 날 응답을 다시 만들어도 몸과 ETag 가 같다', async () => {
    await steadyMarket('2026-10-22', '2026-11-05', 30 * EOK)
    await service.backfill('2026-11-05')
    const first = await repo.latestResponse('maspi')

    await service.buildResponses('2026-11-05')

    expect(await repo.latestResponse('maspi')).toEqual(first)
    expect(first?.etag).toMatch(/^"[0-9a-f]{40}"$/)
  })
})

function sqlDay(column: AnyColumn, day: string) {
  return eq(column, day)
}
