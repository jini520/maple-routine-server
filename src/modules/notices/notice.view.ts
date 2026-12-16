import type { Notice, NoticeBlock } from './notice.types'
import type { NoticeRow } from './notices.repository'

/** 행을 앱 계약으로. body NULL 은 빈 문자열이고 나머지 빈 칸은 싣지 않는다. */
export function toNotice(row: NoticeRow & { blocks?: NoticeBlock[] | null }): Notice {
  return {
    id: row.noticeKey,
    kind: row.kind,
    title: row.title,
    body: row.body ?? '',
    publishedAt: row.publishedAt.toISOString(),
    ...(row.link === null ? {} : { link: row.link }),
    ...(row.thumbnailUrl === null ? {} : { thumbnailUrl: row.thumbnailUrl }),
    ...(row.startsAt === null ? {} : { startsAt: row.startsAt.toISOString() }),
    ...(row.endsAt === null ? {} : { endsAt: row.endsAt.toISOString() }),
    ...(row.blocks === null || row.blocks === undefined ? {} : { blocks: row.blocks }),
  }
}
