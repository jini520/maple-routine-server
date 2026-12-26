import { randomUUID } from 'node:crypto'

import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import { sha256Hex } from '../../common/hash'
import * as schema from '../../database/schema'
import {
  bossProfitEntries,
  enhancementSettledDays,
  mapleIds,
  mvpGradeHistory,
} from '../../database/schema'
import {
  describeDb,
  insertAsset,
  insertClearedDropTables,
  insertNexonAccount,
  insertRecordReferences,
  openTestDb,
  type RecordReferences,
  TEST_DATABASE_URL,
  type TestDb,
} from '../../database/test-db'
import type { IdentityContext } from '../identity/identity.guard'
import { lockOwners } from '../users/owner-locks'
import { DeletedRowsRepository } from './deleted-rows.repository'
import { PULL_ROW_LIMIT, type PullResponse, SyncPullRepository } from './pull.repository'
import { SyncPushRepository } from './push.repository'
import { type PullBody, SYNC_TABLE_NAMES } from './sync.dto'

const M_ME = sha256Hex('m-me')
const M_SUB = sha256Hex('m-sub')
const M_OTHER = sha256Hex('m-other')
const O_ME = sha256Hex('o-me')

describeDb('SyncPullRepository', () => {
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let pulls: SyncPullRepository
  let pushes: SyncPushRepository
  let ref: RecordReferences
  let me: IdentityContext
  let other: IdentityContext

  const total = (over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    mapleId: M_ME,
    ocid: O_ME,
    historyDate: '2026-10-20',
    category: 'cube_reset',
    itemName: '아케인셰이드 클로',
    attemptCount: 2,
    attemptCostMeso: 900_000,
    destroyDefenceCostMeso: 0,
    worldId: null,
    superiorCostMeso: null,
    fromStar: null,
    toStar: null,
    isEventWorld: false,
    ...over,
  })
  const upsert = (table: string, row: object) => ({ table, action: 'upsert', row })
  const remove = (table: string, row: object) => ({ table, action: 'delete', row })
  const push = async (identity: IdentityContext, ...records: object[]) => {
    const results = await pushes.push(identity, records)
    if (results.some((r) => !r.ok)) throw new Error(JSON.stringify(results))
    return results
  }
  const pull = (
    identity: IdentityContext,
    cursors: Partial<PullBody['cursors']> = {},
    count?: boolean,
  ) => pulls.pull(identity, { cursors: { mapleIds: {}, ...cursors }, count })
  const idsOf = (response: PullResponse, table: keyof PullResponse['records']) =>
    (response.records[table] ?? []).map((row) => row.id)
  const rangesOf = (response: PullResponse) =>
    (response.records.enhancementSettledDays ?? []).map((row) => [
      row.mapleId,
      row.apiType,
      row.fromDate,
      row.toDate,
      row.deletedAt !== null,
    ])
  const settle = (apiType: string, historyDate: string, mapleId = M_ME) =>
    upsert('enhancementSettledDays', { mapleId, apiType, historyDate })
  const mapleIdRowOf = async (hash: string) => {
    const [row] = await db.select({ id: mapleIds.id }).from(mapleIds).where(eq(mapleIds.hash, hash))
    return row.id
  }

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    pulls = new SyncPullRepository(db, new DeletedRowsRepository(db))
    pushes = new SyncPushRepository(db)
  })
  beforeEach(async () => {
    await truncate()
    ref = await insertRecordReferences(db)
    const mine = await insertNexonAccount(db, [M_ME])
    const theirs = await insertNexonAccount(db, [M_OTHER])
    me = { userId: mine.userId, source: 'login', nexonAccountId: mine.nexonAccountId }
    other = { userId: theirs.userId, source: 'key', nexonAccountId: theirs.nexonAccountId }
  })
  afterAll(() => close())

  // 기기는 주인마다 마지막으로 받은 번호를 기억하고 그 뒤에 바뀐 줄만 받는다. 서버에는 식별자 원문이 없어 해시로 돌려준다.
  it('주인마다 보낸 번호보다 큰 줄만 돌려주고, 캐릭터 줄 id 대신 메이플 ID · ocid 해시를 싣는다', async () => {
    const old = total()
    await push(me, upsert('enhancementTotals', old))
    const first = await pull(me)
    const fresh = total({ historyDate: '2026-10-21' })
    await push(me, upsert('enhancementTotals', fresh))

    const second = await pull(me, { mapleIds: { [M_ME]: first.cursors.mapleIds[M_ME] ?? 0 } })

    expect(idsOf(first, 'enhancementTotals')).toEqual([old.id])
    expect(idsOf(second, 'enhancementTotals')).toEqual([fresh.id])
    const [row] = second.records.enhancementTotals ?? []
    expect([row?.mapleId, row?.ocid, 'characterId' in (row ?? {})]).toEqual([M_ME, O_ME, false])
  })

  // 한 기기에서 보정한 비용이 다른 기기에서 API 금액으로 돌아가지 않게 받기에 그 칸을 싣는다.
  it('강화 합계의 보정 금액을 싣는다', async () => {
    await push(me, upsert('enhancementTotals', total({ correctedCostMeso: 0 })))

    const [row] = (await pull(me)).records.enhancementTotals ?? []

    expect(row).toEqual(expect.objectContaining({ correctedCostMeso: 0 }))
  })

  // 바뀐 것이 없는 주인도 번호가 올라야 지운 번호보다 뒤에 선다. 아니면 180일 넘게 바뀌지 않은 메이플 ID 를 지우기마다 다시 받는다.
  it('다 받은 주인에게는 순번의 지금 값을 돌려주고, 180일 뒤 지우기가 지운 가장 큰 번호를 싣는다. 남은 표식은 세지 않는다', async () => {
    const gone = total()
    await push(me, upsert('enhancementTotals', gone), remove('enhancementTotals', { id: gone.id }))
    await push(
      other,
      upsert('enhancementTotals', total({ mapleId: M_OTHER, ocid: sha256Hex('o-x') })),
    )

    const kept = await pull(me, { mapleIds: { [M_ME]: 999_999 } })

    const sequence = await db.execute<{ last_value: string }>(
      sql`SELECT last_value FROM record_change_seq`,
    )
    expect(kept.cursors.mapleIds[M_ME]).toBe(Number(sequence.rows[0]?.last_value))
    expect(kept.purgedChangeSeq).toBeNull()

    const [deleted] = await db
      .select()
      .from(schema.enhancementTotals)
      .where(eq(schema.enhancementTotals.id, gone.id))
    await new DeletedRowsRepository(db).purgeBefore(new Date(Date.now() + 60_000))

    const purged = await pull(me, { mapleIds: { [M_ME]: 999_999 } })

    expect(purged.purgedChangeSeq).toBe(deleted?.changeSeq)
  })

  // 처음 받는 기기에는 지울 줄이 없다. 번호를 기억한 기기는 그 사이에 지운 줄을 받아 지운다.
  it('번호 0 으로 받으면 지운 줄을 빼고, 번호를 보내면 그 뒤에 지운 줄도 싣는다', async () => {
    const kept = total()
    const gone = total({ historyDate: '2026-10-21' })
    await push(me, upsert('enhancementTotals', kept), upsert('enhancementTotals', gone))
    const before = await pull(me)
    await push(me, remove('enhancementTotals', { id: gone.id }))

    const fresh = await pull(me)
    const after = await pull(me, { mapleIds: { [M_ME]: before.cursors.mapleIds[M_ME] ?? 0 } })

    expect(idsOf(fresh, 'enhancementTotals')).toEqual([kept.id])
    expect(after.records.enhancementTotals?.map((row) => [row.id, row.deletedAt !== null])).toEqual(
      [[gone.id, true]],
    )
  })

  // 부계정을 새로 등록하면 그 메이플 ID 의 옛 줄이 한꺼번에 이 사람의 것이 된다. 그래서 번호를 메이플 ID 마다 기억한다.
  it('응답에 이 사람의 메이플 ID 해시 목록을 싣고, 처음 보는 메이플 ID 는 0 부터 주며 남의 메이플 ID 번호는 무시한다', async () => {
    const sub = await insertNexonAccount(db, [M_SUB])
    const subIdentity: IdentityContext = {
      userId: sub.userId,
      source: 'key',
      nexonAccountId: sub.nexonAccountId,
    }
    const subTotal = total({ mapleId: M_SUB, ocid: sha256Hex('o-sub') })
    await push(subIdentity, upsert('enhancementTotals', subTotal))
    const before = await pull(me)
    await db.insert(schema.subAccountRegistrations).values({
      loginNexonAccountId: me.nexonAccountId,
      subNexonAccountId: sub.nexonAccountId,
    })

    const after = await pull(me, {
      mapleIds: { [M_ME]: before.cursors.mapleIds[M_ME] ?? 0, [M_OTHER]: 0 },
    })

    expect(before.mapleIds).toEqual([M_ME])
    expect(after.mapleIds).toEqual([M_ME, M_SUB].sort())
    expect(Object.keys(after.cursors.mapleIds).sort()).toEqual([M_ME, M_SUB].sort())
    expect(idsOf(after, 'enhancementTotals')).toEqual([subTotal.id])
  })

  // 넥슨 계정 줄이 합쳐지거나 다른 사람으로 로그인하면 옛 번호로는 새 사람의 줄을 건너뛴다.
  it('사람의 번호는 넥슨 계정 줄 id 가 다르면 0 부터 준다', async () => {
    await push(me, upsert('accountSettings', { trackingType: 'manual' }))
    const first = await pull(me)

    const same = await pull(me, { nexonAccount: first.cursors.nexonAccount })
    const switched = await pull(me, {
      nexonAccount: { id: other.nexonAccountId, changeSeq: first.cursors.nexonAccount.changeSeq },
    })

    expect(first.records.accountSettings?.map((row) => row.trackingType)).toEqual(['manual'])
    expect(same.records.accountSettings).toBeUndefined()
    expect(switched.records.accountSettings?.map((row) => row.trackingType)).toEqual(['manual'])
    expect(first.cursors.nexonAccount.id).toBe(me.nexonAccountId)
  })

  // 한 번에 받는 줄 수에 상한을 둔다. 상한에 닿은 주인은 마지막으로 실은 줄의 번호를 돌려줘 다음 요청이 그 뒤부터 잇는다.
  it('상한을 넘으면 hasMore 를 켜고 마지막으로 실은 줄의 번호를 돌려주며, 이어 받으면 나머지를 준다', async () => {
    const [mapleId] = await db
      .select({ id: mapleIds.id })
      .from(mapleIds)
      .where(eq(mapleIds.hash, M_ME))
    const day = (n: number) => new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10)
    await db.insert(mvpGradeHistory).values(
      Array.from({ length: PULL_ROW_LIMIT + 2 }, (_, n) => ({
        mapleId: mapleId.id,
        fromDate: day(n),
      })),
    )

    const first = await pull(me)
    const rest = await pull(me, { mapleIds: first.cursors.mapleIds })

    const firstRows = first.records.mvpGradeHistory ?? []
    expect([
      first.hasMore,
      firstRows.length,
      rest.hasMore,
      rest.records.mvpGradeHistory?.length,
    ]).toEqual([true, PULL_ROW_LIMIT, false, 2])
    expect(first.cursors.mapleIds[M_ME]).toBe(firstRows.at(-1)?.changeSeq)
  })

  // 굳은 날은 하루에 넷씩 늘고 넥슨 계정의 메이플 ID 마다 실린다. 날마다 실으면 빈 기기 받기의 대부분이 굳은 날이었다.
  it('굳은 날은 넥슨 계정 · API 종류마다 날짜가 이어진 구간 한 줄로 싣고, 그 계정의 메이플 ID 마다 싣는다', async () => {
    const sub = sha256Hex('m-me-2')
    await db.insert(mapleIds).values({ nexonAccountId: me.nexonAccountId, hash: sub })
    await push(
      me,
      settle('starforce', '2026-10-01'),
      settle('starforce', '2026-10-02'),
      settle('starforce', '2026-10-03'),
      settle('starforce', '2026-10-05'),
      settle('cube', '2026-10-02', sub),
    )

    const response = await pull(me)

    const ranges = [
      ['starforce', '2026-10-01', '2026-10-03', false],
      ['starforce', '2026-10-05', '2026-10-05', false],
      ['cube', '2026-10-02', '2026-10-02', false],
    ]
    expect(rangesOf(response)).toEqual(
      [M_ME, sub].sort().flatMap((hash) => ranges.map((range) => [hash, ...range])),
    )
  })

  // 데이터 삭제가 지운 날과 다시 받은 날이 섞이면 기기는 지운 날만 지우고 다시 받은 날은 굳은 날로 둬야 한다.
  it('지운 굳은 날은 살아 있는 날과 따로 묶어 deletedAt 이 찬 구간으로 싣는다', async () => {
    await push(
      me,
      settle('potential', '2026-10-01'),
      settle('potential', '2026-10-02'),
      settle('potential', '2026-10-03'),
    )
    const before = await pull(me)
    await db
      .update(enhancementSettledDays)
      .set({ deletedAt: new Date() })
      .where(eq(enhancementSettledDays.nexonAccountId, me.nexonAccountId))
    await push(me, settle('potential', '2026-10-02'))

    const after = await pull(me, { mapleIds: before.cursors.mapleIds })

    expect(rangesOf(after).sort((a, b) => String(a[2]).localeCompare(String(b[2])))).toEqual([
      [M_ME, 'potential', '2026-10-01', '2026-10-01', true],
      [M_ME, 'potential', '2026-10-02', '2026-10-02', false],
      [M_ME, 'potential', '2026-10-03', '2026-10-03', true],
    ])
  })

  // 구간은 묶인 날 가운데 가장 작은 번호의 자리에 서야 상한에 닿아 싣지 못했을 때 번호가 그 앞의 날을 넘어가지 않는다.
  it('굳은 날 구간은 상한을 셀 때 한 줄이고 가장 작은 번호의 자리에 서며, 번호 뒤의 날은 다음 쪽에서 다시 묶어 싣는다', async () => {
    const mapleId = await mapleIdRowOf(M_ME)
    const day = (n: number) => new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10)
    const settled = (historyDate: string) =>
      db
        .insert(enhancementSettledDays)
        .values({ nexonAccountId: me.nexonAccountId, apiType: 'cube', historyDate })
    await settled('2026-10-01')
    await db
      .insert(mvpGradeHistory)
      .values(Array.from({ length: PULL_ROW_LIMIT }, (_, n) => ({ mapleId, fromDate: day(n) })))
    await settled('2026-10-02')

    const first = await pull(me)
    const rest = await pull(me, { mapleIds: first.cursors.mapleIds })

    expect([first.hasMore, first.records.mvpGradeHistory?.length, rangesOf(first)]).toEqual([
      true,
      PULL_ROW_LIMIT - 1,
      [[M_ME, 'cube', '2026-10-01', '2026-10-02', false]],
    ])
    expect([rest.hasMore, rest.records.mvpGradeHistory?.length, rangesOf(rest)]).toEqual([
      false,
      1,
      [[M_ME, 'cube', '2026-10-02', '2026-10-02', false]],
    ])
  })

  // 로그인 뒤 받기는 표마다 받은 줄과 전체 줄을 보인다. 전체 줄은 받은 줄에 그 응답의 남은 줄을 더해 센다.
  it('count 를 주면 표마다 보낸 번호 뒤에 실을 줄 수를 상한을 세는 법으로 싣고, 주지 않으면 싣지 않는다', async () => {
    const gone = total({ historyDate: '2026-10-21' })
    await push(
      me,
      upsert('accountSettings', { trackingType: 'manual' }),
      upsert('enhancementTotals', total()),
      upsert('enhancementTotals', gone),
      remove('enhancementTotals', { id: gone.id }),
      settle('cube', '2026-10-01'),
      settle('cube', '2026-10-02'),
      settle('cube', '2026-10-04'),
    )
    const mapleId = await mapleIdRowOf(M_ME)
    const day = (n: number) => new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10)
    await db
      .insert(mvpGradeHistory)
      .values(Array.from({ length: PULL_ROW_LIMIT }, (_, n) => ({ mapleId, fromDate: day(n) })))

    const first = await pull(me, {}, true)
    const rest = await pull(
      me,
      { nexonAccount: first.cursors.nexonAccount, mapleIds: first.cursors.mapleIds },
      true,
    )
    const plain = await pull(me)

    expect(first.remaining).toEqual({
      accountSettings: 1,
      enhancementTotals: 1,
      enhancementSettledDays: 2,
      mvpGradeHistory: PULL_ROW_LIMIT,
    })
    const delivered = (response: PullResponse) =>
      Object.fromEntries(
        Object.entries(response.records).map(([table, rows]) => [table, rows.length]),
      )
    expect(rest.remaining).toEqual(delivered(rest))
    expect(plain.remaining).toBeUndefined()
  })

  // 드롭은 수익 건을 가리킨다. 수익 건을 나중에 고쳐 번호가 이 쪽 뒤에 있으면 기기는 수익 건 없이 드롭을 넣지 못한다.
  it('실은 드롭이 가리키는 수익 건의 번호가 뒤에 있으면 그 수익 건도 함께 싣는다', async () => {
    const entryId = randomUUID()
    const entry = {
      id: entryId,
      mapleId: M_ME,
      ocid: O_ME,
      bossDifficultyId: ref.hard,
      periodCode: 'W202647',
      worldId: null,
      crystalPriceMeso: 300,
      crystalReceivedMeso: 150,
      splitType: 'even',
      partySize: 2,
      splitFeeFollowsMvpGrade: false,
      clearedDate: '2026-11-20',
      clearRecordedBy: 'auto',
    }
    const dropRow = {
      id: randomUUID(),
      profitEntryId: entryId,
      itemId: ref.itemId,
      category: 'equipment',
      priceStatus: 'pending',
      saleFeeFollowsMvpGrade: false,
      splitFeeFollowsMvpGrade: false,
    }
    await push(me, upsert('bossProfitEntries', entry), upsert('bossDrops', dropRow))
    const [dropped] = await db.select().from(schema.bossDrops)
    await push(me, upsert('bossProfitEntries', { ...entry, partySize: 3 }))

    const response = await pull(me, { mapleIds: { [M_ME]: (dropped?.changeSeq ?? 1) - 1 } })

    expect(idsOf(response, 'bossDrops')).toEqual([dropRow.id])
    expect(idsOf(response, 'bossProfitEntries')).toEqual([entryId])
    expect(Object.keys(response.records)).toEqual(['bossProfitEntries', 'bossDrops'])
  })

  /** 표마다 한 줄씩 있는 사람. 수익 건은 드롭이 달린 것이고, 리프는 옛 ocid 의 기록과 겹치지 않는 캐릭터의 것이다. */
  const pushEveryTable = async () => {
    const entryId = randomUUID()
    const [group] = await db
      .insert(schema.symbolGroups)
      .values({
        key: 'arcane',
        name: '아케인',
        maxLevel: 20,
        defaultFromLevel: 1,
        defaultToLevel: 20,
        sortOrder: 0,
      })
      .returning({ id: schema.symbolGroups.id })
    const [symbol] = await db
      .insert(schema.symbols)
      .values({
        key: 'vanishing-journey',
        groupId: group.id,
        name: '소멸의 여로',
        requiredLevel: 200,
        iconAssetId: await insertAsset(db, 'items/vanishing_journey.webp'),
        sortOrder: 0,
      })
      .returning({ id: schema.symbols.id })
    const character = { mapleId: M_ME, ocid: O_ME }
    const boss = { sortOrder: 0, bossDifficultyId: ref.hard, ...character }
    await push(
      me,
      upsert('characterWorldLeaps', {
        id: randomUUID(),
        mapleId: M_ME,
        previousOcid: sha256Hex('o-old'),
        ocid: sha256Hex('o-leaped'),
      }),
      upsert('inventoryItems', {
        id: randomUUID(),
        mapleId: M_ME,
        worldId: ref.worldId,
        itemId: ref.itemId,
        cashbookItemTypeId: ref.consumableTypeId,
        addedQuantity: 1,
      }),
      upsert('cashbookEntries', {
        id: randomUUID(),
        mapleId: M_ME,
        categoryId: ref.categoryId,
        date: '2026-11-20',
        recordedAt: '2026-11-20T03:00:00Z',
        items: [{ itemName: '품목', amountMeso: -1 }],
      }),
      upsert('bossProfitEntries', {
        id: entryId,
        ...character,
        bossDifficultyId: ref.hard,
        periodCode: 'W202647',
        splitFeeFollowsMvpGrade: false,
        clearedDate: '2026-11-20',
        clearRecordedBy: 'manual',
        crystalPriceMeso: 1,
        crystalReceivedMeso: 1,
      }),
      upsert('bossDrops', {
        id: randomUUID(),
        profitEntryId: entryId,
        itemId: ref.itemId,
        category: 'equipment',
        priceStatus: 'pending',
        saleFeeFollowsMvpGrade: true,
        splitFeeFollowsMvpGrade: true,
      }),
      upsert('bossSplitSettings', {
        id: randomUUID(),
        ...character,
        bossDifficultyId: ref.hard,
        splitType: 'even',
        partySize: 2,
        splitFeeFollowsMvpGrade: true,
      }),
      upsert('enhancementTotals', total()),
      settle('cube', '2026-10-20'),
      upsert('rememberedLevels', {
        id: randomUUID(),
        ...character,
        type: 'symbol',
        targetId: symbol.id,
        level: 3,
      }),
      upsert('mvpGradeHistory', { id: randomUUID(), mapleId: M_ME, fromDate: '2026-11-20' }),
      upsert('manualTrackedItems', { ...character, type: 'boss', targetId: ref.hard }),
      upsert('sharedContentProgress', {
        mapleId: M_ME,
        contentId: ref.contentId,
        isRegistered: true,
        periodCode: 'W202647',
      }),
      upsert('mapleIdNames', { mapleId: M_ME, name: '본계정' }),
      upsert('trackedCharacters', { ...character, sortOrder: 0, isRepresentative: true }),
      upsert('representativeCharacterMotions', {
        ...character,
        actions: ['stand1'],
        emotions: [],
        durationMs: 1000,
        restsBetweenActions: false,
      }),
      upsert('accountSettings', { trackingType: 'manual' }),
      upsert('bottomBarSubPageOrders', { groupKey: 'records', subPageKeys: ['ledger'] }),
      upsert('parties', { id: randomUUID(), alarmMinutesBefore: 10, bosses: [boss] }),
      upsert('partyAppointments', {
        id: randomUUID(),
        time: '21:00',
        durationMinutes: 60,
        scheduleType: 'once',
        date: '2026-11-20',
        bosses: [boss],
      }),
      upsert('bossProfitCalculatorRecords', {
        id: randomUUID(),
        savedAt: '2026-11-20T03:00:00Z',
        characters: [],
      }),
    )
  }

  // 받기는 바뀐 줄이 있는 표를 먼저 묻고 그 표만 읽는다. 묻는 쪽이 표 하나를 빠뜨리거나 다른 주인에게 물으면 그 표의 기록이 다른
  // 기기에 영영 오지 않는다. 번호는 바뀐 것이 없어도 올라 다음 받기도 그 줄을 지나친다.
  it('어느 표든 번호 뒤에 바뀐 줄이 있으면 그 표를 싣고, 바뀌지 않은 표는 싣지 않는다', async () => {
    await pushEveryTable()
    const first = await pull(me)
    expect(Object.keys(first.records).sort()).toEqual([...SYNC_TABLE_NAMES].sort())
    expect((await pull(me, first.cursors)).records).toEqual({})

    const delivered: string[][] = []
    for (const table of SYNC_TABLE_NAMES) {
      const { cursors } = await pull(me)
      await db.execute(sql`UPDATE ${schema[table]} SET change_seq = nextval('record_change_seq')`)
      delivered.push(Object.keys((await pull(me, cursors)).records))
    }

    expect(delivered).toEqual(SYNC_TABLE_NAMES.map((table) => [table]))
  })

  // 표마다 주인마다 물으면 메이플 ID 셋인 사람의 바뀐 것 없는 받기에 질의가 55번 나가, 그동안 DB 연결 하나를 쥔다.
  it('바뀐 것이 없으면 메이플 ID 가 몇이든 같은 수의 질의로 답하고, 하나가 바뀌면 그 표만 더 읽는다', async () => {
    const queries: string[] = []
    const pool = new Pool({ connectionString: TEST_DATABASE_URL })
    const logged = drizzle(pool, { schema, logger: { logQuery: (query) => queries.push(query) } })
    const counted = new SyncPullRepository(logged, new DeletedRowsRepository(logged))
    const queriesOf = async (cursors: PullBody['cursors']) => {
      queries.length = 0
      await counted.pull(me, { cursors })
      return queries.length
    }
    const alone = await queriesOf((await pull(me)).cursors)
    const [mine] = await db.select().from(mapleIds).where(eq(mapleIds.hash, M_ME))
    await db
      .insert(mapleIds)
      .values(['m-2', 'm-3', 'm-4'].map((id) => ({ ...mine, id: undefined, hash: sha256Hex(id) })))

    const { cursors } = await pull(me)
    const four = await queriesOf(cursors)
    await push(me, upsert('mapleIdNames', { mapleId: M_ME, name: '본계정' }))
    const changed = await queriesOf(cursors)
    await pool.end()

    expect([four, changed]).toEqual([alone, alone + 1])
    expect(alone).toBeLessThanOrEqual(8)
  })

  // 받기가 도는 쓰기를 기다리지 않으면, 받기가 지나간 뒤에 더 작은 번호의 줄이 커밋돼 그 줄을 놓친다.
  it('받기는 그 주인의 쓰기가 끝난 뒤에 읽고, 그 쓰기의 줄을 싣는다', async () => {
    const pool = new Pool({ connectionString: TEST_DATABASE_URL })
    const holder = drizzle(pool, { schema })
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    let locked: () => void = () => undefined
    const lockTaken = new Promise<void>((resolve) => (locked = resolve))
    const [mapleId] = await db
      .select({ id: mapleIds.id })
      .from(mapleIds)
      .where(eq(mapleIds.hash, M_ME))
    const writing = holder.transaction(async (tx) => {
      await lockOwners(tx, [{ type: 'maple_id', hash: M_ME }], 'write')
      await tx.insert(mvpGradeHistory).values({ mapleId: mapleId.id, fromDate: '2026-11-20' })
      locked()
      await held
    })
    await lockTaken
    let done = false
    const reading = pull(me).then((response) => {
      done = true
      return response
    })
    await new Promise((resolve) => setTimeout(resolve, 300))
    const doneWhileWriting = done

    release()
    const [, response] = await Promise.all([writing, reading])
    await pool.end()

    expect(doneWhileWriting).toBe(false)
    expect(response.records.mvpGradeHistory?.map((row) => row.fromDate)).toEqual(['2026-11-20'])
  })

  // 기록은 메이플 ID 줄을 줄 id 로 가리켜 캐릭터와 같은 방식으로 맞춘다. 기기는 그 줄 id 를 몰라 해시로 올리고 해시로 받는다.
  it('메이플 ID 를 바로 가리키는 기록 표는 올린 해시로 찾은 메이플 ID 줄 id 로 적고, 받기의 응답에는 그 해시를 싣는다', async () => {
    await push(
      me,
      upsert('cashbookEntries', {
        id: randomUUID(),
        mapleId: M_ME,
        categoryId: ref.categoryId,
        date: '2026-11-20',
        recordedAt: '2026-11-20T03:00:00Z',
        items: [{ itemName: '품목', amountMeso: -1 }],
      }),
      upsert('inventoryItems', {
        id: randomUUID(),
        mapleId: M_ME,
        worldId: ref.worldId,
        itemId: ref.itemId,
        cashbookItemTypeId: ref.consumableTypeId,
        addedQuantity: 1,
      }),
      upsert('mvpGradeHistory', { id: randomUUID(), mapleId: M_ME, fromDate: '2026-11-20' }),
      upsert('mapleIdNames', { mapleId: M_ME, name: '본계정' }),
      upsert('sharedContentProgress', {
        mapleId: M_ME,
        contentId: ref.contentId,
        isRegistered: true,
        periodCode: 'W202647',
      }),
    )
    const [row] = await db.select({ id: mapleIds.id }).from(mapleIds).where(eq(mapleIds.hash, M_ME))

    const stored = [
      await db.select({ mapleId: schema.cashbookEntries.mapleId }).from(schema.cashbookEntries),
      await db.select({ mapleId: schema.inventoryItems.mapleId }).from(schema.inventoryItems),
      await db.select({ mapleId: mvpGradeHistory.mapleId }).from(mvpGradeHistory),
      await db.select({ mapleId: schema.mapleIdNames.mapleId }).from(schema.mapleIdNames),
      await db
        .select({ mapleId: schema.sharedContentProgress.mapleId })
        .from(schema.sharedContentProgress),
    ]
    const response = await pull(me)

    const tables = [
      'cashbookEntries',
      'inventoryItems',
      'mvpGradeHistory',
      'mapleIdNames',
      'sharedContentProgress',
    ] as const
    expect(stored.map((rows) => rows.map((r) => r.mapleId))).toEqual(tables.map(() => [row.id]))
    expect(tables.map((table) => response.records[table]?.map((r) => r.mapleId))).toEqual(
      tables.map(() => [M_ME]),
    )
  })

  // 같은 날의 기록은 기기가 저장한 시각 차례로 선다. 메모와 그 시각이 비면 다른 기기에서 같은 기록이 다르게 보인다.
  it('가계부 기록의 메모와 기기가 저장한 시각은 올린 값 그대로 받기의 응답에 실린다', async () => {
    const id = randomUUID()
    await push(
      me,
      upsert('cashbookEntries', {
        id,
        mapleId: M_ME,
        categoryId: ref.categoryId,
        date: '2026-11-20',
        memo: '파티원에게 나눔',
        recordedAt: '2026-11-20T03:04:05.678Z',
        items: [{ itemName: '품목', amountMeso: -1 }],
      }),
    )

    const response = await pull(me)

    const [entry] = response.records.cashbookEntries ?? []
    expect([
      entry?.id,
      entry?.memo,
      (entry?.recordedAt as Date | undefined)?.toISOString(),
    ]).toEqual([id, '파티원에게 나눔', '2026-11-20T03:04:05.678Z'])
  })

  it('사냥에서 얻은 코어는 올린 값 그대로 받기의 응답에 실리고, 코어가 없는 기록은 빈 배열이다', async () => {
    const record = (id: string, over: object) => ({
      id,
      mapleId: M_ME,
      categoryId: ref.categoryId,
      date: '2026-12-20',
      recordedAt: '2026-12-20T03:00:00Z',
      items: [{ itemName: '재획', amountMeso: 100 }],
      ...over,
    })
    const [withCores, without] = [randomUUID(), randomUUID()]
    const huntCores = [{ itemId: ref.itemId, quantity: 4, priceMeso: 12_000_000 }]
    await push(
      me,
      upsert('cashbookEntries', record(withCores, { huntCores })),
      upsert('cashbookEntries', record(without, {})),
    )

    const response = await pull(me)

    const coresOf = new Map(
      (response.records.cashbookEntries ?? []).map((row) => [row.id, row.huntCores]),
    )
    expect(coresOf).toEqual(
      new Map<unknown, unknown>([
        [withCores, huntCores],
        [without, []],
      ]),
    )
  })

  // 핸즈 사냥은 시간으로 메소를 다시 센다. 시간이 빠지면 앱이 그 기록을 계산기 전 기록으로 읽는다.
  it('핸즈 사냥의 시간은 올린 값 그대로 받기의 응답에 실리고, 시간 없이 올린 사냥 입력은 빈 값이다', async () => {
    const record = (id: string, huntInput: object) => ({
      id,
      mapleId: M_ME,
      categoryId: ref.categoryId,
      date: '2026-12-21',
      recordedAt: '2026-12-21T03:00:00Z',
      items: [{ itemName: '재획', amountMeso: 100 }],
      huntInput,
    })
    const [hands, typed] = [randomUUID(), randomUUID()]
    await push(
      me,
      upsert(
        'cashbookEntries',
        record(hands, { characterLevel: 299, mesoAcquisitionPercent: 149, handsHours: 2 }),
      ),
      upsert('cashbookEntries', record(typed, { typedMeso: 100 })),
    )

    const response = await pull(me)

    const hoursOf = new Map(
      (response.records.cashbookEntries ?? []).map((row) => [
        row.id,
        (row.huntInput as { handsHours: number | null }).handsHours,
      ]),
    )
    expect(hoursOf).toEqual(
      new Map<unknown, unknown>([
        [hands, 2],
        [typed, null],
      ]),
    )
  })

  // 사람의 기록이 가리키는 캐릭터는 여러 메이플 ID 의 것이라 메이플 ID 해시와 ocid 해시를 함께 싣는다.
  it('사람의 기록은 넥슨 계정 줄에서 읽고, 딸린 줄과 캐릭터를 해시로 싣는다', async () => {
    const appointmentId = randomUUID()
    const partyId = randomUUID()
    await push(
      me,
      upsert('parties', {
        id: partyId,
        alarmMinutesBefore: 10,
        bosses: [{ sortOrder: 0, bossDifficultyId: ref.hard, mapleId: M_ME, ocid: O_ME }],
      }),
      upsert('trackedCharacters', {
        mapleId: M_ME,
        ocid: O_ME,
        sortOrder: 0,
        isRepresentative: true,
      }),
      upsert('partyAppointments', {
        id: appointmentId,
        time: '21:00',
        durationMinutes: 60,
        scheduleType: 'once',
        date: '2026-11-20',
        partyId,
        bosses: [{ sortOrder: 0, bossDifficultyId: ref.hard, mapleId: M_ME, ocid: O_ME }],
      }),
    )

    const response = await pull(me)

    expect(response.records.parties).toEqual([
      expect.objectContaining({
        id: partyId,
        alarmMinutesBefore: 10,
        bosses: [{ sortOrder: 0, bossDifficultyId: ref.hard, mapleId: M_ME, ocid: O_ME }],
      }),
    ])
    expect(response.records.partyAppointments?.[0]?.partyId).toBe(partyId)
    expect(response.records.trackedCharacters?.map((row) => [row.mapleId, row.ocid])).toEqual([
      [M_ME, O_ME],
    ])
    const [appointment] = response.records.partyAppointments ?? []
    expect([appointment?.id, appointment?.bosses, appointment?.exceptions]).toEqual([
      appointmentId,
      [{ sortOrder: 0, bossDifficultyId: ref.hard, mapleId: M_ME, ocid: O_ME }],
      [],
    ])
    expect(await db.select().from(bossProfitEntries)).toEqual([])
  })
  // 서버가 처치한 수익 건으로 드롭을 모으면 그 드롭을 올린 기기도 다른 기기도 받기로 그 결과를 받는다. 번호가 오르지 않으면 이미 받은
  // 기기는 옛 수익 건에 드롭을 둔 채 남는다.
  it('처치한 수익 건으로 옮기고 바꾸고 지운 드롭과 비운 수익 건은 변경 번호가 올라 받기에 다시 온다', async () => {
    const t = await insertClearedDropTables(db)
    const entry = (bossDifficultyId: string, cleared: boolean) => ({
      id: randomUUID(),
      mapleId: M_ME,
      ocid: O_ME,
      bossDifficultyId,
      periodCode: 'W202647',
      worldId: null,
      crystalPriceMeso: cleared ? 300 : null,
      crystalReceivedMeso: cleared ? 150 : null,
      splitType: cleared ? 'even' : null,
      partySize: cleared ? 1 : null,
      splitFeeFollowsMvpGrade: !cleared,
      clearedDate: cleared ? '2026-11-20' : null,
      clearRecordedBy: cleared ? 'auto' : null,
    })
    const drop = (profitEntryId: string, key: string) => ({
      id: randomUUID(),
      profitEntryId,
      itemId: t.item[key],
      category: 'consumable',
      priceStatus: 'pending',
      saleFeeFollowsMvpGrade: false,
      splitFeeFollowsMvpGrade: false,
    })
    const normal = entry(t.bellona.normal, false)
    const whetstone = drop(normal.id, 'life_whetstone')
    const ring = drop(normal.id, 'ultimatum_ring_lv4')
    await push(
      me,
      upsert('bossProfitEntries', normal),
      upsert('bossDrops', whetstone),
      upsert('bossDrops', ring),
    )
    const before = await pull(me)
    const hard = entry(t.bellona.hard, true)
    await push(me, upsert('bossProfitEntries', hard))

    const after = await pull(me, { mapleIds: { [M_ME]: before.cursors.mapleIds[M_ME] ?? 0 } })

    const sorted = (rows: unknown[][]) =>
      rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    expect(
      sorted(
        (after.records.bossDrops ?? []).map((row) => [
          row.id,
          row.profitEntryId,
          row.itemId,
          row.deletedAt !== null,
        ]),
      ),
    ).toEqual(
      sorted([
        [whetstone.id, hard.id, t.item.life_whetstone_from_box, false],
        [ring.id, normal.id, t.item.ultimatum_ring_lv4, true],
      ]),
    )
    expect(
      sorted(
        (after.records.bossProfitEntries ?? []).map((row) => [row.id, row.deletedAt !== null]),
      ),
    ).toEqual(
      sorted([
        [hard.id, false],
        [normal.id, true],
      ]),
    )
  })
})
