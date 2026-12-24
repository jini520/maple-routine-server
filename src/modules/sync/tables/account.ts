import { and, asc, eq, getTableColumns, inArray, isNull, max, min, ne, sql } from 'drizzle-orm'

import {
  accountSettings,
  bossProfitCalculatorRecordBosses,
  bossProfitCalculatorRecordCharacters,
  bossProfitCalculatorRecords,
  bottomBarSubPageOrders,
  characters,
  enhancementSettledDays,
  mapleIds,
  parties,
  partyAppointmentBosses,
  partyAppointmentExceptions,
  partyAppointments,
  partyBosses,
  trackedCharacters,
} from '../../../database/schema'
import { characterIdFor, mapleIdRowFor } from '../../users/characters'
import type { Tx } from '../../users/nexon-account-store'
import { dateInScope, type PullScope } from '../pull-scope'
import { existingCharacterId, omit } from '../row-owners'
import {
  type AccountSettingsRow,
  accountSettingsRow,
  type BossProfitCalculatorRecordRow,
  bossProfitCalculatorRecordRow,
  type BottomBarSubPageOrderRow,
  bottomBarSubPageOrderRow,
  type DeleteByCharacter,
  deleteByCharacter,
  type DeleteById,
  deleteById,
  type EnhancementSettledDayRow,
  enhancementSettledDayRow,
  type PartyAppointmentRow,
  partyAppointmentRow,
  type PartyRow,
  partyRow,
  type TrackedCharacterRow,
  trackedCharacterRow,
} from '../sync.dto'
import {
  changedAfter,
  countRows,
  defineTable,
  type MapleIdCounter,
  type MapleIdOwner,
  type MapleIdReader,
  mapleIdOwner,
  type NexonAccountCounter,
  type NexonAccountReader,
  nexonAccountOwner,
} from '../sync-table'
import { replaceChildRows, type WriteContext, writeDeviceRow } from '../sync-write'

const deleted = { deletedAt: sql`now()`, updatedAt: sql`now()` }
const revived = { deletedAt: null, updatedAt: sql`now()` }

/** 사람마다 하나인 설정. 실은 칸만 고친다. 두 기기가 다른 설정을 고쳐도 서로를 덮지 않게 하려는 것이다. 지우기가 없다. */
export const accountSettingsTable = defineTable<AccountSettingsRow, never>({
  upsertRow: accountSettingsRow,
  deleteRow: null,
  upsertOwners: async (ctx) => [nexonAccountOwner(ctx)],
  async upsert(ctx, row) {
    const given = Object.fromEntries(
      Object.entries(row).filter(([, value]) => value !== undefined),
    ) as AccountSettingsRow
    const [written] = await ctx.tx
      .insert(accountSettings)
      .values({ ...given, nexonAccountId: ctx.identity.nexonAccountId })
      .onConflictDoUpdate({
        target: accountSettings.nexonAccountId,
        set: { ...given, updatedAt: sql`now()` },
      })
      .returning({ id: accountSettings.id })
    return written.id
  },
})

/** 하단바 그룹 하나의 하위 페이지 차례. 넥슨 계정 · 그룹으로 같은 줄을 가리키고 덮는다. 지우기가 없다. */
export const bottomBarSubPageOrdersTable = defineTable<BottomBarSubPageOrderRow, never>({
  upsertRow: bottomBarSubPageOrderRow,
  deleteRow: null,
  upsertOwners: async (ctx) => [nexonAccountOwner(ctx)],
  async upsert(ctx, row) {
    const [written] = await ctx.tx
      .insert(bottomBarSubPageOrders)
      .values({ ...row, nexonAccountId: ctx.identity.nexonAccountId })
      .onConflictDoUpdate({
        target: [bottomBarSubPageOrders.nexonAccountId, bottomBarSubPageOrders.groupKey],
        set: { subPageKeys: row.subPageKeys, updatedAt: sql`now()` },
      })
      .returning({ id: bottomBarSubPageOrders.id })
    return written.id
  },
})

/** 추적하는 캐릭터. 넥슨 계정 · 캐릭터로 같은 줄을 가리키고 덮는다. 다시 더하면 지운 줄을 되살린다. */
export const trackedCharactersTable = defineTable<TrackedCharacterRow, DeleteByCharacter>({
  upsertRow: trackedCharacterRow,
  deleteRow: deleteByCharacter,
  upsertOwners: async (ctx) => [nexonAccountOwner(ctx)],
  async upsert(ctx, row) {
    const { mapleId, ocid, ...values } = row
    const characterId = await characterIdFor(ctx.tx, ctx.identity.nexonAccountId, mapleId, ocid)
    const [written] = await ctx.tx
      .insert(trackedCharacters)
      .values({ ...values, characterId, nexonAccountId: ctx.identity.nexonAccountId })
      .onConflictDoUpdate({
        target: [trackedCharacters.nexonAccountId, trackedCharacters.characterId],
        set: { ...values, ...revived },
      })
      .returning({ id: trackedCharacters.id })
    // 넥슨 계정마다 대표는 하나다. 앞 대표가 키가 없는 부계정의 캐릭터면 대표를 바꾼 기기는 그 줄을 몰라 내리지 못한다.
    if (values.isRepresentative) {
      await ctx.tx
        .update(trackedCharacters)
        .set({ isRepresentative: false, updatedAt: sql`now()` })
        .where(
          and(
            eq(trackedCharacters.nexonAccountId, ctx.identity.nexonAccountId),
            eq(trackedCharacters.isRepresentative, true),
            ne(trackedCharacters.id, written.id),
            isNull(trackedCharacters.deletedAt),
          ),
        )
    }
    return written.id
  },
  deleteOwners: async (ctx) => [nexonAccountOwner(ctx)],
  async remove(ctx, row) {
    const characterId = await existingCharacterId(
      ctx.tx,
      ctx.identity.nexonAccountId,
      row.mapleId,
      row.ocid,
    )
    if (characterId === null) return null
    const [gone] = await ctx.tx
      .update(trackedCharacters)
      .set(deleted)
      .where(
        and(
          eq(trackedCharacters.nexonAccountId, ctx.identity.nexonAccountId),
          eq(trackedCharacters.characterId, characterId),
          isNull(trackedCharacters.deletedAt),
        ),
      )
      .returning({ id: trackedCharacters.id })
    return gone?.id ?? null
  },
})

/** 넥슨 계정이 주인인 기록 한 줄에 삭제 표식을 적는다. 딸린 줄은 주인 줄과 함께 남는다. */
async function markAccountRowDeleted(
  ctx: WriteContext,
  table: typeof parties | typeof partyAppointments | typeof bossProfitCalculatorRecords,
  id: string,
): Promise<string | null> {
  const [gone] = await ctx.tx
    .update(table)
    .set(deleted)
    .where(
      and(
        eq(table.id, id),
        isNull(table.deletedAt),
        eq(table.nexonAccountId, ctx.identity.nexonAccountId),
      ),
    )
    .returning({ id: table.id })
  return gone?.id ?? null
}

/** 약속이나 그 주의 예외에서 도는 보스들을 적는다. 캐릭터는 메이플 ID · ocid 해시로 찾고 없으면 만든다. */
async function insertAppointmentBosses(
  ctx: WriteContext,
  appointmentId: string,
  exceptionId: string | null,
  bosses: PartyAppointmentRow['bosses'],
): Promise<void> {
  for (const { mapleId, ocid, ...boss } of bosses) {
    const characterId = await characterIdFor(ctx.tx, ctx.identity.nexonAccountId, mapleId, ocid)
    await ctx.tx
      .insert(partyAppointmentBosses)
      .values({ ...boss, characterId, appointmentId, exceptionId })
  }
}

/** 약속의 예외와 보스. 예외의 줄 id 는 갈아 끼울 때마다 새로 붙어, 보스가 가리키는 예외를 그 주로 적는다. */
const appointmentChildren = (id: string) => sql`jsonb_build_array(
  (SELECT coalesce(jsonb_agg(to_jsonb(e) - 'id' ORDER BY e.week_code), '[]'::jsonb)
     FROM ${partyAppointmentExceptions} e WHERE e.appointment_id = ${id}),
  (SELECT coalesce(jsonb_agg((to_jsonb(b) - 'id' - 'exception_id') || jsonb_build_object('week_code', e.week_code)
                             ORDER BY e.week_code NULLS FIRST, b.sort_order), '[]'::jsonb)
     FROM ${partyAppointmentBosses} b LEFT JOIN ${partyAppointmentExceptions} e ON e.id = b.exception_id
    WHERE b.appointment_id = ${id}))`

const partyChildren = (id: string) => sql`(
  SELECT coalesce(jsonb_agg(to_jsonb(b) - 'id' ORDER BY b.sort_order), '[]'::jsonb)
    FROM ${partyBosses} b WHERE b.party_id = ${id})`

/** 매주 시간을 정하는 파티. 손으로 적는 기록이라 기록 id 로만 가리고, 보스는 받을 때마다 갈아 끼운다. */
export const partiesTable = defineTable<PartyRow, DeleteById>({
  upsertRow: partyRow,
  deleteRow: deleteById,
  upsertOwners: async (ctx) => [nexonAccountOwner(ctx)],
  async upsert(ctx, row) {
    const { tx, identity } = ctx
    const { id, bosses, ...values } = row
    const incoming = { ...values, nexonAccountId: identity.nexonAccountId }
    const [existing] = await tx
      .select({
        row: getTableColumns(parties),
        owned: sql<boolean>`${parties.nexonAccountId} = ${identity.nexonAccountId}`,
      })
      .from(parties)
      .where(eq(parties.id, id))
    const kept = await writeDeviceRow({
      id,
      existing,
      sameKey: undefined,
      isSameContent: () => false,
      insert: async () => {
        await tx.insert(parties).values({ id, ...incoming })
      },
      update: async () => {
        await tx
          .update(parties)
          .set({ ...incoming, updatedAt: sql`now()` })
          .where(eq(parties.id, id))
      },
      revive: () => Promise.reject(new Error('파티는 내용으로 가리지 않는다')),
      discard: () => Promise.reject(new Error('파티는 내용으로 가리지 않는다')),
    })
    await replaceChildRows(tx, { table: parties, id }, partyChildren(id), async () => {
      await tx.delete(partyBosses).where(eq(partyBosses.partyId, id))
      for (const { mapleId, ocid, ...boss } of bosses) {
        const characterId = await characterIdFor(tx, identity.nexonAccountId, mapleId, ocid)
        await tx.insert(partyBosses).values({ ...boss, characterId, partyId: id })
      }
    })
    return kept
  },
  deleteOwners: async (ctx) => [nexonAccountOwner(ctx)],
  remove: (ctx, row) => markAccountRowDeleted(ctx, parties, row.id),
})

/** 약속이 가리키는 파티. 빠진 칸은 그대로 두고, 이 사람의 파티 줄에 없으면 비운다. */
async function linkedPartyId(
  ctx: WriteContext,
  partyId: string | null | undefined,
): Promise<string | null | undefined> {
  if (partyId == null) return partyId
  const [party] = await ctx.tx
    .select({ id: parties.id })
    .from(parties)
    .where(and(eq(parties.id, partyId), eq(parties.nexonAccountId, ctx.identity.nexonAccountId)))
  return party?.id ?? null
}

/** 계산기 기록의 캐릭터와 보스. 캐릭터의 줄 id 는 갈아 끼울 때마다 새로 붙어, 보스가 가리키는 캐릭터를 그 차례로 적는다. */
const calculatorChildren = (id: string) => sql`jsonb_build_array(
  (SELECT coalesce(jsonb_agg(to_jsonb(c) - 'id' ORDER BY c.sort_order), '[]'::jsonb)
     FROM ${bossProfitCalculatorRecordCharacters} c WHERE c.record_id = ${id}),
  (SELECT coalesce(jsonb_agg((to_jsonb(b) - 'id' - 'record_character_id') || jsonb_build_object('sort_order', c.sort_order)
                             ORDER BY c.sort_order, b.boss_difficulty_id), '[]'::jsonb)
     FROM ${bossProfitCalculatorRecordBosses} b
     JOIN ${bossProfitCalculatorRecordCharacters} c ON c.id = b.record_character_id
    WHERE c.record_id = ${id}))`

/** 파티 약속. 손으로 적는 기록이라 기록 id 로만 가리고, 보스와 주별 예외는 받을 때마다 갈아 끼운다. */
export const partyAppointmentsTable = defineTable<PartyAppointmentRow, DeleteById>({
  upsertRow: partyAppointmentRow,
  deleteRow: deleteById,
  upsertOwners: async (ctx) => [nexonAccountOwner(ctx)],
  async upsert(ctx, row) {
    const { tx, identity } = ctx
    const { id, bosses, exceptions, ...values } = row
    const incoming = {
      ...values,
      partyId: await linkedPartyId(ctx, values.partyId),
      nexonAccountId: identity.nexonAccountId,
    }
    const [existing] = await tx
      .select({
        row: getTableColumns(partyAppointments),
        owned: sql<boolean>`${partyAppointments.nexonAccountId} = ${identity.nexonAccountId}`,
      })
      .from(partyAppointments)
      .where(eq(partyAppointments.id, id))
    const kept = await writeDeviceRow({
      id,
      existing,
      sameKey: undefined,
      isSameContent: () => false,
      insert: async () => {
        await tx.insert(partyAppointments).values({ id, ...incoming })
      },
      update: async () => {
        await tx
          .update(partyAppointments)
          .set({ ...incoming, updatedAt: sql`now()` })
          .where(eq(partyAppointments.id, id))
      },
      revive: () => Promise.reject(new Error('약속은 내용으로 가리지 않는다')),
      discard: () => Promise.reject(new Error('약속은 내용으로 가리지 않는다')),
    })
    await replaceChildRows(
      tx,
      { table: partyAppointments, id },
      appointmentChildren(id),
      async () => {
        // 예외를 지우면 그 예외의 보스도 함께 지워진다.
        await tx.delete(partyAppointmentBosses).where(eq(partyAppointmentBosses.appointmentId, id))
        await tx
          .delete(partyAppointmentExceptions)
          .where(eq(partyAppointmentExceptions.appointmentId, id))
        await insertAppointmentBosses(ctx, id, null, bosses)
        for (const { bosses: exceptionBosses, ...exception } of exceptions) {
          const [written] = await tx
            .insert(partyAppointmentExceptions)
            .values({ ...exception, appointmentId: id })
            .returning({ id: partyAppointmentExceptions.id })
          await insertAppointmentBosses(ctx, id, written.id, exceptionBosses)
        }
      },
    )
    return kept
  },
  deleteOwners: async (ctx) => [nexonAccountOwner(ctx)],
  remove: (ctx, row) => markAccountRowDeleted(ctx, partyAppointments, row.id),
})

/** 계산기 기록. 손으로 저장하는 기록이라 기록 id 로만 가리고, 캐릭터와 보스는 받을 때마다 갈아 끼운다. */
export const bossProfitCalculatorRecordsTable = defineTable<
  BossProfitCalculatorRecordRow,
  DeleteById
>({
  upsertRow: bossProfitCalculatorRecordRow,
  deleteRow: deleteById,
  upsertOwners: async (ctx) => [nexonAccountOwner(ctx)],
  async upsert(ctx, row) {
    const { tx, identity } = ctx
    const { id, characters: recordCharacters, savedAt } = row
    const incoming = { savedAt, nexonAccountId: identity.nexonAccountId }
    const [existing] = await tx
      .select({
        row: getTableColumns(bossProfitCalculatorRecords),
        owned: sql<boolean>`${bossProfitCalculatorRecords.nexonAccountId} = ${identity.nexonAccountId}`,
      })
      .from(bossProfitCalculatorRecords)
      .where(eq(bossProfitCalculatorRecords.id, id))
    const kept = await writeDeviceRow({
      id,
      existing,
      sameKey: undefined,
      isSameContent: () => false,
      insert: async () => {
        await tx.insert(bossProfitCalculatorRecords).values({ id, ...incoming })
      },
      update: async () => {
        await tx
          .update(bossProfitCalculatorRecords)
          .set({ ...incoming, updatedAt: sql`now()` })
          .where(eq(bossProfitCalculatorRecords.id, id))
      },
      revive: () => Promise.reject(new Error('계산기 기록은 내용으로 가리지 않는다')),
      discard: () => Promise.reject(new Error('계산기 기록은 내용으로 가리지 않는다')),
    })
    await replaceChildRows(
      tx,
      { table: bossProfitCalculatorRecords, id },
      calculatorChildren(id),
      async () => {
        // 캐릭터 줄을 지우면 그 캐릭터의 보스도 함께 지워진다.
        await tx
          .delete(bossProfitCalculatorRecordCharacters)
          .where(eq(bossProfitCalculatorRecordCharacters.recordId, id))
        for (const { mapleId, ocid, bosses, sortOrder } of recordCharacters) {
          const characterId = await characterIdFor(tx, identity.nexonAccountId, mapleId, ocid)
          const [written] = await tx
            .insert(bossProfitCalculatorRecordCharacters)
            .values({ recordId: id, sortOrder, characterId })
            .returning({ id: bossProfitCalculatorRecordCharacters.id })
          if (bosses.length > 0) {
            await tx
              .insert(bossProfitCalculatorRecordBosses)
              .values(bosses.map((boss) => ({ ...boss, recordCharacterId: written.id })))
          }
        }
      },
    )
    return kept
  },
  deleteOwners: async (ctx) => [nexonAccountOwner(ctx)],
  remove: (ctx, row) => markAccountRowDeleted(ctx, bossProfitCalculatorRecords, row.id),
})

/** 그 메이플 ID 가 달린 넥슨 계정의 메이플 ID 전부. 굳은 날은 넥슨 계정의 것이라 그 계정의 메이플 ID 를 모두 잠근다. */
export async function accountMapleIdHashes(tx: Tx, mapleIdHash: string): Promise<string[]> {
  const result = await tx.execute<{ hash: string }>(sql`
    SELECT o.hash FROM ${mapleIds} m JOIN ${mapleIds} o ON o.nexon_account_id = m.nexon_account_id
     WHERE m.hash = ${mapleIdHash}`)
  return result.rows.map((row) => row.hash)
}

/**
 * 강화 내역을 넥슨 계정이 다 받은 날. 넥슨 계정은 그 계정의 메이플 ID 하나로 찾는다. 같은 날은 같은 사실이라 살아 있는 줄이
 * 있으면 그 줄을 두고, 데이터 삭제로 지운 줄이면 되살린다. 받기는 이 줄을 날짜가 이어진 구간으로 묶어 그 계정의 메이플 ID 마다 싣는다. 기기는 다 받은 날을
 * 하루씩 지우지 않아 지우기는 받지 않는다.
 */
export const enhancementSettledDaysTable = defineTable<EnhancementSettledDayRow, never>({
  upsertRow: enhancementSettledDayRow,
  deleteRow: null,
  upsertOwners: async (ctx, row) =>
    (await accountMapleIdHashes(ctx.tx, row.mapleId)).map(mapleIdOwner),
  async upsert(ctx, row) {
    const { tx, identity } = ctx
    const mapleId = await mapleIdRowFor(tx, identity.nexonAccountId, row.mapleId)
    const [account] = await tx
      .select({ nexonAccountId: mapleIds.nexonAccountId })
      .from(mapleIds)
      .where(eq(mapleIds.id, mapleId))
    const key = {
      nexonAccountId: account.nexonAccountId,
      apiType: row.apiType,
      historyDate: row.historyDate,
    }
    await tx
      .insert(enhancementSettledDays)
      .values(key)
      .onConflictDoUpdate({
        target: [
          enhancementSettledDays.nexonAccountId,
          enhancementSettledDays.apiType,
          enhancementSettledDays.historyDate,
        ],
        set: revived,
        // 살아 있는 줄은 고치지 않는다. 고치면 변경 번호가 올라 같은 날을 모든 기기가 다시 받는다.
        setWhere: sql`${enhancementSettledDays.deletedAt} IS NOT NULL`,
      })
    const [written] = await tx
      .select({ id: enhancementSettledDays.id })
      .from(enhancementSettledDays)
      .where(
        and(
          eq(enhancementSettledDays.nexonAccountId, key.nexonAccountId),
          eq(enhancementSettledDays.apiType, key.apiType),
          eq(enhancementSettledDays.historyDate, key.historyDate),
        ),
      )
    return written.id
  },
})

/**
 * 굳은 날을 그 메이플 ID 가 달린 넥슨 계정에서 API 종류마다 날짜가 이어진 구간으로 묶는다. 지운 날은 따로 묶는다. 구간은 묶인 날
 * 가운데 가장 작은 번호의 자리에 서서, 상한에 닿아 싣지 못했을 때 번호가 그 앞의 날을 넘어가지 않는다.
 */
const changedSettledRanges = (
  tx: Tx,
  owner: MapleIdOwner,
  after: number,
  scope: PullScope | undefined,
) => {
  const alive = sql`${enhancementSettledDays.deletedAt} IS NULL`
  const days = tx
    .select({
      apiType: enhancementSettledDays.apiType,
      historyDate: enhancementSettledDays.historyDate,
      changeSeq: enhancementSettledDays.changeSeq,
      deletedAt: enhancementSettledDays.deletedAt,
      // 이어진 날은 날짜에서 차례를 빼면 같은 날이 된다.
      island: sql<string>`${enhancementSettledDays.historyDate}::date
        - (row_number() OVER (PARTITION BY ${enhancementSettledDays.apiType}, ${alive}
           ORDER BY ${enhancementSettledDays.historyDate}))::int`.as('island'),
    })
    .from(enhancementSettledDays)
    .innerJoin(mapleIds, eq(mapleIds.nexonAccountId, enhancementSettledDays.nexonAccountId))
    .where(
      and(
        eq(mapleIds.id, owner.id),
        changedAfter(enhancementSettledDays.changeSeq, enhancementSettledDays.deletedAt, after),
        // 구간으로 묶기 전에 걸러야 받지 않은 주의 날이 구간에 들지 않는다.
        dateInScope(enhancementSettledDays.historyDate, scope),
      ),
    )
    .as('days')
  return tx
    .select({
      apiType: days.apiType,
      fromDate: min(days.historyDate),
      toDate: max(days.historyDate),
      changeSeq: min(days.changeSeq),
      deletedAt: max(days.deletedAt),
    })
    .from(days)
    .groupBy(days.apiType, sql`${days.deletedAt} IS NULL`, days.island)
}

export const countEnhancementSettledDays: MapleIdCounter = (tx, owner, after, scope) =>
  countRows(tx, changedSettledRanges(tx, owner, after, scope))

/** 굳은 날 구간을 읽는다. 응답에는 그 메이플 ID 해시를 싣는다. 넥슨 계정의 것이라 그 계정의 메이플 ID 마다 같은 구간이 실린다. */
export const readEnhancementSettledDays: MapleIdReader = async (tx, owner, after, limit, scope) => {
  const ranges = await changedSettledRanges(tx, owner, after, scope)
    .orderBy(({ changeSeq }) => asc(changeSeq))
    .limit(limit)
  return ranges.map((range) => ({
    table: 'enhancementSettledDays' as const,
    changeSeq: Number(range.changeSeq),
    row: {
      mapleId: owner.hash,
      apiType: range.apiType,
      fromDate: range.fromDate,
      toDate: range.toDate,
      deletedAt: range.deletedAt,
    },
  }))
}

const changedAccountSettings = (tx: Tx, nexonAccountId: string, after: number) =>
  tx
    .select()
    .from(accountSettings)
    .where(
      and(
        eq(accountSettings.nexonAccountId, nexonAccountId),
        changedAfter(accountSettings.changeSeq, null, after),
      ),
    )

export const countAccountSettings: NexonAccountCounter = (tx, nexonAccountId, after) =>
  countRows(tx, changedAccountSettings(tx, nexonAccountId, after))

export const readAccountSettings: NexonAccountReader = async (tx, nexonAccountId, after, limit) => {
  const rows = await changedAccountSettings(tx, nexonAccountId, after)
    .orderBy(asc(accountSettings.changeSeq))
    .limit(limit)
  return rows.map((row) => ({
    table: 'accountSettings' as const,
    changeSeq: row.changeSeq,
    row: omit(row, ['nexonAccountId']),
  }))
}

const changedBottomBarSubPageOrders = (tx: Tx, nexonAccountId: string, after: number) =>
  tx
    .select()
    .from(bottomBarSubPageOrders)
    .where(
      and(
        eq(bottomBarSubPageOrders.nexonAccountId, nexonAccountId),
        changedAfter(bottomBarSubPageOrders.changeSeq, null, after),
      ),
    )

export const countBottomBarSubPageOrders: NexonAccountCounter = (tx, nexonAccountId, after) =>
  countRows(tx, changedBottomBarSubPageOrders(tx, nexonAccountId, after))

export const readBottomBarSubPageOrders: NexonAccountReader = async (
  tx,
  nexonAccountId,
  after,
  limit,
) => {
  const rows = await changedBottomBarSubPageOrders(tx, nexonAccountId, after)
    .orderBy(asc(bottomBarSubPageOrders.changeSeq))
    .limit(limit)
  return rows.map((row) => ({
    table: 'bottomBarSubPageOrders' as const,
    changeSeq: row.changeSeq,
    row: omit(row, ['nexonAccountId']),
  }))
}

/** 캐릭터 줄 id 를 메이플 ID 해시 · ocid 해시로 푸는 짝. 사람의 기록은 여러 메이플 ID 의 캐릭터를 가리킨다. */
const characterHashes = {
  mapleId: mapleIds.hash,
  ocid: characters.ocid,
}

const changedTrackedCharacters = (tx: Tx, nexonAccountId: string, after: number) =>
  tx
    .select({ row: getTableColumns(trackedCharacters), ...characterHashes })
    .from(trackedCharacters)
    .innerJoin(characters, eq(characters.id, trackedCharacters.characterId))
    .innerJoin(mapleIds, eq(mapleIds.id, characters.mapleId))
    .where(
      and(
        eq(trackedCharacters.nexonAccountId, nexonAccountId),
        changedAfter(trackedCharacters.changeSeq, trackedCharacters.deletedAt, after),
      ),
    )

export const countTrackedCharacters: NexonAccountCounter = (tx, nexonAccountId, after) =>
  countRows(tx, changedTrackedCharacters(tx, nexonAccountId, after))

export const readTrackedCharacters: NexonAccountReader = async (
  tx,
  nexonAccountId,
  after,
  limit,
) => {
  const rows = await changedTrackedCharacters(tx, nexonAccountId, after)
    .orderBy(asc(trackedCharacters.changeSeq))
    .limit(limit)
  return rows.map(({ row, mapleId, ocid }) => ({
    table: 'trackedCharacters' as const,
    changeSeq: row.changeSeq,
    row: { ...omit(row, ['nexonAccountId', 'characterId']), mapleId, ocid },
  }))
}

const changedPartyAppointments = (tx: Tx, nexonAccountId: string, after: number) =>
  tx
    .select()
    .from(partyAppointments)
    .where(
      and(
        eq(partyAppointments.nexonAccountId, nexonAccountId),
        changedAfter(partyAppointments.changeSeq, partyAppointments.deletedAt, after),
      ),
    )

export const countPartyAppointments: NexonAccountCounter = (tx, nexonAccountId, after) =>
  countRows(tx, changedPartyAppointments(tx, nexonAccountId, after))

/** 약속을 보스 · 예외와 함께 읽는다. 올리기의 몸과 같은 꼴이다. */
export const readPartyAppointments: NexonAccountReader = async (
  tx,
  nexonAccountId,
  after,
  limit,
) => {
  const rows = await changedPartyAppointments(tx, nexonAccountId, after)
    .orderBy(asc(partyAppointments.changeSeq))
    .limit(limit)
  if (rows.length === 0) return []
  const ids = rows.map((row) => row.id)
  const exceptions = await tx
    .select()
    .from(partyAppointmentExceptions)
    .where(inArray(partyAppointmentExceptions.appointmentId, ids))
  const bosses = await tx
    .select({ row: getTableColumns(partyAppointmentBosses), ...characterHashes })
    .from(partyAppointmentBosses)
    .innerJoin(characters, eq(characters.id, partyAppointmentBosses.characterId))
    .innerJoin(mapleIds, eq(mapleIds.id, characters.mapleId))
    .where(inArray(partyAppointmentBosses.appointmentId, ids))
    .orderBy(asc(partyAppointmentBosses.sortOrder))
  const bossesOf = (appointmentId: string, exceptionId: string | null) =>
    bosses
      .filter(
        (boss) => boss.row.appointmentId === appointmentId && boss.row.exceptionId === exceptionId,
      )
      .map(({ row, mapleId, ocid }) => ({
        sortOrder: row.sortOrder,
        bossDifficultyId: row.bossDifficultyId,
        mapleId,
        ocid,
      }))
  return rows.map((row) => ({
    table: 'partyAppointments' as const,
    changeSeq: row.changeSeq,
    row: {
      ...omit(row, ['nexonAccountId']),
      bosses: bossesOf(row.id, null),
      exceptions: exceptions
        .filter((exception) => exception.appointmentId === row.id)
        .map((exception) => ({
          ...omit(exception, ['id', 'appointmentId']),
          bosses: bossesOf(row.id, exception.id),
        })),
    },
  }))
}

const changedParties = (tx: Tx, nexonAccountId: string, after: number) =>
  tx
    .select()
    .from(parties)
    .where(
      and(
        eq(parties.nexonAccountId, nexonAccountId),
        changedAfter(parties.changeSeq, parties.deletedAt, after),
      ),
    )

export const countParties: NexonAccountCounter = (tx, nexonAccountId, after) =>
  countRows(tx, changedParties(tx, nexonAccountId, after))

/** 파티를 보스와 함께 읽는다. 올리기의 몸과 같은 꼴이다. */
export const readParties: NexonAccountReader = async (tx, nexonAccountId, after, limit) => {
  const rows = await changedParties(tx, nexonAccountId, after)
    .orderBy(asc(parties.changeSeq))
    .limit(limit)
  if (rows.length === 0) return []
  const bosses = await tx
    .select({ row: getTableColumns(partyBosses), ...characterHashes })
    .from(partyBosses)
    .innerJoin(characters, eq(characters.id, partyBosses.characterId))
    .innerJoin(mapleIds, eq(mapleIds.id, characters.mapleId))
    .where(
      inArray(
        partyBosses.partyId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(asc(partyBosses.sortOrder))
  return rows.map((row) => ({
    table: 'parties' as const,
    changeSeq: row.changeSeq,
    row: {
      ...omit(row, ['nexonAccountId']),
      bosses: bosses
        .filter((boss) => boss.row.partyId === row.id)
        .map(({ row: boss, mapleId, ocid }) => ({
          sortOrder: boss.sortOrder,
          bossDifficultyId: boss.bossDifficultyId,
          mapleId,
          ocid,
        })),
    },
  }))
}

const changedBossProfitCalculatorRecords = (tx: Tx, nexonAccountId: string, after: number) =>
  tx
    .select()
    .from(bossProfitCalculatorRecords)
    .where(
      and(
        eq(bossProfitCalculatorRecords.nexonAccountId, nexonAccountId),
        changedAfter(
          bossProfitCalculatorRecords.changeSeq,
          bossProfitCalculatorRecords.deletedAt,
          after,
        ),
      ),
    )

export const countBossProfitCalculatorRecords: NexonAccountCounter = (tx, nexonAccountId, after) =>
  countRows(tx, changedBossProfitCalculatorRecords(tx, nexonAccountId, after))

/** 계산기 기록을 캐릭터 · 보스와 함께 읽는다. 올리기의 몸과 같은 꼴이다. */
export const readBossProfitCalculatorRecords: NexonAccountReader = async (
  tx,
  nexonAccountId,
  after,
  limit,
) => {
  const rows = await changedBossProfitCalculatorRecords(tx, nexonAccountId, after)
    .orderBy(asc(bossProfitCalculatorRecords.changeSeq))
    .limit(limit)
  if (rows.length === 0) return []
  const recordCharacters = await tx
    .select({ row: getTableColumns(bossProfitCalculatorRecordCharacters), ...characterHashes })
    .from(bossProfitCalculatorRecordCharacters)
    .innerJoin(characters, eq(characters.id, bossProfitCalculatorRecordCharacters.characterId))
    .innerJoin(mapleIds, eq(mapleIds.id, characters.mapleId))
    .where(
      inArray(
        bossProfitCalculatorRecordCharacters.recordId,
        rows.map((row) => row.id),
      ),
    )
    .orderBy(asc(bossProfitCalculatorRecordCharacters.sortOrder))
  const bosses =
    recordCharacters.length === 0
      ? []
      : await tx
          .select()
          .from(bossProfitCalculatorRecordBosses)
          .where(
            inArray(
              bossProfitCalculatorRecordBosses.recordCharacterId,
              recordCharacters.map((character) => character.row.id),
            ),
          )
  return rows.map((row) => ({
    table: 'bossProfitCalculatorRecords' as const,
    changeSeq: row.changeSeq,
    row: {
      ...omit(row, ['nexonAccountId']),
      characters: recordCharacters
        .filter((character) => character.row.recordId === row.id)
        .map(({ row: character, mapleId, ocid }) => ({
          sortOrder: character.sortOrder,
          mapleId,
          ocid,
          bosses: bosses
            .filter((boss) => boss.recordCharacterId === character.id)
            .map((boss) => omit(boss, ['id', 'recordCharacterId'])),
        })),
    },
  }))
}
