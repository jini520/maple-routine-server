import { UsageDashboardService } from './usage-dashboard.service'

// 지금은 한국 시각 11월 5일 12시다. 이틀 기간이면 11월 4일 · 5일(오늘)이고 앞 기간은 2일 · 3일이다.
const NOW = new Date('2026-11-05T03:00:00Z')
const PERIOD = { since: new Date('2026-11-03T15:00:00Z'), until: new Date('2026-11-05T15:00:00Z') }
const PREVIOUS = {
  since: new Date('2026-11-01T15:00:00Z'),
  until: new Date('2026-11-03T15:00:00Z'),
}

function makeService() {
  const usage = {
    dailyCounts: jest.fn().mockResolvedValue([]),
    dailyActions: jest.fn().mockResolvedValue([]),
    tutorialCounts: jest.fn().mockResolvedValue([]),
    visitorCount: jest.fn().mockResolvedValue(0),
    composition: jest.fn().mockResolvedValue({ platform: [], identity: [], version: [] }),
    visitHours: jest.fn().mockResolvedValue([]),
    screenStats: jest.fn().mockResolvedValue([]),
    screenDaily: jest.fn().mockResolvedValue([]),
  }
  const users = {
    countActive: jest.fn().mockResolvedValue(0),
    createdDaily: jest.fn().mockResolvedValue([]),
  }
  const notices = { sentDaily: jest.fn().mockResolvedValue([]) }
  const service = new UsageDashboardService(usage as never, users as never, notices as never)
  return { service, usage, users, notices }
}

const sameRange = (range: { since: Date; until: Date }): unknown =>
  expect.objectContaining({ since: range.since, until: range.until })

describe('사용자 대시보드', () => {
  it('사건이 없는 날도 0 으로 채우고, 그 날 보낸 알림을 앱 공지와 게임 알림으로 나눈다', async () => {
    const { service, usage, users, notices } = makeService()
    usage.dailyCounts.mockResolvedValue([{ day: '2026-11-05', visitors: 5, visits: 7, views: 9 }])
    users.createdDaily.mockResolvedValue([{ day: '2026-11-04', created: 2, active: 2 }])
    notices.sentDaily.mockResolvedValue([
      { day: '2026-11-05', kind: 'app', count: 1 },
      { day: '2026-11-05', kind: 'game', count: 2 },
      { day: '2026-11-05', kind: 'cashshop', count: 3 },
    ])

    const result = await service.forUsers(2, undefined, NOW)

    expect(result.daily).toEqual([
      { day: '2026-11-04', visitors: 0, fresh: 2, alerts: { app: 0, game: 0, kinds: {} } },
      {
        day: '2026-11-05',
        visitors: 5,
        fresh: 0,
        alerts: { app: 1, game: 5, kinds: { game: 2, cashshop: 3 } },
      },
    ])
  })

  // 사건은 2026-11-04 부터 쌓였다. 그 전 기간과 맞대면 모든 칸이 늘어난 것처럼 보인다.
  it('앞 기간에 방문자가 없으면 증감을 모두 비운다', async () => {
    const { service, usage, users } = makeService()
    usage.visitorCount.mockImplementation(async (range: { since: Date }) =>
      range.since.getTime() === PERIOD.since.getTime() ? 8 : 0,
    )
    users.countActive.mockResolvedValue(10)

    const { tiles } = await service.forUsers(2, undefined, NOW)

    expect(tiles.period).toEqual({ value: 8, delta: null })
    expect(tiles.total.delta).toBeNull()
    expect(tiles.fresh.delta).toBeNull()
  })

  it('전체 사용자의 증감은 기간 첫날 앞에 만든 사람과 맞댄다', async () => {
    const { service, usage, users } = makeService()
    usage.visitorCount.mockResolvedValue(3)
    users.countActive.mockImplementation(async (before?: Date) => (before ? 7 : 10))

    const { tiles } = await service.forUsers(2, undefined, NOW)

    expect(tiles.total.value).toBe(10)
    expect(tiles.total.delta).toBe(3)
    expect(users.countActive).toHaveBeenCalledWith(PERIOD.since)
  })

  // users 에는 플랫폼이 없다. 사건으로 세는 값만 그 플랫폼으로 센다.
  it('플랫폼을 고르면 사건으로 세는 질의에만 넘긴다', async () => {
    const { service, usage, users } = makeService()

    await service.forUsers(2, 'ios', NOW)

    expect(usage.dailyCounts).toHaveBeenCalledWith(sameRange(PERIOD), { platform: 'ios' })
    expect(usage.visitorCount).toHaveBeenCalledWith(sameRange(PREVIOUS), { platform: 'ios' })
    expect(usage.composition).toHaveBeenCalledWith(sameRange(PERIOD), { platform: 'ios' })
    expect(usage.visitHours).toHaveBeenCalledWith(sameRange(PERIOD), { platform: 'ios' })
    expect(users.createdDaily).toHaveBeenCalledWith(sameRange(PERIOD))
  })
})

describe('사용 로그 대시보드', () => {
  it('동작 칸은 두 기간에 나온 이름을 모두 싣고, 앞 기간에 없던 동작의 증감은 지금 횟수다', async () => {
    const { service, usage } = makeService()
    usage.visitorCount.mockResolvedValue(4)
    usage.dailyActions.mockImplementation(async (range: { since: Date }) =>
      range.since.getTime() === PERIOD.since.getTime()
        ? [{ day: '2026-11-05', name: 'drop-save', count: 3 }]
        : [{ day: '2026-11-03', name: 'cashbook-add', count: 2 }],
    )

    const result = await service.forUsage(2, NOW)

    expect(result.metrics.filter((m) => m.key.startsWith('action:'))).toEqual([
      { key: 'action:cashbook-add', label: '가계부 기록', total: 0, delta: -2 },
      { key: 'action:drop-save', label: '드롭 저장', total: 3, delta: 3 },
    ])
    expect(result.daily[1].actions).toEqual({ 'drop-save': 3 })
  })

  it('화면에 머리 줄 제목을 붙이고, 지난 7일 방문자를 그 전 7일과 맞댄 비율로 낸다', async () => {
    const { service, usage } = makeService()
    const recent = new Date('2026-10-29T15:00:00Z')
    const before = new Date('2026-10-22T15:00:00Z')
    usage.screenStats.mockImplementation(async (range: { since: Date }) => {
      if (range.since.getTime() === recent.getTime())
        return [
          { name: 'Boss', visitors: 12, views: 20, medianMs: 1000 },
          { name: 'NewScreen', visitors: 3, views: 3, medianMs: 500 },
        ]
      if (range.since.getTime() === before.getTime())
        return [{ name: 'Boss', visitors: 10, views: 15, medianMs: 1000 }]
      return [
        { name: 'Boss', visitors: 30, views: 50, medianMs: 1200 },
        { name: 'NewScreen', visitors: 3, views: 3, medianMs: 500 },
      ]
    })

    const { screens } = await service.forUsage(2, NOW)

    expect(screens).toEqual([
      {
        name: 'Boss',
        label: '보스 스케줄러',
        visitors: 30,
        views: 50,
        medianMs: 1200,
        recentChange: 20,
      },
      { name: 'NewScreen', label: null, visitors: 3, views: 3, medianMs: 500, recentChange: null },
    ])
  })

  // 앱이 동작을 더해도 서버를 먼저 배포하지 않아도 된다.
  it('이름 표에 없는 동작은 보낸 이름을 그대로 보인다', async () => {
    const { service, usage } = makeService()
    usage.dailyActions.mockResolvedValue([{ day: '2026-11-05', name: 'new-action', count: 1 }])

    const { metrics } = await service.forUsage(2, NOW)

    expect(metrics.map((m) => m.label)).toContain('new-action')
  })

  it('튜토리얼은 기록이 없어도 표의 차례로 한 줄씩 내고, 표에 없는 튜토리얼은 맨 아래에 붙인다', async () => {
    const { service, usage } = makeService()
    usage.tutorialCounts.mockResolvedValue([
      { kind: 'shown', tutorial: 'new-guide', place: null, people: 2 },
      { kind: 'shown', tutorial: 'boss-profit', place: null, people: 9 },
      { kind: 'decline', tutorial: 'boss-profit', place: null, people: 4 },
      { kind: 'start', tutorial: 'boss-profit', place: null, people: 6 },
      { kind: 'done', tutorial: 'boss-profit', place: null, people: 3 },
      { kind: 'exit', tutorial: 'boss-profit', place: null, people: 2 },
    ])

    const { tutorials } = await service.forUsage(2, NOW)

    expect(usage.tutorialCounts).toHaveBeenCalledWith(sameRange(PERIOD))
    expect(tutorials.map((t) => t.label)).toEqual([
      'today',
      '보스 관리',
      '보스 수입',
      '주간 보스 수입 계산기',
      '파티 스케줄',
      '사냥 수입',
      '계정 관리',
      'new-guide',
    ])
    expect(tutorials[2]).toEqual({
      name: 'boss-profit',
      label: '보스 수입',
      shown: 9,
      declined: 4,
      started: 6,
      done: 3,
      exited: 2,
      places: [],
    })
    expect(tutorials[0]).toMatchObject({ name: 'today', shown: 0, started: 0, places: [] })
  })

  // 글자로 줄 세우면 1-10 이 1-2 앞에 선다.
  it('튜토리얼의 단계와 동작을 숫자 차례로 놓고, 같은 곳의 건너뜀 · 종료 · 오류를 한 줄에 모은다', async () => {
    const { service, usage } = makeService()
    usage.tutorialCounts.mockResolvedValue([
      { kind: 'exit', tutorial: 'today', place: '2-1', people: 1 },
      { kind: 'skip', tutorial: 'today', place: '1-10', people: 2 },
      { kind: 'skip', tutorial: 'today', place: '1-2', people: 3 },
      { kind: 'exit', tutorial: 'today', place: '1-2', people: 4 },
      { kind: 'lost', tutorial: 'today', place: '1-2', people: 5 },
    ])

    const { tutorials } = await service.forUsage(2, NOW)

    expect(tutorials[0].places).toEqual([
      { place: '1-2', skipped: 3, exited: 4, lost: 5 },
      { place: '1-10', skipped: 2, exited: 0, lost: 0 },
      { place: '2-1', skipped: 0, exited: 1, lost: 0 },
    ])
  })
})
