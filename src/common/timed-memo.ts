/**
 * 열쇠마다 읽은 값을 정한 시간 동안 담아 두는 메모리. 서버가 프로세스 하나라 메모리에 둔다.
 *
 * 함께 처음 물은 요청은 한 번만 읽고 함께 기다린다. 읽다 실패한 것은 담지 않는다. 읽는 동안 지우면 그 읽기의 값은 담지 않는다.
 * 지우기 전에 읽은 값을 담으면 지운 것이 되살아난다.
 */
export class TimedMemo<V> {
  private readonly entries = new Map<string, { value: V; until: number }>()
  private readonly loading = new Map<string, Promise<V>>()
  /** 지울 때마다 오르는 번호. 읽기를 시작한 뒤 올랐으면 그 값을 담지 않는다 */
  private erased = 0
  private sweptAt = 0

  /**
   * @param ttlMs 담아 두는 시간
   * @param keeps 담을 값인지. 담지 않는 값은 돌려주기만 한다
   */
  constructor(
    private readonly ttlMs: number,
    private readonly keeps: (value: V) => boolean = () => true,
  ) {}

  /** 담아 둔 값 수. 시간이 지났지만 아직 걷지 않은 값도 센다 */
  get size(): number {
    return this.entries.size
  }

  /**
   * 담아 둔 값을 주고, 없거나 시간이 지났으면 읽는다.
   *
   * @example memo.get(`notices:${kind}:${limit}`, () => this.repo.list(kind, limit))
   */
  get(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.entries.get(key)
    if (hit !== undefined && Date.now() < hit.until) return Promise.resolve(hit.value)
    const running = this.loading.get(key)
    if (running !== undefined) return running
    const erasedAtStart = this.erased
    const task = load()
      .then((value) => {
        if (this.erased === erasedAtStart && this.keeps(value)) this.keep(key, value)
        return value
      })
      .finally(() => this.loading.delete(key))
    this.loading.set(key, task)
    return task
  }

  delete(key: string): void {
    this.erased += 1
    this.entries.delete(key)
  }

  /** 고른 값을 지운다. 값 안의 id 로 지울 때 쓴다. */
  deleteWhere(matches: (value: V) => boolean): void {
    this.erased += 1
    for (const [key, entry] of this.entries) {
      if (matches(entry.value)) this.entries.delete(key)
    }
  }

  private keep(key: string, value: V): void {
    const now = Date.now()
    if (now - this.sweptAt >= this.ttlMs) {
      this.sweptAt = now
      for (const [other, entry] of this.entries) {
        if (now >= entry.until) this.entries.delete(other)
      }
    }
    this.entries.set(key, { value, until: now + this.ttlMs })
  }
}
