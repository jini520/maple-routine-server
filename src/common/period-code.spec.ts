import { monthCodeOf, periodStartDate, weekCodeOf } from './period-code'

describe('기간 값', () => {
  // 앱의 `periodCodeOf` 와 같아야 받은 범위의 주와 수익 건의 기간 값이 맞는다. 해가 바뀌는 주는 ISO 주 번호의 해를 따른다.
  it('주의 목요일을 그 주의 기간 값으로 바꾸고, 목요일이 아니면 null 이다', () => {
    expect(
      ['2026-11-19', '2026-01-01', '2026-12-31', '2027-01-07', '2026-11-20'].map(weekCodeOf),
    ).toEqual(['W202647', 'W202601', 'W202653', 'W202701', null])
  })

  it('기간 값의 첫날은 주간이면 그 목요일, 월간이면 1일이다', () => {
    expect(['W202647', 'W202653', 'M202611', 'D20261119'].map(periodStartDate)).toEqual([
      '2026-11-19',
      '2026-12-31',
      '2026-11-01',
      null,
    ])
    expect(monthCodeOf('2026-11-19')).toBe('M202611')
  })
})
