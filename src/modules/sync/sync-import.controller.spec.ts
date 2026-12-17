import { ConfigService } from '@nestjs/config'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { SessionsRepository } from '../auth/sessions.repository'
import { IdentityGuard } from '../identity/identity.guard'
import { UsersRepository } from '../users/users.repository'
import { SyncImportRepository } from './import.repository'
import { SyncImportSlots } from './import-slots'
import { IMPORT_ROW_LIMIT } from './sync.dto'
import { SyncImportController } from './sync-import.controller'
import { SyncImportGuard } from './sync-import.guard'

const IDENTITY = { userId: 'u1', source: 'login', nexonAccountId: 'a1' }

describe('SyncImportController', () => {
  let app: NestFastifyApplication
  const sessions = { findByHash: jest.fn(), touch: jest.fn() }
  const users = {
    upsertByMapleId: jest.fn(),
    findLoginAccount: jest.fn().mockResolvedValue({ nexonAccountId: 'a1' }),
    deletionRequestedAt: jest.fn(),
  }
  const imports = { import: jest.fn() }
  const bearer = { authorization: 'Bearer S' }
  const send = (payload: unknown, headers: Record<string, string> = bearer) =>
    app.inject({ method: 'POST', url: '/v1/sync/import', headers, payload: payload as object })

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SyncImportController],
      providers: [
        SyncImportGuard,
        SyncImportSlots,
        IdentityGuard,
        { provide: ConfigService, useValue: { get: () => 1 } },
        { provide: SessionsRepository, useValue: sessions },
        { provide: UsersRepository, useValue: users },
        { provide: SyncImportRepository, useValue: imports },
      ],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterAll(() => app.close())
  beforeEach(() => {
    sessions.findByHash.mockReset().mockResolvedValue({ id: 'sid', userId: 'u1', platform: 'ios' })
    users.deletionRequestedAt.mockReset().mockResolvedValue(null)
    imports.import.mockReset().mockResolvedValue([])
  })
  afterEach(() => jest.restoreAllMocks())

  // 처음 올리기의 대부분인 세 표만 이 경로로 온다. 나머지 표는 줄마다 딸린 줄을 다루는 올리기가 맡는다.
  it('처음 올리기 표만 받고 줄 배열을 그대로 넘기며, 다른 표 · 빈 배열 · 1,000줄을 넘는 요청은 400 이다', async () => {
    const rows = [{ mapleId: 'x', apiType: 'cube', historyDate: '2026-10-20' }]
    imports.import.mockResolvedValue([{ recordId: null, ok: true, id: 'd1' }])

    const ok = await send({ table: 'enhancementSettledDays', rows })
    const otherTable = await send({ table: 'mvpGradeHistory', rows })
    const empty = await send({ table: 'enhancementTotals', rows: [] })
    const tooMany = await send({
      table: 'enhancementTotals',
      rows: Array.from({ length: IMPORT_ROW_LIMIT + 1 }, () => ({})),
    })

    expect([ok.statusCode, otherTable.statusCode, empty.statusCode, tooMany.statusCode]).toEqual([
      200, 400, 400, 400,
    ])
    expect(imports.import).toHaveBeenCalledTimes(1)
    expect(imports.import).toHaveBeenCalledWith(IDENTITY, 'enhancementSettledDays', rows)
    expect(ok.json()).toEqual({ results: [{ recordId: null, ok: true, id: 'd1' }] })
  })

  // 상한에 걸린 요청이 세션 조회로라도 DB 연결을 잡으면 몰릴 때 넥슨 로그인까지 막힌다. 무작위로 흩어야 함께 밀린 기기가 함께
  // 다시 몰리지 않는다. 자리를 돌려주지 않으면 서버를 다시 켤 때까지 이 경로가 막힌다.
  it('상한이 차면 신원을 찾지 않고 503 과 2~10초의 Retry-After 로 답하며, 끝난 요청 · 401 · 400 으로 끝난 요청의 자리는 다시 쓴다', async () => {
    let finish: () => void = () => undefined
    let started: () => void = () => undefined
    const running = new Promise<void>((resolve) => (started = resolve))
    imports.import.mockImplementationOnce(async () => {
      started()
      await new Promise<void>((resolve) => (finish = resolve))
      return []
    })
    const first = send({ table: 'enhancementTotals', rows: [{}] })
    await running
    const random = jest.spyOn(Math, 'random')

    random.mockReturnValue(0)
    const low = await send({ table: 'enhancementTotals', rows: [{}] })
    random.mockReturnValue(0.9999)
    const high = await send({ table: 'enhancementTotals', rows: [{}] })
    const lookupsWhileFull = sessions.findByHash.mock.calls.length
    finish()
    const firstDone = await first
    const unauthorized = await send({ table: 'enhancementTotals', rows: [{}] }, {})
    const invalid = await send({ table: 'mvpGradeHistory', rows: [{}] })
    const after = await send({ table: 'enhancementTotals', rows: [{}] })

    expect([low.statusCode, high.statusCode]).toEqual([503, 503])
    expect([low.headers['retry-after'], high.headers['retry-after']]).toEqual(['2', '10'])
    expect(lookupsWhileFull).toBe(1)
    expect(imports.import).toHaveBeenCalledTimes(2)
    expect([firstDone, unauthorized, invalid, after].map((res) => res.statusCode)).toEqual([
      200, 401, 400, 200,
    ])
  })
})
