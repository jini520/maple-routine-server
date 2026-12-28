import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const HISTORY: readonly SyncTableName[] = ['mvpGradeHistory']
const ASK: readonly SyncTableName[] = ['mvpGradeHistory', 'accountSettings']
const SETTINGS: readonly SyncTableName[] = ['accountSettings']

/**
 * MVP 등급의 저장 경로. 등급의 목록을 내는 `mvp-grades` 모듈과 다르다. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/mvp-grade')
@UseGuards(ManualSaveGuard)
export class MvpGradeController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 등급 바꾸기와 이력 수정 · 삭제 */
  @SaveRoute('history')
  history(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, HISTORY)
  }

  /** 등급 확인 창과 처음 설정의 답 */
  @SaveRoute('ask')
  ask(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ASK)
  }

  /** 매주 등급 확인 스위치 */
  @SaveRoute('weekly-check')
  weeklyCheck(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SETTINGS)
  }
}
