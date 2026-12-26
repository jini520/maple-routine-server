import { type ExecutionContext, ServiceUnavailableException } from '@nestjs/common'
import type { FastifyReply } from 'fastify'

import type { Slots } from '../../common/slots'
import { IdentityGuard, type IdentityRequest } from '../identity/identity.guard'

/**
 * 상한에 걸린 앱이 다시 오기까지의 초는 이 사이에서 무작위다. 함께 밀린 기기가 함께 다시 몰리지 않게 흩는다. 한 요청이 1초 안팎에
 * 끝나 몫이 곧 나므로 길게 기다리게 하면 서버가 노는 동안 잠금 화면만 길어진다. 넘친 요청은 DB 를 건드리지 않아 자주 와도 싸다.
 */
const RETRY_AFTER_MIN_S = 2
const RETRY_AFTER_MAX_S = 10

/** 몫을 잡은 동기화 요청. 경로가 끝날 때 몫을 돌려준다. */
export type SlotRequest = IdentityRequest & { releaseSlot?: () => void }

/**
 * 몫을 먼저 잡고 신원을 찾는다. 상한에 걸린 요청이 세션 조회로라도 DB 연결을 잡으면 몰릴 때 다른 경로까지 막힌다. 몫을 `waitMs`
 * 동안 기다리고 그래도 없으면 503 과 `Retry-After` 로 답한다. 신원에서 거절하면 몫을 곧바로 돌려준다.
 *
 * @param waitMs 몫을 기다리는 밀리초. 0 이면 바로 503 이다
 */
export async function takeSyncSlot(
  slots: Slots,
  identity: IdentityGuard,
  context: ExecutionContext,
  waitMs: number,
): Promise<true> {
  const release = await slots.acquire(waitMs)
  if (release === null) {
    const retryAfter =
      RETRY_AFTER_MIN_S + Math.floor(Math.random() * (RETRY_AFTER_MAX_S - RETRY_AFTER_MIN_S + 1))
    context
      .switchToHttp()
      .getResponse<FastifyReply>()
      .header('retry-after', String(retryAfter))
      .header('cache-control', 'no-store')
    throw new ServiceUnavailableException()
  }
  try {
    await identity.canActivate(context)
  } catch (error) {
    release()
    throw error
  }
  context.switchToHttp().getRequest<SlotRequest>().releaseSlot = release
  return true
}
