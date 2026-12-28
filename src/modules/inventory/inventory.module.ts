import { Module } from '@nestjs/common'

import { ManualSaveModule } from '../manual-save/manual-save.module'
import { InventoryController } from './inventory.controller'

/** 인벤토리에서 손으로 적는 저장을 받는 경로 */
@Module({
  imports: [ManualSaveModule],
  controllers: [InventoryController],
})
export class InventoryModule {}
