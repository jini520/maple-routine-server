import { getEventListeners } from 'node:events'

import type { ConfigService } from '@nestjs/config'

import type { Env } from '../config/env.schema'
import { NexonBucket } from './nexon-bucket'

function bucketOf(rps: number): NexonBucket {
  return new NexonBucket({ get: () => rps } as unknown as ConfigService<Env, true>)
}

const never = new AbortController().signal
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('NexonBucket', () => {
  it('같은 플랫폼은 버킷 하나이고, 요청 사이에 1초 ÷ 초당 수의 간격을 둔다', async () => {
    const bucket = bucketOf(2)
    const t0 = Date.now()
    const started: number[] = []
    await Promise.all(
      [1, 2, 3].map(() =>
        bucket.run('ios', never, async () => {
          started.push(Date.now() - t0)
        }),
      ),
    )
    expect(started[0]).toBeLessThan(200)
    expect(started[1]).toBeGreaterThanOrEqual(450)
    expect(started[2]).toBeGreaterThanOrEqual(900)
  })

  // 1초마다 한꺼번에 채우기만 하면 한 초의 끝과 다음 초의 처음에 몰려, 경계를 낀 1초에 초당 수의 두 배가 나간다.
  // 간격이 1초 ÷ 초당 수보다 좁아지지 않으면 어느 1초를 잘라 봐도 초당 수 남짓이다.
  it('토큰이 남아 있어도 요청 사이 간격을 1초 ÷ 초당 수보다 좁히지 않는다', async () => {
    const rps = 10
    const bucket = bucketOf(rps)
    const started: number[] = []
    await Promise.all(
      Array.from({ length: rps + 5 }, () =>
        bucket.run('ios', never, async () => {
          started.push(Date.now())
        }),
      ),
    )
    // 이웃한 두 시각의 간격은 앞 요청이 늦게 시작하면 좁아 보인다(버킷은 예약한 시각으로 간격을 잰다). 그래서 전체 폭을 본다.
    // 타이머와 Date.now 의 1ms 반올림만 봐준다.
    const span = (started.at(-1) ?? 0) - (started[0] ?? 0)
    expect(span).toBeGreaterThanOrEqual((started.length - 1) * (1000 / rps) - 2)
  }, 10_000)

  it('플랫폼이 다르면 버킷이 다르다', async () => {
    const bucket = bucketOf(1)
    const t0 = Date.now()
    const started: number[] = []
    const tick = async () => {
      started.push(Date.now() - t0)
    }
    await Promise.all([bucket.run('ios', never, tick), bucket.run('android', never, tick)])
    expect(Math.max(...started)).toBeLessThan(200)
  })

  it('이미 끊긴 signal 이면 부르지 않고 거절한다', async () => {
    const bucket = bucketOf(10)
    const fn = jest.fn()
    await expect(bucket.run('ios', AbortSignal.abort(), fn)).rejects.toThrow()
    expect(fn).not.toHaveBeenCalled()
  })

  it('기다리는 동안 끊기면 바로 거절하고 fn 은 안 불린다', async () => {
    const bucket = bucketOf(1)
    const ctrl = new AbortController()
    void bucket.run('ios', never, () => sleep(10))
    const fn = jest.fn().mockResolvedValue(undefined)
    const queued = bucket.run('ios', ctrl.signal, fn)
    ctrl.abort()
    await expect(queued).rejects.toThrow()
    await sleep(1200)
    expect(fn).not.toHaveBeenCalled()
  })

  // 회차 하나가 signal 하나로 수백 쪽을 부른다. 쪽마다 리스너를 남기면 회차가 끝날 때까지 쌓인다.
  it('기다리다 나간 요청은 signal 에 건 리스너를 남기지 않는다', async () => {
    const bucket = bucketOf(50)
    const ctrl = new AbortController()

    await Promise.all(
      Array.from({ length: 5 }, () => bucket.run('ios', ctrl.signal, async () => undefined)),
    )

    expect(getEventListeners(ctrl.signal, 'abort')).toHaveLength(0)
  })

  // 넥슨의 한도는 1초 단위다. 429 를 받은 뒤 곧바로 다시 내보내면 같은 1초에 또 걸린다.
  it('drain 뒤 1초 동안은 그 플랫폼의 새 요청을 내보내지 않고, 다른 플랫폼은 그대로 내보낸다', async () => {
    const bucket = bucketOf(5)
    bucket.drain('ios')
    const t0 = Date.now()
    const started: Record<string, number> = {}
    await Promise.all(
      (['ios', 'android'] as const).map((platform) =>
        bucket.run(platform, never, async () => {
          started[platform] = Date.now() - t0
        }),
      ),
    )
    expect(started.ios).toBeGreaterThanOrEqual(990)
    expect(started.android).toBeLessThan(200)
  })
})
