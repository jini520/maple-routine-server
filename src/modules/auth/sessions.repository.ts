import { Inject, Injectable } from '@nestjs/common'
import { and, eq, isNotNull, lte, sql } from 'drizzle-orm'

import { TimedMemo } from '../../common/timed-memo'
import { DB, type Db } from '../../database/database.module'
import { nexonAccounts, nexonSessions, users } from '../../database/schema'
import type { Platform } from './attempts.repository'

export interface SessionRow {
  id: string
  userId: string
  platform: Platform
  sealedAccessToken: Buffer
  accessExpiresAt: Date
  sealedRefreshToken: Buffer
  refreshExpiresAt: Date
}

/** 세션으로 찾은 신원. 세션 줄, 그 사람의 로그인 계정 줄(`uid_hash` 가 있는 줄), 삭제를 예약한 때다. */
export interface SessionIdentity {
  id: string
  userId: string
  platform: Platform
  /** 세션은 로그인 콜백이 로그인 계정 줄을 만든 뒤에만 생긴다. 줄이 없으면 이 세션으로 적을 넥슨 계정이 없다 */
  nexonAccountId: string | null
  deletionRequestedAt: Date | null
}

/** 세션으로 찾은 신원을 담아 두는 시간. 서버를 거치지 않고 DB 에서 직접 지운 세션이 이만큼 더 지나간다 */
export const SESSION_IDENTITY_TTL_MS = 60_000

export interface SealedTokens {
  sealedAccessToken: Buffer
  accessExpiresAt: Date
  sealedRefreshToken: Buffer
  refreshExpiresAt: Date
}

const SESSION_COLUMNS = {
  id: nexonSessions.id,
  userId: nexonSessions.userId,
  platform: nexonSessions.platform,
  sealedAccessToken: nexonSessions.sealedAccessToken,
  accessExpiresAt: nexonSessions.accessExpiresAt,
  sealedRefreshToken: nexonSessions.sealedRefreshToken,
  refreshExpiresAt: nexonSessions.refreshExpiresAt,
}

/**
 * 세션. 앱이 든 값은 해시로만 있고 넥슨 토큰은 봉한 채로 있다.
 *
 * 세션으로 찾은 신원은 메모리에 담아 둔다. 담아 두지 않으면 로그인한 요청마다 신원을 찾으러 DB 를 오간다. 세션을 지우는 함수는
 * 모두 여기 있고 담아 둔 것을 함께 지운다. 그래서 로그아웃한 세션이 담아 둔 신원으로 지나가지 않는다.
 */
@Injectable()
export class SessionsRepository {
  /** 모르는 세션은 담지 않는다. 지어낸 값을 계속 보내 메모리를 채울 수 있다. 삭제를 예약한 사람도 담지 않아 취소가 바로 듣는다 */
  private readonly identities = new TimedMemo<SessionIdentity | null>(
    SESSION_IDENTITY_TTL_MS,
    (identity) => identity !== null && identity.deletionRequestedAt === null,
  )

  constructor(@Inject(DB) private readonly db: Db) {}

  async create(
    input: { hash: Buffer; userId: string; platform: Platform } & SealedTokens,
  ): Promise<{ id: string }> {
    const [row] = await this.db
      .insert(nexonSessions)
      .values(input)
      .returning({ id: nexonSessions.id })
    if (row === undefined) throw new Error('insert 가 행을 안 돌려줬다')
    return row
  }

  /**
   * 앱이 든 값의 해시로 신원을 찾는다. 수명만 보고 넥슨은 부르지 않는다. 담아 둔 동안은 DB 를 읽지 않는다.
   *
   * DB 에서 읽을 때 세션을 마지막으로 쓴 시각이 10분보다 앞이면 고친다. 요청마다 고치면 요청마다 쓰기와 커밋이 하나씩 늘어난다.
   * 그 시각은 오래 쓰지 않은 세션을 운영에서 가려내는 데만 쓴다.
   */
  findIdentity(hash: Buffer): Promise<SessionIdentity | null> {
    return this.identities.get(hash.toString('hex'), () => this.readIdentity(hash))
  }

  private async readIdentity(hash: Buffer): Promise<SessionIdentity | null> {
    const [row] = await this.db
      .select({
        id: nexonSessions.id,
        userId: nexonSessions.userId,
        platform: nexonSessions.platform,
        nexonAccountId: nexonAccounts.id,
        deletionRequestedAt: users.deletionRequestedAt,
        stale: sql<boolean>`${nexonSessions.lastUsedAt} < now() - interval '10 minutes'`,
      })
      .from(nexonSessions)
      .innerJoin(users, eq(users.id, nexonSessions.userId))
      .leftJoin(
        nexonAccounts,
        and(eq(nexonAccounts.userId, nexonSessions.userId), isNotNull(nexonAccounts.uidHash)),
      )
      .where(eq(nexonSessions.hash, hash))
      .limit(1)
    if (row === undefined) return null
    const { stale, ...identity } = row
    if (stale) await this.touch(identity.id)
    return identity
  }

  async findById(id: string): Promise<SessionRow | null> {
    const [row] = await this.db
      .select(SESSION_COLUMNS)
      .from(nexonSessions)
      .where(eq(nexonSessions.id, id))
    return row ?? null
  }

  async updateTokens(id: string, tokens: SealedTokens): Promise<void> {
    await this.db.update(nexonSessions).set(tokens).where(eq(nexonSessions.id, id))
  }

  private async touch(id: string): Promise<void> {
    await this.db
      .update(nexonSessions)
      .set({ lastUsedAt: sql`now()` })
      .where(eq(nexonSessions.id, id))
  }

  async delete(id: string): Promise<void> {
    await this.db.delete(nexonSessions).where(eq(nexonSessions.id, id))
    this.identities.deleteWhere((identity) => identity?.id === id)
  }

  async deleteByHash(hash: Buffer): Promise<void> {
    await this.db.delete(nexonSessions).where(eq(nexonSessions.hash, hash))
    this.identities.delete(hash.toString('hex'))
  }

  /** 탈퇴가 부른다. 세션은 기록이 아니라 살아 있는 자격 증명이라 기기 둘 것을 다 거둔다. */
  async deleteByUserId(userId: string): Promise<void> {
    await this.db.delete(nexonSessions).where(eq(nexonSessions.userId, userId))
    this.identities.deleteWhere((identity) => identity?.userId === userId)
  }

  /** 갱신 토큰이 죽은 세션은 누구에게도 쓸모가 없다. 추론이 아니라 기록이라 그냥 지운다. */
  async deleteExpired(): Promise<number> {
    const rows = await this.db
      .delete(nexonSessions)
      .where(lte(nexonSessions.refreshExpiresAt, sql`now()`))
      .returning({ id: nexonSessions.id })
    if (rows.length > 0) {
      const gone = new Set(rows.map((row) => row.id))
      this.identities.deleteWhere((identity) => identity !== null && gone.has(identity.id))
    }
    return rows.length
  }
}
