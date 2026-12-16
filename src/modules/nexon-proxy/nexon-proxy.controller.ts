import { Body, Controller, Post, Res, UseGuards } from '@nestjs/common'
import type { FastifyReply } from 'fastify'

import { ZodValidationPipe } from '../../common/zod-validation.pipe'
import { SessionGuard } from '../auth/session.guard'
import { NdjsonOutput } from '../friends/ndjson-output'
import { type ProxyBody, proxyBody } from './nexon-proxy.dto'
import { NexonProxyService } from './nexon-proxy.service'

@Controller()
export class NexonProxyController {
  constructor(private readonly proxy: NexonProxyService) {}

  /**
   * 웹의 넥슨 로그인 사용자 대신 넥슨을 부른다. 세션이 죽었으면 401, 정하지 않은 경로가 하나라도 있으면 400 이다.
   * GET 이 아니라 POST 인 것은 ocid 를 URL 에 싣지 않으려는 것이다. URL 은 nginx 접근 기록에 남는다.
   *
   * 경로마다 답이 오는 대로 `{ i, status, body }` 한 줄을 흘린다. 경로 여럿을 요청 하나로 받아야 웹이 앱 박스 nginx 의
   * IP 당 속도 제한에 걸리지 않고, 줄로 흘려야 느린 답 하나가 나머지를 붙잡지 않는다.
   */
  @Post('v1/nexon/request')
  @UseGuards(SessionGuard)
  async request(
    @Body(new ZodValidationPipe(proxyBody)) body: ProxyBody,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const abort = new AbortController()
    const res = reply.raw
    // 요청 쪽 close 는 본문을 다 읽어도 나므로 끊김은 응답 쪽에서 본다.
    res.on('close', () => {
      if (!res.writableFinished) abort.abort()
    })
    reply.hijack()
    // 가로챈 응답은 Fastify 가 헤더를 내지 않는다. CORS 처럼 앞에서 `reply` 에 단 헤더를 옮겨 실어야 웹이 응답을 읽는다.
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) res.setHeader(name, value)
    }
    res.writeHead(200, {
      'content-type': 'application/x-ndjson',
      'content-encoding': 'gzip',
      'x-accel-buffering': 'no',
      'cache-control': 'no-store',
    })
    const out = new NdjsonOutput(res, abort.signal)
    try {
      await Promise.all(
        body.paths.map(async (path, i) => {
          const answer = await this.proxy.request(path)
          const line = `${JSON.stringify({ i, status: answer.status, body: answer.body })}\n`
          // 끊긴 뒤의 쓰기는 버린다. 남은 경로의 답도 받을 곳이 없다.
          await out.write(Buffer.from(line)).catch(() => undefined)
        }),
      )
    } finally {
      await out.end()
    }
  }
}
