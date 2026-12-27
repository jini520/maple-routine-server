import { monitorEventLoopDelay } from 'node:perf_hooks'

/** 지연을 재는 타이머의 간격. 짧을수록 잘게 재지만 그만큼 서버를 자주 깨운다 */
const RESOLUTION_MS = 20

/** 평균을 내는 간격. 대기실이 3초마다 물으므로 그보다 짧다 */
const WINDOW_MS = 1_000

/**
 * 이벤트 루프 지연을 재는 곳. Node 가 할 일을 제때 돌리지 못해 밀린 시간이다.
 *
 * 20ms 마다 도는 타이머가 얼마나 늦게 도는지 재고 1초마다 그 1초의 평균을 낸다. 타이머는 Node 안에서 돌아 JS 를 깨우지 않는다.
 * 조용한 서버도 몇 ms 는 나온다. 할 일이 없으면 Node 가 타이머를 조금 늦게 깨운다.
 */
export class LoopDelay {
  private readonly histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
  private timer: NodeJS.Timeout | null = null
  private rolledAt = 0
  private lastMean = 0
  /** 지난 보고 뒤의 1초 평균들의 합과 수, 가장 긴 지연 */
  private sum = 0
  private windows = 0
  private max = 0

  start(): void {
    if (this.timer !== null) return
    this.histogram.enable()
    this.rolledAt = Date.now()
    this.timer = setInterval(() => this.roll(), WINDOW_MS)
    // 이 타이머만 남았으면 프로세스가 끝나게 한다.
    this.timer.unref()
  }

  stop(): void {
    if (this.timer === null) return
    clearInterval(this.timer)
    this.timer = null
    this.histogram.disable()
    this.lastMean = 0
  }

  /** 가장 최근 1초의 평균 지연(ms). 재기 전에는 0 이다 */
  get lastSecondMeanMs(): number {
    return this.lastMean
  }

  /** 지난 보고 뒤의 평균 지연과 가장 긴 지연(ms)을 주고, 다음 보고를 위해 비운다. */
  report(): { meanMs: number; maxMs: number } {
    const result = { meanMs: this.windows === 0 ? 0 : this.sum / this.windows, maxMs: this.max }
    this.sum = 0
    this.windows = 0
    this.max = 0
    return result
  }

  private roll(): void {
    const now = Date.now()
    const { count } = this.histogram
    // 재는 타이머가 한 번도 못 돌았으면 그동안 통째로 밀린 것이다.
    const whole = now - this.rolledAt
    const mean = count === 0 ? whole : delayOf(this.histogram.mean)
    const max = count === 0 ? whole : delayOf(this.histogram.max)
    this.histogram.reset()
    this.rolledAt = now
    this.lastMean = mean
    this.sum += mean
    this.windows += 1
    this.max = Math.max(this.max, max)
  }
}

/** 타이머가 돈 간격(ns)에서 정한 간격을 뺀 지연(ms) */
function delayOf(intervalNs: number): number {
  return Math.max(0, intervalNs / 1e6 - RESOLUTION_MS)
}
