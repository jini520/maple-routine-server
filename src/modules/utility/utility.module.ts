import { Module } from '@nestjs/common'

import { ManualSaveModule } from '../manual-save/manual-save.module'
import { UtilityController } from './utility.controller'

/** 유틸리티에서 손으로 적는 저장을 받는 경로 */
@Module({
  imports: [ManualSaveModule],
  controllers: [UtilityController],
})
export class UtilityModule {}
