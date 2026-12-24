import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import type { Env } from '../../config/env.schema'

import { IdentityGuard } from '../identity/identity.guard'
import { SyncRunSlots } from './sync-run-slots'
import { takeSyncSlot } from './sync-slot'

/** 올리기 · 받기 경로의 가드. 두 경로가 함께 쓰는 몫을 먼저 잡고 신원을 찾는다(`takeSyncSlot`). */
@Injectable()
export class SyncRunsGuard implements CanActivate {
  constructor(
    private readonly slots: SyncRunSlots,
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
