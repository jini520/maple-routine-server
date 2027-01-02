/**
 * Model. 서버의 표와 ENUM 전부다. 마이그레이션은 이 선언에서 `drizzle-kit generate` 가 뽑는다.
 *
 * PK 는 항상 uuid 한 칸이고 자연키는 UNIQUE 제약이다. 봉한 값은 version‖iv‖tag‖cipher 한 칸이다.
 */
import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  customType,
  foreignKey,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSequence,
  type PgColumn,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea'
  },
})

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' })

/**
 * 기록 표의 변경 번호 순번. 서버 전체에서 하나다. 기기는 주인마다 마지막으로 받은 번호를 기억하고 그보다 큰 줄만 받는다.
 * 마이그레이션이 `change_seq` 칸을 가진 표마다 트리거 `bump_change_seq` 를 걸어, 줄을 넣거나 고칠 때마다 다음 값을 적는다.
 * 쓰는 코드가 번호를 잊으면 그 줄을 다른 기기가 받지 못하기 때문이다. 새 기록 표를 만드는 마이그레이션도 트리거를 건다.
 * 고친 시각 말고 바뀐 칸이 없는 고치기는 번호와 고친 시각을 둔다. 같은 값을 다시 올린 줄이 모든 기기의 받기로 되돌아가지 않게
 * 하려는 것이다(마이그레이션 0070). 딸린 줄만 바뀐 기록은 `sync-write.ts` 의 `bumpChangeSeq` 로 번호를 올린다.
 */
export const recordChangeSeq = pgSequence('record_change_seq')

/** 지운 줄에 표식을 남기는 기록 표의 동기화 칸 넷. 표식이 선 줄은 다른 기기가 받아 지운 뒤 180일이 지나면 지운다. */
const syncColumns = () => ({
  changeSeq: bigint('change_seq', { mode: 'number' })
    .notNull()
    .default(sql`nextval('record_change_seq')`),
  deletedAt: timestamptz('deleted_at'),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

/**
 * 삭제 표식이 선 줄의 변경 번호 색인. 180일 뒤 지우기가 이 색인으로 표식이 선 줄만 훑는다. 표식이 선 줄만 담아 작고, 없으면 큰
 * 기록 표를 지우기마다 다 훑는다.
 */
const deletedChangeSeqIndex = (table: string, t: { changeSeq: PgColumn; deletedAt: PgColumn }) =>
  index(`${table}_deleted_change_seq_idx`)
    .on(t.changeSeq)
    .where(sql`${t.deletedAt} IS NOT NULL`)

/**
 * 180일 뒤 지우기가 표식이 선 기록 줄을 지운 한 번. 받기는 가장 큰 `max_change_seq` 를 알려 주고, 기기는 그 값이 바뀌었을 때만
 * 번호가 그보다 작은 주인을 비운다. 줄을 지우면 그 줄의 번호가 남지 않아 따로 적는다.
 */
export const deletedRowPurges = pgTable('deleted_row_purges', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** 그 지우기가 지운 줄의 가장 큰 변경 번호 */
  maxChangeSeq: bigint('max_change_seq', { mode: 'number' }).notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

/** ENUM 인 것은 text 면 틀려도 에러가 아니라 14일 뒤 갱신 실패로 나기 때문이다. */
export const platformEnum = pgEnum('platform', ['ios', 'android', 'web'])
export const noticeTypeEnum = pgEnum('notice_type', ['app', 'game', 'event', 'update', 'cashshop'])
/** 앱 BOSS_DIFFICULTIES 그대로. 넥슨 API 값이고 선언 순서가 정렬 순서다. */
export const bossDifficultyEnum = pgEnum('boss_difficulty', [
  'easy',
  'normal',
  'hard',
  'chaos',
  'extreme',
])
/** 난이도의 주기. 시즌 보스인지는 주기가 아니라 `bosses.is_season_boss` 가 말한다. */
export const bossCycleEnum = pgEnum('boss_cycle', ['weekly', 'monthly'])
/** 드롭 표의 분류. 앱 DROP_CATEGORIES 그대로이고 선언 순서가 화면 순서다. */
export const dropCategoryEnum = pgEnum('drop_category', ['fixed', 'equipment', 'consumable'])

/** 사람. 넥슨 계정 줄을 들고, 한 사람이 넥슨 계정을 여럿 가질 수 있다. 세션은 사람을 가리킨다. */
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
  /** 계정 삭제를 요청한 때. 30일 뒤 밤 일이 행을 지운다. NULL 이면 예약이 없다. */
  deletionRequestedAt: timestamptz('deletion_requested_at'),
})

/**
 * 넥슨 ID 하나. 같은 넥슨 ID 의 넥슨 로그인과 로그인 없이 쓰는 키는 한 줄이다. 메이플 ID 는 maple_ids 가 든다. 메이플 ID 가 다른
 * 줄과 겹치면 같은 넥슨 ID 라 한 줄로 합친다.
 */
export const nexonAccounts = pgTable(
  'nexon_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 넥슨 uid 의 SHA-256 16진. 플랫폼을 가로질러 같다. 넥슨 로그인으로 확인한 계정만 값이 있다. */
    uidHash: text('uid_hash').unique(),
    /** 다른 사람에게 알려 줄 추천인 코드. 로그인 계정에만 있다. */
    referralCode: text('referral_code').unique(),
    /**
     * 서버 전환 때 옛 DB 에서 옮긴 계정 줄인지. 옛 DB 의 계정은 모두 앱이 만들어, 추적 캐릭터 줄이 없으면 휴대폰이 아직 처음
     * 동기화를 하지 않은 것이다. 웹이 그 사람에게 휴대폰에서 먼저 올리라고 안내한다. 줄을 합치면 하나라도 참이면 참이다.
     */
    isFromOldDb: boolean('is_from_old_db').notNull().default(false),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('nexon_accounts_user_id_idx').on(t.userId),
    check(
      'nexon_accounts_referral_code_login_only',
      sql`(${t.uidHash} IS NOT NULL) = (${t.referralCode} IS NOT NULL)`,
    ),
  ],
)

/**
 * 넥슨 계정의 메이플 ID 하나. 메이플 ID 는 넥슨 계정 하나에만 속해 서버 전체에서 한 줄이다. 앱이 알려 주는 값이라
 * 증명은 아니다. 목록에서 빠져도 지우지 않는다. 다른 넥슨 ID 로 옮겨 가지 않아 남겨도 부딪치지 않는다.
 */
export const mapleIds = pgTable(
  'maple_ids',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nexonAccountId: uuid('nexon_account_id')
      .notNull()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    /** 넥슨 `character/list` 의 `account_id` 의 SHA-256 16진. 요청 헤더 `x-maple-id-hash` 와 같은 값이다. */
    hash: text('hash').notNull().unique(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [index('maple_ids_nexon_account_id_idx').on(t.nexonAccountId)],
)

/**
 * 넥슨 로그인이 다른 넥슨 계정을 부계정으로 등록한 것 한 건. 부계정은 로그인 하나에만 붙는다. 어느 쪽 계정 줄이 지워져도
 * 함께 지워진다.
 */
export const subAccountRegistrations = pgTable(
  'sub_account_registrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    loginNexonAccountId: uuid('login_nexon_account_id')
      .notNull()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    subNexonAccountId: uuid('sub_nexon_account_id')
      .notNull()
      .unique()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('sub_account_registrations_login_idx').on(t.loginNexonAccountId),
    check(
      'sub_account_registrations_not_self',
      sql`${t.loginNexonAccountId} <> ${t.subNexonAccountId}`,
    ),
  ],
)

/** 추천 하나. 추천받은 계정이 추천인을 한 번만 넣으므로 그 칸이 UNIQUE 다. */
export const referrals = pgTable(
  'referrals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    referredNexonAccountId: uuid('referred_nexon_account_id')
      .notNull()
      .unique()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    /** 추천한 계정이 지워지면 비운다. 줄이 남아야 추천받은 계정이 다른 코드를 다시 넣지 못한다. */
    referrerNexonAccountId: uuid('referrer_nexon_account_id').references(() => nexonAccounts.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('referrals_not_self', sql`${t.referredNexonAccountId} <> ${t.referrerNexonAccountId}`),
  ],
)

export const nexonSessions = pgTable(
  'nexon_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 앱이 든 값의 sha256. 원본은 저장하지 않는다. */
    hash: bytea('hash').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** 갱신도 같은 자격 쌍으로 해야 넥슨이 받는다. */
    platform: platformEnum('platform').notNull(),
    /** 봉한 넥슨 액세스 토큰. */
    sealedAccessToken: bytea('sealed_access_token').notNull(),
    accessExpiresAt: timestamptz('access_expires_at').notNull(),
    /** 봉한 넥슨 갱신 토큰. */
    sealedRefreshToken: bytea('sealed_refresh_token').notNull(),
    refreshExpiresAt: timestamptz('refresh_expires_at').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    /** 이 세션으로 요청이 마지막으로 온 때. 오래 쓰지 않은 세션을 운영에서 가려낸다. */
    lastUsedAt: timestamptz('last_used_at').notNull().defaultNow(),
  },
  (t) => [
    index('nexon_sessions_user_id_idx').on(t.userId),
    index('nexon_sessions_refresh_expires_at_idx').on(t.refreshExpiresAt),
  ],
)

export const nexonLoginAttempts = pgTable(
  'nexon_login_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 넥슨에 넘기고 콜백으로 돌아오는 값. 로그에 적히므로 비밀이 아니다. */
    state: text('state').notNull().unique(),
    /** sha256(redeem_key). 원본은 앱만 든다. */
    redeemHash: bytea('redeem_hash').notNull().unique(),
    /** sha256(receipt). 콜백이 만들고 원본은 돌아오는 길로만 간다. */
    receiptHash: bytea('receipt_hash').unique(),
    platform: platformEnum('platform').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    /** 시작부터 10분. */
    expiresAt: timestamptz('expires_at').notNull(),
    /** 콜백이 집은 시각. 한 번 집힌 state 는 다시 못 쓴다. */
    claimedAt: timestamptz('claimed_at'),
    /** 콜백이 봉한 시각. 되묻는 60초 창과 상태 판정이 여기 걸린다. */
    sealedAt: timestamptz('sealed_at'),
    sessionSealed: bytea('session_sealed'),
    sessionId: uuid('session_id').references(() => nexonSessions.id, { onDelete: 'set null' }),
  },
  (t) => [index('nexon_login_attempts_expires_at_idx').on(t.expiresAt)],
)

export const notices = pgTable(
  'notices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 앱이 받는 공지의 id. 운영자 공지는 쓴 시각, 넥슨 공지는 종류와 넥슨 id 를 이은 글자다. 푸시와 기기의 닫은 공지가 든다. */
    key: text('key').notNull().unique(),
    type: noticeTypeEnum('type').notNull(),
    title: text('title').notNull(),
    /** 넥슨 공지는 NULL. */
    body: text('body'),
    /** 운영자 공지와 썬데이 메이플만. */
    blocks: jsonb('blocks'),
    /** 운영자가 쓴 마크다운. 고칠 때 이 원문을 다시 연다. 넥슨 공지와 마크다운 이전의 운영자 공지는 NULL. */
    markdown: text('markdown'),
    link: text('link'),
    /** 배너 그림 주소. 넥슨 이벤트 · 캐시샵 목록이 주는 넥슨 이미지 서버의 주소다. 나머지는 NULL. */
    thumbnailUrl: text('thumbnail_url'),
    publishedAt: timestamptz('published_at').notNull(),
    /** 이벤트 · 캐시샵의 기간. 썬데이 메이플은 상세의 기간이다. 캐시샵 상시 판매와 나머지 분류는 NULL. */
    startsAt: timestamptz('starts_at'),
    endsAt: timestamptz('ends_at'),
    /** 예약 발송. */
    scheduledAt: timestamptz('scheduled_at'),
    /** NULL 이면 알림을 안 쐈다. */
    sentAt: timestamptz('sent_at'),
    pushTitle: text('push_title'),
    pushBody: text('push_body'),
    /** 넥슨 공지를 마지막으로 받은 시각. 30일이 지나면 지운다. 운영자 공지는 NULL. */
    fetchedAt: timestamptz('fetched_at'),
    /** 썬데이 메이플 상세를 마지막으로 받은 시각. 목록에 있는 동안 다시 받는다. */
    detailFetchedAt: timestamptz('detail_fetched_at'),
  },
  (t) => [
    index('notices_published_at_idx').on(t.publishedAt.desc(), t.id.desc()),
    index('notices_type_published_at_idx').on(t.type, t.publishedAt.desc(), t.id.desc()),
    index('notices_scheduled_at_idx')
      .on(t.scheduledAt)
      .where(sql`${t.scheduledAt} IS NOT NULL AND ${t.sentAt} IS NULL`),
  ],
)

export const bosses = pgTable('bosses', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** 영어 이름표. 넥슨 응답의 보스 이름을 보스에 맞출 때 쓴다. 기록은 이 값이 아니라 줄 id 로 가리킨다. */
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  shortName: text('short_name').notNull(),
  /** 시즌 보스는 주간 선택 한도에서 빠진다. 난이도가 아니라 보스의 성질이다. */
  isSeasonBoss: boolean('is_season_boss').notNull(),
  /** 초상 그림. 쓰는 그림은 지울 수 없다. */
  portraitAssetId: uuid('portrait_asset_id')
    .notNull()
    .references(() => assets.id),
  /** 배열 순서가 곧 화면 순서다. */
  sortOrder: integer('sort_order').notNull(),
  /** 유효 기간. KST 글자 그대로. 없으면 처음부터 · 끝없이. 끝난 보스는 지우지 않고 끝을 적는다. 앱이 기간 첫날로 판정한다. */
  validFrom: text('valid_from'),
  validUntil: text('valid_until'),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

/** 보스 한 난이도가 줄 하나. 같은 보스의 다른 난이도는 다른 줄이고 boss_id 가 같다. */
export const bossDifficulties = pgTable(
  'boss_difficulties',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bossId: uuid('boss_id')
      .notNull()
      .references(() => bosses.id, { onDelete: 'cascade' }),
    difficulty: bossDifficultyEnum('difficulty').notNull(),
    /** 같은 보스라도 난이도마다 주기가 다를 수 있어 보스가 아니라 난이도에 둔다. */
    cycle: bossCycleEnum('cycle').notNull(),
    requiredLevel: integer('required_level').notNull(),
    /** 결정석을 나누는 파티 인원 상한. NULL 이면 game_rules 의 default_max_party_size 다. */
    maxPartySize: integer('max_party_size'),
    /** 난이도의 유효 기간. 보스의 기간과 겹치는 범위만 유효하다. 새로 생긴 난이도가 시작을 든다. */
    validFrom: text('valid_from'),
    validUntil: text('valid_until'),
  },
  (t) => [
    unique('boss_difficulties_boss_difficulty_unique').on(t.bossId, t.difficulty),
    // 수익 건이 난이도와 보스를 함께 가리켜, 난이도 줄과 어긋난 보스가 들어가지 못하게 한다.
    unique('boss_difficulties_id_boss_unique').on(t.id, t.bossId),
  ],
)

/**
 * 게임 규칙. 규칙마다 칸이고 줄은 하나뿐이다. 규칙을 더할 때는 칸을 더한다.
 *
 * 줄이 하나라 게임 데이터 `gameRules` 칸의 updatedAt 은 이 줄의 updated_at 이다.
 */
export const gameRules = pgTable('game_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  weeklyBossSelectionLimit: integer('weekly_boss_selection_limit').notNull(),
  weeklyCrystalSaleLimit: integer('weekly_crystal_sale_limit').notNull(),
  defaultMaxPartySize: integer('default_max_party_size').notNull(),
  spendTariffPercent: integer('spend_tariff_percent').notNull(),
  rewardCoinPriceMeso: bigint('reward_coin_price_meso', { mode: 'number' }).notNull(),
  mesoMarketFeePercent: integer('meso_market_fee_percent').notNull(),
  cubeAppraisalFreeMaxLevel: integer('cube_appraisal_free_max_level').notNull(),
  cubeAppraisalCoefficient: integer('cube_appraisal_coefficient').notNull(),
  starforceDestroyDefenceSurchargePercent: integer(
    'starforce_destroy_defence_surcharge_percent',
  ).notNull(),
})

/** 운영자가 한 보스의 직접 완료를 열어 둔 기간 하나. */
export const bossManualCompletionPeriods = pgTable(
  'boss_manual_completion_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bossId: uuid('boss_id')
      .notNull()
      .references(() => bosses.id),
    /** 여는 날 KST YYYY-MM-DD. */
    fromDate: text('from_date').notNull(),
    openedAt: timestamptz('opened_at').notNull().defaultNow(),
    /** NULL 이면 열려 있다. */
    closedAt: timestamptz('closed_at'),
  },
  (t) => [
    // 열린 줄만 보스당 하나다. 닫은 줄은 남아 이력이 된다.
    uniqueIndex('boss_manual_completion_periods_open_unique')
      .on(t.bossId)
      .where(sql`${t.closedAt} IS NULL`),
  ],
)

/**
 * 사용자가 적은 드롭 판매가 한 건. 시세를 재는 데만 쓴다. 줄 id 는 그 판매가가 나온 드롭(`boss_drops`)의 id 이고, 서버가 가격을
 * 적은 드롭을 받을 때 같은 처리 안에서 적는다. 시세는 사람마다 한 표로 세므로 사람 줄을 적고, 계정을 삭제하면 사람만 비우고 줄은
 * 남긴다. 기기끼리 맞추는 표가 아니라 변경 번호가 없다.
 */
export const dropSalePrices = pgTable(
  'drop_sale_prices',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** 판 아이템. 반지는 레벨 줄, 상자에서 나온 연마석은 따로 둔 줄이다. 시세는 같은 물건 연결을 따라 원래 아이템으로 모은다. */
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    /** 판 월드. 시세를 재는 범위가 된다. 월드를 모르는 옛 줄은 비어 있고 어느 시세에도 들지 않는다. */
    worldId: uuid('world_id').references(() => worlds.id),
    /** 판매 총액. 내 몫이 아니다. */
    salePriceMeso: bigint('sale_price_meso', { mode: 'number' }).notNull(),
    /** 가격을 적은 시각. 시세의 거래 시각이다. */
    pricedAt: timestamptz('priced_at').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('drop_sale_prices_priced_at_idx').on(t.pricedAt),
    index('drop_sale_prices_user_id_idx').on(t.userId),
  ],
)

/**
 * 표마다 마지막으로 바뀐 시각. GET /v1/game-data 의 칸이 든 updatedAt 이다.
 *
 * 줄의 updated_at 최댓값으로 내면 줄을 지운 것이 안 보인다. 그래서 쓰기마다 이 표의 줄을 민다.
 */
export const gameDataSectionUpdates = pgTable('game_data_section_updates', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

/** 그림 분류. 서버 코드의 고정 목록이고 선언 순서에 뜻은 없다. 옛 경로(`bosses/bellona.webp`)의 폴더에서 왔다. */
export const assetCategoryEnum = pgEnum('asset_category', [
  'skill',
  'item',
  'item_ring',
  'boss',
  'map',
  'map_icon',
  'world',
  'mvp',
  'force',
  'character',
  'drop_effect_screen',
  'drop_effect_pre',
  'drop_effect_loop',
  'drop_effect_end',
])

/**
 * 앱이 받는 그림 한 장. 게임 데이터 표의 그림 칸이 이 줄의 id 를 가리킨다.
 * 파일은 디스크에 내용 해시 이름(`<sha256>.<extension>`)으로 있다. 그림을 바꾸면 이 줄의 해시만 바뀐다.
 */
export const assets = pgTable(
  'assets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    category: assetCategoryEnum('category').notNull(),
    /** 확장자를 뗀 파일 이름. 관리 화면이 `name` 과 쓰는 곳의 이름이 모두 없을 때 보인다. */
    fileName: text('file_name').notNull(),
    /** `png` · `webp` · `jpg`. 디스크의 파일 이름을 만들 때 쓴다. */
    extension: text('extension').notNull(),
    /** 소문자 hex 64글자. 유일하지 않다. 내용이 같은 그림이 여러 줄일 수 있다. */
    sha256: text('sha256').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    /** 픽셀. 앱이 크롭 · 연출 배치를 원래 크기로 계산한다. 내려받은 파일은 그 자리에서 크기를 모른다. */
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    /** 운영자가 적는 이름. 비면 그 그림을 쓰는 곳의 이름을 보인다. 앱에는 내지 않는다. */
    name: text('name'),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  // 확장자만 다른 같은 이름의 그림이 있어 확장자까지 기준에 넣는다.
  (t) => [
    unique('assets_category_file_name_extension_unique').on(t.category, t.fileName, t.extension),
  ],
)

/**
 * 그림이 놓이는 곳의 모양. 값이 같은 그림이라도 놓이는 곳마다 잘 보이는 자리가 달라 크롭이 갈린다. `_tile` 둘은 웹 스케줄러 타일(136 × 74)
 * 이고 웹만 쓴다.
 */
export const imageCropTypeEnum = pgEnum('image_crop_type', [
  'boss_portrait',
  'boss_portrait_icon',
  'daily_quest_region',
  'boss_portrait_tile',
  'daily_quest_region_tile',
])

/** 그림을 자르는 폭과 위치. 운영자가 눈으로 맞춘다. 앱은 폭을 `<폭>% auto`, 위치를 `<가로>% <세로>%` 로 그린다. */
export const imageCrops = pgTable(
  'image_crops',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: imageCropTypeEnum('type').notNull(),
    /** 자를 그림. 보스 초상이나 지역 지도다. */
    assetId: uuid('asset_id')
      .notNull()
      .references(() => assets.id),
    /** 그림의 폭. 놓이는 자리의 폭에 대한 % 다. */
    widthPercent: numeric('width_percent', { mode: 'number' }).notNull(),
    positionXPercent: numeric('position_x_percent', { mode: 'number' }).notNull(),
    positionYPercent: numeric('position_y_percent', { mode: 'number' }).notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [unique('image_crops_type_asset_unique').on(t.type, t.assetId)],
)

/**
 * 붙일 게임 데이터 표가 없는 앱 그림. key 는 앱이 그림을 찾는 이름이고 앱 코드가 든다. 드롭 연출 프레임은
 * `drop_effect_<단계>_<번호>` 라 key 가 단계와 차례를 든다.
 */
export const appImages = pgTable('app_images', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  assetId: uuid('asset_id')
    .notNull()
    .references(() => assets.id),
})

/** 아이템 묶음의 종류. 앱이 가계부 아이템 종류를 정하고 시세가 범위를 가르는 key 라 관리 화면에서 더하지 않는다. */
export const itemGroupTypeEnum = pgEnum('item_group_type', [
  'equipment',
  'accessory',
  'consumable',
  'etc',
  'cash',
])

/**
 * 아이템 묶음. 분류의 둘째 단이고 관리 화면의 아이템 화면에서 더하고 고친다. 첫 단인 종류는 enum 이다. key 는 앱이 고르기
 * 목록을 거르는 데 써서 못 바꾼다.
 */
export const itemGroups = pgTable(
  'item_groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull().unique(),
    type: itemGroupTypeEnum('type').notNull(),
    /** 소비 · 기타에 `보스 전리품` 이 하나씩 있어 이름은 종류 안에서만 유일하다. */
    name: text('name').notNull(),
    /** 같은 종류 안의 차례. */
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [unique('item_groups_type_name_unique').on(t.type, t.name)],
)

/**
 * 아이템 표 하나. 드롭 아이템 · 강화 장비 · 사냥 전리품 · 반지 레벨 줄이 모두 여기 한 줄이다. 기록이 줄을 가리켜 key 는 못
 * 바꾸고 줄을 지우지 않는다.
 */
export const items = pgTable(
  'items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull().unique(),
    /** 띄어 쓴 게임 표기. NFC · 공백 제거 뒤에도 표 전체에서 유일하다(쓰기 검사). 같은 물건으로 이은 줄만 원래 줄과 같다. */
    name: text('name').notNull(),
    /** 묶음. 아직 안 정했으면 NULL 이다. */
    groupId: uuid('group_id').references(() => itemGroups.id),
    /** 그림. 없으면 앱이 자리 그림을 그린다. */
    iconAssetId: uuid('icon_asset_id').references(() => assets.id),
    /** 고가 아이템. 드롭 연출과 최고가 위젯이 본다. */
    isValuable: boolean('is_valuable').notNull().default(false),
    /** 착용 레벨. 강화 장비만 든다. NULL 은 모른다는 뜻이고 0 이 아니다. 그 장비의 스타포스는 안 매기고 건수만 센다. */
    requiredLevel: integer('required_level'),
    /** 드롭 기록 시트 · 드롭 가격이 쓰는 아이템. */
    isDrop: boolean('is_drop').notNull().default(false),
    /** 앱이 강화 기록의 장비 이름에서 찾는 장비. */
    isEquipment: boolean('is_equipment').notNull().default(false),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'items_required_level_positive',
      sql`${t.requiredLevel} IS NULL OR ${t.requiredLevel} >= 1`,
    ),
  ],
)

/** 반지 한 레벨이 아이템 한 줄이다. 이 표는 그 줄이 어느 반지의 몇 레벨인지 적는다. 레벨 줄 하나에 줄 하나다. */
export const ringLevelItems = pgTable(
  'ring_level_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    itemId: uuid('item_id')
      .notNull()
      .unique()
      .references(() => items.id),
    ringItemId: uuid('ring_item_id')
      .notNull()
      .references(() => items.id),
    ringLevel: smallint('ring_level').notNull(),
  },
  (t) => [
    unique('ring_level_items_ring_level_unique').on(t.ringItemId, t.ringLevel),
    check('ring_level_items_level_positive', sql`${t.ringLevel} >= 1`),
    check('ring_level_items_not_self', sql`${t.itemId} <> ${t.ringItemId}`),
  ],
)

/**
 * 줄은 다르지만 같은 물건인 아이템. 따로 둔 줄 하나에 줄이 하나다. 원래 줄은 다른 줄의 따로 둔 줄이 될 수 없다. 두 번
 * 이어지면 원래 아이템을 찾을 때마다 끝까지 따라가야 해서다. 다른 줄과 견줘야 해서 마이그레이션의 트리거가 막는다.
 */
export const sameItemLinks = pgTable(
  'same_item_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    itemId: uuid('item_id')
      .notNull()
      .unique()
      .references(() => items.id),
    originalItemId: uuid('original_item_id')
      .notNull()
      .references(() => items.id),
  },
  (t) => [check('same_item_links_not_self', sql`${t.itemId} <> ${t.originalItemId}`)],
)

/** 드롭 표. 보스 한 난이도의 보상 한 줄. sort_order 가 드롭 시트의 타일 차례다. */
export const bossDifficultyRewards = pgTable(
  'boss_difficulty_rewards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bossDifficultyId: uuid('boss_difficulty_id')
      .notNull()
      .references(() => bossDifficulties.id, { onDelete: 'cascade' }),
    category: dropCategoryEnum('category').notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    /** 고정 보상의 개수. 다른 분류는 NULL 이다. */
    quantity: integer('quantity'),
    /** KST 글자 그대로. YYYY-MM-DD 또는 YYYY-MM-DDTHH:mm. 앱의 기간 판정이 문자열 비교다. */
    validFrom: text('valid_from'),
    validUntil: text('valid_until'),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    // 드롭 기록은 한 수익 건에서 같은 아이템이 한 줄이라 분류만 다른 줄을 두면 둘을 가르지 못한다.
    unique('boss_difficulty_rewards_row_unique')
      .on(t.bossDifficultyId, t.itemId, t.validFrom)
      .nullsNotDistinct(),
  ],
)

/** 랜덤 상자. 반지 상자는 레벨 범위를 들고 장신구 상자는 둘 다 NULL 이다. */
export const dropBoxes = pgTable(
  'drop_boxes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    itemId: uuid('item_id')
      .notNull()
      .unique()
      .references(() => items.id),
    ringLevelMin: integer('ring_level_min'),
    ringLevelMax: integer('ring_level_max'),
  },
  (t) => [
    check('drop_boxes_level_pair', sql`(${t.ringLevelMin} IS NULL) = (${t.ringLevelMax} IS NULL)`),
    check(
      'drop_boxes_level_order',
      sql`${t.ringLevelMin} IS NULL OR ${t.ringLevelMin} <= ${t.ringLevelMax}`,
    ),
  ],
)

/** 상자 내용물. sort_order 가 상자를 열면 서는 후보 차례다. */
export const dropBoxContents = pgTable(
  'drop_box_contents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    boxId: uuid('box_id')
      .notNull()
      .references(() => dropBoxes.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [unique('drop_box_contents_box_item_unique').on(t.boxId, t.itemId)],
)

/** 결정석 가격. 한 조합에 기간 줄이 여럿이고 until 이 없는 줄이 지금 가격이다. */
export const bossCrystalPrices = pgTable(
  'boss_crystal_prices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bossDifficultyId: uuid('boss_difficulty_id')
      .notNull()
      .references(() => bossDifficulties.id, { onDelete: 'cascade' }),
    /** 1인 기준 정가. 모르는 조합은 줄을 안 넣는다. */
    priceMeso: bigint('price_meso', { mode: 'number' }).notNull(),
    validFrom: text('valid_from'),
    validUntil: text('valid_until'),
  },
  (t) => [
    unique('boss_crystal_prices_pair_from_unique')
      .on(t.bossDifficultyId, t.validFrom)
      .nullsNotDistinct(),
  ],
)

/** 장비를 관세 내고 서로 거래할 수 있는 월드 묶음. 장비 시세를 이 단위로 센다. 서버 코드가 key 로 가른다. */
export const tradeGroups = pgTable('trade_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
})

/** 월드 마스터 표. 챌린저스 넷은 월드마다 줄이고 엠블럼만 같이 쓴다. */
export const worlds = pgTable('worlds', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  /** API world_name 표기. 보이는 이름이다. */
  name: text('name').notNull(),
  /** 엠블럼 그림. 스페셜은 없다. */
  emblemAssetId: uuid('emblem_asset_id').references(() => assets.id),
  /** 시즌 보스를 보이고 월드 리프를 묻는 월드. */
  isChallengers: boolean('is_challengers').notNull().default(false),
  /** 재화에 가치가 없어 강화 지출에서 빼는 월드. */
  isEvent: boolean('is_event').notNull().default(false),
  /**
   * 거래권. 챌린저스는 시즌마다 붙는 거래권이 달라 운영자가 고친다. NULL 이면 시세에서 빠진다. 앱의 게임 데이터에는 안 싣는다.
   */
  tradeGroupId: uuid('trade_group_id').references(() => tradeGroups.id),
  /** 배열 순서가 곧 화면 순서다. */
  sortOrder: integer('sort_order').notNull(),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

/**
 * 한 월드가 열려 있던 기간 하나. 이벤트 · 챌린저스 월드는 같은 이름으로 다시 열려 여러 줄이다. 경계의 뜻은 보스 기간과
 * 같고, 같은 월드의 기간은 안 겹친다.
 */
export const worldOpenPeriods = pgTable(
  'world_open_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id, { onDelete: 'cascade' }),
    /** KST `YYYY-MM-DD`. 연 날이다. */
    validFrom: text('valid_from').notNull(),
    /** 닫힌 다음 날이라 기간에 안 든다. */
    validUntil: text('valid_until').notNull(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [unique('world_open_periods_world_from_unique').on(t.worldId, t.validFrom)],
)

/** 가계부 기록이 수입인지 지출인지. */
export const cashbookEntryTypeEnum = pgEnum('cashbook_entry_type', ['income', 'spend'])

/**
 * 가계부의 분류. 기록이 (entry_type, key) 로 가리켜 지우지 않는다. key 는 관리 화면에서 더하므로 ENUM 이 아니다.
 * 앱이 입력 폼을 모르는 key 는 분류 목록에 이름만 서고 못 고른다.
 */
export const cashbookCategories = pgTable(
  'cashbook_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entryType: cashbookEntryTypeEnum('entry_type').notNull(),
    key: text('key').notNull(),
    name: text('name').notNull(),
    /** 묶음이 없는 분류의 하루 목록 카드 첫 줄. 묶음이 있는 분류는 묶음의 card_title 을 쓴다. */
    cardTitle: text('card_title').notNull(),
    /** 그림. 앱에는 파일 이름을 iconFile 로 낸다. */
    iconAssetId: uuid('icon_asset_id')
      .notNull()
      .references(() => assets.id),
    /** 분류 카드에만 서는 한 줄. */
    description: text('description').notNull(),
    /** 묶음이 없는 분류의 수량 단위(사냥의 소재 등). NULL 은 수량이 없거나 항목 · 종류가 단위를 든다. */
    unit: text('unit'),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [unique('cashbook_categories_entry_type_key_unique').on(t.entryType, t.key)],
)

/** 아이템 구매 · 판매의 종류. 게임 인벤토리 탭 이름이다. 수량과 관세가 이 값으로 갈린다. */
export const cashbookItemTypes = pgTable('cashbook_item_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  /** 수량 단위. NULL 이면 수량이 없다(장비). */
  unit: text('unit'),
  /** 월드 간 거래가 되는 종류만 구매 관세가 붙는다. */
  hasTariff: boolean('has_tariff').notNull(),
  sortOrder: integer('sort_order').notNull(),
})

/** 사냥 전리품의 종류. 앱 코드가 이 값으로 판매 폼을 갈라 ENUM 이다. */
export const huntLootTypeEnum = pgEnum('hunt_loot_type', ['fragment', 'consumable', 'event'])

/** 가계부 사냥 전리품 판매의 아이템. 기록이 아이템 줄을 가리켜 지우지 않고, 이벤트가 끝나면 valid_until 로 닫는다. */
export const huntLootItems = pgTable(
  'hunt_loot_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 아이템. key · 이름 · 그림은 아이템 표에 있다. */
    itemId: uuid('item_id')
      .notNull()
      .unique()
      .references(() => items.id),
    type: huntLootTypeEnum('type').notNull(),
    /** NPC 에 파는 소비 아이템의 개당 가격. 앱이 단가를 채우고 수수료를 안 뗀다. */
    npcPriceMeso: integer('npc_price_meso'),
    /** KST 글자 그대로. 앱이 적는 날짜로 판정한다. */
    validFrom: text('valid_from'),
    validUntil: text('valid_until'),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    check(
      'hunt_loot_items_npc_price',
      sql`(${t.type} = 'consumable') = (${t.npcPriceMeso} IS NOT NULL) AND (${t.npcPriceMeso} IS NULL OR ${t.npcPriceMeso} > 0)`,
    ),
  ],
)

export const spendCurrencyEnum = pgEnum('spend_currency', ['maple_point', 'meso'])
/** 에픽던전 추가 리워드를 받는 종류. 앱 코드가 이 값으로 갈려 ENUM 이다. 이름은 spend_reward_types 가 든다. */
export const spendRewardTypeEnum = pgEnum('spend_reward_type', ['exp', 'sol_erda'])

/** 추가 리워드 종류의 이름. 카드에도 이 이름이 선다. */
export const spendRewardTypes = pgTable('spend_reward_types', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: spendRewardTypeEnum('key').notNull().unique(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').notNull(),
})

/** 지출 목록의 제목 한 줄. is_active 가 열기 · 닫기 스위치다. 날짜로 판정하지 않는다. */
export const spendGroups = pgTable('spend_groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  /** 지출 분류만 가리킨다. 리포지토리가 entry_type 을 본다. */
  cashbookCategoryId: uuid('cashbook_category_id')
    .notNull()
    .references(() => cashbookCategories.id),
  /** 하루 목록 카드 첫 줄. */
  cardTitle: text('card_title').notNull(),
  /** 앱에서 지금 고를 수 있는 묶음인가. 닫아도 그 묶음으로 적은 기록은 그대로다. */
  isActive: boolean('is_active').notNull().default(true),
  sortOrder: integer('sort_order').notNull(),
})

/** 지출 목록의 한 칸. 같은 타일의 항목이 한 칸으로 접힌다. */
export const spendTiles = pgTable('spend_tiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  /** 아이템 그림이거나 지역 아이콘이다. 앱은 둘을 가르지 않는다. */
  iconAssetId: uuid('icon_asset_id').references(() => assets.id),
})

/** 지출 항목. 기록이 줄을 가리킨다. 가격 하나와 그 단위다. 지우지 않고 valid_until 로 닫는다. */
export const spendItems = pgTable(
  'spend_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull().unique(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => spendGroups.id),
    tileId: uuid('tile_id')
      .notNull()
      .references(() => spendTiles.id),
    /** 원본 이름. 하루 목록 카드에도 이 이름이 선다. */
    name: text('name').notNull(),
    /** 타일 안의 단계. 축 값(spend_item_options)을 든 항목은 NULL 이다. */
    tier: text('tier'),
    currency: spendCurrencyEnum('currency').notNull(),
    /** NULL 은 경매장 값이라 앱이 적을 때 친다. */
    unitPrice: bigint('unit_price', { mode: 'number' }),
    /** 회 · 개 · 포인트 · 시간. 수량 칸의 라벨이다. */
    unit: text('unit').notNull(),
    /** 기록 한 건의 수량 상한. */
    maxQuantity: integer('max_quantity'),
    /** 한 리워드 종류에서 받는 세라자르 주화 개수. 리워드 종류를 든 항목만 든다. */
    rewardCoinQuantity: integer('reward_coin_quantity'),
    /** KST 글자 그대로. 앱이 적는 날짜가 든 주간 기간의 첫날로 판정한다. */
    validFrom: text('valid_from'),
    validUntil: text('valid_until'),
    /** 묶음 안의 차례. 타일 차례는 첫 항목의 차례다. */
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    check('spend_items_unit_price_nonnegative', sql`${t.unitPrice} IS NULL OR ${t.unitPrice} >= 0`),
  ],
)

/** 축이 둘인 타일의 항목이 드는 축 값. 앱은 고른 값과 꼭 맞는 항목 하나를 찾는다. */
export const spendItemOptions = pgTable(
  'spend_item_options',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => spendItems.id, { onDelete: 'cascade' }),
    axis: text('axis').notNull(),
    value: text('value').notNull(),
  },
  (t) => [unique('spend_item_options_item_axis_unique').on(t.itemId, t.axis)],
)

/** 항목이 받을 수 있는 추가 리워드 종류. 가격을 안 바꾸고 종류마다 단계를 따로 고른다. */
export const spendItemRewardTypes = pgTable(
  'spend_item_reward_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => spendItems.id, { onDelete: 'cascade' }),
    rewardTypeId: uuid('reward_type_id')
      .notNull()
      .references(() => spendRewardTypes.id),
  },
  (t) => [unique('spend_item_reward_types_item_type_unique').on(t.itemId, t.rewardTypeId)],
)

/** 심볼 묶음. 아케인 · 어센틱 · 그랜드 어센틱. 만렙과 고르면 서는 기본 범위를 든다. */
export const symbolGroups = pgTable(
  'symbol_groups',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull().unique(),
    name: text('name').notNull(),
    maxLevel: integer('max_level').notNull(),
    /** 심볼을 고르면 폼에 처음 서는 강화 전 · 강화 후 레벨. */
    defaultFromLevel: integer('default_from_level').notNull(),
    defaultToLevel: integer('default_to_level').notNull(),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    check(
      'symbol_groups_default_range',
      sql`${t.defaultFromLevel} < ${t.defaultToLevel} AND ${t.defaultToLevel} <= ${t.maxLevel}`,
    ),
  ],
)

/** 심볼. key 는 기록의 item_key 이고 사냥터 표의 지역 key 와 같다. */
export const symbols = pgTable('symbols', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  groupId: uuid('group_id')
    .notNull()
    .references(() => symbolGroups.id),
  /** 넥슨 응답의 심볼 이름이 이것으로 끝나야 레벨이 맞춰진다. */
  name: text('name').notNull(),
  /** 착용 레벨. 캐릭터 레벨 이하인 것만 드롭다운에 선다. */
  requiredLevel: integer('required_level').notNull(),
  iconAssetId: uuid('icon_asset_id')
    .notNull()
    .references(() => assets.id),
  sortOrder: integer('sort_order').notNull(),
})

/** 심볼 한 레벨의 강화 비용. 결정석 가격처럼 한 조합(심볼 · 강화 전 레벨)에 기간 줄이 여럿이고 valid_until 이 없는 줄이 지금 값이다. */
export const symbolLevelCosts = pgTable(
  'symbol_level_costs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    symbolId: uuid('symbol_id')
      .notNull()
      .references(() => symbols.id, { onDelete: 'cascade' }),
    /** 강화 전 레벨. Lv.from_level → from_level+1 의 값이다. 1 부터 max_level - 1 까지. */
    fromLevel: integer('from_level').notNull(),
    costMeso: bigint('cost_meso', { mode: 'number' }).notNull(),
    validFrom: text('valid_from'),
    validUntil: text('valid_until'),
  },
  (t) => [
    unique('symbol_level_costs_row_unique')
      .on(t.symbolId, t.fromLevel, t.validFrom)
      .nullsNotDistinct(),
    check('symbol_level_costs_from_level_positive', sql`${t.fromLevel} >= 1`),
  ],
)

/** 직업 하나. 넥슨 character_class 이름이고, 모든 직업을 뜻하는 줄(전직업)이 하나 있다. */
export const jobs = pgTable(
  'jobs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull().unique(),
    /** 모든 직업이 함께 쓰는 코어가 가리키는 줄. 이름 글자로 찾으면 이름을 고쳤을 때 공용 코어가 목록에서 빠진다. */
    isAllJobs: boolean('is_all_jobs').notNull().default(false),
  },
  (t) => [
    // 둘이면 한 직업의 목록에 섞을 공용 코어를 어느 줄에서 가져올지 하나로 안 정해진다.
    uniqueIndex('jobs_all_jobs_unique')
      .on(t.isAllJobs)
      .where(sql`${t.isAllJobs}`),
  ],
)

/** 헥사 코어 종류 여섯. 레벨별 비용을 든다. 넥슨 타입(api_type)은 넷이라 종류를 하나로 가르지 못해 코어가 종류를 직접 가리킨다. */
export const hexaCoreTypes = pgTable(
  'hexa_core_types',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull().unique(),
    name: text('name').notNull(),
    /** 넥슨 hexamatrix 응답의 hexa_core_type 글자. '스킬 코어'. */
    apiType: text('api_type').notNull(),
    /** 표에 없는 코어를 넥슨 타입으로 맞출 때 쓰는 종류. */
    isDefault: boolean('is_default').notNull().default(false),
    maxLevel: integer('max_level').notNull().default(30),
    iconAssetId: uuid('icon_asset_id')
      .notNull()
      .references(() => assets.id),
    /** 한 직업의 코어 목록은 이 차례로 먼저 늘어놓는다. */
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    // 기본 종류가 둘이면 넥슨 타입으로 맞추는 종류가 하나로 안 정해진다.
    uniqueIndex('hexa_core_types_default_unique')
      .on(t.apiType)
      .where(sql`${t.isDefault}`),
    check('hexa_core_types_max_level_positive', sql`${t.maxLevel} >= 1`),
  ],
)

/** 헥사 코어 한 레벨의 강화 비용. 기간 줄 없이 종류 · 레벨마다 한 줄이다. */
export const hexaCoreLevelCosts = pgTable(
  'hexa_core_level_costs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    typeId: uuid('type_id')
      .notNull()
      .references(() => hexaCoreTypes.id, { onDelete: 'cascade' }),
    /** 강화 전 레벨. Lv.from_level → from_level+1 의 값이다. 0 부터 max_level - 1 까지. */
    fromLevel: integer('from_level').notNull(),
    fragmentQuantity: integer('fragment_quantity').notNull(),
    solErdaQuantity: integer('sol_erda_quantity').notNull(),
  },
  (t) => [
    unique('hexa_core_level_costs_type_from_level_unique').on(t.typeId, t.fromLevel),
    check('hexa_core_level_costs_from_level_nonnegative', sql`${t.fromLevel} >= 0`),
    check(
      'hexa_core_level_costs_quantities_nonnegative',
      sql`${t.fragmentQuantity} >= 0 AND ${t.solErdaQuantity} >= 0`,
    ),
  ],
)

/** 직업이 가진 헥사 코어 하나. 활성화 전 코어는 넥슨 응답에 없어 이 표로 고르는 목록을 세운다. */
export const hexaCores = pgTable(
  'hexa_cores',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 공용 코어는 전직업 줄을 가리킨다. */
    jobId: uuid('job_id')
      .notNull()
      .references(() => jobs.id),
    /** 넥슨 hexa_core_name. 이름이 같아도 직업마다 그림이 달라 직업 안에서만 겹치지 않는다. */
    name: text('name').notNull(),
    typeId: uuid('type_id')
      .notNull()
      .references(() => hexaCoreTypes.id),
    iconAssetId: uuid('icon_asset_id')
      .notNull()
      .references(() => assets.id),
    /** 같은 직업 · 같은 종류 안의 차례. hexamatrix 응답의 차례라 이름순으로 대신할 수 없다. */
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [unique('hexa_cores_job_name_unique').on(t.jobId, t.name)],
)

/** 헥사 스탯. 활성화 비용을 모르는 스탯은 NULL 이고 앱이 활성화 체크를 막는다. */
export const hexaStats = pgTable(
  'hexa_stats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull().unique(),
    name: text('name').notNull(),
    activationFragmentQuantity: integer('activation_fragment_quantity'),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    check(
      'hexa_stats_activation_nonnegative',
      sql`${t.activationFragmentQuantity} IS NULL OR ${t.activationFragmentQuantity} >= 0`,
    ),
  ],
)

/** 앱 화면의 FAQ 시트 하나. 묶음 목록이 ENUM 이 아니라 이 표의 줄이라 페이지가 늘면 줄만 더한다. */
export const faqSheets = pgTable(
  'faq_sheets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 앱이 화면에 단 값. 소문자 · 숫자 · 붙임표다. */
    key: text('key').notNull().unique(),
    title: text('title').notNull(),
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [check('faq_sheets_key_format', sql`${t.key} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`)],
)

/** FAQ 문항 하나. sort_order 는 묶음 안의 차례다. */
export const faqItems = pgTable('faq_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  sheetId: uuid('sheet_id')
    .notNull()
    .references(() => faqSheets.id, { onDelete: 'cascade' }),
  sortOrder: integer('sort_order').notNull(),
  question: text('question').notNull(),
  /** 블록 배열. 앱은 모르는 kind 의 블록만 버린다. */
  /** 답 글. 문단은 빈 줄로 나눈다. 앱이 빈 줄에서 문단을 나눠 그린다. */
  answer: text('answer').notNull(),
})

/** 컨텐츠 분류. 앱 CONTENT_CATEGORIES 의 key 집합 그대로다. 카드 모양 · 길드 판정 · 계열 한도가 이 값으로 갈린다. */
export const contentCategoryEnum = pgEnum('content_category', [
  'monster_park',
  'daily_quest',
  'epic_dungeon',
  'maple_union',
  'arcane_river_quest',
  'weekly_quest',
  'mu_lung_dojo',
  'guild',
])
/** 넥슨 응답의 daily_contents · weekly_contents 중 어디서 오는가. */
export const contentCycleEnum = pgEnum('content_cycle', ['daily', 'weekly'])
/** 카운트형(contents)과 퀘스트형(quest). 수동 모드 기본값과 완료 판정이 갈린다. */
export const contentTypeEnum = pgEnum('content_type', ['contents', 'quest'])

/** 넥슨 응답의 무엇을 보고 완료를 판정하는지. 넥슨의 type 은 둘인데 판정 방법은 넷이다. */
export const contentCheckTypeEnum = pgEnum('content_check_type', [
  'state_only',
  'count_only',
  'both',
  'score',
])
/** 진행이 누구와 공유되는가. 캐릭터 · 월드 · 계정. */
export const shareScopeEnum = pgEnum('share_scope', ['character', 'world', 'account'])

/** 분류의 글자 · 태그 · 한도 · 차례. ENUM 여덟과 일대일이라 줄을 더하고 지우는 것은 마이그레이션이다. */
export const contentCategories = pgTable(
  'content_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: contentCategoryEnum('key').notNull().unique(),
    /** 카드 라벨 · today 공유 위젯의 머리글. */
    name: text('name').notNull(),
    /** 분류의 참고 태그. 글자와 숨김 중 하나다. */
    countTag: text('count_tag'),
    hidesCountTag: boolean('hides_count_tag').notNull().default(false),
    /** 그 분류에서 한 주에 완료할 수 있는 횟수. 등록 여부와 무관하게 완료한 항목 수를 센다. */
    weeklyMaxCount: integer('weekly_max_count'),
    /** today 공유 위젯의 계열 차례. NULL 은 뒤에 선다. */
    sharedSortOrder: integer('shared_sort_order'),
    /** 관리 화면 주간 목록의 분류 차례. */
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    check('content_categories_tag_one', sql`${t.countTag} IS NULL OR NOT ${t.hidesCountTag}`),
    check(
      'content_categories_weekly_max_count_positive',
      sql`${t.weeklyMaxCount} IS NULL OR ${t.weeklyMaxCount} >= 1`,
    ),
  ],
)

/** 컨텐츠 한 줄. 캐시 · 추적 목록 · 공유 진행 기록이 줄을 가리켜 지우지 않는다. */
export const contents = pgTable(
  'contents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull().unique(),
    cycle: contentCycleEnum('cycle').notNull(),
    /** 넥슨 응답의 content_name. 앱이 NFC · 공백 제거 뒤 완전 일치로 줄을 찾는다. */
    apiName: text('api_name').notNull().unique(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => contentCategories.id),
    name: text('name').notNull(),
    /** 좁은 자리의 이름. 캐릭터 줄은 남은 스케줄, 공유 줄은 공유 컨텐츠 위젯에 쓴다. */
    shortName: text('short_name').notNull(),
    /** 카드 그림. 지도 배경과 보스 초상 중 하나다. */
    backgroundMapAssetId: uuid('background_map_asset_id').references(() => assets.id),
    backgroundPortraitAssetId: uuid('background_portrait_asset_id').references(() => assets.id),
    /** 지역 아이콘. 카드 이름 앞과 공유 컨텐츠 · 남은 스케줄 줄 앞에 선다. 비면 줄 앞은 배경 초상의 원형 아이콘이다. */
    regionIconAssetId: uuid('region_icon_asset_id').references(() => assets.id),
    /** 컨텐츠가 참고 태그를 덮는 글자. */
    countTag: text('count_tag'),
    type: contentTypeEnum('type').notNull(),
    checkType: contentCheckTypeEnum('check_type').notNull(),
    /** 완료로 세는 횟수. 넥슨이 준 최대 횟수 대신 쓴다. */
    maxCount: integer('max_count'),
    /** 표시용 요구 레벨. 잠금이 아니다. */
    requiredLevel: integer('required_level'),
    /** KST 글자 그대로. 판정은 주간 기간의 첫날이다. */
    validFrom: text('valid_from'),
    validUntil: text('valid_until'),
    shareScope: shareScopeEnum('share_scope').notNull().default('character'),
    /** 같은 주기 안의 차례. 관리 화면 목록의 차례다. */
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    check(
      'contents_background_one',
      sql`${t.backgroundMapAssetId} IS NULL OR ${t.backgroundPortraitAssetId} IS NULL`,
    ),
    // 다른 줄에 값이 있으면 앱이 그 값을 완료 판정에 쓸 수 있다.
    check(
      'contents_max_count_only_count',
      sql`(${t.checkType} = 'count_only') = (${t.maxCount} IS NOT NULL)`,
    ),
    check('contents_max_count_positive', sql`${t.maxCount} IS NULL OR ${t.maxCount} >= 1`),
    check(
      'contents_required_level_positive',
      sql`${t.requiredLevel} IS NULL OR ${t.requiredLevel} >= 1`,
    ),
  ],
)

/** 잠재 재설정의 종류. API 의 '잠재능력 재설정' · '에디셔널 잠재능력 재설정' 을 앱 상수가 맞춘다. */
export const potentialResetTypeEnum = pgEnum('potential_reset_type', ['potential', 'additional'])
/** 잠재 등급. 노멀은 재설정할 수 없어 없다. API 의 한글 글자는 앱 상수가 맞춘다. */
export const potentialGradeEnum = pgEnum('potential_grade', ['rare', 'epic', 'unique', 'legendary'])
/** MVP 등급. 앱 MvpGradeKey 그대로다. 낮은 등급부터. */
export const mvpGradeEnum = pgEnum('mvp_grade', [
  'normal',
  'bronze',
  'silver',
  'gold',
  'diamond',
  'red',
  'black',
])

/** 잠재 재설정 1회 비용. 종류 · 레벨 구간 · 등급마다 한 줄이고 기간 줄이 없다. 비용은 누르기 전 등급으로 매긴다. */
export const potentialResetCosts = pgTable(
  'potential_reset_costs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    type: potentialResetTypeEnum('type').notNull(),
    /** 장비 착용 레벨 구간의 시작. 착용 레벨 이하인 줄 중 가장 큰 것이 그 장비의 줄이다. 종류마다 1 이 있어야 한다. */
    minRequiredLevel: integer('min_required_level').notNull(),
    grade: potentialGradeEnum('grade').notNull(),
    costMeso: bigint('cost_meso', { mode: 'number' }).notNull(),
  },
  (t) => [
    unique('potential_reset_costs_cell_unique').on(t.type, t.minRequiredLevel, t.grade),
    check('potential_reset_costs_min_required_level_positive', sql`${t.minRequiredLevel} >= 1`),
    check('potential_reset_costs_cost_nonnegative', sql`${t.costMeso} >= 0`),
  ],
)

/** 소울 잠재 재설정 1회 비용. 등급 하나로 정해지고 장비 레벨을 안 본다. */
export const soulPotentialResetCosts = pgTable(
  'soul_potential_reset_costs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    grade: potentialGradeEnum('grade').notNull().unique(),
    costMeso: bigint('cost_meso', { mode: 'number' }).notNull(),
  },
  (t) => [check('soul_potential_reset_costs_cost_nonnegative', sql`${t.costMeso} >= 0`)],
)

/** 스타포스 한 단계의 식 재료. 식 자체는 앱 코드가 든다. 0 부터 빠짐없이 있어야 한다. */
export const starforceCostSteps = pgTable(
  'starforce_cost_steps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 시도 전 성수. */
    fromStar: integer('from_star').notNull().unique(),
    exponent: doublePrecision('exponent').notNull(),
    divisor: integer('divisor').notNull(),
  },
  (t) => [
    check('starforce_cost_steps_from_star_nonnegative', sql`${t.fromStar} >= 0`),
    check('starforce_cost_steps_divisor_positive', sql`${t.divisor} >= 1`),
  ],
)

/** 슈페리얼 장비의 계열. 스타포스 1회 비용이 계열마다 하나이고, 성수 · 할인과 상관없다. */
export const superiorSeries = pgTable(
  'superior_series',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: text('key').notNull().unique(),
    name: text('name').notNull(),
    starforceCostMeso: bigint('starforce_cost_meso', { mode: 'number' }).notNull(),
  },
  (t) => [check('superior_series_starforce_cost_positive', sql`${t.starforceCostMeso} >= 1`)],
)

/**
 * 슈페리얼 장비. 앱이 넥슨 응답의 장비 이름과 NFC · 공백 제거 뒤 완전 일치로 찾는다. 그 모양으로도 표 전체에서
 * 유일하다(쓰기 검사).
 */
export const superiorItems = pgTable('superior_items', {
  id: uuid('id').primaryKey().defaultRandom(),
  seriesId: uuid('series_id')
    .notNull()
    .references(() => superiorSeries.id),
  name: text('name').notNull().unique(),
  /** 펼친 강화 줄의 장비 그림. 아이템 표에 없는 슈페리얼 장비도 그림이 서게 둔다. */
  iconAssetId: uuid('icon_asset_id').references(() => assets.id),
})

/** MVP 등급의 혜택. ENUM 일곱과 일대일이라 줄을 더하고 지우는 것은 마이그레이션이다. 차례가 높낮이다. */
export const mvpGrades = pgTable(
  'mvp_grades',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    key: mvpGradeEnum('key').notNull().unique(),
    name: text('name').notNull(),
    auctionFeePercent: integer('auction_fee_percent').notNull(),
    starforceDiscountPercent: integer('starforce_discount_percent').notNull(),
    /** 명패 그림. 일반 등급은 명패가 없어 NULL 이다. */
    plateAssetId: uuid('plate_asset_id').references(() => assets.id),
    /** 낮은 등급이 앞. 소속을 모르는 스타포스 줄이 그 날 가장 높은 등급을 찾을 때 쓴다. */
    sortOrder: integer('sort_order').notNull(),
  },
  (t) => [
    check('mvp_grades_auction_fee_range', sql`${t.auctionFeePercent} BETWEEN 0 AND 100`),
    check(
      'mvp_grades_starforce_discount_range',
      sql`${t.starforceDiscountPercent} BETWEEN 0 AND 100`,
    ),
  ],
)

/** 지역이 요구하는 힘의 종류. 이름 · 아이콘은 앱 상수가 든다. */
export const forceTypeEnum = pgEnum('force_type', ['arcane', 'authentic'])

/** 사냥터의 지역. 사냥터가 지역을 가리켜 지우지 않는다. 심볼과는 key 글자가 같을 뿐 FK 가 없다. */
export const huntingRegions = pgTable('hunting_regions', {
  id: uuid('id').primaryKey().defaultRandom(),
  key: text('key').notNull().unique(),
  name: text('name').notNull(),
  forceType: forceTypeEnum('force_type').notNull(),
  /** 지역 아이콘 그림. 가계부 사냥 시트의 지역 드롭다운에 선다. 비면 이름만 선다. */
  iconAssetId: uuid('icon_asset_id').references(() => assets.id),
  /** 그 지역의 몬스터가 떨어뜨리는 어센틱코어. 비면 코어가 안 나오는 지역이다. 기록이 아이템을 가리켜 한번 채우면 바꾸지 않는다. */
  coreItemId: uuid('core_item_id').references(() => items.id),
  /** 파일의 차례. 앱은 역순으로 세운다. */
  sortOrder: integer('sort_order').notNull(),
})

/** 사냥터 한 줄. 기록(income_records 의 사냥터 key)이 key 를 들어 지우지 않는다. */
export const huntingGrounds = pgTable(
  'hunting_grounds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 지역 key_번역. 그 지역의 key 로 시작한다. */
    key: text('key').notNull().unique(),
    regionId: uuid('region_id')
      .notNull()
      .references(() => huntingRegions.id),
    /** 전역 유일. 이름만 든 옛 기록을 key 로 옮기는 이관이 이름으로 찾는다. */
    name: text('name').notNull().unique(),
    /** 아케인 · 어센틱 포스 요구치. 어느 쪽인지는 지역이 안다. */
    requiredForce: integer('required_force').notNull(),
    /** 맵에 한 번에 뜨는 마릿수. 효율 조각이 이 수로 퍼센트를 만든다. */
    mobQuantity: integer('mob_quantity').notNull(),
    /** 지역 안의 차례. 레벨 차이 · 마릿수가 동률일 때의 차례다. */
    sortOrder: integer('sort_order').notNull(),
    /** 인기 사냥터 여부. 사용자가 고르는 값이라 모두 false 로 시작하고 관리 화면 목록 줄에서 고른다. */
    isPopular: boolean('is_popular').notNull().default(false),
  },
  (t) => [
    check('hunting_grounds_required_force_nonnegative', sql`${t.requiredForce} >= 0`),
    check('hunting_grounds_mob_quantity_positive', sql`${t.mobQuantity} >= 1`),
  ],
)

/** 사냥터의 몬스터 레벨 한 줄. 레벨이 둘이면 레벨마다 재서 평균내므로 범위가 아니라 목록이다. */
export const huntingGroundLevels = pgTable(
  'hunting_ground_levels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groundId: uuid('ground_id')
      .notNull()
      .references(() => huntingGrounds.id, { onDelete: 'cascade' }),
    mobLevel: integer('mob_level').notNull(),
  },
  (t) => [
    unique('hunting_ground_levels_ground_mob_level_unique').on(t.groundId, t.mobLevel),
    check('hunting_ground_levels_mob_level_positive', sql`${t.mobLevel} >= 1`),
  ],
)

/** 강화 분류. 앱 화면이 가르는 다섯이고, 잠재를 본 잠재와 에디셔널로 나눈다. */
export const enhancementCategoryEnum = pgEnum('enhancement_category', [
  'cube_reset',
  'starforce',
  'potential',
  'additional_potential',
  'soul_potential',
])

/**
 * 강화 지출 합계. 날짜 · 캐릭터 · 분류 · 장비 이름마다 한 줄이다. 원본 내역이 아니라 합계만 둬서 많이 쓰는 기기의 18개월 치가
 * 천 줄 안팎이다. 금액은 올린 기기가 그때의 비용표로 매긴 값이고 받은 기기는 다시 매기지 않는다. 기기마다 다시 매기면 비용표가
 * 바뀐 뒤에 받은 기기만 다른 금액을 본다. 비용은 MVP 할인 전이다. 할인은 사람마다 등급이 달라 통계에 섞이면 안 된다. 줄 id 는
 * 기기의 합계 id 다.
 */
export const enhancementTotals = pgTable(
  'enhancement_totals',
  {
    id: uuid('id').primaryKey(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    /** 강화한 날 `YYYY-MM-DD` */
    historyDate: text('history_date').notNull(),
    category: enhancementCategoryEnum('category').notNull(),
    /** 넥슨이 준 장비 이름. 장비를 이 이름으로 가리고, 그림과 레벨은 읽을 때 이름으로 장비 표에서 찾는다. */
    itemName: text('item_name').notNull(),
    attemptCount: integer('attempt_count').notNull(),
    /** MVP 할인을 받는 시도 비용 합계 */
    attemptCostMeso: bigint('attempt_cost_meso', { mode: 'number' }).notNull(),
    /** 할인을 받지 않는 파괴 방지 추가 비용 합계 */
    destroyDefenceCostMeso: bigint('destroy_defence_cost_meso', { mode: 'number' }).notNull(),
    /** 비어 있으면 월드를 모르는 줄(리프 전 기간)이다. */
    worldId: uuid('world_id').references(() => worlds.id),
    /** 슈페리얼 장비의 스타포스 비용 */
    superiorCostMeso: bigint('superior_cost_meso', { mode: 'number' }),
    /** 스타포스의 처음 성 */
    fromStar: integer('from_star'),
    /** 스타포스의 끝 성 */
    toStar: integer('to_star'),
    /** 모르면 비어 있다. 월드를 모르는 줄도 이 판정은 가져 월드에서 다시 구할 수 없다. */
    isEventWorld: boolean('is_event_world'),
    /** 사용자가 대리강화로 낸 금액. 이 줄의 지출 전부를 대신한다. 비어 있으면 보정하지 않은 줄, 0 은 가계부에서 뺀 줄이다. */
    correctedCostMeso: bigint('corrected_cost_meso', { mode: 'number' }),
    ...syncColumns(),
  },
  (t) => [
    unique('enhancement_totals_character_date_category_item_unique').on(
      t.characterId,
      t.historyDate,
      t.category,
      t.itemName,
    ),
    index('enhancement_totals_character_id_change_seq_idx').on(t.characterId, t.changeSeq),
    deletedChangeSeqIndex('enhancement_totals', t),
  ],
)

/** 강화 내역의 API 종류. 앱이 받은 엔드포인트 넷이다. */
export const enhancementApiTypeEnum = pgEnum('enhancement_api_type', [
  'cube',
  'starforce',
  'potential',
  'soul_potential',
])

/** 강화 합계에서 빠지거나 판정하지 못한 이유. 값이 종류가 아니라 합계에서 빠진 이유라 `reason` 이다. */
export const enhancementAnomalyReasonEnum = pgEnum('enhancement_anomaly_reason', [
  'event_world_unknown',
  'no_level',
  'no_grade',
  'no_star',
  'no_type',
  'no_cost',
])

/** 사용 로그 사건의 종류. 모르는 종류를 받으면 운영자가 뜻을 모르는 줄이 쌓인다. */
export const usageEventTypeEnum = pgEnum('usage_event_type', ['visit', 'screen', 'action'])

/**
 * 앱과 웹의 사용 로그. 사건 하나에 줄 하나다. 일 방문자 · 방문 횟수 · 화면별 방문자가 모두 사건을 세는 질문이라 사람 표의 칸으로는
 * 답할 수 없다. 180일이 지난 줄은 매일 밤 지운다.
 */
export const usageEvents = pgTable(
  'usage_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    type: usageEventTypeEnum('type').notNull(),
    /** 화면은 라우트 이름, 동작은 동작 이름이다. 방문은 빈 글자다. */
    name: text('name').notNull(),
    /** 화면에 머문 시간. 화면 사건만 있다. */
    durationMs: integer('duration_ms'),
    platform: platformEnum('platform').notNull(),
    appVersion: text('app_version').notNull(),
    /** 기기 시각. 묶어 보내므로 받은 시각으로 적으면 어제 쓴 것이 오늘로 잡힌다. */
    occurredAt: timestamptz('occurred_at').notNull(),
    receivedAt: timestamptz('received_at').notNull().defaultNow(),
  },
  (t) => [
    index('usage_events_occurred_at_idx').on(t.occurredAt),
    // 관리 화면의 구성이 사람마다 마지막 모바일 사건을 이 색인으로 집는다. 사람의 줄을 지울 때도 앞 칸으로 찾는다.
    index('usage_events_user_id_occurred_at_idx').on(t.userId, t.occurredAt),
  ],
)

/**
 * 앱이 강화 합계에서 빼거나 이벤트 월드를 판정하지 못한 줄의 수. 운영자가 예상하지 못한 상황의 양과 모양을 보는 표이고 통계에
 * 쓰지 않는다. 앱은 응답 원본을 저장하지 않아 이 값이 원인을 볼 유일한 단서다. 캐릭터 이름은 받지 않는다. 사람은 넥슨 계정
 * 줄이 가리킨다.
 *
 * 한 줄은 넥슨 계정 · 날 · API 종류 · 이유 · 장비 · 상세다. 상세는 비울 수 있어 `coalesce(detail, '')` 로 견주고, 계정을 지워 넥슨
 * 계정 칸이 빈 줄은 견주지 않는다. 빈 줄끼리 부딪치면 밤의 계정 삭제가 실패한다.
 */
export const enhancementAnomalies = pgTable(
  'enhancement_anomalies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 강화 내역을 받은 넥슨 계정. 강화 내역은 넥슨 계정마다 받는다. 계정 삭제로 지워지면 NULL. */
    nexonAccountId: uuid('nexon_account_id').references(() => nexonAccounts.id, {
      onDelete: 'set null',
    }),
    /** 강화한 날(KST YYYY-MM-DD). */
    historyDate: text('history_date').notNull(),
    apiType: enhancementApiTypeEnum('api_type').notNull(),
    reason: enhancementAnomalyReasonEnum('reason').notNull(),
    /** 응답의 장비 이름. 판정하지 못한 줄은 장비와 무관해 빈 글자다. */
    itemName: text('item_name').notNull(),
    rowCount: integer('row_count').notNull(),
    /** 이벤트 월드를 판정하지 못한 줄의 월드 이름. 월드 표에 없는 월드다. 그 줄만 있다. */
    detail: text('detail'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('enhancement_anomalies_account_key_unique')
      .on(
        t.nexonAccountId,
        t.historyDate,
        t.apiType,
        t.reason,
        t.itemName,
        sql`coalesce(${t.detail}, '')`,
      )
      .where(sql`${t.nexonAccountId} IS NOT NULL`),
  ],
)

/** 일일 기준가의 근거. 응답에는 싣지 않는다. 거래가 적은 날이 드러나기 때문이다. `kept` 는 합의가 없어 마지막 새 기준가를 유지한 날이다. */
export const marketReferenceSourceEnum = pgEnum('market_reference_source', [
  'today',
  'three_day',
  'kept',
])

/** 시세의 범위가 무엇의 줄인가. 지금은 모두 거래권(`trade_group`)이다. `world` 는 소비 아이템을 월드마다 재던 2026-12-18 까지 썼다. */
export const marketScopeTypeEnum = pgEnum('market_scope_type', ['trade_group', 'world'])

/**
 * 시세 하나(아이템 · 범위)의 하루 일일 기준가. 하루 작업이 한 번 넣고 다시 쓰지 않는다. 기준가가 빈 날은 줄이 없다. 반지는 레벨
 * 아이템 줄이 따로 있어 레벨 칸이 없다.
 */
export const marketReferencePrices = pgTable(
  'market_reference_prices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** KST 날짜 */
    date: date('date', { mode: 'string' }).notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    scopeType: marketScopeTypeEnum('scope_type').notNull(),
    /** 범위 줄의 id. `scope_type` 이 가리키는 표의 줄이라 외래키를 걸지 않는다. */
    scopeId: uuid('scope_id').notNull(),
    source: marketReferenceSourceEnum('source').notNull(),
    referencePriceMeso: bigint('reference_price_meso', { mode: 'number' }).notNull(),
    /** 그날 기준가 둘레에서 거래가 몰린 범위의 두 끝. 7일 표가 모자라면 비운다 */
    rangeLowMeso: bigint('range_low_meso', { mode: 'number' }),
    rangeHighMeso: bigint('range_high_meso', { mode: 'number' }),
    /** 그날 표를 판정한 울타리의 두 끝 */
    fenceLowMeso: doublePrecision('fence_low_meso').notNull(),
    fenceHighMeso: doublePrecision('fence_high_meso').notNull(),
    /** 마지막으로 새 기준가를 낸 날. 유지 중이면 그 값을 처음 낸 날이다 */
    freshDate: date('fresh_date', { mode: 'string' }).notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('market_reference_prices_date_item_scope_unique').on(
      t.date,
      t.itemId,
      t.scopeType,
      t.scopeId,
    ),
  ],
)

/**
 * 사람마다 날마다의 판정 수. 신뢰도가 직전 30일의 이 값을 쓰고, 더미 입력을 한 날은 그 사람의 줄을 뒤 날 계산에서도 뺀다.
 * 사람 줄이 지워지면 함께 지운다. 직전 30일의 신뢰도를 세는 데만 쓴다.
 */
export const marketJudgements = pgTable(
  'market_judgements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    date: date('date', { mode: 'string' }).notNull(),
    /** 부계정의 사람은 그 계정을 등록한 로그인의 사람이다. */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    judgedCount: integer('judged_count').notNull(),
    excludedCount: integer('excluded_count').notNull(),
    isDummy: boolean('is_dummy').notNull().default(false),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [unique('market_judgements_date_user_unique').on(t.date, t.userId)],
)

/** 하루 작업이 시세를 낸 날. 기준가가 하나도 없는 날도 낸 날로 남겨, 다시 계산하지 않게 한다. */
export const marketPublishedDays = pgTable('market_published_days', {
  id: uuid('id').primaryKey().defaultRandom(),
  date: date('date', { mode: 'string' }).notNull().unique(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

/** MASPI 바스켓에 든 아이템의 범위 하나. 달마다 다시 정하고 지난 달의 줄도 남긴다. 무게는 아이템마다 같은 값이 범위 줄마다 실린다. */
export const maspiBasketItems = pgTable(
  'maspi_basket_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 이 줄을 쓰는 달의 1일 */
    month: date('month', { mode: 'string' }).notNull(),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    scopeType: marketScopeTypeEnum('scope_type').notNull(),
    scopeId: uuid('scope_id').notNull(),
    basePriceMeso: bigint('base_price_meso', { mode: 'number' }).notNull(),
    /** 기준 기간에 그 시세에 표를 낸 사람 수 */
    voterCount: integer('voter_count').notNull(),
    /** 지수에서 그 아이템이 차지하는 무게 */
    indexWeight: doublePrecision('index_weight').notNull(),
    /** 이 날부터 지수에 든다 */
    fromDate: date('from_date', { mode: 'string' }),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('maspi_basket_items_month_item_scope_unique').on(
      t.month,
      t.itemId,
      t.scopeType,
      t.scopeId,
    ),
  ],
)

/** MASPI 의 하루 종가. 전날 대비는 이웃한 두 종가에서 낸다. */
export const maspiDailyCloses = pgTable('maspi_daily_closes', {
  id: uuid('id').primaryKey().defaultRandom(),
  date: date('date', { mode: 'string' }).notNull().unique(),
  close: doublePrecision('close').notNull(),
  createdAt: timestamptz('created_at').notNull().defaultNow(),
})

/** 앱에 줄 응답. 하루 작업이 만들어 저장하고, 부르면 그대로 준다. 모든 앱이 같은 바이트를 받는다. */
export const marketResponses = pgTable(
  'market_responses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    date: date('date', { mode: 'string' }).notNull(),
    /** 응답을 찾는 열쇠. `maspi` · `items` · `item:<아이템 key>:<거래권 key>` */
    key: text('key').notNull(),
    body: text('body').notNull(),
    etag: text('etag').notNull(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [unique('market_responses_date_key_unique').on(t.date, t.key)],
)

/** 수동 추적 항목의 종류. 대상 줄이 일간 · 주간이면 컨텐츠, 보스면 보스 난이도다. */
export const manualTrackedTypeEnum = pgEnum('manual_tracked_type', ['daily', 'weekly', 'boss'])

/** 기억한 레벨의 종류. 대상 줄이 심볼이면 심볼, 헥사면 헥사 코어다. */
export const rememberedLevelTypeEnum = pgEnum('remembered_level_type', ['symbol', 'hexa'])

/**
 * 캐릭터 하나가 한 줄이다. 기록 표는 메이플 ID 와 ocid 두 칸 대신 이 줄을 가리킨다. 두 칸을 줄마다 적으면 같은 캐릭터가 표마다
 * 다른 메이플 ID 아래에 적히는 것을 막을 수 없다. 기기는 이 줄 id 를 모르고 해시를 실어 올리며, 서버가 줄이 없으면 만든다.
 * 월드 리프로 ocid 가 바뀌면 이 줄만 고친다. 계정을 지우면 메이플 ID 줄을 따라 지워지고 이 줄을 가리키는 기록도 지워진다.
 */
export const characters = pgTable(
  'characters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mapleId: uuid('maple_id')
      .notNull()
      .references(() => mapleIds.id, { onDelete: 'cascade' }),
    /** 넥슨 ocid 의 SHA-256 16진 */
    ocid: text('ocid').notNull().unique(),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('characters_maple_id_idx').on(t.mapleId),
    // 가계부 기록이 캐릭터와 메이플 ID 를 함께 가리켜, 캐릭터 줄과 어긋난 메이플 ID 가 들어가지 못하게 한다.
    unique('characters_id_maple_id_unique').on(t.id, t.mapleId),
  ],
)

/** 월드 리프 한 번. 다른 기기가 이 줄을 받아 옛 ocid 의 기기 기록을 새 ocid 로 옮긴다. 옛 ocid 는 한 번만 옮겨 간다. */
export const characterWorldLeaps = pgTable(
  'character_world_leaps',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** 리프한 캐릭터 줄. 새 ocid 는 그 줄에 있다. */
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    /** 리프 전 ocid 의 SHA-256 16진 */
    previousOcid: text('previous_ocid').notNull().unique(),
    ...syncColumns(),
  },
  (t) => [
    index('character_world_leaps_character_id_idx').on(t.characterId),
    deletedChangeSeqIndex('character_world_leaps', t),
  ],
)

/** 사용자가 메이플 ID 에 붙인 이름. 바꾸지 않은 메이플 ID 는 줄이 없고 기기가 기본 이름을 만든다. */
export const mapleIdNames = pgTable(
  'maple_id_names',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mapleId: uuid('maple_id')
      .notNull()
      .unique()
      .references(() => mapleIds.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    ...syncColumns(),
  },
  (t) => [deletedChangeSeqIndex('maple_id_names', t)],
)

/** 사용자가 적은 MVP 등급 이력. 등급은 달성한 날부터 바뀌어 시작 날짜는 아무 요일이나 된다. */
export const mvpGradeHistory = pgTable(
  'mvp_grade_history',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mapleId: uuid('maple_id')
      .notNull()
      .references(() => mapleIds.id, { onDelete: 'cascade' }),
    /** `YYYY-MM-DD` */
    fromDate: text('from_date').notNull(),
    /** 비어 있으면 등급 없음 */
    gradeId: uuid('grade_id').references(() => mvpGrades.id),
    ...syncColumns(),
  },
  (t) => [
    unique('mvp_grade_history_maple_id_from_date_unique').on(t.mapleId, t.fromDate),
    deletedChangeSeqIndex('mvp_grade_history', t),
  ],
)

/**
 * 수동 모드에서 캐릭터가 추적하기로 고른 항목 하나. 기기는 캐릭터마다 목록 하나지만 항목마다 한 줄로 푼다. 목록째 올리면 두
 * 기기가 각자 하나씩 더했을 때 한쪽이 사라진다. 대상 칸 하나가 두 표를 가리켜 참조를 걸 수 없어, 받을 때 종류의 표에서 찾는다.
 */
export const manualTrackedItems = pgTable(
  'manual_tracked_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    type: manualTrackedTypeEnum('type').notNull(),
    /** 일간 · 주간은 `contents` 의 줄, 보스는 `boss_difficulties` 의 줄 */
    targetId: uuid('target_id').notNull(),
    ...syncColumns(),
  },
  (t) => [
    unique('manual_tracked_items_character_type_target_unique').on(
      t.characterId,
      t.type,
      t.targetId,
    ),
    index('manual_tracked_items_character_id_change_seq_idx').on(t.characterId, t.changeSeq),
    deletedChangeSeqIndex('manual_tracked_items', t),
  ],
)

/**
 * 심볼 강화와 헥사 스킬 폼이 강화 전 레벨 칸을 채우는 값. 넥슨이 주지 않아 올리지 않으면 새 기기에서 다시 쳐야 한다. 대상 칸
 * 하나가 두 표를 가리켜 참조를 걸 수 없어, 받을 때 종류의 표에서 찾는다.
 */
export const rememberedLevels = pgTable(
  'remembered_levels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    type: rememberedLevelTypeEnum('type').notNull(),
    /** 심볼은 `symbols` 의 줄, 헥사는 `hexa_cores` 의 줄 */
    targetId: uuid('target_id').notNull(),
    level: integer('level').notNull(),
    ...syncColumns(),
  },
  (t) => [
    unique('remembered_levels_character_type_target_unique').on(t.characterId, t.type, t.targetId),
    deletedChangeSeqIndex('remembered_levels', t),
  ],
)

/** 대표 캐릭터가 할 행동과 표정. 고른 차례에 뜻이 있고 개수가 적어 줄로 풀지 않고 글자 배열로 둔다. */
export const representativeCharacterMotions = pgTable(
  'representative_character_motions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    characterId: uuid('character_id')
      .notNull()
      .unique()
      .references(() => characters.id, { onDelete: 'cascade' }),
    /** 3개까지 */
    actions: text('actions').array().notNull(),
    /** 5개까지 */
    emotions: text('emotions').array().notNull(),
    durationMs: integer('duration_ms').notNull(),
    restsBetweenActions: boolean('rests_between_actions').notNull(),
    ...syncColumns(),
  },
  (t) => [deletedChangeSeqIndex('representative_character_motions', t)],
)

/**
 * 월드나 계정이 함께 쓰는 컨텐츠의 진행. 넥슨은 접속한 캐릭터의 값만 줘서 그 캐릭터를 추적하지 않는 기기는 다시 받을 수 없다.
 * 계정이 함께 쓰는 컨텐츠는 월드가 비어 있고, 빈 월드끼리도 한 줄이어야 해서 유일 기준이 빈 값을 같게 본다.
 */
export const sharedContentProgress = pgTable(
  'shared_content_progress',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mapleId: uuid('maple_id')
      .notNull()
      .references(() => mapleIds.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id').references(() => worlds.id),
    contentId: uuid('content_id')
      .notNull()
      .references(() => contents.id),
    /** 등록이 한 번이라도 확인된 컨텐츠인지 */
    isRegistered: boolean('is_registered').notNull(),
    nowCount: integer('now_count'),
    /** 넥슨이 준 최대 횟수. 컨텐츠 표에 최대 횟수가 없는 컨텐츠가 진행 중에 읽는다. */
    maxCount: integer('max_count'),
    /** 0 · 1 · 2 */
    questState: smallint('quest_state'),
    /** 값이 속한 기간. 주간은 `W202647`, 일간은 `D20261119` 꼴 */
    periodCode: text('period_code').notNull(),
    ...syncColumns(),
  },
  (t) => [
    unique('shared_content_progress_maple_id_world_content_unique')
      .on(t.mapleId, t.worldId, t.contentId)
      .nullsNotDistinct(),
    deletedChangeSeqIndex('shared_content_progress', t),
  ],
)

/** 트래킹 모드. 넥슨에서 받아 자동으로 추적하는지, 사용자가 고른 항목만 추적하는지다. */
export const trackingTypeEnum = pgEnum('tracking_type', ['auto', 'manual'])

/** 파티 약속이 한 번인지 매주인지. 쓰는 칸이 달라 맞는 칸만 채우게 검사한다. */
export const appointmentScheduleTypeEnum = pgEnum('appointment_schedule_type', ['once', 'weekly'])

/** 분배 방식. 제외는 결정석을 팔지 않은 처치이고 인원과 내 몫이 없다. */
export const splitTypeEnum = pgEnum('split_type', ['even', 'ratio', 'excluded'])

/**
 * 사람마다 값이 하나인 설정을 한 줄에 모은다. 앱 설정 · 마지막 입력 기억 · 닫은 안내는 기기마다 따로라 여기 없다. 설정은 지우지
 * 않고 값만 바꿔 삭제 표식이 없다. 화면 이름은 앱 코드가 정한 값이라 가리킬 표가 없어 글자로 적는다.
 */
export const accountSettings = pgTable('account_settings', {
  id: uuid('id').primaryKey().defaultRandom(),
  nexonAccountId: uuid('nexon_account_id')
    .notNull()
    .unique()
    .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
  /** 비어 있으면 아직 고르지 않음 */
  trackingType: trackingTypeEnum('tracking_type'),
  /** 빠른 이동의 줄 수 1 · 2 */
  quickLinkRowCount: smallint('quick_link_row_count'),
  /** 빠른 이동에 놓인 화면 이름. 놓인 차례다. */
  quickLinkKeys: text('quick_link_keys').array(),
  /** 하단바 그룹 다섯의 화면 이름. 놓인 차례다. */
  barGroupKeys: text('bar_group_keys').array(),
  /** 통계 누적 순수익의 시작 날짜 `YYYY-MM-DD` */
  statsCumulativeStartDate: text('stats_cumulative_start_date'),
  /** 넥슨 Open API 의 기록을 불러오기 시작하는 날 `YYYY-MM-DD`. 비어 있으면 아직 고르지 않음 */
  dataStartDate: text('data_start_date'),
  isMvpWeeklyCheckOff: boolean('is_mvp_weekly_check_off').notNull().default(false),
  /** 마지막으로 등급을 확인한 주 `W202647` */
  mvpLastCheckedWeekCode: text('mvp_last_checked_week_code'),
  isMvpBulkApplyAsked: boolean('is_mvp_bulk_apply_asked').notNull().default(false),
  changeSeq: bigint('change_seq', { mode: 'number' })
    .notNull()
    .default(sql`nextval('record_change_seq')`),
  updatedAt: timestamptz('updated_at').notNull().defaultNow(),
})

/** 하단바 그룹 하나의 하위 페이지 차례. 그룹마다 목록이 하나라 설정 표의 칸 하나로 담을 수 없다. */
export const bottomBarSubPageOrders = pgTable(
  'bottom_bar_sub_page_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nexonAccountId: uuid('nexon_account_id')
      .notNull()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    groupKey: text('group_key').notNull(),
    /** 그 그룹의 하위 페이지 화면 이름. 놓인 차례다. */
    subPageKeys: text('sub_page_keys').array().notNull(),
    changeSeq: bigint('change_seq', { mode: 'number' })
      .notNull()
      .default(sql`nextval('record_change_seq')`),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    unique('bottom_bar_sub_page_orders_account_group_unique').on(t.nexonAccountId, t.groupKey),
  ],
)

/**
 * 추적하는 캐릭터 하나. 목록은 메인과 부계정의 캐릭터가 한 차례로 섞여 있어 넥슨 계정 줄에 붙인다. 캐릭터마다 한 줄이라 두 기기가
 * 각자 하나씩 더해도 둘 다 남는다. 대표 캐릭터는 이 목록 안의 하나라 표시 칸으로 둔다.
 */
export const trackedCharacters = pgTable(
  'tracked_characters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nexonAccountId: uuid('nexon_account_id')
      .notNull()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull(),
    isRepresentative: boolean('is_representative').notNull(),
    ...syncColumns(),
  },
  (t) => [
    unique('tracked_characters_account_character_unique').on(t.nexonAccountId, t.characterId),
    deletedChangeSeqIndex('tracked_characters', t),
  ],
)

/**
 * 매주 가지만 요일과 시각을 주마다 정하는 파티. 요일과 시각이 없다. 정한 주마다 한 번인 약속이 하나 생겨 이 줄을 가리킨다. 줄 id 는
 * 기기의 기록 id 다.
 */
export const parties = pgTable(
  'parties',
  {
    id: uuid('id').primaryKey(),
    nexonAccountId: uuid('nexon_account_id')
      .notNull()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    /** 비어 있으면 알림 없음 */
    alarmMinutesBefore: integer('alarm_minutes_before'),
    memo: text('memo'),
    ...syncColumns(),
  },
  (t) => [
    index('parties_nexon_account_id_idx').on(t.nexonAccountId),
    deletedChangeSeqIndex('parties', t),
  ],
)

/** 파티에서 도는 보스 한 판 */
export const partyBosses = pgTable(
  'party_bosses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    partyId: uuid('party_id')
      .notNull()
      .references(() => parties.id, { onDelete: 'cascade' }),
    /** 도는 차례 */
    sortOrder: integer('sort_order').notNull(),
    bossDifficultyId: uuid('boss_difficulty_id')
      .notNull()
      .references(() => bossDifficulties.id),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
  },
  (t) => [unique('party_bosses_party_order_unique').on(t.partyId, t.sortOrder)],
)

/**
 * 파티 약속. 한 약속이 다른 메이플 ID 의 캐릭터로 도는 보스를 함께 담을 수 있어 넥슨 계정 줄에 붙인다. 손으로 적는 기록이라 줄
 * id 는 기기의 약속 id 이고, 두 기기가 같은 약속을 따로 적으면 둘 다 남는다.
 */
export const partyAppointments = pgTable(
  'party_appointments',
  {
    id: uuid('id').primaryKey(),
    nexonAccountId: uuid('nexon_account_id')
      .notNull()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    /** 시작 시각 `HH:mm` */
    time: text('time').notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    /** 비어 있으면 알림 없음 */
    alarmMinutesBefore: integer('alarm_minutes_before'),
    scheduleType: appointmentScheduleTypeEnum('schedule_type').notNull(),
    /** 한 번일 때의 날짜 `YYYY-MM-DD` */
    date: text('date'),
    /** 매주일 때의 요일 */
    weekday: smallint('weekday'),
    /** 매주일 때의 시작 주 `W202647` */
    fromWeekCode: text('from_week_code'),
    /** 매주일 때의 끝 주. 비어 있으면 끝이 없다. */
    untilWeekCode: text('until_week_code'),
    memo: text('memo'),
    /** 매주 시간을 정하는 파티에서 정한 주면 그 파티 */
    partyId: uuid('party_id').references(() => parties.id, { onDelete: 'set null' }),
    ...syncColumns(),
  },
  (t) => [
    index('party_appointments_nexon_account_id_idx').on(t.nexonAccountId),
    index('party_appointments_party_id_idx').on(t.partyId),
    check(
      'party_appointments_schedule_check',
      sql`(${t.scheduleType} = 'once' AND ${t.date} IS NOT NULL AND ${t.weekday} IS NULL
             AND ${t.fromWeekCode} IS NULL AND ${t.untilWeekCode} IS NULL)
          OR (${t.scheduleType} = 'weekly' AND ${t.date} IS NULL AND ${t.weekday} IS NOT NULL
             AND ${t.fromWeekCode} IS NOT NULL)`,
    ),
    deletedChangeSeqIndex('party_appointments', t),
  ],
)

/** 매주 약속에서 한 주만 바꾼 값. 한 약속의 한 주에 하나다. */
export const partyAppointmentExceptions = pgTable(
  'party_appointment_exceptions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .notNull()
      .references(() => partyAppointments.id, { onDelete: 'cascade' }),
    /** 바꾼 주 `W202647` */
    weekCode: text('week_code').notNull(),
    date: text('date').notNull(),
    time: text('time').notNull(),
    durationMinutes: integer('duration_minutes').notNull(),
    alarmMinutesBefore: integer('alarm_minutes_before'),
  },
  (t) => [
    unique('party_appointment_exceptions_appointment_week_unique').on(t.appointmentId, t.weekCode),
  ],
)

/**
 * 약속에서 도는 보스 한 판. 판마다 캐릭터와 난이도가 다를 수 있다. 한 주만 바꾼 약속의 보스 목록도 같은 표에 예외 칸을 채워
 * 담는다. 예외가 빈 줄끼리도 차례가 겹치면 안 되어 유일 기준이 빈 값을 같게 본다.
 */
export const partyAppointmentBosses = pgTable(
  'party_appointment_bosses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .notNull()
      .references(() => partyAppointments.id, { onDelete: 'cascade' }),
    /** 그 주만 바꾼 보스면 그 예외 */
    exceptionId: uuid('exception_id').references(() => partyAppointmentExceptions.id, {
      onDelete: 'cascade',
    }),
    /** 도는 차례 */
    sortOrder: integer('sort_order').notNull(),
    bossDifficultyId: uuid('boss_difficulty_id')
      .notNull()
      .references(() => bossDifficulties.id),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
  },
  (t) => [
    unique('party_appointment_bosses_appointment_exception_order_unique')
      .on(t.appointmentId, t.exceptionId, t.sortOrder)
      .nullsNotDistinct(),
  ],
)

/**
 * 주간 보스 수익 계산기에서 저장한 기록. 여러 메이플 ID 의 캐릭터를 담을 수 있어 넥슨 계정 줄에 붙인다. 열 때마다 지금 가격으로
 * 다시 세서 금액 칸이 없다. 줄 id 는 기기의 기록 id 다.
 */
export const bossProfitCalculatorRecords = pgTable(
  'boss_profit_calculator_records',
  {
    id: uuid('id').primaryKey(),
    nexonAccountId: uuid('nexon_account_id')
      .notNull()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    /** 저장한 시각. 기록의 제목이다. */
    savedAt: timestamptz('saved_at').notNull(),
    ...syncColumns(),
  },
  (t) => [
    index('boss_profit_calculator_records_nexon_account_id_idx').on(t.nexonAccountId),
    deletedChangeSeqIndex('boss_profit_calculator_records', t),
  ],
)

/** 계산기 기록 안의 캐릭터 한 명. 기록 목록이 첫 캐릭터의 이름을 보여 차례 칸을 둔다. */
export const bossProfitCalculatorRecordCharacters = pgTable(
  'boss_profit_calculator_record_characters',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    recordId: uuid('record_id')
      .notNull()
      .references(() => bossProfitCalculatorRecords.id, { onDelete: 'cascade' }),
    sortOrder: integer('sort_order').notNull(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
  },
  (t) => [
    unique('boss_profit_calculator_record_characters_record_order_unique').on(
      t.recordId,
      t.sortOrder,
    ),
  ],
)

/**
 * 계산기 기록의 캐릭터가 계산에 넣은 보스 한 줄. 보스는 늘 보스 표의 차례로 놓여 차례 칸이 없다. 계산기 화면은 제외를 받지 않는다.
 */
export const bossProfitCalculatorRecordBosses = pgTable(
  'boss_profit_calculator_record_bosses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** `characters` 의 줄이 아니라 계산기 기록 안의 캐릭터 줄이다. */
    recordCharacterId: uuid('record_character_id')
      .notNull()
      .references(() => bossProfitCalculatorRecordCharacters.id, { onDelete: 'cascade' }),
    bossDifficultyId: uuid('boss_difficulty_id')
      .notNull()
      .references(() => bossDifficulties.id),
    splitType: splitTypeEnum('split_type').notNull(),
    partySize: integer('party_size').notNull(),
    /** 내 몫. % 에 1000 을 곱한 정수(0 ~ 100000) */
    splitShareMillipercent: integer('split_share_millipercent'),
    splitFeePercent: integer('split_fee_percent'),
    splitFeeFollowsMvpGrade: boolean('split_fee_follows_mvp_grade').notNull(),
  },
  (t) => [
    unique('boss_profit_calculator_record_bosses_character_difficulty_unique').on(
      t.recordCharacterId,
      t.bossDifficultyId,
    ),
    check(
      'boss_profit_calculator_record_bosses_split_type_check',
      sql`${t.splitType} <> 'excluded'`,
    ),
    check(
      'boss_profit_calculator_record_bosses_share_check',
      sql`${t.splitShareMillipercent} BETWEEN 0 AND 100000`,
    ),
  ],
)

/**
 * 한 넥슨 계정이 강화 내역을 넥슨에서 다 받은 날. 새 기기는 여기 있는 날을 다시 받지 않고 합계만 받는다. 과거 날짜의 내역은 바뀌지
 * 않기 때문이다. 강화하지 않은 날도 줄이 있어 받았는데 없었던 날과 아직 안 받은 날을 가른다. 데이터 삭제의 강화 묶음이 지우면
 * 다른 기록 표처럼 삭제 표식을 적는다. 그래야 다른 기기도 자기 기기의 다 받은 날 표시를 지우고 그 날을 넥슨에서 다시 받는다.
 */
export const enhancementSettledDays = pgTable(
  'enhancement_settled_days',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    nexonAccountId: uuid('nexon_account_id')
      .notNull()
      .references(() => nexonAccounts.id, { onDelete: 'cascade' }),
    apiType: enhancementApiTypeEnum('api_type').notNull(),
    /** 다 받은 날 `YYYY-MM-DD` */
    historyDate: text('history_date').notNull(),
    ...syncColumns(),
  },
  (t) => [
    unique('enhancement_settled_days_account_api_date_unique').on(
      t.nexonAccountId,
      t.apiType,
      t.historyDate,
    ),
    deletedChangeSeqIndex('enhancement_settled_days', t),
  ],
)

/** 처치를 누가 적었는지. auto 는 동기화, manual 은 사용자가 직접 적은 완료다. */
export const clearRecordedByEnum = pgEnum('clear_recorded_by', ['auto', 'manual'])

/** 드롭의 가격을 적었는지 */
export const dropPriceStatusEnum = pgEnum('drop_price_status', ['pending', 'entered', 'skipped'])

/**
 * 한 캐릭터가 한 기간에 한 보스 · 난이도에서 얻는 수익 한 건. 처치하지 않은 기간도 그 주만 바꾼 분배와 드롭을 담아 줄이 선다.
 * 처치했는지는 적은 쪽(`clear_recorded_by`)이 차 있는지로 안다. 처치한 줄은 결정석 가격 · 받는 메소 · 적은 쪽이 모두 차 있다.
 * 줄 id 는 기기의 기간 행 id 다.
 *
 * 처치한 줄은 캐릭터 · 보스 · 기간으로도 가린다. 한 캐릭터는 한 기간에 한 보스를 한 번만 잡는다. 기기에서 지운 줄이 자리를 쥐면
 * 같은 자리에 다시 적은 기록을 못 받아 두 기준 모두 지운 줄은 빼고 견준다. 기간 값의 첫 글자가 난이도의 주기와 맞는지는 쓰는
 * 코드가 본다.
 */
export const bossProfitEntries = pgTable(
  'boss_profit_entries',
  {
    id: uuid('id').primaryKey(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    /** 난이도 줄에서 채운다. 처치한 줄의 기준이 보스라 둔다. */
    bossId: uuid('boss_id')
      .notNull()
      .references(() => bosses.id),
    bossDifficultyId: uuid('boss_difficulty_id').notNull(),
    /** 주간 `W202647` · 월간 `M202611` */
    periodCode: text('period_code').notNull(),
    /** 그 기간에 캐릭터가 있던 월드 */
    worldId: uuid('world_id').references(() => worlds.id),
    /** 결정석 한 개의 가격. 나누기 전 전체 금액이다. */
    crystalPriceMeso: bigint('crystal_price_meso', { mode: 'number' }),
    /** 가격을 분배대로 나눈 뒤 내가 받는 메소 */
    crystalReceivedMeso: bigint('crystal_received_meso', { mode: 'number' }),
    splitType: splitTypeEnum('split_type'),
    partySize: integer('party_size'),
    /** 내 몫. % 에 1000 을 곱한 정수(0 ~ 100000) */
    splitShareMillipercent: integer('split_share_millipercent'),
    splitFeePercent: integer('split_fee_percent'),
    splitFeeFollowsMvpGrade: boolean('split_fee_follows_mvp_grade').notNull(),
    /** 처치한 날짜(KST). 모르면 비어 있다. */
    clearedDate: date('cleared_date', { mode: 'string' }),
    clearRecordedBy: clearRecordedByEnum('clear_recorded_by'),
    ...syncColumns(),
  },
  (t) => [
    foreignKey({
      name: 'boss_profit_entries_difficulty_boss_fk',
      columns: [t.bossDifficultyId, t.bossId],
      foreignColumns: [bossDifficulties.id, bossDifficulties.bossId],
    }),
    uniqueIndex('boss_profit_entries_character_difficulty_period_unique')
      .on(t.characterId, t.bossDifficultyId, t.periodCode)
      .where(sql`${t.deletedAt} IS NULL`),
    uniqueIndex('boss_profit_entries_cleared_character_boss_period_unique')
      .on(t.characterId, t.bossId, t.periodCode)
      .where(sql`${t.clearRecordedBy} IS NOT NULL AND ${t.deletedAt} IS NULL`),
    check(
      'boss_profit_entries_cleared_check',
      sql`(${t.clearRecordedBy} IS NULL) = (${t.crystalPriceMeso} IS NULL)
          AND (${t.clearRecordedBy} IS NULL) = (${t.crystalReceivedMeso} IS NULL)`,
    ),
    check(
      'boss_profit_entries_split_check',
      sql`(${t.splitType} IS DISTINCT FROM 'excluded'
            OR (${t.partySize} IS NULL AND ${t.splitShareMillipercent} IS NULL))
          AND ${t.splitShareMillipercent} BETWEEN 0 AND 100000`,
    ),
    // 처치한 줄의 비율 분배는 그 처치를 계산한 요율이 있어야 한다. 처치 전 줄은 자동이면 비우고 수동이면 채운다.
    check(
      'boss_profit_entries_fee_check',
      sql`CASE WHEN ${t.clearRecordedBy} IS NOT NULL
               THEN ${t.splitType} IS DISTINCT FROM 'ratio' OR ${t.splitFeePercent} IS NOT NULL
               ELSE (${t.splitFeeFollowsMvpGrade} = (${t.splitFeePercent} IS NULL)) END`,
    ),
    index('boss_profit_entries_character_id_change_seq_idx').on(t.characterId, t.changeSeq),
    deletedChangeSeqIndex('boss_profit_entries', t),
  ],
)

/**
 * 한 수익 건에서 나온 드롭 한 개와 그 판매 기록. 가격을 적지 않은 드롭도 든다. 캐릭터 · 보스 · 기간 · 월드는 수익 건에서 읽고,
 * 수익 건이 지워지면 함께 지워진다. 나온 상자는 수익 건의 난이도와 아이템으로 드롭 표에서 찾는다. 줄 id 는 기기의 드롭 id 다.
 * 수수료가 비어 있으면 수수료 없음이다.
 */
export const bossDrops = pgTable(
  'boss_drops',
  {
    id: uuid('id').primaryKey(),
    profitEntryId: uuid('profit_entry_id')
      .notNull()
      .references(() => bossProfitEntries.id, { onDelete: 'cascade' }),
    /** 얻은 아이템. 반지는 레벨까지 정해진 줄이다. */
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    category: dropCategoryEnum('category').notNull(),
    priceStatus: dropPriceStatusEnum('price_status').notNull(),
    /** 판매 총액. 가격을 적은 줄에만 있다. */
    salePriceMeso: bigint('sale_price_meso', { mode: 'number' }),
    /** 판매 수수료와 분배를 반영해 내가 받는 메소 */
    saleReceivedMeso: bigint('sale_received_meso', { mode: 'number' }),
    /** 가격을 처음 적거나 바꾼 시각 */
    pricedAt: timestamptz('priced_at'),
    saleFeePercent: integer('sale_fee_percent'),
    saleFeeFollowsMvpGrade: boolean('sale_fee_follows_mvp_grade').notNull(),
    splitType: splitTypeEnum('split_type'),
    partySize: integer('party_size'),
    /** 내 몫. % 에 1000 을 곱한 정수(0 ~ 100000) */
    splitShareMillipercent: integer('split_share_millipercent'),
    splitFeePercent: integer('split_fee_percent'),
    splitFeeFollowsMvpGrade: boolean('split_fee_follows_mvp_grade').notNull(),
    ...syncColumns(),
  },
  (t) => [
    uniqueIndex('boss_drops_entry_item_unique')
      .on(t.profitEntryId, t.itemId)
      .where(sql`${t.deletedAt} IS NULL`),
    check(
      'boss_drops_price_check',
      sql`(${t.priceStatus} = 'entered') = (${t.salePriceMeso} IS NOT NULL)
          AND (${t.salePriceMeso} IS NULL) = (${t.saleReceivedMeso} IS NULL)
          AND (${t.salePriceMeso} IS NULL) = (${t.pricedAt} IS NULL)`,
    ),
    check(
      'boss_drops_split_check',
      sql`${t.splitType} IS DISTINCT FROM 'excluded' AND ${t.splitShareMillipercent} BETWEEN 0 AND 100000`,
    ),
    index('boss_drops_profit_entry_id_change_seq_idx').on(t.profitEntryId, t.changeSeq),
    // 받기가 바뀐 드롭부터 찾는다. 드롭에는 주인 칸이 없어 주인으로 좁힐 수 없다.
    index('boss_drops_change_seq_idx').on(t.changeSeq),
    deletedChangeSeqIndex('boss_drops', t),
  ],
)

/**
 * 한 캐릭터가 한 보스 · 난이도를 잡을 때 쓰는 기본 분배 설정. 분배를 정한 줄만 둔다. 수수료율은 자동이면 비우고 수동이면 반드시
 * 채운다. 자동인 설정은 처치를 적을 때 그 날짜의 등급 요율을 구해 저장된 값이 쓰이지 않는다.
 */
export const bossSplitSettings = pgTable(
  'boss_split_settings',
  {
    id: uuid('id').primaryKey(),
    characterId: uuid('character_id')
      .notNull()
      .references(() => characters.id, { onDelete: 'cascade' }),
    bossDifficultyId: uuid('boss_difficulty_id')
      .notNull()
      .references(() => bossDifficulties.id),
    splitType: splitTypeEnum('split_type').notNull(),
    partySize: integer('party_size'),
    /** 내 몫. % 에 1000 을 곱한 정수(0 ~ 100000) */
    splitShareMillipercent: integer('split_share_millipercent'),
    splitFeePercent: integer('split_fee_percent'),
    splitFeeFollowsMvpGrade: boolean('split_fee_follows_mvp_grade').notNull(),
    ...syncColumns(),
  },
  (t) => [
    uniqueIndex('boss_split_settings_character_difficulty_unique')
      .on(t.characterId, t.bossDifficultyId)
      .where(sql`${t.deletedAt} IS NULL`),
    check(
      'boss_split_settings_split_check',
      sql`(${t.splitType} <> 'excluded' OR (${t.partySize} IS NULL AND ${t.splitShareMillipercent} IS NULL))
          AND ${t.splitShareMillipercent} BETWEEN 0 AND 100000`,
    ),
    check(
      'boss_split_settings_fee_check',
      sql`${t.splitFeeFollowsMvpGrade} = (${t.splitFeePercent} IS NULL)`,
    ),
    index('boss_split_settings_character_id_change_seq_idx').on(t.characterId, t.changeSeq),
    deletedChangeSeqIndex('boss_split_settings', t),
  ],
)

/** 가계부 품목이 가리키는 표. 기타 · 솔 에르다 조각 · 직접 친 품목은 대상이 없다. */
export const cashbookItemTargetTypeEnum = pgEnum('cashbook_item_target_type', [
  'hunting_ground',
  'item',
  'spend_item',
  'symbol',
  'hexa_core',
  'hexa_stat',
])

/** 헥사 강화에 쓴 조각을 가져온 곳. 사냥 기록의 조각이거나 인벤토리에 넣은 기타 조각이다. */
export const fragmentSourceEnum = pgEnum('fragment_source', ['hunt', 'inventory'])

/**
 * 가계부 기록 한 건. 손으로 적는 기록이라 내용으로 가리지 않고 줄 id(기기의 기록 id)로만 가린다. 같은 날 같은 물건을 두 번 산
 * 기록도 맞는 기록이다. 메이플 ID 는 늘 적고, 캐릭터 기록이면 캐릭터 줄도 적는다. 두 칸을 묶어 캐릭터 표를 참조해 어긋난 값이
 * 들어가지 못한다. 수입인지 지출인지는 분류 줄에서 읽는다. 금액은 품목 줄에 있다.
 */
export const cashbookEntries = pgTable(
  'cashbook_entries',
  {
    id: uuid('id').primaryKey(),
    mapleId: uuid('maple_id')
      .notNull()
      .references(() => mapleIds.id, { onDelete: 'cascade' }),
    /** 비어 있으면 메이플 ID 에 붙은 기록이다. */
    characterId: uuid('character_id'),
    /**
     * 캐릭터 기록을 적을 때의 월드. 메이플 ID 에 붙은 기록은 비어 있고, 인벤토리에서 기타 조각을 판 기록만 판 조각의 월드다. 남은
     * 기타 조각 수를 메이플 ID · 월드마다 세기 때문이다.
     */
    worldId: uuid('world_id').references(() => worlds.id),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => cashbookCategories.id),
    /** 돈이 오간 날(KST `YYYY-MM-DD`) */
    date: text('date').notNull(),
    memo: text('memo'),
    /** 기기가 그 기록을 저장한 시각. 같은 날의 차례이고 고쳐도 바뀌지 않는다. */
    recordedAt: timestamptz('recorded_at').notNull(),
    ...syncColumns(),
  },
  (t) => [
    foreignKey({
      name: 'cashbook_entries_character_maple_id_fk',
      columns: [t.characterId, t.mapleId],
      foreignColumns: [characters.id, characters.mapleId],
    }).onDelete('cascade'),
    index('cashbook_entries_maple_id_change_seq_idx').on(t.mapleId, t.changeSeq),
    deletedChangeSeqIndex('cashbook_entries', t),
  ],
)

/**
 * 인벤토리에 넣은 아이템. 장비가 아니면 메이플 ID · 월드 · 아이템마다 한 줄이고, 장비는 같은 아이템도 하나씩 따로라 줄 id 로
 * 가린다. 장비가 아닌 줄에만 거는 기준은 종류가 다른 표에 있어 마이그레이션의 트리거가 지킨다. 줄 id 는 기기의 줄 id 다.
 */
export const inventoryItems = pgTable(
  'inventory_items',
  {
    id: uuid('id').primaryKey(),
    mapleId: uuid('maple_id')
      .notNull()
      .references(() => mapleIds.id, { onDelete: 'cascade' }),
    worldId: uuid('world_id')
      .notNull()
      .references(() => worlds.id),
    /** 레벨이 있는 반지는 레벨 줄이다. */
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    cashbookItemTypeId: uuid('cashbook_item_type_id')
      .notNull()
      .references(() => cashbookItemTypes.id),
    /** 넣은 개수의 합. 판 것과 쓴 것을 포함한다. */
    addedQuantity: integer('added_quantity').notNull(),
    ...syncColumns(),
  },
  (t) => [
    index('inventory_items_maple_world_item_idx').on(t.mapleId, t.worldId, t.itemId),
    deletedChangeSeqIndex('inventory_items', t),
  ],
)

/**
 * 가계부 기록의 품목 한 줄. 에픽 던전 추가 리워드는 종류마다 한 줄이고, 종류가 없는 기록은 품목이 하나다. 대상은 종류와 줄 id
 * 로 가리키고, 두 칸이 한 표를 가리키지 않아 참조를 걸 수 없다. 직접 친 품목은 대상 없이 이름만 있다.
 */
export const cashbookEntryItems = pgTable(
  'cashbook_entry_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => cashbookEntries.id, { onDelete: 'cascade' }),
    targetType: cashbookItemTargetTypeEnum('target_type'),
    targetId: uuid('target_id'),
    /** 직접 친 품목의 이름. 대상과 함께 채우지 않는다. */
    itemName: text('item_name'),
    spendRewardTypeId: uuid('spend_reward_type_id').references(() => spendRewardTypes.id),
    /** 아이템 구매 · 판매의 종류. 직접 친 품목은 종류를 이 칸에서만 안다. */
    itemTypeId: uuid('item_type_id').references(() => cashbookItemTypes.id),
    quantity: integer('quantity'),
    fromLevel: integer('from_level'),
    toLevel: integer('to_level'),
    amountMeso: bigint('amount_meso', { mode: 'number' }),
    tariffMeso: bigint('tariff_meso', { mode: 'number' }),
    saleFeePercent: integer('sale_fee_percent'),
    saleFeeMeso: bigint('sale_fee_meso', { mode: 'number' }),
    amountMaplePoint: bigint('amount_maple_point', { mode: 'number' }),
    /** 기록할 때의 1억 메소당 메이플포인트 시세 */
    maplePointPer100mMeso: integer('maple_point_per_100m_meso'),
    amountCash: bigint('amount_cash', { mode: 'number' }),
    fragmentQuantity: integer('fragment_quantity'),
    untradableFragmentQuantity: integer('untradable_fragment_quantity'),
    fragmentPriceMeso: bigint('fragment_price_meso', { mode: 'number' }),
    includesHexaActivation: boolean('includes_hexa_activation'),
    saleFeeFollowsMvpGrade: boolean('sale_fee_follows_mvp_grade'),
    mesoMarketFeePercent: integer('meso_market_fee_percent'),
    usesStoredFragments: boolean('uses_stored_fragments'),
    countsStoredFragmentsAsSpend: boolean('counts_stored_fragments_as_spend'),
    inventoryItemId: uuid('inventory_item_id').references(() => inventoryItems.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    unique('cashbook_entry_items_entry_reward_type_unique')
      .on(t.entryId, t.spendRewardTypeId)
      .nullsNotDistinct(),
    check(
      'cashbook_entry_items_target_check',
      sql`(${t.targetType} IS NULL) = (${t.targetId} IS NULL)
          AND (${t.itemName} IS NULL OR ${t.targetId} IS NULL)`,
    ),
  ],
)

/** 계산기 사냥 기록의 입력. 직접 입력 사냥은 친 메소가 있고 켠 효과 두 칸이 비어 있다. */
export const cashbookEntryHuntInputs = pgTable('cashbook_entry_hunt_inputs', {
  id: uuid('id').primaryKey().defaultRandom(),
  entryId: uuid('entry_id')
    .notNull()
    .unique()
    .references(() => cashbookEntries.id, { onDelete: 'cascade' }),
  characterLevel: integer('character_level'),
  missedMobQuantity: integer('missed_mob_quantity'),
  /** 소형 재물 획득의 비약을 켰는지 */
  usesWealthPotion: boolean('uses_wealth_potion'),
  /** 유니온의 부를 켰는지 */
  usesUnionWealth: boolean('uses_union_wealth'),
  /** 유니온의 부 단계 1 ~ 3 */
  unionWealthTier: integer('union_wealth_tier'),
  fragmentQuantity: integer('fragment_quantity'),
  fragmentPriceMeso: bigint('fragment_price_meso', { mode: 'number' }),
  /** 그때의 캐릭터 메소 획득량(%) */
  mesoAcquisitionPercent: integer('meso_acquisition_percent'),
  /** 직접 입력 사냥에 친 메소. 차 있으면 직접 입력이다. */
  typedMeso: bigint('typed_meso', { mode: 'number' }),
  /** 몬스터파크 핸즈로 사냥한 시간. 차 있으면 핸즈이고, 그때 계산기 칸과 typed_meso 는 빈다. */
  handsHours: integer('hands_hours'),
})

/** 메소 이전 기록의 입력. 이전 시트를 다시 열 때 쓴다. */
export const cashbookEntryTransferInputs = pgTable('cashbook_entry_transfer_inputs', {
  id: uuid('id').primaryKey().defaultRandom(),
  entryId: uuid('entry_id')
    .notNull()
    .unique()
    .references(() => cashbookEntries.id, { onDelete: 'cascade' }),
  receiverCharacterId: uuid('receiver_character_id').references(() => characters.id, {
    onDelete: 'set null',
  }),
  transferMeso: bigint('transfer_meso', { mode: 'number' }).notNull(),
  feePercent: integer('fee_percent'),
  feeFollowsMvpGrade: boolean('fee_follows_mvp_grade').notNull(),
})

/** 메소 · 메이플포인트 환전 기록의 입력. 환전 시트를 다시 열 때 쓴다. */
export const cashbookEntryExchangeInputs = pgTable('cashbook_entry_exchange_inputs', {
  id: uuid('id').primaryKey().defaultRandom(),
  entryId: uuid('entry_id')
    .notNull()
    .unique()
    .references(() => cashbookEntries.id, { onDelete: 'cascade' }),
  soldMeso: bigint('sold_meso', { mode: 'number' }),
  sellMaplePointPer100mMeso: integer('sell_maple_point_per_100m_meso'),
  boughtMeso: bigint('bought_meso', { mode: 'number' }),
  buyMaplePointPer100mMeso: integer('buy_maple_point_per_100m_meso'),
  mesoMarketFeePercent: integer('meso_market_fee_percent'),
})

/**
 * 헥사 강화에 쓴 조각을 가져온 곳 한 줄. 기타 조각은 기록의 메이플 ID · 월드에서만 가져와 캐릭터가 비어 있고, 사냥 조각은 기록의
 * 캐릭터와 다른 캐릭터에서 가져올 수 있어 그 캐릭터를 적는다. 캐릭터가 빈 줄끼리도 한 줄이어야 해서 유일 기준이 빈 값을 같게 본다.
 */
export const cashbookEntryFragmentUses = pgTable(
  'cashbook_entry_fragment_uses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => cashbookEntries.id, { onDelete: 'cascade' }),
    fragmentSource: fragmentSourceEnum('fragment_source').notNull(),
    characterId: uuid('character_id').references(() => characters.id, { onDelete: 'cascade' }),
    fragmentQuantity: integer('fragment_quantity').notNull(),
  },
  (t) => [
    unique('cashbook_entry_fragment_uses_entry_source_character_unique')
      .on(t.entryId, t.fragmentSource, t.characterId)
      .nullsNotDistinct(),
  ],
)

/** 사냥에서 얻은 어센틱코어 한 줄. 한 기록에 코어마다 한 줄이고, 얻지 않은 코어는 줄이 없다. */
export const cashbookEntryHuntCores = pgTable(
  'cashbook_entry_hunt_cores',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => cashbookEntries.id, { onDelete: 'cascade' }),
    itemId: uuid('item_id')
      .notNull()
      .references(() => items.id),
    quantity: integer('quantity').notNull(),
    /** 판 개당 가격. NULL 은 팔지 않고 보관한 것이고 0 은 0 메소에 판 것이다. */
    priceMeso: bigint('price_meso', { mode: 'number' }),
  },
  (t) => [
    unique('cashbook_entry_hunt_cores_entry_item_unique').on(t.entryId, t.itemId),
    check('cashbook_entry_hunt_cores_quantity_positive', sql`${t.quantity} >= 1`),
  ],
)
