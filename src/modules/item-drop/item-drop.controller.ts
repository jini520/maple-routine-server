import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common'

import type { SaveResponse } from '../manual-save/manual-save.dto'
import { ManualSaveGuard } from '../manual-save/manual-save.guard'
import { ManualSaveReceiver } from '../manual-save/manual-save.receiver'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'

/** 드롭은 수익 건에 달려 있어 둘을 함께 적는다 */
const DROPS: readonly SyncTableName[] = ['bossProfitEntries', 'bossDrops']

/**
 * 드롭 기록의 저장 경로. 경로마다 받는 표가 정해져 있고, 다른 표의 기록이 실린 요청은 받지 않는다.
 */
@Controller('v1/item-drop')
@UseGuards(ManualSaveGuard)
export class ItemDropController {
  constructor(private readonly saves: ManualSaveReceiver) {}

  /** 보스 행에서 고른 드롭 */
  @Post('drops')
  @HttpCode(200)
  drops(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, DROPS)
  }

  /** 가격 이어 넣기와 그 안의 기록 안 함 */
  @Post('price-run')
  @HttpCode(200)
  priceRun(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, DROPS)
  }

  /** 드롭 한 건의 가격과 기록 안 함 */
  @Post('price')
  @HttpCode(200)
  price(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, DROPS)
  }

  /** 인벤토리에서 바로 고른 기록 안 함 */
  @Post('skip')
  @HttpCode(200)
  skip(@Req() request: SlotRequest, @Body() raw: unknown): Promise<SaveResponse> {
    return this.saves.receive(request, raw, DROPS)
  }
}
