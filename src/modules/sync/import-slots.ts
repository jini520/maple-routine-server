import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import { Slots } from '../../common/slots'
import type { Env } from '../../config/env.schema'

/** 처음 올리기가 동시에 도는 요청 수. 한 요청이 DB 연결 하나를 잡아, 넘는 요청까지 받으면 풀이 차 다른 경로가 막힌다. */
@Injectable()
export class SyncImportSlots extends Slots {
  constructor(config: ConfigService<Env, true>) {
    super(config.get('SYNC_IMPORT_MAX_RUNS', { infer: true }))
  }
}
