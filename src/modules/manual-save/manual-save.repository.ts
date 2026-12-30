import { Inject, Injectable, Logger } from '@nestjs/common'
import { sql } from 'drizzle-orm'

import type { ErrorCode } from '../../common/error-codes'
import { isQueryCanceled } from '../../common/pg-errors'
import { DB, type Db } from '../../database/database.module'
import type { IdentityContext } from '../identity/identity.guard'
import { rejectionOf } from '../sync/push-result'
import { logRejections } from '../sync/rejection-log'
import { pushRecord, type SyncTableName } from '../sync/sync.dto'
import type { PreparedWrite } from '../sync/sync-table'
import { TABLE_WRITERS } from '../sync/tables'
import { lockOwners, type RecordOwner } from '../users/owner-locks'
import type { SavedRecord } from './manual-save.dto'

/**
 * 저장 한 번의 결과. `invalid` 는 그 경로가 받지 않는 표이거나 기록의 모양이 틀린 것이고, `rejected` 는 표의 쓰기 규칙이 거절한
 * 것이고, `overdue` 는 시간 한도를 넘긴 것이다. 어느 쪽이든 아무것도 적지 않는다. `table` 은 걸린 기록이 쓰려던 표이고, 기록의
 * 겉이 틀려 모르면 null 이다.
 */
export type SaveOutcome =
  | { ok: true; results: SavedRecord[] }
  | { ok: false; kind: 'overdue' }
  | {
      ok: false
      kind: 'invalid'
      table: SyncTableName | null
      recordId: string | null
      reason: string
    }
  | {
      ok: false
      kind: 'rejected'
      table: SyncTableName
      recordId: string | null
      code: ErrorCode | null
      reason: string
    }

type Refusal = Extract<SaveOutcome, { reason: string }>

/** 트랜잭션을 되돌리려고 던지는 거절 */
class Refused extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.reason)
  }
}

/** 트랜잭션을 되돌리려고 던지는 시간 한도 넘김 */
class Overdue extends Error {}

/** 모양을 본 기록 한 건 */
interface Envelope {
  table: SyncTableName
  action: 'upsert' | 'delete'
  row: unknown
  recordId: string | null
  prepared: PreparedWrite
}

function recordIdOf(row: unknown): string | null {
  if (typeof row !== 'object' || row === null) return null
  const id = (row as { id?: unknown }).id
  return typeof id === 'string' ? id : null
}

/** 주인 하나를 가리는 글자 */
const ownerKey = (owner: RecordOwner): string =>
  owner.type === 'maple_id' ? `m:${owner.hash}` : `a:${owner.id}`

/** 값 안의 글자 가운데 합쳐져 사라진 줄의 id 를 남은 줄의 id 로 바꾼다. */
function withMergedIds(value: unknown, merged: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return merged.get(value) ?? value
  if (Array.isArray(value)) return value.map((item) => withMergedIds(item, merged))
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, withMergedIds(item, merged)]),
  )
}

/**
 * 손으로 적는 저장 한 번을 받는다. 기능마다의 저장 경로가 모두 이 함수로 적는다.
 *
 * 한 저장의 기록을 한 트랜잭션에 차례로 적고, 하나라도 거절되면 모두 되돌린다. 올리기는 기록마다 따로 적어 드롭 저장이 수익 건만
 * 남기고 끝날 수 있다. 표마다의 쓰기 규칙은 올리기와 같은 것(`TABLE_WRITERS`)이라 같은 요청을 다시 받아도 결과가 같다.
 *
 * 주인은 적기 전에 모아서 한 번에 잠근다. 기록마다 따로 잠그면 주인이 다른 기록을 반대 차례로 실은 두 저장이 서로를 기다린다.
 * 앞 기록이 유일 기준이 같은 줄로 합쳐지면 뒤 기록이 그 기록을 가리키는 칸을 남은 줄의 id 로 바꿔 적는다.
 *
 * 끝나야 하는 시각을 넘기면 적던 것을 되돌린다. 기록 사이마다 시각을 보고, 문장 하나가 남은 시간을 넘기지 못하게 그 트랜잭션의
 * `statement_timeout` 을 남은 시간으로 둔다. 다른 쓰기가 쥔 주인 잠금을 기다리는 시간이 문장의 시간이다.
 *
 * 받지 않았거나 거절한 저장은 로그 한 줄로 남긴다. 응답이 400 · 409 라 요청 로그에는 상태 코드만 남는다.
 */
@Injectable()
export class ManualSaveRepository {
  private readonly logger = new Logger(ManualSaveRepository.name)

  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * @param tables 그 경로가 받는 표. 다른 표의 기록이 있으면 받지 않는다
   * @param deadline 이 저장이 끝나야 하는 시각(ms). 넘기면 되돌리고 `overdue` 로 답한다
   */
  async save(
    identity: IdentityContext,
    records: readonly unknown[],
    tables: readonly SyncTableName[],
    deadline = Number.POSITIVE_INFINITY,
  ): Promise<SaveOutcome> {
    const outcome = await this.write(identity, records, tables, deadline)
    if (!outcome.ok && outcome.kind !== 'overdue') {
      const code = outcome.kind === 'rejected' ? outcome.code : null
      logRejections(this.logger, '저장 거절', [
        { table: outcome.table, code, reason: outcome.reason },
      ])
    }
    return outcome
  }

  /** 저장 한 번의 쓰기. 결과를 로그에 남기는 일은 `save` 가 한다. */
  private async write(
    identity: IdentityContext,
    records: readonly unknown[],
    tables: readonly SyncTableName[],
    deadline: number,
  ): Promise<SaveOutcome> {
    const envelopes: Envelope[] = []
    for (const raw of records) {
      const parsed = pushRecord.safeParse(raw)
      if (!parsed.success) {
        return invalid(null, null, '기록의 table · action · row 가 틀렸다')
      }
      const { table, action, row } = parsed.data
      const recordId = recordIdOf(row)
      if (!tables.includes(table)) {
        return invalid(table, recordId, `이 경로가 받지 않는 표다: ${table}`)
      }
      const prepared = TABLE_WRITERS[table].prepare(action, row)
      if ('reason' in prepared) return invalid(table, recordId, prepared.reason)
      envelopes.push({ table, action, row, recordId, prepared })
    }
    const left = () => deadline - Date.now()
    if (left() <= 0) return { ok: false, kind: 'overdue' }
    try {
      const results = await this.db.transaction(async (tx) => {
        if (Number.isFinite(deadline)) {
          await tx.execute(
            sql`SELECT set_config('statement_timeout', ${String(Math.max(1, Math.ceil(left())))}, true)`,
          )
        }
        const ctx = { tx, identity }
        const locked = new Set<string>()
        const lock = async (owners: readonly RecordOwner[]) => {
          const fresh = owners.filter((owner) => !locked.has(ownerKey(owner)))
          if (fresh.length === 0) return
          await lockOwners(tx, fresh, 'write')
          for (const owner of fresh) locked.add(ownerKey(owner))
        }
        const owners: RecordOwner[] = []
        for (const { prepared } of envelopes) owners.push(...(await prepared.owners(ctx)))
        await lock(owners)

        const merged = new Map<string, string>()
        const saved: SavedRecord[] = []
        for (const envelope of envelopes) {
          if (left() <= 0) throw new Overdue()
          const prepared = merged.size === 0 ? envelope.prepared : remapped(envelope, merged)
          try {
            // 앞 기록이 적은 줄을 따라가야 주인이 나오는 기록은 여기서 더 잠근다.
            await lock(await prepared.owners(ctx))
            const id = await prepared.run(ctx)
            if (envelope.recordId !== null && id !== null && id !== envelope.recordId) {
              merged.set(envelope.recordId, id)
            }
            saved.push({ recordId: envelope.recordId, id })
          } catch (error) {
            const rejection = rejectionOf(error)
            if (rejection === null) throw error
            throw new Refused({
              ok: false,
              kind: 'rejected',
              table: envelope.table,
              recordId: envelope.recordId,
              ...rejection,
            })
          }
        }
        return saved
      })
      return { ok: true, results }
    } catch (error) {
      if (error instanceof Refused) return error.refusal
      if (error instanceof Overdue || (Number.isFinite(deadline) && isQueryCanceled(error))) {
        return { ok: false, kind: 'overdue' }
      }
      throw error
    }
  }
}

function invalid(table: SyncTableName | null, recordId: string | null, reason: string): Refusal {
  return { ok: false, kind: 'invalid', table, recordId, reason }
}

/** 합쳐져 사라진 줄의 id 를 남은 줄의 id 로 바꾼 기록의 쓰기 */
function remapped(envelope: Envelope, merged: ReadonlyMap<string, string>): PreparedWrite {
  const row = withMergedIds(envelope.row, merged)
  const prepared = TABLE_WRITERS[envelope.table].prepare(envelope.action, row)
  if ('reason' in prepared) {
    throw new Refused(invalid(envelope.table, envelope.recordId, prepared.reason))
  }
  return prepared
}
