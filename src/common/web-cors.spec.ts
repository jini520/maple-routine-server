import { Controller, Get } from '@nestjs/common'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { envSchema } from '../config/env.schema'
import { enableWebCors } from './web-cors'

@Controller()
class PingController {
  @Get('v1/ping')
  ping() {
    return { ok: true }
  }
}

const WEB = 'http://localhost:3000'

async function appWith(origins: readonly string[]): Promise<NestFastifyApplication> {
  const moduleRef = await Test.createTestingModule({ controllers: [PingController] }).compile()
  const app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
  enableWebCors(app, origins)
  await app.init()
  await app.getHttpAdapter().getInstance().ready()
  return app
}

/** 브라우저가 Authorization 을 싣는 요청 전에 보내는 물음. */
function preflight(app: NestFastifyApplication, origin: string, method = 'POST') {
  return app.inject({
    method: 'OPTIONS',
    url: '/v1/ping',
    headers: {
      origin,
      'access-control-request-method': method,
      'access-control-request-headers': 'authorization,content-type,x-maple-id-hash',
    },
  })
}

describe('enableWebCors', () => {
  // 웹은 다른 주소에서 api 를 부르므로, 브라우저는 이 허락이 없으면 응답을 읽지 못한다.
  it('웹 주소의 물음에는 허락하고, 본 요청의 응답에도 그 주소를 싣는다', async () => {
    const app = await appWith([WEB])

    const asked = await preflight(app, WEB)
    expect(asked.statusCode).toBe(204)
    expect(asked.headers['access-control-allow-origin']).toBe(WEB)
    expect(String(asked.headers['access-control-allow-headers'])).toContain('authorization')

    const res = await app.inject({ method: 'GET', url: '/v1/ping', headers: { origin: WEB } })
    expect(res.json()).toEqual({ ok: true })
    expect(res.headers['access-control-allow-origin']).toBe(WEB)
    await app.close()
  })

  // 메이플 ID 목록 올리기는 PUT, 로그아웃 · 계정 삭제는 DELETE 다. 허락 목록에 없으면 브라우저가 본 요청을 보내지 않는다.
  it('웹이 쓰는 PUT · DELETE 도 물음에 허락한다', async () => {
    const app = await appWith([WEB])

    for (const method of ['PUT', 'DELETE']) {
      const asked = await preflight(app, WEB, method)
      expect(asked.statusCode).toBe(204)
      expect(String(asked.headers['access-control-allow-methods']).split(/,\s*/)).toContain(method)
    }
    await app.close()
  })

  it('목록에 없는 주소에는 허락 헤더를 싣지 않는다', async () => {
    const app = await appWith([WEB])

    const asked = await preflight(app, 'https://evil.example')

    expect(asked.headers['access-control-allow-origin']).toBeUndefined()
    await app.close()
  })

  // 앱은 브라우저가 아니라 CORS 를 보지 않는다. 웹을 내지 않는 서버는 아무 주소에도 허락하지 않는다.
  it('목록이 비면 CORS 를 켜지 않는다', async () => {
    const app = await appWith([])

    const res = await app.inject({ method: 'GET', url: '/v1/ping', headers: { origin: WEB } })

    expect(res.headers['access-control-allow-origin']).toBeUndefined()
    await app.close()
  })
})

describe('WEB_ORIGINS', () => {
  const base = { DATABASE_URL: 'postgres://x', TOKEN_ENC_KEY_V1: 'a'.repeat(64) }

  // 브라우저의 Origin 에는 경로와 끝의 빗금이 없다. 적힌 그대로 견주면 한 글자 차이로 허락이 빠진다.
  it('쉼표로 이은 주소를 Origin 꼴로 읽는다', () => {
    const env = envSchema.parse({
      ...base,
      WEB_ORIGINS: 'https://mapleroutine.store/ , http://localhost:3000/auth/nexon',
    })

    expect(env.WEB_ORIGINS).toEqual(['https://mapleroutine.store', 'http://localhost:3000'])
  })

  it('주소가 아니면 서버가 뜨지 않는다', () => {
    expect(envSchema.safeParse({ ...base, WEB_ORIGINS: 'mapleroutine.store' }).success).toBe(false)
  })
})
