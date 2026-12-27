import { LoopDelay } from './loop-delay'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 이벤트 루프를 ms 동안 막는다 */
function block(ms: number): void {
  const until = performance.now() + ms
  while (performance.now() < until) {
    // 다른 일이 끼어들지 못하게 돈다.
  }
}

describe('LoopDelay', () => {
  // 대기실은 이 값으로 Node 가 밀렸는지 안다. DB 쪽의 줄은 Node 가 밀려도 비어 있다.
  it('이벤트 루프를 막으면 그 1초의 평균 지연이 오르고, 막지 않으면 다음 1초에 내려간다', async () => {
    const delay = new LoopDelay()
    delay.start()
    try {
      await sleep(1_200)
      const quiet = delay.lastSecondMeanMs

      // 100ms 씩 막고 5ms 씩 숨을 돌린다. 2.3초쯤이라 평균을 내는 1초 하나가 통째로 그 안에 든다. 조용한 때가 섞인 1초는 평균이
      // 낮게 나온다. 조용한 때는 20ms 마다, 막힌 때는 105ms 마다 한 번 재서 조용한 쪽의 수가 많다.
      for (let i = 0; i < 22; i += 1) {
        block(100)
        await sleep(5)
      }
      const blocked = delay.lastSecondMeanMs

      await sleep(2_200)
      const after = delay.lastSecondMeanMs

      // 조용한 때의 값은 테스트를 돌리는 기계가 바쁘면 오른다. 막힌 때와 견준다.
      expect(blocked).toBeGreaterThan(50)
      expect(quiet).toBeLessThan(blocked / 2)
      expect(after).toBeLessThan(blocked / 2)
    } finally {
      delay.stop()
    }
  }, 15_000)

  it('보고는 지난 보고 뒤의 평균과 가장 긴 지연을 주고, 다음 보고는 그 뒤의 것만 센다', async () => {
    const delay = new LoopDelay()
    delay.start()
    try {
      await sleep(50)
      block(300)
      await sleep(1_300)
      const first = delay.report()
      await sleep(1_300)
      const second = delay.report()

      expect(first.maxMs).toBeGreaterThan(200)
      expect(first.meanMs).toBeLessThan(first.maxMs)
      expect(second.maxMs).toBeLessThan(first.maxMs / 2)
    } finally {
      delay.stop()
    }
  }, 15_000)
})
