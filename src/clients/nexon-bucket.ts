import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { abortError } from '../common/abort-error'
import type { Env } from '../config/env.schema'
import type { Platform } from './nexon-open-id.client'

/** 429 를 받은 뒤 새 요청을 내보내지 않는 시간. 넥슨의 한도가 1초 단위다 */
const DRAIN_MS = 1000

/**
 * 자격 쌍마다 넥슨 요청 사이에 간격을 두는 곳. 넥슨 fetch 는 여기서 차례를 받아야 나간다.
 *
 * 동시 회차 상한만으로는 넥슨의 초당 한도(프렌즈 API, 애플리케이션마다 1,000)가 안 지켜진다. 작은 쪽은 왕복 30ms 로
 * 돌아 소켓 160개가 초당 5,000건을 넘긴다. 공지 폴러는 API 키라 한도가 달라 여기를 안 거친다.
 *
 * 간격은 1초 ÷ 초당 수다. 1초마다 한꺼번에 채우면 한 초의 끝과 다음 초의 처음에 몰려, 경계를 낀 1초에 초당 수의 두 배가 나간다.
 * 간격은 내보내기로 잡아 둔 시각으로 잰다. 타이머가 늦게 돌아 이웃한 두 요청이 붙어 나가도 그 뒤 요청의 시각은 당겨지지 않는다.
 */
@Injectable()
export class NexonBucket {
  private readonly gapMs: number
  /** 플랫폼마다 다음 요청을 내보낼 수 있는 시각 */
  private readonly nextAt = new Map<Platform, number>()

  constructor(config: ConfigService<Env, true>) {
    this.gapMs = 1000 / config.get('FRIENDS_NEXON_RPS', { infer: true })
  }

  /** 차례가 오면 fn 을 부른다. 기다리는 동안 signal 이 끊기면 바로 거절하고 fn 은 안 부른다. */
  run<T>(platform: Platform, signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
    if (signal.aborted) return Promise.reject(abortError())
    const now = Date.now()
    const at = Math.max(now, this.nextAt.get(platform) ?? 0)
    this.nextAt.set(platform, at + this.gapMs)
    // 타이머는 1ms 보다 짧게 기다리지 못한다.
    if (at - now < 1) return fn()
    // 올려서 기다린다. 내려서 기다리면 잡아 둔 시각보다 먼저 나간다.
    const waitMs = Math.ceil(at - now)
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer)
        reject(abortError())
      }
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort)
        fn().then(resolve, reject)
      }, waitMs)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** 지금부터 1초 동안 그 플랫폼의 새 요청을 내보내지 않는다. 429 뒤에 쓴다. 이미 시각을 받은 요청은 그 시각에 나간다. */
  drain(platform: Platform): void {
    const until = Date.now() + DRAIN_MS
    this.nextAt.set(platform, Math.max(this.nextAt.get(platform) ?? 0, until))
  }
}
