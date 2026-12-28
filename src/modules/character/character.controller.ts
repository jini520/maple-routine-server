import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const TRACKED: readonly SyncTableName[] = [
  'trackedCharacters',
  'rememberedLevels',
  'manualTrackedItems',
]
const WORLD_LEAP: readonly SyncTableName[] = [
  'trackedCharacters',
  'characterWorldLeaps',
  'bossSplitSettings',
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
  @Post('tracked')
  @HttpCode(200)
  tracked(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, TRACKED)
  }

  /** 처음 캐릭터 설정 */
  @Post('setup')
  @HttpCode(200)
  setup(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, TRACKED)
  }

  /** 월드 리프 확인 */
  @Post('world-leap')
  @HttpCode(200)
  worldLeap(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, WORLD_LEAP)
  }

  /** 메이플 ID 이름 */
  @Post('maple-id-name')
  @HttpCode(200)
  mapleIdName(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, NAMES)
  }

  /** 부계정을 지울 때의 추적 해제 */
  @Post('untrack-account')
  @HttpCode(200)
  untrackAccount(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, UNTRACK)
  }

  /** 키를 바꿀 때의 추적 되살리기 */
  @Post('restore-tracked')
  @HttpCode(200)
  restoreTracked(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, TRACKED)
  }
}
