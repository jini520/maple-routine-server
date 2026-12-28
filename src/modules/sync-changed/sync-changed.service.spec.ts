import type { ConfigService } from '@nestjs/config'

import type { Env } from '../../config/env.schema'
import type { Db } from '../../database/database.module'
import { OwnerWrites } from '../users/owner-writes'
import type { ServerLoadService } from '../waiting-room/server-load.service'
import { SyncChangedService } from './sync-changed.service'

describe('SyncChangedService', () => {
  const VALUES: Partial<Env> = { SYNC_CHANGED_POLL_S: 10, SYNC_CHANGED_BUSY_POLL_S: 30 }
  const config = { get: (key: keyof Env) => VALUES[key] } as unknown as ConfigService<Env, true>
  const PERSON = 'b0a1f0de-0000-4000-8000-000000000001'
  const HASH_A = 'a'.repeat(64)
  const HASH_B = 'b'.repeat(64)

  /** 순번이 `bootSeq` 인 DB 로 띄운 서비스. `reads` 는 DB 에 보낸 문장 수다 */
  async function boot(bootSeq: number, load: { busy: boolean } = { busy: false }) {
    const writes = new OwnerWrites()
    const counted = { reads: 0 }
    const db = {
      execute: async () => {
        counted.reads += 1
        return { rows: [{ seq: String(bootSeq) }] }
      },
    } as unknown as Db
    const service = new SyncChangedService(config, db, load as ServerLoadService, writes)
    await service.onModuleInit()
    return { service, writes, counted }
  }

  // 10초마다 오는 요청이다. 기록 표를 읽으면 기록 화면을 연 기기 수만큼 DB 를 계속 오간다.
  it('보낸 주인 가운데 하나라도 그 번호 뒤에 쓴 것이 있으면 바뀐 것으로 답하고, 답할 때 DB 를 읽지 않는다', async () => {
    const { service, writes, counted } = await boot(100)
    writes.note([{ type: 'maple_id', hash: HASH_B }], 120)
    writes.note([{ type: 'nexon_account', id: PERSON }], 130)
    const cursors = (person: number, a: number, b: number) => ({
      nexonAccount: { id: PERSON, changeSeq: person },
      mapleIds: { [HASH_A]: a, [HASH_B]: b },
    })

    const answers = [
      service.ask(cursors(130, 100, 120)),
      service.ask(cursors(130, 100, 119)),
      service.ask(cursors(129, 100, 120)),
      service.ask({ nexonAccount: null, mapleIds: { [HASH_A]: 99 } }),
      service.ask({ mapleIds: {} }),
    ]

    expect(answers.map((answer) => answer.changed)).toEqual([false, true, true, true, false])
    expect(counted.reads).toBe(1)
  })

  // 바뀐 것이 있다는 답마다 기기가 받기를 보낸다. 서버가 밀릴 때는 묻는 것도 받는 것도 늦춘다.
  it('서버가 바쁘면 다음에 물을 초를 늘려 답한다', async () => {
    const load = { busy: false }
    const { service } = await boot(0, load)

    const quiet = service.ask({ mapleIds: {} }).nextSeconds
    load.busy = true

    expect([quiet, service.ask({ mapleIds: {} }).nextSeconds]).toEqual([10, 30])
  })
})
