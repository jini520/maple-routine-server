import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import type { Pool } from 'pg'

import { LoopDelay } from '../../common/loop-delay'
import type { Env } from '../../config/env.schema'
import { ManualSaveSlots } from '../manual-save/manual-save-slots'
import { SyncRunSlots } from '../sync/sync-run-slots'
import { ServerLoadService } from './server-load.service'

describe('ServerLoadService', () => {
  const VALUES: Partial<Env> = {
    WAITING_ROOM_BUSY_LOOP_DELAY_MS: 100,
    SYNC_PUSH_PULL_MAX_RUNS: 1,
    MANUAL_SAVE_MAX_RUNS: 2,
  }
  const config = { get: (key: keyof Env) => VALUES[key] } as unknown as ConfigService<Env, true>

  afterEach(() => jest.restoreAllMocks())

  // 이 줄이 없으면 몰린 순간에 서버가 얼마나 밀렸는지를 지난 뒤에 요청 로그의 응답 시간으로 미루어 짐작해야 한다.
  it('보고는 이벤트 루프 지연 · 쓴 CPU · DB 연결 · 올리기 받기와 저장의 자리 · 메모리를 한 줄로 적는다', () => {
    const logged = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const syncRuns = new SyncRunSlots(config)
    syncRuns.tryAcquire()
    const saves = new ManualSaveSlots(config)
    saves.tryAcquire()
    saves.tryAcquire()
    void saves.acquire(10)
    const pool = { totalCount: 4, idleCount: 3, waitingCount: 1 }
    const load = new ServerLoadService(config, pool as unknown as Pool, syncRuns, saves)

    load.report()

    expect(logged).toHaveBeenCalledTimes(1)
    const [fields, message] = logged.mock.calls[0] as [Record<string, number>, string]
    expect(message).toBe('서버 상태')
    expect(fields).toMatchObject({
      dbConnections: 4,
      dbIdle: 3,
      dbWaiting: 1,
      syncActive: 1,
      syncWaiting: 0,
      saveActive: 2,
      saveWaiting: 1,
    })
    for (const key of ['loopDelayMeanMs', 'loopDelayMaxMs', 'cpuPercent', 'rssMb', 'heapUsedMb']) {
      expect(typeof fields[key]).toBe('number')
      expect(Number.isFinite(fields[key])).toBe(true)
    }
  })

  // 세 상한의 합이 연결 풀보다 작아, 몰려도 연결을 기다리는 요청은 거의 생기지 않는다. 서버 안의 줄을 보지 않으면 줄이 서도 바쁜 줄 모른다.
  it('DB 연결을 기다리는 요청이 있거나 올리기 · 받기가 자리를 기다리는 동안 바쁘다', async () => {
    const pool = { waitingCount: 1 }
    const syncRuns = new SyncRunSlots(config)
    const load = new ServerLoadService(
      config,
      pool as unknown as Pool,
      syncRuns,
      new ManualSaveSlots(config),
    )

    const whileDbWaits = load.busy
    pool.waitingCount = 0
    const quiet = load.busy
    const held = syncRuns.tryAcquire()
    const queued = syncRuns.acquire(10_000)
    const whileSyncWaits = load.busy
    held?.()
    ;(await queued)?.()

    expect([whileDbWaits, quiet, whileSyncWaits, load.busy]).toEqual([true, false, true, false])
  })

  // DB 쪽의 두 줄은 Node 가 밀려도 비어 있다.
  it('가장 최근 1초의 이벤트 루프 평균 지연이 기준값을 넘는 동안 바쁘다', () => {
    const delay = jest.spyOn(LoopDelay.prototype, 'lastSecondMeanMs', 'get').mockReturnValue(101)
    const load = new ServerLoadService(
      config,
      { waitingCount: 0 } as unknown as Pool,
      new SyncRunSlots(config),
      new ManualSaveSlots(config),
    )

    const over = load.busy
    delay.mockReturnValue(100)

    expect([over, load.busy]).toEqual([true, false])
  })
})
