import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

/** 가계부 기록과 그 기록이 고치는 인벤토리 줄 · 기억한 레벨 */
const CASHBOOK: readonly SyncTableName[] = ['cashbookEntries', 'inventoryItems', 'rememberedLevels']
const CORRECTION: readonly SyncTableName[] = ['enhancementTotals']

/**
 * 가계부의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/cashbook')
@UseGuards(ManualSaveGuard)
export class CashbookController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 수입 한 건 */
  @SaveRoute('income')
  income(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, CASHBOOK)
  }

  /** 사냥 전리품 판매 여러 건 */
  @SaveRoute('hunt-sale')
  huntSale(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, CASHBOOK)
  }

  /** 지출. 헥사 합치기와 메소마켓 환전도 이 경로다 */
  @SaveRoute('spend')
  spend(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, CASHBOOK)
  }

  /** 기록 수정 */
  @SaveRoute('edit')
  edit(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, CASHBOOK)
  }

  /** 기록 삭제 */
  @SaveRoute('remove')
  remove(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, CASHBOOK)
  }

  /** 강화 비용 보정과 그 취소 */
  @SaveRoute('enhancement-correction')
  enhancementCorrection(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, CORRECTION)
  }
}
