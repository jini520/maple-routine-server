import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { ConfigService } from '@nestjs/config'

import type { Env } from '../../config/env.schema'
import { AssetStore } from './asset-store'

describe('AssetStore', () => {
  let dir: string
  let store: AssetStore

  beforeEach(async () => {
    dir = join(await mkdtemp(join(tmpdir(), 'assets-')), 'nested')
    store = new AssetStore({ get: () => dir } as unknown as ConfigService<Env, true>)
  })
  afterEach(() => rm(join(dir, '..'), { recursive: true, force: true }))

  it('디렉터리를 만들어 쓰고, 같은 바이트가 이미 있으면 다시 쓰지 않으며 임시 파일을 남기지 않는다', async () => {
    await store.write('abc.png', Buffer.from('one'))
    const before = await stat(join(dir, 'abc.png'))
    await store.write('abc.png', Buffer.from('one'))
    expect((await stat(join(dir, 'abc.png'))).ino).toBe(before.ino)
    expect(await readdir(dir)).toEqual(['abc.png'])
  })

  // 이름이 내용 해시라 같은 이름에 다른 바이트가 있으면 디스크의 파일이 망가진 것이다. 그대로 두면 앱이 받아 해시가 어긋난다.
  it('같은 이름에 다른 바이트가 있으면 바꿔 쓴다', async () => {
    await store.write('abc.png', Buffer.from('broken'))
    await store.write('abc.png', Buffer.from('one'))
    expect(await readFile(join(dir, 'abc.png'), 'utf8')).toBe('one')
    expect(await readdir(dir)).toEqual(['abc.png'])
  })

  // 기록 파일은 서버가 만든 것을 다시 켠 뒤에 쓰려고 적는다. 반쯤 쓴 기록이 남으면 다시 켠 서버가 그 기록을 믿는다.
  it('기록 파일은 통째로 바꿔 쓰고 임시 파일을 남기지 않으며, 없으면 읽기가 null 이다', async () => {
    await expect(store.readRecord('cuts.json')).resolves.toBeNull()

    await store.writeRecord('cuts.json', '{"a":1}')
    await store.writeRecord('cuts.json', '{"a":2}')

    await expect(store.readRecord('cuts.json')).resolves.toBe('{"a":2}')
    expect(await readdir(dir)).toEqual(['cuts.json'])
  })
})
