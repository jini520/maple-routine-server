import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { SchedulerRegistry } from '@nestjs/schedule'

import {
  type NexonNoticeItem,
  type NexonNoticeKind,
  NexonOpenApiClient,
} from '../../clients/nexon-open-api.client'
import type { Env } from '../../config/env.schema'
import { PushService } from '../push/push.service'
import { parseContents } from './contents'
import type { NoticeKind } from './notice.types'
import { type NewNotice, NoticesRepository } from './notices.repository'
import { isSundayMaple } from './sunday'

/** 올라온 지 이보다 오래된 글은 저장만 한다(썬데이는 `isLate` 가 이벤트 기간으로 본다). 씨 뿌리기가 중간에 죽거나 서버가 하루 죽었다 살아날 때 밀린 알림이 터지는 것을 막는다. */
export const STALE_MS = 6 * 60 * 60 * 1000

const DAY_MS = 24 * 60 * 60 * 1000
/** 넥슨 공지 줄을 받은 뒤 남겨 두는 기간. 넥슨 AI 에이전트 가이드의 30일 갱신 의무다. 목록에서 내려간 글은 다시 받을 수 없어 지운다. */
export const RETAIN_MS = 30 * DAY_MS
/** 목록에 있는 썬데이 글의 상세를 다시 받는 간격. 30일보다 짧으면 되고, 서버가 며칠 멈춰도 30일을 넘기지 않게 넉넉히 둔다. */
export const DETAIL_REFRESH_MS = 7 * DAY_MS

const INTERVAL_NAME = 'notice-poll'
const NEXON_KINDS: readonly NexonNoticeKind[] = ['game', 'update', 'event', 'cashshop']

export interface TickSummary {
  stored: number
  notified: number
  scheduled: number
}

/** 이벤트는 썬데이만 알린다. 목록에는 다 보이고 알림만 갈린다. */
export function shouldNotify(kind: NoticeKind, title: string): boolean {
  return kind !== 'event' || isSundayMaple(title)
}

/**
 * 1분마다 넥슨 공지 넷을 받아 새 글을 저장하고 알리고, 예약 시각이 지난 운영자 공지를 쏜다.
 *
 * 알림 실패는 그 회차에서 끝난다. sent_at 이 비어 있다고 다시 쏘지 않는다. 재시도를 두면 서버가
 * 오래 죽었다 살아날 때 밀린 알림이 한꺼번에 나간다.
 */
@Injectable()
export class NoticePoller implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(NoticePoller.name)
  private readonly intervalMs: number
  private running = false
  /** 스펙이 바꿔 끼우는 시계. */
  clock: () => Date = () => new Date()

  constructor(
    private readonly nexon: NexonOpenApiClient,
    private readonly repo: NoticesRepository,
    private readonly push: PushService,
    config: ConfigService<Env, true>,
    private readonly scheduler: SchedulerRegistry,
  ) {
    this.intervalMs = config.get('POLL_INTERVAL_MS', { infer: true })
  }

  onApplicationBootstrap(): void {
    if (!this.nexon.enabled) {
      this.logger.warn('NEXON_KEY 가 없어 넥슨 공지를 안 받는다. 예약 발송만 돈다')
    }
    const timer = setInterval(() => void this.tick(), this.intervalMs)
    this.scheduler.addInterval(INTERVAL_NAME, timer)
  }

  onModuleDestroy(): void {
    if (this.scheduler.doesExist('interval', INTERVAL_NAME)) {
      this.scheduler.deleteInterval(INTERVAL_NAME)
    }
  }

  /** 한 회차. 앞 회차가 아직 돌고 있으면 null 을 내고 건너뛴다. */
  async tick(): Promise<TickSummary | null> {
    if (this.running) return null
    this.running = true
    try {
      const summary: TickSummary = { stored: 0, notified: 0, scheduled: 0 }
      if (this.nexon.enabled) {
        for (const kind of NEXON_KINDS) {
          try {
            await this.collect(kind, summary)
          } catch (error) {
            this.logger.warn(`${kind} 목록을 못 받았다: ${String(error)}`)
          }
        }
      }
      await this.purgeStale()
      await this.sendScheduled(summary)
      if (summary.stored > 0 || summary.notified > 0 || summary.scheduled > 0) {
        this.logger.log(
          `공지 폴링: 저장 ${summary.stored} · 알림 ${summary.notified} · 예약 발송 ${summary.scheduled}`,
        )
      }
      return summary
    } finally {
      this.running = false
    }
  }

  private async collect(kind: NexonNoticeKind, summary: TickSummary): Promise<void> {
    const items = (await this.nexon.noticeList(kind)).filter((item) => this.usable(kind, item))
    const keys = items.map((item) => keyOf(kind, item))
    const known = await this.repo.knownKeys(keys)
    const now = this.clock()

    const seen = items.filter((_, i) => known.has(keys[i]))
    if (seen.length > 0) await this.refresh(kind, seen, now)

    const fresh = items.filter((_, i) => !known.has(keys[i]))
    if (fresh.length === 0) return

    // 표가 빈 분류의 첫 회차는 저장만 한다. 안 그러면 첫 배포가 알림 수십 개를 쏜다.
    const seeding = !(await this.repo.hasAny(kind))
    for (const item of fresh) {
      // 글 하나의 상세가 실패해도 그 글만 다음 회차로 미룬다. 회차를 끊으면 뒤의 새 글이 저장도 알림도 안 된다.
      let row: NewNotice | null
      try {
        row = await this.rowOf(kind, item, now)
      } catch (error) {
        this.logger.warn(
          `${keyOf(kind, item)} 상세를 못 받아 다음 회차에 다시 받는다: ${String(error)}`,
        )
        continue
      }
      if (row === null) {
        this.logger.warn(`${keyOf(kind, item)} 상세의 본문이 비어 다음 회차에 다시 받는다`)
        continue
      }
      const { id } = await this.repo.insert(row)
      summary.stored += 1

      if (seeding || !shouldNotify(kind, item.title) || isLate(row, now)) continue
      try {
        await this.push.sendNotice({
          noticeKey: row.noticeKey,
          kind,
          title: row.title,
          body: null,
          publishedAt: row.publishedAt,
          link: row.link ?? null,
          pushTitle: null,
          pushBody: null,
        })
        await this.repo.markSent(id, now)
        summary.notified += 1
      } catch (error) {
        this.logger.warn(`알림을 못 보냈다 ${row.noticeKey}: ${String(error)}`)
      }
    }
  }

  /**
   * 제목이나 날짜가 빈 글은 이번 회차에 건너뛴다. 제목이 빈 글을 저장하면 제목 없는 알림이 나가고, 날짜를 못 읽으면 저장이
   * 터진다. 다음 회차에 채워져 오면 그때 새 글이다.
   */
  private usable(kind: NexonNoticeKind, item: NexonNoticeItem): boolean {
    if (item.title.trim() !== '' && !Number.isNaN(new Date(item.date).getTime())) return true
    this.logger.warn(`${keyOf(kind, item)} 의 제목이나 날짜가 비어 이번 회차에 건너뛴다`)
    return false
  }

  /** 목록에 있는 아는 글을 다시 받은 것으로 고친다. 이미 있는 글이라 알림은 다시 나가지 않는다. */
  private async refresh(kind: NexonNoticeKind, seen: NexonNoticeItem[], now: Date): Promise<void> {
    await this.repo.refresh(
      seen.map((item) => ({
        noticeKey: keyOf(kind, item),
        title: item.title,
        link: item.url,
        publishedAt: new Date(item.date),
        thumbnailUrl: item.thumbnailUrl,
        startsAt: dateOrNull(item.startsAt),
        endsAt: dateOrNull(item.endsAt),
      })),
      now,
    )
    if (kind !== 'event') return
    const sundayKeys = seen
      .filter((item) => isSundayMaple(item.title))
      .map((item) => keyOf(kind, item))
    if (sundayKeys.length === 0) return
    const stale = await this.repo.staleDetailKeys(
      sundayKeys,
      new Date(now.getTime() - DETAIL_REFRESH_MS),
    )
    for (const item of seen) {
      const noticeKey = keyOf(kind, item)
      if (!stale.has(noticeKey)) continue
      try {
        const detail = await this.detailOf(kind, item)
        if (detail === null) continue
        await this.repo.updateDetail(noticeKey, detail, now)
      } catch (error) {
        this.logger.warn(`${noticeKey} 상세를 다시 받지 못했다: ${String(error)}`)
      }
    }
  }

  /** 받은 지 30일이 지난 넥슨 공지 줄을 지운다. 목록에 있는 글은 회차마다 고쳐져 여기에 걸리지 않는다. */
  private async purgeStale(): Promise<void> {
    try {
      await this.repo.purgeStale(new Date(this.clock().getTime() - RETAIN_MS))
    } catch (error) {
      this.logger.warn(`오래된 넥슨 공지를 지우지 못했다: ${String(error)}`)
    }
  }

  /**
   * 썬데이 메이플만 상세를 받아 blocks 를 둔다. 나머지는 목록 값만이다. 상세의 본문이 비면 null 이다.
   *
   * 기간은 상세의 값이 먼저이고 없으면 목록의 값이다. 썬데이 알림을 보낼지가 기간의 끝에 걸린다.
   */
  private async rowOf(
    kind: NexonNoticeKind,
    item: NexonNoticeItem,
    now: Date,
  ): Promise<NewNotice | null> {
    const base: NewNotice = {
      noticeKey: keyOf(kind, item),
      kind,
      title: item.title,
      link: item.url,
      publishedAt: new Date(item.date),
      thumbnailUrl: item.thumbnailUrl,
      startsAt: dateOrNull(item.startsAt),
      endsAt: dateOrNull(item.endsAt),
      blocks: null,
      fetchedAt: now,
    }
    if (kind !== 'event' || !isSundayMaple(item.title)) return base
    const detail = await this.detailOf(kind, item)
    if (detail === null) return null
    return {
      ...base,
      blocks: detail.blocks,
      startsAt: detail.startsAt ?? base.startsAt,
      endsAt: detail.endsAt ?? base.endsAt,
      detailFetchedAt: now,
    }
  }

  private async detailOf(
    kind: NexonNoticeKind,
    item: NexonNoticeItem,
  ): Promise<Pick<NewNotice, 'blocks' | 'startsAt' | 'endsAt'> | null> {
    const detail = await this.nexon.noticeDetail(kind, item.noticeId)
    const blocks = parseContents(detail.contents)
    if (blocks.length === 0) return null
    return { blocks, startsAt: dateOrNull(detail.eventStart), endsAt: dateOrNull(detail.eventEnd) }
  }

  private async sendScheduled(summary: TickSummary): Promise<void> {
    const now = this.clock()
    for (const row of await this.repo.dueScheduled(now)) {
      try {
        await this.push.sendNotice(row)
        await this.repo.markSent(row.id, now)
        summary.scheduled += 1
      } catch (error) {
        this.logger.warn(`예약 공지를 못 보냈다 ${row.noticeKey}: ${String(error)}`)
      }
    }
  }
}

/**
 * 알리기엔 늦은 글. 썬데이는 미리 써 두고 늦게 공개되기도 해서 `date` 대신 이벤트가 끝났는지(`endsAt`)로 본다. 한 주에 하나라
 * 서버가 멈췄다 켜져도 알림이 몰리지 않는다. 끝을 못 읽으면 6시간 규칙이다.
 *
 * 캐시샵도 판매 기간을 들지만 6시간 규칙이다. 기간으로 보면 서버가 오래 멈췄다 켜진 날 판매 중인 글의 알림이 한꺼번에 나간다.
 */
function isLate(row: NewNotice, now: Date): boolean {
  if (row.kind === 'event' && isSundayMaple(row.title) && row.endsAt != null) {
    return now.getTime() > row.endsAt.getTime()
  }
  return now.getTime() - row.publishedAt.getTime() > STALE_MS
}

/** 열쇠는 `{분류}-{넥슨 notice_id}` 다. 번호 체계가 분류마다 달라 번호 하나로는 못 가린다. */
function keyOf(kind: NexonNoticeKind, item: NexonNoticeItem): string {
  return `${kind}-${item.noticeId}`
}

function dateOrNull(value: string | null): Date | null {
  if (value === null) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}
