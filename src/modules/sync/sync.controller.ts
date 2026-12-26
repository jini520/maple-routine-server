import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common'

import { ZodValidationPipe } from '../../common/zod-validation.pipe'
import { CurrentIdentity, type IdentityContext, IdentityGuard } from '../identity/identity.guard'
import { SyncClearRepository } from './clear.repository'
import { type PullResponse, SyncPullRepository } from './pull.repository'
import { type PushResult, SyncPushRepository } from './push.repository'
import { type SyncSummary, SyncSummaryRepository } from './summary.repository'
import { type ClearBody, clearBody, pullBody, pushBody } from './sync.dto'
import { SyncRunsGuard } from './sync-runs.guard'
import type { SlotRequest } from './sync-slot'

/**
 * 기기 간 기록 동기화. 받기 · 올리기 · 데이터 삭제 · 기록의 요약이다. 신원은 세션 아니면 메이플 ID 해시이고, 계정 삭제를 예약한 사람은 403 이다.
 * 응답의 gzip 은 앱 박스의 nginx 가 한다. 받기는 POST 다. 주인마다 번호를 실어 쿼리로 담기 어렵다.
 *
 * 받기와 올리기는 함께 쓰는 동시 상한이 있어, 가드가 몫을 먼저 잡고 신원을 찾는다. 본문은 경로 안에서 검사한다. 파이프에서 거절하면
 * 경로가 돌지 않아 몫을 돌려주지 못한다.
 */
@Controller('v1/sync')
export class SyncController {
  constructor(
    private readonly pulls: SyncPullRepository,
    private readonly pushes: SyncPushRepository,
    private readonly clears: SyncClearRepository,
    private readonly summaries: SyncSummaryRepository,
  ) {}

  @Post('pull')
  @HttpCode(200)
  @UseGuards(SyncRunsGuard)
  async pull(@Req() request: SlotRequest, @Body() raw: unknown): Promise<PullResponse> {
    try {
      const body = new ZodValidationPipe(pullBody).transform(raw)
      return await this.pulls.pull(request.identity!, body)
    } finally {
      request.releaseSlot?.()
    }
  }

  /** 거절은 기록마다 results 에 싣는다. 요청 전체를 거절하는 것은 신원과 본문의 겉모양과 동시 상한뿐이다. */
  @Post('push')
  @HttpCode(200)
  @UseGuards(SyncRunsGuard)
  async push(
    @Req() request: SlotRequest,
    @Body() raw: unknown,
  ): Promise<{ results: PushResult[] }> {
    try {
      const body = new ZodValidationPipe(pushBody).transform(raw)
      return { results: await this.pushes.push(request.identity!, body.records) }
    } finally {
      request.releaseSlot?.()
    }
  }

  @Post('clear')
  @HttpCode(204)
  @UseGuards(IdentityGuard)
  async clear(
    @CurrentIdentity() identity: IdentityContext,
    @Body(new ZodValidationPipe(clearBody)) body: ClearBody,
  ): Promise<void> {
    await this.clears.clear(identity, body.groups)
  }

  /** 기록의 일부만 받은 기기가 받지 않은 기록의 기간 · 건수 · 가장 이른 손입력을 묻는다. */
  @Get('summary')
  @UseGuards(IdentityGuard)
  summary(@CurrentIdentity() identity: IdentityContext): Promise<SyncSummary> {
    return this.summaries.summary(identity)
  }
}
