import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import type { Env } from '../../config/env.schema'
import { IdentityGuard } from '../identity/identity.guard'
import { takeSyncSlot } from '../sync/sync-slot'
import { ManualSaveSlots } from './manual-save-slots'

/** 저장 경로의 가드. 저장만의 자리를 먼저 잡고 신원을 찾는다(`takeSyncSlot`). 자리는 올리기 · 받기와 같은 시간만큼 기다린다. */
@Injectable()
export class ManualSaveGuard implements CanActivate {
  constructor(
    private readonly slots: ManualSaveSlots,
    private readonly identity: IdentityGuard,
    private readonly config: ConfigService<Env, true>,
  ) {}

  canActivate(context: ExecutionContext): Promise<boolean> {
    return takeSyncSlot(
      this.slots,
      this.identity,
      context,
      this.config.get('SYNC_PUSH_PULL_WAIT_MS', { infer: true }),
    )
  }
}
