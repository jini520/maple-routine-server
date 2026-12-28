import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const ENTRIES: readonly SyncTableName[] = ['cashbookEntries']
const SPEND: readonly SyncTableName[] = ['cashbookEntries', 'inventoryItems', 'rememberedLevels']
const CORRECTION: readonly SyncTableName[] = ['enhancementTotals']

/**
 * 가계부의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/cashbook')
@UseGuards(ManualSaveGuard)
export class CashbookController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 수입 한 건 */
  @Post('income')
  @HttpCode(200)
  income(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ENTRIES)
  }

  /** 사냥 전리품 판매 여러 건 */
  @Post('hunt-sale')
  @HttpCode(200)
  huntSale(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ENTRIES)
  }

  /** 지출. 헥사 합치기와 메소마켓 환전도 이 경로다 */
  @Post('spend')
  @HttpCode(200)
  spend(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SPEND)
  }

  /** 기록 수정 */
  @Post('edit')
  @HttpCode(200)
  edit(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SPEND)
  }

  /** 기록 삭제 */
  @Post('remove')
  @HttpCode(200)
  remove(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SPEND)
  }

  /** 강화 비용 보정과 그 취소 */
  @Post('enhancement-correction')
  @HttpCode(200)
  enhancementCorrection(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, CORRECTION)
  }
}
