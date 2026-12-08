import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { Injectable } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'

import type { Env } from '../../config/env.schema'

/**
 * 그림 파일을 디스크에 두는 곳. 같은 박스의 nginx 가 이 디렉터리를 `/assets/` 로 바로 낸다.
 *
 * 이름이 내용 해시라 같은 바이트가 이미 있으면 쓰지 않는다. 임시 이름에 쓰고 옮기므로 nginx 가 반쯤 쓴 파일을 내지 않는다.
 * 옛 해시의 파일은 지우지 않는다. 옛 목록을 받은 앱이 아직 그 파일을 받는 중일 수 있기 때문이다.
 */
@Injectable()
export class AssetStore {
  private readonly dir: string

  constructor(config: ConfigService<Env, true>) {
    this.dir = config.get('ASSETS_DIR', { infer: true })
  }

  /** 해시 이름의 파일을 쓰는 함수. 같은 이름에 다른 바이트가 있으면 망가진 파일이라 바꿔 쓴다 */
  async write(fileName: string, bytes: Buffer): Promise<void> {
    const existing = await this.load(fileName)
    if (existing !== null && existing.equals(bytes)) return
    await this.replace(fileName, bytes)
  }

  /** 파일의 바이트. 없으면 `null` */
  read(fileName: string): Promise<Buffer | null> {
    return this.load(fileName)
  }

  /** 서버가 만든 것을 다시 켠 뒤에 쓰려고 적어 두는 기록 파일의 글. 없으면 `null` */
  async readRecord(fileName: string): Promise<string | null> {
    const bytes = await this.load(fileName)
    return bytes === null ? null : bytes.toString('utf8')
  }

  /** 기록 파일을 통째로 바꿔 쓰는 함수 */
  async writeRecord(fileName: string, text: string): Promise<void> {
    await this.replace(fileName, Buffer.from(text, 'utf8'))
  }

  private async load(fileName: string): Promise<Buffer | null> {
    try {
      return await readFile(join(this.dir, fileName))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  /** 임시 이름에 쓰고 옮기는 함수. 쓰다가 꺼져도 반쯤 쓴 파일이 제 이름으로 남지 않는다 */
  private async replace(fileName: string, bytes: Buffer): Promise<void> {
    const target = join(this.dir, fileName)
    await mkdir(this.dir, { recursive: true })
    const temp = `${target}.${randomUUID()}.tmp`
    await writeFile(temp, bytes)
    await rename(temp, target)
  }
}
