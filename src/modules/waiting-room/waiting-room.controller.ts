import { Controller, Get, Header, Query } from '@nestjs/common'

import type { WaitingAnswer } from './waiting-line'
import { WaitingRoomService } from './waiting-room.service'

/** 지은 번호의 길이(22)보다 넉넉한 상한. 이보다 긴 값은 받아 기억하지 않는다 */
const TICKET_MAX_LENGTH = 64

/**
 * 서버가 바쁜지 묻는 공개 조회. 앱과 웹이 켤 때와 30분 넘게 나갔다 돌아올 때 부른다. 웹이 사전 요청을 보내지 않게 머리 없는 GET 이고,
 * 번호는 주소의 `ticket` 으로 온다.
 */
@Controller()
export class WaitingRoomController {
  constructor(private readonly waitingRoom: WaitingRoomService) {}

  @Get('v1/waiting-room')
  @Header('cache-control', 'no-store')
  ask(@Query('ticket') ticket: unknown): WaitingAnswer {
    const valid =
      typeof ticket === 'string' && ticket.length > 0 && ticket.length <= TICKET_MAX_LENGTH
    return this.waitingRoom.ask(valid ? ticket : null)
  }
}
