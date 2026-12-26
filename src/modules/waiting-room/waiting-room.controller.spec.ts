import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { WaitingRoomController } from './waiting-room.controller'
import { WaitingRoomService } from './waiting-room.service'

describe('WaitingRoomController', () => {
  let app: NestFastifyApplication
  const service = { ask: jest.fn() }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [WaitingRoomController],
      providers: [{ provide: WaitingRoomService, useValue: service }],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterAll(() => app.close())
  beforeEach(() => service.ask.mockReset().mockReturnValue({ open: true }))

  // 웹은 머리 없는 GET 으로 물어 사전 요청을 피한다. 그래서 번호는 주소로 온다. 캐시가 답을 붙들면 차례가 와도 열리지 않는다.
  it('번호를 주소의 ticket 으로 받아 넘기고, 답을 캐시하지 못하게 한다', async () => {
    service.ask.mockReturnValueOnce({
      open: false,
      ticket: 'n',
      ahead: 3,
      etaSeconds: 4,
      pollSeconds: 3,
    })

    const first = await app.inject({ method: 'GET', url: '/v1/waiting-room' })
    const again = await app.inject({ method: 'GET', url: '/v1/waiting-room?ticket=abc' })

    expect([first.statusCode, first.headers['cache-control']]).toEqual([200, 'no-store'])
    expect(first.json()).toEqual({
      open: false,
      ticket: 'n',
      ahead: 3,
      etaSeconds: 4,
      pollSeconds: 3,
    })
    expect(again.json()).toEqual({ open: true })
    expect(service.ask.mock.calls).toEqual([[null], ['abc']])
  })

  // 지은 번호는 22자다. 긴 값을 받아 기억하면 메모리만 쓴다.
  it('길거나 여러 개인 ticket 은 번호가 없는 것으로 다룬다', async () => {
    await app.inject({ method: 'GET', url: `/v1/waiting-room?ticket=${'a'.repeat(65)}` })
    await app.inject({ method: 'GET', url: '/v1/waiting-room?ticket=a&ticket=b' })

    expect(service.ask.mock.calls).toEqual([[null], [null]])
  })
})
