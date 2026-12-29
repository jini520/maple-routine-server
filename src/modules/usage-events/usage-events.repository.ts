import { Inject, Injectable } from '@nestjs/common'
import { and, eq, gte, like, lt, notLike, sql } from 'drizzle-orm'

import { DB, type Db } from '../../database/database.module'
import { type platformEnum, usageEvents } from '../../database/schema'
import { personOf, SUB_OWNERS, subOwnerOf } from '../users/sub-owners'

/** 부계정을 메인과 한 명으로 세는 사람. */
const person = personOf(usageEvents.userId)

type Platform = (typeof platformEnum.enumValues)[number]

/** 묶음이 함께 싣는 값. */
export interface UsageBatch {
  userId: string
  platform: Platform
  appVersion: string
}

export interface UsageEventInput {
  type: 'visit' | 'screen' | 'action'
  name: string
  durationMs: number | null
  at: Date
}

/** 대시보드 기간. since 부터 until 앞까지. */
export interface UsageRange {
  since: Date
  until: Date
}

/** 사용자 화면의 플랫폼 고르개. 없으면 모두다. */
export interface UsageFilter {
  platform?: Platform
}

export interface UsageDayCounts {
  /** 한국 시각 YYYY-MM-DD */
  day: string
  visitors: number
  visits: number
  views: number
}

export interface UsagePart {
  name: string
  value: number
}

export interface UsageScreen {
  name: string
  visitors: number
  views: number
  medianMs: number | null
}

/** 튜토리얼에서 한 일 하나를 한 사람 수. */
export interface UsageTutorialCount {
  /** shown · decline · start · skip · exit · done · lost */
  kind: string
  tutorial: string
  /** `단계-동작`. 튜토리얼 전체에서 센 줄은 null 이다 */
  place: string | null
  people: number
}

/** 튜토리얼의 동작 이름. `guide-<종류>:<튜토리얼>` 이고, 도중에 한 일은 뒤에 `:<단계>-<동작>` 이 붙는다. */
const TUTORIAL_ACTIONS = 'guide-%'

/** UTC 로 자르면 한국 시각 오전 9시 전의 사건이 전날로 간다. */
const kstDay = sql<string>`to_char(${usageEvents.occurredAt} at time zone 'Asia/Seoul', 'YYYY-MM-DD')`

@Injectable()
export class UsageEventsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** 사건을 줄마다 적는다. 기기 시각이 받은 시각보다 미래면 받은 시각으로 자른다. */
  async insert(batch: UsageBatch, events: readonly UsageEventInput[]): Promise<void> {
    if (events.length === 0) return
    const now = new Date()
    await this.db.insert(usageEvents).values(
      events.map((event) => ({
        ...batch,
        type: event.type,
        name: event.name,
        durationMs: event.durationMs,
        occurredAt: event.at > now ? now : event.at,
        receivedAt: now,
      })),
    )
  }

  /** 기준 시각보다 앞선 줄을 지우고 지운 수를 돌려준다. */
  async deleteBefore(cutoff: Date): Promise<number> {
    const deleted = await this.db
      .delete(usageEvents)
      .where(lt(usageEvents.occurredAt, cutoff))
      .returning({ id: usageEvents.id })
    return deleted.length
  }

  /** 날마다 방문자 · 방문 · 화면 조회. 사건이 없는 날은 빠진다. 오래된 날부터. */
  dailyCounts(range: UsageRange, filter: UsageFilter = {}): Promise<UsageDayCounts[]> {
    return this.db
      .select({
        day: kstDay,
        visitors: sql<number>`count(distinct ${person})::int`,
        visits: sql<number>`(count(*) filter (where ${usageEvents.type} = 'visit'))::int`,
        views: sql<number>`(count(*) filter (where ${usageEvents.type} = 'screen'))::int`,
      })
      .from(usageEvents)
      .leftJoin(SUB_OWNERS, subOwnerOf(usageEvents.userId))
      .where(this.within(range, filter))
      .groupBy(kstDay)
      .orderBy(sql`1`)
  }

  /** 날마다 동작 이름별 횟수. 튜토리얼은 `tutorialCounts` 가 세고, 나머지 이름은 거르지 않아 앱이 동작을 더하면 줄이 생긴다. */
  dailyActions(range: UsageRange): Promise<{ day: string; name: string; count: number }[]> {
    return this.db
      .select({ day: kstDay, name: usageEvents.name, count: sql<number>`count(*)::int` })
      .from(usageEvents)
      .where(
        and(
          this.within(range, {}),
          eq(usageEvents.type, 'action'),
          notLike(usageEvents.name, TUTORIAL_ACTIONS),
        ),
      )
      .groupBy(kstDay, usageEvents.name)
      .orderBy(sql`1`, usageEvents.name)
  }

  /**
   * 튜토리얼마다 한 일별 사람 수. 단계가 붙은 일은 튜토리얼 전체와 단계마다를 따로 센다. 단계의 수를 더하면 두 곳에서 끈 사람이 둘로
   * 잡힌다.
   */
  tutorialCounts(range: UsageRange): Promise<UsageTutorialCount[]> {
    const kind = sql<string>`substr(split_part(${usageEvents.name}, ':', 1), 7)`
    const tutorial = sql<string>`split_part(${usageEvents.name}, ':', 2)`
    const place = sql<string | null>`split_part(${usageEvents.name}, ':', 3)`
    return this.db
      .select({ kind, tutorial, place, people: sql<number>`count(distinct ${person})::int` })
      .from(usageEvents)
      .leftJoin(SUB_OWNERS, subOwnerOf(usageEvents.userId))
      .where(
        and(
          this.within(range, {}),
          eq(usageEvents.type, 'action'),
          like(usageEvents.name, TUTORIAL_ACTIONS),
        ),
      )
      .groupBy(sql`grouping sets ((${kind}, ${tutorial}), (${kind}, ${tutorial}, ${place}))`)
      .having(sql`${place} is null or ${place} <> ''`)
  }

  /** 기간 안의 서로 다른 사람. 날마다의 방문자를 더하면 여러 날 온 사람이 여럿으로 잡힌다. */
  async visitorCount(range: UsageRange, filter: UsageFilter = {}): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<number>`count(distinct ${person})::int` })
      .from(usageEvents)
      .leftJoin(SUB_OWNERS, subOwnerOf(usageEvents.userId))
      .where(this.within(range, filter))
    return row?.n ?? 0
  }

  /**
   * 기간 방문자를 플랫폼 · 신원 · 앱 버전으로 나눈다. 한 사람은 한 칸에만 센다. 부계정은 메인과 한 사람이다. 둘 다 쓴 사람을 양쪽에
   * 세면 나눈 합이 방문자보다 커진다.
   *
   * 플랫폼과 앱 버전은 기간 끝까지 남은 사건 가운데 그 사람의 마지막 모바일 사건의 값이고, 모바일 사건이 없으면 웹이다. 웹은 모바일
   * 사용자가 곁들여 쓰는 경우가 많아서, 기간 안의 마지막 사건으로 나누면 같은 사람이 기간마다 모바일과 웹을 오간다. 플랫폼을 고르면
   * 그 플랫폼의 사건을 보낸 방문자를 이 사람의 플랫폼으로 나눈다.
   *
   * 신원도 사건의 값이 아니라 사람의 값이다. 로그인한 넥슨 계정 줄이 있으면 키만 넣은 기기를 쓰는 동안에도 로그인으로 센다.
   *
   * 마지막 모바일 사건은 방문자와 그 부계정마다 `(user_id, occurred_at)` 색인으로 하나씩 집는다. 표 전체를 사람마다 줄 세우면 운영
   * DB 의 작업 메모리를 넘어 디스크로 정렬한다.
   *
   * 방문자는 `user_id` 로 먼저 줄인 뒤 사람으로 바꾼다. 사람 식으로 바로 distinct 하면 PostgreSQL 이 거른 사건 수를 사람 수로 보아
   * 그 수에 맞춰 계획을 짜서 느려진다.
   */
  async composition(
    range: UsageRange,
    filter: UsageFilter = {},
  ): Promise<{ platform: UsagePart[]; identity: UsagePart[]; version: UsagePart[] }> {
    const platform = filter.platform ? sql`and platform = ${filter.platform}` : sql``
    const result = await this.db.execute<{ dim: string; name: string; value: number }>(sql`
      with visitors as (
        select distinct ${personOf(sql`u.user_id`)} as person
          from (
            select distinct user_id
              from ${usageEvents}
             where user_id is not null and occurred_at >= ${range.since} and occurred_at < ${range.until} ${platform}
          ) u
          left join ${SUB_OWNERS} on ${subOwnerOf(sql`u.user_id`)}
      ),
      members as (
        select person, person as user_id from visitors
        union
        select so.owner_user_id, so.sub_user_id from ${SUB_OWNERS} join visitors v on v.person = so.owner_user_id
      ),
      mobile as (
        select distinct on (mb.person) mb.person, m.platform, m.app_version
          from members mb
          cross join lateral (
            select e.platform::text as platform, e.app_version, e.occurred_at
              from ${usageEvents} e
             where e.user_id = mb.user_id and e.platform <> 'web' and e.occurred_at < ${range.until}
             order by e.occurred_at desc
             limit 1
          ) m
         order by mb.person, m.occurred_at desc
      ),
      last as (
        select coalesce(m.platform, 'web') as platform, coalesce(m.app_version, 'web') as app_version,
               case when exists (select 1 from nexon_accounts a
                                  where a.user_id = v.person and a.uid_hash is not null)
                    then 'login' else 'key' end as identity
          from visitors v
          left join mobile m on m.person = v.person
      )
      select 'platform' as dim, platform as name, count(*)::int as value from last group by platform
      union all
      select 'identity', identity, count(*)::int from last group by identity
      union all
      select 'version', app_version, count(*)::int from last group by app_version
      order by 1, 3 desc, 2`)
    const pick = (dim: string): UsagePart[] =>
      result.rows.filter((r) => r.dim === dim).map((r) => ({ name: r.name, value: r.value }))
    return { platform: pick('platform'), identity: pick('identity'), version: pick('version') }
  }

  /** 방문을 시작한 한국 시각의 요일(월요일 0)과 시마다 방문 수. */
  visitHours(
    range: UsageRange,
    filter: UsageFilter = {},
  ): Promise<{ weekday: number; hour: number; visits: number }[]> {
    const local = sql`(${usageEvents.occurredAt} at time zone 'Asia/Seoul')`
    const weekday = sql<number>`(extract(isodow from ${local})::int - 1)`
    const hour = sql<number>`extract(hour from ${local})::int`
    return this.db
      .select({ weekday, hour, visits: sql<number>`count(*)::int` })
      .from(usageEvents)
      .where(and(this.within(range, filter), eq(usageEvents.type, 'visit')))
      .groupBy(weekday, hour)
      .orderBy(sql`1`, sql`2`)
  }

  /** 화면마다 방문자 · 본 횟수 · 체류 중앙값. 방문자가 많은 화면부터. */
  screenStats(range: UsageRange): Promise<UsageScreen[]> {
    return this.db
      .select({
        name: usageEvents.name,
        visitors: sql<number>`count(distinct ${person})::int`,
        views: sql<number>`count(*)::int`,
        medianMs: sql<
          number | null
        >`percentile_cont(0.5) within group (order by ${usageEvents.durationMs})::float8`,
      })
      .from(usageEvents)
      .leftJoin(SUB_OWNERS, subOwnerOf(usageEvents.userId))
      .where(and(this.within(range, {}), eq(usageEvents.type, 'screen')))
      .groupBy(usageEvents.name)
      .orderBy(sql`2 desc`, sql`3 desc`, usageEvents.name)
  }

  /** 화면 하나의 날마다 방문자. 오래된 날부터. */
  screenDaily(name: string, range: UsageRange): Promise<{ day: string; visitors: number }[]> {
    return this.db
      .select({ day: kstDay, visitors: sql<number>`count(distinct ${person})::int` })
      .from(usageEvents)
      .leftJoin(SUB_OWNERS, subOwnerOf(usageEvents.userId))
      .where(
        and(this.within(range, {}), eq(usageEvents.type, 'screen'), eq(usageEvents.name, name)),
      )
      .groupBy(kstDay)
      .orderBy(sql`1`)
  }

  private within(range: UsageRange, filter: UsageFilter) {
    return and(
      gte(usageEvents.occurredAt, range.since),
      lt(usageEvents.occurredAt, range.until),
      filter.platform ? eq(usageEvents.platform, filter.platform) : undefined,
    )
  }
}
