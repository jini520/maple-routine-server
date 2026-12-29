import { Module } from '@nestjs/common'

import { ManualSaveModule } from '../manual-save/manual-save.module'
import { CharacterController } from './character.controller'

/** 캐릭터 선택에서 손으로 적는 저장을 받는 경로 */
@Module({
  imports: [ManualSaveModule],
  controllers: [CharacterController],
})
export class CharacterModule {}
