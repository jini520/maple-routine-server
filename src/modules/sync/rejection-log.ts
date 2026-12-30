import type { Logger } from '@nestjs/common'

import type { ErrorCode } from '../../common/error-codes'
import type { PushResult } from './push-result'

/** 거절 한 건에서 로그에 싣는 것. 기록의 겉이 틀려 표를 모르면 table 이 null 이다. */
export interface Rejection {
  table: string | null
  code: ErrorCode | null
  reason: string
}

/**
 * 결과 가운데 거절만 골라 표를 붙인다.
 *
 * @param tableAt 그 차례의 기록이 쓰려던 표. 결과의 차례는 보낸 기록의 차례다
 */
export function rejectionsOf(
  results: readonly PushResult[],
  tableAt: (index: number) => string | null,
): Rejection[] {
  const rejections: Rejection[] = []
  results.forEach((result, index) => {
    if (result.ok) return
    rejections.push({ table: tableAt(index), code: result.code, reason: result.reason })
  })
  return rejections
}

/**
 * 거절을 표 · 코드 · 사유로 묶어 센 로그 한 줄을 남긴다. 거절이 없으면 남기지 않는다. 거절은 응답에만 실려서, 로그가 없으면
 * 기기가 `duplicate_record` · `record_deleted` 를 받고 제 줄을 지운 일을 운영에서 세지 못한다.
 *
 * 사유는 `: ` 앞까지만 싣는다. 뒤에 붙는 값이 줄 id 와 메이플 ID 해시라, 그대로 실으면 누구의 기록인지가 로그에 남는다.
 * 기록마다 한 줄을 남기지 않는 것은 서버에 메이플 ID 가 없는 계정의 올리기가 보낼 때마다 기록 수만큼 거절되기 때문이다.
 *
 * @example logRejections(this.logger, '올리기 거절', rejectionsOf(results, (at) => tableOf(records[at])))
 */
export function logRejections(
  logger: Logger,
  message: string,
  rejections: readonly Rejection[],
): void {
  if (rejections.length === 0) return
  const groups = new Map<string, Rejection & { count: number }>()
  for (const { table, code, reason } of rejections) {
    const head = reason.split(': ', 1)[0]
    const key = JSON.stringify([table, code, head])
    const group = groups.get(key)
    if (group) group.count += 1
    else groups.set(key, { table, code, reason: head, count: 1 })
  }
  logger.log({ rejected: [...groups.values()] }, message)
}
