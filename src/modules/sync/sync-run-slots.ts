import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { Slots } from '../../common/slots'
import type { Env } from '../../config/env.schema'

/** 올리기와 받기를 합쳐 동시에 도는 요청 수. 대기실을 모르는 옛 앱이 켜자마자 몰려도 풀을 다 잡지 않게 한다. */
@Injectable()
export class SyncRunSlots extends Slots {
  constructor(config: ConfigService<Env, true>) {
    super(config.get('SYNC_PUSH_PULL_MAX_RUNS', { infer: true }))
  }
}
