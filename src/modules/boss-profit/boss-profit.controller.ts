import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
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
  @Post('party')
  @HttpCode(200)
  party(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ENTRIES)
  }

  /** 직접 완료 기록과 수정 */
  @Post('manual-completion')
  @HttpCode(200)
  manualCompletion(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, COMPLETION)
  }

  /** 직접 완료 취소 */
  @Post('manual-completion-cancel')
  @HttpCode(200)
  manualCompletionCancel(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, COMPLETION)
  }
}
