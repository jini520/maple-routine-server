import { TimedMemo } from './timed-memo'

describe('TimedMemo', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-27T00:00:00Z') }))
  afterEach(() => jest.useRealTimers())

  /** 부를 때마다 1 큰 수를 읽어 주는 읽기 */
  const counting = () => {
    let reads = 0
    const load = jest.fn(async () => (reads += 1))
    return load
  }

  it('정한 시간 안에 다시 물으면 읽지 않고 담아 둔 값을 주고, 시간이 지나면 다시 읽는다', async () => {
    const memo = new TimedMemo<number>(2_000)
    const load = counting()

    expect(await memo.get('a', load)).toBe(1)
    jest.advanceTimersByTime(1_999)
    expect(await memo.get('a', load)).toBe(1)
    expect(load).toHaveBeenCalledTimes(1)

    jest.advanceTimersByTime(1)
    expect(await memo.get('a', load)).toBe(2)
    expect(await memo.get('b', load)).toBe(3)
  })

  // 앱이 몰리면 같은 답을 여러 요청이 한꺼번에 처음 묻는다. 저마다 읽으면 담아 두는 뜻이 없다.
  it('함께 처음 물은 요청은 한 번만 읽고 같은 값을 받는다', async () => {
    const memo = new TimedMemo<number>(2_000)
    let finish: (value: number) => void = () => {}
    const load = jest.fn(() => new Promise<number>((resolve) => (finish = resolve)))

    const asked = [memo.get('a', load), memo.get('a', load), memo.get('a', load)]
    finish(7)

    expect(await Promise.all(asked)).toEqual([7, 7, 7])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('읽다 실패하면 함께 기다린 요청이 모두 실패하고, 담지 않아 다음 요청이 다시 읽는다', async () => {
    const memo = new TimedMemo<number>(2_000)
    const load = jest.fn<Promise<number>, []>().mockRejectedValueOnce(new Error('DB 가 끊겼다'))
    load.mockResolvedValue(5)

    const asked = [memo.get('a', load), memo.get('a', load)]
    await expect(asked[0]).rejects.toThrow('DB 가 끊겼다')
    await expect(asked[1]).rejects.toThrow('DB 가 끊겼다')

    expect(await memo.get('a', load)).toBe(5)
    expect(load).toHaveBeenCalledTimes(2)
  })

  // 모르는 세션을 담으면 지어낸 값을 계속 보내 서버 메모리를 채울 수 있다.
  it('담지 않기로 한 값은 돌려주기만 하고 다음 요청이 다시 읽는다', async () => {
    const memo = new TimedMemo<number | null>(2_000, (value) => value !== null)
    const load = jest.fn<Promise<number | null>, []>().mockResolvedValueOnce(null)
    load.mockResolvedValue(3)

    expect(await memo.get('a', load)).toBeNull()
    expect(memo.size).toBe(0)
    expect(await memo.get('a', load)).toBe(3)
    expect(memo.size).toBe(1)
  })

  // 로그아웃이 세션을 지우는 동안 그 세션을 읽던 요청이 있으면, 읽은 값을 담을 때 지운 세션이 다시 살아난다.
  it('읽는 동안 지웠으면 그 읽기의 값은 돌려주기만 하고 담지 않는다', async () => {
    const memo = new TimedMemo<number>(2_000)
    let finish: (value: number) => void = () => {}
    const slow = jest.fn(() => new Promise<number>((resolve) => (finish = resolve)))

    const asked = memo.get('a', slow)
    memo.delete('a')
    finish(1)

    expect(await asked).toBe(1)
    expect(memo.size).toBe(0)
  })

  it('고른 값만 지우고 나머지는 둔다', async () => {
    const memo = new TimedMemo<number>(2_000)
    const load = counting()
    await memo.get('a', load)
    await memo.get('b', load)
    await memo.get('c', load)

    memo.deleteWhere((value) => value === 2)
    memo.delete('c')

    expect(await memo.get('a', load)).toBe(1)
    expect(await memo.get('b', load)).toBe(4)
    expect(await memo.get('c', load)).toBe(5)
  })

  it('시간이 지난 값은 새 값을 담을 때 메모리에서 걷는다', async () => {
    const memo = new TimedMemo<number>(2_000)
    const load = counting()
    await memo.get('a', load)
    await memo.get('b', load)

    jest.advanceTimersByTime(2_001)
    await memo.get('c', load)

    expect(memo.size).toBe(1)
  })
})
