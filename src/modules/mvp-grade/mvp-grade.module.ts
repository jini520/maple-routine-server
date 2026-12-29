import { Module } from '@nestjs/common'

import { ManualSaveModule } from '../manual-save/manual-save.module'
import { MvpGradeController } from './mvp-grade.controller'

/** MVP 등급에서 손으로 적는 저장을 받는 경로 */
@Module({
  imports: [ManualSaveModule],
  controllers: [MvpGradeController],
})
export class MvpGradeModule {}
