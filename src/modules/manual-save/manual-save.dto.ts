import { z } from 'zod'

/**
 * 한 저장이 실을 수 있는 기록 수. 추적하는 캐릭터 모두의 추적 항목을 한 번에 바꾸는 저장이 가장 많이 싣는다. 저장의 본문
 * 상한(`SAVE_BODY_LIMIT_BYTES`)에 들어가는 수와 비슷하게 둔다. 추적 항목 한 건이 270바이트 남짓이다.
 */
export const MANUAL_SAVE_RECORD_LIMIT = 3_000

/** 저장 한 번의 본문. 기록의 모양은 올리기와 같고, 표마다의 검사는 적을 때 한다. */
export const saveBody = z.object({
  records: z.array(z.unknown()).min(1).max(MANUAL_SAVE_RECORD_LIMIT),
})
export type SaveBody = z.infer<typeof saveBody>

/** 받은 기록 한 건. id 는 서버에 남은 줄의 id 이고, 유일 기준이 같은 줄로 합쳐졌으면 보낸 id 와 다르다. */
export interface SavedRecord {
  recordId: string | null
  id: string | null
}

export interface SaveResponse {
  results: SavedRecord[]
}
