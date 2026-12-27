import type { ConfigService } from '@nestjs/config'
import type { Pool } from 'pg'

import type { Env } from '../../config/env.schema'
import { SyncRunSlots } from '../sync/sync-run-slots'
import type { ServerLoadService } from './server-load.service'
import { WaitingRoomService } from './waiting-room.service'

// 두 상한의 합이 연결 풀보다 작아, 몰려도 연결을 기다리는 요청은 거의 생기지 않는다. 서버 안의 줄을 보지 않으면 줄이 서도 계속 들인다.
describe('WaitingRoomService', () => {
  const VALUES: Partial<Env> = {
    WAITING_ROOM_ADMIT_PER_S: 1,
    WAITING_ROOM_BURST: 1,
    WAITING_ROOM_POLL_S: 3,
    WAITING_ROOM_REMEMBER_S: 1800,
    WAITING_ROOM_BUSY_LOOP_DELAY_MS: 100,
    SYNC_PUSH_PULL_MAX_RUNS: 1,
  }
  const config = { get: (key: keyof Env) => VALUES[key] } as unknown as ConfigService<Env, true>

  beforeEach(() => jest.useFakeTimers({ now: 0 }))
  afterEach(() => jest.useRealTimers())

  /** 들일 수 있는 수를 다 쓰고 번호 하나를 세운 대기실 */
  function roomWithTicket(
    pool: { waitingCount: number },
    syncRuns: SyncRunSlots,
    load: { loopDelayMs: number } = { loopDelayMs: 0 },
  ): { room: WaitingRoomService; ticket: string } {
    const room = new WaitingRoomService(
      config,
      pool as unknown as Pool,
      syncRuns,
      load as ServerLoadService,
    )
    room.ask(null)
    const answer = room.ask(null)
    if (answer.open) throw new Error('번호를 받지 못함')
    return { room, ticket: answer.ticket }
  }

  it('DB 연결을 기다리는 요청이 있는 동안은 앞 번호를 들이지 않고, 없어지면 들인다', () => {
    const pool = { waitingCount: 1 }
    const { room, ticket } = roomWithTicket(pool, new SyncRunSlots(config))

    jest.setSystemTime(3000)
    const whileBusy = room.ask(ticket).open
    pool.waitingCount = 0
    jest.setSystemTime(6000)

    expect([whileBusy, room.ask(ticket).open]).toEqual([false, true])
  })

  it('올리기 · 받기가 서버 안에서 자리를 기다리는 동안은 앞 번호를 들이지 않고, 없어지면 들인다', async () => {
    const syncRuns = new SyncRunSlots(config)
    const { room, ticket } = roomWithTicket({ waitingCount: 0 }, syncRuns)
    const held = syncRuns.tryAcquire()
    const queued = syncRuns.acquire(10_000)

    jest.setSystemTime(3000)
    const whileBusy = room.ask(ticket).open
    held?.()
    ;(await queued)?.()
    jest.setSystemTime(6000)

    expect([whileBusy, room.ask(ticket).open]).toEqual([false, true])
  })

  // 2026-12-26 의 몰림에서는 DB 쪽의 두 줄이 비어 있는데 Node 가 밀렸다. 대기실은 서버가 바쁜 줄 모르고 정한 속도로 계속 들였다.
  it('이벤트 루프 지연이 기준값을 넘는 동안은 앞 번호를 들이지 않고, 기준값 아래로 내려가면 들인다', () => {
    const load = { loopDelayMs: 101 }
    const { room, ticket } = roomWithTicket({ waitingCount: 0 }, new SyncRunSlots(config), load)

    jest.setSystemTime(3000)
    const whileBusy = room.ask(ticket).open
    load.loopDelayMs = 100
    jest.setSystemTime(6000)

    expect([whileBusy, room.ask(ticket).open]).toEqual([false, true])
  })
})
