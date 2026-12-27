import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import type { FastifyInstance } from 'fastify'

/** 내리는 동안 답을 마친 연결을 닫으러 도는 간격(ms) */
const DRAIN_SWEEP_MS = 100

/**
 * 이 플랫폼에서 같은 포트에 열 듣는 소켓 수. `reusePort` 가 리눅스에서만 되어 다른 곳은 하나
 *
 * @param configured 환경값 `HTTP_LISTENERS`
 */
export function listenerCount(configured: number): number {
  return process.platform === 'linux' ? configured : 1
}

/**
 * 서버가 같은 포트에 여는 듣는 소켓들. Fastify 가 여는 첫 소켓 말고 소켓을 더 열고, 서버를 내릴 때 함께 닫는 일
 *
 * Node 는 이벤트 루프 한 바퀴에 듣는 소켓 하나에서 새 연결을 하나만 받는다. 요청이 몰려 한 바퀴가 길어지면 새 연결로 온 요청이
 * 받아지기를 기다린다. 소켓이 여럿이면 한 바퀴에 그 수만큼 받는다. 더 연 소켓으로 온 요청도 Fastify 의 처리기가 받는다.
 *
 * 훅을 걸어야 해서 `listen` 전에 만든다.
 *
 * @example
 * const listeners = new HttpListeners(app.getHttpAdapter().getInstance(), listenerCount(count))
 * await app.listen({ port, host, reusePort: listeners.reusePort } as FastifyListenOptions)
 * await listeners.openExtra()
 */
export class HttpListeners {
  /** 첫 소켓을 열 때 `listen` 에 줄 값. 첫 소켓이 `reusePort` 로 열려야 같은 포트에 더 열 수 있다 */
  readonly reusePort: boolean

  private readonly extras: Server[] = []
  private extrasClosed: Promise<unknown> = Promise.resolve()
  private sweep: NodeJS.Timeout | undefined

  /** @param count 열 소켓 수. 첫 소켓을 포함한다 */
  constructor(
    private readonly fastify: FastifyInstance,
    private readonly count: number,
  ) {
    this.reusePort = count > 1
    // 새 연결을 받지 않게 되는 때를 첫 소켓과 맞춘다. preClose 는 Fastify 가 첫 소켓을 닫기 바로 전에 돈다.
    fastify.addHook('preClose', (done) => {
      this.stopAccepting()
      done()
    })
    // onClose 는 첫 소켓의 연결이 모두 끝난 뒤에 돈다. 더 연 소켓에서 처리 중이던 요청까지 기다린다.
    fastify.addHook('onClose', async () => {
      await this.extrasClosed
      clearInterval(this.sweep)
    })
  }

  /** 첫 소켓이 열린 주소에 나머지 소켓을 여는 일. `listen` 이 끝난 뒤에 부른다 */
  async openExtra(): Promise<void> {
    const primary = this.fastify.server
    const { port, address } = primary.address() as AddressInfo
    for (let opened = 1; opened < this.count; opened += 1) {
      const extra = createServer()
      // 연결을 얼마나 두고 언제 끊는지는 연결을 받은 서버의 값을 따른다.
      extra.keepAliveTimeout = primary.keepAliveTimeout
      extra.requestTimeout = primary.requestTimeout
      extra.headersTimeout = primary.headersTimeout
      extra.maxRequestsPerSocket = primary.maxRequestsPerSocket
      extra.timeout = primary.timeout
      extra.on('request', (req, res) => primary.emit('request', req, res))
      extra.on('clientError', (error, socket) => primary.emit('clientError', error, socket))
      await new Promise<void>((resolve, reject) => {
        extra.once('error', reject)
        extra.listen({ port, host: address, reusePort: true }, () => {
          extra.off('error', reject)
          resolve()
        })
      })
      this.extras.push(extra)
    }
  }

  private stopAccepting(): void {
    this.extrasClosed = Promise.all(
      this.extras.map((extra) => new Promise((resolve) => extra.close(resolve))),
    )
    // `close` 는 그때 쉬던 연결만 끊는다. 처리 중이던 요청의 연결은 답한 뒤에 쉬는 채로 남아, 받는 쪽이 놓을 때까지 닫기가
    // 끝나지 않는다.
    const servers = [this.fastify.server, ...this.extras]
    this.sweep = setInterval(() => {
      for (const server of servers) server.closeIdleConnections()
    }, DRAIN_SWEEP_MS)
  }
}
