import type { RecordOwner } from './owner-locks'
import { OwnerWrites } from './owner-writes'

describe('주인마다 마지막으로 쓴 변경 번호의 장부', () => {
  const MAPLE_ID: RecordOwner = { type: 'maple_id', hash: 'a' }
  const PERSON: RecordOwner = { type: 'nexon_account', id: 'p' }

  // 적힌 번호와 같은 번호를 보낸 기기는 그 쓰기가 끝난 뒤에 받은 기기다. 그것까지 바뀐 것으로 답하면 쓴 기기가 자기 쓰기 때문에 계속 받는다.
  it('적힌 번호보다 작은 번호를 보낸 주인만 바뀐 것으로 답한다', () => {
    const writes = new OwnerWrites()
    writes.boot(10)
    writes.note([MAPLE_ID], 12)

    expect([
      writes.changedAfter(MAPLE_ID, 11),
      writes.changedAfter(MAPLE_ID, 12),
      writes.changedAfter(PERSON, 11),
    ]).toEqual([true, false, false])
  })

  // 다시 띄우면 그 앞의 쓰기를 모른다. 띄울 때의 순번보다 작은 번호를 가진 기기는 그사이의 쓰기를 못 받았을 수 있다.
  it('적힌 것이 없는 주인은 보낸 번호가 띄울 때의 순번보다 작을 때만 바뀐 것으로 답하고, 순번을 읽기 전에는 늘 바뀐 것으로 답한다', () => {
    const writes = new OwnerWrites()
    const beforeBoot = writes.changedAfter(MAPLE_ID, 99)
    writes.boot(10)

    expect([
      beforeBoot,
      writes.changedAfter(MAPLE_ID, 9),
      writes.changedAfter(MAPLE_ID, 10),
    ]).toEqual([true, true, false])
  })

  // 부계정 등록은 커밋한 뒤에 번호를 받아 적어, 같은 주인의 다음 쓰기보다 늦게 적힐 수 있다.
  it('늦게 적은 작은 번호가 앞서 적은 큰 번호를 덮지 않는다', () => {
    const writes = new OwnerWrites()
    writes.boot(0)
    writes.note([PERSON], 20)
    writes.note([PERSON], 15)

    expect(writes.changedAfter(PERSON, 19)).toBe(true)
  })
})
