import { Module } from '@nestjs/common'

import { ManualSaveModule } from '../manual-save/manual-save.module'
import { ItemDropController } from './item-drop.controller'

/** 드롭 기록에서 손으로 적는 저장을 받는 경로 */
@Module({
  imports: [ManualSaveModule],
  controllers: [ItemDropController],
})
export class ItemDropModule {}
