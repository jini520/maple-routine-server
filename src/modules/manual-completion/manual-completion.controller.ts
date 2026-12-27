import { Controller, Get, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'

import {
  sendSharedAnswer,
  SHARED_ANSWER_TTL_MS,
  type SharedAnswer,
} from '../../common/shared-answer'
import { TimedMemo } from '../../common/timed-memo'
import { ManualCompletionRepository } from './manual-completion.repository'

/** 직접 완료를 열어 둔 기간. 공개 조회다. 못 받으면 앱이 닫힘으로 본다. 배열 이름은 표 이름이다. */
@Controller()
export class ManualCompletionController {
  /** 모두에게 같은 답이라 담아 둔다. 몸이 작아 줄이는 것은 nginx 에 맡긴다 */
  private readonly answers = new TimedMemo<SharedAnswer>(SHARED_ANSWER_TTL_MS)

  constructor(private readonly manual: ManualCompletionRepository) {}

  @Get('v1/manual-completion')
  async open(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const answer = await this.answers.get('open', async () => ({
      body: JSON.stringify({ bossManualCompletionPeriods: await this.manual.open() }),
    }))
    await sendSharedAnswer(req, reply, answer)
  }
}
