import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { SyncChangedController } from './sync-changed.controller'
import { SyncChangedService } from './sync-changed.service'

describe('SyncChangedController', () => {
  let app: NestFastifyApplication
  const service = { ask: jest.fn() }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SyncChangedController],
      providers: [{ provide: SyncChangedService, useValue: service }],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterAll(() => app.close())
  beforeEach(() => service.ask.mockReset().mockReturnValue({ changed: false, nextSeconds: 10 }))

  // 받기와 같은 번호를 그대로 보낸다. 신원 머리 없이 받아야 DB 에서 신원을 찾지 않고 답한다.
  it('신원 머리 없이 받기와 같은 모양의 번호를 받아 넘기고, 답을 캐시하지 못하게 한다', async () => {
    const cursors = {
      nexonAccount: { id: 'b0a1f0de-0000-4000-8000-000000000001', changeSeq: 7 },
      mapleIds: { ['a'.repeat(64)]: 3 },
    }

    const response = await app.inject({
      method: 'POST',
      url: '/v1/sync/changed',
      payload: { cursors },
    })

    expect([response.statusCode, response.headers['cache-control']]).toEqual([200, 'no-store'])
    expect(response.json()).toEqual({ changed: false, nextSeconds: 10 })
    expect(service.ask).toHaveBeenCalledWith(cursors)
  })

  it('번호의 모양이 틀리면 400 이고 묻지 않는다', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/sync/changed',
      payload: { cursors: { mapleIds: { 'not-a-hash': 1 } } },
    })

    expect(response.statusCode).toBe(400)
    expect(service.ask).not.toHaveBeenCalled()
  })
})
