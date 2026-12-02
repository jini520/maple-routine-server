import type { SyncTableName } from '../sync.dto'
import type { MapleIdTableReader, NexonAccountTableReader, TableWriter } from '../sync-table'
import {
  accountSettingsTable,
  bossProfitCalculatorRecordsTable,
  bottomBarSubPageOrdersTable,
  enhancementSettledDaysTable,
  partyAppointmentsTable,
  countAccountSettings,
  readAccountSettings,
  countBossProfitCalculatorRecords,
  readBossProfitCalculatorRecords,
  countBottomBarSubPageOrders,
  readBottomBarSubPageOrders,
  countEnhancementSettledDays,
  readEnhancementSettledDays,
  countPartyAppointments,
  readPartyAppointments,
  countTrackedCharacters,
  readTrackedCharacters,
  trackedCharactersTable,
} from './account'
import {
  bossDropsTable,
  bossProfitEntriesTable,
  bossSplitSettingsTable,
  countBossDrops,
  readBossDrops,
  countBossProfitEntries,
  readBossProfitEntries,
  countBossSplitSettings,
  readBossSplitSettings,
} from './boss'
import {
  cashbookEntriesTable,
  inventoryItemsTable,
  countCashbookEntries,
  readCashbookEntries,
  countInventoryItems,
  readInventoryItems,
} from './cashbook'
import {
  characterWorldLeapsTable,
  enhancementTotalsTable,
  manualTrackedItemsTable,
  mapleIdNamesTable,
  mvpGradeHistoryTable,
  countCharacterWorldLeaps,
  readCharacterWorldLeaps,
  countEnhancementTotals,
  readEnhancementTotals,
  countManualTrackedItems,
  readManualTrackedItems,
  countMapleIdNames,
  readMapleIdNames,
  countMvpGradeHistory,
  readMvpGradeHistory,
  countRememberedLevels,
  readRememberedLevels,
  countRepresentativeCharacterMotions,
  readRepresentativeCharacterMotions,
  countSharedContentProgress,
  readSharedContentProgress,
  rememberedLevelsTable,
  representativeCharacterMotionsTable,
  sharedContentProgressTable,
} from './character'

/** 올리기의 표 이름마다 쓰는 쪽 */
export const TABLE_WRITERS: Record<SyncTableName, TableWriter> = {
  inventoryItems: inventoryItemsTable,
  cashbookEntries: cashbookEntriesTable,
  bossProfitEntries: bossProfitEntriesTable,
  bossDrops: bossDropsTable,
  bossSplitSettings: bossSplitSettingsTable,
  enhancementTotals: enhancementTotalsTable,
  enhancementSettledDays: enhancementSettledDaysTable,
  rememberedLevels: rememberedLevelsTable,
  mvpGradeHistory: mvpGradeHistoryTable,
  characterWorldLeaps: characterWorldLeapsTable,
  manualTrackedItems: manualTrackedItemsTable,
  sharedContentProgress: sharedContentProgressTable,
  mapleIdNames: mapleIdNamesTable,
  trackedCharacters: trackedCharactersTable,
  representativeCharacterMotions: representativeCharacterMotionsTable,
  accountSettings: accountSettingsTable,
  bottomBarSubPageOrders: bottomBarSubPageOrdersTable,
  partyAppointments: partyAppointmentsTable,
  bossProfitCalculatorRecords: bossProfitCalculatorRecordsTable,
}

/** 메이플 ID 가 주인인 표의 받기. 캐릭터 기록과 굳은 날도 메이플 ID 를 따라 읽는다. */
export const MAPLE_ID_READERS: readonly MapleIdTableReader[] = [
  { table: 'inventoryItems', read: readInventoryItems, count: countInventoryItems },
  { table: 'cashbookEntries', read: readCashbookEntries, count: countCashbookEntries },
  { table: 'bossProfitEntries', read: readBossProfitEntries, count: countBossProfitEntries },
  { table: 'bossDrops', read: readBossDrops, count: countBossDrops },
  { table: 'bossSplitSettings', read: readBossSplitSettings, count: countBossSplitSettings },
  { table: 'enhancementTotals', read: readEnhancementTotals, count: countEnhancementTotals },
  {
    table: 'enhancementSettledDays',
    read: readEnhancementSettledDays,
    count: countEnhancementSettledDays,
  },
  { table: 'rememberedLevels', read: readRememberedLevels, count: countRememberedLevels },
  { table: 'mvpGradeHistory', read: readMvpGradeHistory, count: countMvpGradeHistory },
  {
    table: 'characterWorldLeaps',
    read: readCharacterWorldLeaps,
    count: countCharacterWorldLeaps,
  },
  { table: 'manualTrackedItems', read: readManualTrackedItems, count: countManualTrackedItems },
  {
    table: 'sharedContentProgress',
    read: readSharedContentProgress,
    count: countSharedContentProgress,
  },
  { table: 'mapleIdNames', read: readMapleIdNames, count: countMapleIdNames },
  {
    table: 'representativeCharacterMotions',
    read: readRepresentativeCharacterMotions,
    count: countRepresentativeCharacterMotions,
  },
]

/** 사람(넥슨 계정 줄)이 주인인 표의 받기 */
export const NEXON_ACCOUNT_READERS: readonly NexonAccountTableReader[] = [
  { table: 'accountSettings', read: readAccountSettings, count: countAccountSettings },
  {
    table: 'bottomBarSubPageOrders',
    read: readBottomBarSubPageOrders,
    count: countBottomBarSubPageOrders,
  },
  { table: 'trackedCharacters', read: readTrackedCharacters, count: countTrackedCharacters },
  { table: 'partyAppointments', read: readPartyAppointments, count: countPartyAppointments },
  {
    table: 'bossProfitCalculatorRecords',
    read: readBossProfitCalculatorRecords,
    count: countBossProfitCalculatorRecords,
  },
]
