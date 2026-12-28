import { Body, Controller, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import { SaveRoute } from '../manual-save/save-route.decorator'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const ITEMS: readonly SyncTableName[] = ['inventoryItems']
const REMOVE: readonly SyncTableName[] = ['inventoryItems', 'cashbookEntries']
/** 판매 기록과 그 기록이 고치는 인벤토리 줄 · 기억한 레벨. 가계부의 저장과 같은 표다 */
const SALES: readonly SyncTableName[] = ['cashbookEntries', 'inventoryItems', 'rememberedLevels']

/**
 * 인벤토리의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/inventory')
@UseGuards(ManualSaveGuard)
export class InventoryController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 아이템 추가 */
  @SaveRoute('add')
  add(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ITEMS)
  }

  /** 수량 수정 */
  @SaveRoute('quantity')
  quantity(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ITEMS)
  }

  /** 아이템 삭제 */
  @SaveRoute('remove')
  remove(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, REMOVE)
  }

  /** 넣어 둔 아이템 판매 */
  @SaveRoute('sale')
  sale(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SALES)
  }

  /** 사냥 조각과 코어 판매 */
  @SaveRoute('hunt-sale')
  huntSale(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SALES)
  }
}
