import { Module } from '@nestjs/common'

import { ManualSaveModule } from '../manual-save/manual-save.module'
import { BossProfitController } from './boss-profit.controller'

/** 보스 수입에서 손으로 적는 저장을 받는 경로 */
@Module({
  imports: [ManualSaveModule],
  controllers: [BossProfitController],
})
export class BossProfitModule {}
