import { randomUUID } from 'node:crypto'

import type { ConfigService } from '@nestjs/config'

import { sha256Hex } from '../../common/hash'
import type { Env } from '../../config/env.schema'
import { describeDb, insertNexonAccount, openTestDb, type TestDb } from '../../database/test-db'
import type { IdentityContext } from '../identity/identity.guard'
import { DeletedRowsRepository } from '../sync/deleted-rows.repository'
import { type PullResponse, SyncPullRepository } from '../sync/pull.repository'
import { SyncPushRepository } from '../sync/push.repository'
import { OwnerWrites, ownerWrites } from '../users/owner-writes'
import type { ServerLoadService } from '../waiting-room/server-load.service'
import { SyncChangedService } from './sync-changed.service'

const M_ME = sha256Hex('m-me')
const M_OTHER = sha256Hex('m-other')

describeDb('바뀐 것이 있나', () => {
  const config = { get: () => 10 } as unknown as ConfigService<Env, true>
  const load = { busy: false } as ServerLoadService
  let db: TestDb
  let close: () => Promise<void>
  let truncate: () => Promise<void>
  let pulls: SyncPullRepository
  let pushes: SyncPushRepository
  let me: IdentityContext
  let other: IdentityContext

  const pull = (identity: IdentityContext, cursors?: PullResponse['cursors']) =>
    pulls.pull(identity, { cursors: cursors ?? { mapleIds: {} } })
  /** 내 메이플 ID 의 강화 합계 한 줄을 올린다 */
  const pushMine = async () => {
    const results = await pushes.push(me, [
      {
        table: 'enhancementTotals',
        action: 'upsert',
        row: {
          id: randomUUID(),
          mapleId: M_ME,
          ocid: sha256Hex('o-me'),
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
        },
      },
    ])
    if (results.some((result) => !result.ok)) throw new Error(JSON.stringify(results))
  }

  beforeAll(async () => {
    ;({ db, close, truncate } = await openTestDb())
    pulls = new SyncPullRepository(db, new DeletedRowsRepository(db))
    pushes = new SyncPushRepository(db)
  })
  beforeEach(async () => {
    await truncate()
    const mine = await insertNexonAccount(db, [M_ME])
    const theirs = await insertNexonAccount(db, [M_OTHER])
    me = { userId: mine.userId, source: 'login', nexonAccountId: mine.nexonAccountId }
    other = { userId: theirs.userId, source: 'login', nexonAccountId: theirs.nexonAccountId }
  })
  afterAll(() => close())

  // 남의 쓰기까지 바뀐 것으로 답하면 기록 화면을 연 기기가 모두 10초마다 받는다. 받은 뒤에도 바뀐 것으로 답하면 받기가 끝나지 않는다.
  it('올린 주인을 앞서 받은 번호로 물으면 바뀐 것이고, 다른 사람의 번호와 그 뒤에 받은 번호로 물으면 아니다', async () => {
    const service = new SyncChangedService(config, db, load, ownerWrites)
    await service.onModuleInit()
    const mine = (await pull(me)).cursors
    const theirs = (await pull(other)).cursors

    await pushMine()
    const afterPush = [service.ask(mine).changed, service.ask(theirs).changed]
    const pulled = (await pull(me, mine)).cursors

    expect([...afterPush, service.ask(pulled).changed]).toEqual([true, false, false])
  })

  // 다시 띄우면 장부가 빈다. 띄우기 전의 쓰기를 못 받은 기기를 놓치면 그 기기는 다음 쓰기까지 받지 않는다.
  it('다시 띄운 뒤에는 띄우기 전의 쓰기를 못 받은 기기에만 바뀐 것으로 답한다', async () => {
    const before = (await pull(me)).cursors
    await pushMine()
    const after = (await pull(me, before)).cursors
    const restarted = new SyncChangedService(config, db, load, new OwnerWrites())
    await restarted.onModuleInit()

    expect([restarted.ask(before).changed, restarted.ask(after).changed]).toEqual([true, false])
  })
})
