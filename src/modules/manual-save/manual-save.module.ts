import { Module } from '@nestjs/common'

import { IdentityModule } from '../identity/identity.module'
import { ManualSaveGuard } from './manual-save.guard'
import { ManualSaveReceiver } from './manual-save.receiver'
import { ManualSaveRepository } from './manual-save.repository'
import { ManualSaveSlots } from './manual-save-slots'

/**
 * 손으로 적는 저장을 받는 일. 경로는 여기 없고 기능마다의 모듈에 있다. 기능 모듈은 이 모듈을 가져와 가드와 받는 함수를 쓴다.
 * 신원의 가드도 함께 내보내 기능 모듈이 따로 가져오지 않는다.
 */
@Module({
  imports: [IdentityModule],
  providers: [ManualSaveRepository, ManualSaveSlots, ManualSaveGuard, ManualSaveReceiver],
  exports: [IdentityModule, ManualSaveSlots, ManualSaveGuard, ManualSaveReceiver],
})
export class ManualSaveModule {}
