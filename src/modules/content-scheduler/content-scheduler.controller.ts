import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const ITEMS: readonly SyncTableName[] = ['manualTrackedItems']

/**
 * 컨텐츠 스케줄러의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/content-scheduler')
@UseGuards(ManualSaveGuard)
export class ContentSchedulerController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 컨텐츠 관리. 개별과 공유 모두 이 경로다 */
  @SaveRoute('manage')
  manage(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ITEMS)
  }
}
