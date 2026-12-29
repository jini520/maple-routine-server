import { Inject, Injectable, type OnModuleInit } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import type { Env } from '../../config/env.schema'
import { DB, type Db } from '../../database/database.module'
import { currentChangeSeq } from '../sync/pull.repository'
import type { ChangedBody } from '../sync/sync.dto'
import { OwnerWrites } from '../users/owner-writes'
import { ServerLoadService } from '../waiting-room/server-load.service'

export interface ChangedAnswer {
  /** 보낸 번호 뒤에 쓴 주인이 있다. 기기가 받기를 보낸다 */
  changed: boolean
  /** 기기가 다시 물을 때까지 쉴 초 */
  nextSeconds: number
}

/**
 * 기기가 보낸 번호 뒤에 바뀐 기록이 있는지 장부로 답한다. 기록을 적는 화면이 보이는 동안 10초마다 오는 요청이라 답할 때 DB 를 읽지
 * 않는다. DB 는 띄울 때 순번을 한 번 읽는다.
 */
@Injectable()
export class SyncChangedService implements OnModuleInit {
  private readonly pollSeconds: number
  private readonly busyPollSeconds: number

  constructor(
    config: ConfigService<Env, true>,
    @Inject(DB) private readonly db: Db,
    private readonly load: ServerLoadService,
    private readonly writes: OwnerWrites,
  ) {
    this.pollSeconds = config.get('SYNC_CHANGED_POLL_S', { infer: true })
    this.busyPollSeconds = config.get('SYNC_CHANGED_BUSY_POLL_S', { infer: true })
  }

  async onModuleInit(): Promise<void> {
    this.writes.boot(await currentChangeSeq(this.db))
  }

  ask(cursors: ChangedBody['cursors']): ChangedAnswer {
    const account = cursors.nexonAccount
    const changed =
      (account != null &&
        this.writes.changedAfter({ type: 'nexon_account', id: account.id }, account.changeSeq)) ||
      Object.entries(cursors.mapleIds).some(([hash, seq]) =>
        this.writes.changedAfter({ type: 'maple_id', hash }, seq),
      )
    return { changed, nextSeconds: this.load.busy ? this.busyPollSeconds : this.pollSeconds }
  }
}
