import { MAX_PATHS, PROXY_PATHS, proxyBody, proxyPathOf } from './nexon-proxy.dto'

const OCID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const SKILL = '/maplestory/v1/character/skill'

/** 넥슨 Open API 문서의 `character_skill_grade` 가 받는 값 */
const NEXON_SKILL_GRADES = [
  '0',
  '1',
  '1.5',
  '2',
  '2.5',
  '3',
  '4',
  'hyperpassive',
  'hyperactive',
  '5',
  '6',
]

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

  it('ocid 가 없거나, 받지 않는 쿼리가 있거나, 같은 쿼리가 둘이면 거절한다', () => {
    const basic = '/maplestory/v1/character/basic'
    expect(proxyPathOf(basic)).toBeNull()
    expect(proxyPathOf(`${basic}?date=2026-11-30`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&character_name=x`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&ocid=${OCID}`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&date=2026-11-30&date=2026-11-29`)).toBeNull()
    expect(
      proxyPathOf(`${SKILL}?ocid=${OCID}&character_skill_grade=0&character_skill_grade=6`),
    ).toBeNull()
  })

  it('ocid 와 date 의 모양이 다르면 거절한다', () => {
    const basic = '/maplestory/v1/character/basic'
    expect(proxyPathOf(`${basic}?ocid=`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}%26x%3D1`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&date=2026-11-3`)).toBeNull()
    expect(proxyPathOf(`${basic}?ocid=${OCID}&date=yesterday`)).toBeNull()
  })

  // 스킬 조회는 차수가 필수 파라미터라, 이 쿼리를 모르면 스킬 조회 전체를 못 부른다.
  it('스킬 조회의 차수는 넥슨이 받는 11개를 모두 받는다', () => {
    for (const grade of NEXON_SKILL_GRADES) {
      const path = `${SKILL}?ocid=${OCID}&character_skill_grade=${grade}`
      expect(proxyPathOf(path)).toBe(path)
    }
  })

  it('넥슨이 받지 않는 차수 값은 거절한다', () => {
    for (const grade of ['', '7', '0.5', '1.0', '01', 'HyperActive', 'hyper', '5,6', '6%20']) {
      expect(proxyPathOf(`${SKILL}?ocid=${OCID}&character_skill_grade=${grade}`)).toBeNull()
    }
  })
})

describe('proxyBody', () => {
  const basic = `/maplestory/v1/character/basic?ocid=${OCID}`

  it('몸체의 paths 를 넥슨에 보낼 경로로 바꾸고, 하나라도 거절하는 경로면 검사가 실패한다', () => {
    expect(proxyBody.parse({ paths: [basic, basic] })).toEqual({ paths: [basic, basic] })
    expect(
      proxyBody.safeParse({ paths: [basic, '/maplestory/v1/id?character_name=x'] }).success,
    ).toBe(false)
    expect(proxyBody.safeParse({}).success).toBe(false)
    expect(proxyBody.safeParse({ paths: ['x'.repeat(600)] }).success).toBe(false)
  })

  // 웹은 50ms 안의 경로를 한 요청으로 묶어 보내므로, 하나만 거절돼도 여섯이 모두 실패해 메소 획득량이 직접 입력으로 내려간다.
  it('웹의 메소 획득량이 보내는 여섯 경로는 한 묶음으로 통과한다', () => {
    const paths = [
      `/maplestory/v1/character/item-equipment?ocid=${OCID}`,
      `/maplestory/v1/character/ability?ocid=${OCID}`,
      `/maplestory/v1/character/symbol-equipment?ocid=${OCID}`,
      `/maplestory/v1/user/union-raider?ocid=${OCID}`,
      `/maplestory/v1/user/union-artifact?ocid=${OCID}`,
      `${SKILL}?ocid=${OCID}&character_skill_grade=0`,
    ]
    expect(proxyBody.parse({ paths })).toEqual({ paths })
  })

  // 비면 할 일이 없고, 많으면 요청 하나가 서버의 초당 몫과 줄을 혼자 차지한다.
  it(`경로가 없거나 ${MAX_PATHS}개를 넘으면 검사가 실패한다`, () => {
    expect(proxyBody.safeParse({ paths: [] }).success).toBe(false)
    expect(proxyBody.safeParse({ paths: Array(MAX_PATHS).fill(basic) }).success).toBe(true)
    expect(proxyBody.safeParse({ paths: Array(MAX_PATHS + 1).fill(basic) }).success).toBe(false)
  })
})
