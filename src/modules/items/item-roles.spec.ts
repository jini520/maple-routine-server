import { asc } from 'drizzle-orm'

import { items } from '../../database/schema'
import {
  describeDb,
  insertAssets,
  insertItems,
  openTestDb,
  type TestDb,
} from '../../database/test-db'
import { DropItemsRepository } from '../drop-items/drop-items.repository'
import {
  HuntLootNameTaken,
  HuntLootPriceShape,
  HuntLootRepository,
} from '../hunt-loot/hunt-loot.repository'
import { type ItemInput, ItemNameTaken, ItemsRepository } from './items.repository'

/** 드롭 아이템 · 강화 장비 · 사냥 전리품이 아이템 표 하나를 나눠 쓰는 규칙(앱 저장소 ADR-187 결정 1). */
describeDb('아이템 표의 역할', () => {
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let repo: ItemsRepository
  let drops: DropItemsRepository
  let loot: HuntLootRepository
  let assetIds: Record<string, string>

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    repo = new ItemsRepository(db)
    drops = new DropItemsRepository(db)
    loot = new HuntLootRepository(db)
  })
  beforeEach(async () => {
    await truncate()
    assetIds = await insertAssets(db, ['items/sol_erda_fragment.webp'])
  })
  afterAll(() => close())

  const terror: ItemInput = {
    name: '거대한 공포',
    groupKey: null,
    iconAssetId: null,
    isValuable: true,
    requiredLevel: 200,
    isDrop: false,
    isEquipment: true,
  }

  it('강화 장비로만 있던 아이템에 드롭을 붙이면 그 줄 하나가 두 역할을 함께 들고, 드롭 아이템 목록에는 드롭 역할만 선다', async () => {
    await repo.create('giant_terror', terror)
    await repo.create('absolab_bow', {
      ...terror,
      name: '앱솔랩스 슈팅보우',
      isValuable: false,
      requiredLevel: 160,
    })
    await repo.update('giant_terror', { ...terror, isDrop: true })

    expect(
      await db
        .select({ key: items.key, isDrop: items.isDrop, isEquipment: items.isEquipment })
        .from(items)
        .orderBy(asc(items.key)),
    ).toEqual([
      { key: 'absolab_bow', isDrop: false, isEquipment: true },
      { key: 'giant_terror', isDrop: true, isEquipment: true },
    ])
    expect((await drops.adminSection()).items.map((i) => i.key)).toEqual(['giant_terror'])
    expect(
      (await repo.section()).items
        .filter((i) => i.isEquipment)
        .map((i) => i.key)
        .sort(),
    ).toEqual(['absolab_bow', 'giant_terror'])
  })

  it('이름이 같은(NFC · 공백 제거) 다른 key 의 아이템이 있으면 아이템 화면 · 사냥 전리품 모두 거절한다', async () => {
    await repo.create('giant_terror', terror)
    await expect(
      repo.create('great_terror', { ...terror, name: '거대한공포' }),
    ).rejects.toBeInstanceOf(ItemNameTaken)
    await expect(
      loot.create({
        key: 'terror_loot',
        type: 'event',
        name: '거대한 공포',
        iconAssetId: assetIds['items/sol_erda_fragment.webp'] ?? '',
        npcPriceMeso: null,
        validFrom: null,
        validUntil: null,
      }),
    ).rejects.toBeInstanceOf(HuntLootNameTaken)
  })

  it('사냥 전리품은 같은 key 의 아이템 줄을 가리킨다. 드롭 아이템과 같은 줄이면 드롭 아이템 목록에도 그 그림이 선다', async () => {
    await insertItems(db, [{ key: 'sol_erda_fragment', name: '솔 에르다 조각', isDrop: true }])
    await loot.create({
      key: 'sol_erda_fragment',
      type: 'fragment',
      name: '솔 에르다 조각',
      iconAssetId: assetIds['items/sol_erda_fragment.webp'] ?? '',
      npcPriceMeso: null,
      validFrom: null,
      validUntil: null,
    })
    expect(await db.select({ key: items.key }).from(items)).toEqual([{ key: 'sol_erda_fragment' }])
    expect((await drops.adminSection()).items).toEqual([
      {
        key: 'sol_erda_fragment',
        name: '솔 에르다 조각',
        iconAssetId: assetIds['items/sol_erda_fragment.webp'],
        isValuable: false,
      },
    ])
  })

  describe('아이템 화면에서 사냥 전리품으로 더하기', () => {
    const ticket = (): ItemInput => ({
      name: '금고 티켓 교환권',
      groupKey: null,
      iconAssetId: assetIds['items/sol_erda_fragment.webp'] ?? null,
      isValuable: false,
      requiredLevel: null,
      isDrop: false,
      isEquipment: false,
    })

    it('아이템 줄과 전리품 줄이 함께 서고, 전리품은 차례의 맨 뒤다', async () => {
      await loot.create({
        key: 'sol_erda_fragment',
        type: 'fragment',
        name: '솔 에르다 조각',
        iconAssetId: assetIds['items/sol_erda_fragment.webp'] ?? '',
        npcPriceMeso: null,
        validFrom: null,
        validUntil: null,
      })
      await repo.create('safe_ticket', ticket(), {
        type: 'event',
        npcPriceMeso: null,
        validFrom: '2026-12-17',
        validUntil: '2027-01-21',
      })

      expect(
        (await loot.adminRows()).items.map(({ key, type, name, validFrom, validUntil }) => ({
          key,
          type,
          name,
          validFrom,
          validUntil,
        })),
      ).toEqual([
        {
          key: 'sol_erda_fragment',
          type: 'fragment',
          name: '솔 에르다 조각',
          validFrom: null,
          validUntil: null,
        },
        {
          key: 'safe_ticket',
          type: 'event',
          name: '금고 티켓 교환권',
          validFrom: '2026-12-17',
          validUntil: '2027-01-21',
        },
      ])
      expect((await repo.adminRows()).find((r) => r.key === 'safe_ticket')?.huntLootType).toBe(
        'event',
      )
    })

    it('전리품 줄을 못 넣으면 아이템 줄도 남지 않는다', async () => {
      // 소비는 NPC 가격이 있어야 해서 표의 CHECK 가 막는다.
      await expect(
        repo.create('safe_ticket', ticket(), {
          type: 'consumable',
          npcPriceMeso: null,
          validFrom: null,
          validUntil: null,
        }),
      ).rejects.toBeInstanceOf(HuntLootPriceShape)
      expect(await db.select({ key: items.key }).from(items)).toEqual([])
    })
  })
})
