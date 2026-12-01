import { validateEnv } from './env.schema'

describe('SYNC_IMPORT_MAX_RUNS', () => {
  const base = { DATABASE_URL: 'postgres://x', TOKEN_ENC_KEY_V1: 'a'.repeat(64) }

  // 처음 올리기가 풀을 다 잡으면 잠금 밖의 받기 · 올리기와 넥슨 로그인의 세션 조회가 연결을 못 얻는다.
  it('처음 올리기의 동시 상한이 DB 연결 풀보다 작지 않으면 서버가 뜨지 않는다', () => {
    const starts = (pool: number, runs?: number) => {
      try {
        validateEnv({
          ...base,
          DATABASE_POOL_MAX: String(pool),
          ...(runs === undefined ? {} : { SYNC_IMPORT_MAX_RUNS: String(runs) }),
        })
        return true
      } catch {
        return false
      }
    }

    expect([starts(3), starts(3, 2), starts(3, 3), starts(10, 11)]).toEqual([
      true,
      true,
      false,
      false,
    ])
  })
})
