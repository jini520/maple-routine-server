import { Logger } from '@nestjs/common'

import { logRejections } from './rejection-log'

describe('logRejections', () => {
  // 사유 뒤에 붙는 값은 줄 id 와 메이플 ID 해시다. 그대로 실으면 누구의 기록인지가 로그에 남고, 값마다 다른 묶음이 되어 세지 못한다.
  it('같은 표 · 코드 · 사유의 거절을 한 묶음으로 세고, 사유 뒤의 값은 싣지 않는다', () => {
    const logger = new Logger('test')
    const logged = jest.spyOn(logger, 'log').mockImplementation(() => undefined)

    logRejections(logger, '올리기 거절', [
      {
        table: 'bossDrops',
        code: null,
        reason: '수익 건이 없다: 0b3f6f0e-0000-4000-8000-000000000001',
      },
      { table: 'bossDrops', code: 'record_deleted', reason: '다른 기기에서 지운 기록이다' },
      {
        table: 'bossDrops',
        code: null,
        reason: '수익 건이 없다: 0b3f6f0e-0000-4000-8000-000000000002',
      },
      {
        table: 'cashbookEntries',
        code: 'maple_id_not_registered',
        reason: `이 신원의 메이플 ID 가 아니다: ${'a'.repeat(64)}`,
      },
      { table: null, code: null, reason: '기록의 table · action · row 가 틀렸다' },
    ])

    expect(logged.mock.calls).toEqual([
      [
        {
          rejected: [
            { table: 'bossDrops', code: null, reason: '수익 건이 없다', count: 2 },
            {
              table: 'bossDrops',
              code: 'record_deleted',
              reason: '다른 기기에서 지운 기록이다',
              count: 1,
            },
            {
              table: 'cashbookEntries',
              code: 'maple_id_not_registered',
              reason: '이 신원의 메이플 ID 가 아니다',
              count: 1,
            },
            { table: null, code: null, reason: '기록의 table · action · row 가 틀렸다', count: 1 },
          ],
        },
        '올리기 거절',
      ],
    ])
  })
})
