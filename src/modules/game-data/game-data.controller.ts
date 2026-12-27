import { Controller, Get, Req, Res } from '@nestjs/common'
import type { FastifyReply, FastifyRequest } from 'fastify'

import { sendSharedAnswer } from '../../common/shared-answer'
import { GameDataService } from './game-data.service'

/**
 * 게임 데이터 표 전부. 공개 조회다. 앱은 켤 때와 백그라운드에서 돌아올 때 묻고, ETag 가 바뀌면 칸 전부를 바꾼다.
 *
 * 몸의 해시를 ETag 로 단다. 앱이 돌아올 때마다 묻기 때문에, 바뀐 것이 없으면 몸 없이 304 로 끝낸다. 몸을 낼 때는 서비스가 줄여 둔 것을
 * 낸다.
 */
@Controller()
export class GameDataController {
  constructor(private readonly gameData: GameDataService) {}

  @Get('v1/game-data')
  async snapshot(@Req() req: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    await sendSharedAnswer(req, reply, await this.gameData.response())
  }
}
