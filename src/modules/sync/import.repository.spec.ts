import { randomUUID } from 'node:crypto'

import { Logger } from '@nestjs/common'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import { sha256Hex } from '../../common/hash'
import { enhancementSettledDays, enhancementTotals, rememberedLevels } from '../../database/schema'
import * as schema from '../../database/schema'
import {
  describeDb,
  insertAsset,
  insertNexonAccount,
  insertRecordReferences,
  openTestDb,
  TEST_DATABASE_URL,
  type TestDb,
} from '../../database/test-db'
import type { IdentityContext } from '../identity/identity.guard'
import { lockOwners } from '../users/owner-locks'
import { SyncImportRepository } from './import.repository'
import { SyncPushRepository } from './push.repository'
import type { SyncImportTable } from './sync.dto'

const M_ME = sha256Hex('m-me')
const M_OTHER = sha256Hex('m-other')
const O_ME = sha256Hex('o-me')
const O_ALT = sha256Hex('o-alt')

describeDb('SyncImportRepository', () => {
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let repo: SyncImportRepository
  let pushes: SyncPushRepository
  let symbolId: string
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
  const level = (over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    mapleId: M_ME,
    ocid: O_ME,
    type: 'symbol',
    targetId: symbolId,
    level: 5,
    ...over,
  })
  const day = (over: Record<string, unknown> = {}) => ({
    mapleId: M_ME,
    apiType: 'cube',
    historyDate: '2026-10-20',
    ...over,
  })
  const importRows = (identity: IdentityContext, table: SyncImportTable, ...rows: object[]) =>
    repo.import(identity, table, rows)
  const codes = (results: { ok: boolean; code?: string | null }[]) =>
    results.map((r) => (r.ok ? 'ok' : r.code))
  const seqOf = async (table: string, id: string) =>
    Number(
      (
        await db.execute<{ change_seq: string }>(
          sql`SELECT change_seq FROM ${sql.identifier(table)} WHERE id = ${id}`,
        )
      ).rows[0]?.change_seq,
    )

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    repo = new SyncImportRepository(db)
    pushes = new SyncPushRepository(db)
  })
  beforeEach(async () => {
    await truncate()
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
        key: 'vanishing_journey',
        groupId: group.id,
        name: '소멸의 여로',
        requiredLevel: 200,
        iconAssetId: await insertAsset(db, 'items/vanishing_journey.png'),
        sortOrder: 0,
      })
      .returning({ id: schema.symbols.id })
    symbolId = symbol.id
    const mine = await insertNexonAccount(db, [M_ME])
    const theirs = await insertNexonAccount(db, [M_OTHER])
    me = { userId: mine.userId, source: 'login', nexonAccountId: mine.nexonAccountId }
    other = { userId: theirs.userId, source: 'login', nexonAccountId: theirs.nexonAccountId }
  })
  afterAll(() => close())

  // 처음 올리기의 대부분이 이 세 표다. 넣은 줄은 다른 기기의 받기에 실리도록 줄마다 변경 번호를 받아야 한다.
  it('세 표의 줄을 넣고 줄마다 변경 번호를 주며, 결과는 보낸 차례로 기록 id 와 서버 줄의 id 를 싣는다', async () => {
    const totals = [total(), total({ historyDate: '2026-10-21' })]
    const levels = [level()]

    const totalResults = await importRows(me, 'enhancementTotals', ...totals)
    const levelResults = await importRows(me, 'rememberedLevels', ...levels)
    const dayResults = await importRows(
      me,
      'enhancementSettledDays',
      day(),
      day({ historyDate: '2026-10-21' }),
    )

    expect(totalResults).toEqual(totals.map((t) => ({ recordId: t.id, ok: true, id: t.id })))
    expect(levelResults).toEqual([{ recordId: levels[0].id, ok: true, id: levels[0].id }])
    const days = await db.select().from(enhancementSettledDays)
    expect(dayResults.map((r) => (r.ok ? r.id : null)).sort()).toEqual(days.map((d) => d.id).sort())
    const seqs = [
      ...(await db.select().from(enhancementTotals)),
      ...(await db.select().from(rememberedLevels)),
      ...days,
    ].map((r) => r.changeSeq)
    expect(seqs).toHaveLength(5)
    expect(new Set(seqs).size).toBe(5)
  })

  // 1.1.0 출시 날 올리기로 받은 줄의 83% 가 보스 수익 건이었다. 한 건씩 적으면 처음 동기화가 수 분씩 걸려 이 경로로도 받는다.
  it('보스 수익 건을 받아 보스 줄을 난이도에서 채우고, 같은 기준의 줄은 올리기처럼 내용이 같으면 그 줄의 id 로 받고 다르면 duplicate_record 다', async () => {
    const ref = await insertRecordReferences(db)
    const entry = (over: Record<string, unknown> = {}) => ({
      id: randomUUID(),
      mapleId: M_ME,
      ocid: O_ME,
      bossDifficultyId: ref.hard,
      periodCode: 'W202647',
      worldId: ref.worldId,
      crystalPriceMeso: 300,
      crystalReceivedMeso: 150,
      splitType: 'even',
      partySize: 2,
      splitShareMillipercent: null,
      splitFeePercent: null,
      splitFeeFollowsMvpGrade: false,
      clearedDate: '2026-11-20',
      clearRecordedBy: 'auto',
      ...over,
    })
    const first = entry()
    const next = entry({ periodCode: 'W202648' })

    const results = await importRows(
      me,
      'bossProfitEntries',
      first,
      next,
      { ...first, id: randomUUID() },
      { ...first, id: randomUUID(), crystalReceivedMeso: 1 },
    )

    expect(results.map((r) => (r.ok ? r.id : r.code))).toEqual([
      first.id,
      next.id,
      first.id,
      'duplicate_record',
    ])
    const rows = await db.select().from(schema.bossProfitEntries)
    expect(rows.map((r) => [r.id, r.bossId]).sort()).toEqual(
      [
        [first.id, ref.bossId],
        [next.id, ref.bossId],
      ].sort(),
    )
    expect(new Set(rows.map((r) => r.changeSeq)).size).toBe(2)
  })

  // 한 줄 때문에 요청 전체를 거절하면 앱이 같은 요청을 다시 보내기만 해 처음 동기화가 끝나지 않는다.
  it('모양이 틀린 줄 · 남의 메이플 ID · 표에 없는 월드 · 종류와 다른 대상은 그 줄만 올리기와 같은 코드로 거절하고 나머지는 넣는다', async () => {
    const kept = [total(), total({ historyDate: '2026-10-23' })]

    const totalResults = await importRows(
      me,
      'enhancementTotals',
      kept[0],
      total({ historyDate: '2026-10-21', attemptCount: 0 }),
      total({ historyDate: '2026-10-22', mapleId: M_OTHER }),
      total({ historyDate: '2026-10-24', worldId: randomUUID() }),
      kept[1],
    )
    const levelResults = await importRows(me, 'rememberedLevels', level(), level({ type: 'hexa' }))
    const dayResults = await importRows(
      me,
      'enhancementSettledDays',
      day({ mapleId: M_OTHER }),
      day(),
    )

    expect(codes(totalResults)).toEqual(['ok', null, 'maple_id_not_registered', null, 'ok'])
    expect(codes(levelResults)).toEqual(['ok', null])
    expect(codes(dayResults)).toEqual(['maple_id_not_registered', 'ok'])
    expect((await db.select().from(enhancementTotals)).map((r) => r.id).sort()).toEqual(
      kept.map((t) => t.id).sort(),
    )
    expect((await db.select().from(enhancementSettledDays)).map((r) => r.nexonAccountId)).toEqual([
      me.nexonAccountId,
    ])
  })

  // 처음 올리기는 요청마다 표가 하나라, 거절한 줄은 모두 그 표의 거절이다.
  it('거절한 줄을 요청의 표 이름으로 묶어 로그 한 줄에 남긴다', async () => {
    const logged = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    try {
      await importRows(
        me,
        'enhancementTotals',
        total(),
        total({ historyDate: '2026-10-22', mapleId: M_OTHER }),
        total({ historyDate: '2026-10-23', mapleId: M_OTHER }),
      )

      expect(logged.mock.calls).toEqual([
        [
          {
            rejected: [
              {
                table: 'enhancementTotals',
                code: 'maple_id_not_registered',
                reason: '이 신원의 메이플 ID 가 아니다',
                count: 2,
              },
            ],
          },
          '처음 올리기 거절',
        ],
      ])
    } finally {
      logged.mockRestore()
    }
  })

  // 처음 동기화는 받기를 먼저 끝내 그때 서버에 있던 줄은 이미 기기의 줄이다. 그 뒤 다른 기기가 먼저 넣은 줄은 먼저 올린 쪽이 남고,
  // 같은 동기화의 마지막 받기가 그 값을 기기에 넣는다. 덮으면 번호가 올라 모든 기기가 같은 줄을 다시 받는다.
  it('유일 기준이 같은 살아 있는 줄은 내용이 달라도 덮지 않고 그 줄의 id 로 받는다', async () => {
    const first = total()
    const firstLevel = level()
    await importRows(me, 'enhancementTotals', first)
    await importRows(me, 'rememberedLevels', firstLevel)
    await importRows(me, 'enhancementSettledDays', day())
    const before = {
      total: await seqOf('enhancement_totals', first.id),
      level: await seqOf('remembered_levels', firstLevel.id),
    }
    const [settled] = await db.select().from(enhancementSettledDays)

    const [totalResult] = await importRows(me, 'enhancementTotals', total({ attemptCount: 5 }))
    const [levelResult] = await importRows(me, 'rememberedLevels', level({ level: 9 }))
    const [dayResult] = await importRows(me, 'enhancementSettledDays', day())

    expect([totalResult, levelResult, dayResult].map((r) => r?.ok && r.id)).toEqual([
      first.id,
      firstLevel.id,
      settled.id,
    ])
    const [kept] = await db.select().from(enhancementTotals)
    const [keptLevel] = await db.select().from(rememberedLevels)
    const [keptDay] = await db.select().from(enhancementSettledDays)
    expect([kept?.attemptCount, keptLevel?.level]).toEqual([2, 5])
    expect([kept?.changeSeq, keptLevel?.changeSeq, keptDay?.changeSeq]).toEqual([
      before.total,
      before.level,
      settled.changeSeq,
    ])
  })

  // 표의 유일 기준은 지운 줄도 쥔다. 데이터 삭제 뒤 넥슨에서 다시 받은 합계와 날이 새 id 로 와도 받아야 한다.
  it('같은 유일 기준의 지운 줄만 있으면 받은 값으로 되살리고 그 줄의 id 를 돌려준다', async () => {
    const first = total()
    await importRows(me, 'enhancementTotals', first)
    await importRows(me, 'enhancementSettledDays', day())
    const [settled] = await db.select().from(enhancementSettledDays)
    await db.update(enhancementTotals).set({ deletedAt: new Date() })
    await db.update(enhancementSettledDays).set({ deletedAt: new Date() })

    const [totalResult] = await importRows(me, 'enhancementTotals', total({ attemptCount: 5 }))
    const [dayResult] = await importRows(me, 'enhancementSettledDays', day())

    expect([totalResult, dayResult].map((r) => r?.ok && r.id)).toEqual([first.id, settled.id])
    const [revived] = await db.select().from(enhancementTotals)
    const [revivedDay] = await db.select().from(enhancementSettledDays)
    expect([revived?.attemptCount, revived?.deletedAt, revivedDay?.deletedAt]).toEqual([
      5,
      null,
      null,
    ])
    expect(revivedDay.changeSeq).toBeGreaterThan(settled.changeSeq)
  })

  // 끊긴 처음 동기화는 같은 줄을 다시 보낸다. 그 사이 기기에서 고친 값이면 올리기처럼 나중에 온 값이 남아야 한다.
  it('같은 id 의 줄이 있으면 올리기처럼 나중에 온 값으로 덮고, 지운 줄이면 record_deleted, 남의 줄이면 코드 없이 거절한다', async () => {
    const mine = total()
    const gone = total({ historyDate: '2026-10-21' })
    const theirs = total({ mapleId: M_OTHER, ocid: O_ALT, historyDate: '2026-10-22' })
    await importRows(me, 'enhancementTotals', mine, gone)
    await importRows(other, 'enhancementTotals', theirs)
    await pushes.push(me, [{ table: 'enhancementTotals', action: 'delete', row: { id: gone.id } }])

    const results = await importRows(
      me,
      'enhancementTotals',
      { ...mine, attemptCount: 7 },
      { ...gone, attemptCount: 7 },
      { ...theirs, mapleId: M_ME, ocid: O_ME },
    )

    expect(codes(results)).toEqual(['ok', 'record_deleted', null])
    const rows = await db.select().from(enhancementTotals)
    const attempts = (id: string) => rows.find((r) => r.id === id)?.attemptCount
    expect([attempts(mine.id), attempts(gone.id), attempts(theirs.id)]).toEqual([7, 2, 2])
  })

  describe('답을 못 받아 다시 보낸 묶음', () => {
    const ROWS = 30
    const dayOf = (i: number) => `2026-10-${String(i + 1).padStart(2, '0')}`
    const tables = ['bossProfitEntries', 'enhancementTotals', 'rememberedLevels', 'cashbookEntries']
    let rowsOf: Record<string, Record<string, unknown>[]>

    /** 질의 수를 세며 한 번 올린다. */
    const countedImport = async (table: string, rows: object[]) => {
      const pool = new Pool({ connectionString: TEST_DATABASE_URL })
      let queries = 0
      const counted = new SyncImportRepository(
        drizzle(pool, { schema, logger: { logQuery: () => (queries += 1) } }),
      )
      const results = await counted.import(me, table as SyncImportTable, rows)
      await pool.end()
      return { results, queries }
    }
    /** 그 표와 가계부의 딸린 줄 전부. 다시 적으면 변경 번호나 딸린 줄 id 가 바뀐다. */
    const snapshot = async (table: string) => {
      const read = async (name: string) =>
        (
          await db.execute(
            sql`SELECT to_jsonb(t) AS row FROM ${sql.identifier(name)} t ORDER BY t.id`,
          )
        ).rows
      if (table !== 'cashbookEntries') {
        return read(table.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`))
      }
      const names = [
        '',
        '_items',
        '_hunt_inputs',
        '_exchange_inputs',
        '_fragment_uses',
        '_hunt_cores',
      ]
      return [
        await read('cashbook_entries'),
        ...(await Promise.all(names.slice(1).map((name) => read(`cashbook_entry${name}`)))),
        await read('cashbook_entry_transfer_inputs'),
      ]
    }

    beforeEach(async () => {
      const ref = await insertRecordReferences(db)
      const targets = await db
        .insert(schema.symbols)
        .values(
          await Promise.all(
            Array.from({ length: ROWS }, async (_, i) => ({
              key: `symbol_${i}`,
              groupId: (await db.select().from(schema.symbolGroups))[0].id,
              name: `심볼 ${i}`,
              requiredLevel: 200,
              iconAssetId: (await db.select().from(schema.symbols))[0].iconAssetId,
              sortOrder: i + 1,
            })),
          ),
        )
        .returning({ id: schema.symbols.id })
      const rewardTypes = await db
        .insert(schema.spendRewardTypes)
        .values((['exp', 'sol_erda'] as const).map((key, i) => ({ key, name: key, sortOrder: i })))
        .returning({ id: schema.spendRewardTypes.id })
      const times = <T>(make: (i: number) => T) => Array.from({ length: ROWS }, (_, i) => make(i))
      rowsOf = {
        bossProfitEntries: times((i) => ({
          id: randomUUID(),
          mapleId: M_ME,
          ocid: O_ME,
          bossDifficultyId: ref.hard,
          periodCode: `W2026${String(i + 1).padStart(2, '0')}`,
          worldId: ref.worldId,
          crystalPriceMeso: 300,
          crystalReceivedMeso: 150,
          splitType: 'even',
          partySize: 2,
          splitFeeFollowsMvpGrade: false,
          clearedDate: '2026-11-20',
          clearRecordedBy: 'auto',
        })),
        enhancementTotals: times((i) => total({ historyDate: dayOf(i), correctedCostMeso: 7 })),
        rememberedLevels: times((i) => level({ targetId: targets[i].id })),
        cashbookEntries: times((i) => ({
          id: randomUUID(),
          mapleId: M_ME,
          ocid: i % 2 === 0 ? O_ME : null,
          categoryId: ref.categoryId,
          worldId: ref.worldId,
          date: dayOf(i),
          memo: '메모',
          recordedAt: '2026-11-20T03:00:00.123Z',
          // 품목과 조각 사용은 차례 칸이 없어, 읽은 차례가 보낸 차례와 다를 수 있다.
          items: [
            { itemName: '재획', amountMeso: 9_000_000_000, saleFeePercent: 3 },
            ...rewardTypes.map(({ id }) => ({
              spendRewardTypeId: id,
              amountMeso: 100,
              usesStoredFragments: false,
            })),
          ],
          huntInput: { characterLevel: 260, usesWealthPotion: true, mesoAcquisitionPercent: 120 },
          exchangeInput: { soldMeso: 100 },
          transferInput: {
            transferMeso: 100,
            feePercent: 5,
            feeFollowsMvpGrade: false,
            receiverMapleId: M_ME,
            receiverOcid: O_ALT,
          },
          fragmentUses: [
            { fragmentSource: 'hunt', ocid: O_ALT, fragmentQuantity: 3 },
            { fragmentSource: 'hunt', ocid: O_ME, fragmentQuantity: 1 },
          ],
          huntCores: [
            { itemId: ref.otherItemId, quantity: 4 },
            { itemId: ref.itemId, quantity: 2, priceMeso: 0 },
          ],
        })),
      }
    })

    // 앱은 답을 처리하기 전에 꺼지면 같은 묶음을 다시 보낸다. 줄마다 올리기의 쓰기로 적으면 520줄이 시간 제한 10초를 넘고, 앱은 답을
    // 받지 못해 같은 묶음을 또 보내 처음 동기화가 끝나지 않는다(1.1.0 에서 실제로 막혔다).
    it.each(tables)(
      '%s: 값이 같은 줄은 다시 적지 않고 받은 것으로 답하며, 질의 수가 줄 수에 비례하지 않는다',
      async (table) => {
        const rows = rowsOf[table]
        const first = await countedImport(table, rows)
        expect(codes(first.results)).toEqual(rows.map(() => 'ok'))
        const before = await snapshot(table)

        const again = await countedImport(table, rows)

        expect(again.results).toEqual(
          rows.map((row) => ({ recordId: row.id, ok: true, id: row.id })),
        )
        expect(await snapshot(table)).toEqual(before)
        expect(again.queries).toBeLessThan(ROWS)
      },
    )

    it('그 사이 기기에서 고친 줄만 나중에 온 값으로 덮고 변경 번호를 올린다. 가계부는 딸린 줄만 고친 것도 본다', async () => {
      const [entries, records] = [rowsOf.bossProfitEntries, rowsOf.cashbookEntries]
      await importRows(me, 'bossProfitEntries', ...entries)
      await importRows(me, 'cashbookEntries', ...records)
      const seqs = async (table: string, rows: Record<string, unknown>[]) =>
        Promise.all(rows.map((row) => seqOf(table, row.id as string)))
      const before = [
        await seqs('boss_profit_entries', entries),
        await seqs('cashbook_entries', records),
      ]
      const [item] = records[3].items as object[]

      const results = [
        ...(await importRows(
          me,
          'bossProfitEntries',
          ...entries.map((row, i) => (i === 2 ? { ...row, crystalReceivedMeso: 1 } : row)),
        )),
        ...(await importRows(
          me,
          'cashbookEntries',
          ...records.map((row, i) => (i === 3 ? { ...row, items: [item] } : row)),
        )),
      ]

      expect(codes(results)).toEqual(results.map(() => 'ok'))
      const after = [
        await seqs('boss_profit_entries', entries),
        await seqs('cashbook_entries', records),
      ]
      const changedAt = after.map((list, t) =>
        list.flatMap((seq, i) => (seq === before[t][i] ? [] : [i])),
      )
      expect(changedAt).toEqual([[2], [3]])
      const items = await db.select().from(schema.cashbookEntryItems)
      expect(items.filter((row) => row.entryId === records[3].id)).toHaveLength(1)
    })
  })

  // 기기에도 같은 유일 기준이 있어 보통은 없다. 그래도 한 요청 안에 같은 줄이 두 번 오면 여러 줄 넣기가 실패해 요청 전체가 멈춘다.
  it('한 요청 안에 같은 굳은 날 · 같은 기록 id 가 두 번 와도 한 줄만 두고 둘 다 그 줄의 id 로 받는다', async () => {
    const same = total()

    const dayResults = await importRows(me, 'enhancementSettledDays', day(), day())
    const totalResults = await importRows(me, 'enhancementTotals', same, { ...same })

    const days = await db.select().from(enhancementSettledDays)
    expect(days).toHaveLength(1)
    expect(dayResults.map((r) => r.ok && r.id)).toEqual([days[0].id, days[0].id])
    expect(totalResults.map((r) => r.ok && r.id)).toEqual([same.id, same.id])
    expect(await db.select().from(enhancementTotals)).toHaveLength(1)
  })

  // 변경 번호는 서버 전체의 순번이다. 한 주인의 쓰기를 한 줄로 세워야 받기가 지나간 뒤에 더 작은 번호의 줄이 나타나지 않는다.
  it('같은 메이플 ID 의 다른 쓰기가 잠금을 쥔 동안은 적지 않고, 그 쓰기가 끝난 뒤 더 큰 변경 번호로 적는다', async () => {
    const first = total()
    await importRows(me, 'enhancementTotals', first)
    const pool = new Pool({ connectionString: TEST_DATABASE_URL })
    const holder = drizzle(pool, { schema })
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => (release = resolve))
    let locked: () => void = () => undefined
    const lockTaken = new Promise<void>((resolve) => (locked = resolve))
    const holding = holder.transaction(async (tx) => {
      await lockOwners(tx, [{ type: 'maple_id', hash: M_ME }], 'write')
      locked()
      await held
      await tx
        .update(enhancementTotals)
        .set({ attemptCount: 9 })
        .where(eq(enhancementTotals.id, first.id))
    })
    await lockTaken
    const second = total({ historyDate: '2026-10-21' })
    let written = false
    const waiting = importRows(me, 'enhancementTotals', second).then(() => (written = true))
    await new Promise((resolve) => setTimeout(resolve, 300))
    const writtenWhileHeld = written

    release()
    await Promise.all([holding, waiting])
    await pool.end()

    expect(writtenWhileHeld).toBe(false)
    expect(await seqOf('enhancement_totals', second.id)).toBeGreaterThan(
      await seqOf('enhancement_totals', first.id),
    )
  })
})
