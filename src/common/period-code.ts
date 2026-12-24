/**
 * 수익 건의 기간 값(`W202647` · `M202611`)과 날짜(`YYYY-MM-DD`)를 오가는 함수. 앱의 `lib/boss/period-code.ts` 와 같은 규칙이다.
 *
 * 주간의 번호는 그 주가 시작한 목요일의 ISO 주 번호다. 주간 초기화가 KST 목요일 0시라 한 주는 목요일부터 수요일까지다.
 */

const DAY_MS = 24 * 60 * 60 * 1000

const dateKeyOf = (time: number): string => new Date(time).toISOString().slice(0, 10)

/** 그 해 첫 목요일(UTC 자정 밀리초) */
function firstThursdayOf(year: number): number {
  const januaryFirst = Date.UTC(year, 0, 1)
  const weekday = new Date(januaryFirst).getUTCDay()
  return januaryFirst + ((4 - weekday + 7) % 7) * DAY_MS
}

/** 주의 목요일의 주간 기간 값. 목요일이 아니면 null 이다. */
export function weekCodeOf(thursday: string): string | null {
  const time = Date.parse(`${thursday}T00:00:00Z`)
  if (Number.isNaN(time) || new Date(time).getUTCDay() !== 4) return null
  const year = new Date(time).getUTCFullYear()
  const week = (time - firstThursdayOf(year)) / (7 * DAY_MS) + 1
  return `W${year}${String(week).padStart(2, '0')}`
}

/** 그 날이 든 달의 월간 기간 값 */
export const monthCodeOf = (dateKey: string): string =>
  `M${dateKey.slice(0, 4)}${dateKey.slice(5, 7)}`

/** 그 주의 마지막 날(수요일) */
export const weekEndOf = (thursday: string): string =>
  dateKeyOf(Date.parse(`${thursday}T00:00:00Z`) + 6 * DAY_MS)

/** 기간 값의 첫날. 주간은 그 목요일이고 월간은 1일이다. 다른 꼴이면 null 이다. */
export function periodStartDate(code: string): string | null {
  const monthly = /^M(\d{4})(\d{2})$/.exec(code)
  if (monthly !== null) return `${monthly[1]}-${monthly[2]}-01`
  const weekly = /^W(\d{4})(\d{2})$/.exec(code)
  if (weekly === null) return null
  return dateKeyOf(firstThursdayOf(Number(weekly[1])) + (Number(weekly[2]) - 1) * 7 * DAY_MS)
}
