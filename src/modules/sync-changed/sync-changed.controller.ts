import { Body, Controller, Header, HttpCode, Post } from '@nestjs/common'

import { ZodValidationPipe } from '../../common/zod-validation.pipe'
import { type ChangedBody, changedBody } from '../sync/sync.dto'
import { type ChangedAnswer, SyncChangedService } from './sync-changed.service'

/**
 * 기록을 적는 화면이 보이는 동안 기기가 10초마다 묻는 `바뀐 것이 있나`. 받기와 같은 번호를 받아 그 뒤에 쓴 주인이 있는지만 답한다.
 *
 * 신원을 찾지 않는다. 신원을 찾으면 묻는 요청마다 DB 를 오갈 수 있다. 답은 보낸 주인 id 에 대한 것이고, 그 id(넥슨 계정 줄 id 와
 * 메이플 ID 해시)는 그 사람의 기기만 안다.
 */
@Controller('v1/sync')
export class SyncChangedController {
  constructor(private readonly changes: SyncChangedService) {}

  @Post('changed')
  @HttpCode(200)
  @Header('cache-control', 'no-store')
  ask(@Body(new ZodValidationPipe(changedBody)) body: ChangedBody): ChangedAnswer {
    return this.changes.ask(body.cursors)
  }
}
