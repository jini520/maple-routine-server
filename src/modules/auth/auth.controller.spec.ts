import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { AuthController } from './auth.controller'
import { AuthService } from './auth.service'
import { SessionsRepository } from './sessions.repository'

describe('AuthController', () => {
  let app: NestFastifyApplication
  const auth = {
    start: jest.fn(),
    callback: jest.fn(),
    webAuthorizeUrl: jest.fn(),
    redeem: jest.fn(),
    logout: jest.fn().mockResolvedValue(undefined),
  }
  const sessions = { findIdentity: jest.fn() }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: auth },
        { provide: SessionsRepository, useValue: sessions },
      ],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterAll(() => app.close())
  beforeEach(() => {
    auth.start.mockReset()
    auth.callback.mockReset()
    auth.webAuthorizeUrl.mockReset()
    auth.redeem.mockReset()
    sessions.findIdentity.mockReset()
  })

  it('POST /v1/auth/nexon/login 은 platform 을 검사하고 authorizeUrl 과 redeemKey 를 돌려준다', async () => {
    auth.start.mockResolvedValue({ authorizeUrl: 'https://n/x', redeemKey: 'RK' })

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/nexon/login',
      payload: { platform: 'ios' },
    })

    expect(res.statusCode).toBe(201)
    expect(res.json()).toEqual({ authorizeUrl: 'https://n/x', redeemKey: 'RK' })
    expect(res.headers['cache-control']).toBe('no-store')
    expect(auth.start).toHaveBeenCalledWith('ios')
  })

  it('platform 이 이상하면 400 이다', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/nexon/login',
      payload: { platform: 'windows' },
    })

    expect(res.statusCode).toBe(400)
    expect(auth.start).not.toHaveBeenCalled()
  })

  it('GET /v1/auth/nexon/callback 은 서비스가 준 주소로 302 한다', async () => {
    auth.callback.mockResolvedValue('com.mapleroutine.app://oauth/callback?receipt=R')

    const res = await app.inject({ method: 'GET', url: '/v1/auth/nexon/callback?code=C&state=S' })

    expect(res.statusCode).toBe(302)
    expect(res.headers.location).toBe('com.mapleroutine.app://oauth/callback?receipt=R')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers['set-cookie']).toBeUndefined()
    expect(auth.callback).toHaveBeenCalledWith({ code: 'C', state: 'S' }, false)
  })

  // 넥슨의 동의 취소는 state 없이 온다. 시작할 때 남긴 쿠키가 웹에서 시작한 것을 알려 준다.
  it('GET /v1/auth/nexon/web 이 남긴 쿠키를 콜백이 읽고 지운다', async () => {
    auth.webAuthorizeUrl.mockReturnValue('https://openid.nexon.com/oauth2/authorize?x')
    auth.callback.mockResolvedValue('https://mapleroutine.store/auth/nexon')

    const start = await app.inject({ method: 'GET', url: '/v1/auth/nexon/web?state=web.S' })

    expect(start.statusCode).toBe(302)
    expect(start.headers.location).toBe('https://openid.nexon.com/oauth2/authorize?x')
    expect(start.headers['cache-control']).toBe('no-store')
    expect(auth.webAuthorizeUrl).toHaveBeenCalledWith('web.S')
    const [cookie] = start.cookies as { name: string; value: string; [key: string]: unknown }[]
    // Lax 여야 넥슨에서 돌아오는 첫 이동에 실린다. Strict 면 다른 사이트에서 온 이동이라 빠진다.
    expect(cookie).toMatchObject({
      path: '/v1/auth/nexon/callback',
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      maxAge: 600,
    })

    const back = await app.inject({
      method: 'GET',
      url: '/v1/auth/nexon/callback?error_name=user_cancel_consent',
      headers: { cookie: `other=1; ${cookie.name}=${cookie.value}` },
    })

    expect(auth.callback).toHaveBeenCalledWith({ error_name: 'user_cancel_consent' }, true)
    expect(back.headers.location).toBe('https://mapleroutine.store/auth/nexon')
    expect(back.cookies).toEqual([
      expect.objectContaining({ name: cookie.name, path: '/v1/auth/nexon/callback', maxAge: 0 }),
    ])
  })

  it('state 가 여럿이거나 없어도 웹 시작 주소는 302 다', async () => {
    auth.webAuthorizeUrl.mockReturnValue('https://mapleroutine.store/auth/nexon')

    for (const query of ['', '?state=a&state=b']) {
      const res = await app.inject({ method: 'GET', url: `/v1/auth/nexon/web${query}` })
      expect(res.statusCode).toBe(302)
      expect(auth.webAuthorizeUrl).toHaveBeenLastCalledWith(undefined)
    }
  })

  it('서비스가 던져도 302 다', async () => {
    auth.callback.mockRejectedValue(new Error('db down'))

    const res = await app.inject({ method: 'GET', url: '/v1/auth/nexon/callback?code=C&state=S' })

    expect(res.statusCode).toBe(302)
    expect(res.headers.location).toBe('com.mapleroutine.app://oauth/callback')
  })

  it('POST /v1/auth/nexon/session 은 결과의 status 를 그대로 내고 gone 은 404 다', async () => {
    auth.redeem.mockResolvedValueOnce({ status: 'ok', session: 'S' })
    const ok = await app.inject({
      method: 'POST',
      url: '/v1/auth/nexon/session',
      payload: { redeemKey: 'a', receipt: 'b' },
    })
    expect(ok.statusCode).toBe(201)
    expect(ok.json()).toEqual({ status: 'ok', session: 'S' })

    auth.redeem.mockResolvedValueOnce({ status: 'pending' })
    const pending = await app.inject({
      method: 'POST',
      url: '/v1/auth/nexon/session',
      payload: { redeemKey: 'a', receipt: 'b' },
    })
    expect(pending.json()).toEqual({ status: 'pending' })

    auth.redeem.mockResolvedValueOnce({ status: 'gone' })
    const gone = await app.inject({
      method: 'POST',
      url: '/v1/auth/nexon/session',
      payload: { redeemKey: 'a', receipt: 'b' },
    })
    expect(gone.statusCode).toBe(404)
  })

  it('DELETE /v1/auth/nexon/session 은 Bearer 가 있어야 하고 204 를 낸다', async () => {
    const noAuth = await app.inject({ method: 'DELETE', url: '/v1/auth/nexon/session' })
    expect(noAuth.statusCode).toBe(401)

    sessions.findIdentity.mockResolvedValue({
      id: 'sid',
      userId: 'uid',
      platform: 'ios',
      nexonAccountId: 'a1',
      deletionRequestedAt: null,
    })
    const res = await app.inject({
      method: 'DELETE',
      url: '/v1/auth/nexon/session',
      headers: { authorization: 'Bearer VALUE' },
    })
    expect(res.statusCode).toBe(204)
    expect(auth.logout).toHaveBeenCalledWith('VALUE')
  })

  it('POST /v1/auth/nexon/login 은 web 도 받는다', async () => {
    auth.start.mockResolvedValue({ authorizeUrl: 'https://n/x', redeemKey: 'RK' })

    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/nexon/login',
      payload: { platform: 'web' },
    })

    expect(res.statusCode).toBe(201)
    expect(auth.start).toHaveBeenCalledWith('web')
  })
})
