import { Slots } from './slots'

describe('Slots.acquire', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  // 돌려준 자리를 수로 줄였다 늘리면 그 사이에 새로 온 요청이 기다리던 요청을 앞지른다. 먼저 온 요청부터 넘기면 몰린 때 오래
  // 기다린 요청이 처리 중에 앱의 시간 제한에 끊긴다.
  it('자리가 차면 기다렸다가, 돌려준 자리를 나중에 온 요청부터 넘겨받는다', async () => {
    const slots = new Slots(1)
    const first = await slots.acquire(1000)
    const order: string[] = []
    const second = slots.acquire(1000).then((release) => {
      order.push('second')
      return release
    })
    const third = slots.acquire(1000).then((release) => {
      order.push('third')
      return release
    })

    first?.()
    const late = slots.tryAcquire()
    const thirdRelease = await third
    thirdRelease?.()
    await second

    expect([order, late, slots.active]).toEqual([['third', 'second'], null, 1])
  })

  // 기다림을 그만둔 요청이 줄에 남으면 다음에 돌려준 자리가 아무도 쓰지 않는 요청에게 가서 상한이 줄어든다.
  it('기다리는 시간 안에 자리가 나지 않으면 null 이고, 그 뒤에 돌려준 자리는 다시 쓸 수 있다', async () => {
    const slots = new Slots(1)
    const first = await slots.acquire(1000)
    const waited = slots.acquire(1000)

    await jest.advanceTimersByTimeAsync(1000)
    const timedOut = await waited
    first?.()

    expect([timedOut, slots.active, slots.tryAcquire() === null]).toEqual([null, 0, false])
  })

  it('기다리는 시간이 0 이면 자리가 찼을 때 바로 null 이다', async () => {
    const slots = new Slots(1)
    await slots.acquire(0)

    expect(await slots.acquire(0)).toBeNull()
  })
})
