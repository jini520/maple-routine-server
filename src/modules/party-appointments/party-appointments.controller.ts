import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

/** 약속은 파티에 달려 있어 둘을 함께 적는다 */
const APPOINTMENTS: readonly SyncTableName[] = ['parties', 'partyAppointments']

/**
 * 파티 약속의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/party-appointments')
@UseGuards(ManualSaveGuard)
export class PartyAppointmentsController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 파티 약속 추가와 수정 */
  @SaveRoute('save')
  save(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, APPOINTMENTS)
  }

  /** 파티 약속 삭제 */
  @SaveRoute('remove')
  remove(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, APPOINTMENTS)
  }
}
