import { applyDecorators, HttpCode, Post } from '@nestjs/common'
import { RouteConfig } from '@nestjs/platform-fastify'

import { SAVE_ROUTE_CONFIG } from './save-body'

/**
 * 저장 경로 하나. 받으면 200 이고, 본문은 저장의 상한까지 받는다(`registerSaveBody`).
 *
 * @param path 기능 모듈 아래의 경로
 * @example @SaveRoute('income')
 */
export function SaveRoute(path: string): MethodDecorator {
  return applyDecorators(Post(path), HttpCode(200), RouteConfig(SAVE_ROUTE_CONFIG))
}
