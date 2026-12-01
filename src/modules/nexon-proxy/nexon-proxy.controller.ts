import { Body, Controller, Post, Res, UseGuards } from '@nestjs/common'
import type { FastifyReply } from 'fastify'

import { ZodValidationPipe } from '../../common/zod-validation.pipe'
import { SessionGuard } from '../auth/session.guard'
import { type ProxyBody, proxyBody } from './nexon-proxy.dto'
import { NexonProxyService } from './nexon-proxy.service'

@Controller()
export class NexonProxyController {
  constructor(private readonly proxy: NexonProxyService) {}

  /**
   * 웹의 넥슨 로그인 사용자 대신 넥슨을 부른다. 세션이 죽었으면 401, 정하지 않은 경로면 400 이다.
   * GET 이 아니라 POST 인 것은 ocid 를 URL 에 싣지 않으려는 것이다. URL 은 nginx 접근 기록에 남는다.
   */
  @Post('v1/nexon/request')
  @UseGuards(SessionGuard)
  async request(
    @Body(new ZodValidationPipe(proxyBody)) body: ProxyBody,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const answer = await this.proxy.request(body.path)
    await reply
      .code(answer.status)
      .header('content-type', 'application/json; charset=utf-8')
      .header('cache-control', 'no-store')
      .send(answer.body)
  }
}
