/**
 * 동시에 도는 요청 수를 세는 자리. 넘는 요청은 기다리게 두지 않는다. 기다리는 요청도 연결과 메모리를 쥐고 서 있어 상한을 둔 이유가
 * 없어진다.
 */
export class Slots {
  private count = 0

  constructor(private readonly max: number) {}

  get active(): number {
    return this.count
  }

  /** 자리가 있으면 돌려주는 함수를 준다. 두 번 불러도 한 번만 센다. 없으면 null 이다. */
  tryAcquire(): (() => void) | null {
    if (this.count >= this.max) return null
    this.count += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.count -= 1
    }
  }
}
