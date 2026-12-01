import type { ConfigService } from '@nestjs/config'

import type { Env } from '../config/env.schema'
import { NexonOpenApiClient } from './nexon-open-api.client'

function clientOf(key: string | undefined): NexonOpenApiClient {
  return new NexonOpenApiClient({ get: () => key } as unknown as ConfigService<Env, true>)
}

function answer(status: number, body: unknown): () => Promise<Response> {
  return () => Promise.resolve(new Response(JSON.stringify(body), { status }))
}

describe('NexonOpenApiClient', () => {
  const fetchMock = jest.fn()
  beforeEach(() => {
    fetchMock.mockReset()
    globalThis.fetch = fetchMock
  })

  it('키가 없으면 enabled 가 거짓이고 부르면 던진다', async () => {
    const client = clientOf(undefined)
    expect(client.enabled).toBe(false)
    await expect(client.noticeList('game')).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('목록은 분류의 경로와 응답 키로 읽고 x-nxopen-api-key 를 싣는다', async () => {
    fetchMock.mockImplementation(
      answer(200, {
        update_notice: [
          {
            title: '업데이트 안내',
            url: 'https://u/1',
            notice_id: 811,
            date: '2026-09-09T16:24+09:00',
          },
        ],
      }),
    )
    const client = clientOf('KEY')

    const items = await client.noticeList('update')

    expect(items).toEqual([
      {
        noticeId: 811,
        title: '업데이트 안내',
        url: 'https://u/1',
        date: '2026-09-09T16:24+09:00',
        thumbnailUrl: null,
        startsAt: null,
        endsAt: null,
      },
    ])
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://open.api.nexon.com/maplestory/v1/notice-update')
    expect((init.headers as Record<string, string>)['x-nxopen-api-key']).toBe('KEY')
  })

  // 빈 목록으로 읽으면 넥슨이 잘못 답한 회차가 로그 없이 지나간다. 결과가 0건이면 넥슨은 빈 배열을 준다.
  it('목록 칸이 배열이 아니면 빈 목록이 아니라 던진다', async () => {
    fetchMock.mockImplementation(answer(200, { notice: null }))
    const client = clientOf('KEY')

    await expect(client.noticeList('game')).rejects.toThrow()
  })

  // 웹의 비로그인 홈은 넥슨 키가 없어 이벤트 · 캐시샵 배너를 서버 목록에서 받는다. 기간은 이벤트와 캐시샵의 칸 이름이 다르다.
  it('이벤트 · 캐시샵 목록은 배너 그림 주소와 기간을 함께 읽고, 상시 판매는 기간이 없다', async () => {
    fetchMock
      .mockImplementationOnce(
        answer(200, {
          event_notice: [
            {
              title: '썬데이 메이플',
              url: 'https://e/1',
              notice_id: 1374,
              date: '2026-11-27T10:00+09:00',
              thumbnail_url: 'https://img/e1.png',
              date_event_start: '2026-11-30T00:00+09:00',
              date_event_end: '2026-11-30T23:59+09:00',
            },
          ],
        }),
      )
      .mockImplementationOnce(
        answer(200, {
          cashshop_notice: [
            {
              title: '12월 4일 캐시아이템 업데이트 - 겨울 코디',
              url: 'https://c/1',
              notice_id: 642,
              date: '2026-12-04T10:00+09:00',
              thumbnail_url: 'https://img/c1.png',
              date_sale_start: '2026-12-04T10:00+09:00',
              date_sale_end: '2026-12-31T23:59+09:00',
              ongoing_flag: 'false',
            },
            {
              title: '로얄 스타일',
              url: 'https://c/2',
              notice_id: 600,
              date: '2026-10-01T10:00+09:00',
              thumbnail_url: 'https://img/c2.png',
              date_sale_start: null,
              date_sale_end: null,
              ongoing_flag: 'true',
            },
          ],
        }),
      )
    const client = clientOf('KEY')

    const [event] = await client.noticeList('event')
    const [sale, ongoing] = await client.noticeList('cashshop')

    expect(event).toMatchObject({
      thumbnailUrl: 'https://img/e1.png',
      startsAt: '2026-11-30T00:00+09:00',
      endsAt: '2026-11-30T23:59+09:00',
    })
    expect(sale).toMatchObject({
      thumbnailUrl: 'https://img/c1.png',
      startsAt: '2026-12-04T10:00+09:00',
      endsAt: '2026-12-31T23:59+09:00',
    })
    expect(ongoing).toMatchObject({
      thumbnailUrl: 'https://img/c2.png',
      startsAt: null,
      endsAt: null,
    })
  })

  it('네 분류의 경로와 응답 키가 다르다', async () => {
    fetchMock
      .mockImplementationOnce(answer(200, { notice: [] }))
      .mockImplementationOnce(answer(200, { event_notice: [] }))
      .mockImplementationOnce(answer(200, { cashshop_notice: [] }))
    const client = clientOf('KEY')

    await client.noticeList('game')
    await client.noticeList('event')
    await client.noticeList('cashshop')

    expect(fetchMock.mock.calls.map((c) => (c as [string])[0])).toEqual([
      'https://open.api.nexon.com/maplestory/v1/notice',
      'https://open.api.nexon.com/maplestory/v1/notice-event',
      'https://open.api.nexon.com/maplestory/v1/notice-cashshop',
    ])
  })

  it('상세는 notice_id 를 쿼리로 보내고 이벤트 기간을 같이 돌려준다', async () => {
    fetchMock.mockImplementation(
      answer(200, {
        title: '썬데이 메이플',
        url: 'https://e/1397',
        contents: '<img src="x">',
        date: '2026-10-08T10:00+09:00',
        date_event_start: '2026-10-11T00:00+09:00',
        date_event_end: '2026-10-11T23:59+09:00',
      }),
    )
    const client = clientOf('KEY')

    const detail = await client.noticeDetail('event', 1397)

    expect(detail).toEqual({
      title: '썬데이 메이플',
      url: 'https://e/1397',
      contents: '<img src="x">',
      date: '2026-10-08T10:00+09:00',
      eventStart: '2026-10-11T00:00+09:00',
      eventEnd: '2026-10-11T23:59+09:00',
    })
    expect((fetchMock.mock.calls[0] as [string])[0]).toBe(
      'https://open.api.nexon.com/maplestory/v1/notice-event/detail?notice_id=1397',
    )
  })

  it('200 이 아니면 상태를 담아 던진다', async () => {
    fetchMock.mockImplementation(answer(429, { error: { name: 'OPENAPI00007' } }))
    const client = clientOf('KEY')

    await expect(client.noticeList('game')).rejects.toThrow('429')
  })

  it('characterState 는 ocid 와 date 를 실어 부르고 200 이면 조용히 끝난다', async () => {
    fetchMock.mockImplementation(answer(200, { date: '2026-10-14' }))
    const client = clientOf('KEY')

    await expect(client.characterState('oc id', '2026-10-14')).resolves.toBeUndefined()

    const [url] = fetchMock.mock.calls[0] as [string]
    expect(url).toBe(
      'https://open.api.nexon.com/maplestory/v1/scheduler/character-state?ocid=oc%20id&date=2026-10-14',
    )
  })

  it('넥슨이 거절하면 본문의 error.name 을 든 에러를 던진다', async () => {
    fetchMock.mockImplementation(
      answer(400, { error: { name: 'OPENAPI00009', message: '데이터 준비 중' } }),
    )
    const client = clientOf('KEY')

    await expect(client.characterState('o', '2026-10-14')).rejects.toMatchObject({
      status: 400,
      errorName: 'OPENAPI00009',
    })
  })

  it('본문이 JSON 이 아니면 errorName 은 null 이다', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response('bad gateway', { status: 502 })),
    )
    const client = clientOf('KEY')

    await expect(client.characterState('o', '2026-10-14')).rejects.toMatchObject({
      status: 502,
      errorName: null,
    })
  })

  it('forward 는 받은 경로를 우리 키로 부르고 200 밖의 상태도 던지지 않고 본문과 함께 돌려준다', async () => {
    const path = '/maplestory/v1/character/basic?ocid=o&date=2026-11-30'
    const body = '{"error":{"name":"OPENAPI00004","message":"x"}}'
    fetchMock.mockImplementation(() => Promise.resolve(new Response(body, { status: 400 })))
    const client = clientOf('KEY')

    expect(await client.forward(path)).toEqual({ status: 400, body })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`https://open.api.nexon.com${path}`)
    expect((init.headers as Record<string, string>)['x-nxopen-api-key']).toBe('KEY')
  })
})
