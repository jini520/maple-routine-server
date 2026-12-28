import { Body, Controller, Post } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { AppModule } from '../../app.module'
import { SessionsRepository } from '../auth/sessions.repository'
import { BossProfitController } from '../boss-profit/boss-profit.controller'
import { BossProfitModule } from '../boss-profit/boss-profit.module'
import { BossSchedulerController } from '../boss-scheduler/boss-scheduler.controller'
import { BossSchedulerModule } from '../boss-scheduler/boss-scheduler.module'
import { CashbookController } from '../cashbook/cashbook.controller'
import { CashbookModule } from '../cashbook/cashbook.module'
import { CharacterController } from '../character/character.controller'
import { CharacterModule } from '../character/character.module'
import { ContentSchedulerController } from '../content-scheduler/content-scheduler.controller'
import { ContentSchedulerModule } from '../content-scheduler/content-scheduler.module'
import { IdentityGuard } from '../identity/identity.guard'
import { InventoryController } from '../inventory/inventory.controller'
import { InventoryModule } from '../inventory/inventory.module'
import { ItemDropController } from '../item-drop/item-drop.controller'
import { ItemDropModule } from '../item-drop/item-drop.module'
import { MvpGradeController } from '../mvp-grade/mvp-grade.controller'
import { MvpGradeModule } from '../mvp-grade/mvp-grade.module'
import { PartyAppointmentsController } from '../party-appointments/party-appointments.controller'
import { PartyAppointmentsModule } from '../party-appointments/party-appointments.module'
import { SettingsController } from '../settings/settings.controller'
import { SettingsModule } from '../settings/settings.module'
import { StatsController } from '../stats/stats.controller'
import { StatsModule } from '../stats/stats.module'
import type { SyncTableName } from '../sync/sync.dto'
import { TodayController } from '../today/today.controller'
import { TodayModule } from '../today/today.module'
import { UsersRepository } from '../users/users.repository'
import { UtilityController } from '../utility/utility.controller'
import { UtilityModule } from '../utility/utility.module'
import { MANUAL_SAVE_RECORD_LIMIT } from './manual-save.dto'
import { ManualSaveGuard } from './manual-save.guard'
import { ManualSaveReceiver } from './manual-save.receiver'
import { ManualSaveRepository } from './manual-save.repository'
import { ManualSaveSlots } from './manual-save-slots'
import { registerSaveBody, SAVE_BODY_LIMIT_BYTES } from './save-body'

const IDENTITY = { userId: 'u1', source: 'login', nexonAccountId: 'a1' }
/** 자리가 찬 저장이 거절 전에 기다리는 시간. 테스트가 기다림 안에 자리를 돌려줄 만큼은 길다 */
const WAIT_MS = 300
/** 저장 한 번이 쓸 수 있는 시간 */
const TIME_LIMIT_MS = 8_000

const CASHBOOK: SyncTableName[] = ['cashbookEntries', 'inventoryItems', 'rememberedLevels']
const DROPS: SyncTableName[] = ['bossProfitEntries', 'bossDrops']
const BOSS_SETTINGS: SyncTableName[] = ['bossSplitSettings', 'manualTrackedItems']
const TRACKED: SyncTableName[] = ['trackedCharacters', 'manualTrackedItems']
/** 테스트 앱 전체의 본문 상한. 운영은 256KB 다 */
const APP_BODY_LIMIT_BYTES = 256 * 1024

/** 저장 경로가 아닌 경로. 앱 전체의 본문 상한을 그대로 쓴다 */
@Controller('v1/plain')
class PlainController {
  @Post()
  echo(@Body() body: unknown): unknown {
    return body
  }
}

/** 저장 동작마다의 경로와 그 경로가 받는 표. 기능 열셋의 저장 동작 40가지다. */
const ROUTES: [path: string, tables: SyncTableName[]][] = [
  ['/v1/cashbook/income', CASHBOOK],
  ['/v1/cashbook/hunt-sale', CASHBOOK],
  ['/v1/cashbook/spend', CASHBOOK],
  ['/v1/cashbook/edit', CASHBOOK],
  ['/v1/cashbook/remove', CASHBOOK],
  ['/v1/cashbook/enhancement-correction', ['enhancementTotals']],
  ['/v1/item-drop/drops', DROPS],
  ['/v1/item-drop/price-run', DROPS],
  ['/v1/item-drop/price', DROPS],
  ['/v1/item-drop/skip', DROPS],
  ['/v1/boss-profit/party', ['bossProfitEntries']],
  ['/v1/boss-profit/manual-completion', DROPS],
  ['/v1/boss-profit/manual-completion-cancel', DROPS],
  ['/v1/boss-scheduler/boss', BOSS_SETTINGS],
  ['/v1/boss-scheduler/manage', BOSS_SETTINGS],
  ['/v1/content-scheduler/manage', ['manualTrackedItems']],
  ['/v1/inventory/add', ['inventoryItems']],
  ['/v1/inventory/quantity', ['inventoryItems']],
  ['/v1/inventory/remove', ['inventoryItems', 'cashbookEntries']],
  ['/v1/inventory/sale', CASHBOOK],
  ['/v1/inventory/hunt-sale', CASHBOOK],
  ['/v1/mvp-grade/history', ['mvpGradeHistory']],
  ['/v1/mvp-grade/ask', ['mvpGradeHistory', 'accountSettings']],
  ['/v1/mvp-grade/weekly-check', ['accountSettings']],
  ['/v1/settings/data-start-date', ['accountSettings', 'bossProfitEntries']],
  ['/v1/settings/tracking-mode', ['accountSettings', 'manualTrackedItems']],
  ['/v1/settings/bar-order', ['accountSettings', 'bottomBarSubPageOrders']],
  ['/v1/character/tracked', TRACKED],
  ['/v1/character/setup', TRACKED],
  [
    '/v1/character/world-leap',
    ['trackedCharacters', 'characterWorldLeaps', 'bossSplitSettings', 'manualTrackedItems'],
  ],
  ['/v1/character/maple-id-name', ['mapleIdNames']],
  ['/v1/character/untrack-account', ['trackedCharacters']],
  ['/v1/character/restore-tracked', TRACKED],
  ['/v1/today/quick-links', ['accountSettings']],
  ['/v1/today/figure-motion', ['representativeCharacterMotions']],
  ['/v1/stats/cumulative-start', ['accountSettings']],
  ['/v1/utility/calculator-record', ['bossProfitCalculatorRecords']],
  ['/v1/utility/calculator-record-remove', ['bossProfitCalculatorRecords']],
  ['/v1/party-appointments/save', ['parties', 'partyAppointments']],
  ['/v1/party-appointments/remove', ['parties', 'partyAppointments']],
]

// 이 파일의 앱은 컨트롤러를 바로 올려서, 기능 모듈이 `AppModule` 에서 빠져도 아래 테스트가 통과한다. 빠지면 그 기능의 저장은 404 다.
it('저장 경로를 가진 기능 모듈이 모두 앱 모듈에 들어 있다', () => {
  const imported = Reflect.getMetadata('imports', AppModule) as unknown[]

  for (const module of [
    CashbookModule,
    ItemDropModule,
    BossProfitModule,
    BossSchedulerModule,
    ContentSchedulerModule,
    InventoryModule,
    MvpGradeModule,
    SettingsModule,
    CharacterModule,
    TodayModule,
    StatsModule,
    UtilityModule,
    PartyAppointmentsModule,
  ]) {
    expect(imported).toContain(module)
  }
})

describe('기능마다의 저장 경로', () => {
  let app: NestFastifyApplication
  let slots: ManualSaveSlots
  const sessions = { findIdentity: jest.fn() }
  const users = { upsertByMapleId: jest.fn(), deletionRequestedAt: jest.fn() }
  const saves = { save: jest.fn() }
  const headers = { authorization: 'Bearer S' }
  const records = [{ table: 'cashbookEntries', action: 'delete', row: { id: 'r1' } }]
  const post = (url: string, payload: unknown = { records }) =>
    app.inject({ method: 'POST', url, headers, payload: payload as object })

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [
        CashbookController,
        ItemDropController,
        BossProfitController,
        BossSchedulerController,
        ContentSchedulerController,
        InventoryController,
        MvpGradeController,
        SettingsController,
        CharacterController,
        TodayController,
        StatsController,
        UtilityController,
        PartyAppointmentsController,
        PlainController,
      ],
      providers: [
        IdentityGuard,
        ManualSaveGuard,
        ManualSaveSlots,
        ManualSaveReceiver,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'SYNC_PUSH_PULL_WAIT_MS'
                ? WAIT_MS
                : key === 'MANUAL_SAVE_TIME_LIMIT_MS'
                  ? TIME_LIMIT_MS
                  : 1,
          },
        },
        { provide: SessionsRepository, useValue: sessions },
        { provide: UsersRepository, useValue: users },
        { provide: ManualSaveRepository, useValue: saves },
      ],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({ bodyLimit: APP_BODY_LIMIT_BYTES }),
    )
    registerSaveBody(app)
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
    slots = moduleRef.get(ManualSaveSlots)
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
    saves.save.mockReset().mockResolvedValue({ ok: true, results: [{ recordId: 'r1', id: 'r1' }] })
  })

  it.each(ROUTES)('%s 는 자기가 받는 표만 실어 저장에 넘긴다', async (path, tables) => {
    const response = await post(path)

    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ results: [{ recordId: 'r1', id: 'r1' }] })
    expect(saves.save).toHaveBeenCalledWith(IDENTITY, records, tables, expect.any(Number))
  })

  // 자리를 기다린 시간도 기기가 기다리는 10초에 든다. 저장을 시작한 때부터 세면 자리를 오래 기다린 저장이 10초를 넘겨 적힌다.
  it('시간 한도는 요청이 도착한 때부터 세어 저장에 넘긴다', async () => {
    let finish: (value: unknown) => void = () => undefined
    saves.save.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const running = post('/v1/cashbook/income')
    await new Promise((resolve) => setTimeout(resolve, 50))
    const arrived = Date.now()
    const waited = post('/v1/inventory/add')
    await new Promise((resolve) => setTimeout(resolve, 100))
    finish({ ok: true, results: [] })
    await running
    await waited

    const [, , , deadline] = saves.save.mock.calls[1] as [unknown, unknown, unknown, number]
    expect(deadline).toBeGreaterThanOrEqual(arrived + TIME_LIMIT_MS)
    expect(deadline).toBeLessThan(arrived + TIME_LIMIT_MS + 100)
  })

  // 기기는 오류로 답한 저장을 다시 보내지 않고 실패로 알린다. 서버에는 아무것도 적히지 않았다.
  it('저장이 시간 한도를 넘겼으면 503 으로 답한다', async () => {
    saves.save.mockResolvedValue({ ok: false, kind: 'overdue' })

    const response = await post('/v1/cashbook/income')

    expect(response.statusCode).toBe(503)
    expect(slots.active).toBe(0)
  })

  it('신원이 없으면 401 이고 저장을 부르지 않는다', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/v1/cashbook/income',
      payload: { records },
    })

    expect(response.statusCode).toBe(401)
    expect(saves.save).not.toHaveBeenCalled()
  })

  it('기록이 없거나 상한을 넘으면 400 이고 저장을 부르지 않는다', async () => {
    const over = Array.from({ length: MANUAL_SAVE_RECORD_LIMIT + 1 }, () => records[0])

    expect((await post('/v1/cashbook/income', { records: [] })).statusCode).toBe(400)
    expect((await post('/v1/cashbook/income', { records: over })).statusCode).toBe(400)
    expect(saves.save).not.toHaveBeenCalled()
  })

  // 추적하는 캐릭터 모두의 추적 항목을 한 번에 바꾸는 저장은 앱 전체의 본문 상한을 넘는다.
  it('저장 경로만 앱 전체의 본문 상한보다 큰 본문을 받고, 저장 경로의 상한을 넘으면 413 이다', async () => {
    const padded = (bytes: number) => ({ records: [{ ...records[0], pad: 'x'.repeat(bytes) }] })
    const big = padded(APP_BODY_LIMIT_BYTES + 1)

    expect((await post('/v1/settings/tracking-mode', big)).statusCode).toBe(200)
    expect((await post('/v1/plain', big)).statusCode).toBe(413)
    expect(
      (await post('/v1/settings/tracking-mode', padded(SAVE_BODY_LIMIT_BYTES))).statusCode,
    ).toBe(413)
  })

  it('받지 않는 표나 틀린 모양은 400 과 그 기록으로 답한다', async () => {
    saves.save.mockResolvedValue({ ok: false, kind: 'invalid', recordId: 'r1', reason: '틀렸다' })

    const response = await post('/v1/cashbook/income')

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual(expect.objectContaining({ recordId: 'r1', reason: '틀렸다' }))
  })

  // 기기는 코드로 다른 기기가 먼저 적었는지 지웠는지를 갈라 알린다.
  it('거절은 409 와 거절된 기록 · 코드로 답한다', async () => {
    saves.save.mockResolvedValue({
      ok: false,
      kind: 'rejected',
      recordId: 'r1',
      code: 'record_deleted',
      reason: '다른 기기에서 지운 기록이다',
    })

    const response = await post('/v1/cashbook/edit')

    expect(response.statusCode).toBe(409)
    expect(response.json()).toEqual(
      expect.objectContaining({ recordId: 'r1', code: 'record_deleted' }),
    )
  })

  it('저장이 끝나면 거절이든 오류든 자리를 돌려준다', async () => {
    saves.save.mockResolvedValueOnce({ ok: false, kind: 'invalid', recordId: null, reason: 'x' })
    await post('/v1/cashbook/income')
    saves.save.mockRejectedValueOnce(new Error('DB 가 끊겼다'))
    const failed = await post('/v1/cashbook/income')

    expect(failed.statusCode).toBe(500)
    expect(slots.active).toBe(0)
  })

  // 테스트의 자리는 하나다. 묶음 올리기와 자리를 함께 쓰지 않아도 저장끼리는 상한이 있어야 연결 풀을 다 잡지 않는다.
  it('자리가 없으면 잠깐 기다리고, 그래도 없으면 503 과 Retry-After 로 답한다', async () => {
    let finish: (value: unknown) => void = () => undefined
    saves.save.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const running = post('/v1/cashbook/income')
    await new Promise((resolve) => setTimeout(resolve, 50))

    const refused = await post('/v1/inventory/add')

    expect(refused.statusCode).toBe(503)
    expect(Number(refused.headers['retry-after'])).toBeGreaterThanOrEqual(2)
    finish({ ok: true, results: [] })
    expect((await running).statusCode).toBe(200)
  })
})
