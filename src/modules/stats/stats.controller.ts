import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const SETTINGS: readonly SyncTableName[] = ['accountSettings']

/**
 * 통계의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/stats')
@UseGuards(ManualSaveGuard)
export class StatsController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 누적 시작일 */
  @Post('cumulative-start')
  @HttpCode(200)
  cumulativeStart(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SETTINGS)
  }
}
