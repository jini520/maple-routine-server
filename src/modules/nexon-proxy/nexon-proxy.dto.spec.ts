import { PROXY_PATHS, proxyBody, proxyPathOf } from './nexon-proxy.dto'

const OCID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'

describe('proxyPathOf', () => {
  it('정한 경로마다 ocid 와 date 를 받고 넥슨에 보낼 경로로 돌려준다', () => {
    for (const path of PROXY_PATHS) {
      expect(proxyPathOf(`${path}?ocid=${OCID}`)).toBe(`${path}?ocid=${OCID}`)
      expect(proxyPathOf(`${path}?ocid=${OCID}&date=2026-11-30`)).toBe(
        `${path}?ocid=${OCID}&date=2026-11-30`,
      )
    }
  })

  it('프렌즈 경로 · 공지 · 이름 조회처럼 정하지 않은 경로는 거절한다', () => {
    for (const path of [
      '/maplestory/v1/character/list',
      '/maplestory/v1/history/cube',
      '/maplestory/v1/notice',
      '/maplestory/v1/id',
      '/maplestory/v1/ranking/overall',
    ]) {
      expect(proxyPathOf(`${path}?ocid=${OCID}`)).toBeNull()
    }
  })

  it('정한 경로처럼 보이게 접히는 경로와 다른 호스트는 거절한다', () => {
    for (const raw of [
      `/maplestory/v1/character/list/../basic?ocid=${OCID}`,
      `/maplestory/v1/character/./basic?ocid=${OCID}`,
      `//evil.example/maplestory/v1/character/basic?ocid=${OCID}`,
      `https://open.api.nexon.com/maplestory/v1/character/basic?ocid=${OCID}`,
      `maplestory/v1/character/basic?ocid=${OCID}`,
      `/maplestory/v1/character/basic?ocid=${OCID}#x`,
    ]) {
      expect(proxyPathOf(raw)).toBeNull()
    }
  })

  it('ocid 가 없거나, ocid · date 밖의 쿼리가 있거나, 같은 쿼리가 둘이면 거절한다', () => {
    const basic = '/maplestory/v1/character/basic'
    expect(proxyPathOf(basic)).toBeNull()
    expect(proxyPathOf(`${basic}?date=2026-11-30`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&character_name=x`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&ocid=${OCID}`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&date=2026-11-30&date=2026-11-29`)).toBeNull()
  })

  it('ocid 와 date 의 모양이 다르면 거절한다', () => {
    const basic = '/maplestory/v1/character/basic'
    expect(proxyPathOf(`${basic}?ocid=`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}%26x%3D1`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&date=2026-11-3`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&date=yesterday`)).toBeNull()
  })
})

describe('proxyBody', () => {
  it('몸체의 path 를 넥슨에 보낼 경로로 바꾸고, 거절하는 경로면 검사가 실패한다', () => {
    const basic = `/maplestory/v1/character/basic?ocid=${OCID}`

    expect(proxyBody.parse({ path: basic })).toEqual({ path: basic })
    expect(proxyBody.safeParse({ path: '/maplestory/v1/id?character_name=x' }).success).toBe(false)
    expect(proxyBody.safeParse({}).success).toBe(false)
    expect(proxyBody.safeParse({ path: 'x'.repeat(600) }).success).toBe(false)
  })
})
