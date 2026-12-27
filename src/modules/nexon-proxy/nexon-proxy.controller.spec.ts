import { gunzipSync } from 'node:zlib'

import { ConfigService } from '@nestjs/config'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { NexonOpenApiClient } from '../../clients/nexon-open-api.client'
import { enableWebCors } from '../../common/web-cors'
import type { Env } from '../../config/env.schema'
import { SessionGuard } from '../auth/session.guard'
import { SessionsRepository } from '../auth/sessions.repository'
import { NexonProxyController } from './nexon-proxy.controller'
import { NexonProxyService } from './nexon-proxy.service'

const OCID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const BASIC = `/maplestory/v1/character/basic?ocid=${OCID}`
const UNION = `/maplestory/v1/user/union-raider?ocid=${OCID}`
const WEB = 'http://localhost:3000'
const ENV: Partial<Env> = { NEXON_PROXY_RPS: 400 }

interface Answer {
  i: number
  status: number
  body: string
}

function answersOf(payload: Buffer): Answer[] {
  return gunzipSync(payload)
    .toString()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Answer)
}

describe('NexonProxyController', () => {
  let app: NestFastifyApplication
  const sessions = { findIdentity: jest.fn() }
  const nexon = { enabled: true, forward: jest.fn() }
  const bearer = { authorization: 'Bearer SESSION' }

  const post = (payload: unknown, headers: Record<string, string> = bearer) =>
    app.inject({ method: 'POST', url: '/v1/nexon/request', headers, payload: payload as object })

  /** 경로 하나만 보내고 그 줄을 받는다. */
  const one = async (path: string): Promise<Answer> => {
    const res = await post({ paths: [path] })
    expect(res.statusCode).toBe(200)
    const answers = answersOf(res.rawPayload)
    expect(answers).toHaveLength(1)
    return answers[0]
  }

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
    enableWebCors(app, [WEB])
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterAll(() => app.close())
  beforeEach(() => {
    sessions.findIdentity.mockReset()
    sessions.findIdentity.mockResolvedValue({
      id: 'sid',
      userId: 'uid',
      platform: 'web',
      nexonAccountId: 'a1',
      deletionRequestedAt: null,
    })
    nexon.enabled = true
    nexon.forward.mockReset()
  })

  it('세션이 없거나 죽었으면 401 이고 넥슨을 부르지 않는다', async () => {
    expect((await post({ paths: [BASIC] }, {})).statusCode).toBe(401)
    sessions.findIdentity.mockResolvedValue(null)
    expect((await post({ paths: [BASIC] })).statusCode).toBe(401)
    expect(nexon.forward).not.toHaveBeenCalled()
  })

  it('정하지 않은 경로가 하나라도 있으면 400 이고 넥슨을 부르지 않는다', async () => {
    const res = await post({ paths: [BASIC, '/maplestory/v1/character/list'] })

    expect(res.statusCode).toBe(400)
    expect(nexon.forward).not.toHaveBeenCalled()
  })

  // 경로마다 넥슨을 부르고, 답이 오는 대로 한 줄씩 흘린다. 느린 답 하나가 나머지를 붙잡지 않게 하려는 것이다.
  it('경로마다 답을 한 줄씩 흘리고, 먼저 온 답이 먼저 선다', async () => {
    let releaseBasic: () => void = () => undefined
    nexon.forward.mockImplementation(async (path: string) => {
      if (path === BASIC) {
        await new Promise<void>((resolve) => {
          releaseBasic = resolve
        })
        return { status: 200, body: '{"character_name":"아델"}' }
      }
      setTimeout(() => releaseBasic(), 20)
      return { status: 200, body: '{"union_raider_stat":[]}' }
    })

    const res = await post({ paths: [BASIC, UNION] })

    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/x-ndjson')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(answersOf(res.rawPayload)).toEqual([
      { i: 1, status: 200, body: '{"union_raider_stat":[]}' },
      { i: 0, status: 200, body: '{"character_name":"아델"}' },
    ])
  })

  // 응답을 직접 쓰는 길이라 Fastify 가 붙이는 CORS 헤더를 옮겨 실어야 웹이 읽는다.
  it('웹 Origin 의 요청에 CORS 허락 헤더를 싣는다', async () => {
    nexon.forward.mockResolvedValue({ status: 200, body: '{}' })

    const res = await post({ paths: [BASIC] }, { ...bearer, origin: WEB })

    expect(res.statusCode).toBe(200)
    expect(res.headers['access-control-allow-origin']).toBe(WEB)
  })

  it('넥슨의 상태와 본문을 그 줄에 그대로 싣는다', async () => {
    const cases = [
      { status: 200, body: '{"character_name":"아델"}' },
      { status: 400, body: '{"error":{"name":"OPENAPI00004","message":"x"}}' },
      { status: 429, body: '{"error":{"name":"OPENAPI00007","message":"x"}}' },
      { status: 503, body: '{"error":{"name":"OPENAPI00011","message":"x"}}' },
    ]
    for (const answer of cases) {
      nexon.forward.mockResolvedValueOnce(answer)

      expect(await one(BASIC)).toEqual({ i: 0, ...answer })
    }
    expect(nexon.forward).toHaveBeenCalledWith(BASIC)
  })

  it('우리 키가 거절되면(401 · 403) 그 줄을 502 로 바꾼다. 그대로 넘기면 앱이 사용자의 로그인이 끝났다고 읽는다', async () => {
    for (const status of [401, 403]) {
      nexon.forward.mockResolvedValueOnce({ status, body: '{"error":{"name":"OPENAPI00002"}}' })

      expect(await one(BASIC)).toEqual({ i: 0, status: 502, body: '' })
    }
  })

  it('우리 키가 무효라는 400(OPENAPI00005 · 00006)도 502 로 바꾼다. 그대로 넘기면 앱이 사용자의 API 키를 무효로 읽는다', async () => {
    for (const name of ['OPENAPI00005', 'OPENAPI00006']) {
      nexon.forward.mockResolvedValueOnce({ status: 400, body: `{"error":{"name":"${name}"}}` })

      expect(await one(BASIC)).toEqual({ i: 0, status: 502, body: '' })
    }
  })

  it('넥슨에 닿지 못하면 504, 서버에 키가 없으면 503 이다', async () => {
    nexon.forward.mockRejectedValueOnce(new Error('fetch failed'))
    expect((await one(BASIC)).status).toBe(504)

    nexon.enabled = false
    expect((await one(BASIC)).status).toBe(503)
    expect(nexon.forward).toHaveBeenCalledTimes(1)
  })
})
