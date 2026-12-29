import { Module } from '@nestjs/common'

import { ManualSaveModule } from '../manual-save/manual-save.module'
import { PartyAppointmentsController } from './party-appointments.controller'

/** 파티 약속에서 손으로 적는 저장을 받는 경로 */
@Module({
  imports: [ManualSaveModule],
  controllers: [PartyAppointmentsController],
})
export class PartyAppointmentsModule {}
