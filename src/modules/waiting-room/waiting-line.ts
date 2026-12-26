import { randomBytes } from 'node:crypto'

/**
 * 서버가 바쁠 때 앱을 켠 기기에 차례를 세우는 대기열. DB 를 쓰지 않고 이 프로세스의 메모리에만 있다.
 *
 * 들일 수 있는 수가 초마다 차고, 대기열이 비어 있으면 새로 온 기기를 바로 들인다. 대기열이 있으면 맨 뒤 번호를 주고 앞 번호부터
 * 들인다. 묻지 않는 번호는 대기열에서 빼되 기억해 두어, 다시 물으면 원래 차례로 돌려놓는다.
 */

export interface WaitingLineOptions {
  /** 초마다 들일 수 있는 수에 더하는 값 */
  readonly admitPerSecond: number
  /** 들일 수 있는 수의 상한. 평소의 짧은 몰림은 대기열 없이 받는다 */
  readonly burst: number
  /** 기다리는 기기가 다음에 물을 초. 이 세 배 동안 묻지 않으면 대기열에서 뺀다 */
  readonly pollSeconds: number
  /** 묻지 않는 번호를 기억하는 초 */
  readonly rememberSeconds: number
}

export type WaitingAnswer =
  | { readonly open: true }
  | {
      readonly open: false
      readonly ticket: string
      /** 이 번호 앞에서 기다리는 기기 수 */
      readonly ahead: number
      readonly etaSeconds: number
      readonly pollSeconds: number
    }

/** 지난 보고 뒤의 대기열. 대기열이 있는 동안 로그로 남긴다 */
export interface WaitingReport {
  readonly waiting: number
  readonly admitted: number
}

interface Ticket {
  readonly number: number
  seenAt: number
  status: 'waiting' | 'away' | 'admitted'
}

/** 16바이트 무작위 값의 base64url(22자). 앞 번호를 지어내 먼저 들어가지 못하게 한다 */
function randomTicket(): string {
  return randomBytes(16).toString('base64url')
}

export class WaitingLine {
  /** 번호를 받은 차례대로 들어 있다. 다시 넣어도 자리를 옮기지 않아, 늘 번호 차례로 돈다 */
  private readonly tickets = new Map<string, Ticket>()
  private tokens: number
  private refilledAt: number | null = null
  private nextNumber = 1
  /** 대기열의 앞이 지나간 가장 큰 번호. 이보다 작은 번호는 다시 물으면 바로 들인다 */
  private passedNumber = 0
  private admittedSinceReport = 0

  /**
   * @param isBusy 서버가 바쁜가. 그동안은 들일 수 있는 수를 더하지 않는다
   * @param newTicket 번호를 짓는 함수. 테스트가 읽기 쉬운 번호를 넣는다
   */
  constructor(
    private readonly options: WaitingLineOptions,
    private readonly isBusy: () => boolean,
    private readonly newTicket: () => string = randomTicket,
  ) {
    this.tokens = options.burst
  }

  /** 들일지 기다리게 할지 답한다. `ticket` 은 앞서 받은 번호이고, 처음이거나 모르면 `null` 이다 */
  ask(ticket: string | null, now: number): WaitingAnswer {
    this.forget(now)
    const known = ticket === null ? undefined : this.tickets.get(ticket)
    if (ticket !== null && known !== undefined) {
      known.seenAt = now
      if (known.status === 'away') {
        if (known.number <= this.passedNumber) {
          this.tickets.delete(ticket)
          return { open: true }
        }
        known.status = 'waiting'
      }
    }
    this.advance(now)
    if (ticket !== null && known !== undefined) {
      if (known.status === 'admitted') {
        this.tickets.delete(ticket)
        return { open: true }
      }
      return this.waitingAnswer(ticket, known)
    }
    // 들이기를 마친 뒤에도 남은 수가 있으면 대기열이 비어 있다.
    if (this.tokens >= 1) {
      this.tokens -= 1
      this.admittedSinceReport += 1
      return { open: true }
    }
    const fresh: Ticket = { number: this.nextNumber, seenAt: now, status: 'waiting' }
    this.nextNumber += 1
    const id = this.newTicket()
    this.tickets.set(id, fresh)
    return this.waitingAnswer(id, fresh)
  }

  /** 지난 보고 뒤에 들인 수와 지금 기다리는 수. 부를 때마다 들인 수를 다시 센다 */
  report(now: number): WaitingReport {
    this.forget(now)
    this.advance(now)
    const waiting = [...this.tickets.values()].filter((one) => one.status === 'waiting').length
    const admitted = this.admittedSinceReport
    this.admittedSinceReport = 0
    return { waiting, admitted }
  }

  private forget(now: number): void {
    const limit = this.options.rememberSeconds * 1000
    for (const [id, one] of this.tickets) {
      if (now - one.seenAt > limit) this.tickets.delete(id)
    }
  }

  /** 들일 수 있는 수를 채우고, 떠난 번호를 빼고, 앞 번호부터 들인다 */
  private advance(now: number): void {
    if (this.refilledAt !== null && !this.isBusy()) {
      const elapsed = Math.max(0, now - this.refilledAt) / 1000
      this.tokens = Math.min(
        this.options.burst,
        this.tokens + elapsed * this.options.admitPerSecond,
      )
    }
    this.refilledAt = now
    const awayAfter = this.options.pollSeconds * 3 * 1000
    for (const one of this.tickets.values()) {
      if (one.status === 'waiting' && now - one.seenAt > awayAfter) one.status = 'away'
    }
    for (const one of this.tickets.values()) {
      if (this.tokens < 1) break
      if (one.status !== 'waiting') continue
      one.status = 'admitted'
      this.tokens -= 1
      this.admittedSinceReport += 1
      this.passedNumber = Math.max(this.passedNumber, one.number)
    }
  }

  private waitingAnswer(id: string, mine: Ticket): WaitingAnswer {
    let ahead = 0
    for (const one of this.tickets.values()) {
      if (one.number >= mine.number) break
      if (one.status === 'waiting') ahead += 1
    }
    return {
      open: false,
      ticket: id,
      ahead,
      etaSeconds: Math.ceil((ahead + 1) / this.options.admitPerSecond),
      pollSeconds: this.options.pollSeconds,
    }
  }
}
