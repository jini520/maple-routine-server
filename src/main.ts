import { ConfigService } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import type { FastifyListenOptions } from 'fastify'
import { Logger } from 'nestjs-pino'

import { AppModule } from './app.module'
import { HttpListeners, listenerCount } from './common/http-listeners'
import { registerImageBody } from './common/image-body'
import { enableWebCors } from './common/web-cors'
import type { Env } from './config/env.schema'
import { registerSaveBody } from './modules/manual-save/save-body'

/**
 * 요청 본문 상한. 동기화의 올리기 묶음이 가장 크다. 사냥 입력이 붙은 가계부 기록 100건이 130KB 안팎이고, 품목이 많은 기록을
 * 묶을 때는 앱이 이 상한 안으로 나눠 보낸다. 넘으면 요청 전체가 413 이다. 그림 경로와 저장 경로는 자기 상한을 따로 둔다.
 */
const BODY_LIMIT_BYTES = 256 * 1024

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: BODY_LIMIT_BYTES, trustProxy: true }),
    { bufferLogs: true },
  )
  app.useLogger(app.get(Logger))
  registerImageBody(app)
  registerSaveBody(app)
  // SIGTERM 에 새 연결을 받지 않고, 처리 중이던 요청이 끝나면 DB 풀을 닫고 끝낸다.
  app.enableShutdownHooks()

  const config = app.get(ConfigService<Env, true>)
  enableWebCors(app, config.get('WEB_ORIGINS', { infer: true }))
  const listeners = new HttpListeners(
    app.getHttpAdapter().getInstance(),
    listenerCount(config.get('HTTP_LISTENERS', { infer: true })),
  )
  // `reusePort` 는 Fastify 의 타입에 없지만 Fastify 가 받은 값을 `net.Server.listen` 에 그대로 넘긴다.
  await app.listen({
    port: config.get('PORT', { infer: true }),
    host: config.get('HOST', { infer: true }),
    reusePort: listeners.reusePort,
  } as FastifyListenOptions)
  await listeners.openExtra()
}

void bootstrap()
