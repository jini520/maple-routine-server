import { Inject, Injectable } from '@nestjs/common'
import { and, desc, eq, gte, inArray, isNull, lt, lte, sql } from 'drizzle-orm'

import { DB, type Db } from '../../database/database.module'
import { notices } from '../../database/schema'
import type { NoticeBlock, NoticeKind } from './notice.types'

/** 목록 · 예약 · 발송이 보는 칸. blocks 는 없다. 한 줄이 57KB 까지 가서 목록에 실으면 응답이 MB 가 된다. */
export interface NoticeRow {
  id: string
  noticeKey: string
  kind: NoticeKind
  title: string
  body: string | null
  link: string | null
  thumbnailUrl: string | null
  publishedAt: Date
  startsAt: Date | null
  endsAt: Date | null
  scheduledAt: Date | null
  sentAt: Date | null
  pushTitle: string | null
  pushBody: string | null
}

export interface NoticeDetailRow extends NoticeRow {
  blocks: NoticeBlock[] | null
}

/** 관리 화면의 운영자 공지 한 줄. 고칠 때 마크다운 원문을 다시 연다. */
export interface AppNoticeRow extends NoticeRow {
  markdown: string | null
}

export interface NewNotice {
  noticeKey: string
  kind: NoticeKind
  title: string
  publishedAt: Date
  body?: string | null
  link?: string | null
  thumbnailUrl?: string | null
  startsAt?: Date | null
  endsAt?: Date | null
  blocks?: NoticeBlock[] | null
  markdown?: string | null
  scheduledAt?: Date | null
  pushTitle?: string | null
  pushBody?: string | null
  /** 넥슨 공지를 받은 시각. 운영자 공지는 비운다. */
  fetchedAt?: Date | null
  /** 썬데이 메이플 상세를 받은 시각. */
  detailFetchedAt?: Date | null
}

/** 목록에 다시 보인 넥슨 공지의 값. 회차마다 이것으로 고친다. */
export interface ListedNotice {
  noticeKey: string
  title: string
  link: string
  publishedAt: Date
  thumbnailUrl: string | null
  startsAt: Date | null
  endsAt: Date | null
}

const ROW_COLUMNS = {
  id: notices.id,
  noticeKey: notices.key,
  kind: notices.type,
  title: notices.title,
  body: notices.body,
  link: notices.link,
  thumbnailUrl: notices.thumbnailUrl,
  publishedAt: notices.publishedAt,
  startsAt: notices.startsAt,
  endsAt: notices.endsAt,
  scheduledAt: notices.scheduledAt,
  sentAt: notices.sentAt,
  pushTitle: notices.pushTitle,
  pushBody: notices.pushBody,
}

const DETAIL_COLUMNS = { ...ROW_COLUMNS, blocks: notices.blocks }

/**
 * 게시 시각이 지났다. 예약한 운영자 공지는 그 시각 전에 앱에 보이지 않는다. 게시 시각은 서버 시계로 적으므로 DB 의 now() 가
 * 아니라 서버 시계와 견준다. 두 시계가 어긋나면 지금 올린 공지가 그만큼 목록에서 빠진다.
 */
const published = () => lte(notices.publishedAt, new Date())

/** 상세의 이벤트 시작일. 없으면 올린 날짜다. 썬데이 기록의 정렬 축이다. */
const STARTS_OR_PUBLISHED = sql`coalesce(${notices.startsAt}, ${notices.publishedAt})`

@Injectable()
export class NoticesRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** 앱이 받는 목록. 최근 것부터이고 게시 시각이 지나지 않은 예약 공지는 뺀다. kinds 가 null 이면 전 분류다. */
  list(kinds: readonly NoticeKind[] | null, limit: number): Promise<NoticeRow[]> {
    return this.db
      .select(ROW_COLUMNS)
      .from(notices)
      .where(and(published(), kinds === null ? undefined : inArray(notices.type, [...kinds])))
      .orderBy(desc(notices.publishedAt), desc(notices.id))
      .limit(limit)
  }

  async findByKey(noticeKey: string): Promise<NoticeDetailRow | null> {
    const [row] = await this.db
      .select(DETAIL_COLUMNS)
      .from(notices)
      .where(and(eq(notices.key, noticeKey), published()))
      .limit(1)
    return row === undefined ? null : asDetail(row)
  }

  async hasAny(kind: NoticeKind): Promise<boolean> {
    const rows = await this.db
      .select({ id: notices.id })
      .from(notices)
      .where(eq(notices.type, kind))
      .limit(1)
    return rows.length > 0
  }

  async knownKeys(keys: readonly string[]): Promise<Set<string>> {
    if (keys.length === 0) return new Set()
    const rows = await this.db
      .select({ noticeKey: notices.key })
      .from(notices)
      .where(inArray(notices.key, [...keys]))
    return new Set(rows.map((row) => row.noticeKey))
  }

  async insert(input: NewNotice): Promise<{ id: string }> {
    const [row] = await this.db
      .insert(notices)
      .values({
        key: input.noticeKey,
        type: input.kind,
        title: input.title,
        publishedAt: input.publishedAt,
        body: input.body ?? null,
        link: input.link ?? null,
        thumbnailUrl: input.thumbnailUrl ?? null,
        startsAt: input.startsAt ?? null,
        endsAt: input.endsAt ?? null,
        blocks: input.blocks ?? null,
        markdown: input.markdown ?? null,
        scheduledAt: input.scheduledAt ?? null,
        pushTitle: input.pushTitle ?? null,
        pushBody: input.pushBody ?? null,
        fetchedAt: input.fetchedAt ?? null,
        detailFetchedAt: input.detailFetchedAt ?? null,
      })
      .returning({ id: notices.id })
    if (row === undefined) throw new Error('insert 가 행을 안 돌려줬다')
    return row
  }

  /**
   * 목록에 다시 보인 넥슨 공지를 그 값과 받은 시각으로 고친다. 알림 시각은 두어 다시 알리지 않는다.
   *
   * 기간은 목록이 준 것만 고친다. 썬데이 메이플의 기간은 상세에서 받은 값이라, 목록이 비워 보내도 지우면 기록의 정렬이 틀어진다.
   */
  async refresh(listed: readonly ListedNotice[], at: Date): Promise<void> {
    if (listed.length === 0) return
    await this.db.transaction(async (tx) => {
      for (const row of listed) {
        await tx
          .update(notices)
          .set({
            title: row.title,
            link: row.link,
            publishedAt: row.publishedAt,
            thumbnailUrl: row.thumbnailUrl,
            ...(row.startsAt === null ? {} : { startsAt: row.startsAt }),
            ...(row.endsAt === null ? {} : { endsAt: row.endsAt }),
            fetchedAt: at,
          })
          .where(and(eq(notices.key, row.noticeKey), sql`${notices.type} <> 'app'`))
      }
    })
  }

  /** 받은 시각이 before 보다 앞선 넥슨 공지를 지우고 지운 수를 준다. 운영자 공지는 받은 시각이 없어 걸리지 않는다. */
  async purgeStale(before: Date): Promise<number> {
    const rows = await this.db
      .delete(notices)
      .where(and(sql`${notices.type} <> 'app'`, lt(notices.fetchedAt, before)))
      .returning({ id: notices.id })
    return rows.length
  }

  /** 주어진 열쇠 가운데 상세를 받은 시각이 before 보다 앞선 것. */
  async staleDetailKeys(keys: readonly string[], before: Date): Promise<Set<string>> {
    if (keys.length === 0) return new Set()
    const rows = await this.db
      .select({ noticeKey: notices.key })
      .from(notices)
      .where(and(inArray(notices.key, [...keys]), lt(notices.detailFetchedAt, before)))
    return new Set(rows.map((row) => row.noticeKey))
  }

  /** 다시 받은 썬데이 상세로 blocks 와 기간을 고친다. */
  async updateDetail(
    noticeKey: string,
    detail: Pick<NewNotice, 'blocks' | 'startsAt' | 'endsAt'>,
    at: Date,
  ): Promise<void> {
    await this.db
      .update(notices)
      .set({
        blocks: detail.blocks ?? null,
        startsAt: detail.startsAt ?? null,
        endsAt: detail.endsAt ?? null,
        detailFetchedAt: at,
      })
      .where(eq(notices.key, noticeKey))
  }

  async markSent(id: string, at: Date): Promise<void> {
    await this.db.update(notices).set({ sentAt: at }).where(eq(notices.id, id))
  }

  /** 날마다(한국 시각) 분류별로 알림을 보낸 공지 수. 몇 대에 닿았는지가 아니다. 토픽 발송은 배달 수를 돌려주지 않는다. */
  sentDaily(range: {
    since: Date
    until: Date
  }): Promise<{ day: string; kind: NoticeKind; count: number }[]> {
    const day = sql<string>`to_char(${notices.sentAt} at time zone 'Asia/Seoul', 'YYYY-MM-DD')`
    return this.db
      .select({ day, kind: notices.type, count: sql<number>`count(*)::int` })
      .from(notices)
      .where(and(gte(notices.sentAt, range.since), lt(notices.sentAt, range.until)))
      .groupBy(day, notices.type)
      .orderBy(sql`1`, notices.type)
  }

  /** 운영자 공지만 최근 것부터. 관리 화면이 읽는다. */
  listApp(limit: number): Promise<AppNoticeRow[]> {
    return this.db
      .select({ ...ROW_COLUMNS, markdown: notices.markdown })
      .from(notices)
      .where(eq(notices.type, 'app'))
      .orderBy(desc(notices.publishedAt), desc(notices.id))
      .limit(limit)
  }

  /** 운영자 공지 하나. 넥슨 공지는 id 를 알아도 null 이다. 지우거나 고칠 수 있는 것이 운영자 공지뿐이라서다. */
  async findAppById(id: string): Promise<NoticeRow | null> {
    const [row] = await this.db.select(ROW_COLUMNS).from(notices).where(appRow(id)).limit(1)
    return row ?? null
  }

  /** 제목 · 내용 · 링크를 간다. 게시 시각과 알림 예약은 예약한 공지에서만 넘겨 받는다. 알림 문구는 넘겼을 때만 덮는다. */
  async updateApp(
    id: string,
    patch: {
      title: string
      markdown: string
      blocks: NoticeBlock[]
      body: string
      link: string | null
      pushTitle?: string | null
      pushBody?: string | null
      publishedAt?: Date
      scheduledAt?: Date | null
    },
  ): Promise<boolean> {
    const rows = await this.db
      .update(notices)
      .set(patch)
      .where(appRow(id))
      .returning({ id: notices.id })
    return rows.length > 0
  }

  /** 예약한 공지의 게시 시각과 알림 예약을 바꾼다. 지금 올리기가 부른다. */
  async setPublishedAt(id: string, publishedAt: Date, scheduledAt: Date | null): Promise<void> {
    await this.db.update(notices).set({ publishedAt, scheduledAt }).where(appRow(id))
  }

  async deleteApp(id: string): Promise<boolean> {
    const rows = await this.db.delete(notices).where(appRow(id)).returning({ id: notices.id })
    return rows.length > 0
  }

  /** 예약 시각이 지났고 아직 안 보낸 운영자 공지. 이른 예약부터. */
  dueScheduled(now: Date): Promise<NoticeRow[]> {
    return this.db
      .select(ROW_COLUMNS)
      .from(notices)
      .where(and(eq(notices.type, 'app'), lte(notices.scheduledAt, now), isNull(notices.sentAt)))
      .orderBy(notices.scheduledAt)
  }

  /** 이벤트를 시작일 역순으로. 썬데이 판정은 부르는 쪽이 제목으로 한다. */
  async recentEvents(limit: number): Promise<NoticeDetailRow[]> {
    const rows = await this.db
      .select(DETAIL_COLUMNS)
      .from(notices)
      .where(eq(notices.type, 'event'))
      .orderBy(desc(STARTS_OR_PUBLISHED), desc(notices.id))
      .limit(limit)
    return rows.map(asDetail)
  }
}

/** 운영자 공지 한 줄을 고르는 조건. 넥슨 공지를 지우면 되돌릴 방법이 없어 kind 를 늘 함께 본다. */
function appRow(id: string) {
  return and(eq(notices.id, id), eq(notices.type, 'app'))
}

/** jsonb 칸은 unknown 으로 온다. 쓰는 쪽이 넣은 것이라 블록 배열로 믿는다. */
function asDetail(row: NoticeRow & { blocks: unknown }): NoticeDetailRow {
  return { ...row, blocks: Array.isArray(row.blocks) ? (row.blocks as NoticeBlock[]) : null }
}
