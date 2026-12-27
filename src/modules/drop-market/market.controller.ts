import { Controller, Get, NotFoundException, Param, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'

import {
  sendSharedAnswer,
  SHARED_ANSWER_TTL_MS,
  type SharedAnswer,
} from '../../common/shared-answer'
import { TimedMemo } from '../../common/timed-memo'
import { MarketDailyRepository } from './market-daily.repository'

/** 낸 MASPI 가 아직 없을 때의 몸. 앱은 0.00 과 평평한 선을 그린다. */
const EMPTY_MASPI = '{"change":null,"close":null,"date":null,"series":[]}'
const EMPTY_MASPI_ETAG = '"empty-maspi"'

/**
 * 드롭 시세의 공개 조회. 하루 작업이 만들어 저장한 응답을 그대로 준다. 계산하지 않으므로 같은 날이면 모든 앱이 같은 바이트를 받는다.
 * 몸의 해시를 ETag 로 달아, 앱이 가진 것과 같으면 몸 없이 304 로 끝낸다. 사용자 신원은 받지 않는다.
 */
@Controller()
export class MarketController {
  /**
   * 저장된 응답을 담아 두는 메모리. 낸 것이 없는 답은 담지 않는다. 없는 아이템 key 를 지어내 보내면 메모리에 쌓이기 때문이다. 몸이 작아
   * 줄이는 것은 nginx 에 맡긴다
   */
  private readonly stored = new TimedMemo<SharedAnswer | null>(
    SHARED_ANSWER_TTL_MS,
    (answer) => answer !== null,
  )

  constructor(private readonly repo: MarketDailyRepository) {}

  private latest(key: string): Promise<SharedAnswer | null> {
    return this.stored.get(key, () => this.repo.latestResponse(key))
  }

  @Get('v1/market/maspi')
  async maspi(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const stored = await this.latest('maspi')
    await sendSharedAnswer(req, reply, stored ?? { body: EMPTY_MASPI, etag: EMPTY_MASPI_ETAG })
  }

  /** 1.1.0 까지의 앱은 목록과 상세에 `?world=` 를 붙인다. 시세는 거래권마다 하나라 보지 않는다. */
  @Get('v1/market/items')
  async items(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const stored = await this.latest('items')
    if (stored === null) throw new NotFoundException('낸 시세가 없다')
    await sendSharedAnswer(req, reply, stored)
  }

  /** 반지는 레벨 아이템의 key(`<반지 key>_lv<레벨>`)로 부른다. 레벨마다 아이템 줄이 따로 있다. */
  @Get('v1/market/items/:itemKey')
  async item(
    @Param('itemKey') itemKey: string,
    @Req() req: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const stored = await this.latest(`item:${itemKey}:general`)
    if (stored === null) throw new NotFoundException('신뢰할 수 있는 시세가 아니다')
    await sendSharedAnswer(req, reply, stored)
  }
}
