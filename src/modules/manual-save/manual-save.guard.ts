import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import type { Env } from '../../config/env.schema'
import { IdentityGuard } from '../identity/identity.guard'
import { type SlotRequest, takeSyncSlot } from '../sync/sync-slot'
import { ManualSaveSlots } from './manual-save-slots'

/** 자리를 잡은 저장 요청. `saveDeadline` 은 이 저장이 끝나야 하는 시각(ms)이다. */
export type SaveRequest = SlotRequest & { saveDeadline?: number }

/**
 * 저장 경로의 가드. 저장만의 자리를 먼저 잡고 신원을 찾는다(`takeSyncSlot`). 자리는 올리기 · 받기와 같은 시간만큼 기다린다.
 *
 * 시간 한도(`MANUAL_SAVE_TIME_LIMIT_MS`)는 자리를 잡기 전부터 센다. 자리를 기다린 시간도 앱이 기다리는 시간에 든다.
 */
@Injectable()
export class ManualSaveGuard implements CanActivate {
  constructor(
    private readonly slots: ManualSaveSlots,
    private readonly identity: IdentityGuard,
    private readonly config: ConfigService<Env, true>,
  ) {}

  canActivate(context: ExecutionContext): Promise<boolean> {
    context.switchToHttp().getRequest<SaveRequest>().saveDeadline =
      Date.now() + this.config.get('MANUAL_SAVE_TIME_LIMIT_MS', { infer: true })
    return takeSyncSlot(
      this.slots,
      this.identity,
      context,
      this.config.get('SYNC_PUSH_PULL_WAIT_MS', { infer: true }),
    )
  }
}
