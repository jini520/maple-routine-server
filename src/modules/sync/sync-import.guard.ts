import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common'

import { IdentityGuard } from '../identity/identity.guard'
import { SyncImportSlots } from './import-slots'
import { takeSyncSlot } from './sync-slot'

/** 처음 올리기 경로의 가드. 처음 올리기의 몫을 먼저 잡고 신원을 찾는다(`takeSyncSlot`). */
@Injectable()
export class SyncImportGuard implements CanActivate {
  constructor(
    private readonly slots: SyncImportSlots,
    private readonly identity: IdentityGuard,
  ) {}

  canActivate(context: ExecutionContext): Promise<boolean> {
    // 한 요청이 몇 초씩 걸려 잠깐 기다려도 몫이 나지 않는다. 앱이 `Retry-After` 를 세며 기다린다.
    return takeSyncSlot(this.slots, this.identity, context, 0)
  }
}
