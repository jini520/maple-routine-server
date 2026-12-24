/**
 * 동시에 도는 요청 수를 세는 자리. 넘는 요청은 상한이 지키는 것을 기다리는 동안에도 쥐면(프렌즈 스트림의 메모리) 바로 돌려보내고
 * (`tryAcquire`), 쥐지 않으면(신원을 찾기 전의 올리기 · 받기는 DB 연결을 잡지 않는다) 잠깐 기다리게 둔다(`acquire`).
 */
export class Slots {
  private count = 0
  /**
   * 자리를 기다리는 요청. 나중에 온 요청이 먼저 받는다. 앱의 시간 제한까지 남은 시간이 가장 길어서다. 먼저 온 요청부터 넘기면 몰린 때
   * 오래 기다린 요청이 처리 중에 앱의 시간 제한에 끊겨, 서버가 끊긴 요청의 일을 하느라 다른 요청까지 늦어진다.
   */
  private readonly waiters: Array<(release: () => void) => void> = []

  constructor(private readonly max: number) {}

  get active(): number {
    return this.count
  }

  /** 자리가 있으면 돌려주는 함수를 준다. 두 번 불러도 한 번만 센다. 없으면 null 이다. */
  tryAcquire(): (() => void) | null {
    if (this.count >= this.max) return null
    this.count += 1
    return this.releaser()
  }

  /**
   * 자리가 날 때까지 기다렸다가 돌려주는 함수를 준다. 그 안에 나지 않으면 null 이다.
   *
   * @param waitMs 기다리는 밀리초. 0 이면 `tryAcquire` 와 같다
   */
  acquire(waitMs: number): Promise<(() => void) | null> {
    const release = this.tryAcquire()
    if (release !== null || waitMs <= 0) return Promise.resolve(release)
    return new Promise((resolve) => {
      const waiter = (handed: () => void) => {
        clearTimeout(timer)
        resolve(handed)
      }
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1)
        resolve(null)
      }, waitMs)
      this.waiters.push(waiter)
    })
  }

  /** 돌려줄 때 기다리는 요청이 있으면 수를 줄이지 않고 자리를 넘긴다. 줄였다 늘리는 사이에 새로 온 요청이 앞지르지 않게 한다 */
  private releaser(): () => void {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiters.pop()
      if (next === undefined) this.count -= 1
      else next(this.releaser())
    }
  }
}
