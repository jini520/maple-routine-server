import type { ConfigService } from '@nestjs/config'

import type { NexonOpenApiClient } from '../../clients/nexon-open-api.client'
import type { Env } from '../../config/env.schema'
import { NexonProxyService, QUEUE_SECONDS } from './nexon-proxy.service'

const BASIC = '/maplestory/v1/character/basic?ocid=a1b2c3d4e5f60718293a4b5c6d7e8f90'

function serviceOf(rps: number, forward: jest.Mock): NexonProxyService {
  const config = { get: () => rps } as unknown as ConfigService<Env, true>
  return new NexonProxyService({ enabled: true, forward } as unknown as NexonOpenApiClient, config)
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// 줄 세우기는 Bottleneck 의 타이머로 돈다. Bottleneck 은 저장소 일마다 0ms 타이머를 거쳐, 가짜 타이머로는 멈춘다.
describe('NexonProxyService', () => {
  it('기다리는 요청이 초당 수의 몇 초 몫을 넘으면 넥슨을 부르지 않고 503 이고, 하나가 나가면 한 자리가 빈다', async () => {
    const forward = jest.fn().mockResolvedValue({ status: 200, body: '{}' })
    const service = serviceOf(1, forward)
    const limit = 1 * QUEUE_SECONDS

    const answers = Array.from({ length: limit + 2 }, () => service.request(BASIC))
    const overflow = await Promise.all(answers.slice(limit))
    expect(overflow.map((answer) => answer.status)).toEqual([503, 503])

    expect((await answers[0]).status).toBe(200)
    const again = service.request(BASIC)
    expect((await service.request(BASIC)).status).toBe(503)
    expect(await Promise.race([again, sleep(50).then(() => 'waiting')])).toBe('waiting')
    expect(forward).toHaveBeenCalledTimes(1)

    await service.onModuleDestroy()
    expect((await again).status).toBe(504)
  })

  it('넥슨이 429 를 주면 그 초의 남은 몫을 비워 다음 요청이 다음 초까지 기다린다', async () => {
    const started: number[] = []
    const forward = jest.fn().mockImplementation(() => {
      started.push(Date.now())
      return Promise.resolve(
        started.length === 1
          ? { status: 429, body: '{"error":{"name":"OPENAPI00007"}}' }
          : { status: 200, body: '{}' },
      )
    })
    const service = serviceOf(10, forward)

    expect((await service.request(BASIC)).status).toBe(429)
    expect((await service.request(BASIC)).status).toBe(200)

    // 비우지 않으면 남은 토큰으로 1초 ÷ 초당 수(100ms) 뒤에 나간다.
    expect(started[1] - started[0]).toBeGreaterThanOrEqual(500)
    await service.onModuleDestroy()
  })
})
