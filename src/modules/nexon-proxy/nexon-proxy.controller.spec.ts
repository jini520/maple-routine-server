import { ConfigService } from '@nestjs/config'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { NexonOpenApiClient } from '../../clients/nexon-open-api.client'
import type { Env } from '../../config/env.schema'
import { SessionGuard } from '../auth/session.guard'
import { SessionsRepository } from '../auth/sessions.repository'
import { NexonProxyController } from './nexon-proxy.controller'
import { NexonProxyService } from './nexon-proxy.service'

const OCID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const BASIC = `/maplestory/v1/character/basic?ocid=${OCID}`
const ENV: Partial<Env> = { NEXON_PROXY_RPS: 400 }

describe('NexonProxyController', () => {
  let app: NestFastifyApplication
  const sessions = { findByHash: jest.fn(), touch: jest.fn() }
  const nexon = { enabled: true, forward: jest.fn() }
  const bearer = { authorization: 'Bearer SESSION' }

  const post = (payload: unknown, headers: Record<string, string> = bearer) =>
    app.inject({ method: 'POST', url: '/v1/nexon/request', headers, payload: payload as object })

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [NexonProxyController],
      providers: [
        NexonProxyService,
        SessionGuard,
        { provide: ConfigService, useValue: { get: (key: keyof Env) => ENV[key] } },
        { provide: SessionsRepository, useValue: sessions },
        { provide: NexonOpenApiClient, useValue: nexon },
      ],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterAll(() => app.close())
  beforeEach(() => {
    sessions.findByHash.mockReset()
    sessions.findByHash.mockResolvedValue({ id: 'sid', userId: 'uid', platform: 'web' })
    sessions.touch.mockReset()
    nexon.enabled = true
    nexon.forward.mockReset()
  })

  it('세션이 없거나 죽었으면 401 이고 넥슨을 부르지 않는다', async () => {
    expect((await post({ path: BASIC }, {})).statusCode).toBe(401)
    sessions.findByHash.mockResolvedValue(null)
    expect((await post({ path: BASIC })).statusCode).toBe(401)
    expect(nexon.forward).not.toHaveBeenCalled()
  })

  it('정하지 않은 경로는 400 이고 넥슨을 부르지 않는다', async () => {
    const res = await post({ path: '/maplestory/v1/character/list' })

    expect(res.statusCode).toBe(400)
    expect(nexon.forward).not.toHaveBeenCalled()
  })

  it('넥슨의 상태와 본문을 그대로 돌려주고 캐시하지 말라고 붙인다', async () => {
    const cases = [
      { status: 200, body: '{"character_name":"데모"}' },
      { status: 400, body: '{"error":{"name":"OPENAPI00004","message":"x"}}' },
      { status: 429, body: '{"error":{"name":"OPENAPI00007","message":"x"}}' },
      { status: 503, body: '{"error":{"name":"OPENAPI00011","message":"x"}}' },
    ]
    for (const answer of cases) {
      nexon.forward.mockResolvedValueOnce(answer)

      const res = await post({ path: BASIC })

      expect(res.statusCode).toBe(answer.status)
      expect(res.body).toBe(answer.body)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.headers['content-type']).toContain('application/json')
    }
    expect(nexon.forward).toHaveBeenCalledWith(BASIC)
  })

  it('우리 키가 거절되면(401 · 403) 502 로 바꾼다. 그대로 넘기면 앱이 사용자의 로그인이 끝났다고 읽는다', async () => {
    for (const status of [401, 403]) {
      nexon.forward.mockResolvedValueOnce({ status, body: '{"error":{"name":"OPENAPI00002"}}' })

      const res = await post({ path: BASIC })

      expect(res.statusCode).toBe(502)
      expect(res.body).not.toContain('OPENAPI')
    }
  })

  it('우리 키가 무효라는 400(OPENAPI00005 · 00006)도 502 로 바꾼다. 그대로 넘기면 앱이 사용자의 API 키를 무효로 읽는다', async () => {
    for (const name of ['OPENAPI00005', 'OPENAPI00006']) {
      nexon.forward.mockResolvedValueOnce({ status: 400, body: `{"error":{"name":"${name}"}}` })

      const res = await post({ path: BASIC })

      expect(res.statusCode).toBe(502)
      expect(res.body).not.toContain('OPENAPI')
    }
  })

  it('넥슨에 닿지 못하면 504, 서버에 키가 없으면 503 이다', async () => {
    nexon.forward.mockRejectedValueOnce(new Error('fetch failed'))
    expect((await post({ path: BASIC })).statusCode).toBe(504)

    nexon.enabled = false
    expect((await post({ path: BASIC })).statusCode).toBe(503)
    expect(nexon.forward).toHaveBeenCalledTimes(1)
  })
})
