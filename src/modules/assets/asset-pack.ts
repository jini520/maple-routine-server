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

/**
 * 작은 그림을 한 파일로 묶어 그림 디렉터리에 두는 곳. 게임 데이터 응답을 다시 만들 때 부른다.
 *
 * 앱은 묶음 안의 그림을 한 장씩 해시로 확인하지 않는다. 그래서 묶을 때 파일마다 해시와 크기를 목록과 견주고, 하나라도
 * 어긋나면 묶음을 내지 않는다. 파일을 읽거나 묶음을 쓰지 못해도 던지지 않고 묶음을 내지 않는다. 묶음 때문에 게임 데이터
 * 응답이 실패하면 처음 켠 앱이 잠금 화면을 넘지 못한다. 옛 묶음은 지우지 않는다. 옛 목록을 받은 앱이 아직 그 묶음을 받는
 * 중일 수 있다.
 */
@Injectable()
export class AssetPacks {
  private readonly logger = new Logger(AssetPacks.name)
  /** 지난번에 만든 묶음과 그 파일 목록. 목록이 같으면 파일을 다시 읽지 않는다 */
  private last: { key: string; view: AssetPackView } | null = null

  constructor(private readonly store: AssetStore) {}

  /** 그림 목록의 묶음. 묶을 파일이 없거나 디스크의 파일이 목록과 다르거나 디스크 오류가 나면 `null` */
  async packOf(files: AssetFileView[]): Promise<AssetPackView | null> {
    const members = membersOf(files)
    if (members.length === 0) return null
    const key = members.map((member) => member.file).join(',')
    if (this.last?.key === key) return this.last.view

    try {
      const view = await this.build(members)
      if (view !== null) this.last = { key, view }
      return view
    } catch (error) {
      this.logger.warn(`그림 묶음을 만들지 못했습니다. 디스크 오류: ${(error as Error).message}`)
      return null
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
        createHash('sha256').update(bytes).digest('hex') !== member.sha256
      ) {
        this.logger.warn(
          `그림 묶음을 만들지 못했습니다. 디스크의 파일이 목록과 다릅니다: ${member.file}`,
        )
        return null
      }
      entries.push({ file: member.file, bytes })
    }

    const pack = packBytes(entries)
    const sha256 = createHash('sha256').update(pack).digest('hex')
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
