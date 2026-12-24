import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common'

import { ZodValidationPipe } from '../../common/zod-validation.pipe'
import { SyncImportRepository } from './import.repository'
import type { PushResult } from './push.repository'
import { importBody } from './sync.dto'
import { SyncImportGuard } from './sync-import.guard'
import type { SlotRequest } from './sync-slot'

/**
 * 동기화의 처음 올리기. 처음 동기화가 기기의 무거운 표(`SYNC_IMPORT_TABLES`)를 여러 줄씩 보낸다. 신원은 올리기와 같다. 동시에 도는 요청 수를
 * 가드가 막는다.
 */
@Controller('v1/sync')
export class SyncImportController {
  constructor(private readonly imports: SyncImportRepository) {}

  /** 거절은 줄마다 results 에 싣는다. 본문은 경로 안에서 검사한다. 파이프에서 거절하면 경로가 돌지 않아 몫을 돌려주지 못한다. */
  @Post('import')
  @HttpCode(200)
  @UseGuards(SyncImportGuard)
  async import(
    @Req() request: SlotRequest,
    @Body() raw: unknown,
  ): Promise<{ results: PushResult[] }> {
    try {
      const body = new ZodValidationPipe(importBody).transform(raw)
      return { results: await this.imports.import(request.identity!, body.table, body.rows) }
    } finally {
      request.releaseSlot?.()
    }
  }
}
