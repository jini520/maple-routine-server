import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const DATA_START: readonly SyncTableName[] = ['accountSettings', 'bossProfitEntries']
const TRACKING: readonly SyncTableName[] = ['accountSettings', 'manualTrackedItems']
const BAR_ORDER: readonly SyncTableName[] = ['accountSettings', 'bottomBarSubPageOrders']

/**
 * 설정의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/settings')
@UseGuards(ManualSaveGuard)
export class SettingsController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 기록 시작일 */
  @SaveRoute('data-start-date')
  dataStartDate(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, DATA_START)
  }

  /** 자동 · 수동 바꾸기 */
  @SaveRoute('tracking-mode')
  trackingMode(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, TRACKING)
  }

  /** 하단바 순서 */
  @SaveRoute('bar-order')
  barOrder(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, BAR_ORDER)
  }
}
