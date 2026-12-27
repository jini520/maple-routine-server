import { getEventListeners } from 'node:events'

import type { NexonBucket } from './nexon-bucket'
import { NexonFriendsClient } from './nexon-friends.client'

const never = new AbortController().signal

function build() {
  const bucket = {
    run: jest.fn((_platform: string, _signal: AbortSignal, fn: () => Promise<unknown>) => fn()),
    drain: jest.fn(),
  }
  const client = new NexonFriendsClient(bucket as unknown as NexonBucket)
  return { client, bucket }
}

/** 부를 때마다 새 Response 다. 본문은 한 번만 읽히므로 같은 것을 두 번 주면 두 번째가 깨진다. */
function answer(status: number, body: string): () => Promise<Response> {
  return () => Promise.resolve(new Response(body, { status }))
}

describe('NexonFriendsClient', () => {
  const fetchMock = jest.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    globalThis.fetch = fetchMock
  })
  afterEach(() => jest.useRealTimers())

  /** 요청의 signal 이 끊길 때까지 답하지 않는 넥슨 */
  const hanging = (_url: string, init: RequestInit) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')))
    })

  it('Bearer 와 경로로 넥슨을 부르고 status 와 본문 Buffer 를 돌려준다', async () => {
    fetchMock.mockImplementation(answer(200, '{"count":0}'))
    const { client, bucket } = build()

    const page = await client.page(
      'ios',
      'AT',
      '/maplestory/v1/history/cube?count=1000&date=2026-10-01',
      never,
    )

    expect(page.status).toBe(200)
    expect(page.body.toString()).toBe('{"count":0}')
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(
      'https://open.api.nexon.com/maplestory/v1/history/cube?count=1000&date=2026-10-01',
    )
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer AT')
    expect(bucket.run).toHaveBeenCalledWith('ios', never, expect.any(Function))
  })

  it('429 면 버킷을 비우고 한 번만 다시 하고, 두 번째 429 는 그대로 돌려준다', async () => {
    fetchMock
      .mockImplementationOnce(answer(429, '{}'))
      .mockImplementationOnce(answer(200, '{"count":1}'))
    const { client, bucket } = build()

    const page = await client.page('android', 'AT', '/x', never)
    expect(page.status).toBe(200)
    expect(bucket.drain).toHaveBeenCalledWith('android')

    fetchMock.mockReset()
    fetchMock.mockImplementation(answer(429, '{}'))
    const again = await client.page('android', 'AT', '/x', never)
    expect(again.status).toBe(429)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('닿지 못하면 status 0 이다', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))
    const { client } = build()

    const page = await client.page('ios', 'AT', '/x', never)

    expect(page).toEqual({ status: 0, body: Buffer.alloc(0) })
  })

  // 매달린 쪽 하나가 회차 슬롯을 끝없이 쥐지 않게 한다.
  it('넥슨이 10초 동안 답하지 않으면 요청을 끊고 status 0 이다', async () => {
    jest.useFakeTimers()
    fetchMock.mockImplementation(hanging)
    const { client } = build()
    const settled = jest.fn()

    const pending = client.page('ios', 'AT', '/x', never)
    void pending.then(settled)
    await jest.advanceTimersByTimeAsync(9_999)
    expect(settled).not.toHaveBeenCalled()

    await jest.advanceTimersByTimeAsync(1)
    expect(await pending).toEqual({ status: 0, body: Buffer.alloc(0) })
  })

  // 회차 하나가 signal 하나로 수백 쪽을 부른다. 쪽마다 남기면 회차가 끝날 때까지 쌓인다.
  it('쪽이 끝나면 회차의 signal 에 건 리스너와 시간 제한 타이머를 걷는다', async () => {
    jest.useFakeTimers()
    fetchMock
      .mockImplementationOnce(answer(200, '{"count":0}'))
      .mockRejectedValueOnce(new TypeError('fetch failed'))
    const { client } = build()
    const ctrl = new AbortController()

    await client.page('ios', 'AT', '/x', ctrl.signal)
    await client.page('ios', 'AT', '/x', ctrl.signal)

    expect(getEventListeners(ctrl.signal, 'abort')).toHaveLength(0)
    expect(jest.getTimerCount()).toBe(0)
  })

  it('signal 이 끊기면 거절한다', async () => {
    const ctrl = new AbortController()
    fetchMock.mockImplementation(hanging)
    const { client } = build()

    const pending = client.page('ios', 'AT', '/x', ctrl.signal)
    ctrl.abort()

    await expect(pending).rejects.toThrow()
  })
})
