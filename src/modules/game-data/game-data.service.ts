import { createHash } from 'node:crypto'

import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common'

import { gzipped, SHARED_ANSWER_TTL_MS } from '../../common/shared-answer'
import { TimedMemo } from '../../common/timed-memo'
import { DB, type Db } from '../../database/database.module'
import { AppImagesRepository, type AppImagesSection } from '../app-images/app-images.repository'
import { AssetPacks, type AssetPackView } from '../assets/asset-pack'
import {
  AssetsRepository,
  type AssetFileView,
  type AssetsSection,
} from '../assets/assets.repository'
import {
  ImageCropsRepository,
  WEB_CROP_TYPES,
  type ImageCropsSection,
} from '../assets/image-crops.repository'
import { ImageCuts } from '../assets/image-cuts'
import { BossDropsRepository, type BossDropsSection } from '../boss-drops/boss-drops.repository'
import { BossesRepository, type BossesSection } from '../bosses/bosses.repository'
import {
  CashbookCategoriesRepository,
  type CashbookCategoriesSection,
} from '../cashbook-categories/cashbook-categories.repository'
import { ContentsRepository, type ContentsSection } from '../contents/contents.repository'
import {
  CrystalPricesRepository,
  type CrystalPricesSection,
} from '../crystal-prices/crystal-prices.repository'
import { DropBoxesRepository, type DropBoxesSection } from '../drop-items/drop-boxes.repository'
import {
  EnhancementCostsRepository,
  type EnhancementCostsSection,
} from '../enhancement-costs/enhancement-costs.repository'
import { FaqsRepository, type FaqsSection } from '../faqs/faqs.repository'
import {
  HuntingGroundsRepository,
  type HuntingGroundsSection,
} from '../hunting-grounds/hunting-grounds.repository'
import { HexaMatrixRepository, type HexaMatrixSection } from '../hexa-matrix/hexa-matrix.repository'
import { HuntLootRepository, type HuntLootSection } from '../hunt-loot/hunt-loot.repository'
import { ItemsRepository, type ItemsSection } from '../items/items.repository'
import { MvpGradesRepository, type MvpGradesSection } from '../mvp-grades/mvp-grades.repository'
import {
  SpendCatalogRepository,
  type SpendCatalogSection,
} from '../spend-catalog/spend-catalog.repository'
import {
  SymbolCostsRepository,
  type SymbolCostsSection,
} from '../symbol-costs/symbol-costs.repository'
import { WorldsRepository, type WorldsSection } from '../worlds/worlds.repository'
import { GameRulesRepository, type GameRulesSection } from '../game-rules/game-rules.repository'
import { gameDataStamp } from './sections'

/**
 * `assets` 칸. 그림 목록은 크롭으로 잘라 쓰는 그림을 자른 그림으로 바꾸고 쓰는 곳 없는 그림을 뺀 것이고, 작은 그림 묶음을 더한다.
 * 묶음을 만들지 못하면 `pack` 은 `null` 이고 앱은 한 장씩 받는다. 웹만 쓰는 자른 그림(웹 타일)은 `webFiles` 에 따로 싣는다. 앱은
 * `files` 의 그림을 모두 받기 때문이다
 */
export interface GameDataAssetsSection extends AssetsSection {
  webFiles: AssetFileView[]
  pack: AssetPackView | null
}

/**
 * GET /v1/game-data 의 몸체. 칸 하나가 표 하나이고 칸마다 updatedAt 을 든다.
 *
 * 표가 비어도 칸을 빼지 않는다. 앱은 칸 하나라도 읽지 못하면 응답 전체를 버린다.
 */
export interface GameDataSnapshot {
  bosses: BossesSection
  gameRules: GameRulesSection
  bossDrops: BossDropsSection
  dropBoxes: DropBoxesSection
  crystalPrices: CrystalPricesSection
  worlds: WorldsSection
  spendCatalog: SpendCatalogSection
  cashbookCategories: CashbookCategoriesSection
  symbolCosts: SymbolCostsSection
  contents: ContentsSection
  enhancementCosts: EnhancementCostsSection
  mvpGrades: MvpGradesSection
  huntingGrounds: HuntingGroundsSection
  huntLoot: HuntLootSection
  hexaMatrix: HexaMatrixSection
  faqs: FaqsSection
  assets: GameDataAssetsSection
  imageCrops: ImageCropsSection
  appImages: AppImagesSection
  items: ItemsSection
}

/** 칸 시각이 같아도 응답을 다시 만드는 간격. 칸 시각을 안 올리는 쓰기가 앱에 닿기까지 늦는 끝 */
const MAX_AGE_MS = 5 * 60_000

/** 담아 둔 응답. `stamp` 는 만들기 전에 읽은 칸 시각이라, 만드는 사이에 쓰기가 끼면 다음 요청이 다시 만든다 */
interface Built {
  stamp: string
  builtAt: number
  body: string
  etag: string
  /** 몸을 gzip 으로 줄인 것. 통째로 받는 답이 1.2MB 라, 요청마다 줄이지 않고 만들 때 한 번만 줄인다 */
  gzipped: Buffer
}

/**
 * 게임 데이터 응답을 만들어 담아 두는 곳.
 *
 * 켜지면 곧바로 한 번 만든다. 다시 켠 뒤 처음 온 요청이 만들기를 다 기다리면 api 주소의 nginx 가 기다리는 10초를 넘어 504 가 될 수
 * 있다.
 */
@Injectable()
export class GameDataService implements OnApplicationBootstrap {
  private readonly logger = new Logger(GameDataService.name)
  private built: Built | null = null
  private building: Promise<Built> | null = null
  /** 읽은 칸 시각. 앱이 켤 때와 돌아올 때마다 묻는 경로라 요청마다 읽지 않는다 */
  private readonly stamps = new TimedMemo<string>(SHARED_ANSWER_TTL_MS)

  constructor(
    private readonly bosses: BossesRepository,
    private readonly gameRules: GameRulesRepository,
    private readonly bossDrops: BossDropsRepository,
    private readonly dropBoxes: DropBoxesRepository,
    private readonly crystalPrices: CrystalPricesRepository,
    private readonly worlds: WorldsRepository,
    private readonly spendCatalog: SpendCatalogRepository,
    private readonly symbolCosts: SymbolCostsRepository,
    private readonly contents: ContentsRepository,
    private readonly enhancementCosts: EnhancementCostsRepository,
    private readonly mvpGrades: MvpGradesRepository,
    private readonly huntingGrounds: HuntingGroundsRepository,
    private readonly huntLoot: HuntLootRepository,
    private readonly hexaMatrix: HexaMatrixRepository,
    private readonly faqs: FaqsRepository,
    private readonly cashbookCategories: CashbookCategoriesRepository,
    private readonly assets: AssetsRepository,
    private readonly imageCrops: ImageCropsRepository,
    private readonly appImages: AppImagesRepository,
    private readonly items: ItemsRepository,
    private readonly packs: AssetPacks,
    private readonly cuts: ImageCuts,
    @Inject(DB) private readonly db: Db,
  ) {}

  /** 켜면서 응답을 만드는 함수. 기다리지 않아 다른 경로는 곧바로 받고, 그사이 온 game-data 요청은 이 만들기를 함께 기다린다 */
  onApplicationBootstrap(): void {
    this.response().catch((error: unknown) => {
      this.logger.warn(
        `켜면서 게임 데이터 응답을 만들지 못했습니다. 다음 요청이 다시 만듭니다: ${(error as Error).message}`,
      )
    })
  }

  /**
   * 응답 몸 JSON 과 그 해시 ETag, 몸을 gzip 으로 줄인 것. 칸 시각이 같고 담은 지 5분 안이면 담아 둔 것을 낸다.
   *
   * 요청마다 몸을 만들면 304 로 끝나는 요청도 칸을 다 읽고 1MB 를 직렬화해서 몰리는 때 서버가 막힌다.
   */
  async response(): Promise<{ body: string; etag: string; gzipped: Buffer }> {
    const stamp = await this.stamps.get('stamp', () => gameDataStamp(this.db))
    const built = this.built
    if (built !== null && built.stamp === stamp && Date.now() - built.builtAt < MAX_AGE_MS)
      return built
    return this.build(stamp)
  }

  /** 응답을 다시 만드는 함수. 이미 만드는 중이면 그것을 함께 기다린다. 요청마다 따로 만들면 몰리는 때 같은 부하가 난다 */
  private build(stamp: string): Promise<Built> {
    if (this.building !== null) return this.building
    const builtAt = Date.now()
    this.building = this.snapshot()
      .then(async (snapshot) => {
        const body = JSON.stringify(snapshot)
        const next: Built = {
          stamp,
          builtAt,
          body,
          etag: `"${createHash('sha1').update(body).digest('hex')}"`,
          gzipped: await gzipped(body),
        }
        this.built = next
        return next
      })
      .finally(() => {
        this.building = null
      })
    return this.building
  }

  async snapshot(): Promise<GameDataSnapshot> {
    const [
      bosses,
      gameRules,
      bossDrops,
      dropBoxes,
      crystalPrices,
      worlds,
      spendCatalog,
      symbolCosts,
      contents,
      enhancementCosts,
      mvpGrades,
      huntingGrounds,
      huntLoot,
      hexaMatrix,
      faqs,
      cashbookCategories,
      assets,
      imageCrops,
      appImages,
      items,
      needs,
    ] = await Promise.all([
      this.bosses.section(),
      this.gameRules.section(),
      this.bossDrops.section(),
      this.dropBoxes.section(),
      this.crystalPrices.section(),
      this.worlds.section(),
      this.spendCatalog.section(),
      this.symbolCosts.section(),
      this.contents.section(),
      this.enhancementCosts.section(),
      this.mvpGrades.section(),
      this.huntingGrounds.section(),
      this.huntLoot.section(),
      this.hexaMatrix.section(),
      this.faqs.section(),
      this.cashbookCategories.section(),
      this.assets.section(),
      this.imageCrops.section(),
      this.appImages.section(),
      this.items.section(),
      this.assets.needs(),
    ])
    // 묶음이 자른 그림을 담아야 하므로 자르기가 먼저다.
    const { files, webFiles } = await this.cuts.filesOf(assets.files, imageCrops.imageCrops, needs)
    return {
      bosses,
      gameRules,
      bossDrops,
      dropBoxes,
      crystalPrices,
      worlds,
      spendCatalog,
      cashbookCategories,
      symbolCosts,
      contents,
      enhancementCosts,
      mvpGrades,
      huntingGrounds,
      huntLoot,
      hexaMatrix,
      faqs,
      assets: { ...assets, files, webFiles, pack: await this.packs.packOf(files) },
      imageCrops: {
        ...imageCrops,
        imageCrops: imageCrops.imageCrops.filter((crop) => !WEB_CROP_TYPES.includes(crop.type)),
      },
      appImages,
      items,
    }
  }
}
