import { Inject, Injectable, Logger } from '@nestjs/common'
import { and, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm'
import type { PgInsertValue, PgTable } from 'drizzle-orm/pg-core'
import type { z } from 'zod'

import type { ErrorCode } from '../../common/error-codes'
import { isCheckViolation, isForeignKeyViolation, isUniqueViolation } from '../../common/pg-errors'
import { DB, type Db } from '../../database/database.module'
import {
  bossDifficulties,
  bossDrops,
  bossProfitEntries,
  characters,
  dropSalePrices,
  cashbookEntries,
  cashbookEntryExchangeInputs,
  cashbookEntryFragmentUses,
  cashbookEntryHuntCores,
  cashbookEntryHuntInputs,
  cashbookEntryItems,
  cashbookEntryTransferInputs,
  enhancementSettledDays,
  enhancementTotals,
  hexaCores,
  mapleIds,
  rememberedLevels,
  symbols,
} from '../../database/schema'
import type { IdentityContext } from '../identity/identity.guard'
import { MapleIdNotOwned } from '../users/maple-id-ownership'
import { characterIdFor, mapleIdRowFor, ownedCharacterIds } from '../users/characters'
import type { Tx } from '../users/nexon-account-store'
import { lockOwners } from '../users/owner-locks'
import { type PushResult, rejectionOf } from './push-result'
import { logRejections, rejectionsOf } from './rejection-log'
import { omit } from './row-owners'
import {
  type BossDropRow,
  bossDropRow,
  type BossProfitEntryRow,
  bossProfitEntryRow,
  type CashbookEntryRow,
  cashbookEntryRow,
  type EnhancementSettledDayRow,
  enhancementSettledDayRow,
  type EnhancementTotalRow,
  enhancementTotalRow,
  type RememberedLevelRow,
  rememberedLevelRow,
  type SyncImportTable,
  type SyncTableName,
} from './sync.dto'
import { mapleIdOwner, reasonOf } from './sync-table'
import { sameContent, type WriteContext } from './sync-write'
import { TABLE_WRITERS } from './tables'
import {
  type EntryGroup,
  settleClearedDrops,
  settleLonelyClearedEntries,
} from './tables/cleared-drops'
import { accountMapleIdHashes } from './tables/account'
import { obtainablePairs } from './tables/boss'
import { ITEM_TARGET_TABLES } from './tables/cashbook'

/** 결과에 붙일 기록 id. 몸이 틀려도 기기가 어느 줄인지 알게 보낸 그대로 꺼낸다. */
function recordIdOf(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const id = (raw as { id?: unknown }).id
  return typeof id === 'string' ? id : null
}

/** 한 요청의 줄마다 결과. 차례는 보낸 차례다. */
class ImportResults {
  private readonly results: (PushResult | null)[]

  constructor(private readonly raws: readonly unknown[]) {
    this.results = raws.map(() => null)
  }

  ok(index: number, id: string | null): void {
    this.results[index] = { recordId: recordIdOf(this.raws[index]), ok: true, id }
  }

  reject(index: number, rejection: { code: ErrorCode | null; reason: string }): void {
    this.results[index] = { recordId: recordIdOf(this.raws[index]), ok: false, ...rejection }
  }

  /** 결과가 빠진 줄이 있으면 서버 잘못이라 던진다. 빈 결과를 받은 것으로 돌려주면 기기가 대기 줄을 지운다. */
  list(): PushResult[] {
    return this.results.map((result, index) => {
      if (result === null) throw new Error(`처음 올리기의 ${index}번째 줄에 결과가 없다`)
      return result
    })
  }
}

/** 검사를 마친 줄과 보낸 차례 */
interface Parsed<Row> {
  index: number
  raw: unknown
  row: Row
}

function parseRows<Row>(
  raws: readonly unknown[],
  schema: z.ZodType<Row>,
  results: ImportResults,
): Parsed<Row>[] {
  const parsed: Parsed<Row>[] = []
  for (const [index, raw] of raws.entries()) {
    const result = schema.safeParse(raw)
    if (result.success) parsed.push({ index, raw, row: result.data })
    else results.reject(index, { code: null, reason: reasonOf(result.error) })
  }
  return parsed
}

const distinct = <T>(values: readonly T[]): T[] => [...new Set(values)]

/** 여러 줄 넣기를 막은 줄의 위반. 이때는 줄마다 올리기로 적어 막은 줄만 거절한다. */
function isRowViolation(error: unknown): boolean {
  return isUniqueViolation(error) || isForeignKeyViolation(error) || isCheckViolation(error)
}

/**
 * 이미 있는 줄이 받은 값 그대로인지. 그런 줄은 다시 적지 않고 받은 것으로 답한다. 같은 값은 다시 적어도 변경 번호가 그대로라 결과가
 * 올리기와 같다.
 *
 * 앱은 답을 처리하기 전에 꺼지면 같은 묶음을 통째로 다시 보낸다. 줄마다 올리기로 적으면 500줄쯤에서 앱의 시간 제한 10초를 넘고, 답을
 * 못 받은 앱이 같은 묶음을 또 보내 처음 동기화가 끝나지 않는다.
 */
function isUnchanged<T extends { deletedAt: Date | null }>(
  existing: T | undefined,
  incoming: Partial<T>,
): boolean {
  return (
    existing !== undefined &&
    existing.deletedAt === null &&
    sameContent(existing, incoming, Object.keys(incoming) as (keyof T)[])
  )
}

/** 캐릭터 줄을 가리킨 줄. 열쇠는 유일 기준을 한 문자열로 만든 것이다. */
interface Keyed<Row> extends Parsed<Row> {
  characterId: string
  key: string
}

/** 기기에 id 가 있는 캐릭터 기록 표의 처음 올리기. 표마다 다른 질의를 넘긴다. */
interface DeviceRowTable<Row extends { id: string; mapleId: string; ocid: string }> {
  name: SyncImportTable
  schema: z.ZodType<Row>
  /** 대상 칸이 종류가 말하는 표에 없는 줄의 거절 이유. 대상 칸이 없는 표는 비운다. */
  missingTargets?(tx: Tx, rows: readonly Parsed<Row>[]): Promise<Map<number, string>>
  keyOf(row: Row, characterId: string): string
  /** 받은 id 가운데 표에 이미 있는 줄. 지운 줄 · 남의 줄도 든다. */
  existingRows(
    tx: Tx,
    ids: readonly string[],
  ): Promise<{ id: string; characterId: string; deletedAt: Date | null }[]>
  /** 유일 기준이 같은 줄. 열쇠마다 그 줄의 id 와 지운 줄인지 */
  sameKeys(
    tx: Tx,
    rows: readonly Keyed<Row>[],
  ): Promise<Map<string, { id: string; deleted: boolean }>>
  insert(tx: Tx, rows: readonly Keyed<Row>[]): Promise<void>
}

const keyText = (...parts: readonly unknown[]) => JSON.stringify(parts)

/** 줄마다 가리킬 캐릭터 줄 id. 메이플 ID 가 보낸 신원의 것이 아니면 그 줄을 거절한다. */
async function characterIdsOf<Row extends { mapleId: string; ocid: string }>(
  ctx: WriteContext,
  rows: readonly Parsed<Row>[],
  results: ImportResults,
): Promise<Map<number, string>> {
  const found = new Map<string, string | MapleIdNotOwned>()
  for (const pair of distinct(rows.map(({ row }) => keyText(row.mapleId, row.ocid)))) {
    const [mapleId, ocid] = JSON.parse(pair) as [string, string]
    try {
      found.set(pair, await characterIdFor(ctx.tx, ctx.identity.nexonAccountId, mapleId, ocid))
    } catch (error) {
      if (!(error instanceof MapleIdNotOwned)) throw error
      found.set(pair, error)
    }
  }
  const ids = new Map<number, string>()
  for (const { index, row } of rows) {
    const characterId = found.get(keyText(row.mapleId, row.ocid))!
    if (typeof characterId === 'string') ids.set(index, characterId)
    else results.reject(index, rejectionOf(characterId)!)
  }
  return ids
}

/**
 * 유일 기준이 같은 줄이 살아 있을 때 하는 일. `keep` 은 내용을 견주지 않고 그 줄의 id 로 받는다. `compare` 는 올리기의 쓰기로 넘겨
 * 내용이 다르면 duplicate_record 로 거절한다.
 */
type LiveSameKey = 'keep' | 'compare'

/**
 * 기기에 id 가 있는 표의 처음 올리기. 처음 보는 줄은 여러 줄 넣기 한 번으로 넣고, 이미 있고 값이 같은 줄은 다시 적지 않는다.
 *
 * 유일 기준이 같은 줄이 살아 있으면 덮지 않고 그 줄의 id 로 받는다. 처음 동기화는 받기를 먼저 끝내 그때 서버에 있던 줄은 기기에도
 * 있고, 그 뒤 다른 기기가 먼저 넣은 줄은 먼저 올린 쪽이 남는다. 같은 id 의 줄이 다른 값으로 있거나, 같은 기준의 지운 줄만 있거나,
 * 한 요청에 같은 줄이 두 번 오면 올리기의 쓰기로 한 줄씩 적는다. 다시 보내기 전에 고친 줄과 데이터 삭제 뒤 다시 받은 줄이고 드물다.
 *
 * 올리기가 이어진 넣기를 이 쓰기로 적을 때는 `liveSameKey` 를 `compare` 로 준다. 같은 기준의 살아 있는 줄도 올리기의 쓰기로 적어
 * 결과가 한 건씩 적을 때와 같다.
 */
async function importDeviceRows<Row extends { id: string; mapleId: string; ocid: string }>(
  ctx: WriteContext,
  raws: readonly unknown[],
  table: DeviceRowTable<Row>,
  liveSameKey: LiveSameKey = 'keep',
): Promise<PushResult[]> {
  const { tx } = ctx
  const results = new ImportResults(raws)
  const parsed = parseRows(raws, table.schema, results)
  await lockOwners(tx, distinct(parsed.map(({ row }) => row.mapleId)).map(mapleIdOwner), 'write')

  const missing = (await table.missingTargets?.(tx, parsed)) ?? new Map<number, string>()
  for (const [index, reason] of missing) results.reject(index, { code: null, reason })
  const targeted = parsed.filter(({ index }) => !missing.has(index))
  const characterIds = await characterIdsOf(ctx, targeted, results)
  const keyed: Keyed<Row>[] = targeted.flatMap((one) => {
    const characterId = characterIds.get(one.index)
    return characterId === undefined
      ? []
      : [{ ...one, characterId, key: table.keyOf(one.row, characterId) }]
  })
  const existing = new Map(
    (
      await table.existingRows(
        tx,
        keyed.map(({ row }) => row.id),
      )
    ).map((row) => [row.id, row]),
  )
  const sameKeys = await table.sameKeys(
    tx,
    keyed.filter(({ row }) => !existing.has(row.id)),
  )

  const inserts: Keyed<Row>[] = []
  const oneByOne: Keyed<Row>[] = []
  const seenIds = new Set<string>()
  const seenKeys = new Set<string>()
  for (const one of keyed) {
    const sameKey = sameKeys.get(one.key)
    const incoming = { ...omit(one.row, ['mapleId', 'ocid']), characterId: one.characterId }
    if (seenIds.has(one.row.id) || seenKeys.has(one.key)) {
      oneByOne.push(one)
    } else if (isUnchanged(existing.get(one.row.id), incoming)) {
      results.ok(one.index, one.row.id)
    } else if (existing.has(one.row.id)) {
      oneByOne.push(one)
    } else if (sameKey === undefined) {
      inserts.push(one)
    } else if (sameKey.deleted || liveSameKey === 'compare') {
      oneByOne.push(one)
    } else {
      results.ok(one.index, sameKey.id)
    }
    seenIds.add(one.row.id)
    seenKeys.add(one.key)
  }

  if (inserts.length > 0) {
    try {
      await tx.transaction((savepoint) => table.insert(savepoint, inserts))
      for (const one of inserts) results.ok(one.index, one.row.id)
    } catch (error) {
      if (!isRowViolation(error)) throw error
      oneByOne.push(...inserts)
    }
  }
  for (const one of oneByOne.sort((a, b) => a.index - b.index)) {
    await writeOne(ctx, table.name, one, results)
  }
  return results.list()
}

/** 줄 하나를 올리기의 쓰기로 적는다. 그 줄의 거절이 다른 줄을 되돌리지 않게 저장점 안에서 적는다. */
async function writeOne(
  ctx: WriteContext,
  name: SyncTableName,
  one: Parsed<unknown>,
  results: ImportResults,
): Promise<void> {
  const prepared = TABLE_WRITERS[name].prepare('upsert', one.raw)
  if ('reason' in prepared) {
    results.reject(one.index, { code: null, reason: prepared.reason })
    return
  }
  try {
    const id = await ctx.tx.transaction((savepoint) =>
      prepared.run({ tx: savepoint, identity: ctx.identity }),
    )
    results.ok(one.index, id)
  } catch (error) {
    const rejection = rejectionOf(error)
    if (rejection === null) throw error
    results.reject(one.index, rejection)
  }
}

/** 열쇠 칸 묶음이 받은 값 묶음 가운데 하나인지 */
const tupleIn = (columns: SQL, tuples: SQL[]) => sql`(${columns}) IN (${sql.join(tuples, sql`, `)})`

const enhancementTotalsImport: DeviceRowTable<EnhancementTotalRow> = {
  name: 'enhancementTotals',
  schema: enhancementTotalRow,
  keyOf: (row, characterId) => keyText(characterId, row.historyDate, row.category, row.itemName),
  async existingRows(tx, ids) {
    if (ids.length === 0) return []
    return tx
      .select()
      .from(enhancementTotals)
      .where(inArray(enhancementTotals.id, [...ids]))
  },
  async sameKeys(tx, rows) {
    if (rows.length === 0) return new Map()
    const t = enhancementTotals
    const found = await tx
      .select({
        id: t.id,
        characterId: t.characterId,
        historyDate: t.historyDate,
        category: t.category,
        itemName: t.itemName,
        deletedAt: t.deletedAt,
      })
      .from(t)
      .where(
        tupleIn(
          sql`${t.characterId}, ${t.historyDate}, ${t.category}, ${t.itemName}`,
          rows.map(
            ({ row, characterId }) =>
              sql`(${characterId}::uuid, ${row.historyDate}, ${row.category}::enhancement_category, ${row.itemName})`,
          ),
        ),
      )
    return new Map(
      found.map((row) => [
        keyText(row.characterId, row.historyDate, row.category, row.itemName),
        { id: row.id, deleted: row.deletedAt !== null },
      ]),
    )
  },
  async insert(tx, rows) {
    await tx
      .insert(enhancementTotals)
      .values(
        rows.map(({ row, characterId }) => ({ ...omit(row, ['mapleId', 'ocid']), characterId })),
      )
  },
}

const rememberedLevelsImport: DeviceRowTable<RememberedLevelRow> = {
  name: 'rememberedLevels',
  schema: rememberedLevelRow,
  keyOf: (row, characterId) => keyText(characterId, row.type, row.targetId),
  async missingTargets(tx, rows) {
    const idsOf = (type: RememberedLevelRow['type']) =>
      distinct(rows.filter(({ row }) => row.type === type).map(({ row }) => row.targetId))
    const symbolIds = idsOf('symbol')
    const hexaIds = idsOf('hexa')
    const found = new Set([
      ...(symbolIds.length === 0
        ? []
        : await tx.select({ id: symbols.id }).from(symbols).where(inArray(symbols.id, symbolIds))
      ).map((row) => keyText('symbol', row.id)),
      ...(hexaIds.length === 0
        ? []
        : await tx
            .select({ id: hexaCores.id })
            .from(hexaCores)
            .where(inArray(hexaCores.id, hexaIds))
      ).map((row) => keyText('hexa', row.id)),
    ])
    return new Map(
      rows
        .filter(({ row }) => !found.has(keyText(row.type, row.targetId)))
        .map(({ index, row }) => [index, `종류가 말하는 표에 없는 대상이다: ${row.targetId}`]),
    )
  },
  async existingRows(tx, ids) {
    if (ids.length === 0) return []
    return tx
      .select()
      .from(rememberedLevels)
      .where(inArray(rememberedLevels.id, [...ids]))
  },
  async sameKeys(tx, rows) {
    if (rows.length === 0) return new Map()
    const t = rememberedLevels
    const found = await tx
      .select({
        id: t.id,
        characterId: t.characterId,
        type: t.type,
        targetId: t.targetId,
        deletedAt: t.deletedAt,
      })
      .from(t)
      .where(
        tupleIn(
          sql`${t.characterId}, ${t.type}, ${t.targetId}`,
          rows.map(
            ({ row, characterId }) =>
              sql`(${characterId}::uuid, ${row.type}::remembered_level_type, ${row.targetId}::uuid)`,
          ),
        ),
      )
    return new Map(
      found.map((row) => [
        keyText(row.characterId, row.type, row.targetId),
        { id: row.id, deleted: row.deletedAt !== null },
      ]),
    )
  },
  async insert(tx, rows) {
    await tx
      .insert(rememberedLevels)
      .values(
        rows.map(({ row, characterId }) => ({ ...omit(row, ['mapleId', 'ocid']), characterId })),
      )
  },
}

/** 올리기가 이어진 강화 합계 넣기를 적는 쓰기. 결과는 한 건씩 적을 때와 같다. */
export const pushEnhancementTotals = (
  ctx: WriteContext,
  raws: readonly unknown[],
): Promise<PushResult[]> => importDeviceRows(ctx, raws, enhancementTotalsImport, 'compare')

/** 올리기가 이어진 기억한 레벨 넣기를 적는 쓰기. 결과는 한 건씩 적을 때와 같다. */
export const pushRememberedLevels = (
  ctx: WriteContext,
  raws: readonly unknown[],
): Promise<PushResult[]> => importDeviceRows(ctx, raws, rememberedLevelsImport, 'compare')

/**
 * 굳은 날의 처음 올리기. 넥슨 계정마다 날은 같은 사실이라 살아 있는 줄은 두고, 지운 줄만 되살리며, 없는 날은 여러 줄 넣기 한
 * 번으로 넣는다. 그 계정의 메이플 ID 를 모두 잠근다. 올리기도 굳은 날 넣기가 이어지면 이 쓰기를 쓴다.
 */
export async function importSettledDays(
  ctx: WriteContext,
  raws: readonly unknown[],
): Promise<PushResult[]> {
  const { tx, identity } = ctx
  const results = new ImportResults(raws)
  const parsed = parseRows<EnhancementSettledDayRow>(raws, enhancementSettledDayRow, results)
  const hashes = distinct(parsed.map(({ row }) => row.mapleId))
  const owners: string[] = []
  for (const hash of hashes) owners.push(...(await accountMapleIdHashes(tx, hash)))
  await lockOwners(tx, distinct(owners).map(mapleIdOwner), 'write')

  const accountOf = new Map<string, string | MapleIdNotOwned>()
  for (const hash of hashes) {
    try {
      const mapleId = await mapleIdRowFor(tx, identity.nexonAccountId, hash)
      const [row] = await tx
        .select({ nexonAccountId: mapleIds.nexonAccountId })
        .from(mapleIds)
        .where(eq(mapleIds.id, mapleId))
      accountOf.set(hash, row.nexonAccountId)
    } catch (error) {
      if (!(error instanceof MapleIdNotOwned)) throw error
      accountOf.set(hash, error)
    }
  }
  const keyed = parsed.flatMap(({ index, row }) => {
    const account = accountOf.get(row.mapleId)!
    if (typeof account !== 'string') {
      results.reject(index, rejectionOf(account)!)
      return []
    }
    return [
      {
        index,
        key: { nexonAccountId: account, apiType: row.apiType, historyDate: row.historyDate },
      },
    ]
  })
  if (keyed.length === 0) return results.list()

  const t = enhancementSettledDays
  const keys = [...new Map(keyed.map(({ key }) => [keyText(key), key])).values()]
  await tx
    .insert(t)
    .values(keys)
    .onConflictDoUpdate({
      target: [t.nexonAccountId, t.apiType, t.historyDate],
      set: { deletedAt: null, updatedAt: sql`now()` },
      // 살아 있는 줄은 고치지 않는다. 고치면 변경 번호가 올라 같은 날을 모든 기기가 다시 받는다.
      setWhere: sql`${t.deletedAt} IS NOT NULL`,
    })
  const written = await tx
    .select({
      id: t.id,
      nexonAccountId: t.nexonAccountId,
      apiType: t.apiType,
      historyDate: t.historyDate,
    })
    .from(t)
    .where(
      and(
        inArray(t.nexonAccountId, distinct(keys.map((key) => key.nexonAccountId))),
        tupleIn(
          sql`${t.nexonAccountId}, ${t.apiType}, ${t.historyDate}`,
          keys.map(
            (key) =>
              sql`(${key.nexonAccountId}::uuid, ${key.apiType}::enhancement_api_type, ${key.historyDate})`,
          ),
        ),
      ),
    )
  const idOf = new Map(
    written.map(({ id, ...key }) => [
      keyText({
        nexonAccountId: key.nexonAccountId,
        apiType: key.apiType,
        historyDate: key.historyDate,
      }),
      id,
    ]),
  )
  for (const { index, key } of keyed) results.ok(index, idOf.get(keyText(key)) ?? null)
  return results.list()
}

/** 보스 수익 건의 유일 기준 열쇠. 난이도로 가리는 기준과, 처치한 줄끼리 보스로 가리는 기준이다. */
function entryKeys(row: BossProfitEntryRow, characterId: string, bossId: string): string[] {
  const keys = [keyText('difficulty', characterId, row.bossDifficultyId, row.periodCode)]
  if (row.clearRecordedBy !== null)
    keys.push(keyText('cleared', characterId, bossId, row.periodCode))
  return keys
}

/** 서버에 살아 있는 수익 건 가운데 올리기의 같은 기준 줄로 잡히는 것이 있는지. 올리기(`bossProfitEntriesTable`)와 같은 조건 */
function hasSameKey(
  live: readonly { id: string; bossDifficultyId: string; bossId: string; cleared: boolean }[],
  row: BossProfitEntryRow,
  bossId: string,
): boolean {
  return live.some(
    (other) =>
      other.id !== row.id &&
      (other.bossDifficultyId === row.bossDifficultyId ||
        (row.clearRecordedBy !== null && other.bossId === bossId && other.cleared)),
  )
}

/**
 * 보스 수익 건의 처음 올리기. 처음 보는 줄은 여러 줄 넣기 한 번으로 넣고, 처치 드롭 정리는 정리할 것이 있는 묶음에만 돌린다.
 *
 * 이미 있고 값이 같은 줄은 다시 적지 않는다. 그 줄을 적은 요청이 묶음을 이미 정리했다. 같은 id 의 줄이 다른 값으로 있거나, 같은
 * 기준의 줄이 살아 있거나, 한 요청에 같은 기준이 두 번 오면 올리기의 쓰기로 한 건씩 적는다. 그래서 결과는 올리기와 같다. 같은
 * 기준인데 내용이 다르면 duplicate_record 다. 처음 보는 줄은 묶음에 다른 줄이 없으면 정리할 것이 없다. 묶음에 처치한 줄이 있고 다른
 * 줄이나 드롭이 함께 있을 때만 정리한다. 올리기도 보스 수익 건 넣기가 이어지면 이 쓰기를 쓴다.
 */
export async function importBossProfitEntries(
  ctx: WriteContext,
  raws: readonly unknown[],
): Promise<PushResult[]> {
  const { tx } = ctx
  const results = new ImportResults(raws)
  const parsed = parseRows(raws, bossProfitEntryRow, results)
  await lockOwners(tx, distinct(parsed.map(({ row }) => row.mapleId)).map(mapleIdOwner), 'write')

  const characterIds = await characterIdsOf(ctx, parsed, results)
  const difficultyIds = distinct(parsed.map(({ row }) => row.bossDifficultyId))
  const difficulties = new Map(
    (difficultyIds.length === 0
      ? []
      : await tx
          .select({
            id: bossDifficulties.id,
            bossId: bossDifficulties.bossId,
            cycle: bossDifficulties.cycle,
          })
          .from(bossDifficulties)
          .where(inArray(bossDifficulties.id, difficultyIds))
    ).map((row) => [row.id, row]),
  )
  const checked = parsed.flatMap((one) => {
    const characterId = characterIds.get(one.index)
    if (characterId === undefined) return []
    const difficulty = difficulties.get(one.row.bossDifficultyId)
    if (difficulty === undefined) {
      results.reject(one.index, {
        code: null,
        reason: `난이도 표에 없는 줄이다: ${one.row.bossDifficultyId}`,
      })
      return []
    }
    if (one.row.periodCode[0] !== (difficulty.cycle === 'weekly' ? 'W' : 'M')) {
      results.reject(one.index, {
        code: null,
        reason: `기간 값이 난이도의 주기와 다르다: ${one.row.periodCode}`,
      })
      return []
    }
    return [{ ...one, characterId, bossId: difficulty.bossId }]
  })

  const t = bossProfitEntries
  const ids = checked.map(({ row }) => row.id)
  const existing = new Map(
    (ids.length === 0 ? [] : await tx.select().from(t).where(inArray(t.id, ids))).map((row) => [
      row.id,
      row,
    ]),
  )
  const pairs = distinct(
    checked.map(({ characterId, row }) => keyText(characterId, row.periodCode)),
  )
  const liveOf = new Map<
    string,
    { id: string; bossDifficultyId: string; bossId: string; cleared: boolean }[]
  >()
  if (pairs.length > 0) {
    const live = await tx
      .select({
        id: t.id,
        characterId: t.characterId,
        periodCode: t.periodCode,
        bossDifficultyId: t.bossDifficultyId,
        bossId: t.bossId,
        clearRecordedBy: t.clearRecordedBy,
      })
      .from(t)
      .where(
        and(
          isNull(t.deletedAt),
          tupleIn(
            sql`${t.characterId}, ${t.periodCode}`,
            pairs.map((pair) => {
              const [characterId, periodCode] = JSON.parse(pair) as [string, string]
              return sql`(${characterId}::uuid, ${periodCode})`
            }),
          ),
        ),
      )
    for (const row of live) {
      const pair = keyText(row.characterId, row.periodCode)
      liveOf.set(pair, [
        ...(liveOf.get(pair) ?? []),
        { ...row, cleared: row.clearRecordedBy !== null },
      ])
    }
  }

  const valuesOf = ({ row, characterId, bossId }: (typeof checked)[number]) => ({
    ...omit(row, ['mapleId', 'ocid']),
    characterId,
    bossId,
  })
  const inserts: typeof checked = []
  const oneByOne: Parsed<BossProfitEntryRow>[] = []
  const seenIds = new Set<string>()
  const seenKeys = new Set<string>()
  for (const one of checked) {
    const keys = entryKeys(one.row, one.characterId, one.bossId)
    const live = liveOf.get(keyText(one.characterId, one.row.periodCode)) ?? []
    if (
      seenIds.has(one.row.id) ||
      keys.some((key) => seenKeys.has(key)) ||
      hasSameKey(live, one.row, one.bossId)
    ) {
      oneByOne.push(one)
    } else if (isUnchanged(existing.get(one.row.id), valuesOf(one))) {
      results.ok(one.index, one.row.id)
    } else if (existing.has(one.row.id)) {
      oneByOne.push(one)
    } else {
      inserts.push(one)
    }
    seenIds.add(one.row.id)
    for (const key of keys) seenKeys.add(key)
  }

  if (inserts.length > 0) {
    try {
      await tx.transaction(async (savepoint) => {
        await savepoint.insert(t).values(inserts.map(valuesOf))
        for (const group of await groupsToSettle(savepoint, inserts)) {
          await settleClearedDrops({ tx: savepoint, identity: ctx.identity }, group)
        }
      })
      for (const one of inserts) results.ok(one.index, one.row.id)
    } catch (error) {
      if (!isRowViolation(error)) throw error
      oneByOne.push(...inserts)
    }
  }
  for (const one of oneByOne.sort((a, b) => a.index - b.index)) {
    await writeOne(ctx, 'bossProfitEntries', one, results)
  }
  return results.list()
}

/**
 * 넣은 줄의 묶음 가운데 처치 드롭 정리가 할 일이 있는 것. 처치한 줄이 있고, 다른 줄이나 드롭이 함께 있는 묶음이다. 처치한 줄이 없으면
 * 정리는 아무것도 안 하고, 처치한 줄 하나뿐이고 드롭도 없으면 옮기거나 지울 줄이 없다.
 */
async function groupsToSettle(
  tx: Tx,
  rows: readonly { characterId: string; bossId: string; row: BossProfitEntryRow }[],
): Promise<EntryGroup[]> {
  const t = bossProfitEntries
  const groups = [
    ...new Map(
      rows.map(({ characterId, bossId, row }) => [
        keyText(characterId, bossId, row.periodCode),
        sql`(${characterId}::uuid, ${bossId}::uuid, ${row.periodCode})`,
      ]),
    ).values(),
  ]
  if (groups.length === 0) return []
  const found = await tx
    .select({ characterId: t.characterId, bossId: t.bossId, periodCode: t.periodCode })
    .from(t)
    .where(
      and(
        isNull(t.deletedAt),
        tupleIn(sql`${t.characterId}, ${t.bossId}, ${t.periodCode}`, groups),
      ),
    )
    .groupBy(t.characterId, t.bossId, t.periodCode)
    .having(
      sql`bool_or(${t.clearRecordedBy} IS NOT NULL) AND (count(*) > 1 OR bool_or(EXISTS (
        SELECT 1 FROM ${bossDrops} WHERE ${bossDrops.profitEntryId} = ${t.id} AND ${bossDrops.deletedAt} IS NULL)))`,
    )
  return found
}

/** 여러 줄 넣기를 나눠 넣는 줄 수. 한 문장의 인자 수 상한(65,535)을 품목처럼 칸이 많은 표에서도 넘지 않게 한다. */
const INSERT_CHUNK = 1_000

async function insertChunks<T extends PgTable>(
  tx: Tx,
  table: T,
  values: readonly PgInsertValue<T>[],
): Promise<void> {
  for (let at = 0; at < values.length; at += INSERT_CHUNK) {
    await tx.insert(table).values(values.slice(at, at + INSERT_CHUNK))
  }
}

/** 메이플 ID 해시 · ocid 해시 쌍마다 캐릭터 줄 id. 신원의 것이 아니면 그 거절을 담는다. */
async function characterIdsByPair(
  ctx: WriteContext,
  pairs: readonly string[],
): Promise<Map<string, string | MapleIdNotOwned>> {
  const found = new Map<string, string | MapleIdNotOwned>()
  for (const pair of distinct(pairs)) {
    const [mapleId, ocid] = JSON.parse(pair) as [string, string]
    try {
      found.set(pair, await characterIdFor(ctx.tx, ctx.identity.nexonAccountId, mapleId, ocid))
    } catch (error) {
      if (!(error instanceof MapleIdNotOwned)) throw error
      found.set(pair, error)
    }
  }
  return found
}

/** 검사를 마친 가계부 기록과 가리킬 캐릭터 줄 id */
interface CheckedCashbookEntry extends Parsed<CashbookEntryRow> {
  mapleId: string
  characterId: string | null
  receiverCharacterId: string | null
  fragmentCharacterIds: (string | null)[]
}

/** 기록 줄에 적을 값 */
const entryValuesOf = ({ row, mapleId, characterId }: CheckedCashbookEntry) => ({
  ...omit(row, [
    'mapleId',
    'ocid',
    'items',
    'huntInput',
    'transferInput',
    'exchangeInput',
    'fragmentUses',
    'huntCores',
  ]),
  mapleId,
  characterId,
})

/** 기록의 딸린 줄에 적을 값. 표마다 줄 여럿이고 없으면 빈 배열이다. */
const childValuesOf = ({
  row,
  receiverCharacterId,
  fragmentCharacterIds,
}: CheckedCashbookEntry) => ({
  items: row.items.map((item) => ({ ...item, entryId: row.id })),
  hunts: row.huntInput === null ? [] : [{ ...row.huntInput, entryId: row.id }],
  exchanges: row.exchangeInput === null ? [] : [{ ...row.exchangeInput, entryId: row.id }],
  transfers:
    row.transferInput === null
      ? []
      : [
          {
            ...omit(row.transferInput, ['receiverMapleId', 'receiverOcid']),
            receiverCharacterId,
            entryId: row.id,
          },
        ],
  fragmentUses: row.fragmentUses.map((use, at) => ({
    ...omit(use, ['ocid']),
    characterId: fragmentCharacterIds[at] ?? null,
    entryId: row.id,
  })),
  huntCores: row.huntCores.map((core) => ({ ...core, entryId: row.id })),
})

type ChildTable = keyof ReturnType<typeof childValuesOf>

/** 딸린 줄 묶음을 견주는 글자. 품목 · 조각 사용 · 코어는 차례 칸이 없어 줄의 값으로 차례를 정하고, 줄 id 와 빈 칸은 뺀다. */
const childrenText = (children: Record<ChildTable, readonly object[]>): string =>
  JSON.stringify(
    (['items', 'hunts', 'exchanges', 'transfers', 'fragmentUses', 'huntCores'] as const).map(
      (name) =>
        children[name]
          .map((child) =>
            JSON.stringify(
              Object.entries(child)
                .filter(([key, value]) => key !== 'id' && value !== null)
                .sort(([a], [b]) => (a < b ? -1 : 1)),
            ),
          )
          .sort(),
    ),
  )

/** 기록 id 마다 서버에 있는 딸린 줄의 `childrenText` */
async function storedChildrenTexts(tx: Tx, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const entryIds = [...ids]
  // 트랜잭션은 연결 하나라 질의를 한 번에 하나씩 보낸다.
  const items = await tx
    .select()
    .from(cashbookEntryItems)
    .where(inArray(cashbookEntryItems.entryId, entryIds))
  const hunts = await tx
    .select()
    .from(cashbookEntryHuntInputs)
    .where(inArray(cashbookEntryHuntInputs.entryId, entryIds))
  const exchanges = await tx
    .select()
    .from(cashbookEntryExchangeInputs)
    .where(inArray(cashbookEntryExchangeInputs.entryId, entryIds))
  const transfers = await tx
    .select()
    .from(cashbookEntryTransferInputs)
    .where(inArray(cashbookEntryTransferInputs.entryId, entryIds))
  const fragmentUses = await tx
    .select()
    .from(cashbookEntryFragmentUses)
    .where(inArray(cashbookEntryFragmentUses.entryId, entryIds))
  const huntCores = await tx
    .select()
    .from(cashbookEntryHuntCores)
    .where(inArray(cashbookEntryHuntCores.entryId, entryIds))
  const byEntry = (rows: readonly { entryId: string }[]) => {
    const groups = new Map<string, object[]>()
    for (const row of rows) groups.set(row.entryId, [...(groups.get(row.entryId) ?? []), row])
    return groups
  }
  const grouped = {
    items: byEntry(items),
    hunts: byEntry(hunts),
    exchanges: byEntry(exchanges),
    transfers: byEntry(transfers),
    fragmentUses: byEntry(fragmentUses),
    huntCores: byEntry(huntCores),
  }
  return new Map(
    ids.map((id) => [
      id,
      childrenText({
        items: grouped.items.get(id) ?? [],
        hunts: grouped.hunts.get(id) ?? [],
        exchanges: grouped.exchanges.get(id) ?? [],
        transfers: grouped.transfers.get(id) ?? [],
        fragmentUses: grouped.fragmentUses.get(id) ?? [],
        huntCores: grouped.huntCores.get(id) ?? [],
      }),
    ]),
  )
}

/**
 * 가계부 기록의 처음 올리기. 처음 보는 기록은 기록과 딸린 줄(품목 · 사냥 · 이전 · 환전 · 조각 사용 · 코어)을 표마다 여러 줄 넣기로 넣는다.
 *
 * 가계부 기록은 내용으로 가리지 않아 같은 기준의 줄이 없다. 이미 있고 딸린 줄까지 값이 같은 기록은 다시 적지 않는다. 같은 id 의 줄이
 * 다른 값으로 있거나 한 요청에 같은 id 가 두 번 오면 올리기의 쓰기로 한 건씩 적는다. 검사는 올리기와 같은 차례(품목 대상 · 코어 ·
 * 메이플 ID · 캐릭터 · 받는 캐릭터 · 조각을 가져온 캐릭터)로 하고 거절 이유도 같다. 새로 넣은 기록은 넣을 때 변경 번호를 받고 딸린
 * 줄은 같은 트랜잭션에 들어가, 올리기처럼 번호를 다시 올리지 않는다.
 */
export async function importCashbookEntries(
  ctx: WriteContext,
  raws: readonly unknown[],
): Promise<PushResult[]> {
  const { tx, identity } = ctx
  const results = new ImportResults(raws)
  const parsed = parseRows(raws, cashbookEntryRow, results)
  await lockOwners(tx, distinct(parsed.map(({ row }) => row.mapleId)).map(mapleIdOwner), 'write')

  const targetKey = (type: string, id: string) => keyText(type, id)
  const foundTargets = new Set<string>()
  for (const [type, table] of Object.entries(ITEM_TARGET_TABLES)) {
    const ids = distinct(
      parsed.flatMap(({ row }) => [
        ...row.items.flatMap((item) =>
          item.targetType === type && item.targetId !== null ? [item.targetId] : [],
        ),
        ...(type === 'item' ? row.huntCores.map((core) => core.itemId) : []),
      ]),
    )
    if (ids.length === 0) continue
    for (const found of await tx
      .select({ id: table.id })
      .from(table)
      .where(inArray(table.id, ids))) {
      foundTargets.add(targetKey(type, found.id))
    }
  }

  const mapleIdOf = new Map<string, string | MapleIdNotOwned>()
  for (const hash of distinct(parsed.map(({ row }) => row.mapleId))) {
    try {
      mapleIdOf.set(hash, await mapleIdRowFor(tx, identity.nexonAccountId, hash))
    } catch (error) {
      if (!(error instanceof MapleIdNotOwned)) throw error
      mapleIdOf.set(hash, error)
    }
  }
  const characterOf = await characterIdsByPair(
    ctx,
    parsed.flatMap(({ row }) => [
      ...(row.ocid === null ? [] : [keyText(row.mapleId, row.ocid)]),
      ...(row.transferInput?.receiverMapleId != null && row.transferInput.receiverOcid != null
        ? [keyText(row.transferInput.receiverMapleId, row.transferInput.receiverOcid)]
        : []),
      ...row.fragmentUses.flatMap((use) =>
        use.ocid === null ? [] : [keyText(row.mapleId, use.ocid)],
      ),
    ]),
  )
  const characterIdOrNull = (pair: string | null): string | null | MapleIdNotOwned =>
    pair === null ? null : characterOf.get(pair)!

  const checked = parsed.flatMap((one): CheckedCashbookEntry[] => {
    const { row } = one
    const missing =
      row.items.find(
        (item) =>
          item.targetType !== null &&
          item.targetId !== null &&
          !foundTargets.has(targetKey(item.targetType, item.targetId)),
      )?.targetId ??
      row.huntCores.find((core) => !foundTargets.has(targetKey('item', core.itemId)))?.itemId
    if (missing !== undefined) {
      results.reject(one.index, {
        code: null,
        reason: `종류가 말하는 표에 없는 대상이다: ${missing}`,
      })
      return []
    }
    const transfer = row.transferInput
    const steps = [
      mapleIdOf.get(row.mapleId)!,
      characterIdOrNull(row.ocid === null ? null : keyText(row.mapleId, row.ocid)),
      characterIdOrNull(
        transfer?.receiverMapleId != null && transfer.receiverOcid != null
          ? keyText(transfer.receiverMapleId, transfer.receiverOcid)
          : null,
      ),
      ...row.fragmentUses.map((use) =>
        characterIdOrNull(use.ocid === null ? null : keyText(row.mapleId, use.ocid)),
      ),
    ]
    const refused = steps.find((step) => step instanceof MapleIdNotOwned)
    if (refused !== undefined) {
      results.reject(one.index, rejectionOf(refused)!)
      return []
    }
    const [mapleId, characterId, receiverCharacterId, ...fragmentCharacterIds] = steps as (
      string | null
    )[]
    return [
      {
        ...one,
        mapleId: mapleId!,
        characterId,
        receiverCharacterId,
        fragmentCharacterIds,
      },
    ]
  })

  const t = cashbookEntries
  const ids = checked.map(({ row }) => row.id)
  const existing = new Map(
    (ids.length === 0 ? [] : await tx.select().from(t).where(inArray(t.id, ids))).map((row) => [
      row.id,
      row,
    ]),
  )
  const storedChildren = await storedChildrenTexts(tx, [...existing.keys()])
  const inserts: CheckedCashbookEntry[] = []
  const oneByOne: Parsed<CashbookEntryRow>[] = []
  const seenIds = new Set<string>()
  for (const one of checked) {
    const { id } = one.row
    if (seenIds.has(id)) {
      oneByOne.push(one)
    } else if (
      isUnchanged(existing.get(id), entryValuesOf(one)) &&
      storedChildren.get(id) === childrenText(childValuesOf(one))
    ) {
      results.ok(one.index, id)
    } else if (existing.has(id)) {
      oneByOne.push(one)
    } else {
      inserts.push(one)
    }
    seenIds.add(id)
  }

  if (inserts.length > 0) {
    try {
      await tx.transaction(async (savepoint) => {
        const children = inserts.map(childValuesOf)
        await insertChunks(savepoint, t, inserts.map(entryValuesOf))
        await insertChunks(
          savepoint,
          cashbookEntryItems,
          children.flatMap((child) => child.items),
        )
        await insertChunks(
          savepoint,
          cashbookEntryHuntInputs,
          children.flatMap((child) => child.hunts),
        )
        await insertChunks(
          savepoint,
          cashbookEntryExchangeInputs,
          children.flatMap((child) => child.exchanges),
        )
        await insertChunks(
          savepoint,
          cashbookEntryTransferInputs,
          children.flatMap((child) => child.transfers),
        )
        await insertChunks(
          savepoint,
          cashbookEntryFragmentUses,
          children.flatMap((child) => child.fragmentUses),
        )
        await insertChunks(
          savepoint,
          cashbookEntryHuntCores,
          children.flatMap((child) => child.huntCores),
        )
      })
      for (const one of inserts) results.ok(one.index, one.row.id)
    } catch (error) {
      if (!isRowViolation(error)) throw error
      oneByOne.push(...inserts)
    }
  }
  for (const one of oneByOne.sort((a, b) => a.index - b.index)) {
    await writeOne(ctx, 'cashbookEntries', one, results)
  }
  return results.list()
}

/**
 * 이어진 보스 드롭 넣기. 올리기가 드롭 넣기가 이어지면 부른다. 처음 보는 드롭은 여러 줄 넣기로 넣고, 판매가 줄도 한 번에 맞춘다.
 *
 * 드롭은 처치 드롭 정리가 다른 수익 건의 드롭을 옮기므로, 결과가 한 건씩 적을 때와 같도록 여러 줄 넣기는 묶음(캐릭터 · 보스 · 기간)에
 * 살아 있는 수익 건이 드롭의 수익 건 하나뿐일 때만 쓴다. 그때 정리는 옮길 드롭 없이 그 수익 건의 드롭만 다시 가린다. 수익 건이
 * 지워졌거나, 같은 id · 같은 수익 건과 아이템의 드롭이 있거나, 한 요청에 같은 것이 두 번 오거나, 묶음에 다른 수익 건이 있으면
 * 올리기의 쓰기로 한 건씩 적는다. 검사는 올리기와 같은 차례(수익 건 · 주인 · 얻을 수 있는 아이템)로 하고 거절 이유도 같다.
 */
export async function importBossDrops(
  ctx: WriteContext,
  raws: readonly unknown[],
): Promise<PushResult[]> {
  const { tx, identity } = ctx
  const results = new ImportResults(raws)
  const parsed = parseRows(raws, bossDropRow, results)
  const entryIds = distinct(parsed.map(({ row }) => row.profitEntryId))
  const e = bossProfitEntries
  const readEntries = async () =>
    new Map(
      (entryIds.length === 0
        ? []
        : await tx
            .select({
              id: e.id,
              characterId: e.characterId,
              bossId: e.bossId,
              bossDifficultyId: e.bossDifficultyId,
              periodCode: e.periodCode,
              worldId: e.worldId,
              clearRecordedBy: e.clearRecordedBy,
              deletedAt: e.deletedAt,
              mapleIdHash: mapleIds.hash,
              owned: sql<boolean>`${e.characterId} IN ${ownedCharacterIds(identity.nexonAccountId)}`,
            })
            .from(e)
            .innerJoin(characters, eq(characters.id, e.characterId))
            .innerJoin(mapleIds, eq(mapleIds.id, characters.mapleId))
            .where(inArray(e.id, entryIds))
      ).map((entry) => [entry.id, entry]),
    )
  const hashes = distinct([...(await readEntries()).values()].map((entry) => entry.mapleIdHash))
  await lockOwners(tx, hashes.map(mapleIdOwner), 'write')
  // 잠금을 기다리는 동안 같은 주인의 다른 쓰기가 수익 건을 고쳤을 수 있어 잠근 뒤 다시 읽는다.
  const entries = await readEntries()

  const oneByOne: Parsed<BossDropRow>[] = []
  const withEntry = parsed.flatMap((one) => {
    const entry = entries.get(one.row.profitEntryId)
    if (entry === undefined) {
      results.reject(one.index, { code: null, reason: `수익 건이 없다: ${one.row.profitEntryId}` })
      return []
    }
    if (!entry.owned) {
      results.reject(one.index, rejectionOf(new MapleIdNotOwned(entry.mapleIdHash))!)
      return []
    }
    if (entry.deletedAt !== null) {
      oneByOne.push(one)
      return []
    }
    return [{ ...one, entry }]
  })
  const obtainable = await obtainablePairs(tx, [
    ...new Map(
      withEntry.map(({ row, entry }) => [
        `${entry.bossId} ${row.itemId}`,
        { bossId: entry.bossId, itemId: row.itemId },
      ]),
    ).values(),
  ])
  const checked = withEntry.filter((one) => {
    if (obtainable.has(`${one.entry.bossId} ${one.row.itemId}`)) return true
    results.reject(one.index, {
      code: null,
      reason: `그 보스에서 얻을 수 없는 아이템이다: ${one.row.itemId}`,
    })
    return false
  })

  const d = bossDrops
  const ids = checked.map(({ row }) => row.id)
  const existing = new Set(
    ids.length === 0
      ? []
      : (await tx.select({ id: d.id }).from(d).where(inArray(d.id, ids))).map((row) => row.id),
  )
  const keyOf = (entryId: string, itemId: string) => keyText(entryId, itemId)
  const keys = distinct(checked.map(({ row }) => keyOf(row.profitEntryId, row.itemId)))
  const liveKeys = new Set(
    (keys.length === 0
      ? []
      : await tx
          .select({ profitEntryId: d.profitEntryId, itemId: d.itemId })
          .from(d)
          .where(
            and(
              isNull(d.deletedAt),
              tupleIn(
                sql`${d.profitEntryId}, ${d.itemId}`,
                keys.map((key) => {
                  const [entryId, itemId] = JSON.parse(key) as [string, string]
                  return sql`(${entryId}::uuid, ${itemId}::uuid)`
                }),
              ),
            ),
          )
    ).map((row) => keyOf(row.profitEntryId, row.itemId)),
  )
  const groupKey = (entry: { characterId: string; bossId: string; periodCode: string }) =>
    keyText(entry.characterId, entry.bossId, entry.periodCode)
  const groups = [...new Map(checked.map(({ entry }) => [groupKey(entry), entry])).values()]
  const lonely = new Set(
    (groups.length === 0
      ? []
      : await tx
          .select({ characterId: e.characterId, bossId: e.bossId, periodCode: e.periodCode })
          .from(e)
          .where(
            and(
              isNull(e.deletedAt),
              tupleIn(
                sql`${e.characterId}, ${e.bossId}, ${e.periodCode}`,
                groups.map(
                  (entry) =>
                    sql`(${entry.characterId}::uuid, ${entry.bossId}::uuid, ${entry.periodCode})`,
                ),
              ),
            ),
          )
          .groupBy(e.characterId, e.bossId, e.periodCode)
          .having(sql`count(*) = 1`)
    ).map(groupKey),
  )

  const inserts: typeof checked = []
  const seenIds = new Set<string>()
  const seenKeys = new Set<string>()
  for (const one of checked) {
    const key = keyOf(one.row.profitEntryId, one.row.itemId)
    if (
      existing.has(one.row.id) ||
      seenIds.has(one.row.id) ||
      seenKeys.has(key) ||
      liveKeys.has(key) ||
      !lonely.has(groupKey(one.entry))
    ) {
      oneByOne.push(one)
    } else {
      inserts.push(one)
    }
    seenIds.add(one.row.id)
    seenKeys.add(key)
  }

  if (inserts.length > 0) {
    try {
      await tx.transaction(async (savepoint) => {
        await insertChunks(
          savepoint,
          d,
          inserts.map(({ row }) => row),
        )
        const priced = inserts.filter(
          ({ row }) =>
            row.priceStatus === 'entered' && row.salePriceMeso !== null && row.pricedAt !== null,
        )
        const mine = or(isNull(dropSalePrices.userId), eq(dropSalePrices.userId, identity.userId))
        for (let at = 0; at < priced.length; at += INSERT_CHUNK) {
          await savepoint
            .insert(dropSalePrices)
            .values(
              priced.slice(at, at + INSERT_CHUNK).map(({ row, entry }) => ({
                id: row.id,
                userId: identity.userId,
                itemId: row.itemId,
                worldId: entry.worldId,
                salePriceMeso: row.salePriceMeso!,
                pricedAt: sql`LEAST(${row.pricedAt!.toISOString()}::timestamptz, now())`,
              })),
            )
            .onConflictDoUpdate({
              target: dropSalePrices.id,
              set: {
                userId: sql`excluded.user_id`,
                itemId: sql`excluded.item_id`,
                worldId: sql`excluded.world_id`,
                salePriceMeso: sql`excluded.sale_price_meso`,
                pricedAt: sql`excluded.priced_at`,
                updatedAt: sql`now()`,
              },
              setWhere: mine,
            })
        }
        const unpriced = inserts.filter((one) => !priced.includes(one)).map(({ row }) => row.id)
        if (unpriced.length > 0) {
          await savepoint
            .delete(dropSalePrices)
            .where(and(inArray(dropSalePrices.id, unpriced), mine))
        }
        await settleLonelyClearedEntries({ tx: savepoint, identity }, [
          ...new Map(
            inserts
              .filter(({ entry }) => entry.clearRecordedBy !== null)
              .map(({ entry }) => [entry.id, entry]),
          ).values(),
        ])
      })
      for (const one of inserts) results.ok(one.index, one.row.id)
    } catch (error) {
      if (!isRowViolation(error)) throw error
      oneByOne.push(...inserts)
    }
  }
  for (const one of oneByOne.sort((a, b) => a.index - b.index)) {
    await writeOne(ctx, 'bossDrops', one, results)
  }
  return results.list()
}

/** 표마다 처음 올리기 */
const IMPORTERS: Record<
  SyncImportTable,
  (ctx: WriteContext, raws: readonly unknown[]) => Promise<PushResult[]>
> = {
  enhancementSettledDays: importSettledDays,
  enhancementTotals: (ctx, raws) => importDeviceRows(ctx, raws, enhancementTotalsImport),
  bossProfitEntries: importBossProfitEntries,
  cashbookEntries: importCashbookEntries,
  rememberedLevels: (ctx, raws) => importDeviceRows(ctx, raws, rememberedLevelsImport),
}

/**
 * 동기화의 처음 올리기. 표 하나의 줄을 트랜잭션 하나로 적는다. 주인 잠금을 한 번 잡고, 줄마다 올리기와 같은 검사를 한 뒤 통과한
 * 줄을 여러 줄 넣기로 넣는다. 올리기는 줄마다 트랜잭션을 열어 처음 올리기 수백 줄이 몰리면 DB 연결 풀이 먼저 찬다.
 *
 * 거절한 줄은 요청마다 로그 한 줄로 남긴다.
 */
@Injectable()
export class SyncImportRepository {
  private readonly logger = new Logger(SyncImportRepository.name)

  constructor(@Inject(DB) private readonly db: Db) {}

  async import(
    identity: IdentityContext,
    table: SyncImportTable,
    rows: readonly unknown[],
  ): Promise<PushResult[]> {
    const results = await this.db.transaction((tx) => IMPORTERS[table]({ tx, identity }, rows))
    logRejections(
      this.logger,
      '처음 올리기 거절',
      rejectionsOf(results, () => table),
    )
    return results
  }
}
