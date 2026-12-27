import { gunzipSync } from 'node:zlib'

import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { NoticesController } from './notices.controller'
import { NoticesService } from './notices.service'

describe('NoticesController', () => {
  let app: NestFastifyApplication
  const service = { list: jest.fn(), detail: jest.fn(), sunday: jest.fn() }

  // 컨트롤러가 목록의 답을 담아 두므로 테스트마다 새로 만든다.
  beforeEach(async () => {
    service.list.mockReset()
    service.detail.mockReset()
    service.sunday.mockReset()
    const moduleRef = await Test.createTestingModule({
      controllers: [NoticesController],
      providers: [{ provide: NoticesService, useValue: service }],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterEach(async () => {
    jest.restoreAllMocks()
    await app.close()
  })

  it('GET /v1/notices 는 kind 를 쉼표로 받고 items 와 nextCursor null 을 낸다', async () => {
    service.list.mockResolvedValue([{ id: 'game-1' }])

    const res = await app.inject({ method: 'GET', url: '/v1/notices?limit=5&kind=game,update' })

    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ items: [{ id: 'game-1' }], nextCursor: null })
    expect(service.list).toHaveBeenCalledWith(['game', 'update'], 5)
  })

  it('kind 가 없으면 전 분류이고 limit 기본은 20 이다', async () => {
    service.list.mockResolvedValue([])

    await app.inject({ method: 'GET', url: '/v1/notices' })

    expect(service.list).toHaveBeenCalledWith(null, 20)
  })

  it('모르는 kind 나 limit 0 은 400 이다', async () => {
    expect((await app.inject({ method: 'GET', url: '/v1/notices?kind=web' })).statusCode).toBe(400)
    expect((await app.inject({ method: 'GET', url: '/v1/notices?limit=0' })).statusCode).toBe(400)
    expect(service.list).not.toHaveBeenCalled()
  })

  // 공지 알림이 가면 앱들이 같은 목록을 1초에 여러 번 묻는다. 요청마다 DB 를 읽고 JSON 을 만들고 nginx 가 줄였다.
  it('2초 안에 다시 온 같은 목록은 DB 를 읽지 않고 담아 둔 답을 내며, kind 의 차례가 달라도 같은 목록이다. 2초가 지나면 다시 읽는다', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-27T00:00:00.000Z'))
    service.list.mockResolvedValueOnce([{ id: 'app-1' }]).mockResolvedValueOnce([{ id: 'app-2' }])
    const ask = async (url: string) =>
      (await app.inject({ method: 'GET', url })).json<{ items: { id: string }[] }>().items[0].id

    const answers = [
      ...(await Promise.all([
        ask('/v1/notices?limit=20&kind=app,game'),
        ask('/v1/notices?limit=20&kind=game,app'),
      ])),
    ]
    now.mockReturnValue(Date.parse('2026-12-27T00:00:01.999Z'))
    answers.push(await ask('/v1/notices?kind=game,app,game'))
    expect(answers).toEqual(['app-1', 'app-1', 'app-1'])
    expect(service.list).toHaveBeenCalledTimes(1)

    now.mockReturnValue(Date.parse('2026-12-27T00:00:02.000Z'))
    expect(await ask('/v1/notices?limit=20&kind=app,game')).toBe('app-2')
  })

  it('kind 나 limit 이 다른 목록은 따로 담는다', async () => {
    service.list.mockImplementation((kinds: string[] | null, limit: number) =>
      Promise.resolve([{ id: `${kinds?.join('+') ?? 'all'}-${limit}` }]),
    )
    const ask = async (url: string) =>
      (await app.inject({ method: 'GET', url })).json<{ items: { id: string }[] }>().items[0].id

    expect([
      await ask('/v1/notices'),
      await ask('/v1/notices?kind=app'),
      await ask('/v1/notices?kind=app&limit=5'),
    ]).toEqual(['all-20', 'app-20', 'app-5'])
  })

  it('목록은 gzip 을 받는 요청에 줄여 둔 몸을 낸다', async () => {
    service.list.mockResolvedValue([{ id: 'app-1' }])

    const res = await app.inject({
      method: 'GET',
      url: '/v1/notices',
      headers: { 'accept-encoding': 'gzip' },
    })

    expect(res.headers['content-encoding']).toBe('gzip')
    expect(JSON.parse(gunzipSync(res.rawPayload).toString())).toEqual({
      items: [{ id: 'app-1' }],
      nextCursor: null,
    })
  })

  // 알림으로 연 공지는 방금 올라온 것이라 담아 둔 답으로 내면 없는 공지가 된다.
  it('한 건 조회는 담아 두지 않아 물을 때마다 읽는다', async () => {
    service.detail.mockResolvedValue({ id: 'notice-1' })

    await app.inject({ method: 'GET', url: '/v1/notices/notice-1' })
    await app.inject({ method: 'GET', url: '/v1/notices/notice-1' })

    expect(service.detail).toHaveBeenCalledTimes(2)
  })

  it('GET /v1/notices/:id 는 하나를 내고 없으면 404 다', async () => {
    service.detail.mockResolvedValueOnce({ id: 'notice-1' }).mockResolvedValueOnce(null)

    const found = await app.inject({ method: 'GET', url: '/v1/notices/notice-1' })
    expect(found.statusCode).toBe(200)
    expect(found.json()).toEqual({ id: 'notice-1' })
    expect(service.detail).toHaveBeenCalledWith('notice-1')

    expect((await app.inject({ method: 'GET', url: '/v1/notices/nope' })).statusCode).toBe(404)
  })

  it('GET /v1/sunday-maple 은 items 를 낸다', async () => {
    service.sunday.mockResolvedValue([{ id: 'event-1' }])

    const res = await app.inject({ method: 'GET', url: '/v1/sunday-maple?limit=3' })

    expect(res.json()).toEqual({ items: [{ id: 'event-1' }] })
    expect(service.sunday).toHaveBeenCalledWith(3)
  })
})
