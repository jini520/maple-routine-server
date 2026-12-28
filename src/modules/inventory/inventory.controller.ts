import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

const ITEMS: readonly SyncTableName[] = ['inventoryItems']
const REMOVE: readonly SyncTableName[] = ['inventoryItems', 'cashbookEntries']
const SALES: readonly SyncTableName[] = ['cashbookEntries']

/**
 * 인벤토리의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/inventory')
@UseGuards(ManualSaveGuard)
export class InventoryController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 아이템 추가 */
  @Post('add')
  @HttpCode(200)
  add(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ITEMS)
  }

  /** 수량 수정 */
  @Post('quantity')
  @HttpCode(200)
  quantity(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, ITEMS)
  }

  /** 아이템 삭제 */
  @Post('remove')
  @HttpCode(200)
  remove(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, REMOVE)
  }

  /** 넣어 둔 아이템 판매 */
  @Post('sale')
  @HttpCode(200)
  sale(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SALES)
  }

  /** 사냥 조각과 코어 판매 */
  @Post('hunt-sale')
  @HttpCode(200)
  huntSale(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, SALES)
  }
}
