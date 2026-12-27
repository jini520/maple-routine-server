import { ConfigService } from '@nestjs/config'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { sha256Hex } from '../../common/hash'
import { SessionsRepository } from '../auth/sessions.repository'
import { IdentityGuard } from '../identity/identity.guard'
import { UsersRepository } from '../users/users.repository'
import { SyncClearRepository } from './clear.repository'
import { SyncPullRepository } from './pull.repository'
import { SyncPushRepository } from './push.repository'
import { PUSH_RECORD_LIMIT } from './sync.dto'
import { SyncController } from './sync.controller'
import { SyncRunSlots } from './sync-run-slots'
import { SyncRunsGuard } from './sync-runs.guard'
import { SyncSummaryRepository } from './summary.repository'

const IDENTITY = { userId: 'u1', source: 'login', nexonAccountId: 'a1' }
/** 자리가 찬 올리기 · 받기가 거절 전에 기다리는 시간. 테스트가 기다림 안에 자리를 돌려줄 만큼은 길다 */
const WAIT_MS = 300

describe('SyncController', () => {
  let app: NestFastifyApplication
  const sessions = { findIdentity: jest.fn() }
  const users = {
    upsertByMapleId: jest.fn(),
    deletionRequestedAt: jest.fn(),
  }
  const pulls = { pull: jest.fn() }
  const pushes = { push: jest.fn() }
  const clears = { clear: jest.fn() }
  const summaries = { summary: jest.fn() }
  const bearer = { authorization: 'Bearer S' }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [SyncController],
      providers: [
        IdentityGuard,
        SyncRunsGuard,
        SyncRunSlots,
        {
          provide: ConfigService,
          useValue: { get: (key: string) => (key === 'SYNC_PUSH_PULL_WAIT_MS' ? WAIT_MS : 1) },
        },
        { provide: SessionsRepository, useValue: sessions },
        { provide: UsersRepository, useValue: users },
        { provide: SyncPullRepository, useValue: pulls },
        { provide: SyncPushRepository, useValue: pushes },
        { provide: SyncClearRepository, useValue: clears },
        { provide: SyncSummaryRepository, useValue: summaries },
      ],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterAll(() => app.close())
  beforeEach(() => {
    sessions.findIdentity.mockReset().mockResolvedValue({
      id: 'sid',
      userId: 'u1',
      platform: 'ios',
      nexonAccountId: 'a1',
      deletionRequestedAt: null,
    })
    users.deletionRequestedAt.mockReset().mockResolvedValue(null)
    pulls.pull.mockReset().mockResolvedValue({ records: {} })
    pushes.push.mockReset().mockResolvedValue([])
    clears.clear.mockReset().mockResolvedValue(undefined)
  })

  it('신원이 없으면 세 경로 모두 401 이고 읽거나 적지 않는다', async () => {
    const codes = await Promise.all(
      ['pull', 'push', 'clear'].map(
        async (path) =>
          (await app.inject({ method: 'POST', url: `/v1/sync/${path}`, payload: {} })).statusCode,
      ),
    )

    expect(codes).toEqual([401, 401, 401])
    expect([pulls.pull, pushes.push, clears.clear].some((fn) => fn.mock.calls.length > 0)).toBe(
      false,
    )
  })

  // 지울 사람에게 새 기록이 붙으면 30일 뒤 지울 때 다른 기기에 받은 기록이 남는다.
  it('계정 삭제를 예약한 사람은 account_deletion_pending 으로 403 이다', async () => {
    sessions.findIdentity.mockResolvedValue({
      id: 'sid',
      userId: 'u1',
      platform: 'ios',
      nexonAccountId: 'a1',
      deletionRequestedAt: new Date(),
    })

    const res = await app.inject({
      method: 'POST',
      url: '/v1/sync/push',
      headers: bearer,
      payload: { records: [{}] },
    })

    expect([res.statusCode, res.json<{ code: string }>().code]).toEqual([
      403,
      'account_deletion_pending',
    ])
  })

  // 기록마다 따로 검사해 틀린 한 건이 나머지를 막지 않는다. 요청 전체를 거절하는 것은 배열의 길이뿐이다.
  it('올리기는 기록 배열을 그대로 넘기고, 배열이 비었거나 상한을 넘으면 400 이다', async () => {
    const records = [{ table: 'bossDrops', action: 'upsert', row: { id: 'not-a-uuid' } }]
    pushes.push.mockResolvedValue([{ recordId: null, ok: false, code: null, reason: '틀렸다' }])

    const ok = await app.inject({
      method: 'POST',
      url: '/v1/sync/push',
      headers: bearer,
      payload: { records },
    })
    const empty = await app.inject({
      method: 'POST',
      url: '/v1/sync/push',
      headers: bearer,
      payload: { records: [] },
    })
    const tooMany = await app.inject({
      method: 'POST',
      url: '/v1/sync/push',
      headers: bearer,
      payload: { records: Array.from({ length: PUSH_RECORD_LIMIT + 1 }, () => ({})) },
    })

    expect([ok.statusCode, empty.statusCode, tooMany.statusCode]).toEqual([200, 400, 400])
    expect(pushes.push).toHaveBeenCalledWith(IDENTITY, records)
    expect(ok.json<{ results: unknown[] }>().results).toHaveLength(1)
  })

  // 번호는 메이플 ID 해시마다다. 원문이 실려 오면 서버에 넥슨 식별자 원문이 닿는다.
  it('받기는 번호를 메이플 ID 해시마다 받고, 해시가 아닌 열쇠는 400 이다', async () => {
    const hash = sha256Hex('m1')

    const ok = await app.inject({
      method: 'POST',
      url: '/v1/sync/pull',
      headers: bearer,
      payload: { cursors: { mapleIds: { [hash]: 3 } } },
    })
    const raw = await app.inject({
      method: 'POST',
      url: '/v1/sync/pull',
      headers: bearer,
      payload: { cursors: { mapleIds: { m1: 3 } } },
    })

    expect([ok.statusCode, raw.statusCode]).toEqual([200, 400])
    expect(pulls.pull).toHaveBeenCalledWith(IDENTITY, { cursors: { mapleIds: { [hash]: 3 } } })
  })

  it('데이터 삭제는 서버에 올리는 묶음 넷만 받고 204 다', async () => {
    const ok = await app.inject({
      method: 'POST',
      url: '/v1/sync/clear',
      headers: bearer,
      payload: { groups: ['boss', 'manual'] },
    })
    const cache = await app.inject({
      method: 'POST',
      url: '/v1/sync/clear',
      headers: bearer,
      payload: { groups: ['cache'] },
    })

    expect([ok.statusCode, cache.statusCode]).toEqual([204, 400])
    expect(clears.clear).toHaveBeenCalledWith(IDENTITY, ['boss', 'manual'])
  })

  // 대기실을 모르는 옛 앱은 켜자마자 올리고 받는다. 상한에 걸린 요청이 세션 조회로라도 DB 연결을 잡으면 몰릴 때 다른 경로까지
  // 막힌다. 무작위로 흩어야 함께 밀린 기기가 함께 다시 몰리지 않는다. 몫을 돌려주지 않으면 서버를 다시 켤 때까지 두 경로가 막힌다.
  it('올리기와 받기는 합쳐 상한이 차고 기다리는 동안 몫이 나지 않으면 신원을 찾지 않고 503 과 2~10초의 Retry-After 로 답하고, 끝난 요청 · 401 · 400 의 몫은 다시 쓴다', async () => {
    let finish: () => void = () => undefined
    let started: () => void = () => undefined
    const running = new Promise<void>((resolve) => (started = resolve))
    pulls.pull.mockImplementationOnce(async () => {
      started()
      await new Promise<void>((resolve) => (finish = resolve))
      return { records: {} }
    })
    const send = (path: string, payload: unknown, headers: Record<string, string> = bearer) =>
      app.inject({ method: 'POST', url: `/v1/sync/${path}`, headers, payload: payload as object })
    const first = send('pull', { cursors: { nexonAccount: null, mapleIds: {} } })
    await running
    const random = jest.spyOn(Math, 'random')

    random.mockReturnValue(0)
    const push = await send('push', { records: [{}] })
    random.mockReturnValue(0.9999)
    const pull = await send('pull', { cursors: { nexonAccount: null, mapleIds: {} } })
    const lookupsWhileFull = sessions.findIdentity.mock.calls.length
    random.mockRestore()
    finish()
    const firstDone = await first
    const unauthorized = await send('push', { records: [{}] }, {})
    const invalid = await send('push', { records: [] })
    const after = await send('push', { records: [{}] })

    expect([push.statusCode, pull.statusCode]).toEqual([503, 503])
    expect([push.headers['retry-after'], pull.headers['retry-after']]).toEqual(['2', '10'])
    expect(lookupsWhileFull).toBe(1)
    expect([firstDone, unauthorized, invalid, after].map((res) => res.statusCode)).toEqual([
      200, 401, 400, 200,
    ])
  })

  // 한 요청이 1초 안팎에 끝나 몫이 곧 난다. 대기실로 들인 새 앱도 받기가 겹치면 상한에 닿고, 바로 거절하면 처음 동기화 중인
  // 기기에 실패 화면이 뜬다.
  it('올리기와 받기는 상한이 차도 기다리는 동안 몫이 나면 503 없이 돈다', async () => {
    let finish: () => void = () => undefined
    let started: () => void = () => undefined
    const running = new Promise<void>((resolve) => (started = resolve))
    pulls.pull.mockImplementationOnce(async () => {
      started()
      await new Promise<void>((resolve) => (finish = resolve))
      return { records: {} }
    })
    const first = app.inject({
      method: 'POST',
      url: '/v1/sync/pull',
      headers: bearer,
      payload: { cursors: { nexonAccount: null, mapleIds: {} } },
    })
    await running
    const queued = app.inject({
      method: 'POST',
      url: '/v1/sync/push',
      headers: bearer,
      payload: { records: [{}] },
    })
    setTimeout(() => finish(), WAIT_MS / 3)

    expect([(await first).statusCode, (await queued).statusCode]).toEqual([200, 200])
  })

  it('요약은 신원의 기록만 답하고, 신원이 없으면 401 이다', async () => {
    summaries.summary.mockResolvedValue({ periods: {} })

    const ok = await app.inject({ method: 'GET', url: '/v1/sync/summary', headers: bearer })
    const anonymous = await app.inject({ method: 'GET', url: '/v1/sync/summary' })

    expect([ok.statusCode, anonymous.statusCode]).toEqual([200, 401])
    expect(summaries.summary.mock.calls).toEqual([[IDENTITY]])
  })
})
