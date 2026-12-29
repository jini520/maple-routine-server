/** 트랜잭션마다의 기억. 트랜잭션이 끝나 객체가 사라지면 함께 사라진다. */
const memos = new WeakMap<object, Map<string, unknown>>()

/**
 * 한 트랜잭션 안에서 같은 것을 한 번만 찾는다. 손으로 적는 저장은 같은 캐릭터 · 같은 대상의 기록을 한 트랜잭션에 수천 건 적는다.
 * 기록마다 다시 찾으면 질의가 기록 수의 몇 배가 되고, 앱 서버와 DB 가 다른 박스라 왕복 시간이 그만큼 쌓인다.
 *
 * 그 트랜잭션 안에서 바뀌지 않는 것만 맡긴다. 세이브포인트는 다른 객체라 바깥과 기억을 나누지 않는다. 되돌린 세이브포인트가
 * 만든 줄을 바깥이 있는 줄로 알지 않는다. 찾다가 던진 것은 기억하지 않는다.
 *
 * @param key 찾는 것을 가리는 글자. 종류를 앞에 붙여 다른 종류와 겹치지 않게 한다
 * @example const id = await oncePerTx(tx, `character:${mapleId}:${ocid}`, () => find(tx, mapleId, ocid))
 */
export async function oncePerTx<T>(tx: object, key: string, find: () => Promise<T>): Promise<T> {
  let memo = memos.get(tx)
  if (memo === undefined) {
    memo = new Map()
    memos.set(tx, memo)
  }
  if (memo.has(key)) return memo.get(key) as T
  const found = await find()
  memo.set(key, found)
  return found
}
