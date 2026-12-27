import { get } from 'node:http'

import { Controller, Get, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import { Pool } from 'pg'

import type { Env } from '../config/env.schema'
import { createPool, DatabaseModule } from './database.module'
import { describeDb, TEST_DATABASE_URL } from './test-db'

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

@Controller()
class SlowQueryController {
  constructor(private readonly pool: Pool) {}

  @Get('slow-query')
  async slowQuery(): Promise<{ one: number }> {
    await new Promise((resolve) => setTimeout(resolve, 200))
    const result = await this.pool.query<{ one: number }>('select 1 as one')
    return result.rows[0]
  }
}

describeDb('DatabaseModule', () => {
  // 풀을 먼저 닫으면 서버를 내릴 때 처리 중이던 요청의 질의가 실패해 500 으로 끝난다.
  it('서버를 내릴 때 처리 중이던 요청이 끝난 뒤에 풀을 닫는다', async () => {
    const config = { get: (key: string) => (key === 'DATABASE_URL' ? TEST_DATABASE_URL : 2) }
    const moduleRef = await Test.createTestingModule({
      imports: [DatabaseModule],
      controllers: [SlowQueryController],
    })
      .useMocker((token) => (token === ConfigService ? config : undefined))
      .compile()
    const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.listen({ port: 0, host: '127.0.0.1' })
    const url = await app.getUrl()

    // 연결을 다시 쓰지 않는 요청이다. 쉬는 연결이 남으면 닫기가 그 연결이 끊길 때까지 끝나지 않는다.
    const answer = new Promise<[number | undefined, string]>((resolve, reject) => {
      get(`${url}/slow-query`, { agent: false }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => (body += chunk))
        res.on('end', () => resolve([res.statusCode, body]))
      }).on('error', reject)
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    await app.close()

    expect(await answer).toEqual([200, '{"one":1}'])
  })
})
