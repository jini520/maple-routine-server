import { Agent, get, type IncomingHttpHeaders } from 'node:http'
import { connect, type AddressInfo } from 'node:net'

import fastify, { type FastifyInstance, type FastifyListenOptions } from 'fastify'

import { HttpListeners, listenerCount } from './http-listeners'

/** `reusePort` 는 리눅스에서만 되어, 소켓을 더 여는 스펙은 리눅스에서만 돈다 */
const describeOnLinux = process.platform === 'linux' ? describe : describe.skip

interface Answer {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

function ask(port: number, path: string, agent: Agent): Promise<Answer> {
  return new Promise((resolve, reject) => {
    get({ port, host: '127.0.0.1', path, agent }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    }).on('error', reject)
  })
}

/** 연결이 맺히는지만 본다. 받는 소켓이 없으면 거절된다 */
function connects(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ port, host: '127.0.0.1' })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

/**
 * 응답을 늦게 읽기 시작해, 연결이 닫힐 때까지 받은 바이트 수
 *
 * @param readAfterMs 요청을 보낸 뒤 읽기 시작할 때까지의 시간
 */
function receivedReadingLate(port: number, path: string, readAfterMs: number): Promise<number> {
  return new Promise((resolve) => {
    let received = 0
    const socket = connect({ port, host: '127.0.0.1' })
    socket.on('data', (chunk: Buffer) => (received += chunk.length))
    socket.on('error', () => undefined)
    socket.once('close', () => resolve(received))
    socket.once('connect', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\n\r\n`)
      socket.pause()
      setTimeout(() => socket.resume(), readAfterMs)
    })
  })
}

async function listening(
  app: FastifyInstance,
  configured: number,
): Promise<{ port: number; listeners: HttpListeners }> {
  const listeners = new HttpListeners(app, listenerCount(configured))
  await app.listen({
    port: 0,
    host: '127.0.0.1',
    reusePort: listeners.reusePort,
  } as FastifyListenOptions)
  await listeners.openExtra()
  return { port: (app.server.address() as AddressInfo).port, listeners }
}

describe('HttpListeners', () => {
  const agents: Agent[] = []
  let app: FastifyInstance | undefined

  function keepAliveAgent(): Agent {
    const agent = new Agent({ keepAlive: true })
    agents.push(agent)
    return agent
  }

  afterEach(async () => {
    for (const agent of agents.splice(0)) agent.destroy()
    await app?.close()
    app = undefined
  })

  // 응답을 마친 연결은 받는 쪽(nginx)이 놓지 않아 쉬는 채로 남는다. 그 연결이 끊길 때까지 닫기가 끝나지 않으면 systemd 가
  // 기다리다 강제로 끝낸다.
  it('내릴 때 처리 중이던 요청은 끝까지 답하고, 답한 연결을 바로 닫아 닫기를 끝낸다', async () => {
    app = fastify({ keepAliveTimeout: 30_000 })
    app.get('/slow', async () => {
      await new Promise((resolve) => setTimeout(resolve, 200))
      return { ok: true }
    })
    const { port } = await listening(app, 4)

    const answers = Array.from({ length: 16 }, () => ask(port, '/slow', keepAliveAgent()))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const startedAt = Date.now()
    await app.close()
    const closedInMs = Date.now() - startedAt

    expect((await Promise.all(answers)).map((answer) => answer.status)).toEqual(
      Array.from({ length: 16 }, () => 200),
    )
    expect(closedInMs).toBeLessThan(2_000)
  })

  // 받는 쪽이 늦게 읽으면 응답을 다 내보내기까지 시간이 걸린다. 그사이에 연결을 끊으면 받는 쪽은 잘린 본문을 받는다.
  it('내릴 때 내보내는 중이던 큰 응답을 끝까지 내보낸다', async () => {
    const body = Buffer.alloc(32 * 1024 * 1024, 97)
    app = fastify({ keepAliveTimeout: 30_000 })
    app.get('/big', async () => {
      await new Promise((resolve) => setTimeout(resolve, 200))
      return body
    })
    const { port } = await listening(app, 4)

    const received = receivedReadingLate(port, '/big', 600)
    await new Promise((resolve) => setTimeout(resolve, 50))
    await app.close()

    expect(await received).toBeGreaterThanOrEqual(body.length)
  })

  describeOnLinux('소켓을 더 열었을 때', () => {
    // 더 연 서버가 Node 의 기본 설정으로 남으면 nginx 가 다시 쓰려는 연결을 서버가 먼저 끊는다.
    it('어느 소켓이 받은 연결이든 같은 처리기가 답하고, 첫 서버의 연결 유지 설정을 따른다', async () => {
      app = fastify({ keepAliveTimeout: 9_000, maxRequestsPerSocket: 7 })
      app.get('/ping', async () => ({ ok: true }))
      let acceptedByFirst = 0
      app.server.on('connection', () => (acceptedByFirst += 1))
      const { port } = await listening(app, 4)

      const answers = await Promise.all(
        Array.from({ length: 40 }, () => ask(port, '/ping', keepAliveAgent())),
      )

      expect(new Set(answers.map((answer) => `${answer.status} ${answer.body}`))).toEqual(
        new Set(['200 {"ok":true}']),
      )
      expect(new Set(answers.map((answer) => answer.headers['keep-alive']))).toEqual(
        new Set(['timeout=9, max=7']),
      )
      expect(acceptedByFirst).toBeLessThan(40)
    })

    // 더 연 소켓이 열린 채 남으면 프로세스가 끝나지 않고, 내리는 서버가 새 연결을 계속 받는다.
    it('닫으면 더 연 소켓도 새 연결을 받지 않는다', async () => {
      app = fastify()
      const { port } = await listening(app, 4)

      const before = await Promise.all(Array.from({ length: 20 }, () => connects(port)))
      await app.close()
      const after = await Promise.all(Array.from({ length: 20 }, () => connects(port)))

      expect([before.every(Boolean), after.some(Boolean)]).toEqual([true, false])
    })
  })
})
