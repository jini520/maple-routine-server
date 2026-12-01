import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common'
import type { FastifyReply } from 'fastify'

import { IdentityGuard, type IdentityRequest } from '../identity/identity.guard'
import { SyncImportSlots } from './import-slots'

/**
 * 상한에 걸린 앱이 다시 오기까지의 초는 이 사이에서 무작위다. 함께 밀린 기기가 함께 다시 몰리지 않게 흩는다. 한 요청이 1초 안팎에
 * 끝나 자리가 곧 나므로 길게 기다리게 하면 서버가 노는 동안 잠금 화면만 길어진다. 넘친 요청은 DB 를 건드리지 않아 자주 와도 싸다.
 */
const RETRY_AFTER_MIN_S = 2
const RETRY_AFTER_MAX_S = 10

/** 자리를 잡은 처음 올리기 요청. 경로가 끝날 때 자리를 돌려준다. */
export type ImportRequest = IdentityRequest & { releaseImportSlot?: () => void }

/**
 * 처음 올리기 경로의 가드. 자리를 먼저 잡고 신원을 찾는다. 상한에 걸린 요청이 세션 조회로라도 DB 연결을 잡으면 몰릴 때 다른
 * 경로까지 막힌다. 자리가 없으면 503 과 `Retry-After` 로 답한다. 신원에서 거절하면 자리를 곧바로 돌려준다.
 */
@Injectable()
export class SyncImportGuard implements CanActivate {
  constructor(
    private readonly slots: SyncImportSlots,
    private readonly identity: IdentityGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const release = this.slots.tryAcquire()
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
      await this.identity.canActivate(context)
    } catch (error) {
      release()
      throw error
    }
    context.switchToHttp().getRequest<ImportRequest>().releaseImportSlot = release
    return true
  }
}
