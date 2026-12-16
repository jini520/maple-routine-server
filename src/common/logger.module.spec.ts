import { failedRequestObject } from './logger.module'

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
