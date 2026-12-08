import { createHash } from 'node:crypto'

import { Injectable, Logger } from '@nestjs/common'

import { AssetStore } from './asset-store'
import type { AssetFileView } from './assets.repository'

/** 묶는 그림 크기의 상한(바이트). 넘는 그림은 받는 시간이 왕복보다 길어서 앱이 한 장씩 받는다 */
export const PACK_MAX_FILE_BYTES = 16_384

/** 묶음 파일의 머리말. 앱이 이 네 글자로 묶음인지 본다 */
const MAGIC = Buffer.from('MRPK', 'ascii')

/** GET /v1/game-data 의 `assets.pack`. 앱은 처음 받을 때 작은 그림을 이 파일 하나로 받아 나눈다 */
export interface AssetPackView {
  /** nginx `/assets/` 아래의 파일 이름(`<sha256>.pack`) */
  file: string
  sha256: string
  sizeBytes: number
  /** 묶은 그림 수 */
  count: number
  /** 묶은 그림 크기의 상한. 앱은 이 크기 이하인 그림이 묶음에 들었다고 본다 */
  maxFileBytes: number
}

/** 묶을 파일. 상한 이하인 파일을 목록에서 처음 나온 차례로 한 번씩 */
function membersOf(files: AssetFileView[]): AssetFileView[] {
  const seen = new Map<string, AssetFileView>()
  for (const file of files)
    if (file.sizeBytes <= PACK_MAX_FILE_BYTES && !seen.has(file.file)) seen.set(file.file, file)
  return [...seen.values()]
}

/** `MRPK` · 머리 길이(u32 LE) · 머리 `[[파일 이름, 바이트 수]…]`(ASCII JSON) · 머리 차례로 이은 파일 바이트 */
function packBytes(entries: Array<{ file: string; bytes: Buffer }>): Buffer {
  const header = Buffer.from(
    JSON.stringify(entries.map((entry) => [entry.file, entry.bytes.length])),
    'ascii',
  )
  const length = Buffer.alloc(4)
  length.writeUInt32LE(header.length)
  return Buffer.concat([MAGIC, length, header, ...entries.map((entry) => entry.bytes)])
}

/** 지난번 묶음을 적어 두는 그림 디렉터리의 파일. 다시 켠 서버가 읽는다 */
const RECORD_FILE = 'asset-pack.json'

/** 기록 파일의 모양. `key` 는 묶은 파일 이름 목록의 sha256 이다 */
interface PackRecord {
  key: string
  view: AssetPackView
}

const sha256Of = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')

/** 기록 파일의 글. 모양을 어기면 던진다 */
function parseRecord(text: string): PackRecord {
  const record = JSON.parse(text) as Partial<PackRecord>
  const view = record.view as Partial<AssetPackView> | undefined
  if (
    typeof record.key !== 'string' ||
    typeof view?.file !== 'string' ||
    typeof view.sha256 !== 'string' ||
    typeof view.sizeBytes !== 'number' ||
    typeof view.count !== 'number' ||
    typeof view.maxFileBytes !== 'number'
  )
    throw new Error('모양이 다르다')
  return record as PackRecord
}

/**
 * 작은 그림을 한 파일로 묶어 그림 디렉터리에 두는 곳. 게임 데이터 응답을 다시 만들 때 부른다.
 *
 * 앱은 묶음 안의 그림을 한 장씩 해시로 확인하지 않는다. 그래서 묶을 때 파일마다 해시와 크기를 목록과 견주고, 하나라도
 * 어긋나면 묶음을 내지 않는다. 파일을 읽거나 묶음을 쓰지 못해도 던지지 않고 묶음을 내지 않는다. 묶음 때문에 게임 데이터
 * 응답이 실패하면 처음 켠 앱이 잠금 화면을 넘지 못한다. 옛 묶음은 지우지 않는다. 옛 목록을 받은 앱이 아직 그 묶음을 받는
 * 중일 수 있다.
 *
 * 지난번 묶음은 그림 디렉터리의 기록 파일에도 적어, 다시 켠 뒤에는 묶음 파일의 해시만 확인하고 묶을 파일을 다시 읽지 않는다.
 * 기록은 빠르게 할 뿐이라, 읽거나 쓰지 못하면 경고만 남기고 묶는다.
 */
@Injectable()
export class AssetPacks {
  private readonly logger = new Logger(AssetPacks.name)
  /** 지난번에 만든 묶음과 그 파일 목록. 목록이 같으면 파일을 다시 읽지 않는다 */
  private last: { key: string; view: AssetPackView } | null = null
  /** 기록 파일의 묶음. 처음 한 번만 읽는다 */
  private recorded: PackRecord | null | undefined = undefined

  constructor(private readonly store: AssetStore) {}

  /** 그림 목록의 묶음. 묶을 파일이 없거나 디스크의 파일이 목록과 다르거나 디스크 오류가 나면 `null` */
  async packOf(files: AssetFileView[]): Promise<AssetPackView | null> {
    const members = membersOf(files)
    if (members.length === 0) return null
    const key = members.map((member) => member.file).join(',')
    if (this.last?.key === key) return this.last.view

    const recorded = await this.verified(key, members.length)
    if (recorded !== null) {
      this.last = { key, view: recorded }
      return recorded
    }

    try {
      const view = await this.build(members)
      if (view !== null) {
        this.last = { key, view }
        await this.writeRecord(key, view)
      }
      return view
    } catch (error) {
      this.logger.warn(`그림 묶음을 만들지 못했습니다. 디스크 오류: ${(error as Error).message}`)
      return null
    }
  }

  /** 기록한 묶음. 묶을 목록이 다르거나 묶음 파일이 없거나 해시 · 크기가 다르면 `null` 이라 다시 묶는다 */
  private async verified(key: string, count: number): Promise<AssetPackView | null> {
    const record = await this.readRecord()
    if (record === null || record.key !== sha256Of(key)) return null
    const { view } = record
    if (view.count !== count || view.maxFileBytes !== PACK_MAX_FILE_BYTES) return null
    try {
      const bytes = await this.store.read(view.file)
      if (
        bytes === null ||
        bytes.length !== view.sizeBytes ||
        sha256Of(bytes) !== view.sha256 ||
        view.file !== `${view.sha256}.pack`
      )
        return null
      return view
    } catch {
      return null
    }
  }

  /** 기록 파일의 묶음. 없거나 읽지 못하면 `null` 이고, 없다는 것 밖의 실패는 경고한다 */
  private async readRecord(): Promise<PackRecord | null> {
    if (this.recorded !== undefined) return this.recorded
    this.recorded = null
    try {
      const text = await this.store.readRecord(RECORD_FILE)
      if (text !== null) this.recorded = parseRecord(text)
    } catch (error) {
      this.logger.warn(
        `그림 묶음 기록을 읽지 못해 다시 묶습니다: ${RECORD_FILE} ${(error as Error).message}`,
      )
    }
    return this.recorded
  }

  private async writeRecord(key: string, view: AssetPackView): Promise<void> {
    const record: PackRecord = { key: sha256Of(key), view }
    try {
      await this.store.writeRecord(RECORD_FILE, JSON.stringify(record))
      this.recorded = record
    } catch (error) {
      this.logger.warn(
        `그림 묶음 기록을 쓰지 못했습니다: ${RECORD_FILE} ${(error as Error).message}`,
      )
    }
  }

  /** 파일을 읽어 목록과 견준 뒤 묶어 쓴 묶음. 디스크의 파일이 목록과 다르면 `null`, 디스크 오류는 던진다 */
  private async build(members: AssetFileView[]): Promise<AssetPackView | null> {
    const entries: Array<{ file: string; bytes: Buffer }> = []
    // 한꺼번에 열면 묶을 파일을 모두 동시에 열어 프로세스의 파일 수 한도에 닿는다.
    for (const member of members) {
      const bytes = await this.store.read(member.file)
      if (
        bytes === null ||
        bytes.length !== member.sizeBytes ||
        sha256Of(bytes) !== member.sha256
      ) {
        this.logger.warn(
          `그림 묶음을 만들지 못했습니다. 디스크의 파일이 목록과 다릅니다: ${member.file}`,
        )
        return null
      }
      entries.push({ file: member.file, bytes })
    }

    const pack = packBytes(entries)
    const sha256 = sha256Of(pack)
    const view: AssetPackView = {
      file: `${sha256}.pack`,
      sha256,
      sizeBytes: pack.length,
      count: members.length,
      maxFileBytes: PACK_MAX_FILE_BYTES,
    }
    await this.store.write(view.file, pack)
    return view
  }
}
