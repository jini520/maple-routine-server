import { Global, Logger, Module, type OnApplicationShutdown } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

import type { Env } from '../config/env.schema'
import * as schema from './schema'

export type Db = NodePgDatabase<typeof schema>

/** 리포지토리가 `@Inject(DB)` 로 받는 토큰. */
export const DB = Symbol('DB')

/**
 * 서버의 DB 연결 풀.
 *
 * 쉬는 연결은 10분 뒤에 닫는다. pg 의 기본값 10초에서는 요청이 겹칠 때만 쓰는 연결이 닫혔다가 다시 맺히기를 되풀이한다. 새 연결은
 * 첫 질의가 표 정보를 처음부터 읽는다. 닫지 않고 두지는 않는다. 연결 하나가 DB 박스의 프로세스 하나다.
 */
export function createPool(config: ConfigService<Env, true>): Pool {
  const pool = new Pool({
    connectionString: config.get('DATABASE_URL', { infer: true }),
    max: config.get('DATABASE_POOL_MAX', { infer: true }),
    // DB 박스가 사설망 건너에 있어 연결 실패가 새 고장 모양이다. 매달리지 않고 깨끗이 실패한다.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 600_000,
  })
  const logger = new Logger('DatabasePool')
  // 쉬는 연결이 끊기면 풀이 그 연결을 버리고 error 를 낸다. 받는 곳이 없으면 Node 가 서버를 끝낸다.
  pool.on('error', (error) => logger.error(`쉬는 DB 연결이 끊겼다: ${error.message}`))
  return pool
}

/**
 * pg 풀 하나에 Drizzle 을 얹어 전역으로 준다. 종료 때 풀을 닫는다.
 *
 * 닫는 때는 `onApplicationShutdown` 이다. Nest 는 `onModuleDestroy` 를 HTTP 서버를 닫기 전에 돌려, 거기서 닫으면 처리 중이던
 * 요청의 질의가 실패한다.
 */
@Global()
@Module({
  providers: [
    { provide: Pool, inject: [ConfigService], useFactory: createPool },
    {
      provide: DB,
      inject: [Pool],
      useFactory: (pool: Pool): Db => drizzle(pool, { schema }),
    },
  ],
  // 대기실이 서버가 바쁜지 볼 때 연결을 기다리는 요청 수를 풀에서 읽는다.
  exports: [DB, Pool],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(private readonly pool: Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end()
  }
}
