import { Inject, Injectable, Logger } from '@nestjs/common'

import { DB, type Db } from '../../database/database.module'
import type { IdentityContext } from '../identity/identity.guard'
import { lockOwners } from '../users/owner-locks'
import {
  importBossDrops,
  importBossProfitEntries,
  importCashbookEntries,
  importSettledDays,
  pushEnhancementTotals,
  pushRememberedLevels,
} from './import.repository'
import { type PushResult, rejectionOf } from './push-result'
import { logRejections, rejectionsOf } from './rejection-log'
import { pushRecord } from './sync.dto'
import { TABLE_WRITERS } from './tables'

export { type PushResult, rejectionOf } from './push-result'

/** 결과에 붙일 기록 id. 몸이 틀려도 기기가 어느 건인지 알게 row 의 id 를 꺼낸다. */
function recordIdOf(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const row = (raw as { row?: unknown }).row
  if (typeof row !== 'object' || row === null) return null
  const id = (row as { id?: unknown }).id
  return typeof id === 'string' ? id : null
}

/** 기록이 쓰려던 표. 겉이 틀린 기록은 null 이다. */
function tableOf(raw: unknown): string | null {
  const envelope = pushRecord.safeParse(raw)
  return envelope.success ? envelope.data.table : null
}

/**
 * 이어진 넣기를 여러 줄 넣기로 적는 표. 앞의 셋은 처음 동기화가 보내는 줄의 대부분이고, 뒤의 셋은 강화 내역을 받은 기기가 날마다
 * 수십 건씩 보내는 줄이다.
 */
const BULK_WRITERS = {
  bossProfitEntries: importBossProfitEntries,
  bossDrops: importBossDrops,
  cashbookEntries: importCashbookEntries,
  enhancementSettledDays: importSettledDays,
  enhancementTotals: pushEnhancementTotals,
  rememberedLevels: pushRememberedLevels,
} as const

type BulkTable = keyof typeof BULK_WRITERS

/** 여러 줄 넣기로 적는 표의 넣기면 그 표 이름 */
function bulkTableOf(raw: unknown): BulkTable | null {
  const envelope = pushRecord.safeParse(raw)
  if (!envelope.success || envelope.data.action !== 'upsert') return null
  const { table } = envelope.data
  return table in BULK_WRITERS ? (table as BulkTable) : null
}

/** index 부터 이어진 같은 표의 넣기. 여러 줄 넣기로 적는 표가 아니면 null */
function bulkRunAt(
  records: readonly unknown[],
  index: number,
): { table: BulkTable; rows: unknown[] } | null {
  const table = bulkTableOf(records[index])
  if (table === null) return null
  const rows: unknown[] = []
  for (let at = index; at < records.length && bulkTableOf(records[at]) === table; at += 1) {
    rows.push((records[at] as { row: unknown }).row)
  }
  return { table, rows }
}

/**
 * 동기화의 올리기. 종류를 섞은 기록을 한 건씩 자기 트랜잭션에서 적는다. 한 건의 거절이 다른 건을 막지 않는다. 통째로 거절하면
 * 앱이 같은 묶음을 계속 다시 보내 그 사용자의 올리기가 멈춘다. 적기 전에 그 기록의 주인을 잠근다.
 *
 * 보스 수익 건 · 보스 드롭 · 가계부 기록 · 굳은 날 · 강화 합계 · 기억한 레벨의 넣기가 두 건 이상 이어지면 처음 올리기 경로와 같은
 * 쓰기로 한 트랜잭션에 적는다. 한 건씩 적으면 건마다 트랜잭션을 열고 질의가 여덟 번에서 열 번 넘게 차례로 나간다. 결과는 한 건씩 적을
 * 때와 같다.
 *
 * 거절한 기록은 요청마다 로그 한 줄로 남긴다.
 */
@Injectable()
export class SyncPushRepository {
  private readonly logger = new Logger(SyncPushRepository.name)

  constructor(@Inject(DB) private readonly db: Db) {}

  async push(identity: IdentityContext, records: readonly unknown[]): Promise<PushResult[]> {
    const results: PushResult[] = []
    let index = 0
    while (index < records.length) {
      const run = bulkRunAt(records, index)
      if (run !== null && run.rows.length > 1) {
        results.push(
          ...(await this.db.transaction((tx) =>
            BULK_WRITERS[run.table]({ tx, identity }, run.rows),
          )),
        )
        index += run.rows.length
        continue
      }
      results.push(await this.pushOne(identity, records[index]))
      index += 1
    }
    logRejections(
      this.logger,
      '올리기 거절',
      rejectionsOf(results, (at) => tableOf(records[at])),
    )
    return results
  }

  private async pushOne(identity: IdentityContext, raw: unknown): Promise<PushResult> {
    const recordId = recordIdOf(raw)
    const envelope = pushRecord.safeParse(raw)
    if (!envelope.success) {
      return { recordId, ok: false, code: null, reason: '기록의 table · action · row 가 틀렸다' }
    }
    const { table, action, row } = envelope.data
    const prepared = TABLE_WRITERS[table].prepare(action, row)
    if ('reason' in prepared) return { recordId, ok: false, code: null, reason: prepared.reason }
    try {
      const id = await this.db.transaction(async (tx) => {
        const ctx = { tx, identity }
        await lockOwners(tx, await prepared.owners(ctx), 'write')
        return prepared.run(ctx)
      })
      return { recordId, ok: true, id }
    } catch (error) {
      const rejection = rejectionOf(error)
      if (rejection === null) throw error
      return { recordId, ok: false, ...rejection }
    }
  }
}
