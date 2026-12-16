import { Inject, Injectable } from '@nestjs/common'

import { DB, type Db } from '../../database/database.module'
import type { IdentityContext } from '../identity/identity.guard'
import { lockOwners } from '../users/owner-locks'
import { importBossProfitEntries } from './import.repository'
import { type PushResult, rejectionOf } from './push-result'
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

/** 보스 수익 건 넣기인지. 처음 동기화가 보내는 줄의 대부분이다. */
function isBossEntryUpsert(raw: unknown): boolean {
  const envelope = pushRecord.safeParse(raw)
  return (
    envelope.success &&
    envelope.data.table === 'bossProfitEntries' &&
    envelope.data.action === 'upsert'
  )
}

/** index 부터 이어진 보스 수익 건 넣기의 줄. 없으면 빈 배열 */
function bossEntryRunAt(records: readonly unknown[], index: number): unknown[] {
  const rows: unknown[] = []
  for (let at = index; at < records.length && isBossEntryUpsert(records[at]); at += 1) {
    rows.push((records[at] as { row: unknown }).row)
  }
  return rows
}

/**
 * 동기화의 올리기. 종류를 섞은 기록을 한 건씩 자기 트랜잭션에서 적는다. 한 건의 거절이 다른 건을 막지 않는다. 통째로 거절하면
 * 앱이 같은 묶음을 계속 다시 보내 그 사용자의 올리기가 멈춘다. 적기 전에 그 기록의 주인을 잠근다.
 *
 * 보스 수익 건 넣기가 두 건 이상 이어지면 처음 올리기 경로와 같은 쓰기로 한 트랜잭션에 적는다. 한 건씩 적으면 건마다 질의가
 * 열 번 넘게 차례로 나가, 처음 동기화의 100건 한 요청이 몇 초씩 걸린다. 결과는 한 건씩 적을 때와 같다.
 */
@Injectable()
export class SyncPushRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async push(identity: IdentityContext, records: readonly unknown[]): Promise<PushResult[]> {
    const results: PushResult[] = []
    let index = 0
    while (index < records.length) {
      const run = bossEntryRunAt(records, index)
      if (run.length > 1) {
        results.push(
          ...(await this.db.transaction((tx) => importBossProfitEntries({ tx, identity }, run))),
        )
        index += run.length
        continue
      }
      results.push(await this.pushOne(identity, records[index]))
      index += 1
    }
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
