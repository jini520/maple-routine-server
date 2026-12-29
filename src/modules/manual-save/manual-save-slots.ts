import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { Slots } from '../../common/slots'
import type { Env } from '../../config/env.schema'

/**
 * 손으로 적는 저장이 동시에 도는 수. 올리기 · 받기와 자리를 함께 쓰지 않는다. 함께 쓰면 누른 저장이 몇십 건씩 싣는 묶음 올리기 뒤에
 * 줄을 선다.
 */
@Injectable()
export class ManualSaveSlots extends Slots {
  constructor(config: ConfigService<Env, true>) {
    super(config.get('MANUAL_SAVE_MAX_RUNS', { infer: true }))
  }
}
