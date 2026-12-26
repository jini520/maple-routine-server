import { type WaitingAnswer, WaitingLine, type WaitingLineOptions } from './waiting-line'

const OPTIONS: WaitingLineOptions = {
  admitPerSecond: 1,
  burst: 2,
  pollSeconds: 3,
  rememberSeconds: 600,
}

/** 번호를 차례대로 짓는 줄. 무작위 번호로는 어느 기기의 답인지 읽기 어렵다. */
function lineOf(
  options: Partial<WaitingLineOptions> = {},
  busy: () => boolean = () => false,
): WaitingLine {
  let next = 0
  return new WaitingLine({ ...OPTIONS, ...options }, busy, () => `t${(next += 1)}`)
}

function waiting(answer: WaitingAnswer): Extract<WaitingAnswer, { open: false }> {
  if (answer.open) throw new Error('들였다')
  return answer
}

describe('WaitingLine', () => {
  // 평소에는 늘 대기열이 비어 아무것도 보이지 않아야 한다. 대기열이 생긴 뒤 온 기기가 앞질러 들어가면 먼저 온 기기가 더 기다린다.
  it('대기열이 없고 들일 수 있는 수가 남았으면 바로 들이고, 다 쓰면 새로 온 기기에 맨 뒤 번호를 준다', () => {
    const line = lineOf()

    const answers = [line.ask(null, 0), line.ask(null, 0), line.ask(null, 0), line.ask(null, 0)]

    expect(answers.slice(0, 2)).toEqual([{ open: true }, { open: true }])
    expect(answers.slice(2).map((one) => [waiting(one).ticket, waiting(one).ahead])).toEqual([
      ['t1', 0],
      ['t2', 1],
    ])
  })

  it('정한 속도로 앞 번호부터 들이고, 그동안 새로 온 기기는 남은 대기열 뒤에 선다', () => {
    const line = lineOf()
    line.ask(null, 0)
    line.ask(null, 0)
    line.ask(null, 0) // t1
    line.ask(null, 0) // t2

    const first = line.ask('t1', 1_000)
    const second = waiting(line.ask('t2', 1_000))
    const newcomer = waiting(line.ask(null, 1_000))
    const secondLater = line.ask('t2', 2_000)

    expect(first).toEqual({ open: true })
    expect([second.ahead, newcomer.ahead]).toEqual([0, 1])
    expect(secondLater).toEqual({ open: true })
  })

  // 정한 속도가 그 몰림에 너무 빨라도 서버가 바쁜 동안은 더 들이지 않는다.
  it('서버가 바쁜 동안은 들일 수 있는 수를 더하지 않는다', () => {
    let busy = true
    const line = lineOf({ burst: 1 }, () => busy)
    line.ask(null, 0)
    line.ask(null, 0) // t1

    const whileBusy = line.ask('t1', 10_000)
    busy = false
    const justCalm = line.ask('t1', 10_500)
    const calm = line.ask('t1', 11_000)

    expect([whileBusy.open, justCalm.open, calm.open]).toEqual([false, false, true])
  })

  // 남은 시간은 들이는 속도로 어림한 값이다. 묻는 간격은 앱을 고치지 않고 바꾸려고 서버가 보낸다.
  it('남은 초는 앞 기기 수에 하나를 더해 초당 들이는 수로 나눠 올린 값이고, 다음에 물을 초를 함께 준다', () => {
    const line = lineOf({ admitPerSecond: 0.5, burst: 1, pollSeconds: 4 })
    line.ask(null, 0)
    line.ask(null, 0)
    line.ask(null, 0)

    const third = waiting(line.ask(null, 0))

    expect([third.ahead, third.etaSeconds, third.pollSeconds]).toEqual([2, 6, 4])
  })

  // 떠난 기기를 세면 `앞에 N명` 이 실제보다 크다.
  it('묻는 초의 세 배 동안 묻지 않은 번호는 앞 기기 수에 세지 않는다', () => {
    const line = lineOf({ burst: 1, admitPerSecond: 0.01 })
    line.ask(null, 0)
    line.ask(null, 0) // t1
    line.ask(null, 0) // t2

    const t2Early = waiting(line.ask('t2', 9_000))
    const t2AfterT1Left = waiting(line.ask('t2', 9_001))

    expect([t2Early.ahead, t2AfterT1Left.ahead]).toEqual([1, 0])
  })

  // 다른 앱을 잠깐 본 사람이 처음부터 다시 기다리지 않게 한다.
  it('뺀 번호로 다시 물으면 앞이 아직 오지 않았으면 원래 차례로, 지났으면 바로 들인다', () => {
    const line = lineOf({ burst: 1, admitPerSecond: 0.05 })
    line.ask(null, 0)
    line.ask(null, 0) // t1
    line.ask(null, 0) // t2
    line.ask('t2', 9_500) // t1 이 빠진다

    const t1Back = waiting(line.ask('t1', 9_600))
    const t2 = waiting(line.ask('t2', 9_600))
    // t1 이 다시 떠나 빠진 뒤에 대기열의 앞이 t1 · t2 를 지나간다.
    line.ask('t2', 12_000)
    line.ask('t2', 15_000)
    line.ask('t2', 18_000)
    const t2Open = line.ask('t2', 21_000)
    const t1Later = line.ask('t1', 21_000)

    expect([t1Back.ahead, t2.ahead]).toEqual([0, 1])
    expect([t2Open, t1Later]).toEqual([{ open: true }, { open: true }])
  })

  it('기억하는 시간이 지난 번호와 모르는 번호는 새로 온 기기와 같다', () => {
    const line = lineOf({ burst: 1, admitPerSecond: 0.001, rememberSeconds: 60 })
    line.ask(null, 0)
    line.ask(null, 0) // t1
    line.ask(null, 0) // t2
    line.ask('t2', 59_000)

    const forgotten = waiting(line.ask('t1', 61_000))
    const unknown = waiting(line.ask('zz', 61_000))
    const fresh = lineOf().ask('t9', 0)

    expect([forgotten.ticket, forgotten.ahead]).toEqual(['t3', 1])
    expect([unknown.ticket, unknown.ahead]).toEqual(['t4', 2])
    expect(fresh).toEqual({ open: true })
  })

  // 앞 번호를 지어내 먼저 들어가지 못하게 한다.
  it('번호를 주지 않으면 맞히기 어려운 무작위 번호를 짓는다', () => {
    const line = new WaitingLine({ ...OPTIONS, burst: 1 }, () => false)
    line.ask(null, 0)

    const tickets = [waiting(line.ask(null, 0)).ticket, waiting(line.ask(null, 0)).ticket]

    expect(tickets[0]).not.toBe(tickets[1])
    expect(tickets.every((one) => /^[A-Za-z0-9_-]{22}$/.test(one))).toBe(true)
  })
})
