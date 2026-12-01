import { Inject, Injectable } from '@nestjs/common'
import { and, eq, inArray, type SQL, sql } from 'drizzle-orm'
import type { z } from 'zod'

import type { ErrorCode } from '../../common/error-codes'
import { isCheckViolation, isForeignKeyViolation, isUniqueViolation } from '../../common/pg-errors'
import { DB, type Db } from '../../database/database.module'
import {
  enhancementSettledDays,
  enhancementTotals,
  hexaCores,
  mapleIds,
  rememberedLevels,
  symbols,
} from '../../database/schema'
import type { IdentityContext } from '../identity/identity.guard'
import { MapleIdNotOwned } from '../users/maple-id-ownership'
import { characterIdFor, mapleIdRowFor } from '../users/characters'
import type { Tx } from '../users/nexon-account-store'
import { lockOwners } from '../users/owner-locks'
import { type PushResult, rejectionOf } from './push.repository'
import { omit } from './row-owners'
import {
  type EnhancementSettledDayRow,
  enhancementSettledDayRow,
  type EnhancementTotalRow,
  enhancementTotalRow,
  type RememberedLevelRow,
  rememberedLevelRow,
  type SyncImportTable,
} from './sync.dto'
import { mapleIdOwner, reasonOf } from './sync-table'
import type { WriteContext } from './sync-write'
import { TABLE_WRITERS } from './tables'
import { accountMapleIdHashes } from './tables/account'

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
  /** 받은 id 가운데 표에 이미 있는 id. 지운 줄 · 남의 줄도 든다. */
  existingIds(tx: Tx, ids: readonly string[]): Promise<Set<string>>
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
 * 기기에 id 가 있는 표의 처음 올리기. 처음 보는 줄은 여러 줄 넣기 한 번으로 넣는다.
 *
 * 유일 기준이 같은 줄이 살아 있으면 덮지 않고 그 줄의 id 로 받는다. 처음 동기화는 받기를 먼저 끝내 그때 서버에 있던 줄은 기기에도
 * 있고, 그 뒤 다른 기기가 먼저 넣은 줄은 먼저 올린 쪽이 남는다. 같은 id 의 줄이 있거나, 같은 기준의 지운 줄만 있거나, 한 요청에
 * 같은 줄이 두 번 오면 올리기의 쓰기로 한 줄씩 적는다. 끊긴 처음 동기화를 다시 보낸 줄과 데이터 삭제 뒤 다시 받은 줄이고 드물다.
 */
async function importDeviceRows<Row extends { id: string; mapleId: string; ocid: string }>(
  ctx: WriteContext,
  raws: readonly unknown[],
  table: DeviceRowTable<Row>,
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
  const existing = await table.existingIds(
    tx,
    keyed.map(({ row }) => row.id),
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
    if (existing.has(one.row.id) || seenIds.has(one.row.id) || seenKeys.has(one.key)) {
      oneByOne.push(one)
    } else if (sameKey === undefined) {
      inserts.push(one)
    } else if (sameKey.deleted) {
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
  name: SyncImportTable,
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
  async existingIds(tx, ids) {
    if (ids.length === 0) return new Set()
    const rows = await tx
      .select({ id: enhancementTotals.id })
      .from(enhancementTotals)
      .where(inArray(enhancementTotals.id, [...ids]))
    return new Set(rows.map((row) => row.id))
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
  async existingIds(tx, ids) {
    if (ids.length === 0) return new Set()
    const rows = await tx
      .select({ id: rememberedLevels.id })
      .from(rememberedLevels)
      .where(inArray(rememberedLevels.id, [...ids]))
    return new Set(rows.map((row) => row.id))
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

/**
 * 굳은 날의 처음 올리기. 넥슨 계정마다 날은 같은 사실이라 살아 있는 줄은 두고, 지운 줄만 되살리며, 없는 날은 여러 줄 넣기 한
 * 번으로 넣는다. 그 계정의 메이플 ID 를 모두 잠근다.
 */
async function importSettledDays(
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

/** 표마다 처음 올리기 */
const IMPORTERS: Record<
  SyncImportTable,
  (ctx: WriteContext, raws: readonly unknown[]) => Promise<PushResult[]>
> = {
  enhancementSettledDays: importSettledDays,
  enhancementTotals: (ctx, raws) => importDeviceRows(ctx, raws, enhancementTotalsImport),
  rememberedLevels: (ctx, raws) => importDeviceRows(ctx, raws, rememberedLevelsImport),
}

/**
 * 동기화의 처음 올리기. 표 하나의 줄을 트랜잭션 하나로 적는다. 주인 잠금을 한 번 잡고, 줄마다 올리기와 같은 검사를 한 뒤 통과한
 * 줄을 여러 줄 넣기로 넣는다. 올리기는 줄마다 트랜잭션을 열어 처음 올리기 수백 줄이 몰리면 DB 연결 풀이 먼저 찬다.
 */
@Injectable()
export class SyncImportRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  import(
    identity: IdentityContext,
    table: SyncImportTable,
    rows: readonly unknown[],
  ): Promise<PushResult[]> {
    return this.db.transaction((tx) => IMPORTERS[table]({ tx, identity }, rows))
  }
}
