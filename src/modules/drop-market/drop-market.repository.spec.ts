import { randomUUID } from 'node:crypto'

import {
  dropSalePrices,
  items,
  mapleIds,
  nexonAccounts,
  ringLevelItems,
  sameItemLinks,
  subAccountRegistrations,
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
import { DropMarketRepository } from './drop-market.repository'
import { MarketDailyRepository, marketKey } from './market-daily.repository'

describeDb('DropMarketRepository', () => {
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let repo: DropMarketRepository
  let me: string
  const item: Record<string, string> = {}
  const world: Record<string, string> = {}
  const since = new Date('2026-12-01T00:00:00Z')

  /** 거래 한 줄. 기본은 스카니아의 반지 4레벨 줄이다. 레벨 줄이 없으면 반지 줄이다. */
  async function trade(
    priceMeso: number,
    over: { itemKey?: string; world?: string; ringLevel?: number | null; at?: string } = {},
  ) {
    await db.insert(dropSalePrices).values({
      id: randomUUID(),
      userId: me,
      itemId: await saleItemId(
        db,
        item[over.itemKey ?? 'ring'],
        over.ringLevel === undefined ? 4 : over.ringLevel,
      ),
      salePriceMeso: priceMeso,
      worldId: world[over.world ?? 'scania'],
      pricedAt: new Date(over.at ?? '2026-12-18T03:00:00Z'),
    })
  }

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    repo = new DropMarketRepository(db)
  })
  beforeEach(async () => {
    await truncate()
    ;[{ id: me }] = await db.insert(users).values({}).returning({ id: users.id })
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
    const rows = await db
      .insert(worlds)
      .values([
        { key: 'scania', name: '스카니아', sortOrder: 0, tradeGroupId: general?.id },
        { key: 'bera', name: '베라', sortOrder: 1, tradeGroupId: general?.id },
        { key: 'eos', name: '에오스', sortOrder: 2, tradeGroupId: heliosEos?.id },
        { key: 'helios', name: '핼리오스', sortOrder: 3, tradeGroupId: heliosEos?.id },
        { key: 'special', name: '스페셜', sortOrder: 4 },
      ])
      .returning({ id: worlds.id, key: worlds.key })
    for (const r of rows) world[r.key] = r.id
  })
  afterAll(() => close())

  it('거래권 이름은 general 이면 일반 월드, 아니면 든 월드 이름이고, 거래권이 없는 월드는 어디에도 없다', async () => {
    expect(await repo.scopes()).toEqual({
      groups: [
        { key: 'general', name: '일반 월드', worlds: ['스카니아', '베라'] },
        { key: 'helios_eos', name: '에오스 · 핼리오스', worlds: ['에오스', '핼리오스'] },
      ],
    })
  })

  // 한 사람이 계정마다 한 표씩 내면 혼자서 기준가의 합의 인원을 채울 수 있다.
  it('부계정의 줄은 그 계정을 등록한 로그인과 같은 사람의 줄이다', async () => {
    const [other] = await db.insert(users).values({}).returning({ id: users.id })
    const [main, sub] = await db
      .insert(nexonAccounts)
      .values([{ userId: me }, { userId: other.id }])
      .returning({ id: nexonAccounts.id })
    await db.insert(mapleIds).values([
      { nexonAccountId: main.id, hash: 'm-main' },
      { nexonAccountId: sub.id, hash: 'm-sub' },
    ])
    await db
      .insert(subAccountRegistrations)
      .values({ loginNexonAccountId: main.id, subNexonAccountId: sub.id })
    for (const userId of [me, other.id]) {
      await db.insert(dropSalePrices).values({
        id: randomUUID(),
        userId,
        itemId: item.ring,
        salePriceMeso: 100,
        worldId: world.scania,
        pricedAt: new Date('2026-12-18T03:00:00Z'),
      })
    }

    const shown = await repo.rows({ kind: 'equipment', key: 'general' }, since)
    const daily = await new MarketDailyRepository(db).rowsBetween('2026-12-18', '2026-12-18')

    // 시세의 사람은 사람 줄이다. 부계정의 사람은 그 계정을 등록한 로그인의 사람으로 센다.
    expect(new Set(shown.map((r) => r.person))).toEqual(new Set([`u:${me}`]))
    expect(new Set(daily.map((r) => r.person))).toEqual(new Set([`u:${me}`]))
  })

  it('장비는 거래권의 월드를 함께 세고 소비 아이템은 안 센다', async () => {
    await trade(100)
    await trade(200, { world: 'bera' })
    await trade(5, { world: 'eos' })
    await trade(9, { itemKey: 'whetstone', ringLevel: null })

    const general = await repo.rows({ kind: 'equipment', key: 'general' }, since)
    const heliosEos = await repo.rows({ kind: 'equipment', key: 'helios_eos' }, since)

    expect(general.map((r) => r.priceMeso).sort()).toEqual([100, 200])
    expect(heliosEos.map((r) => r.priceMeso)).toEqual([5])
  })

  // 2026-12-17 패치 전에는 소비 아이템을 월드끼리 거래할 수 없었다. 그 앞의 가격은 월드마다 달라 한 시세로 섞지 않는다.
  it('소비 아이템도 거래권의 월드를 함께 세되 KST 2026-12-17 0시 앞의 줄은 화면과 하루 작업 모두 안 센다', async () => {
    const whetstone = { itemKey: 'whetstone', ringLevel: null }
    await trade(9, whetstone)
    await trade(20, { ...whetstone, world: 'bera' })
    await trade(5, { ...whetstone, world: 'eos' })
    await trade(800, { ...whetstone, at: '2026-12-16T14:59:59Z' })
    await trade(30, { ...whetstone, at: '2026-12-16T15:00:00Z' })
    await trade(100)

    const general = await repo.rows({ kind: 'consumable', key: 'general' }, since)
    const daily = await new MarketDailyRepository(db).rowsBetween('2026-12-01', '2026-12-18')

    expect(general.map((r) => r.priceMeso).sort((a, b) => a - b)).toEqual([9, 20, 30])
    const dailyOf = (scope: string) =>
      daily
        .filter((r) => r.market === marketKey(item.whetstone, scope))
        .map((r) => r.priceMeso)
        .sort((a, b) => a - b)
    expect([dailyOf('general'), dailyOf('helios_eos')]).toEqual([[9, 20, 30], [5]])
  })

  it('고르면 장비가 나오는 상자는 화면과 하루 작업 모두 장비처럼 KST 2026-12-17 0시 앞의 줄도 센다', async () => {
    const box = { itemKey: 'mitra_rage_selection_box', ringLevel: null }
    await trade(18, box)
    await trade(30, { ...box, at: '2026-12-16T14:59:59Z' })
    await trade(100, { at: '2026-12-16T14:59:59Z' })

    const equipment = await repo.rows({ kind: 'equipment', key: 'general' }, since)
    const consumable = await repo.rows({ kind: 'consumable', key: 'general' }, since)
    const daily = await new MarketDailyRepository(db).rowsBetween('2026-12-01', '2026-12-18')

    expect(equipment.map((r) => r.priceMeso).sort((a, b) => a - b)).toEqual([18, 30, 100])
    expect(consumable).toEqual([])
    const dailyBox = daily.filter(
      (r) => r.market === marketKey(item.mitra_rage_selection_box, 'general'),
    )
    expect(dailyBox.map((r) => r.priceMeso).sort((a, b) => a - b)).toEqual([18, 30])
  })

  it('거래권이 없는 월드의 줄은 안 센다', async () => {
    await trade(8, { world: 'special' })
    await trade(9, { itemKey: 'whetstone', ringLevel: null, world: 'special' })

    expect(await repo.rows({ kind: 'equipment', key: 'general' }, since)).toEqual([])
    expect(await repo.rows({ kind: 'consumable', key: 'general' }, since)).toEqual([])
  })

  // 판매가 줄은 반지를 레벨 줄로 가리킨다. 화면은 원래 반지의 이름과 레벨로 보인다.
  it('반지 레벨이 다르면 다른 시세이고 아이템 · 레벨로 거를 수 있다', async () => {
    for (const level of [3, 4]) {
      const [row] = await db
        .insert(items)
        .values({ key: `ring_lv${level}`, name: `반지 lv.${level}`, isDrop: true })
        .returning({ id: items.id })
      await db
        .insert(ringLevelItems)
        .values({ itemId: row.id, ringItemId: item.ring, ringLevel: level })
    }
    await trade(100, { ringLevel: 4 })
    await trade(30, { ringLevel: 3 })

    const level4 = await repo.rows({ kind: 'equipment', key: 'general' }, since, {
      itemKey: 'ring',
      ringLevel: 4,
    })

    expect(level4.map((r) => [r.itemKey, r.itemName, r.ringLevel, r.priceMeso])).toEqual([
      ['ring', '반지', 4, 100],
    ])
  })

  // 상자에서 나온 연마석은 드롭 기록을 가르려고 줄을 따로 뒀을 뿐 같은 물건이다. 따로 세면 연마석 시세가 둘로 갈린다.
  it('같은 물건으로 이은 따로 둔 줄의 판매가는 화면과 하루 작업 모두 원래 아이템의 시세로 센다', async () => {
    const [boxed] = await db
      .insert(items)
      .values({
        key: 'whetstone_from_box',
        name: '연마석',
        groupId: await itemGroupId(db, 'boss_loot'),
        isDrop: true,
      })
      .returning({ id: items.id })
    await db.insert(sameItemLinks).values({ itemId: boxed.id, originalItemId: item.whetstone })
    await trade(9, { itemKey: 'whetstone', ringLevel: null })
    await db.insert(dropSalePrices).values({
      id: randomUUID(),
      userId: me,
      itemId: boxed.id,
      salePriceMeso: 11,
      worldId: world.scania,
      pricedAt: new Date('2026-12-18T04:00:00Z'),
    })

    const shown = await repo.rows({ kind: 'consumable', key: 'general' }, since, {
      itemKey: 'whetstone',
      ringLevel: null,
    })
    const daily = await new MarketDailyRepository(db).rowsBetween('2026-12-18', '2026-12-18')

    expect(shown.map((r) => [r.itemId, r.marketItemId, r.itemKey, r.priceMeso])).toEqual([
      [item.whetstone, item.whetstone, 'whetstone', 9],
      [boxed.id, item.whetstone, 'whetstone', 11],
    ])
    expect(new Set(daily.map((r) => r.item))).toEqual(new Set([item.whetstone]))
    expect(new Set(daily.map((r) => r.market))).toEqual(
      new Set([marketKey(item.whetstone, 'general')]),
    )
  })
})
