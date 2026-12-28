import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

/** 추적 목록과, 수동 모드에서 추적을 시작하는 캐릭터에 채우는 추적 항목 */
const TRACKED: readonly SyncTableName[] = ['trackedCharacters', 'manualTrackedItems']
const WORLD_LEAP: readonly SyncTableName[] = [
  'trackedCharacters',
  'characterWorldLeaps',
  'bossSplitSettings',
  'manualTrackedItems',
]
const NAMES: readonly SyncTableName[] = ['mapleIdNames']
const UNTRACK: readonly SyncTableName[] = ['trackedCharacters']

/**
 * 캐릭터 선택의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/character')
@UseGuards(ManualSaveGuard)
export class CharacterController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 캐릭터 관리의 추적과 대표 */
  @SaveRoute('tracked')
  tracked(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, TRACKED)
  }

  /** 처음 캐릭터 설정 */
  @SaveRoute('setup')
  setup(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, TRACKED)
  }

  /** 월드 리프 확인 */
  @SaveRoute('world-leap')
  worldLeap(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, WORLD_LEAP)
  }

  /** 메이플 ID 이름 */
  @SaveRoute('maple-id-name')
  mapleIdName(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, NAMES)
  }

  /** 부계정을 지울 때의 추적 해제 */
  @SaveRoute('untrack-account')
  untrackAccount(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, UNTRACK)
  }

  /** 키를 바꿀 때의 추적 되살리기 */
  @SaveRoute('restore-tracked')
  restoreTracked(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, TRACKED)
  }
}
