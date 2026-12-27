import { ReloginRequired } from '../auth/token.service'
import type { StreamTask } from './friends.dto'
import { heldToken, type PageResult, type RunOptions, runStream, TOKEN_HOLD_MS } from './stream-run'

function page(body: string, status = 200): PageResult {
  return { status, body: Buffer.from(body) }
}

function sinkOf() {
  const lines: string[] = []
  return {
    lines,
    write: jest.fn(async (line: Buffer) => {
      lines.push(line.toString())
    }),
  }
}

function parsed(lines: string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as Record<string, unknown>)
}

const cube = (date: string): StreamTask => ({ kind: 'cube', date })
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function build(over: Partial<RunOptions> = {}): RunOptions {
  return {
    tasks: [],
    fanout: 4,
    deadlineMs: 120_000,
    maxBytes: 16 * 1024 * 1024,
    maxPages: 50,
    signal: new AbortController().signal,
    now: () => Date.now(),
    tokenFor: async () => 'AT',
    tokenRejected: async () => undefined,
    fetchPage: async () => page('{"count":0}'),
    sink: sinkOf(),
    ...over,
  }
}

describe('runStream', () => {
  it('작업마다 쪽을 줄로 흘리고 커서가 끝나면 done 이다. 다 끝나면 end 는 done 이다', async () => {
    const sink = sinkOf()
    const fetchPage = jest.fn(async () => page('{"count":1,"next_cursor":"","cube_history":[]}'))

    const summary = await runStream(
      build({ tasks: [cube('2026-10-01'), cube('2026-10-02')], fetchPage, sink }),
    )

    const lines = parsed(sink.lines)
    const of = (date: string) => lines.filter((l) => l.date === date)
    expect(of('2026-10-01').map((l) => l.t)).toEqual(['page', 'done'])
    expect(of('2026-10-02').map((l) => l.t)).toEqual(['page', 'done'])
    expect(of('2026-10-01')[0]).toMatchObject({ n: 1, body: { count: 1 } })
    expect(of('2026-10-01')[1]).toMatchObject({ pages: 1 })
    expect(lines.at(-1)).toEqual({ t: 'end', reason: 'done' })
    expect(summary).toMatchObject({ reason: 'done', tasks: 2, done: 2, failed: 0, pages: 2 })
    expect(summary.bytes).toBe(
      2 * Buffer.byteLength('{"count":1,"next_cursor":"","cube_history":[]}'),
    )
  })

  it('커서가 있으면 다음 쪽을 cursor 로 부른다', async () => {
    const sink = sinkOf()
    const fetchPage = jest.fn(async (_task: StreamTask, cursor: string | null) =>
      page(cursor === null ? '{"next_cursor":"C2"}' : '{"next_cursor":""}'),
    )
    const task = cube('2026-10-01')

    await runStream(build({ tasks: [task], fetchPage, sink }))

    expect(fetchPage.mock.calls.map((c) => c[1])).toEqual([null, 'C2'])
    expect(fetchPage).toHaveBeenCalledWith(task, null, 'AT', expect.any(AbortSignal))
    expect(parsed(sink.lines).map((l) => [l.t, l.n ?? l.pages])).toEqual([
      ['page', 1],
      ['page', 2],
      ['done', 2],
      ['end', undefined],
    ])
  })

  it('200 이 아니거나 JSON 이 아니면 body 없는 fail 이고 그 작업은 멈춘다', async () => {
    const sink = sinkOf()
    const fetchPage = jest.fn(async (task: StreamTask) =>
      task.kind === 'cube' ? page('{"error":1}', 500) : page('<html>'),
    )

    const summary = await runStream(
      build({ tasks: [cube('2026-10-01'), { kind: 'character-list' }], fetchPage, sink }),
    )

    const lines = parsed(sink.lines)
    expect(lines.find((l) => l.kind === 'cube')).toEqual({
      t: 'fail',
      kind: 'cube',
      date: '2026-10-01',
      status: 500,
    })
    expect(lines.find((l) => l.kind === 'character-list')).toEqual({
      t: 'fail',
      kind: 'character-list',
      status: 200,
    })
    expect(fetchPage).toHaveBeenCalledTimes(2)
    expect(summary).toMatchObject({ reason: 'done', done: 0, failed: 2, pages: 0, bytes: 0 })
  })

  it('동시에 여는 넥슨 요청은 fanout 까지다', async () => {
    let active = 0
    let peak = 0
    const fetchPage = jest.fn(async () => {
      active += 1
      peak = Math.max(peak, active)
      await sleep(5)
      active -= 1
      return page('{"count":0}')
    })
    const tasks = Array.from({ length: 10 }, (_, i) =>
      cube(`2026-10-${String(i + 1).padStart(2, '0')}`),
    )

    await runStream(build({ tasks, fanout: 2, fetchPage }))

    expect(peak).toBe(2)
    expect(fetchPage).toHaveBeenCalledTimes(10)
  })

  it('기한이 지나면 새 작업을 안 시작하고 진행 중은 끝까지 보내며 end 는 deadline 이다', async () => {
    let clock = 0
    const sink = sinkOf()
    const fetchPage = jest.fn(async (_task: StreamTask, cursor: string | null) => {
      if (cursor === null) {
        clock = 200_000
        return page('{"next_cursor":"C2"}')
      }
      return page('{"next_cursor":""}')
    })

    const summary = await runStream(
      build({
        tasks: [cube('2026-10-01'), cube('2026-10-02'), cube('2026-10-03')],
        fanout: 1,
        fetchPage,
        sink,
        now: () => clock,
      }),
    )

    expect(parsed(sink.lines).map((l) => [l.t, l.date])).toEqual([
      ['page', '2026-10-01'],
      ['page', '2026-10-01'],
      ['done', '2026-10-01'],
      ['end', undefined],
    ])
    expect(fetchPage).toHaveBeenCalledTimes(2)
    expect(summary).toMatchObject({ reason: 'deadline', done: 1, elapsedMs: 200_000 })
  })

  it('바이트 예산도 같고 end 는 budget 이다', async () => {
    const sink = sinkOf()
    const fetchPage = jest.fn(async () => page('{"count":1,"cube_history":[1,2,3]}'))

    const summary = await runStream(
      build({
        tasks: [cube('2026-10-01'), cube('2026-10-02')],
        fanout: 1,
        maxBytes: 10,
        fetchPage,
        sink,
      }),
    )

    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(parsed(sink.lines).at(-1)).toEqual({ t: 'end', reason: 'budget' })
    expect(summary).toMatchObject({ reason: 'budget', done: 1 })
  })

  it('토큰이 거절되면 end 는 relogin 이다', async () => {
    const sink = sinkOf()
    const tokenFor = jest
      .fn<Promise<string>, []>()
      .mockResolvedValueOnce('AT')
      .mockRejectedValue(new ReloginRequired('죽었다'))
    const fetchPage = jest.fn(async () => page('{"count":0}'))

    const summary = await runStream(
      build({
        tasks: [cube('2026-10-01'), cube('2026-10-02')],
        fanout: 1,
        tokenFor,
        fetchPage,
        sink,
      }),
    )

    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(parsed(sink.lines).at(-1)).toEqual({ t: 'end', reason: 'relogin' })
    expect(summary.reason).toBe('relogin')
  })

  // 토큰을 받을 때마다 세션 줄을 읽고 봉한 토큰을 연다. 작업이 12개인 회차가 세션 줄을 열 번쯤 읽었다.
  it('작업이 여럿인 회차는 받은 토큰을 30초 동안 다시 쓰고, 30초가 지난 뒤의 작업은 다시 받는다', async () => {
    let now = 1_000_000
    const read = jest
      .fn<Promise<string>, []>()
      .mockResolvedValueOnce('AT1')
      .mockResolvedValue('AT2')
    const used: string[] = []
    const fetchPage = jest.fn(async (_task: StreamTask, _cursor: string | null, token: string) => {
      used.push(token)
      // 셋째 작업을 마치면 30초가 지난다.
      if (used.length === 3) now += TOKEN_HOLD_MS
      return page('{"count":0}')
    })

    await runStream(
      build({
        tasks: ['01', '02', '03', '04', '05'].map((day) => cube(`2026-10-${day}`)),
        fanout: 1,
        now: () => now,
        tokenFor: heldToken(read, () => now),
        fetchPage,
      }),
    )

    expect(used).toEqual(['AT1', 'AT1', 'AT1', 'AT2', 'AT2'])
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('다시 받다가 로그인이 만료되면 쥐고 있던 토큰을 쓰지 않고 end 는 relogin 이다', async () => {
    let now = 1_000_000
    const sink = sinkOf()
    const read = jest
      .fn<Promise<string>, []>()
      .mockResolvedValueOnce('AT1')
      .mockRejectedValue(new ReloginRequired('세션이 없다'))
    const fetchPage = jest.fn(async () => {
      now += TOKEN_HOLD_MS
      return page('{"count":0}')
    })

    const summary = await runStream(
      build({
        tasks: [cube('2026-10-01'), cube('2026-10-02')],
        fanout: 1,
        now: () => now,
        tokenFor: heldToken(read, () => now),
        fetchPage,
        sink,
      }),
    )

    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(parsed(sink.lines).at(-1)).toEqual({ t: 'end', reason: 'relogin' })
    expect(summary.reason).toBe('relogin')
  })

  // 동의를 철회하면 넥슨이 저장한 토큰을 이 코드로 거절한다. fail 을 실으면 앱이 조회 실패로만 읽는다.
  it('넥슨이 토큰을 거절하면 fail 없이 세션을 지우고 end 는 relogin 이다', async () => {
    const sink = sinkOf()
    const tokenRejected = jest.fn(async () => undefined)
    const fetchPage = jest.fn(async () =>
      page('{"error":{"name":"OPENAPI00012","message":"The token is not valid."}}', 400),
    )

    const summary = await runStream(
      build({
        tasks: [cube('2026-10-01'), cube('2026-10-02')],
        fanout: 1,
        tokenRejected,
        fetchPage,
        sink,
      }),
    )

    expect(parsed(sink.lines)).toEqual([{ t: 'end', reason: 'relogin' }])
    expect(tokenRejected).toHaveBeenCalledTimes(1)
    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(summary).toMatchObject({ reason: 'relogin', failed: 0 })
  })

  it('토큰 거절이 아닌 400 은 code 를 실은 fail 이고 세션은 그대로다', async () => {
    const sink = sinkOf()
    const tokenRejected = jest.fn(async () => undefined)
    const fetchPage = jest.fn(async () => page('{"error":{"name":"OPENAPI00009"}}', 400))

    const summary = await runStream(
      build({ tasks: [cube('2026-10-01')], tokenRejected, fetchPage, sink }),
    )

    expect(parsed(sink.lines)[0]).toEqual({
      t: 'fail',
      kind: 'cube',
      date: '2026-10-01',
      status: 400,
      code: 'OPENAPI00009',
    })
    expect(tokenRejected).not.toHaveBeenCalled()
    expect(summary.reason).toBe('done')
  })

  it('sink 가 배수를 기다리는 동안 다음 쪽을 당기지 않는다', async () => {
    let release = () => {}
    const first = new Promise<void>((resolve) => {
      release = resolve
    })
    let writes = 0
    const sink = {
      write: jest.fn(() => {
        writes += 1
        return writes === 1 ? first : Promise.resolve()
      }),
    }
    const fetchPage = jest.fn(async (_task: StreamTask, cursor: string | null) =>
      page(cursor === null ? '{"next_cursor":"C2"}' : '{"next_cursor":""}'),
    )

    const run = runStream(build({ tasks: [cube('2026-10-01')], fanout: 1, fetchPage, sink }))
    await sleep(20)
    expect(fetchPage).toHaveBeenCalledTimes(1)

    release()
    await run
    expect(fetchPage).toHaveBeenCalledTimes(2)
  })

  it('signal 이 끊기면 end 없이 끝난다', async () => {
    const ctrl = new AbortController()
    const sink = sinkOf()
    const fetchPage = jest.fn(async () => {
      ctrl.abort()
      throw new Error('aborted')
    })

    const summary = await runStream(
      build({
        tasks: [cube('2026-10-01'), cube('2026-10-02')],
        fanout: 1,
        signal: ctrl.signal,
        fetchPage,
        sink,
      }),
    )

    expect(sink.lines).toEqual([])
    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(summary.reason).toBe('aborted')
  })

  it('쪽이 안전핀을 넘으면 status 0 의 fail 이다', async () => {
    const sink = sinkOf()
    const fetchPage = jest.fn(async () => page('{"next_cursor":"again"}'))

    const summary = await runStream(
      build({ tasks: [cube('2026-10-01')], maxPages: 2, fetchPage, sink }),
    )

    expect(fetchPage).toHaveBeenCalledTimes(2)
    expect(parsed(sink.lines).map((l) => l.t)).toEqual(['page', 'page', 'fail', 'end'])
    expect(parsed(sink.lines)[2]).toMatchObject({ status: 0 })
    expect(summary).toMatchObject({ failed: 1, pages: 2 })
  })
})
