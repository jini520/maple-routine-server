import type { FastifyReply, FastifyRequest } from 'fastify'

import type { MarketDailyRepository } from './market-daily.repository'
import { MarketController } from './market.controller'

const STORED = { body: '{"close":9119}', etag: '"abc"' }

/** 부른 차례대로 상태 코드 · 머리 · 몸을 남기는 응답. */
function fakeReply() {
  const sent: { status: number; headers: Record<string, string>; body?: string } = {
    status: 200,
    headers: {},
  }
  const reply = {
    header: (k: string, v: string) => ((sent.headers[k] = v), reply),
    code: (s: number) => ((sent.status = s), reply),
    type: (t: string) => ((sent.headers['content-type'] = t), reply),
    send: (b?: string) => ((sent.body = b), Promise.resolve(reply)),
  }
  return { reply: reply as unknown as FastifyReply, sent }
}

function request(ifNoneMatch?: string): FastifyRequest {
  return {
    headers: ifNoneMatch === undefined ? {} : { 'if-none-match': ifNoneMatch },
  } as FastifyRequest
}

function controller(stored: typeof STORED | null, asked: string[] = []) {
  return new MarketController({
    latestResponse: (key: string) => (asked.push(key), Promise.resolve(stored)),
  } as unknown as MarketDailyRepository)
}

describe('MarketController', () => {
  it('저장한 몸을 ETag 와 그대로 주고, 앱이 같은 ETag 를 보내면 몸 없이 304 다. nginx 가 붙인 W/ 도 같은 ETag 로 본다', async () => {
    const first = fakeReply()
    await controller(STORED).maspi(request(), first.reply)
    const again = fakeReply()
    await controller(STORED).maspi(request('W/"abc"'), again.reply)

    expect(first.sent).toMatchObject({
      status: 200,
      body: STORED.body,
      headers: { etag: '"abc"', 'cache-control': 'no-cache' },
    })
    expect(again.sent).toMatchObject({ status: 304, body: undefined })
  })

  // 1.1.0 까지의 앱은 고른 월드를 `?world=` 로 붙여 부른다. 시세는 거래권 하나라 그 값과 상관없이 같은 몸을 준다.
  it('목록과 상세는 일반 거래권의 저장한 몸을 주고, 낸 것이 없으면 404 다', async () => {
    const asked: string[] = []
    await controller(STORED, asked).items(request(), fakeReply().reply)
    await controller(STORED, asked).item('life_whetstone', request(), fakeReply().reply)

    expect(asked).toEqual(['items', 'item:life_whetstone:general'])
    await expect(controller(null).items(request(), fakeReply().reply)).rejects.toThrow()
    await expect(controller(null).item('ring', request(), fakeReply().reply)).rejects.toThrow()
  })

  it('낸 MASPI 가 아직 없으면 close 가 null 인 빈 몸을 준다', async () => {
    const { reply, sent } = fakeReply()
    await controller(null).maspi(request(), reply)

    expect(JSON.parse(sent.body ?? '')).toEqual({
      change: null,
      close: null,
      date: null,
      series: [],
    })
  })
})
