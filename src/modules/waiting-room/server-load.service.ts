import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Interval } from '@nestjs/schedule'
import { Pool } from 'pg'

import { LoopDelay } from '../../common/loop-delay'
import type { Env } from '../../config/env.schema'
import { ManualSaveSlots } from '../manual-save/manual-save-slots'
import { SyncRunSlots } from '../sync/sync-run-slots'

/** 서버 상태를 로그에 적는 간격 */
const REPORT_INTERVAL_MS = 10_000

const MB = 1024 * 1024

/**
 * 서버가 얼마나 밀렸는지 재는 곳. 대기실과 `바뀐 것이 있나` 가 서버가 바쁜지를 여기서 읽고, 10초마다 서버 상태를 로그 한 줄로 남긴다.
 *
 * 바쁜 것은 연결 풀과 올리기 · 받기의 자리, 이벤트 루프 지연에서 읽는다. 세 상한의 합이 풀보다 작아 연결만 보면 몰려도 바쁜 줄
 * 모르고, DB 쪽의 줄은 Node 가 밀려도 비어 있다. 로그가 없으면 몰린 순간에 서버가 얼마나 밀렸는지를 지난 뒤에 요청 로그의 응답
 * 시간으로 미루어 짐작해야 한다.
 */
@Injectable()
export class ServerLoadService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ServerLoadService.name)
  private readonly loop = new LoopDelay()
  private cpu = process.cpuUsage()
  private reportedAt = Date.now()
  private readonly busyLoopDelayMs: number

  constructor(
    config: ConfigService<Env, true>,
    private readonly pool: Pool,
    private readonly syncRuns: SyncRunSlots,
    private readonly saves: ManualSaveSlots,
  ) {
    this.busyLoopDelayMs = config.get('WAITING_ROOM_BUSY_LOOP_DELAY_MS', { infer: true })
  }

  onModuleInit(): void {
    this.loop.start()
  }

  onModuleDestroy(): void {
    this.loop.stop()
  }

  /**
   * DB 연결이나 올리기 · 받기의 자리를 기다리는 요청이 있거나, 가장 최근 1초의 이벤트 루프 평균 지연이 기준값을 넘는가.
   *
   * 손으로 적는 저장의 자리를 기다리는 요청은 보지 않는다. 저장의 자리는 둘뿐이라 저장 셋이 겹치기만 해도 기다림이 생기고, 그것으로
   * 바쁘다고 보면 한가한 서버가 대기실을 닫는다.
   */
  get busy(): boolean {
    return (
      this.pool.waitingCount > 0 ||
      this.syncRuns.waiting > 0 ||
      this.loop.lastSecondMeanMs > this.busyLoopDelayMs
    )
  }

  @Interval(REPORT_INTERVAL_MS)
  report(): void {
    const now = Date.now()
    const used = process.cpuUsage(this.cpu)
    const elapsedMs = Math.max(1, now - this.reportedAt)
    this.cpu = process.cpuUsage()
    this.reportedAt = now
    const delay = this.loop.report()
    const memory = process.memoryUsage()
    this.logger.log(
      {
        loopDelayMeanMs: round(delay.meanMs),
        loopDelayMaxMs: round(delay.maxMs),
        // 코어 하나를 다 쓰면 100 이다. Node 의 주 스레드와 V8 · libuv 의 보조 스레드를 합친 값이라 100 을 넘을 수 있다.
        cpuPercent: round(((used.user + used.system) / 1000 / elapsedMs) * 100),
        dbConnections: this.pool.totalCount,
        dbIdle: this.pool.idleCount,
        dbWaiting: this.pool.waitingCount,
        syncActive: this.syncRuns.active,
        syncWaiting: this.syncRuns.waiting,
        saveActive: this.saves.active,
        saveWaiting: this.saves.waiting,
        rssMb: round(memory.rss / MB),
        heapUsedMb: round(memory.heapUsed / MB),
      },
      '서버 상태',
    )
  }
}

/** 소수 한 자리 */
function round(value: number): number {
  return Math.round(value * 10) / 10
}
