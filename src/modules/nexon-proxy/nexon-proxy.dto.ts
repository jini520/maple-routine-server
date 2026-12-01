import { z } from 'zod'

/** 대신 불러 주는 넥슨 경로. 아무 경로나 받으면 로그인한 누구나 우리 키로 무엇이든 부르는 창구가 된다. */
export const PROXY_PATHS = [
  '/maplestory/v1/character/basic',
  '/maplestory/v1/character/ability',
  '/maplestory/v1/character/hexamatrix',
  '/maplestory/v1/character/item-equipment',
  '/maplestory/v1/character/skill',
  '/maplestory/v1/character/symbol-equipment',
  '/maplestory/v1/user/union-artifact',
  '/maplestory/v1/user/union-raider',
] as const

/** 받는 쿼리와 그 모양. ocid 는 반드시 있어야 한다. */
const QUERY: Record<string, RegExp> = {
  ocid: /^[0-9A-Za-z]{1,128}$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
}

const NEXON_ORIGIN = 'https://open.api.nexon.com'
const ALLOWED = new Set<string>(PROXY_PATHS)

/**
 * 몸체의 경로를 넥슨에 보낼 경로로 바꾼다. 정한 경로와 쿼리가 아니면 null.
 *
 * 경로는 URL 로 풀어 본 것과 받은 글자가 같아야 한다. `..` 처럼 풀면 접히는 경로가 정한 경로로 둔갑하지 않게 하려는 것이다.
 */
export function proxyPathOf(raw: string): string | null {
  if (!raw.startsWith('/') || raw.startsWith('//')) return null
  let url: URL
  try {
    url = new URL(raw, NEXON_ORIGIN)
  } catch {
    return null
  }
  if (url.origin !== NEXON_ORIGIN || url.hash !== '' || raw.includes('#')) return null
  if (!ALLOWED.has(url.pathname) || raw.split('?')[0] !== url.pathname) return null

  const keys = [...url.searchParams.keys()]
  if (new Set(keys).size !== keys.length || !keys.includes('ocid')) return null
  for (const [key, value] of url.searchParams) {
    const shape = QUERY[key]
    if (shape === undefined || !shape.test(value)) return null
  }
  return `${url.pathname}${url.search}`
}

/** `POST /v1/nexon/request` 의 몸체. path 는 넥슨에 보낼 경로와 쿼리다. */
export const proxyBody = z.object({
  path: z
    .string()
    .max(512)
    .transform((raw, ctx) => {
      const path = proxyPathOf(raw)
      if (path === null) {
        ctx.addIssue({ code: 'custom', message: '대신 부를 수 없는 경로다' })
        return z.NEVER
      }
      return path
    }),
})
export type ProxyBody = z.infer<typeof proxyBody>
