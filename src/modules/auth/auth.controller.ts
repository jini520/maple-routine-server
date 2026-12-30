import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Logger,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'

import { ZodValidationPipe } from '../../common/zod-validation.pipe'
import { callbackQuery, loginBody, sessionBody, type LoginBody, type SessionBody } from './auth.dto'
import { ATTEMPT_TTL_MS, AuthService, CALLBACK_PATH, WEB_START_PATH } from './auth.service'
import { bearerOf, SessionGuard } from './session.guard'

/** 넥슨 화면에서 돌아올 때까지 아무것도 캐시되면 안 된다. 302 가 캐시되면 다음 로그인이 옛 짝으로 간다. */
const NO_STORE = 'no-store'

/** 콜백이 어떤 경우에도 돌아가는 곳. 짝을 못 찾았을 때도 앱으로는 돌려보내야 한다. */
const FALLBACK_RETURN = 'com.mapleroutine.app://oauth/callback'

const WEB_COOKIE = 'nexon_login_web'

/**
 * 웹에서 시작했다는 쿠키의 `Set-Cookie`. 0 이면 지운다. `Lax` 여야 넥슨에서 돌아오는 첫 이동에 실린다.
 *
 * @example reply.header('set-cookie', webCookie(600))
 */
function webCookie(maxAgeSeconds: number): string {
  return `${WEB_COOKIE}=1; Path=${CALLBACK_PATH}; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`
}

function hasWebCookie(request: FastifyRequest): boolean {
  return (request.headers.cookie ?? '').split(';').some((pair) => pair.trim() === `${WEB_COOKIE}=1`)
}

@Controller()
export class AuthController {
  private readonly logger = new Logger(AuthController.name)

  constructor(private readonly auth: AuthService) {}

  /** ①. 짝을 만들고 넥슨 화면 주소와 되묻기 열쇠를 준다. state 는 주지 않는다. */
  @Post('v1/auth/nexon/login')
  @Header('Cache-Control', NO_STORE)
  login(@Body(new ZodValidationPipe(loginBody)) body: LoginBody) {
    return this.auth.start(body.platform)
  }

  /**
   * ②. 웹만 거친다. 쿠키를 남기고 넥슨으로 보낸다. 넥슨의 동의 취소는 state 없이 와서, 콜백이 이 쿠키로 웹인지 가린다.
   * 로그인 시작(①)의 응답으로는 쿠키를 못 남긴다. 웹과 api 는 출처가 달라 브라우저가 그 응답의 쿠키를 버린다.
   */
  @Get(WEB_START_PATH)
  async web(@Query('state') state: unknown, @Res() reply: FastifyReply): Promise<void> {
    const location = this.auth.webAuthorizeUrl(typeof state === 'string' ? state : undefined)
    await reply
      .header('cache-control', NO_STORE)
      .header('set-cookie', webCookie(ATTEMPT_TTL_MS / 1000))
      .redirect(location, 302)
  }

  /** ③. 넥슨이 부른다. 무슨 일이 있어도 302 다. 안 그러면 사용자가 브라우저 에러 화면에 갇힌다. */
  @Get(CALLBACK_PATH)
  async callback(
    @Query() query: unknown,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    const fromWeb = hasWebCookie(request)
    if (fromWeb) reply.header('set-cookie', webCookie(0))
    let location = FALLBACK_RETURN
    try {
      const parsed = callbackQuery.safeParse(query)
      location = await this.auth.callback(parsed.success ? parsed.data : {}, fromWeb)
    } catch (error) {
      this.logger.error(`콜백에서 던졌다: ${String(error)}`)
    }
    await reply.header('cache-control', NO_STORE).redirect(location, 302)
  }

  /** ④. 열쇠 둘로 세션을 받는다. gone 만 404 이고 나머지는 status 로 가른다. */
  @Post('v1/auth/nexon/session')
  @Header('Cache-Control', NO_STORE)
  async session(@Body(new ZodValidationPipe(sessionBody)) body: SessionBody) {
    const result = await this.auth.redeem(body.redeemKey, body.receipt)
    if (result.status === 'gone') throw new NotFoundException({ status: 'gone' })
    return result
  }

  /** 로그아웃. 가드가 세션을 확인했으니 같은 값으로 지운다. */
  @Delete('v1/auth/nexon/session')
  @UseGuards(SessionGuard)
  @HttpCode(204)
  async logout(@Req() request: FastifyRequest): Promise<void> {
    const value = bearerOf(request)
    if (value !== null) await this.auth.logout(value)
  }
}
