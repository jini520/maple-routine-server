import { validateEnv } from './env.schema'

describe('동기화의 동시 상한', () => {
  const base = { DATABASE_URL: 'postgres://x', TOKEN_ENC_KEY_V1: 'a'.repeat(64) }

  // 두 상한이 풀을 다 잡으면 넥슨 로그인의 세션 조회와 다른 경로가 연결을 못 얻는다.
  it('처음 올리기와 올리기 · 받기의 동시 상한을 합친 수가 DB 연결 풀보다 작지 않으면 서버가 뜨지 않는다', () => {
    const starts = (pool: number, imports?: number, runs?: number) => {
      try {
        validateEnv({
          ...base,
          DATABASE_POOL_MAX: String(pool),
          ...(imports === undefined ? {} : { SYNC_IMPORT_MAX_RUNS: String(imports) }),
          ...(runs === undefined ? {} : { SYNC_PUSH_PULL_MAX_RUNS: String(runs) }),
        })
        return true
      } catch {
        return false
      }
    }

    expect([starts(10), starts(3, 1, 1), starts(3, 2, 1), starts(10, 2, 7), starts(10, 2, 8)]).toEqual([
      true,
      true,
      false,
      true,
      false,
    ])
  })
})
