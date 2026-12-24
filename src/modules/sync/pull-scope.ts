import { and, between, gte, inArray, like, or, type SQL, sql } from 'drizzle-orm'
import type { PgColumn } from 'drizzle-orm/pg-core'

import { monthCodeOf, weekCodeOf, weekEndOf } from '../../common/period-code'
import type { PullBody, SyncTableName } from './sync.dto'

/** 받기가 실을 범위. 몸에 없으면 전부 싣는다. 1.1.0+6 까지의 앱이 그렇게 받는다. */
export type PullScope = NonNullable<PullBody['scope']>

/** 주마다 나누는 표. 보스 수익 건과 드롭은 드롭 묶음으로도 실린다. */
const WEEKLY_TABLES: ReadonlySet<SyncTableName> = new Set([
  'bossProfitEntries',
  'bossDrops',
  'enhancementTotals',
  'enhancementSettledDays',
])

/** 가계부 묶음. 조각 보유량과 인벤토리가 전 기간의 기록을 더해 세어 전부 아니면 이번 주의 가계부 기록만 싣는다. */
const CASHBOOK_TABLES: ReadonlySet<SyncTableName> = new Set([
  'cashbookEntries',
  'inventoryItems',
  'rememberedLevels',
])

/**
 * 가계부 묶음을 날짜와 상관없이 싣는지. 다 받는 기기와, 번호 뒤에 바뀐 줄만 받는 평소의 받기다. 사용자가 기록의 날짜를 고칠 수
 * 있어, 평소의 받기가 범위 밖이라고 빼면 이번 주에서 다른 주로 옮긴 기록이 기기에 옛 날짜로 남는다.
 */
const carriesWholeCashbook = (scope: PullScope, after: number): boolean =>
  scope.whole.includes('cashbook') || (scope.base && after > 0)

/** 그 표를 읽을지. 앱을 여는 데 쓰는 표는 나누지 않아 `base` 가 정한다. */
export function readsTable(
  table: SyncTableName,
  scope: PullScope | undefined,
  after: number,
): boolean {
  if (scope === undefined || WEEKLY_TABLES.has(table)) return true
  if (!CASHBOOK_TABLES.has(table)) return scope.base
  return carriesWholeCashbook(scope, after) || (scope.base && table === 'cashbookEntries')
}

/** 여러 조건 가운데 하나라도 맞는 줄. 조건이 없으면 어느 줄도 아니다. */
const anyOf = (conditions: SQL[]): SQL => or(...conditions) ?? sql`false`

/** 날짜(`YYYY-MM-DD`)가 범위의 주에 드는 조건 */
export function dateInScope(date: PgColumn, scope: PullScope | undefined): SQL | undefined {
  if (scope === undefined) return undefined
  const weeks = scope.weeks.map((week) => between(date, week, weekEndOf(week)))
  return anyOf(scope.from === null ? weeks : [gte(date, scope.from), ...weeks])
}

/** 가계부 기록의 날짜가 범위에 드는 조건. 주를 더 받아도 가계부 기록은 오지 않아 `from` 만 본다. */
export function cashbookDateInScope(
  date: PgColumn,
  scope: PullScope | undefined,
  after: number,
): SQL | undefined {
  if (scope === undefined || carriesWholeCashbook(scope, after)) return undefined
  return scope.from === null ? sql`false` : gte(date, scope.from)
}

/** 기간 값이 범위에 드는 조건. 월간은 그 달과 겹치는 주가 하나라도 있으면 든다. */
export function periodInScope(code: PgColumn, scope: PullScope): SQL {
  const codes = scope.weeks.flatMap((week) => [
    weekCodeOf(week) ?? '',
    monthCodeOf(week),
    monthCodeOf(weekEndOf(week)),
  ])
  const conditions = codes.length > 0 ? [inArray(code, [...new Set(codes)])] : []
  if (scope.from !== null) {
    // 기간 값은 첫 글자가 같으면 글자 차례가 곧 시간 차례다.
    conditions.push(
      and(like(code, 'W%'), gte(code, weekCodeOf(scope.from) ?? '')) as SQL,
      and(like(code, 'M%'), gte(code, monthCodeOf(scope.from))) as SQL,
    )
  }
  return anyOf(conditions)
}
