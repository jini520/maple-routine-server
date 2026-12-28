import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const RECORDS: readonly SyncTableName[] = ['bossProfitCalculatorRecords']

/**
 * 유틸리티의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/utility')
@UseGuards(ManualSaveGuard)
export class UtilityController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 보스 수익 계산기의 결과 저장 */
  @SaveRoute('calculator-record')
  calculatorRecord(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, RECORDS)
  }

  /** 보스 수익 계산기의 기록 삭제 */
  @SaveRoute('calculator-record-remove')
  calculatorRecordRemove(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, RECORDS)
  }
}
