import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const SETTINGS: readonly SyncTableName[] = ['accountSettings']
const MOTIONS: readonly SyncTableName[] = ['representativeCharacterMotions']

/**
 * 오늘 화면의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/today')
@UseGuards(ManualSaveGuard)
export class TodayController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 빠른 링크 */
  @SaveRoute('quick-links')
  quickLinks(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SETTINGS)
  }

  /** 대표 캐릭터 동작 */
  @SaveRoute('figure-motion')
  figureMotion(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, MOTIONS)
  }
}
