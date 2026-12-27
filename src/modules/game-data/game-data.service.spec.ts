import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'

import { Logger } from '@nestjs/common'

import type { Db } from '../../database/database.module'
import type { AppImagesRepository } from '../app-images/app-images.repository'
import type { AssetPacks, AssetPackView } from '../assets/asset-pack'
import type { AssetNeeds } from '../assets/asset-uses'
import type { AssetsRepository } from '../assets/assets.repository'
import type { ImageCropsRepository } from '../assets/image-crops.repository'
import type { ImageCuts } from '../assets/image-cuts'
import type { BossDropsRepository } from '../boss-drops/boss-drops.repository'
import type { GameRulesRepository, GameRulesSection } from '../game-rules/game-rules.repository'
import type { BossesRepository, BossesSection } from '../bosses/bosses.repository'
import type { CashbookCategoriesRepository } from '../cashbook-categories/cashbook-categories.repository'
import type { ContentsRepository } from '../contents/contents.repository'
import type { CrystalPricesRepository } from '../crystal-prices/crystal-prices.repository'
import type { DropBoxesRepository } from '../drop-items/drop-boxes.repository'
import type { EnhancementCostsRepository } from '../enhancement-costs/enhancement-costs.repository'
import type { FaqsRepository } from '../faqs/faqs.repository'
import type { HuntingGroundsRepository } from '../hunting-grounds/hunting-grounds.repository'
import type { HexaMatrixRepository } from '../hexa-matrix/hexa-matrix.repository'
import type { HuntLootRepository } from '../hunt-loot/hunt-loot.repository'
import type { ItemsRepository } from '../items/items.repository'
import type { MvpGradesRepository } from '../mvp-grades/mvp-grades.repository'
import type { SpendCatalogRepository } from '../spend-catalog/spend-catalog.repository'
import type { SymbolCostsRepository } from '../symbol-costs/symbol-costs.repository'
import type { WorldsRepository } from '../worlds/worlds.repository'
import { GameDataService } from './game-data.service'

const empty = (body: object) => ({
  section: jest.fn().mockResolvedValue({ updatedAt: null, ...body }),
})

/** 칸 시각 쿼리만 흉내 내는 DB. `set` 으로 다음 쿼리가 낼 시각을 바꾼다. `reads` 는 쿼리를 보낸 수다. */
function stampDb(initial: string): { db: Db; set: (stamp: string) => void; reads: () => number } {
  let stamp = initial
  const db = { execute: jest.fn(() => Promise.resolve({ rows: [{ stamp }] })) }
  return {
    db: db as unknown as Db,
    set: (next) => {
      stamp = next
    },
    reads: () => db.execute.mock.calls.length,
  }
}

const T0 = Date.parse('2026-11-20T03:00:00.000Z')

const NO_PACK = { packOf: () => Promise.resolve(null) }
/** 자르지 않고 받은 목록을 그대로 낸다 */
const NO_CUTS = { filesOf: (files: object[]) => Promise.resolve({ files, webFiles: [] }) }

function service(
  bosses: { section: jest.Mock },
  db: Db = stampDb('a').db,
  packs: { packOf: AssetPacks['packOf'] } = NO_PACK,
  files: object[] = [],
  cuts: { filesOf: jest.Mock | typeof NO_CUTS.filesOf } = NO_CUTS,
  crops: object[] = [],
  needs: Map<string, AssetNeeds> = new Map(),
): GameDataService {
  return new GameDataService(
    bosses as unknown as BossesRepository,
    { section: () => Promise.resolve(RULES) } as unknown as GameRulesRepository,
    empty({ bossDifficultyRewards: [] }) as unknown as BossDropsRepository,
    empty({ dropBoxes: [], dropBoxContents: [] }) as unknown as DropBoxesRepository,
    empty({ bossCrystalPrices: [] }) as unknown as CrystalPricesRepository,
    empty({ worlds: [], worldOpenPeriods: [] }) as unknown as WorldsRepository,
    empty({
      spendRewardTypes: [],
      spendGroups: [],
      spendTiles: [],
      spendItems: [],
      spendItemOptions: [],
      spendItemRewardTypes: [],
    }) as unknown as SpendCatalogRepository,
    empty({
      symbolGroups: [],
      symbols: [],
      symbolLevelCosts: [],
    }) as unknown as SymbolCostsRepository,
    empty({ contentCategories: [], contents: [] }) as unknown as ContentsRepository,
    empty({
      potentialResetCosts: [],
      soulPotentialResetCosts: [],
      starforceCostSteps: [],
      superiorSeries: [],
      superiorItems: [],
    }) as unknown as EnhancementCostsRepository,
    empty({ mvpGrades: [] }) as unknown as MvpGradesRepository,
    empty({
      huntingRegions: [],
      huntingGrounds: [],
      huntingGroundLevels: [],
    }) as unknown as HuntingGroundsRepository,
    empty({ huntLootItems: [] }) as unknown as HuntLootRepository,
    empty({
      jobs: [],
      hexaCoreTypes: [],
      hexaCores: [],
      hexaCoreLevelCosts: [],
      hexaStats: [],
    }) as unknown as HexaMatrixRepository,
    empty({ sheets: [], items: [] }) as unknown as FaqsRepository,
    empty({
      cashbookCategories: [],
      cashbookItemTypes: [],
    }) as unknown as CashbookCategoriesRepository,
    {
      ...empty({ files }),
      needs: jest.fn().mockResolvedValue(needs),
    } as unknown as AssetsRepository,
    empty({ imageCrops: crops }) as unknown as ImageCropsRepository,
    empty({ images: [] }) as unknown as AppImagesRepository,
    empty({
      items: [],
      itemGroups: [],
      ringLevelItems: [],
      sameItemLinks: [],
    }) as unknown as ItemsRepository,
    packs as unknown as AssetPacks,
    cuts as unknown as ImageCuts,
    db,
  )
}

const RULES: GameRulesSection = {
  updatedAt: '2026-10-15T00:00:00.000Z',
  gameRules: {
    weeklyBossSelectionLimit: 12,
    weeklyCrystalSaleLimit: 90,
    defaultMaxPartySize: 6,
    spendTariffPercent: 10,
    rewardCoinPriceMeso: 40_000_000,
    mesoMarketFeePercent: 1,
    cubeAppraisalFreeMaxLevel: 120,
    cubeAppraisalCoefficient: 20,
    starforceDestroyDefenceSurchargePercent: 200,
  },
}

const catalog: BossesSection = {
  updatedAt: '2026-10-15T01:00:00.000Z',
  bosses: [],
  bossDifficulties: [],
}

describe('GameDataService', () => {
  it('표마다 칸 하나다. bosses 칸은 보스 리포지토리의 section 그대로이고 나머지 열아홉은 각 리포지토리의 section 이다', async () => {
    const bosses = { section: jest.fn().mockResolvedValue(catalog) }

    await expect(service(bosses).snapshot()).resolves.toEqual({
      bosses: catalog,
      gameRules: RULES,
      bossDrops: { updatedAt: null, bossDifficultyRewards: [] },
      dropBoxes: { updatedAt: null, dropBoxes: [], dropBoxContents: [] },
      crystalPrices: { updatedAt: null, bossCrystalPrices: [] },
      worlds: { updatedAt: null, worlds: [], worldOpenPeriods: [] },
      spendCatalog: {
        updatedAt: null,
        spendRewardTypes: [],
        spendGroups: [],
        spendTiles: [],
        spendItems: [],
        spendItemOptions: [],
        spendItemRewardTypes: [],
      },
      cashbookCategories: { updatedAt: null, cashbookCategories: [], cashbookItemTypes: [] },
      symbolCosts: { updatedAt: null, symbolGroups: [], symbols: [], symbolLevelCosts: [] },
      contents: { updatedAt: null, contentCategories: [], contents: [] },
      enhancementCosts: {
        updatedAt: null,
        potentialResetCosts: [],
        soulPotentialResetCosts: [],
        starforceCostSteps: [],
        superiorSeries: [],
        superiorItems: [],
      },
      mvpGrades: { updatedAt: null, mvpGrades: [] },
      huntingGrounds: {
        updatedAt: null,
        huntingRegions: [],
        huntingGrounds: [],
        huntingGroundLevels: [],
      },
      huntLoot: { updatedAt: null, huntLootItems: [] },
      hexaMatrix: {
        updatedAt: null,
        jobs: [],
        hexaCoreTypes: [],
        hexaCores: [],
        hexaCoreLevelCosts: [],
        hexaStats: [],
      },
      faqs: { updatedAt: null, sheets: [], items: [] },
      assets: { updatedAt: null, files: [], webFiles: [], pack: null },
      imageCrops: { updatedAt: null, imageCrops: [] },
      appImages: { updatedAt: null, images: [] },
      items: { updatedAt: null, items: [], itemGroups: [], ringLevelItems: [], sameItemLinks: [] },
    })
  })

  // 아직 한 번도 안 넣은 표의 모양이다. 칸을 빼지 않고 updatedAt 이 null 인 채로 준다. 앱은 그 칸을 버린다.
  it('빈 표도 칸을 뺀 채 주지 않는다', async () => {
    const emptyCatalog: BossesSection = {
      updatedAt: null,
      bosses: [],
      bossDifficulties: [],
    }
    const bosses = { section: jest.fn().mockResolvedValue(emptyCatalog) }

    await expect(service(bosses).snapshot()).resolves.toMatchObject({ bosses: emptyCatalog })
  })

  it('assets 칸에 그림 목록으로 만든 작은 그림 묶음을 싣는다', async () => {
    const files = [{ id: 'a', file: `${'a'.repeat(64)}.png`, sizeBytes: 10 }]
    const pack: AssetPackView = {
      file: `${'b'.repeat(64)}.pack`,
      sha256: 'b'.repeat(64),
      sizeBytes: 100,
      count: 1,
      maxFileBytes: 16_384,
    }
    const packs = { packOf: jest.fn().mockResolvedValue(pack) }
    const bosses = { section: jest.fn().mockResolvedValue(catalog) }

    const snapshot = await service(bosses, stampDb('a').db, packs, files).snapshot()

    expect(packs.packOf).toHaveBeenCalledWith(files)
    expect(snapshot.assets).toEqual({ updatedAt: null, files, webFiles: [], pack })
  })

  // 앱은 assets 칸의 그림을 모두 받는다. 잘라 쓰기만 하는 원본을 실으면 자른 그림과 함께 원본까지 받는다.
  it('assets 칸의 그림 목록은 크롭과 쓰는 곳으로 자른 그림을 넣은 목록이고, 묶음도 그 목록으로 만든다', async () => {
    const files = [{ id: 'p', file: `${'a'.repeat(64)}.webp`, sizeBytes: 50_000 }]
    const card = {
      type: 'boss_portrait',
      assetId: 'p',
      widthPercent: 120,
      positionXPercent: 50,
      positionYPercent: 30,
    }
    const tileCrop = { ...card, type: 'boss_portrait_tile', widthPercent: 150 }
    const crops = [card, tileCrop]
    const needs = new Map<string, AssetNeeds>([
      ['p', { cutTypes: ['boss_portrait'], whole: false }],
    ])
    const cut = { id: 'cut:boss_portrait:p', file: `${'c'.repeat(64)}.webp`, sizeBytes: 9_000 }
    const tile = {
      id: 'cut:boss_portrait_tile:p',
      file: `${'d'.repeat(64)}.webp`,
      sizeBytes: 12_000,
    }
    const cuts = { filesOf: jest.fn().mockResolvedValue({ files: [cut], webFiles: [tile] }) }
    const packs = { packOf: jest.fn().mockResolvedValue(null) }
    const bosses = { section: jest.fn().mockResolvedValue(catalog) }

    const snapshot = await service(
      bosses,
      stampDb('a').db,
      packs,
      files,
      cuts,
      crops,
      needs,
    ).snapshot()

    // 자르기는 웹 타일 크롭까지 쓰고, 묶음은 앱이 받는 목록만으로 만든다.
    expect(cuts.filesOf).toHaveBeenCalledWith(files, crops, needs)
    expect(packs.packOf).toHaveBeenCalledWith([cut])
    expect(snapshot.assets).toEqual({ updatedAt: null, files: [cut], webFiles: [tile], pack: null })
    // 1.1.0 앱은 크롭 칸에 모르는 종류가 한 줄이라도 있으면 칸을 버려서, 웹 타일 크롭은 싣지 않는다.
    expect(snapshot.imageCrops).toEqual({ updatedAt: null, imageCrops: [card] })
  })
})

// 요청마다 응답을 만들면 304 로 끝나도 칸을 다 읽고 1MB 를 직렬화해서, 푸시 직후 몰리는 때 서버가 막혔다.
describe('GameDataService.response', () => {
  afterEach(() => jest.restoreAllMocks())

  it('칸 시각이 같으면 칸을 다시 읽지 않고 담아 둔 응답을 낸다', async () => {
    const bosses = { section: jest.fn().mockResolvedValue(catalog) }
    const sut = service(bosses, stampDb('a').db)

    const first = await sut.response()
    const second = await sut.response()

    expect(second).toEqual(first)
    expect(bosses.section).toHaveBeenCalledTimes(1)
  })

  // 앱이 켤 때와 돌아올 때마다 묻는다. 관리 화면에서 고친 값이 앱에 닿기까지 2초까지 늦는다.
  it('칸 시각은 2초에 한 번만 읽고, 바뀐 칸 시각을 읽은 요청부터 다시 읽은 응답이다', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(T0)
    const changed: BossesSection = { ...catalog, updatedAt: '2026-11-20T01:00:00.000Z' }
    const bosses = {
      section: jest.fn().mockResolvedValueOnce(catalog).mockResolvedValueOnce(changed),
    }
    const stamps = stampDb('a')
    const sut = service(bosses, stamps.db)

    const first = await sut.response()
    stamps.set('b')
    now.mockReturnValue(T0 + 1_999)
    expect(await sut.response()).toEqual(first)
    expect(stamps.reads()).toBe(1)

    now.mockReturnValue(T0 + 2_000)
    const second = await sut.response()

    expect(stamps.reads()).toBe(2)
    expect(bosses.section).toHaveBeenCalledTimes(2)
    expect(JSON.parse(second.body)).toMatchObject({ bosses: changed })
    expect(second.etag).not.toBe(first.etag)
  })

  // 칸 시각을 안 올리는 쓰기(빠진 경로 · SQL 직접 수정)도 이 간격 안에 앱에 닿아야 한다.
  it('담은 지 5분이 지나면 칸 시각이 같아도 다시 만든다', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(T0)
    const bosses = { section: jest.fn().mockResolvedValue(catalog) }
    const sut = service(bosses, stampDb('a').db)

    await sut.response()
    now.mockReturnValue(T0 + 5 * 60_000 - 1)
    await sut.response()
    expect(bosses.section).toHaveBeenCalledTimes(1)

    now.mockReturnValue(T0 + 5 * 60_000)
    await sut.response()
    expect(bosses.section).toHaveBeenCalledTimes(2)
  })

  it('동시에 온 요청은 응답을 한 번만 만들고 같은 응답을 받는다', async () => {
    let release: (value: BossesSection) => void = () => undefined
    const bosses = {
      section: jest.fn(
        () =>
          new Promise<BossesSection>((resolve) => {
            release = resolve
          }),
      ),
    }
    const sut = service(bosses, stampDb('a').db)

    const pending = [sut.response(), sut.response(), sut.response()]
    await new Promise((resolve) => setImmediate(resolve))
    release(catalog)
    const results = await Promise.all(pending)

    expect(bosses.section).toHaveBeenCalledTimes(1)
    expect(new Set(results.map((r) => r.etag)).size).toBe(1)
  })

  // 시각으로 ETag 를 만들면 기기들이 든 ETag 가 배포 직후 모두 어긋나 1MB 를 한꺼번에 다시 받는다.
  it('ETag 는 담아 둔 몸의 해시다', async () => {
    const sut = service({ section: jest.fn().mockResolvedValue(catalog) }, stampDb('a').db)

    const { body, etag } = await sut.response()

    expect(etag).toBe(`"${createHash('sha1').update(body).digest('hex')}"`)
  })

  it('담아 둔 응답에 몸을 gzip 으로 줄인 것이 함께 있다', async () => {
    const sut = service({ section: jest.fn().mockResolvedValue(catalog) }, stampDb('a').db)

    const { body, gzipped } = await sut.response()

    expect(gunzipSync(gzipped).toString()).toBe(body)
  })
})

// 다시 켠 뒤 첫 요청이 만들기를 기다리면, 그림을 다시 자르던 때 DB 박스에서 14초가 걸려 api 주소의 nginx 가 기다리는 10초를 넘었다.
describe('GameDataService.onApplicationBootstrap', () => {
  afterEach(() => jest.restoreAllMocks())

  it('켜지면 곧바로 응답을 만들고, 만드는 사이에 온 요청은 그 만들기를 함께 기다린다', async () => {
    let release: (value: BossesSection) => void = () => undefined
    const bosses = {
      section: jest.fn(
        () =>
          new Promise<BossesSection>((resolve) => {
            release = resolve
          }),
      ),
    }
    const sut = service(bosses, stampDb('a').db)

    sut.onApplicationBootstrap()
    await new Promise((resolve) => setImmediate(resolve))
    expect(bosses.section).toHaveBeenCalledTimes(1)

    const request = sut.response()
    release(catalog)
    expect(JSON.parse((await request).body)).toMatchObject({ bosses: catalog })
    expect(bosses.section).toHaveBeenCalledTimes(1)
  })

  it('켜면서 만들지 못하면 경고만 남기고 다음 요청이 다시 만든다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const bosses = {
      section: jest
        .fn()
        .mockRejectedValueOnce(new Error('DB 가 아직 안 떴다'))
        .mockResolvedValue(catalog),
    }
    const sut = service(bosses, stampDb('a').db)

    sut.onApplicationBootstrap()
    await new Promise((resolve) => setImmediate(resolve))
    expect(warn).toHaveBeenCalledTimes(1)

    expect(JSON.parse((await sut.response()).body)).toMatchObject({ bosses: catalog })
    expect(bosses.section).toHaveBeenCalledTimes(2)
  })
})
