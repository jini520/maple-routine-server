import type { NestFastifyApplication } from '@nestjs/platform-fastify'

/**
 * 웹 주소에서 오는 요청을 받게 하는 CORS. 웹은 `mapleroutine.store` 에서 api 주소를 부르므로 브라우저가 이 허락을 먼저 묻는다.
 *
 * 허락하는 주소는 환경변수 `WEB_ORIGINS` 다. 비면 켜지 않는다. 앱은 브라우저가 아니라서 CORS 와 상관없이 부른다.
 */
export function enableWebCors(app: NestFastifyApplication, origins: readonly string[]): void {
  if (origins.length === 0) return
  // 물음의 답을 10분 기억시킨다. 기억이 없으면 Authorization 을 싣는 요청마다 OPTIONS 가 한 번 더 간다.
  app.enableCors({ origin: [...origins], maxAge: 600 })
}
