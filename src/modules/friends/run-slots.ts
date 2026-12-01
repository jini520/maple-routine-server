import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { Slots } from '../../common/slots'
import type { Env } from '../../config/env.schema'

/** 프렌즈 스트림의 전역 동시 회차 수. 메모리가 MAX_RUNS × FANOUT × 870KB 라 이 수가 힙의 상한이다. */
@Injectable()
export class RunSlots extends Slots {
  constructor(config: ConfigService<Env, true>) {
    super(config.get('FRIENDS_MAX_RUNS', { infer: true }))
  }
}
