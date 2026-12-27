import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'

import type { Env } from '../config/env.schema'
import { createPool } from './database.module'

describe('createPool', () => {
  const config = {
    get: (key: string) => (key === 'DATABASE_URL' ? 'postgres://test:test@127.0.0.1:1/none' : 10),
  } as unknown as ConfigService<Env, true>

  afterEach(() => jest.restoreAllMocks())

  // pg 의 기본값은 10초다. 요청이 겹칠 때만 쓰는 둘째 · 셋째 연결이 10초를 넘겨 닫혔다가 다음에 겹칠 때 다시 맺혔다.
  it('쉬는 연결을 10분 뒤에 닫는다', async () => {
    const pool = createPool(config)

    expect(pool.options.idleTimeoutMillis).toBe(600_000)
    await pool.end()
  })

  // 쉬는 연결이 끊기면(DB 를 다시 켤 때) 풀이 error 를 낸다. 받는 곳이 없으면 Node 가 처리되지 않은 에러로 서버를 끝낸다.
  it('풀이 error 를 내도 던지지 않고 로그에 적는다', async () => {
    const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const pool = createPool(config)

    expect(() => pool.emit('error', new Error('terminating connection'))).not.toThrow()
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('terminating connection'))
    await pool.end()
  })
})
