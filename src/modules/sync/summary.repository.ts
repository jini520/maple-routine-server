import { Inject, Injectable } from '@nestjs/common'
import { type SQL, sql } from 'drizzle-orm'

import { periodStartDate } from '../../common/period-code'
import { DB, type Db } from '../../database/database.module'
import type { IdentityContext } from '../identity/identity.guard'
import { ownedMapleIds } from '../users/maple-id-ownership'

/** 기록의 요약. 기록의 일부만 받은 기기가 받지 않은 기록에 대해 묻는 셋이다. */
export interface SyncSummary {
  /** 메이플 ID 해시마다 처치한 기록이 있는 기간. 기록이 없는 메이플 ID 는 싣지 않는다. */
  periods: Record<string, { codes: string[]; monthlyClearedDates: string[] }>
  /** 데이터 삭제가 지울 건수 */
  counts: {
    bossClears: number
    bossDrops: number
    cashbookEntries: number
    enhancementDays: number
  }
  /** 가장 이른 손입력의 날. 기록 시작일을 이 날 뒤로 옮기면 손으로 적은 기록이 숨는다. */
  earliestHandEntries: { cashbookDate: string | null; bossDate: string | null }
}

/**
 * 이 신원이 쓸 수 있는 메이플 ID 의 기록을 세고 훑는다. 세는 기준은 기기의 `getCacheDataCounts` · `getEarliestHandEntries` ·
 * `findAdjacentPeriodKeyWithRecords` 와 같다. 다르면 다 받은 기기와 일부만 받은 기기가 다른 답을 보인다.
 */
@Injectable()
export class SyncSummaryRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async summary(identity: IdentityContext): Promise<SyncSummary> {
    const owned = ownedMapleIds(identity.nexonAccountId)
    const rows = async <T>(query: SQL): Promise<T[]> => (await this.db.execute(query)).rows as T[]
    /** 이 신원의 살아 있는 수익 건과 그 메이플 ID 해시 */
    const entries = sql`boss_profit_entries e
      JOIN characters c ON c.id = e.character_id
      JOIN maple_ids m ON m.id = c.maple_id AND m.hash IN ${owned}`

    const [periodRows, monthlyRows, counts, handRows] = await Promise.all([
      rows<{ hash: string; code: string }>(sql`
        SELECT DISTINCT m.hash, e.period_code AS code FROM ${entries}
         WHERE e.deleted_at IS NULL AND e.clear_recorded_by IS NOT NULL
         ORDER BY 1, 2`),
      rows<{ hash: string; date: string }>(sql`
        SELECT DISTINCT m.hash, e.cleared_date::text AS date FROM ${entries}
         WHERE e.deleted_at IS NULL AND e.period_code LIKE 'M%' AND e.cleared_date IS NOT NULL
         ORDER BY 1, 2`),
      rows<SyncSummary['counts'] & { cashbookDate: string | null }>(sql`
        WITH mine AS (SELECT id FROM maple_ids WHERE hash IN ${owned}),
             mine_characters AS (SELECT id FROM characters WHERE maple_id IN (SELECT id FROM mine)),
             mine_entries AS (SELECT id, clear_recorded_by, deleted_at FROM boss_profit_entries
                               WHERE character_id IN (SELECT id FROM mine_characters)),
             mine_cashbook AS (SELECT date FROM cashbook_entries
                                WHERE maple_id IN (SELECT id FROM mine) AND deleted_at IS NULL)
        SELECT (SELECT count(*) FROM mine_entries
                 WHERE deleted_at IS NULL AND clear_recorded_by IS NOT NULL)::int AS "bossClears",
               (SELECT count(*) FROM boss_drops
                 WHERE deleted_at IS NULL AND profit_entry_id IN (SELECT id FROM mine_entries))::int AS "bossDrops",
               ((SELECT count(*) FROM mine_cashbook)
                 + (SELECT count(*) FROM inventory_items
                     WHERE maple_id IN (SELECT id FROM mine) AND deleted_at IS NULL))::int AS "cashbookEntries",
               (SELECT count(DISTINCT history_date) FROM enhancement_totals
                 WHERE character_id IN (SELECT id FROM mine_characters) AND deleted_at IS NULL)::int AS "enhancementDays",
               (SELECT min(date) FROM mine_cashbook) AS "cashbookDate"`),
      rows<{ code: string; date: string | null }>(sql`
        SELECT DISTINCT e.period_code AS code, e.cleared_date::text AS date FROM ${entries}
         WHERE e.deleted_at IS NULL
           AND (e.clear_recorded_by = 'manual'
                OR EXISTS (SELECT 1 FROM boss_drops d
                            WHERE d.profit_entry_id = e.id AND d.deleted_at IS NULL))`),
    ])

    const periods: SyncSummary['periods'] = {}
    const periodOf = (hash: string) => (periods[hash] ??= { codes: [], monthlyClearedDates: [] })
    for (const row of periodRows) periodOf(row.hash).codes.push(row.code)
    for (const row of monthlyRows) periodOf(row.hash).monthlyClearedDates.push(row.date)
    const [{ cashbookDate, ...count }] = counts
    // 잡은 날을 모르는 처치는 그 기간의 첫날로 본다.
    const bossDates = handRows.flatMap((row) => row.date ?? periodStartDate(row.code) ?? [])
    return {
      periods,
      counts: count,
      earliestHandEntries: { cashbookDate, bossDate: bossDates.sort()[0] ?? null },
    }
  }
}
