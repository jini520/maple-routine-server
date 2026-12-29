import type { NestFastifyApplication } from '@nestjs/platform-fastify'

/**
 * 저장 한 번의 본문 상한. 추적 방식을 수동으로 바꾸는 저장이 가장 크다. 추적하는 캐릭터 모두의 추적 항목을 한 요청에 싣고,
 * 캐릭터 49개에 항목이 46개씩이면 2,254건 · 600KB 남짓이다. 운영 nginx 의 본문 상한(기본 1MB)과 같게 둔다.
 */
export const SAVE_BODY_LIMIT_BYTES = 1024 * 1024

declare module 'fastify' {
  interface FastifyContextConfig {
    /** 저장 경로의 표식. `SaveRoute` 가 적고 `registerSaveBody` 가 읽는다 */
    saveBody?: boolean
  }
}

/** 저장 경로가 자기 표식으로 남기는 경로 설정 */
export const SAVE_ROUTE_CONFIG = { saveBody: true } as const

/**
 * 저장 경로에만 저장의 본문 상한을 주는 훅. 나머지 경로는 앱 전체의 본문 상한(main.ts)을 그대로 쓴다.
 *
 * 경로를 등록하기 전에 불러야 한다. Fastify 는 경로를 등록할 때 이 훅을 부르고 그 뒤에 상한을 읽는다.
 *
 * @example registerSaveBody(app)
 */
export function registerSaveBody(app: NestFastifyApplication): void {
  app
    .getHttpAdapter()
    .getInstance()
    .addHook('onRoute', (route) => {
      if (route.config?.saveBody === true) route.bodyLimit = SAVE_BODY_LIMIT_BYTES
    })
}
