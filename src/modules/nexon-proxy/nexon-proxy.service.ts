import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import Bottleneck from 'bottleneck'

import { errorNameOf } from '../../clients/nexon-error'
import { type NexonAnswer, NexonOpenApiClient } from '../../clients/nexon-open-api.client'
import type { Env } from '../../config/env.schema'

/** 줄에 세워 두는 몫의 초. 초당 수의 이만큼을 넘게 기다리면 넥슨에 닿기 전에 core 의 요청 시간이 끝난다. */
export const QUEUE_SECONDS = 10

/** 우리가 만드는 답. 몸체가 없고, core 는 코드 없는 5xx 를 넥슨에 못 닿은 것으로 읽는다. */
const BUSY: NexonAnswer = { status: 503, body: '' }
const KEY_REJECTED: NexonAnswer = { status: 502, body: '' }
const UNREACHABLE: NexonAnswer = { status: 504, body: '' }

/** 키가 무효라는 400 의 에러 이름. 00006 은 메이플스토리가 등록되지 않은 키다. */
const INVALID_KEY = new Set(['OPENAPI00005', 'OPENAPI00006'])

/**
 * 웹의 넥슨 로그인 사용자 대신 우리 키로 넥슨을 부르는 서비스.
 *
 * 이 길 전체를 초당 `NEXON_PROXY_RPS` 아래로 묶는다. 같은 키를 공지 목록과 결산 확인이 함께 쓰고 키의 상한은 초당 500건이다.
 */
@Injectable()
export class NexonProxyService implements OnModuleDestroy {
  private readonly logger = new Logger(NexonProxyService.name)
  private readonly limiter: Bottleneck
  private readonly maxWaiting: number
  private waiting = 0

  constructor(
    private readonly nexon: NexonOpenApiClient,
    config: ConfigService<Env, true>,
  ) {
    const rps = config.get('NEXON_PROXY_RPS', { infer: true })
    this.maxWaiting = rps * QUEUE_SECONDS
    this.limiter = new Bottleneck({
      reservoir: rps,
      reservoirRefreshAmount: rps,
      reservoirRefreshInterval: 1000,
      // 토큰만으로는 한 초의 끝과 다음 초의 처음에 몰려, 경계를 낀 1초에 초당 수의 두 배가 나간다.
      minTime: 1000 / rps,
    })
  }

  /** 검사를 마친 경로를 부른다. 넥슨의 200 · 400 · 429 · 503 은 그대로, 우리 키 거절(401 · 403 · 무효 키 400)은 502, 못 닿으면 504 다. */
  async request(path: string): Promise<NexonAnswer> {
    if (!this.nexon.enabled) return BUSY
    if (this.waiting >= this.maxWaiting) return BUSY
    this.waiting += 1
    let started = false
    let answer: NexonAnswer
    try {
      answer = await this.limiter.schedule(() => {
        started = true
        this.waiting -= 1
        return this.nexon.forward(path)
      })
    } catch {
      return UNREACHABLE
    } finally {
      if (!started) this.waiting -= 1
    }
    if (answer.status === 429) await this.drain()
    if (isKeyRejected(answer)) {
      // 경로에는 ocid 가 있어 남기지 않는다. 키가 거절되면 모든 사용자의 같은 길이 막히므로 상태와 이름만으로 충분하다.
      this.logger.error(
        `넥슨이 우리 키를 거절했다: ${answer.status} ${errorNameOf(answer.body) ?? ''}`,
      )
      return KEY_REJECTED
    }
    return answer
  }

  /** 서버를 내릴 때 줄에 선 요청을 504 로 끝낸다. 남겨 두면 그 요청들이 답 없이 끊긴다. */
  async onModuleDestroy(): Promise<void> {
    await this.limiter.stop({ dropWaitingJobs: true })
    await this.limiter.disconnect(false)
  }

  /** 이 초의 남은 토큰을 비운다. 다음 초에 다시 찬다. */
  private async drain(): Promise<void> {
    const left = await this.limiter.currentReservoir()
    if (left !== null && left > 0) await this.limiter.incrementReservoir(-left)
  }
}

/** 우리 키가 거절된 답. 그대로 넘기면 core 가 401 · 403 을 사용자의 로그인 만료로, 00005 · 00006 을 사용자의 키 무효로 읽는다. */
function isKeyRejected(answer: NexonAnswer): boolean {
  if (answer.status === 401 || answer.status === 403) return true
  return answer.status === 400 && INVALID_KEY.has(errorNameOf(answer.body) ?? '')
}
