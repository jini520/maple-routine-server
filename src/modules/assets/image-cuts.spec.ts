import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Logger } from '@nestjs/common'
import type { ConfigService } from '@nestjs/config'
import sharp, { type Sharp, type WebpOptions } from 'sharp'

import type { Env } from '../../config/env.schema'
import type { AssetNeeds } from './asset-uses'
import { AssetStore } from './asset-store'
import type { AssetFileView } from './assets.repository'
import type { ImageCropView } from './image-crops.repository'
import { cutRegion, ImageCuts } from './image-cuts'

const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

type Rgb = readonly [number, number, number]

/** 화소마다 색을 정해 만든 webp. 자른 곳이 원본의 어디인지 색으로 본다 */
async function paint(
  width: number,
  height: number,
  color: (x: number, y: number) => Rgb,
): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) raw.set(color(x, y), (y * width + x) * 3)
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .webp({ lossless: true })
    .toBuffer()
}

/** 디렉터리에 그림을 쓰고 그 줄을 돌려준다 */
async function put(
  dir: string,
  id: string,
  bytes: Buffer,
  extension: 'webp' | 'png' = 'webp',
): Promise<AssetFileView> {
  const { width, height } = await sharp(bytes).metadata()
  const file = `${sha(bytes)}.${extension}`
  await writeFile(join(dir, file), bytes)
  return {
    id,
    file,
    sha256: sha(bytes),
    sizeBytes: bytes.length,
    width: width ?? 0,
    height: height ?? 0,
  }
}

/** 압축하지 않은 png. 무손실 webp 가 늘 더 작다 */
function rawPng(raw: Buffer, width: number, height: number, channels: 3 | 4): Promise<Buffer> {
  return sharp(raw, { raw: { width, height, channels } }).png({ compressionLevel: 0 }).toBuffer()
}

/** 해시를 이어 만든 바이트. 잡음이라 압축되지 않는다 */
function noise(length: number): Buffer {
  const chunks: Buffer[] = []
  let block = Buffer.from('noise')
  for (let size = 0; size < length; size += block.length) {
    block = createHash('sha256').update(block).digest()
    chunks.push(block)
  }
  return Buffer.concat(chunks).subarray(0, length)
}

/** 자른 그림의 한 화소(RGBA) */
async function pixel(bytes: Buffer, x: number, y: number): Promise<number[]> {
  const { data, info } = await sharp(bytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const at = (y * info.width + x) * 4
  return [...data.subarray(at, at + 4)]
}

/** 손실 압축이라 색은 가까운지만 본다 */
function near(actual: number[], expected: readonly number[]): void {
  expected.forEach((value, i) =>
    expect(Math.abs((actual[i] ?? -999) - value)).toBeLessThanOrEqual(24),
  )
}

const RED: Rgb = [255, 0, 0]
const BLUE: Rgb = [0, 0, 255]

const crop = (
  type: ImageCropView['type'],
  assetId: string,
  widthPercent: number,
  positionXPercent: number,
  positionYPercent: number,
): ImageCropView => ({ type, assetId, widthPercent, positionXPercent, positionYPercent })

const PORTRAIT: AssetNeeds = { cutTypes: ['boss_portrait', 'boss_portrait_icon'], whole: false }
const MAP: AssetNeeds = { cutTypes: ['daily_quest_region'], whole: false }
const PORTRAIT_WITH_TILE: AssetNeeds = {
  cutTypes: ['boss_portrait', 'boss_portrait_icon', 'boss_portrait_tile'],
  whole: false,
}
const WHOLE: AssetNeeds = { cutTypes: [], whole: true }

describe('cutRegion', () => {
  // 크롭 폭은 카드 폭에 대한 % 고, 위치는 CSS background-position 이다. 280 × 56 카드에 놓았을 때 카드 안에 든 원본의 화소다.
  it('카드는 폭 280 · 높이 56 의 카드에 크롭대로 놓았을 때 보이는 곳이다', () => {
    // 폭 150% 면 원본의 가로 3분의 2 가 보이고, X 100% 면 그 오른쪽이다. Y 0% 면 맨 위의 띠다.
    expect(
      cutRegion(
        { width: 1000, height: 500 },
        'boss_portrait',
        crop('boss_portrait', 'a', 150, 100, 0),
      ),
    ).toEqual({
      left: 333,
      top: 0,
      width: 667,
      height: 133,
    })
  })

  it('웹 타일은 폭 136 · 높이 74 의 타일에 놓았을 때 보이는 곳이고, 크롭 줄이 없으면 상자를 덮고 가운데다', () => {
    expect(cutRegion({ width: 1000, height: 500 }, 'boss_portrait_tile', null)).toEqual({
      left: 41,
      top: 0,
      width: 919,
      height: 500,
    })
    // 폭 200% 로 키우고 오른쪽 위에 붙이면 원본의 오른쪽 위 반만 보인다.
    expect(
      cutRegion({ width: 1000, height: 500 }, 'daily_quest_region_tile', {
        widthPercent: 200,
        positionXPercent: 100,
        positionYPercent: 0,
      }),
    ).toEqual({ left: 500, top: 0, width: 500, height: 272 })
  })

  it('원형 아이콘은 정사각이고, 크롭 줄이 없으면 상자를 덮고 가운데다', () => {
    expect(cutRegion({ width: 778, height: 556 }, 'boss_portrait_icon', null)).toEqual({
      left: 111,
      top: 0,
      width: 556,
      height: 556,
    })
  })

  it('크롭 폭이 100% 보다 작으면 원본 밖까지 잡는다. 그 자리는 카드에서도 비어 있다', () => {
    // 폭 70% · X 66% 면 원본이 카드 폭의 19.8% 에서 시작한다.
    const region = cutRegion(
      { width: 700, height: 700 },
      'boss_portrait',
      crop('boss_portrait', 'a', 70, 66, 29),
    )
    expect(region.left).toBe(-198)
    expect(region.width).toBe(1000)
    expect(region.left + region.width).toBeGreaterThan(700)
  })
})

describe('ImageCuts', () => {
  let dir: string
  let store: AssetStore
  let cuts: ImageCuts

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'cuts-'))
    store = new AssetStore({ get: () => dir } as unknown as ConfigService<Env, true>)
    cuts = new ImageCuts(store)
  })
  afterEach(async () => {
    jest.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  })

  /** 앱이 받는 목록만 */
  const filesOf = async (...args: Parameters<ImageCuts['filesOf']>) =>
    (await cuts.filesOf(...args)).files

  it('카드는 원본 화소 그대로, 원형 아이콘은 144 로 잘라 해시 이름으로 두고, 잘라 쓰기만 하는 원본은 목록에서 뺀다', async () => {
    // 왼쪽 3분의 1 은 빨강, 나머지는 파랑. 크롭이 오른쪽을 보이므로 카드 그림은 모두 파랑이다.
    const portrait = await put(dir, 'p', await paint(1000, 500, (x) => (x < 333 ? RED : BLUE)))

    const files = await filesOf(
      [portrait],
      [crop('boss_portrait', 'p', 150, 100, 0)],
      new Map([['p', PORTRAIT]]),
    )

    expect(files.map((f) => f.id)).toEqual(['cut:boss_portrait:p', 'cut:boss_portrait_icon:p'])
    const [card, icon] = files
    expect([card?.width, card?.height]).toEqual([667, 133])
    expect([icon?.width, icon?.height]).toEqual([144, 144])
    for (const file of files) {
      const bytes = await readFile(join(dir, file.file))
      expect(file.file).toBe(`${sha(bytes)}.webp`)
      expect(file).toMatchObject({ sha256: sha(bytes), sizeBytes: bytes.length })
    }
    const cardBytes = await readFile(join(dir, card?.file ?? ''))
    near(await pixel(cardBytes, 2, 2), [...BLUE, 255])
    near(await pixel(cardBytes, 664, 130), [...BLUE, 255])
  })

  it('웹 타일은 타일의 3배(408 × 222)로 잘라 웹만 읽는 목록에 두고, 앱이 받는 목록에는 넣지 않는다', async () => {
    const portrait = await put(dir, 'p', await paint(1000, 500, (x) => (x < 333 ? RED : BLUE)))

    const { files, webFiles } = await cuts.filesOf(
      [portrait],
      [crop('boss_portrait_tile', 'p', 150, 100, 0)],
      new Map([['p', PORTRAIT_WITH_TILE]]),
    )

    expect(files.map((f) => f.id)).toEqual(['cut:boss_portrait:p', 'cut:boss_portrait_icon:p'])
    expect(webFiles.map((f) => f.id)).toEqual(['cut:boss_portrait_tile:p'])
    const [tile] = webFiles
    expect([tile?.width, tile?.height]).toEqual([408, 222])
    const bytes = await readFile(join(dir, tile?.file ?? ''))
    expect(tile).toMatchObject({
      file: `${sha(bytes)}.webp`,
      sha256: sha(bytes),
      sizeBytes: bytes.length,
    })
    // 크롭이 원본의 오른쪽을 보이므로 타일은 모두 파랑이다. 경계의 빨강이 섞이지 않게 조금 안쪽을 본다.
    near(await pixel(bytes, 10, 10), [...BLUE, 255])
    near(await pixel(bytes, 400, 214), [...BLUE, 255])
  })

  // 앱이 받는 두 종류만 낮춰 자른 카드 줄이 16KB 아래로 묶음에 들게 한다. 웹 타일은 앱이 받지 않는다.
  it('카드 줄 · 원형 아이콘은 품질 85, 웹 타일은 품질 95 로 자른다', async () => {
    const portrait = await put(dir, 'p', await paint(400, 200, () => BLUE))
    const webp = jest.spyOn(Object.getPrototypeOf(sharp()) as Sharp, 'webp')

    await cuts.filesOf([portrait], [], new Map([['p', PORTRAIT_WITH_TILE]]))

    expect(webp.mock.calls.map(([options]: [WebpOptions?]) => options?.quality)).toEqual([
      85, 85, 95,
    ])
  })

  // 같은 원본 · 크롭이라도 품질이 다르면 다른 그림이다. 품질을 바꾼 배포 뒤에 옛 그림을 그대로 내면 품질이 바뀌지 않는다.
  it('기록의 품질이 지금과 다르면 기록을 쓰지 않고 다시 자른다', async () => {
    const portrait = await put(dir, 'p', await paint(778, 556, (x, y) => [x % 256, y % 256, 128]))
    const crops = [crop('boss_portrait', 'p', 120, 40, 30)]
    const needs = new Map([
      ['p', { cutTypes: ['boss_portrait'], whole: false } satisfies AssetNeeds],
    ])
    await filesOf([portrait], crops, needs)
    const record = await readFile(join(dir, 'image-cuts.json'), 'utf8')
    // 지난 배포가 품질 95 로 자른 기록
    await writeFile(join(dir, 'image-cuts.json'), record.replace(':85:', ':95:'))

    const write = jest.spyOn(store, 'write')
    await new ImageCuts(store).filesOf([portrait], crops, needs)

    expect(write).toHaveBeenCalledTimes(1)
  })

  it('타일을 자르지 못해도 원본을 앱 목록에 남기지 않는다. 웹은 그때 카드 그림을 그린다', async () => {
    const portrait = await put(dir, 'p', await paint(1000, 500, () => BLUE))
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    // 원본보다 훨씬 왼쪽에 놓아 타일 상자에 원본이 하나도 들지 않는다.
    const { files, webFiles } = await cuts.filesOf(
      [portrait],
      [crop('boss_portrait_tile', 'p', 50, -5000, 50)],
      new Map([['p', PORTRAIT_WITH_TILE]]),
    )

    expect(files.map((f) => f.id)).toEqual(['cut:boss_portrait:p', 'cut:boss_portrait_icon:p'])
    expect(webFiles).toEqual([])
  })

  it('원본이 카드를 다 덮지 못한 곳은 투명하다', async () => {
    const portrait = await put(dir, 'p', await paint(700, 700, () => BLUE))

    const [card] = await filesOf(
      [portrait],
      [crop('boss_portrait', 'p', 70, 66, 29)],
      new Map([['p', { cutTypes: ['boss_portrait'], whole: false }]]),
    )

    const bytes = await readFile(join(dir, card?.file ?? ''))
    expect((await pixel(bytes, 5, 100))[3]).toBe(0)
    near(await pixel(bytes, 500, 100), [...BLUE, 255])
    expect((await pixel(bytes, 995, 100))[3]).toBe(0)
  })

  it('다른 칸도 쓰는 원본은 남기고 자른 그림을 그 뒤에 두며, 쓰는 곳이 없는 그림은 뺀다', async () => {
    const map = await put(dir, 'm', await paint(400, 200, () => BLUE))
    const icon = await put(dir, 'i', await paint(32, 32, () => RED))
    const unused = await put(dir, 'u', await paint(32, 32, () => RED))

    const files = await filesOf(
      [map, icon, unused],
      [],
      new Map([
        ['m', { cutTypes: ['daily_quest_region'], whole: true }],
        ['i', { cutTypes: [], whole: true }],
      ]),
    )

    expect(files.map((f) => f.id)).toEqual(['m', 'cut:daily_quest_region:m', 'i'])
  })

  // 서버를 다시 켜도 같은 파일 이름이 나와야 앱이 그림을 다시 받지 않는다.
  it('같은 원본 · 크롭이면 다시 자르지 않고, 다른 곳에서 다시 잘라도 같은 바이트다', async () => {
    const portrait = await put(dir, 'p', await paint(778, 556, (x, y) => [x % 256, y % 256, 128]))
    const crops = [
      crop('boss_portrait', 'p', 120, 40, 30),
      crop('boss_portrait_icon', 'p', 250, 45, 20),
    ]
    const needs = new Map([['p', PORTRAIT]])

    const first = await filesOf([portrait], crops, needs)
    const read = jest.spyOn(store, 'read')
    const second = await filesOf([portrait], crops, needs)
    expect(read).not.toHaveBeenCalled()
    expect(second).toEqual(first)

    // 기록 파일이 없는 다른 디렉터리에서 처음부터 자른다.
    const otherDir = await mkdtemp(join(tmpdir(), 'cuts-'))
    try {
      const otherStore = new AssetStore({ get: () => otherDir } as unknown as ConfigService<
        Env,
        true
      >)
      await writeFile(join(otherDir, portrait.file), await readFile(join(dir, portrait.file)))
      const again = (await new ImageCuts(otherStore).filesOf([portrait], crops, needs)).files
      expect(again).toEqual(first)
    } finally {
      await rm(otherDir, { recursive: true, force: true })
    }
  })

  // 다시 켤 때마다 모두 다시 자르면 DB 박스에서 첫 응답이 14초 걸려 api 주소의 nginx 가 기다리는 10초를 넘었다.
  it('다시 켜도 기록 파일의 자른 그림을 해시로 확인해 쓰고 다시 자르지 않는다', async () => {
    const portrait = await put(dir, 'p', await paint(778, 556, (x, y) => [x % 256, y % 256, 128]))
    const crops = [crop('boss_portrait', 'p', 120, 40, 30)]
    const needs = new Map([['p', PORTRAIT]])
    const first = await filesOf([portrait], crops, needs)
    const record = await readFile(join(dir, 'image-cuts.json'), 'utf8')

    const write = jest.spyOn(store, 'write')
    const writeRecord = jest.spyOn(store, 'writeRecord')
    const read = jest.spyOn(store, 'read')
    const restarted = (await new ImageCuts(store).filesOf([portrait], crops, needs)).files

    expect(restarted).toEqual(first)
    expect(write).not.toHaveBeenCalled()
    expect(writeRecord).not.toHaveBeenCalled()
    // 원본은 읽지 않고 자른 그림 둘만 읽는다.
    expect(read.mock.calls.map(([name]) => name).sort()).toEqual(
      first.map((file) => file.file).sort(),
    )
    expect(await readFile(join(dir, 'image-cuts.json'), 'utf8')).toBe(record)
  })

  it('기록의 자른 그림 파일이 없거나 바뀌었으면 다시 잘라 같은 그림을 둔다', async () => {
    const portrait = await put(dir, 'p', await paint(778, 556, (x, y) => [x % 256, y % 256, 128]))
    const crops = [crop('boss_portrait', 'p', 120, 40, 30)]
    const needs = new Map([['p', PORTRAIT]])
    const [card, icon] = await filesOf([portrait], crops, needs)
    await rm(join(dir, card?.file ?? ''))
    await writeFile(join(dir, icon?.file ?? ''), Buffer.from('바뀐 파일'))

    const write = jest.spyOn(store, 'write')
    const restarted = (await new ImageCuts(store).filesOf([portrait], crops, needs)).files

    expect(restarted).toEqual([card, icon])
    expect(write).toHaveBeenCalledTimes(2)
    const cardBytes = await readFile(join(dir, card?.file ?? ''))
    expect(sha(cardBytes)).toBe(card?.sha256)
  })

  it('목록에서 빠진 짝은 기록에서도 빠진다', async () => {
    const portrait = await put(dir, 'p', await paint(400, 200, () => BLUE))
    const map = await put(dir, 'm', await paint(400, 200, () => RED))
    await filesOf(
      [portrait, map],
      [],
      new Map([
        ['p', PORTRAIT],
        ['m', MAP],
      ]),
    )

    await filesOf([map], [], new Map([['m', MAP]]))

    const record = await readFile(join(dir, 'image-cuts.json'), 'utf8')
    expect(record).toContain(map.sha256)
    expect(record).not.toContain(portrait.sha256)
  })

  // 기록 파일은 다시 켠 뒤를 빠르게 할 뿐이다. 기록 때문에 응답이 실패하면 처음 켠 앱이 잠금 화면을 넘지 못한다.
  it('기록 파일이 깨졌으면 새로 자르고, 기록을 쓰지 못해도 자른 목록을 내고 경고한다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const map = await put(dir, 'm', await paint(400, 200, () => RED))
    const needs = new Map([['m', MAP]])
    await writeFile(join(dir, 'image-cuts.json'), '{ 깨진')
    jest
      .spyOn(store, 'writeRecord')
      .mockRejectedValueOnce(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))

    const files = await filesOf([map], [], needs)

    expect(files.map((f) => f.id)).toEqual(['cut:daily_quest_region:m'])
    // 깨진 기록 하나 · 쓰지 못한 기록 하나
    expect(warn).toHaveBeenCalledTimes(2)
    await expect(new ImageCuts(store).filesOf([map], [], needs)).resolves.toEqual({
      files,
      webFiles: [],
    })
  })

  it('크롭을 고치면 다시 자른다', async () => {
    const map = await put(dir, 'm', await paint(1000, 500, (x) => (x < 500 ? RED : BLUE)))
    const needs = new Map([['m', MAP]])

    const [left] = await filesOf([map], [crop('daily_quest_region', 'm', 200, 0, 50)], needs)
    const [right] = await filesOf([map], [crop('daily_quest_region', 'm', 200, 100, 50)], needs)

    expect(right?.file).not.toBe(left?.file)
    near(await pixel(await readFile(join(dir, right?.file ?? '')), 10, 10), [...BLUE, 255])
  })

  // 그림 하나 때문에 응답이 실패하면 처음 켠 앱이 잠금 화면을 넘지 못한다. 자르지 못한 그림은 원본을 크롭대로 그린다.
  it('원본 파일이 없거나 목록과 다르거나 자르다 실패하면 그 그림은 원본을 남기고 경고한다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const missing: AssetFileView = {
      id: 'missing',
      file: `${'a'.repeat(64)}.webp`,
      sha256: 'a'.repeat(64),
      sizeBytes: 10,
      width: 10,
      height: 10,
    }
    const changed = await put(dir, 'changed', await paint(10, 10, () => RED))
    const broken = Buffer.from('webp 가 아니다')
    const corrupt = await put(dir, 'corrupt', await paint(10, 10, () => RED))
    await writeFile(join(dir, `${sha(broken)}.webp`), broken)
    const corruptRow = {
      ...corrupt,
      file: `${sha(broken)}.webp`,
      sha256: sha(broken),
      sizeBytes: broken.length,
    }

    const files = await filesOf(
      [missing, { ...changed, sizeBytes: changed.sizeBytes + 1 }, corruptRow],
      [],
      new Map([
        ['missing', MAP],
        ['changed', MAP],
        ['corrupt', MAP],
      ]),
    )

    expect(files.map((f) => f.id)).toEqual(['missing', 'changed', 'corrupt'])
    expect(warn).toHaveBeenCalledTimes(3)
  })

  describe('png 를 무손실 webp 로', () => {
    /** 알파가 0 이 아닌 화소만 있는 32 × 32. 알파 0 의 색은 무손실 webp 가 지킬 까닭이 없다 */
    const icon = (): Buffer => {
      const raw = Buffer.alloc(32 * 32 * 4)
      for (let i = 0; i < 32 * 32; i++)
        raw.set([200, 40, (i * 7) % 256, i % 3 === 0 ? 128 : 255], i * 4)
      return raw
    }

    it('원본 그대로 싣는 png 는 같은 id 의 무손실 webp 로 바꿔 싣고, 화소는 원본과 같다', async () => {
      const raw = icon()
      const png = await rawPng(raw, 32, 32, 4)
      const original = await put(dir, 'i', png, 'png')

      const [file] = await filesOf([original], [], new Map([['i', WHOLE]]))

      const bytes = await readFile(join(dir, file?.file ?? ''))
      expect(file).toEqual({
        id: 'i',
        file: `${sha(bytes)}.webp`,
        sha256: sha(bytes),
        sizeBytes: bytes.length,
        width: 32,
        height: 32,
      })
      expect(bytes.length).toBeLessThan(png.length)
      expect((await sharp(bytes).ensureAlpha().raw().toBuffer()).equals(raw)).toBe(true)
    })

    it('무손실 webp 가 png 보다 작지 않으면 png 원본을 싣는다', async () => {
      // 잡음은 압축되지 않아, 16 × 16 에서는 무손실 webp 가 가장 세게 줄인 png 보다 크다.
      const png = await sharp(noise(16 * 16 * 3), { raw: { width: 16, height: 16, channels: 3 } })
        .png({ compressionLevel: 9 })
        .toBuffer()
      const original = await put(dir, 'i', png, 'png')

      expect(await filesOf([original], [], new Map([['i', WHOLE]]))).toEqual([original])
    })

    // 그림 하나 때문에 응답이 실패하면 처음 켠 앱이 잠금 화면을 넘지 못한다.
    it('png 를 바꾸지 못하면 원본을 싣고 경고한다', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
      const broken = Buffer.from('png 가 아니다')
      await writeFile(join(dir, `${sha(broken)}.png`), broken)
      const original: AssetFileView = {
        id: 'i',
        file: `${sha(broken)}.png`,
        sha256: sha(broken),
        sizeBytes: broken.length,
        width: 32,
        height: 32,
      }

      expect(await filesOf([original], [], new Map([['i', WHOLE]]))).toEqual([original])
      expect(warn).toHaveBeenCalledTimes(1)
    })

    it('다시 켜도 기록의 webp 를 해시로 확인해 쓰고 png 를 다시 바꾸지 않는다', async () => {
      const original = await put(dir, 'i', await rawPng(icon(), 32, 32, 4), 'png')
      const needs = new Map([['i', WHOLE]])
      const first = await filesOf([original], [], needs)

      const write = jest.spyOn(store, 'write')
      const read = jest.spyOn(store, 'read')
      const restarted = (await new ImageCuts(store).filesOf([original], [], needs)).files

      expect(restarted).toEqual(first)
      expect(write).not.toHaveBeenCalled()
      // png 원본은 읽지 않고 바꾼 webp 만 읽는다.
      expect(read.mock.calls.map(([name]) => name)).toEqual([first[0]?.file])
    })

    // 잘라 쓰기만 하는 원본은 목록에 없으므로 바꿀 까닭이 없다.
    it('잘라 쓰기만 하는 png 원본은 바꾸지 않는다', async () => {
      const raw = Buffer.alloc(400 * 200 * 3, 255)
      const portrait = await put(dir, 'p', await rawPng(raw, 400, 200, 3), 'png')
      const write = jest.spyOn(store, 'write')

      const files = await filesOf([portrait], [], new Map([['p', PORTRAIT]]))

      expect(files.map((f) => f.id)).toEqual(['cut:boss_portrait:p', 'cut:boss_portrait_icon:p'])
      expect(write).toHaveBeenCalledTimes(2)
    })
  })
})
