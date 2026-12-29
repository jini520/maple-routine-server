import { oncePerTx } from './tx-memo'

describe('한 트랜잭션 안에서 한 번만 찾기', () => {
  it('같은 트랜잭션의 같은 열쇠는 한 번만 찾고 같은 값을 돌려준다', async () => {
    const tx = {}
    const find = jest.fn(async () => 'c1')

    expect(await oncePerTx(tx, 'character:o1', find)).toBe('c1')
    expect(await oncePerTx(tx, 'character:o1', find)).toBe('c1')
    expect(await oncePerTx(tx, 'character:o2', find)).toBe('c1')

    expect(find).toHaveBeenCalledTimes(2)
  })

  // 세이브포인트는 다른 트랜잭션 객체다. 되돌린 세이브포인트가 만든 줄을 바깥이 있는 줄로 알면 안 된다.
  it('트랜잭션이 다르면 다시 찾는다', async () => {
    const find = jest.fn(async () => 'c1')

    await oncePerTx({}, 'character:o1', find)
    await oncePerTx({}, 'character:o1', find)

    expect(find).toHaveBeenCalledTimes(2)
  })

  it('찾다가 던진 것은 기억하지 않는다', async () => {
    const tx = {}
    const find = jest
      .fn<Promise<string>, []>()
      .mockRejectedValueOnce(new Error('없다'))
      .mockResolvedValueOnce('c1')

    await expect(oncePerTx(tx, 'character:o1', find)).rejects.toThrow('없다')
    expect(await oncePerTx(tx, 'character:o1', find)).toBe('c1')
  })
})
