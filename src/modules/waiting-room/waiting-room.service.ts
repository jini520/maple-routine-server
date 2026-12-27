import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Interval } from '@nestjs/schedule'
import { Pool } from 'pg'

import type { Env } from '../../config/env.schema'
import { SyncRunSlots } from '../sync/sync-run-slots'
import { ServerLoadService } from './server-load.service'
import { type WaitingAnswer, WaitingLine } from './waiting-line'

/** 대기열이 있는 동안 길이와 들인 수를 남기는 간격. 배포한 뒤 몰림 때 몇 대가 얼마나 기다렸는지 잰다 */
const REPORT_INTERVAL_MS = 10_000

/**
 * 앱을 켠 기기에 차례를 세운다. DB 를 쓰지 않아 몰린 때도 바로 답한다. 서버가 바쁜 것은 연결 풀과 올리기 · 받기의 자리, 이벤트 루프
 * 지연에서 읽는다. 두 상한의 합이 풀보다 작아 연결만 보면 몰려도 바쁜 줄 모르고, DB 쪽의 줄은 Node 가 밀려도 비어 있다
 */
@Injectable()
export class WaitingRoomService {
  private readonly logger = new Logger(WaitingRoomService.name)
  private readonly line: WaitingLine

  constructor(
    config: ConfigService<Env, true>,
    pool: Pool,
    syncRuns: SyncRunSlots,
    load: ServerLoadService,
  ) {
    const busyLoopDelayMs = config.get('WAITING_ROOM_BUSY_LOOP_DELAY_MS', { infer: true })
    this.line = new WaitingLine(
      {
        admitPerSecond: config.get('WAITING_ROOM_ADMIT_PER_S', { infer: true }),
        burst: config.get('WAITING_ROOM_BURST', { infer: true }),
        pollSeconds: config.get('WAITING_ROOM_POLL_S', { infer: true }),
        rememberSeconds: config.get('WAITING_ROOM_REMEMBER_S', { infer: true }),
      },
      () => pool.waitingCount > 0 || syncRuns.waiting > 0 || load.loopDelayMs > busyLoopDelayMs,
    )
  }

  ask(ticket: string | null): WaitingAnswer {
    return this.line.ask(ticket, Date.now())
  }

  @Interval(REPORT_INTERVAL_MS)
  report(): void {
    const { waiting, admitted } = this.line.report(Date.now())
    if (waiting > 0) this.logger.log({ waiting, admitted }, '대기열')
  }
}
