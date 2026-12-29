import { z } from 'zod'

/**
 * 환경변수의 모양. 시작할 때 한 번 검사해 빠지거나 틀린 값이 있으면 뜨지 않는다.
 *
 * `.env.example` 이 같은 목록을 사람 눈으로 보여 준다. 둘을 함께 고친다.
 */
export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(4000),
  /** 서버가 듣는 주소. 컨테이너는 포트를 밖에서 열어 `0.0.0.0` 이고, 박스에서 바로 돌릴 때는 nginx 만 붙게 `127.0.0.1` 이다. */
  HOST: z.string().min(1).default('0.0.0.0'),
  /**
   * 같은 포트에 여는 듣는 소켓 수. Node 는 이벤트 루프 한 바퀴에 듣는 소켓 하나에서 새 연결을 하나만 받아, 요청이 몰려 한 바퀴가
   * 길어지면 새 연결로 온 요청이 밀린다. 리눅스에서만 쓰이고 다른 곳은 늘 하나다
   */
  HTTP_LISTENERS: z.coerce.number().int().positive().default(32),
  /**
   * DB 연결 풀의 상한. DB 박스의 `max_connections` 가 20 이라 운영 서버와 다른 서버가 함께 붙으면 합이 그 아래여야 한다. 넘치면
   * 운영 서버가 연결을 못 얻는다.
   */
  DATABASE_POOL_MAX: z.coerce.number().int().positive().max(15).default(12),
  /** 넥슨에 등록한 redirect_uri 의 호스트. 관리 화면에서 올린 공지 그림의 주소도 이 값으로 만든다. 로컬에서는 바꿔 쓴다. */
  PUBLIC_BASE_URL: z.string().url().default('https://api.mapleroutine.store'),
  /** 그림 파일을 두는 디렉터리. 같은 박스의 nginx 가 `/assets/` 로 낸다. 컨테이너에서는 볼륨을 건 경로다. */
  ASSETS_DIR: z.string().min(1).default('/data/assets'),
  /** OTA 매니페스트 · 번들 · 에셋을 두는 디렉터리. 발행 스크립트가 올리고 서버는 매니페스트만 읽는다. nginx 가 `files/` 를 `/ota/files/` 로 낸다. */
  OTA_DIR: z.string().min(1).default('/data/ota'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  FCM_KEY: z.string().optional(),

  NEXON_KEY: z.string().optional(),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60_000),
  SETTLEMENT_OCID: z.string().optional(),

  NEXON_IOS_CLIENT_ID: z.string().optional(),
  NEXON_IOS_CLIENT_SECRET: z.string().optional(),
  NEXON_ANDROID_CLIENT_ID: z.string().optional(),
  NEXON_ANDROID_CLIENT_SECRET: z.string().optional(),
  NEXON_WEB_CLIENT_ID: z.string().optional(),
  NEXON_WEB_CLIENT_SECRET: z.string().optional(),
  /** 웹에서 시작한 넥슨 로그인이 끝나고 돌아갈 웹 주소. receipt 나 error_name 을 쿼리로 붙인다. 없으면 웹 로그인을 시작하지 않는다. */
  WEB_RETURN_URL: z.string().url().optional(),
  /**
   * CORS 로 허락하는 웹 주소. 쉼표로 잇고 Origin 꼴(경로 없음)로 바꿔 둔다. 브라우저의 Origin 에는 경로와 끝의 빗금이 없어서다.
   * 비면 CORS 를 켜지 않는다.
   */
  WEB_ORIGINS: z
    .string()
    .default('')
    .transform((raw) =>
      raw
        .split(',')
        .map((value) => value.trim())
        .filter((value) => value !== ''),
    )
    .pipe(
      z.array(
        z
          .string()
          .url()
          .transform((value) => new URL(value).origin),
      ),
    ),
  /**
   * 넥슨 웹 애플리케이션에 등록한 redirect_uri. 없으면 앱과 같은 `PUBLIC_BASE_URL` 의 콜백이다. 웹 애플리케이션에는 api 주소의
   * 콜백만 등록되어 있어, `PUBLIC_BASE_URL` 이 api 주소가 아닌 서버만 이 값으로 api 콜백을 싣는다. 운영 서버는 `PUBLIC_BASE_URL` 이
   * api 라 비워 둔다.
   */
  WEB_REDIRECT_URI: z.string().url().optional(),
  /** 로그인 때 넥슨에 청하는 scope. 쉼표로 잇는다. 넥슨이 승인한 프렌즈 경로의 것이다. */
  NEXON_OPENID_SCOPES: z.string().optional(),

  /** hex 64글자 = 32바이트. 봉인 블롭 첫 바이트가 버전이라 키를 바꿀 때 V2 를 더한다. */
  TOKEN_ENC_KEY_V1: z.string().regex(/^[0-9a-f]{64}$/i),

  FRIENDS_MAX_RUNS: z.coerce.number().int().positive().default(40),
  FRIENDS_FANOUT: z.coerce.number().int().positive().default(4),
  FRIENDS_RUN_DEADLINE_MS: z.coerce.number().int().positive().default(120_000),
  FRIENDS_RUN_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(16 * 1024 * 1024),
  FRIENDS_NEXON_RPS: z.coerce.number().int().positive().max(1000).default(900),
  /** 웹의 넥슨 로그인 사용자 대신 부르는 길의 초당 상한. 같은 `NEXON_KEY` 를 공지 목록 · 결산 확인이 쓰고 키의 상한이 초당 500건이다. */
  NEXON_PROXY_RPS: z.coerce.number().int().positive().max(500).default(400),
  /**
   * 동기화의 처음 올리기(`POST /v1/sync/import`)가 동시에 도는 요청 수. 한 요청이 DB 연결 하나를 잡고 여러 줄을 넣는다. DB 박스는
   * 실제 코어가 하나라 늘려도 빨라지지 않고 연결만 더 잡는다. 올리기 · 받기 · 저장의 상한과 합쳐 DB 연결 풀보다 작아야 한다(`validateEnv`).
   */
  SYNC_IMPORT_MAX_RUNS: z.coerce.number().int().positive().default(2),
  /**
   * 올리기(`POST /v1/sync/push`)와 받기(`POST /v1/sync/pull`)를 합쳐 동시에 도는 요청 수. 대기실을 모르는 옛 앱이 켜자마자 몰려도
   * 풀을 다 잡지 않게 한다. 처음 올리기 · 저장의 상한과 합쳐 DB 연결 풀보다 작아야 한다(`validateEnv`).
   */
  SYNC_PUSH_PULL_MAX_RUNS: z.coerce.number().int().positive().default(7),
  /**
   * 손으로 적는 저장(`POST /v1/<기능>/<동작>`)이 동시에 도는 요청 수. 한 요청이 DB 연결 하나를 잡고 한 트랜잭션에 적는다. 올리기 ·
   * 받기와 자리를 나눠 두어, 누른 저장이 묶음 올리기 뒤에 줄을 서지 않는다. 자리를 기다리는 시간은 `SYNC_PUSH_PULL_WAIT_MS` 다.
   */
  MANUAL_SAVE_MAX_RUNS: z.coerce.number().int().positive().default(2),
  /**
   * 손으로 적는 저장 한 번이 도착해서 답할 때까지 쓸 수 있는 밀리초. 자리를 기다린 시간도 든다. 넘기면 적던 것을 되돌리고 503 으로
   * 답한다. 앱이 답을 기다리는 10초와 앱 박스 nginx 가 이 경로를 읽는 10초보다 짧아야 한다. 같거나 길면 앱이 실패로 알린 뒤에 서버가
   * 적어서, 실패라고 알린 기록이 나중에 나타난다.
   */
  MANUAL_SAVE_TIME_LIMIT_MS: z.coerce.number().int().positive().max(9_000).default(8_000),
  /**
   * 올리기 · 받기 · 저장이 상한에 걸렸을 때 503 을 주기 전에 몫을 기다리는 밀리초. 한 요청이 1초 안팎에 끝나 대부분 이 안에 몫이 난다.
   * 기다린 시간과 처리 시간을 합쳐 앱의 시간 제한(10초) 안에 끝나야 한다.
   */
  SYNC_PUSH_PULL_WAIT_MS: z.coerce.number().int().min(0).default(5_000),
  /** 기록을 적는 화면이 바뀐 것이 있는지 다시 묻는 초(`POST /v1/sync/changed` 의 `nextSeconds`) */
  SYNC_CHANGED_POLL_S: z.coerce.number().int().positive().default(10),
  /** 서버가 바쁠 때 바뀐 것이 있는지 다시 묻는 초. 바쁜 기준은 대기실과 같다 */
  SYNC_CHANGED_BUSY_POLL_S: z.coerce.number().int().positive().default(30),
  /** 대기실이 초마다 들일 수 있는 기기 수. 들인 기기가 켜자마자 보내는 요청이 시간 제한 안에 끝나는 속도다 */
  WAITING_ROOM_ADMIT_PER_S: z.coerce.number().positive().default(3),
  /** 대기실이 한 번에 들일 수 있는 기기 수의 상한. 평소의 짧은 몰림은 대기열 없이 받는다 */
  WAITING_ROOM_BURST: z.coerce.number().int().positive().default(10),
  /**
   * 대기실이 서버를 바쁘다고 보는 이벤트 루프 지연(ms). 가장 최근 1초의 평균이 이 값을 넘으면 기다리는 기기를 들이지 않는다. 조용한
   * 서버의 지연은 10ms 아래다
   */
  WAITING_ROOM_BUSY_LOOP_DELAY_MS: z.coerce.number().positive().default(100),
  /** 기다리는 기기가 다음에 물을 초. 이 세 배 동안 묻지 않은 번호는 대기열에서 뺀다 */
  WAITING_ROOM_POLL_S: z.coerce.number().int().positive().default(3),
  /** 대기열에서 뺀 번호를 기억하는 초. 그 안에 돌아오면 원래 차례로 돌아간다 */
  WAITING_ROOM_REMEMBER_S: z.coerce.number().int().positive().default(1800),
})

export type Env = z.infer<typeof envSchema>

/** `ConfigModule.forRoot({ validate })` 에 꽂는 함수. 틀리면 어떤 키가 왜 틀렸는지가 메시지다. */
export function validateEnv(raw: Record<string, unknown>): Env {
  const result = envSchema.safeParse(raw)
  if (!result.success) {
    const lines = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
    throw new Error(`환경변수가 틀렸다\n${lines.join('\n')}`)
  }
  // 세 상한이 풀을 다 잡으면 넥슨 로그인의 세션 조회와 다른 경로가 연결을 못 얻는다.
  const { SYNC_IMPORT_MAX_RUNS, SYNC_PUSH_PULL_MAX_RUNS, MANUAL_SAVE_MAX_RUNS } = result.data
  if (
    SYNC_IMPORT_MAX_RUNS + SYNC_PUSH_PULL_MAX_RUNS + MANUAL_SAVE_MAX_RUNS >=
    result.data.DATABASE_POOL_MAX
  ) {
    throw new Error(
      '환경변수가 틀렸다\nSYNC_IMPORT_MAX_RUNS · SYNC_PUSH_PULL_MAX_RUNS · MANUAL_SAVE_MAX_RUNS: 세 동시 상한의 합은 DATABASE_POOL_MAX 보다 작아야 한다',
    )
  }
  return result.data
}
