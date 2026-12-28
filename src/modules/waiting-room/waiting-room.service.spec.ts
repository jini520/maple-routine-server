import type { ConfigService } from '@nestjs/config'

import type { Env } from '../../config/env.schema'
import type { ServerLoadService } from './server-load.service'
import { WaitingRoomService } from './waiting-room.service'

describe('WaitingRoomService', () => {
  const VALUES: Partial<Env> = {
    WAITING_ROOM_ADMIT_PER_S: 1,
    WAITING_ROOM_BURST: 1,
    WAITING_ROOM_POLL_S: 3,
    WAITING_ROOM_REMEMBER_S: 1800,
  }
  const config = { get: (key: keyof Env) => VALUES[key] } as unknown as ConfigService<Env, true>

  beforeEach(() => jest.useFakeTimers({ now: 0 }))
  afterEach(() => jest.useRealTimers())

  // 바쁜지를 보지 않으면 서버가 밀리는 동안에도 정한 속도로 계속 들인다.
  it('서버가 바쁜 동안은 앞 번호를 들이지 않고, 바쁘지 않게 되면 들인다', () => {
    const load = { busy: true }
    const room = new WaitingRoomService(config, load as ServerLoadService)
    room.ask(null)
    const answer = room.ask(null)
    if (answer.open) throw new Error('번호를 받지 못함')

    jest.setSystemTime(3000)
    const whileBusy = room.ask(answer.ticket).open
    load.busy = false
    jest.setSystemTime(6000)

    expect([whileBusy, room.ask(answer.ticket).open]).toEqual([false, true])
  })
})
