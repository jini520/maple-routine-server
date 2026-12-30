import { failedRequestObject, loggedUrl } from './logger.module'

// 상한에 걸려 일부러 돌려보낸 503 에 오류 스택을 붙이면 몰릴 때 로그가 503 마다 스택만큼 불어난다.
describe('실패한 요청의 로그', () => {
  const logged = (statusCode: number) => {
    const err = new Error(`failed with status code ${statusCode}`)
    return failedRequestObject({ statusCode }, { res: { statusCode }, err, responseTime: 3 })
  }

  it('상한에 걸린 503 은 오류 없이 남기고, 다른 5xx 는 오류와 함께 남긴다', () => {
    expect(Object.keys(logged(503)).sort()).toEqual(['res', 'responseTime'])
    expect(Object.keys(logged(500)).sort()).toEqual(['err', 'res', 'responseTime'])
  })
})

// 넥슨 로그인 콜백과 웹 시작 주소의 쿼리에는 인가 코드와 state 가 든다. 한 번만 쓰는 값이어도 로그에 남길 까닭이 없다.
describe('요청 로그의 주소', () => {
  it('넥슨 로그인 콜백과 웹 시작 주소는 쿼리를 떼고 경로만 남긴다', () => {
    expect(loggedUrl('/v1/auth/nexon/web?state=web.xyz')).toBe('/v1/auth/nexon/web')
    expect(loggedUrl('/v1/auth/nexon/callback?code=abc&state=web.xyz')).toBe(
      '/v1/auth/nexon/callback',
    )
    expect(loggedUrl('/v1/auth/nexon/callback?error_name=user_cancel_consent')).toBe(
      '/v1/auth/nexon/callback',
    )
  })

  it('다른 주소는 쿼리를 그대로 남긴다', () => {
    expect(loggedUrl('/v1/ota/latest?platform=ios&t=1')).toBe('/v1/ota/latest?platform=ios&t=1')
  })
})
