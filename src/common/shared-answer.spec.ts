import { gunzipSync } from 'node:zlib'

import Fastify, { type FastifyInstance } from 'fastify'

import { gzipped, sendSharedAnswer, type SharedAnswer } from './shared-answer'

describe('sendSharedAnswer', () => {
  let app: FastifyInstance
  let answer: SharedAnswer
  const BODY = JSON.stringify({ items: [{ id: 'notice-1', title: '점검 안내' }], nextCursor: null })

  const get = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'GET', url, headers })

  beforeAll(async () => {
    app = Fastify()
    app.get('/answer', (req, reply) => sendSharedAnswer(req, reply, answer))
    // 웹의 요청에는 CORS 가 Vary: Origin 을 먼저 단다.
    app.get('/web', (req, reply) => {
      void reply.header('vary', 'Origin')
      return sendSharedAnswer(req, reply, answer)
    })
    await app.ready()
  })
  afterAll(() => app.close())

  // 줄여 둔 몸을 내면 nginx 가 요청마다 다시 줄이지 않는다.
  it('gzip 을 받는 요청에는 줄여 둔 몸을 Content-Encoding: gzip 으로 내고, 받지 않는 요청에는 줄이지 않은 몸을 낸다', async () => {
    answer = { body: BODY, gzipped: await gzipped(BODY) }

    const zipped = await get('/answer', { 'accept-encoding': 'gzip, deflate, br' })
    expect(zipped.headers['content-encoding']).toBe('gzip')
    expect(zipped.headers['content-type']).toBe('application/json; charset=utf-8')
    expect(gunzipSync(zipped.rawPayload).toString()).toBe(BODY)

    for (const accept of [undefined, 'br', 'gzip;q=0, identity']) {
      const plain = await get('/answer', accept === undefined ? {} : { 'accept-encoding': accept })
      expect([plain.headers['content-encoding'], plain.body]).toEqual([undefined, BODY])
      // 같은 주소가 요청에 따라 다른 몸을 내므로, 줄이지 않은 답도 무엇에 따라 갈리는지 알린다.
      expect(plain.headers.vary).toBe('Accept-Encoding')
    }
  })

  it('줄여 둔 몸이 없는 답은 gzip 을 받는 요청에도 그대로 내고 Vary 를 달지 않는다', async () => {
    answer = { body: BODY }

    const res = await get('/answer', { 'accept-encoding': 'gzip' })

    expect([res.headers['content-encoding'], res.headers.vary, res.body]).toEqual([
      undefined,
      undefined,
      BODY,
    ])
  })

  // 서버가 줄여 내면 nginx 가 ETag 에 W/ 를 붙이지 않는다. 앱이 가진 것은 nginx 가 W/ 를 붙여 준 옛 값일 수 있다.
  it('ETag 가 있는 답은 요청이 가진 것과 같으면 W/ 가 붙어도 몸 없이 304 이고, 다르면 ETag 를 고치지 않고 몸을 낸다', async () => {
    answer = { body: BODY, etag: '"a1"', gzipped: await gzipped(BODY) }

    for (const held of ['"a1"', 'W/"a1"', '"zz", W/"a1"']) {
      const same = await get('/answer', { 'if-none-match': held, 'accept-encoding': 'gzip' })
      expect([same.statusCode, same.body, same.headers['content-encoding']]).toEqual([
        304,
        '',
        undefined,
      ])
    }

    const changed = await get('/answer', { 'if-none-match': '"b2"', 'accept-encoding': 'gzip' })
    expect([changed.statusCode, changed.headers.etag, changed.headers['cache-control']]).toEqual([
      200,
      '"a1"',
      'no-cache',
    ])
    expect(gunzipSync(changed.rawPayload).toString()).toBe(BODY)
  })

  // Vary 를 갈아 끼우면 브라우저가 다른 출처에 낸 답을 다시 쓴다.
  it('Vary 에 이미 Origin 이 있으면 지우지 않고 뒤에 잇는다', async () => {
    answer = { body: BODY, gzipped: await gzipped(BODY) }

    const res = await get('/web', { 'accept-encoding': 'gzip' })

    expect(res.headers.vary).toBe('Origin, Accept-Encoding')
  })
})
