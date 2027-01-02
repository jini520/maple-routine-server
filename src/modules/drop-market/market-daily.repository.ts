import { Inject, Injectable } from '@nestjs/common'
import { and, asc, eq, gte, inArray, lte, max, not, sql } from 'drizzle-orm'

import { DB, type Db } from '../../database/database.module'
import {
  itemGroups,
  items,
  marketJudgements,
  marketPublishedDays,
  marketReferencePrices,
  marketResponses,
  maspiBasketItems,
  maspiDailyCloses,
  tradeGroups,
} from '../../database/schema'
import { CONSUMABLE_TYPE } from '../items/items'
import { SUB_OWNERS } from '../users/sub-owners'
import {
  CONSUMABLE_FROM,
  type DayReference,
  type Judgement,
  type MarketRow,
} from './daily-reference'
import type { MarketRange } from './market-range'
import { EQUIPMENT_BOX_KEY } from './market-view'

/** 시세 하나를 가르는 열쇠. 아이템 · 범위 key 다. 반지는 레벨마다 아이템 줄이 따로 있어 레벨 조각이 없다. */
export function marketKey(itemId: string, scope: string): string {
  return `${itemId}|${scope}`
}

export function parseMarketKey(key: string): { itemId: string; scope: string } {
  const [itemId, scope] = key.split('|')
  return { itemId, scope }
}

/** 계산이 쓰는 사람 열쇠. 사람 줄이 없는 익명 줄은 줄마다 따로 센다(`r:`). 판정은 사람 줄이 있는 사람만 남긴다. */
export function personOfUser(userId: string): string {
  return `u:${userId}`
}

function userOfPerson(person: string): string | null {
  return person.startsWith('u:') ? person.slice(2) : null
}

/** 범위 key 를 저장할 줄 id 로 바꾸지 못했다. message 가 그 key 다. */
export class UnknownMarketScope extends Error {}

/** 범위 key(거래권 key)와 저장할 줄 id 를 오간다. */
interface Scopes {
  rowOf(scope: string): { scopeType: 'trade_group'; scopeId: string }
  keyOf(scopeId: string): string
}

/** 하루 작업이 읽는 줄. 시세 열쇠가 붙어 있다. */
export interface DailyRow extends MarketRow {
  market: string
}

export interface StoredBasket {
  /** 이 줄을 쓰는 달의 1일 */
  month: string
  itemId: string
  scope: string
  basePriceMeso: number
  persons: number
  weight: number
  entersOn: string | null
}

/** 일일 기준가 · MASPI · 앱 응답을 저장하고 읽는다. 계산은 daily-reference · market-index · market-view 가 한다. */
@Injectable()
export class MarketDailyRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /**
   * from ~ to(KST 날짜, 둘 다 포함)에 거래된 판매가 줄. 거래권이 없는 월드는 어느 시세에도 넣지 않는다. 반지는 그 레벨의 아이템
   * 줄로, 따로 둔 줄(상자에서 나온 연마석)은 같은 물건 연결을 따라 원래 아이템으로 센다. 사람은 사람 줄이고, 부계정의 사람은 그
   * 계정을 등록한 로그인의 사람으로 센다. 소비 아이템은 `CONSUMABLE_FROM` 부터의 줄만 있고, 고르면 장비가 나오는 상자는 줄이 모두 있다.
   */
  async rowsBetween(from: string, to: string): Promise<DailyRow[]> {
    const result = await this.db.execute<{
      item_id: string
      scope: string
      person: string
      day: string
      price: number
    }>(sql`
      select coalesce(sl.original_item_id, sp.item_id) as item_id,
             tg.key as scope,
             coalesce('u:' || coalesce(so.owner_user_id, sp.user_id)::text, 'r:' || sp.id::text) as person,
             to_char((sp.priced_at at time zone 'Asia/Seoul')::date, 'YYYY-MM-DD') as day,
             sp.sale_price_meso::float8 as price
      from drop_sale_prices sp
      join items i on i.id = sp.item_id
      left join item_groups g on g.id = i.group_id
      left join same_item_links sl on sl.item_id = sp.item_id
      join worlds w on w.id = sp.world_id
      join trade_groups tg on tg.id = w.trade_group_id
      left join ${SUB_OWNERS} on so.sub_user_id = sp.user_id
      where sp.priced_at >= (${from}::date)::timestamp at time zone 'Asia/Seoul'
        and sp.priced_at < ((${to}::date + 1)::timestamp at time zone 'Asia/Seoul')
        and (
          g.type is distinct from ${CONSUMABLE_TYPE}
          or i.key ~ ${EQUIPMENT_BOX_KEY.source}
          or sp.priced_at >= (${CONSUMABLE_FROM}::date)::timestamp at time zone 'Asia/Seoul'
        )
    `)
    return result.rows.map((r) => ({
      market: marketKey(r.item_id, r.scope),
      item: r.item_id,
      person: r.person,
      day: r.day,
      priceMeso: Number(r.price),
    }))
  }

  /** 줄이 처음 거래된 KST 날짜. 줄이 없으면 null */
  async firstDay(): Promise<string | null> {
    const result = await this.db.execute<{ day: string | null }>(sql`
      select to_char(min((priced_at at time zone 'Asia/Seoul')::date), 'YYYY-MM-DD') as day
      from drop_sale_prices
    `)
    return result.rows[0]?.day ?? null
  }

  async dummyDays(from: string, to: string): Promise<Set<string>> {
    const rows = await this.db
      .select({ date: marketJudgements.date, userId: marketJudgements.userId })
      .from(marketJudgements)
      .where(
        and(
          eq(marketJudgements.isDummy, true),
          gte(marketJudgements.date, from),
          lte(marketJudgements.date, to),
        ),
      )
    return new Set(rows.map((r) => `${r.date}|${personOfUser(r.userId)}`))
  }

  async judgementSums(from: string, to: string): Promise<Map<string, Judgement>> {
    const rows = await this.db
      .select({
        userId: marketJudgements.userId,
        judged: sql<number>`sum(${marketJudgements.judgedCount})::int`,
        excluded: sql<number>`sum(${marketJudgements.excludedCount})::int`,
      })
      .from(marketJudgements)
      .where(and(gte(marketJudgements.date, from), lte(marketJudgements.date, to)))
      .groupBy(marketJudgements.userId)
    return new Map(
      rows.map((r) => [
        personOfUser(r.userId),
        { judged: Number(r.judged), excluded: Number(r.excluded) },
      ]),
    )
  }

  /**
   * from ~ to 의 일일 기준가. 시세 열쇠마다 날짜 차례다.
   *
   * @param scope 주면 그 범위(거래권 key)의 시세만 읽는다
   */
  async referencesBetween(
    from: string,
    to: string,
    scope?: string,
  ): Promise<Map<string, DayReference[]>> {
    const scopes = await this.scopes()
    const only = scope === undefined ? undefined : scopes.rowOf(scope)
    const rows = await this.db
      .select()
      .from(marketReferencePrices)
      .where(
        and(
          gte(marketReferencePrices.date, from),
          lte(marketReferencePrices.date, to),
          only === undefined ? undefined : eq(marketReferencePrices.scopeId, only.scopeId),
        ),
      )
      .orderBy(asc(marketReferencePrices.date))
    const out = new Map<string, DayReference[]>()
    for (const r of rows) {
      const key = marketKey(r.itemId, scopes.keyOf(r.scopeId))
      out.set(key, [
        ...(out.get(key) ?? []),
        {
          day: r.date,
          source: r.source,
          ref: r.referencePriceMeso,
          q1: r.rangeLowMeso,
          q3: r.rangeHighMeso,
          low: r.fenceLowMeso,
          high: r.fenceHighMeso,
          freshDay: r.freshDate,
        },
      ])
    }
    return out
  }

  async ranDays(): Promise<string[]> {
    const rows = await this.db
      .select({ date: marketPublishedDays.date })
      .from(marketPublishedDays)
      .orderBy(asc(marketPublishedDays.date))
    return rows.map((r) => r.date)
  }

  /**
   * 하루치를 한 번에 넣는다. 이미 끝낸 날이면 아무것도 바꾸지 않는다. 낸 날은 다시 쓰지 않는다. 판정은 사람 줄이 있는 사람만
   * 남긴다. 익명 줄은 다음 날 신뢰도를 물려받을 사람이 없다.
   */
  async saveDay(
    day: string,
    references: Map<string, DayReference | null>,
    judged: Map<string, Judgement>,
    dummies: Set<string>,
  ): Promise<boolean> {
    const scopes = await this.scopes()
    return this.db.transaction(async (tx) => {
      const run = await tx
        .insert(marketPublishedDays)
        .values({ date: day })
        .onConflictDoNothing()
        .returning({ id: marketPublishedDays.id })
      if (run.length === 0) return false
      const refRows = referenceRows(day, references, scopes)
      for (let i = 0; i < refRows.length; i += 500)
        await tx.insert(marketReferencePrices).values(refRows.slice(i, i + 500))
      const judgeRows = [...judged].flatMap(([person, j]) => {
        const userId = userOfPerson(person)
        return userId === null
          ? []
          : [
              {
                date: day,
                userId,
                judgedCount: j.judged,
                excludedCount: j.excluded,
                isDummy: dummies.has(person),
              },
            ]
      })
      for (let i = 0; i < judgeRows.length; i += 500)
        await tx.insert(marketJudgements).values(judgeRows.slice(i, i + 500))
      return true
    })
  }

  /** 낸 날의 범위만 갈아 끼운다. 기준가 · 울타리 · 판정은 그대로 둔다. */
  async updateRanges(day: string, ranges: Map<string, MarketRange | null>): Promise<void> {
    const scopes = await this.scopes()
    await this.db.transaction(async (tx) => {
      for (const [key, range] of ranges) {
        const m = parseMarketKey(key)
        const scope = scopes.rowOf(m.scope)
        await tx
          .update(marketReferencePrices)
          .set({ rangeLowMeso: range?.q1 ?? null, rangeHighMeso: range?.q3 ?? null })
          .where(
            and(
              eq(marketReferencePrices.date, day),
              eq(marketReferencePrices.itemId, m.itemId),
              eq(marketReferencePrices.scopeId, scope.scopeId),
            ),
          )
      }
    })
  }

  /**
   * 소비 아이템의 기준가를 날과 상관없이 모두 지운다. 소비 시세를 다시 내기 전에 부른다. 고르면 장비가 나오는 상자는 장비로
   * 재므로 지우지 않는다. 지우면 다시 낼 수 없는 지난 시세가 사라진다.
   */
  async deleteConsumableReferences(): Promise<void> {
    await this.db.delete(marketReferencePrices).where(
      inArray(
        marketReferencePrices.itemId,
        this.db
          .select({ id: items.id })
          .from(items)
          .innerJoin(itemGroups, eq(itemGroups.id, items.groupId))
          .where(
            and(
              eq(itemGroups.type, CONSUMABLE_TYPE),
              not(sql`${items.key} ~ ${EQUIPMENT_BOX_KEY.source}`),
            ),
          ),
      ),
    )
  }

  /** 이미 낸 날에 기준가 줄만 더한다. 소비 시세를 다시 낼 때만 쓴다. */
  async insertReferences(
    day: string,
    references: ReadonlyMap<string, DayReference | null>,
  ): Promise<void> {
    const rows = referenceRows(day, references, await this.scopes())
    if (rows.length > 0) await this.db.insert(marketReferencePrices).values(rows)
  }

  /**
   * 월드마다 재던 바스켓 줄을 달마다 그 월드의 거래권 한 줄로 합친다. 기준가는 판 사람 수로 낸 로그 평균이라, 월드마다 구한 등락비를
   * 평균하던 것과 같은 등락비가 나온다. 무게와 드는 날은 그대로다.
   */
  async mergeWorldBasket(): Promise<void> {
    await this.db.execute(sql`
      with removed as (
        delete from maspi_basket_items where scope_type = 'world' returning *
      )
      insert into maspi_basket_items
        (month, item_id, scope_type, scope_id, base_price_meso, voter_count, index_weight, from_date)
      select r.month, r.item_id, 'trade_group', w.trade_group_id,
             round(exp(sum(r.voter_count * ln(r.base_price_meso::float8)) / sum(r.voter_count))),
             sum(r.voter_count), min(r.index_weight), min(r.from_date)
      from removed r
      join worlds w on w.id = r.scope_id
      group by r.month, r.item_id, w.trade_group_id
    `)
  }

  /** 그 달의 바스켓 줄. 그 달에 정한 것이 없으면 그 앞의 가장 가까운 달의 줄이다. */
  async basket(month: string): Promise<StoredBasket[]> {
    const scopes = await this.scopes()
    const latest = this.db
      .select({ month: max(maspiBasketItems.month) })
      .from(maspiBasketItems)
      .where(lte(maspiBasketItems.month, month))
    const rows = await this.db
      .select()
      .from(maspiBasketItems)
      .where(eq(maspiBasketItems.month, latest))
    return rows.map((r) => ({
      month: r.month,
      itemId: r.itemId,
      scope: scopes.keyOf(r.scopeId),
      basePriceMeso: r.basePriceMeso,
      persons: r.voterCount,
      weight: r.indexWeight,
      entersOn: r.fromDate,
    }))
  }

  async saveBasket(rows: StoredBasket[]): Promise<void> {
    if (rows.length === 0) return
    const scopes = await this.scopes()
    await this.db
      .insert(maspiBasketItems)
      .values(
        rows.map((r) => ({
          month: r.month,
          itemId: r.itemId,
          ...scopes.rowOf(r.scope),
          basePriceMeso: Math.round(r.basePriceMeso),
          voterCount: r.persons,
          indexWeight: r.weight,
          fromDate: r.entersOn,
        })),
      )
      .onConflictDoNothing()
  }

  async maspiBetween(from: string, to: string): Promise<{ day: string; close: number }[]> {
    return this.db
      .select({ day: maspiDailyCloses.date, close: maspiDailyCloses.close })
      .from(maspiDailyCloses)
      .where(and(gte(maspiDailyCloses.date, from), lte(maspiDailyCloses.date, to)))
      .orderBy(asc(maspiDailyCloses.date))
  }

  async saveMaspi(rows: { day: string; close: number }[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 500) {
      await this.db
        .insert(maspiDailyCloses)
        .values(rows.slice(i, i + 500).map((r) => ({ date: r.day, close: r.close })))
        .onConflictDoNothing()
    }
  }

  /** 그날 응답을 넣는다. 같은 날 같은 열쇠가 있으면 새 몸으로 바꾼다. 범위를 다시 계산하면 그날 응답도 다시 만든다. */
  async saveResponses(
    day: string,
    responses: { key: string; body: string; etag: string }[],
  ): Promise<void> {
    for (let i = 0; i < responses.length; i += 200) {
      await this.db
        .insert(marketResponses)
        .values(responses.slice(i, i + 200).map((r) => ({ date: day, ...r })))
        .onConflictDoUpdate({
          target: [marketResponses.date, marketResponses.key],
          set: { body: sql`excluded.body`, etag: sql`excluded.etag` },
        })
    }
  }

  /** 마지막으로 응답을 낸 날의 응답. 그날 신뢰 시세가 아니게 된 아이템은 지난 날의 응답이 있어도 `null` 이다. */
  async latestResponse(key: string): Promise<{ body: string; etag: string } | null> {
    const [row] = await this.db
      .select({ body: marketResponses.body, etag: marketResponses.etag })
      .from(marketResponses)
      .where(
        and(
          eq(marketResponses.key, key),
          eq(
            marketResponses.date,
            this.db.select({ date: max(marketResponses.date) }).from(marketResponses),
          ),
        ),
      )
    return row ?? null
  }

  /**
   * 아이템 id → key · 시세를 소비로 재는지. 아이템이 든 묶음의 종류로 알고, 고르면 장비가 나오는 상자는 묶음이 소비여도 장비다.
   */
  async itemsById(ids: string[]): Promise<Map<string, { key: string; consumable: boolean }>> {
    if (ids.length === 0) return new Map()
    const rows = await this.db
      .select({ id: items.id, key: items.key, type: itemGroups.type })
      .from(items)
      .leftJoin(itemGroups, eq(itemGroups.id, items.groupId))
      .where(inArray(items.id, ids))
    return new Map(
      rows.map((r) => [
        r.id,
        {
          key: r.key,
          consumable: r.type === CONSUMABLE_TYPE && !EQUIPMENT_BOX_KEY.test(r.key),
        },
      ]),
    )
  }

  /** 거래권은 줄이 둘이라 부를 때마다 읽는다. */
  private async scopes(): Promise<Scopes> {
    const groups = await this.db
      .select({ id: tradeGroups.id, key: tradeGroups.key })
      .from(tradeGroups)
    const byKey = new Map(groups.map((g) => [g.key, g.id]))
    const byId = new Map(groups.map((g) => [g.id, g.key]))
    return {
      rowOf(scope) {
        const scopeId = byKey.get(scope)
        if (scopeId === undefined) throw new UnknownMarketScope(scope)
        return { scopeType: 'trade_group', scopeId }
      },
      keyOf(scopeId) {
        const key = byId.get(scopeId)
        if (key === undefined) throw new UnknownMarketScope(scopeId)
        return key
      },
    }
  }
}

function referenceRows(
  day: string,
  references: ReadonlyMap<string, DayReference | null>,
  scopes: Scopes,
) {
  return [...references].flatMap(([key, r]) => {
    if (r === null) return []
    const m = parseMarketKey(key)
    return [
      {
        date: day,
        itemId: m.itemId,
        ...scopes.rowOf(m.scope),
        source: r.source,
        referencePriceMeso: r.ref,
        rangeLowMeso: r.q1,
        rangeHighMeso: r.q3,
        fenceLowMeso: r.low,
        fenceHighMeso: r.high,
        freshDate: r.freshDay,
      },
    ]
  })
}
