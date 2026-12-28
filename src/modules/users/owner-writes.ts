import type { RecordOwner } from './owner-locks'

function keyOf(owner: RecordOwner): string {
  return owner.type === 'maple_id' ? `maple_id:${owner.hash}` : `nexon_account:${owner.id}`
}

/**
 * 주인마다 마지막으로 쓴 변경 번호를 메모리에 두는 장부. 기기가 `바뀐 것이 있나` 를 물으면 기록 표를 읽지 않고 여기서 답한다.
 *
 * 서버는 프로세스 하나라 장부 하나로 모든 요청에 답한다. 다시 띄우면 비므로 띄울 때의 순번을 함께 둔다. 적힌 것이 없는 주인은 보낸
 * 번호가 그 순번보다 작으면 그사이의 쓰기를 못 받았을 수 있어 바뀐 것으로 답한다.
 */
export class OwnerWrites {
  private readonly last = new Map<string, number>()
  private bootSeq: number | null = null

  /** @param seq 서버를 띄울 때의 순번 */
  boot(seq: number): void {
    this.bootSeq = seq
  }

  /** @param seq 그 주인들의 쓰기보다 앞서지 않고, 그 쓰기를 못 본 받기가 돌려준 번호보다는 큰 변경 번호 */
  note(owners: readonly RecordOwner[], seq: number): void {
    for (const owner of owners) {
      const key = keyOf(owner)
      if (seq > (this.last.get(key) ?? 0)) this.last.set(key, seq)
    }
  }

  /** @param seq 기기가 그 주인을 마지막으로 받은 변경 번호 */
  changedAfter(owner: RecordOwner, seq: number): boolean {
    const last = this.last.get(keyOf(owner))
    if (last !== undefined) return seq < last
    return this.bootSeq === null || seq < this.bootSeq
  }
}

/** 서버 하나에 하나인 장부. 주인을 잠그는 쪽이 적고 `바뀐 것이 있나` 가 읽는다 */
export const ownerWrites = new OwnerWrites()
