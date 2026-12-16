import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'

import type { Env } from '../../config/env.schema'
import { AssetPacks, PACK_MAX_FILE_BYTES } from './asset-pack'
import { AssetStore } from './asset-store'
import type { AssetFileView } from './assets.repository'

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** 디렉터리에 그림을 쓰고 그 줄을 돌려준다. */
async function put(dir: string, id: string, bytes: Buffer, ext = 'png'): Promise<AssetFileView> {
  const file = `${sha(bytes)}.${ext}`
  await writeFile(join(dir, file), bytes)
  return { id, file, sha256: sha(bytes), sizeBytes: bytes.length, width: 10, height: 10 }
}

/** 앱이 하는 것처럼 묶음을 나눈다. 머리말 · 머리 길이 · 머리 JSON · 이어 붙인 바이트. */
function unpack(pack: Buffer): Array<[string, Buffer]> {
  expect(pack.subarray(0, 4).toString('ascii')).toBe('MRPK')
  const headerLength = pack.readUInt32LE(4)
  const header = JSON.parse(pack.subarray(8, 8 + headerLength).toString('ascii')) as Array<
    [string, number]
  >
  let offset = 8 + headerLength
  const out: Array<[string, Buffer]> = header.map(([name, size]) => {
    const body = pack.subarray(offset, offset + size)
    offset += size
    return [name, body]
  })
  expect(offset).toBe(pack.length)
  return out
}

describe('AssetPacks', () => {
  let dir: string
  let packs: AssetPacks

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'packs-'))
    packs = new AssetPacks(
      new AssetStore({ get: () => dir } as unknown as ConfigService<Env, true>),
    )
  })
  afterEach(async () => {
    jest.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })

  it('16KB 이하의 파일만 목록 차례로 한 번씩 묶고, 묶음 해시를 이름으로 디렉터리에 둔다', async () => {
    const a = await put(dir, 'a', Buffer.from('small-a'))
    const big = await put(dir, 'big', Buffer.alloc(PACK_MAX_FILE_BYTES + 1, 1), 'webp')
    const edge = await put(dir, 'edge', Buffer.alloc(PACK_MAX_FILE_BYTES, 2), 'webp')
    const b = await put(dir, 'b', Buffer.from('small-b'), 'jpg')
    // 같은 파일을 가리키는 다른 줄이다. 앱도 같은 파일은 한 번만 받는다.
    const sameAsA = { ...a, id: 'a2' }

    const view = await packs.packOf([b, big, a, sameAsA, edge])

    expect(view).not.toBeNull()
    const bytes = await readFile(join(dir, view!.file))
    expect(view).toEqual({
      file: `${sha(bytes)}.pack`,
      sha256: sha(bytes),
      sizeBytes: bytes.length,
      count: 3,
      maxFileBytes: PACK_MAX_FILE_BYTES,
    })
    const members = unpack(bytes)
    expect(members.map(([name]) => name)).toEqual([b.file, a.file, edge.file])
    for (const [name, body] of members) expect(`${sha(body)}.${name.split('.')[1]}`).toBe(name)
  })

  it('묶을 파일이 없으면 null 이다', async () => {
    const big = await put(dir, 'big', Buffer.alloc(PACK_MAX_FILE_BYTES + 1, 1), 'webp')
    await expect(packs.packOf([])).resolves.toBeNull()
    await expect(packs.packOf([big])).resolves.toBeNull()
  })

  // 앱은 묶음 안의 그림을 한 장씩 해시로 확인하지 않는다. 디스크의 파일이 목록과 다르면 묶지 않아야 앱에 틀린 그림이 남지 않는다.
  it('파일이 없거나 해시 · 크기가 목록과 다르면 묶지 않고 경고를 남긴다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const a = await put(dir, 'a', Buffer.from('small-a'))
    const missing = { ...a, id: 'm', file: `${'0'.repeat(64)}.png`, sha256: '0'.repeat(64) }
    const b = await put(dir, 'b', Buffer.from('small-b'))
    await writeFile(join(dir, b.file), Buffer.from('changed'))
    const c = await put(dir, 'c', Buffer.from('small-c'))
    const wrongSize = { ...c, sizeBytes: c.sizeBytes + 1 }

    await expect(packs.packOf([a, missing])).resolves.toBeNull()
    await expect(packs.packOf([a, b])).resolves.toBeNull()
    await expect(packs.packOf([a, wrongSize])).resolves.toBeNull()
    expect(warn).toHaveBeenCalledTimes(3)
  })

  // 묶음은 받는 길을 빠르게 할 뿐이다. 묶음 때문에 게임 데이터 응답이 실패하면 처음 켠 앱이 잠금 화면을 넘지 못한다.
  it('파일을 읽거나 묶음을 쓰다가 오류가 나면 던지지 않고 null 과 경고를 남기며, 다음 요청은 다시 만든다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const a = await put(dir, 'a', Buffer.from('small-a'))
    const store = (packs as unknown as { store: AssetStore }).store
    const denied = Object.assign(new Error('EACCES'), { code: 'EACCES' })
    const full = Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })
    jest.spyOn(store, 'read').mockRejectedValueOnce(denied)
    jest.spyOn(store, 'write').mockRejectedValueOnce(full)

    await expect(packs.packOf([a])).resolves.toBeNull()
    await expect(packs.packOf([a])).resolves.toBeNull()
    expect(warn).toHaveBeenCalledTimes(2)
    await expect(packs.packOf([a])).resolves.not.toBeNull()
  })

  it('묶을 목록이 지난번과 같으면 파일을 다시 읽지 않는다', async () => {
    const a = await put(dir, 'a', Buffer.from('small-a'))
    const store = (packs as unknown as { store: AssetStore }).store
    const read = jest.spyOn(store, 'read')

    const first = await packs.packOf([a])
    const second = await packs.packOf([{ ...a, id: 'other-row' }])

    expect(second).toEqual(first)
    expect(read).toHaveBeenCalledTimes(1)
  })

  // 다시 켤 때마다 묶을 파일 1,468장을 다시 읽으면 첫 응답이 그만큼 늦다.
  it('다시 켜도 기록한 묶음을 해시로 확인해 쓰고 묶을 파일을 다시 읽지 않는다', async () => {
    const a = await put(dir, 'a', Buffer.from('small-a'))
    const b = await put(dir, 'b', Buffer.from('small-b'))
    const first = await packs.packOf([a, b])
    const store = (packs as unknown as { store: AssetStore }).store

    const read = jest.spyOn(store, 'read')
    const write = jest.spyOn(store, 'write')
    const writeRecord = jest.spyOn(store, 'writeRecord')
    const restarted = await new AssetPacks(store).packOf([a, b])

    expect(restarted).toEqual(first)
    expect(read.mock.calls).toEqual([[first!.file]])
    expect(write).not.toHaveBeenCalled()
    expect(writeRecord).not.toHaveBeenCalled()
  })

  it('기록한 묶음 파일이 없거나 바뀌었거나 묶을 목록이 다르면 다시 묶고 기록을 바꾼다', async () => {
    const a = await put(dir, 'a', Buffer.from('small-a'))
    const b = await put(dir, 'b', Buffer.from('small-b'))
    const store = (packs as unknown as { store: AssetStore }).store
    const first = await packs.packOf([a, b])
    await rm(join(dir, first!.file))

    const rebuilt = await new AssetPacks(store).packOf([a, b])
    expect(rebuilt).toEqual(first)
    expect(sha(await readFile(join(dir, first!.file)))).toBe(first!.sha256)

    await writeFile(join(dir, first!.file), Buffer.from('바뀐 묶음'))
    await expect(new AssetPacks(store).packOf([a, b])).resolves.toEqual(first)
    expect(sha(await readFile(join(dir, first!.file)))).toBe(first!.sha256)

    const onlyA = await new AssetPacks(store).packOf([a])
    expect(onlyA?.count).toBe(1)
    const read = jest.spyOn(store, 'read')
    await expect(new AssetPacks(store).packOf([a])).resolves.toEqual(onlyA)
    expect(read.mock.calls).toEqual([[onlyA!.file]])
  })

  // 기록은 다시 켠 뒤를 빠르게 할 뿐이다. 기록 때문에 응답이 실패하면 처음 켠 앱이 잠금 화면을 넘지 못한다.
  it('기록 파일이 깨졌거나 기록을 쓰지 못해도 묶음을 내고 경고한다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const a = await put(dir, 'a', Buffer.from('small-a'))
    const store = (packs as unknown as { store: AssetStore }).store
    await writeFile(join(dir, 'asset-pack.json'), '{ 깨진')
    jest
      .spyOn(store, 'writeRecord')
      .mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))

    const view = await packs.packOf([a])

    expect(view?.count).toBe(1)
    // 깨진 기록 하나 · 쓰지 못한 기록 하나
    expect(warn).toHaveBeenCalledTimes(2)
  })
})
