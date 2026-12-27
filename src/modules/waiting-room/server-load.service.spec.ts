import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import type { Pool } from 'pg'

import type { Env } from '../../config/env.schema'
import { SyncRunSlots } from '../sync/sync-run-slots'
import { ServerLoadService } from './server-load.service'

describe('ServerLoadService', () => {
  const config = {
    get: () => 2,
  } as unknown as ConfigService<Env, true>

  afterEach(() => jest.restoreAllMocks())

  // 이 줄이 없으면 몰린 순간에 서버가 얼마나 밀렸는지를 지난 뒤에 요청 로그의 응답 시간으로 미루어 짐작해야 한다.
  it('보고는 이벤트 루프 지연 · 쓴 CPU · DB 연결 · 올리기 받기의 자리 · 메모리를 한 줄로 적는다', () => {
    const logged = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined)
    const syncRuns = new SyncRunSlots(config)
    syncRuns.tryAcquire()
    const pool = { totalCount: 4, idleCount: 3, waitingCount: 1 }
    const load = new ServerLoadService(pool as unknown as Pool, syncRuns)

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
    })
    for (const key of ['loopDelayMeanMs', 'loopDelayMaxMs', 'cpuPercent', 'rssMb', 'heapUsedMb']) {
      expect(typeof fields[key]).toBe('number')
      expect(Number.isFinite(fields[key])).toBe(true)
    }
  })
})
