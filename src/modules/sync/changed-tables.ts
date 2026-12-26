import { type SQL, sql } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'

import {
  accountSettings,
  bossDrops,
  bossProfitCalculatorRecords,
  bossProfitEntries,
  bossSplitSettings,
  bottomBarSubPageOrders,
  cashbookEntries,
  characters,
  characterWorldLeaps,
  enhancementSettledDays,
  enhancementTotals,
  inventoryItems,
  manualTrackedItems,
  mapleIdNames,
  mapleIds,
  mvpGradeHistory,
  parties,
  partyAppointments,
  rememberedLevels,
  representativeCharacterMotions,
  sharedContentProgress,
  trackedCharacters,
} from '../../database/schema'
import type { Tx } from '../users/nexon-account-store'
import type { SyncTableName } from './sync.dto'

/** 받기가 묻는 주인 하나. id 는 사람이면 넥슨 계정 줄, 메이플 ID 면 그 줄의 id 이고 after 는 기기가 보낸 번호다. */
export interface AskedOwner {
  id: string
  after: number
}

/** 그 주인의 그 표에 보낸 번호 뒤의 줄이 있는지 */
export type HasChanges = (ownerId: string, table: SyncTableName) => boolean

type RecordTable = PgTable & { changeSeq: PgColumn }

/** 캐릭터가 주인인 표에서 번호 뒤의 줄이 있는 메이플 ID */
const byCharacter = (table: RecordTable & { characterId: PgColumn }): SQL =>
  sql`SELECT c.owner FROM owner_characters c
       WHERE EXISTS (SELECT 1 FROM ${table} WHERE ${table.characterId} = c.id AND ${table.changeSeq} > c.after)`

/** 메이플 ID 가 주인인 표에서 번호 뒤의 줄이 있는 메이플 ID */
const byMapleId = (table: RecordTable & { mapleId: PgColumn }): SQL =>
  sql`SELECT o.id FROM owners o
       WHERE EXISTS (SELECT 1 FROM ${table} WHERE ${table.mapleId} = o.id AND ${table.changeSeq} > o.after)`

/** 사람이 주인인 표에 번호 뒤의 줄이 있으면 그 사람 */
const byNexonAccount = (table: RecordTable & { nexonAccountId: PgColumn }): SQL =>
  sql`SELECT a.id FROM account a
       WHERE EXISTS (SELECT 1 FROM ${table} WHERE ${table.nexonAccountId} = a.id AND ${table.changeSeq} > a.after)`

/** 표마다 번호 뒤의 줄이 있는 주인을 찾는 질의. 표를 더하고 여기에 빠뜨리면 그 표의 기록이 다른 기기에 오지 않아 모든 표를 적는다. */
const changedOwners = (smallestAfter: number): Record<SyncTableName, SQL> => ({
  characterWorldLeaps: byCharacter(characterWorldLeaps),
  inventoryItems: byMapleId(inventoryItems),
  cashbookEntries: byMapleId(cashbookEntries),
  bossProfitEntries: byCharacter(bossProfitEntries),
  // 주인이 두 표 건너에 있어, 바뀐 드롭을 먼저 찾고 그 주인을 본다. 가장 작은 번호를 값으로 줘야 색인으로 찾는다.
  bossDrops: sql`SELECT c.owner FROM ${bossDrops}
       JOIN ${bossProfitEntries} ON ${bossProfitEntries.id} = ${bossDrops.profitEntryId}
       JOIN owner_characters c ON c.id = ${bossProfitEntries.characterId}
       WHERE ${bossDrops.changeSeq} > ${smallestAfter} AND ${bossDrops.changeSeq} > c.after`,
  bossSplitSettings: byCharacter(bossSplitSettings),
  enhancementTotals: byCharacter(enhancementTotals),
  // 넥슨 계정의 것이라 그 계정의 메이플 ID 마다 싣는다.
  enhancementSettledDays: sql`SELECT o.id FROM owners o JOIN ${mapleIds} ON ${mapleIds.id} = o.id
       WHERE EXISTS (SELECT 1 FROM ${enhancementSettledDays}
                      WHERE ${enhancementSettledDays.nexonAccountId} = ${mapleIds.nexonAccountId}
                        AND ${enhancementSettledDays.changeSeq} > o.after)`,
  rememberedLevels: byCharacter(rememberedLevels),
  mvpGradeHistory: byMapleId(mvpGradeHistory),
  manualTrackedItems: byCharacter(manualTrackedItems),
  sharedContentProgress: byMapleId(sharedContentProgress),
  mapleIdNames: byMapleId(mapleIdNames),
  trackedCharacters: byNexonAccount(trackedCharacters),
  representativeCharacterMotions: byCharacter(representativeCharacterMotions),
  accountSettings: byNexonAccount(accountSettings),
  bottomBarSubPageOrders: byNexonAccount(bottomBarSubPageOrders),
  parties: byNexonAccount(parties),
  partyAppointments: byNexonAccount(partyAppointments),
  bossProfitCalculatorRecords: byNexonAccount(bossProfitCalculatorRecords),
})

/**
 * 보낸 번호 뒤에 바뀐 줄이 있는 주인과 표를 질의 하나로 찾는다. 받기는 여기서 나온 표만 읽는다. 표마다 주인마다 읽어 보면 바뀐 것이
 * 없는 받기에도 질의가 수십 번 나간다.
 *
 * 범위와 삭제 표식은 보지 않는다. 그래서 실을 줄이 없는 표가 나올 수는 있어도 실을 줄이 있는 표가 빠지지는 않는다. 주인들의 잠금을 쥔
 * 뒤에 따로 보내야 한다. 잠금과 한 문장이면 잠금을 기다리는 동안 끝난 쓰기를 보지 못한다.
 */
export async function findChangedTables(
  tx: Tx,
  account: AskedOwner,
  mapleIdOwners: readonly AskedOwner[],
): Promise<HasChanges> {
  const smallestAfter = Math.min(...mapleIdOwners.map((owner) => owner.after))
  const queries = Object.entries(changedOwners(Number.isFinite(smallestAfter) ? smallestAfter : 0))
  const result = await tx.execute<{ table: SyncTableName; owner: string }>(sql`
    WITH account(id, after) AS MATERIALIZED (VALUES (${account.id}::uuid, ${account.after}::bigint)),
    owners(id, after) AS MATERIALIZED (
      SELECT * FROM unnest(${sql.param(mapleIdOwners.map((owner) => owner.id))}::uuid[],
                           ${sql.param(mapleIdOwners.map((owner) => owner.after))}::bigint[])),
    owner_characters(id, owner, after) AS MATERIALIZED (
      SELECT ${characters.id}, owners.id, owners.after
        FROM owners JOIN ${characters} ON ${characters.mapleId} = owners.id)
    ${sql.join(
      queries.map(
        ([table, owners]) =>
          sql`SELECT ${sql.raw(`'${table}'`)} AS "table", found.owner FROM (${owners}) AS found(owner)`,
      ),
      sql` UNION ALL `,
    )}`)
  const changed = new Set(result.rows.map((row) => `${row.owner} ${row.table}`))
  return (ownerId, table) => changed.has(`${ownerId} ${table}`)
}
