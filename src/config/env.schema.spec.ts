import { validateEnv } from './env.schema'

describe('동기화의 동시 상한', () => {
  const base = { DATABASE_URL: 'postgres://x', TOKEN_ENC_KEY_V1: 'a'.repeat(64) }

  // 세 상한이 풀을 다 잡으면 넥슨 로그인의 세션 조회와 다른 경로가 연결을 못 얻는다.
  it('처음 올리기 · 올리기와 받기 · 저장의 동시 상한을 합친 수가 DB 연결 풀보다 작지 않으면 서버가 뜨지 않는다', () => {
    const starts = (pool?: number, imports?: number, runs?: number, saves?: number) => {
      try {
        validateEnv({
          ...base,
          ...(pool === undefined ? {} : { DATABASE_POOL_MAX: String(pool) }),
          ...(imports === undefined ? {} : { SYNC_IMPORT_MAX_RUNS: String(imports) }),
          ...(runs === undefined ? {} : { SYNC_PUSH_PULL_MAX_RUNS: String(runs) }),
          ...(saves === undefined ? {} : { MANUAL_SAVE_MAX_RUNS: String(saves) }),
        })
        return true
      } catch {
        return false
      }
    }

    expect([
      starts(),
      starts(4, 1, 1, 1),
      starts(3, 1, 1, 1),
      starts(12, 2, 7, 2),
      starts(12, 2, 7, 3),
      starts(12, 2, 8, 2),
    ]).toEqual([true, true, false, true, false, false])
  })
})
