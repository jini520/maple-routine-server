import { Module } from '@nestjs/common'

import { ManualSaveModule } from '../manual-save/manual-save.module'
import { ContentSchedulerController } from './content-scheduler.controller'

/** 컨텐츠 스케줄러에서 손으로 적는 저장을 받는 경로 */
@Module({
  imports: [ManualSaveModule],
  controllers: [ContentSchedulerController],
})
export class ContentSchedulerModule {}
