import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { ManualCompletionController } from './manual-completion.controller'
import { ManualCompletionRepository } from './manual-completion.repository'

describe('ManualCompletionController', () => {
  let app: NestFastifyApplication
  const repo = { open: jest.fn() }

  // 컨트롤러가 답을 담아 두므로 테스트마다 새로 만든다.
  beforeEach(async () => {
    repo.open.mockReset()
    const moduleRef = await Test.createTestingModule({
      controllers: [ManualCompletionController],
      providers: [{ provide: ManualCompletionRepository, useValue: repo }],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterEach(async () => {
    jest.restoreAllMocks()
    await app.close()
  })

  it('GET /v1/manual-completion 은 표 이름의 배열로 감싼다', async () => {
    const period = { bossId: '00000000-0000-4000-8000-000000000001', fromDate: '2026-09-17' }
    repo.open.mockResolvedValue([period])

    const res = await app.inject({ method: 'GET', url: '/v1/manual-completion' })

    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(res.json()).toEqual({ bossManualCompletionPeriods: [period] })
  })

  // 앱이 켤 때마다 묻는다. 관리 화면에서 연 기간이 앱에 닿기까지 2초까지 늦는다.
  it('2초 안에 다시 오면 DB 를 읽지 않고 담아 둔 답을 내고, 2초가 지나면 다시 읽는다', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-27T00:00:00.000Z'))
    repo.open.mockResolvedValueOnce([]).mockResolvedValueOnce([{ bossId: 'b1' }])
    const ask = async () =>
      (await app.inject({ method: 'GET', url: '/v1/manual-completion' })).json<{
        bossManualCompletionPeriods: unknown[]
      }>().bossManualCompletionPeriods.length

    now.mockReturnValue(Date.parse('2026-12-27T00:00:01.999Z'))
    expect([await ask(), await ask()]).toEqual([0, 0])
    expect(repo.open).toHaveBeenCalledTimes(1)

    now.mockReturnValue(Date.parse('2026-12-27T00:00:03.999Z'))
    expect(await ask()).toBe(1)
  })
})
