import { ReloginRequired } from '../auth/token.service'
import type { StreamTask } from './friends.dto'
import {
  doneLine,
  endLine,
  type EndReason,
  failLine,
  isJsonObject,
  nextCursorOf,
  pageLine,
  sanitizeBody,
} from './lines'
import { errorNameOf, TOKEN_REJECTED } from '../../clients/nexon-error'

/** 넥슨 쪽 하나. status 0 은 못 닿은 것이다. */
export interface PageResult {
  status: number
  body: Buffer
}

export type PageFetcher = (
  task: StreamTask,
  cursor: string | null,
  token: string,
  signal: AbortSignal,
) => Promise<PageResult>

/** 줄을 받는 곳. write 는 배수가 빠져 다음 쪽을 당겨도 될 때 풀린다. */
export interface LineSink {
  write(line: Buffer): Promise<void>
}

export interface RunOptions {
  tasks: readonly StreamTask[]
  /** 동시에 여는 넥슨 요청 수 */
  fanout: number
  /** 지나면 새 작업을 안 시작한다 */
  deadlineMs: number
  /** 원본 바이트. 지나면 새 작업을 안 시작한다 */
  maxBytes: number
  /** 작업 하나의 쪽 수 안전핀 */
  maxPages: number
  signal: AbortSignal
  now: () => number
  tokenFor: () => Promise<string>
  /** 넥슨이 조회에서 토큰을 거절했을 때 세션을 지운다 */
  tokenRejected: () => Promise<void>
  fetchPage: PageFetcher
  sink: LineSink
}

export interface RunSummary {
  reason: EndReason | 'aborted'
  tasks: number
  done: number
  failed: number
  pages: number
  bytes: number
  elapsedMs: number
}

/** 작업 하나가 넘길 수 없는 쪽 수. 무한 루프를 막는 안전핀이지 용량 예산이 아니다. */
export const MAX_PAGES_PER_TASK = 50

/**
 * 회차가 받은 토큰을 다시 쓰는 시간. 토큰은 만료 60초 전부터 갱신하므로, 받은 지 이 시간 안이면 만료된 토큰으로 넥슨을 부르지 않는다.
 * 60초보다 길면 만료된 토큰으로 부른다.
 */
export const TOKEN_HOLD_MS = 30_000

/**
 * 회차 하나가 받은 토큰을 30초 동안 다시 주는 함수. 회차가 쥐고 회차가 끝나면 버려서, 연 토큰이 서버 메모리에 회차보다 오래 남지 않는다.
 *
 * @param read 세션 줄을 읽어 토큰을 여는 함수. 부를 때마다 DB 를 읽는다
 * @example const tokenFor = heldToken(() => this.tokens.tokenFor(session.id), Date.now)
 */
export function heldToken(read: () => Promise<string>, now: () => number): () => Promise<string> {
  let held: { token: string; at: number } | null = null
  return async () => {
    if (held !== null && now() - held.at < TOKEN_HOLD_MS) return held.token
    const token = await read()
    held = { token, at: now() }
    return token
  }
}

/**
 * 작업 목록을 fanout 개의 일꾼이 나눠 돌며 쪽마다 줄을 흘린다.
 *
 * 시간과 바이트는 새 작업을 시작할 때만 본다. 진행 중 작업을 자르면 그 작업이 매 회차 같은
 * 자리에서 잘려 영원히 안 적히므로, 예산이 넘어도 하던 작업은 done 까지 보낸다.
 * 끊기면 end 없이 돌아온다. 앱은 end 없는 끝을 end 와 똑같이 다룬다.
 */
export async function runStream(options: RunOptions): Promise<RunSummary> {
  const { tasks, signal, sink } = options
  const startedAt = options.now()
  const state = { next: 0, done: 0, failed: 0, pages: 0, bytes: 0, stop: null as EndReason | null }

  const runTask = async (task: StreamTask, token: string): Promise<void> => {
    let cursor: string | null = null
    for (let n = 1; ; n += 1) {
      let page: PageResult
      try {
        page = await options.fetchPage(task, cursor, token, signal)
      } catch {
        if (signal.aborted) return
        page = { status: 0, body: Buffer.alloc(0) }
      }
      if (signal.aborted) return
      if (page.status !== 200 || !isJsonObject(page.body)) {
        const code = errorNameOf(page.body.toString('utf8'))
        // fail 을 실으면 앱이 조회 실패로 읽어 로그인 만료 창을 안 띄운다. 회차를 relogin 으로 끝낸다.
        if (code === TOKEN_REJECTED) {
          state.stop = 'relogin'
          await options.tokenRejected()
          return
        }
        state.failed += 1
        await sink.write(failLine(task, page.status, code))
        return
      }
      const body = sanitizeBody(page.body)
      state.pages += 1
      state.bytes += body.length
      await sink.write(pageLine(task, n, body))
      cursor = nextCursorOf(body)
      if (cursor === null) {
        state.done += 1
        await sink.write(doneLine(task, n))
        return
      }
      if (n >= options.maxPages) {
        state.failed += 1
        await sink.write(failLine(task, 0))
        return
      }
    }
  }

  const worker = async (): Promise<void> => {
    while (!signal.aborted && state.stop === null) {
      if (state.next >= tasks.length) return
      if (options.now() - startedAt >= options.deadlineMs) {
        state.stop = 'deadline'
        return
      }
      if (state.bytes >= options.maxBytes) {
        state.stop = 'budget'
        return
      }
      const task = tasks[state.next]
      state.next += 1
      let token: string
      try {
        token = await options.tokenFor()
      } catch (error) {
        if (error instanceof ReloginRequired) {
          state.stop = 'relogin'
          return
        }
        throw error
      }
      await runTask(task, token)
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(options.fanout, tasks.length) }, worker))
  } catch (error) {
    if (!signal.aborted) throw error
  }

  const summary = {
    tasks: tasks.length,
    done: state.done,
    failed: state.failed,
    pages: state.pages,
    bytes: state.bytes,
    elapsedMs: options.now() - startedAt,
  }
  if (signal.aborted) return { reason: 'aborted', ...summary }
  const reason = state.stop ?? 'done'
  await sink.write(endLine(reason))
  return { reason, ...summary }
}
