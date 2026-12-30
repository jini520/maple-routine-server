import { Module } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { LoggerModule } from 'nestjs-pino'

import type { Env } from '../config/env.schema'

/**
 * 실패한 요청 한 줄에 싣는 것. 503 은 상한(처음 올리기 · 프렌즈 · 넥슨 대리 줄)에 걸려 일부러 돌려보낸 답이거나 넥슨의 503 을
 * 그대로 넘긴 답이라 오류(스택)를 빼고 남긴다. 몰릴 때 503 마다 스택이 붙으면 로그가 그만큼 불어난다. 다른 5xx 는 서버 잘못이라
 * 오류를 그대로 둔다.
 */
export function failedRequestObject(
  res: { statusCode: number },
  value: Record<string, unknown>,
): Record<string, unknown> {
  if (res.statusCode !== 503) return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'err'))
}

const NEXON_LOGIN_PATHS = ['/v1/auth/nexon/callback', '/v1/auth/nexon/web']

/** 요청 로그에 싣는 주소. 넥슨 로그인 콜백과 웹 시작 주소의 쿼리에는 인가 코드와 state 가 들어서 경로만 남긴다. */
export function loggedUrl(url: string): string {
  const path = url.split('?', 1)[0]
  return NEXON_LOGIN_PATHS.includes(path) ? path : url
}

/** pino 를 Nest 의 Logger 자리에 끼운다. 요청마다 JSON 한 줄이고 수준은 LOG_LEVEL 이다. */
@Module({
  imports: [
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        pinoHttp: {
          level: config.get('LOG_LEVEL', { infer: true }),
          serializers: {
            req: (req: {
              method: string
              url: string
              headers: Record<string, string | undefined>
            }) => ({
              method: req.method,
              url: loggedUrl(req.url),
              ua: req.headers['user-agent'],
            }),
          },
          customErrorObject: (_req, res, _error, value: Record<string, unknown>) =>
            failedRequestObject(res, value),
          customErrorMessage: (_req, res) =>
            res.statusCode === 503 ? 'request refused busy' : 'request errored',
        },
      }),
    }),
  ],
})
export class AppLoggerModule {}
