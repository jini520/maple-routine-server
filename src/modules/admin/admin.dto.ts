import { z } from 'zod'

import { BOSS_CYCLES, BOSS_DIFFICULTIES } from '../bosses/bosses.dto'
import {
  CONTENT_CATEGORIES,
  CONTENT_CHECK_TYPES,
  CONTENT_CYCLES,
  CONTENT_TYPES,
  SHARE_SCOPES,
} from '../contents/contents.repository'
import { PERIOD_TEXT } from '../crystal-prices/period-boundary'
import {
  POTENTIAL_GRADES,
  POTENTIAL_RESET_TYPES,
} from '../enhancement-costs/enhancement-costs.repository'
import { FAQ_KEY } from '../faqs/faqs.repository'
import { FORCE_TYPES } from '../hunting-grounds/hunting-grounds.repository'
import { MVP_GRADES } from '../mvp-grades/mvp-grades.repository'
import { CASHBOOK_ENTRY_TYPES } from '../cashbook-categories/cashbook-categories.repository'
import { HUNT_LOOT_TYPES } from '../hunt-loot/hunt-loot.repository'
import { SPEND_CURRENCIES, SPEND_REWARD_TYPES } from '../spend-catalog/spend-catalog.repository'
import { USAGE_RETENTION_DAYS } from '../usage-events/usage-events.purge.job'

/** 보스를 연다. key 는 bosses 표에 있어야 하고 날짜는 KST YYYY-MM-DD 다. */
export const openBody = z.object({
  boss: z.string().min(1),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
})
export type OpenBody = z.infer<typeof openBody>

export const rowId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)

/** 알림 문구. 비우면 공지 제목과 본문을 쓴다. 본문은 FCM 의 4KB 안에 들게 200자다. */
const pushText = z.object({
  title: z.string().min(1).max(100).nullish(),
  body: z.string().min(1).max(200).nullish(),
})

/** 공지 본문 마크다운. 그림 한 줄이 주소만 80자 남짓이라 그림이 많은 설명서가 들어가게 10,000자다. */
const noticeMarkdown = z.string().min(1).max(10_000)

/** 공지를 쓴다. publishAt 이 있으면 그 시각에 올리고, push 가 있으면 올리는 시각에 알린다. */
export const noticeCreateBody = z.object({
  title: z.string().min(1).max(200),
  markdown: noticeMarkdown,
  link: z.url().nullish(),
  publishAt: z.iso.datetime({ offset: true }).nullish(),
  push: pushText.nullish(),
})
export type NoticeCreateBody = z.infer<typeof noticeCreateBody>

/** 고친다. 예약한 공지는 publishAt 으로 올릴 시각을 바꾼다. push 는 올라간 공지면 지금 다시 보내고, 예약한 공지면 올라갈 때 보낸다. */
export const noticeUpdateBody = z.object({
  title: z.string().min(1).max(200),
  markdown: noticeMarkdown,
  link: z.url().nullish(),
  publishAt: z.iso.datetime({ offset: true }).nullish(),
  push: pushText.nullish(),
})
export type NoticeUpdateBody = z.infer<typeof noticeUpdateBody>

/** 저장 전에 마크다운이 어떤 블록이 되는지 본다. */
export const noticePreviewBody = z.object({ markdown: noticeMarkdown })
export type NoticePreviewBody = z.infer<typeof noticePreviewBody>

/** 앱의 snake_case key. 아이템 · 보스가 같은 모양이다. */
export const snakeKey = z.string().regex(/^[a-z][a-z0-9_]*$/)

/**
 * 드롭 가격 보기의 필터. 비우면 전부다. limit · offset 은 줄 목록에만 쓴다.
 * source 는 all · box · direct · unknown, 또는 상자 하나의 아이템 key 다. 넷 다 key 모양이라 key 하나로 받는다.
 */
export const dropPriceQuery = z.object({
  itemKey: z.string().min(1).max(200).optional(),
  periodCode: z
    .string()
    .regex(/^[WM]\d{6}$/)
    .optional(),
  source: snakeKey.max(100).default('all'),
  limit: z.coerce.number().int().min(1).max(1000).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})
export type DropPriceQuery = z.infer<typeof dropPriceQuery>

/** 대시보드 기간. 보관 기간보다 길게 물으면 비어 있는 날만 늘어난다. 기간을 안 주면 그 화면이 처음 여는 기간이다. */
const dashboardDays = (initial: number) =>
  z.coerce.number().int().min(1).max(USAGE_RETENTION_DAYS).default(initial)
const USERS_DAYS = 7
const USAGE_DAYS = 7

export const usageQuery = z.object({ days: dashboardDays(USAGE_DAYS) })
export type UsageQuery = z.infer<typeof usageQuery>

/** 사용자 화면. 플랫폼을 고르면 사건으로 세는 값만 그 플랫폼으로 센다. */
export const usersQuery = z.object({
  days: dashboardDays(USERS_DAYS),
  // 사용 기록은 아직 iOS · Android 만 온다(usage-events.dto).
  platform: z.enum(['ios', 'android']).optional(),
})
export type UsersQuery = z.infer<typeof usersQuery>

/** 사용 로그 화면에서 고른 화면 하나. 이름은 앱 라우트 이름이다. */
export const screenQuery = z.object({
  days: dashboardDays(USAGE_DAYS),
  name: z.string().min(1).max(64),
})
export type ScreenQuery = z.infer<typeof screenQuery>

/**
 * 난이도 줄 하나의 본문. 난이도는 경로가 든다. 주기와 유효 기간은 새 줄을 더할 때만 적는다. 있는 줄에서는 요구 레벨만
 * 바뀌고, 유효 기간은 period 끝점으로 고친다.
 */
export const requiredLevelBody = z
  .object({
    cycle: z.enum(BOSS_CYCLES),
    requiredLevel: z.number().int().min(1),
    validFrom: z.string().regex(PERIOD_TEXT).nullish(),
    validUntil: z.string().regex(PERIOD_TEXT).nullish(),
  })
  .refine((d) => d.validFrom == null || d.validUntil == null || d.validFrom < d.validUntil, {
    message: '끝이 시작보다 뒤여야 한다',
    path: ['validUntil'],
  })
export type RequiredLevelBody = z.infer<typeof requiredLevelBody>

/** 보스 줄인 이름 하나의 본문. 앞뒤 공백은 걷는다. 빈 이름은 앱이 표 전체를 거절한다. */
export const shortNameBody = z.object({ shortName: z.string().trim().min(1).max(100) })
export type ShortNameBody = z.infer<typeof shortNameBody>

/** 드롭 시세의 범위. 장비는 거래권 key, 소비는 월드 key 다. */
export const dropMarketQuery = z.object({
  kind: z.enum(['equipment', 'consumable']).default('equipment'),
  key: snakeKey.max(50).default('general'),
})
export type DropMarketQuery = z.infer<typeof dropMarketQuery>
/** 시세 하나. ring 이 없으면 반지가 아닌 아이템이다. */
export const dropMarketItemQuery = dropMarketQuery.extend({
  item: z.string().min(1).max(200),
  ring: z.coerce.number().int().min(0).max(10).optional(),
})
export type DropMarketItemQuery = z.infer<typeof dropMarketItemQuery>

/** KST 기간 글자. 없으면 null 이다. */
const periodText = z.string().regex(PERIOD_TEXT).nullish()
const levelRange = <T extends { ringLevelMin?: number | null; ringLevelMax?: number | null }>(
  b: T,
) =>
  (b.ringLevelMin == null) === (b.ringLevelMax == null) &&
  (b.ringLevelMin == null || b.ringLevelMin <= (b.ringLevelMax ?? 0))
const LEVEL_MESSAGE = '레벨 범위는 둘 다 있거나 둘 다 없고, min 이 max 를 안 넘는다'

export const dropBoxCreateBody = z
  .object({
    item: snakeKey,
    ringLevelMin: z.number().int().min(1).nullish(),
    ringLevelMax: z.number().int().min(1).nullish(),
  })
  .refine(levelRange, { message: LEVEL_MESSAGE })
export type DropBoxCreateBody = z.infer<typeof dropBoxCreateBody>
export const dropBoxLevelsBody = z
  .object({
    ringLevelMin: z.number().int().min(1).nullish(),
    ringLevelMax: z.number().int().min(1).nullish(),
  })
  .refine(levelRange, { message: LEVEL_MESSAGE })
export type DropBoxLevelsBody = z.infer<typeof dropBoxLevelsBody>
export const boxContentBody = z.object({ item: snakeKey })
export const moveBody = z.object({ direction: z.enum(['up', 'down']) })
export type MoveBody = z.infer<typeof moveBody>

export const bossDropQuery = z.object({ boss: snakeKey, difficulty: z.enum(BOSS_DIFFICULTIES) })
export type BossDropQuery = z.infer<typeof bossDropQuery>
export const bossDropCreateBody = z.object({
  boss: snakeKey,
  difficulty: z.enum(BOSS_DIFFICULTIES),
  category: z.enum(['fixed', 'equipment', 'consumable']),
  item: snakeKey,
  /** 고정 보상의 개수. */
  quantity: z.number().int().min(1).max(1_000_000).nullish(),
  validFrom: periodText,
  validUntil: periodText,
})
export type BossDropCreateBody = z.infer<typeof bossDropCreateBody>
export const bossDropUpdateBody = bossDropCreateBody.pick({
  quantity: true,
  validFrom: true,
  validUntil: true,
})
export type BossDropUpdateBody = z.infer<typeof bossDropUpdateBody>

export const crystalPriceBody = z.object({
  priceMeso: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  validFrom: periodText,
})
export type CrystalPriceBody = z.infer<typeof crystalPriceBody>
export const maxPartySizeBody = z.object({
  maxPartySize: z.number().int().min(1).max(6).nullable(),
})
export type MaxPartySizeBody = z.infer<typeof maxPartySizeBody>

export const worldCreateBody = z.object({
  key: snakeKey,
  name: z.string().min(1).max(50),
  emblemAssetId: z.string().uuid().nullish(),
  isChallengers: z.boolean().default(false),
  isEvent: z.boolean().default(false),
  /** 거래권 key. null 이면 시세에서 빠진다. */
  tradeGroupKey: snakeKey.max(50).nullable().default('general'),
})
export type WorldCreateBody = z.infer<typeof worldCreateBody>
// 고칠 때 기본값을 두면 거래권을 안 보낸 요청이 핼리오스 · 에오스를 general 로 되돌린다.
export const worldUpdateBody = worldCreateBody
  .omit({ key: true })
  .extend({ tradeGroupKey: snakeKey.max(50).nullable().optional() })
export type WorldUpdateBody = z.infer<typeof worldUpdateBody>

/** 달력에 있는 KST 날짜 글자. 2025-13-01 처럼 형식만 맞는 날은 거른다. */
const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (text) => {
      const date = new Date(`${text}T00:00:00Z`)
      return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === text
    },
    { message: '달력에 없는 날이다' },
  )
/** 월드가 열린 기간. validUntil 은 닫힌 다음 날이라 validFrom 보다 뒤다. */
export const worldPeriodBody = z
  .object({ validFrom: calendarDate, validUntil: calendarDate })
  .refine((b) => b.validUntil > b.validFrom, { message: 'validUntil 은 validFrom 보다 뒤다' })
export type WorldPeriodBody = z.infer<typeof worldPeriodBody>

/* ── 지출 카탈로그 ── */

/** 관세율(%) · 세라자르 주화 판매가 · 메소마켓 수수료율(%). game_rules 의 줄 셋이다. */
export const spendGroupCreateBody = z.object({
  key: snakeKey,
  name: z.string().min(1).max(50),
  /** 지출 분류의 key. 수입 분류는 리포지토리가 막는다. */
  category: snakeKey,
  cardTitle: z.string().min(1).max(50),
  isActive: z.boolean().default(true),
})
export type SpendGroupCreateBody = z.infer<typeof spendGroupCreateBody>
export const spendGroupUpdateBody = spendGroupCreateBody.omit({ key: true })
export type SpendGroupUpdateBody = z.infer<typeof spendGroupUpdateBody>

/** 그림은 아이템 그림이거나 지역 아이콘이고 그림 줄 id 로 받는다. */
export const spendTileCreateBody = z.object({
  key: snakeKey,
  name: z.string().min(1).max(50),
  iconAssetId: z.string().uuid().nullish(),
})
export type SpendTileCreateBody = z.infer<typeof spendTileCreateBody>
export const spendTileUpdateBody = spendTileCreateBody.omit({ key: true })
export type SpendTileUpdateBody = z.infer<typeof spendTileUpdateBody>

/** 항목 하나. 축 값과 추가 리워드 종류를 함께 받아 통째로 갈아 끼운다. 모양 검사는 리포지토리가 한다. */
const spendItemBase = z.object({
  key: snakeKey,
  group: snakeKey,
  tile: snakeKey,
  name: z.string().min(1).max(100),
  tier: z.string().min(1).max(50).nullish(),
  currency: z.enum(SPEND_CURRENCIES),
  unitPrice: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullish(),
  unit: z.string().min(1).max(10),
  maxQuantity: z.number().int().min(1).nullish(),
  rewardCoinQuantity: z.number().int().min(1).nullish(),
  validFrom: periodText,
  validUntil: periodText,
  options: z
    .array(z.object({ axis: z.string().min(1).max(20), value: z.string().min(1).max(50) }))
    .max(5)
    .default([]),
  rewardTypes: z.array(z.enum(SPEND_REWARD_TYPES)).max(2).default([]),
})
/** 유효 기간의 순서. 기간을 든 표가 모두 valid_from · valid_until 칸이다. */
const periodOrder = (d: { validFrom?: string | null; validUntil?: string | null }) =>
  d.validFrom == null || d.validUntil == null || d.validFrom < d.validUntil
const PERIOD_MESSAGE = { message: '끝이 시작보다 뒤여야 한다', path: ['validUntil'] }
export const spendItemCreateBody = spendItemBase.refine(periodOrder, PERIOD_MESSAGE)
export type SpendItemCreateBody = z.infer<typeof spendItemCreateBody>
export const spendItemUpdateBody = spendItemBase
  .omit({ key: true, group: true })
  .refine(periodOrder, PERIOD_MESSAGE)
export type SpendItemUpdateBody = z.infer<typeof spendItemUpdateBody>

export const spendRewardTypeKey = z.enum(SPEND_REWARD_TYPES)
export const spendRewardTypeUpdateBody = z.object({ name: z.string().min(1).max(20) })
export type SpendRewardTypeUpdateBody = z.infer<typeof spendRewardTypeUpdateBody>

/* ── 가계부 분류 ── */

export const cashbookEntryType = z.enum(CASHBOOK_ENTRY_TYPES)
export const cashbookCategoryCreateBody = z.object({
  entryType: cashbookEntryType,
  key: snakeKey,
  name: z.string().min(1).max(30),
  cardTitle: z.string().min(1).max(30),
  iconAssetId: z.string().uuid(),
  description: z.string().max(50).default(''),
  unit: z.string().min(1).max(10).nullish(),
})
export type CashbookCategoryCreateBody = z.infer<typeof cashbookCategoryCreateBody>
export const cashbookCategoryUpdateBody = cashbookCategoryCreateBody.omit({
  entryType: true,
  key: true,
})
export type CashbookCategoryUpdateBody = z.infer<typeof cashbookCategoryUpdateBody>
export const cashbookItemTypeUpdateBody = z.object({
  name: z.string().min(1).max(20),
  unit: z.string().min(1).max(10).nullish(),
  hasTariff: z.boolean(),
})
export type CashbookItemTypeUpdateBody = z.infer<typeof cashbookItemTypeUpdateBody>

/* ── 사냥 전리품 ── */

const huntLootBase = z.object({
  key: snakeKey,
  type: z.enum(HUNT_LOOT_TYPES),
  name: z.string().min(1).max(30),
  iconAssetId: z.string().uuid(),
  npcPriceMeso: z.number().int().min(1).max(2_000_000_000).nullish(),
  validFrom: periodText,
  validUntil: periodText,
})
/** NPC 가격은 소비에만 있고 소비에는 반드시 있다. 앱이 이 값으로 단가를 채운다. */
const npcPriceShape = (b: { type: string; npcPriceMeso?: number | null }) =>
  (b.type === 'consumable') === (b.npcPriceMeso != null)
export const huntLootCreateBody = huntLootBase
  .refine(periodOrder, PERIOD_MESSAGE)
  .refine(npcPriceShape, {
    message: 'NPC 가격은 소비에만 있고 소비에는 반드시 있다',
    path: ['npcPriceMeso'],
  })
export type HuntLootCreateBody = z.infer<typeof huntLootCreateBody>
/** 아이템 화면에서 아이템에 붙이는 전리품 칸. 이름 · 그림은 아이템의 것을 쓴다. */
export const huntLootRoleBody = huntLootBase
  .pick({ type: true, npcPriceMeso: true, validFrom: true, validUntil: true })
  .refine(periodOrder, PERIOD_MESSAGE)
  .refine(npcPriceShape, {
    message: 'NPC 가격은 소비에만 있고 소비에는 반드시 있다',
    path: ['npcPriceMeso'],
  })
/** 종류는 기록의 폼을 정해 못 바꾼다. 가격과 종류가 맞는지는 표의 CHECK 가 본다. */
export const huntLootUpdateBody = huntLootBase
  .omit({ key: true, type: true })
  .refine(periodOrder, PERIOD_MESSAGE)
export type HuntLootUpdateBody = z.infer<typeof huntLootUpdateBody>

/* ── 심볼 비용 ── */

const symbolGroupBase = z.object({
  key: snakeKey,
  name: z.string().min(1).max(50),
  maxLevel: z.number().int().min(2).max(100),
  defaultFromLevel: z.number().int().min(1),
  defaultToLevel: z.number().int().min(2),
})
const rangeOk = (g: { maxLevel: number; defaultFromLevel: number; defaultToLevel: number }) =>
  g.defaultFromLevel < g.defaultToLevel && g.defaultToLevel <= g.maxLevel
const RANGE_MESSAGE = { message: '기본 범위는 시작 < 끝 ≤ 만렙이다' }
export const symbolGroupCreateBody = symbolGroupBase.refine(rangeOk, RANGE_MESSAGE)
export type SymbolGroupCreateBody = z.infer<typeof symbolGroupCreateBody>
export const symbolGroupUpdateBody = symbolGroupBase
  .omit({ key: true })
  .refine(rangeOk, RANGE_MESSAGE)
export type SymbolGroupUpdateBody = z.infer<typeof symbolGroupUpdateBody>

export const symbolCreateBody = z.object({
  key: snakeKey,
  group: snakeKey,
  name: z.string().min(1).max(50),
  requiredLevel: z.number().int().min(1),
  iconAssetId: z.string().uuid(),
})
export type SymbolCreateBody = z.infer<typeof symbolCreateBody>
export const symbolUpdateBody = symbolCreateBody.omit({ key: true, group: true })
export type SymbolUpdateBody = z.infer<typeof symbolUpdateBody>

/** 강화 전 레벨 여럿의 새 비용. 시작은 전부 같다. 첫 줄은 비워도 된다. */
export const symbolCostsBody = z.object({
  validFrom: periodText,
  costs: z
    .array(
      z.object({
        fromLevel: z.number().int().min(1),
        costMeso: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
      }),
    )
    .min(1)
    .max(100),
})
export type SymbolCostsBody = z.infer<typeof symbolCostsBody>

/* ── 헥사 매트릭스 ── */

const hexaText = (max: number) => z.string().trim().min(1).max(max)
const fragmentCount = z.number().int().min(0).max(2_000_000_000)

/** 고칠 때는 칸 전부를 받는다. 빠진 칸을 기본값으로 채우면 기본 종류가 몰래 풀린다. */
const hexaTypeBase = z.object({
  key: snakeKey,
  name: hexaText(30),
  /** 넥슨 hexa_core_type 글자. */
  apiType: hexaText(30),
  isDefault: z.boolean(),
  maxLevel: z.number().int().min(1).max(100),
  iconAssetId: z.string().uuid(),
})
export const hexaTypeCreateBody = hexaTypeBase.extend({
  isDefault: z.boolean().default(false),
  maxLevel: z.number().int().min(1).max(100).default(30),
})
export type HexaTypeCreateBody = z.infer<typeof hexaTypeCreateBody>
export const hexaTypeUpdateBody = hexaTypeBase.omit({ key: true })
export type HexaTypeUpdateBody = z.infer<typeof hexaTypeUpdateBody>

/** 종류의 비용 줄 전부. 레벨이 0 부터 만렙 - 1 까지 꼭 한 번씩인지는 만렙을 아는 리포지토리가 본다. */
export const hexaCostsBody = z.object({
  costs: z
    .array(
      z.object({
        fromLevel: z.number().int().min(0),
        fragmentQuantity: fragmentCount,
        solErdaQuantity: fragmentCount,
      }),
    )
    .min(1)
    .max(100),
})
export type HexaCostsBody = z.infer<typeof hexaCostsBody>

/** 넥슨 character_class 글자. */
export const hexaJobBody = z.object({ name: hexaText(50) })
export type HexaJobBody = z.infer<typeof hexaJobBody>

/** 넥슨 응답의 코어 이름은 끝에 공백이 붙어 올 때가 있어 걷어서 적는다. */
export const hexaCoreCreateBody = z.object({
  jobId: z.string().uuid(),
  name: hexaText(100),
  typeKey: snakeKey,
  iconAssetId: z.string().uuid(),
})
export type HexaCoreCreateBody = z.infer<typeof hexaCoreCreateBody>
export const hexaCoreUpdateBody = hexaCoreCreateBody.omit({ jobId: true })
export type HexaCoreUpdateBody = z.infer<typeof hexaCoreUpdateBody>

/** 활성화 비용을 모르는 스탯은 비운다. 앱이 활성화 체크를 막는다. */
export const hexaStatCreateBody = z.object({
  key: snakeKey,
  name: hexaText(30),
  activationFragmentQuantity: fragmentCount.nullish(),
})
export type HexaStatCreateBody = z.infer<typeof hexaStatCreateBody>
export const hexaStatUpdateBody = hexaStatCreateBody.omit({ key: true })
export type HexaStatUpdateBody = z.infer<typeof hexaStatUpdateBody>

/* ── 컨텐츠 ── */

/** 분류의 글자 · 태그 · 주간 최대 횟수 · 공유 차례. key 는 ENUM 이라 경로가 든다. 태그는 글자와 숨김 중 하나다. */
export const contentCategoryUpdateBody = z
  .object({
    name: z.string().min(1).max(50),
    countTag: z.string().min(1).max(50).nullish(),
    hidesCountTag: z.boolean().default(false),
    weeklyMaxCount: z.number().int().min(1).nullish(),
    sharedSortOrder: z.number().int().min(0).nullish(),
  })
  .refine((c) => c.countTag == null || !c.hidesCountTag, {
    message: '태그는 글자와 숨김 중 하나다',
    path: ['hidesCountTag'],
  })
export type ContentCategoryUpdateBody = z.infer<typeof contentCategoryUpdateBody>
export const contentCategoryParam = z.enum(CONTENT_CATEGORIES)

/** 컨텐츠 한 줄. 분류는 key, 그림은 그림 줄 id 다. 카드 그림은 지도와 초상 중 하나다. */
const contentBase = z.object({
  key: snakeKey,
  cycle: z.enum(CONTENT_CYCLES),
  apiName: z.string().min(1).max(100),
  category: z.enum(CONTENT_CATEGORIES),
  name: z.string().min(1).max(100),
  shortName: z.string().min(1).max(100),
  countTag: z.string().min(1).max(50).nullish(),
  type: z.enum(CONTENT_TYPES),
  checkType: z.enum(CONTENT_CHECK_TYPES),
  /** 완료로 세는 횟수. 완료 조건이 count_only 인 줄만 적는다. */
  maxCount: z.number().int().min(1).nullish(),
  requiredLevel: z.number().int().min(1).nullish(),
  validFrom: periodText,
  validUntil: periodText,
  shareScope: z.enum(SHARE_SCOPES).default('character'),
  backgroundMapAssetId: z.string().uuid().nullish(),
  backgroundPortraitAssetId: z.string().uuid().nullish(),
  regionIconAssetId: z.string().uuid().nullish(),
})
/** 규칙은 key · 주기를 안 보므로 더하기와 고치기가 같은 검사를 쓴다. */
type ContentRuleShape = Omit<z.infer<typeof contentBase>, 'key' | 'cycle'>
const contentRules = <T extends z.ZodType<ContentRuleShape>>(schema: T) =>
  schema
    .refine(periodOrder, PERIOD_MESSAGE)
    .refine((c) => c.backgroundMapAssetId == null || c.backgroundPortraitAssetId == null, {
      message: '그림은 지도와 초상 중 하나다',
      path: ['backgroundPortraitAssetId'],
    })
    .refine((c) => (c.checkType === 'count_only') === (c.maxCount != null), {
      message: '최대 횟수는 완료 조건이 count_only 인 줄에만 적는다',
      path: ['maxCount'],
    })
export const contentCreateBody = contentRules(contentBase)
export type ContentCreateBody = z.infer<typeof contentCreateBody>
export const contentUpdateBody = contentRules(contentBase.omit({ key: true, cycle: true }))
export type ContentUpdateBody = z.infer<typeof contentUpdateBody>

/* ── 강화 비용 · MVP 등급 ── */

/** 규칙 셋. 감정비용 무료 상한 · 감정비용 계수 · 파괴 방지 추가분(%). game_rules 의 줄 셋이다. */
export const potentialTypeParam = z.enum(POTENTIAL_RESET_TYPES)
export const potentialGradeParam = z.enum(POTENTIAL_GRADES)
export const minRequiredLevelParam = z.coerce.number().int().min(1)
export const fromStarParam = z.coerce.number().int().min(0)
export const costBody = z.object({ costMeso: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) })
export type CostBody = z.infer<typeof costBody>
const meso = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
/** 구간 하나. 등급 넷을 한 번에 받는다. */
export const potentialBandBody = z.object({
  type: potentialTypeParam,
  minRequiredLevel: z.number().int().min(1),
  costs: z.object({ rare: meso, epic: meso, unique: meso, legendary: meso }),
})
export type PotentialBandBody = z.infer<typeof potentialBandBody>
export const starforceStepBody = z.object({
  exponent: z.number().min(0).max(10),
  divisor: z.number().int().min(1),
})
export type StarforceStepBody = z.infer<typeof starforceStepBody>
/** 슈페리얼 계열 key. 앱이 장비의 seriesKey 로 가리킨다. */
export const superiorSeriesKeyParam = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)
/** 계열의 이름과 스타포스 1회 비용. 칸이 integer 라 그 상한을 넘지 않는다. */
const superiorSeriesFields = z.object({
  name: z.string().trim().min(1).max(40),
  starforceCostMeso: z.number().int().min(1).max(2_147_483_647),
})
export const superiorSeriesBody = superiorSeriesFields.extend({ key: superiorSeriesKeyParam })
export type SuperiorSeriesBody = z.infer<typeof superiorSeriesBody>
export const superiorSeriesUpdateBody = superiorSeriesFields
export type SuperiorSeriesUpdateBody = z.infer<typeof superiorSeriesUpdateBody>
/** 슈페리얼 장비. 이름은 넥슨 응답의 장비 이름 그대로다. */
export const superiorItemBody = z.object({
  name: z.string().trim().min(1).max(100),
  seriesKey: superiorSeriesKeyParam,
})
export type SuperiorItemBody = z.infer<typeof superiorItemBody>
export const superiorItemNameParam = z.string().trim().min(1).max(100)
/** 슈페리얼 장비의 그림. 그림 고르개가 고른 그림의 id 다. */
export const superiorItemIconBody = z.object({ iconAssetId: z.string().uuid() })
export type SuperiorItemIconBody = z.infer<typeof superiorItemIconBody>

export const mvpGradeParam = z.enum(MVP_GRADES)
export const mvpGradeUpdateBody = z.object({
  name: z.string().min(1).max(20),
  auctionFeePercent: z.number().int().min(0).max(100),
  starforceDiscountPercent: z.number().int().min(0).max(100),
})
export type MvpGradeUpdateBody = z.infer<typeof mvpGradeUpdateBody>

/* ── 사냥터 ── */

export const huntingRegionCreateBody = z.object({
  key: snakeKey,
  name: z.string().min(1).max(50),
  forceType: z.enum(FORCE_TYPES),
  iconAssetId: z.string().uuid().nullish(),
})
export type HuntingRegionCreateBody = z.infer<typeof huntingRegionCreateBody>
export const huntingRegionUpdateBody = huntingRegionCreateBody.omit({ key: true })
export type HuntingRegionUpdateBody = z.infer<typeof huntingRegionUpdateBody>

/** 사냥터 하나. 몬스터 레벨은 하나 이상이고 겹치지 않는다. 모양 검사(지역 key 접두 · 이름 유일)는 리포지토리가 한다. */
const huntingGroundBase = z.object({
  key: snakeKey,
  region: snakeKey,
  name: z.string().min(1).max(100),
  requiredForce: z.number().int().min(0),
  mobQuantity: z.number().int().min(1),
  mobLevels: z.array(z.number().int().min(1).max(400)).min(1).max(5),
})
const distinctLevels = (g: { mobLevels: number[] }) =>
  new Set(g.mobLevels).size === g.mobLevels.length
const LEVELS_MESSAGE = { message: '같은 레벨은 못 겹친다', path: ['mobLevels'] }
export const huntingGroundCreateBody = huntingGroundBase.refine(distinctLevels, LEVELS_MESSAGE)
export type HuntingGroundCreateBody = z.infer<typeof huntingGroundCreateBody>
export const huntingGroundUpdateBody = huntingGroundBase
  .omit({ key: true, region: true })
  .refine(distinctLevels, LEVELS_MESSAGE)
export type HuntingGroundUpdateBody = z.infer<typeof huntingGroundUpdateBody>
export const huntingGroundPopularBody = z.object({ isPopular: z.boolean() })
export type HuntingGroundPopularBody = z.infer<typeof huntingGroundPopularBody>

/* ── FAQ ── */

/** 묶음 key. 앱이 화면의 물음표에 단 값과 같아야 한다. */
export const faqKey = z.string().max(60).regex(FAQ_KEY)
export const faqSheetCreateBody = z.object({ key: faqKey, title: z.string().trim().min(1).max(50) })
export type FaqSheetCreateBody = z.infer<typeof faqSheetCreateBody>
export const faqSheetUpdateBody = faqSheetCreateBody.omit({ key: true })
export type FaqSheetUpdateBody = z.infer<typeof faqSheetUpdateBody>

/** 답 글의 문단을 빈 줄 하나로 맞춘다. 문단마다 앞뒤 공백을 걷고 빈 문단은 버린다. 앱이 빈 줄에서 문단을 나눈다. */
function paragraphs(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p !== '')
    .join('\n\n')
}
/** 문항 하나. 답은 관리 화면의 글 한 칸이다. */
export const faqItemBody = z.object({
  question: z.string().trim().min(1).max(200),
  answer: z
    .string()
    .max(5000)
    .transform(paragraphs)
    .refine((answer) => answer !== '', { message: '답은 문단이 하나 이상이어야 한다' }),
})
export type FaqItemBody = z.infer<typeof faqItemBody>

/* ── 게임 규칙 ── */

/** 규칙 아홉 가운데 바꿀 것만. 하나는 있어야 한다. */
export const gameRulesBody = z
  .object({
    weeklyBossSelectionLimit: z.number().int().min(1),
    weeklyCrystalSaleLimit: z.number().int().min(1),
    defaultMaxPartySize: z.number().int().min(1).max(6),
    spendTariffPercent: z.number().int().min(0).max(100),
    rewardCoinPriceMeso: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    // 100 이면 앱이 메포 지출을 메소로 바꿀 때 0 으로 나눈다.
    mesoMarketFeePercent: z.number().int().min(0).max(99),
    cubeAppraisalFreeMaxLevel: z.number().int().min(0).max(300),
    cubeAppraisalCoefficient: z.number().int().min(0),
    starforceDestroyDefenceSurchargePercent: z.number().int().min(0).max(1000),
  })
  .partial()
  .strict()
  .refine((b) => Object.keys(b).length > 0, { message: '바꿀 규칙이 없다' })
export type GameRulesBody = z.infer<typeof gameRulesBody>
