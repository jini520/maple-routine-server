import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

import type { FastifyReply, FastifyRequest } from 'fastify'

/**
 * 모두에게 같은 답을 서버 메모리에 담아 두는 시간.
 *
 * 앱이 몰릴 때는 같은 주소가 1초에 여러 번 와서 대부분이 담아 둔 답으로 끝난다. 그 대신 새 공지와 관리 화면에서 고친 값이 앱에 닿기까지
 * 이 시간만큼 늦는다.
 */
export const SHARED_ANSWER_TTL_MS = 2_000

/** 모두에게 같은 JSON 답 */
export interface SharedAnswer {
  body: string
  /** 몸의 해시. 있으면 요청이 가진 것과 같을 때 몸 없이 304 로 끝낸다 */
  etag?: string
  /** 몸을 gzip 으로 줄인 것. 있으면 gzip 을 받는 요청에 이것을 낸다. 없는 답은 nginx 가 줄인다 */
  gzipped?: Buffer
}

const gzipAsync = promisify(gzip)

/** 몸을 gzip 으로 줄이는 함수. 주 스레드가 아니라 libuv 의 작업 스레드에서 줄인다. */
export function gzipped(body: string): Promise<Buffer> {
  return gzipAsync(body)
}

/**
 * 담아 둔 답을 내는 함수.
 *
 * @example await sendSharedAnswer(req, reply, await this.gameData.response())
 */
export async function sendSharedAnswer(
  req: FastifyRequest,
  reply: FastifyReply,
  answer: SharedAnswer,
): Promise<void> {
  if (answer.gzipped !== undefined) addVary(reply, 'Accept-Encoding')
  if (answer.etag !== undefined) {
    // 캐시해도 되지만 쓰기 전에 매번 묻는다. 관리 화면에서 고친 값이 바로 닿아야 한다.
    void reply.header('etag', answer.etag).header('cache-control', 'no-cache')
    if (sameEtag(req.headers['if-none-match'], answer.etag)) {
      await reply.code(304).send()
      return
    }
  }
  void reply.type('application/json; charset=utf-8')
  if (answer.gzipped !== undefined && acceptsGzip(req.headers['accept-encoding'])) {
    await reply.header('content-encoding', 'gzip').send(answer.gzipped)
    return
  }
  await reply.send(answer.body)
}

/** nginx 가 gzip 으로 줄이면 ETag 앞에 `W/` 를 붙인다. 앱은 그 값을 되돌려 보내므로 약한 비교로 본다. */
function sameEtag(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false
  return header.split(',').some((held) => held.trim().replace(/^W\//, '') === etag)
}

function acceptsGzip(header: string | undefined): boolean {
  if (header === undefined) return false
  return header.split(',').some((part) => {
    const [coding, ...params] = part.split(';').map((piece) => piece.trim().toLowerCase())
    if (coding !== 'gzip') return false
    const weight = params.find((param) => param.startsWith('q='))
    return weight === undefined || Number(weight.slice(2)) > 0
  })
}

/** CORS 가 먼저 단 `Vary: Origin` 을 지우지 않고 뒤에 잇는 함수 */
function addVary(reply: FastifyReply, field: string): void {
  const current = reply.getHeader('vary')
  void reply.header('vary', current === undefined ? field : `${String(current)}, ${field}`)
}
