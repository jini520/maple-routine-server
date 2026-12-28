import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const ENTRIES: readonly SyncTableName[] = ['bossProfitEntries']
const COMPLETION: readonly SyncTableName[] = ['bossProfitEntries', 'bossDrops']

/**
 * 보스 수입의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/boss-profit')
@UseGuards(ManualSaveGuard)
export class BossProfitController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 파티 인원과 분배 */
  @SaveRoute('party')
  party(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ENTRIES)
  }

  /** 직접 완료 기록과 수정 */
  @SaveRoute('manual-completion')
  manualCompletion(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, COMPLETION)
  }

  /** 직접 완료 취소 */
  @SaveRoute('manual-completion-cancel')
  manualCompletionCancel(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, COMPLETION)
  }
}
