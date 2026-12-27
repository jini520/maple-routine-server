import { Controller, Get, NotFoundException, Param, Query, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'

import {
  gzipped,
  sendSharedAnswer,
  SHARED_ANSWER_TTL_MS,
  type SharedAnswer,
} from '../../common/shared-answer'
import { TimedMemo } from '../../common/timed-memo'
import { ZodValidationPipe } from '../../common/zod-validation.pipe'
import { type ListQuery, listQuery, type SundayQuery, sundayQuery } from './notices.dto'
import { NoticesService } from './notices.service'

/** 공개 조회 셋. 인증이 없다. 공지는 공개 정보다. */
@Controller()
export class NoticesController {
  /** `kind` · `limit` 마다 담아 둔 목록의 답 */
  private readonly lists = new TimedMemo<SharedAnswer>(SHARED_ANSWER_TTL_MS)

  constructor(private readonly notices: NoticesService) {}

  /**
   * 목록. blocks 는 안 실린다. nextCursor 는 늘 null 이고 계약의 모양만 지킨다.
   *
   * 모두에게 같은 답이라 `kind` · `limit` 마다 몸과 gzip 으로 줄인 몸을 담아 둔다. `kind` 는 차례와 겹친 값을 걷어 같은 목록을 한 번만
   * 담는다.
   */
  @Get('v1/notices')
  async list(
    @Query(new ZodValidationPipe(listQuery)) query: ListQuery,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const kinds = query.kind === undefined ? null : [...new Set(query.kind)].sort()
    const answer = await this.lists.get(`${query.limit}|${kinds?.join(',') ?? '*'}`, async () => {
      const items = await this.notices.list(kinds, query.limit)
      const body = JSON.stringify({ items, nextCursor: null })
      return { body, gzipped: await gzipped(body) }
    })
    await sendSharedAnswer(req, reply, answer)
  }

  /**
   * 한 건. blocks 가 여기 실린다. 404 는 없다는 답이고 앱은 사본에서 뺀다.
   *
   * 담아 두지 않는다. 알림으로 연 공지는 방금 올라온 것이다.
   */
  @Get('v1/notices/:id')
  async detail(@Param('id') id: string) {
    const notice = await this.notices.detail(id)
    if (notice === null) throw new NotFoundException()
    return notice
  }

  @Get('v1/sunday-maple')
  async sunday(@Query(new ZodValidationPipe(sundayQuery)) query: SundayQuery) {
    return { items: await this.notices.sunday(query.limit) }
  }
}
