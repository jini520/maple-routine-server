import { randomUUID } from 'node:crypto'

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
