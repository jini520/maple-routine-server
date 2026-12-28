import { BadRequestException, ConflictException, Injectable } from '@nestjs/common'

import { ZodValidationPipe } from '../../common/zod-validation.pipe'
import type { SyncTableName } from '../sync/sync.dto'
import type { SlotRequest } from '../sync/sync-slot'
import { saveBody, type SaveResponse } from './manual-save.dto'
import { ManualSaveRepository } from './manual-save.repository'

/**
 * 저장 경로 하나가 받은 요청을 저장에 넘기고 답으로 바꾼다. 받으면 200 과 기록마다 남은 줄의 id, 그 경로가 받지 않는 표나 틀린
 * 모양은 400, 표의 쓰기 규칙이 거절하면 409 와 거절된 기록 · 코드다. 끝나면 가드가 잡은 자리를 돌려준다.
 *
 * 본문은 여기서 검사한다. 파이프에서 거절하면 경로가 돌지 않아 자리를 돌려주지 못한다.
 */
@Injectable()
export class ManualSaveReceiver {
  constructor(private readonly saves: ManualSaveRepository) {}

  /**
   * @param tables 그 경로가 받는 표
   * @example return this.saves.receive(request, raw, ['cashbookEntries'])
   */
  async receive(
    request: SlotRequest,
    raw: unknown,
    tables: readonly SyncTableName[],
  ): Promise<SaveResponse> {
    try {
      const body = new ZodValidationPipe(saveBody).transform(raw)
      const outcome = await this.saves.save(request.identity!, body.records, tables)
      if (outcome.ok) return { results: outcome.results }
      const { recordId, reason } = outcome
      if (outcome.kind === 'invalid') throw new BadRequestException({ recordId, reason })
      throw new ConflictException({ code: outcome.code, recordId, reason })
    } finally {
      request.releaseSlot?.()
    }
  }
}
