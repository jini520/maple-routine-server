import { createHash } from 'node:crypto'

import { Injectable, Logger } from '@nestjs/common'
import sharp from 'sharp'

import { AssetStore } from './asset-store'
import type { AssetNeeds } from './asset-uses'
import type { AssetFileView } from './assets.repository'
import {
  WEB_CROP_TYPES,
  type ImageCrop,
  type ImageCropType,
  type ImageCropView,
} from './image-crops.repository'

// DB 박스의 메모리가 1GB 다. 그림을 한 장씩 자르므로 libvips 의 일꾼 스레드와 연산 캐시를 쓰지 않는다.
sharp.concurrency(1)
sharp.cache(false)

/**
 * 크롭 종류마다 자르는 기준 상자와 webp 품질. `width` · `height` 는 상자의 비율이고, `out` 을 주면 자른 그림을 그 크기로 줄인다. 주지
 * 않으면 원본 화소 그대로 둔다.
 */
const CUT_BOXES: Record<
  ImageCropType,
  { width: number; height: number; out: { width: number; height: number } | null; quality: number }
> = {
  // 앱 카드는 높이 56 이고 가장 좁은 것이 폭 288 이다. 카드가 넓을수록 보이는 띠가 좁아져, 280 에서 보이던 곳 안에 든다.
  // 앱이 받는 카드 줄 · 원형 아이콘은 품질 85 다. 95 에서는 카드 줄 대부분이 16KB 를 조금 넘어 묶음에 들지 못하고 한 장씩 받았다.
  boss_portrait: { width: 280, height: 56, out: null, quality: 85 },
  // 가장 큰 아이콘 상자 48 의 3배라 화면 배율 3 에서도 흐려지지 않는다.
  boss_portrait_icon: { width: 1, height: 1, out: { width: 144, height: 144 }, quality: 85 },
  daily_quest_region: { width: 280, height: 56, out: null, quality: 85 },
  // 웹 타일은 136 × 74 하나뿐이라 그 3배로 줄인다. 화면 배율 3 에서도 흐려지지 않는다. 앱이 받지 않아 원본 webp 와 같은 품질이다.
  boss_portrait_tile: { width: 136, height: 74, out: { width: 408, height: 222 }, quality: 95 },
  daily_quest_region_tile: {
    width: 136,
    height: 74,
    out: { width: 408, height: 222 },
    quality: 95,
  },
}

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 }

const sha256Of = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

/** png 를 바꾼 무손실 webp 를 가리는 키. 원본 해시가 같으면 같은 그림이다. 자른 그림의 키와 기록 파일을 함께 쓴다 */
const webpKey = (sha256: string) => `${sha256}:webp-lossless`

/** 응답의 그림 목록에서 자른 그림의 id. 앱 · 웹은 크롭 종류와 원본 그림 id 로 이 id 를 찾는다 */
export function cutAssetId(type: ImageCropType, assetId: string): string {
  return `cut:${type}:${assetId}`
}

/** 원본에서 잘라 낼 곳(원본 화소). 원본 밖으로 나갈 수 있고, 그 자리는 투명하다 */
export interface CutRegion {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 기준 상자에 원본을 크롭대로 놓았을 때 상자 안에 든 곳. 크롭 숫자는 CSS `background-size` 의 폭(상자 폭에 대한 %)과
 * `background-position` 의 두 퍼센트다. 크롭이 없으면 앱처럼 상자를 덮고 가운데에 둔다(`cover`).
 *
 * @param image 원본의 가로 · 세로 화소
 */
export function cutRegion(
  image: { width: number; height: number },
  type: ImageCropType,
  crop: ImageCrop | null,
): CutRegion {
  const box = CUT_BOXES[type]
  // 상자 폭을 1 로 둔 길이로 센다.
  const boxHeight = box.height / box.width
  const aspect = image.width / image.height
  const imageWidth = crop === null ? Math.max(1, boxHeight * aspect) : crop.widthPercent / 100
  const x = crop === null ? 0.5 : crop.positionXPercent / 100
  const y = crop === null ? 0.5 : crop.positionYPercent / 100
  const imageLeft = (1 - imageWidth) * x
  const imageTop = (boxHeight - imageWidth / aspect) * y
  const scale = image.width / imageWidth
  // `+ 0` 은 -0 을 0 으로 바꾼다.
  return {
    left: Math.round(-imageLeft * scale) + 0,
    top: Math.round(-imageTop * scale) + 0,
    width: Math.round(scale),
    height: Math.round(boxHeight * scale),
  }
}

/** 원본에서 그 곳을 잘라 webp 로. 원본 밖은 투명하게 채운다. 잘라 낼 곳이 원본과 겹치지 않으면 던진다 */
async function cutBytes(
  bytes: Buffer,
  region: CutRegion,
  size: { width: number; height: number } | null,
  quality: number,
): Promise<{ data: Buffer; width: number; height: number }> {
  const { width = 0, height = 0 } = await sharp(bytes).metadata()
  const left = Math.max(0, region.left)
  const top = Math.max(0, region.top)
  const right = Math.min(width, region.left + region.width)
  const bottom = Math.min(height, region.top + region.height)
  if (right <= left || bottom <= top) throw new Error('크롭이 원본 밖이다')

  const boxed = sharp(bytes)
    .ensureAlpha()
    .extract({ left, top, width: right - left, height: bottom - top })
    .extend({
      left: left - region.left,
      top: top - region.top,
      right: region.left + region.width - right,
      bottom: region.top + region.height - bottom,
      background: TRANSPARENT,
    })
  let out = boxed
  if (size !== null) {
    // sharp 는 줄이기를 늘이기(`extend`)보다 먼저 한다. 상자를 다 만든 화소를 다시 읽어 줄인다.
    const { data, info } = await boxed.raw().toBuffer({ resolveWithObject: true })
    out = sharp(data, {
      raw: { width: info.width, height: info.height, channels: info.channels },
    }).resize(size.width, size.height)
  }
  const { data, info } = await out.webp({ quality }).toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

type CutFile = Omit<AssetFileView, 'id'>

/** 자른 그림과 png 를 바꾼 webp 의 줄을 적어 두는 그림 디렉터리의 파일. 다시 켠 서버가 읽는다 */
const RECORD_FILE = 'image-cuts.json'

/** 기록 파일의 모양. 줄은 응답의 그림 목록 차례다 */
interface CutRecord {
  cuts: Array<[string, CutFile]>
}

function isCutFile(value: unknown): value is CutFile {
  if (typeof value !== 'object' || value === null) return false
  const file = value as Record<string, unknown>
  return (
    typeof file.file === 'string' &&
    typeof file.sha256 === 'string' &&
    typeof file.sizeBytes === 'number' &&
    typeof file.width === 'number' &&
    typeof file.height === 'number'
  )
}

/** 기록 파일의 줄. 모양을 어기면 던진다 */
function parseRecord(text: string): Map<string, CutFile> {
  const record = JSON.parse(text) as Partial<CutRecord>
  if (!Array.isArray(record.cuts)) throw new Error('cuts 가 배열이 아니다')
  const cuts = new Map<string, CutFile>()
  for (const entry of record.cuts) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !isCutFile(entry[1]))
      throw new Error('줄의 모양이 다르다')
    cuts.set(entry[0], entry[1])
  }
  return cuts
}

/** 자른 결과를 가리는 키. 원본 해시 · 크롭 종류 · 기준 상자 · 품질 · 크롭 숫자 가운데 하나라도 다르면 다른 그림이다 */
function cutKey(sha256: string, type: ImageCropType, crop: ImageCrop | null): string {
  const box = CUT_BOXES[type]
  return [
    sha256,
    type,
    box.width,
    box.height,
    box.out?.width,
    box.out?.height,
    box.quality,
    crop?.widthPercent,
    crop?.positionXPercent,
    crop?.positionYPercent,
  ].join(':')
}

/**
 * 크롭으로 잘라 쓰는 그림을 쓰는 곳 크기로 잘라 그림 디렉터리에 두는 곳. 게임 데이터 응답을 다시 만들 때 묶음보다 먼저 부른다.
 *
 * 앱 · 웹은 원본을 상자보다 훨씬 크게 키워 한 곳만 보였다. 그래서 보이는 만큼만 잘라 싣고, 잘라 쓰기만 하는 원본은 목록에서
 * 뺀다. 원본 그대로 싣는 png 는 같은 자리에서 무손실 webp 로 바꾼다. 자르거나 바꾸지 못한 그림은 원본을 남기고 경고한다. 그림
 * 하나 때문에 응답이 실패하면 처음 켠 앱이 잠금 화면을 넘지 못한다.
 * 옛 자른 그림은 지우지 않는다. 옛 목록을 받은 앱이 아직 받는 중일 수 있다.
 *
 * 자른 줄은 그림 디렉터리의 기록 파일에도 적어, 다시 켠 뒤에는 자른 파일의 해시만 확인하고 다시 자르지 않는다. 다시 켤 때마다
 * 모두 자르면 작은 박스에서는 첫 응답이 api 주소의 nginx 가 기다리는 10초를 넘는다. 기록은 빠르게 할 뿐이라, 읽거나 쓰지 못하면
 * 경고만 남기고 자른다.
 */
@Injectable()
export class ImageCuts {
  private readonly logger = new Logger(ImageCuts.name)
  /** 지난번 목록의 자른 그림. 이 프로세스가 자르거나 해시로 확인한 것이다 */
  private made = new Map<string, CutFile>()
  /** 기록 파일에서 읽은 줄. 응답에 싣기 전에 자른 파일을 읽어 해시를 확인한다. 처음 한 번만 읽는다 */
  private recorded: Map<string, CutFile> | null = null
  /** 기록 파일에 있는 글. 같으면 다시 쓰지 않는다 */
  private recordText: string | null = null

  constructor(private readonly store: AssetStore) {}

  /**
   * 앱이 받는 그림 목록(`files`)과 웹만 읽는 목록(`webFiles`). 쓰는 곳이 없는 그림은 빼고, 잘라 쓰는 그림은 크롭 종류마다 자른 그림을
   * 원본 자리에 넣는다. 원본은 그대로 쓰는 칸이 있거나 앱이 쓰는 종류를 자르지 못했을 때만 남는다. 웹만 쓰는 종류(`WEB_CROP_TYPES`)는
   * `webFiles` 에 넣고, 자르지 못해도 원본을 남기지 않는다. 웹은 그때 카드 그림을 그린다. 원본을 싣는 png 는 무손실 webp 로 바꿔
   * 같은 id 로 싣는다. 화소는 같고 바이트가 준다.
   *
   * @param needs 그림 id 마다 앱이 받는 모양(`assetNeeds`)
   */
  async filesOf(
    files: AssetFileView[],
    crops: ImageCropView[],
    needs: Map<string, AssetNeeds>,
  ): Promise<{ files: AssetFileView[]; webFiles: AssetFileView[] }> {
    const cropOf = new Map(crops.map((crop) => [`${crop.type}/${crop.assetId}`, crop]))
    const recorded = await this.readRecord()
    const made = new Map<string, CutFile>()
    const out: AssetFileView[] = []
    const web: AssetFileView[] = []
    // 한꺼번에 자르면 원본을 모두 동시에 풀어 박스의 메모리를 넘는다.
    for (const file of files) {
      const need = needs.get(file.id)
      if (need === undefined) continue
      let whole = need.whole
      const cuts: AssetFileView[] = []
      for (const type of need.cutTypes) {
        const crop = cropOf.get(`${type}/${file.id}`) ?? null
        const key = cutKey(file.sha256, type, crop)
        const cut =
          made.get(key) ??
          this.made.get(key) ??
          (await this.verified(recorded.get(key))) ??
          (await this.cut(file, type, crop))
        const webOnly = WEB_CROP_TYPES.includes(type)
        if (cut === null) {
          if (!webOnly) whole = true
          continue
        }
        made.set(key, cut)
        const view = { id: cutAssetId(type, file.id), ...cut }
        if (webOnly) web.push(view)
        else cuts.push(view)
      }
      if (whole) out.push(await this.wholeFile(file, recorded, made))
      out.push(...cuts)
    }
    this.made = made
    await this.writeRecord(made)
    return { files: out, webFiles: web }
  }

  /** 기록 파일의 줄. 없거나 읽지 못하면 빈 줄이고, 없다는 것 밖의 실패는 경고한다 */
  private async readRecord(): Promise<Map<string, CutFile>> {
    if (this.recorded !== null) return this.recorded
    this.recorded = new Map()
    try {
      const text = await this.store.readRecord(RECORD_FILE)
      if (text !== null) {
        this.recorded = parseRecord(text)
        this.recordText = text
      }
    } catch (error) {
      this.logger.warn(
        `자른 그림 기록을 읽지 못해 처음부터 자릅니다: ${RECORD_FILE} ${(error as Error).message}`,
      )
    }
    return this.recorded
  }

  /** 이번 목록의 자른 줄을 기록 파일에 적는 함수. 지난번과 같으면 쓰지 않는다 */
  private async writeRecord(made: Map<string, CutFile>): Promise<void> {
    const record: CutRecord = { cuts: [...made] }
    const text = JSON.stringify(record)
    if (text === this.recordText) return
    try {
      await this.store.writeRecord(RECORD_FILE, text)
      this.recordText = text
    } catch (error) {
      this.logger.warn(
        `자른 그림 기록을 쓰지 못했습니다: ${RECORD_FILE} ${(error as Error).message}`,
      )
    }
  }

  /** 기록의 자른 그림. 파일이 없거나 해시 · 크기가 다르면 `null` 이라 다시 자른다 */
  private async verified(cut: CutFile | undefined): Promise<CutFile | null> {
    if (cut === undefined) return null
    try {
      const bytes = await this.store.read(cut.file)
      if (
        bytes === null ||
        bytes.length !== cut.sizeBytes ||
        sha256Of(bytes) !== cut.sha256 ||
        cut.file !== `${cut.sha256}.webp`
      )
        return null
      return cut
    } catch {
      return null
    }
  }

  /**
   * 원본 그대로 싣는 그림. png 는 무손실 webp 로 바꾼 줄을 같은 id 로 내고, 바꾼 것이 더 작지 않거나 바꾸지 못하면 원본이다.
   * 바꾼 줄은 자른 그림처럼 `made` 와 기록 파일에 둔다.
   */
  private async wholeFile(
    file: AssetFileView,
    recorded: Map<string, CutFile>,
    made: Map<string, CutFile>,
  ): Promise<AssetFileView> {
    if (!file.file.endsWith('.png')) return file
    const key = webpKey(file.sha256)
    const webp =
      made.get(key) ??
      this.made.get(key) ??
      (await this.verified(recorded.get(key))) ??
      (await this.losslessWebp(file))
    if (webp === null) return file
    made.set(key, webp)
    return webp.sizeBytes < file.sizeBytes ? { id: file.id, ...webp } : file
  }

  /** png 를 무손실 webp 로 바꿔 디렉터리에 둔 줄. 원본이 없거나 목록과 다르거나 바꾸지 못하면 `null` 이고 경고한다 */
  private async losslessWebp(file: AssetFileView): Promise<CutFile | null> {
    try {
      const bytes = await this.store.read(file.file)
      if (bytes === null || bytes.length !== file.sizeBytes || sha256Of(bytes) !== file.sha256) {
        this.logger.warn(
          `png 를 webp 로 바꾸지 못했습니다. 디스크의 파일이 목록과 다릅니다: ${file.file}`,
        )
        return null
      }
      const { data, info } = await sharp(bytes)
        .webp({ lossless: true })
        .toBuffer({ resolveWithObject: true })
      const sha256 = sha256Of(data)
      const name = `${sha256}.webp`
      await this.store.write(name, data)
      return { file: name, sha256, sizeBytes: data.length, width: info.width, height: info.height }
    } catch (error) {
      this.logger.warn(`png 를 webp 로 바꾸지 못했습니다: ${file.file} ${(error as Error).message}`)
      return null
    }
  }

  /** 자른 그림을 디렉터리에 둔 줄. 원본이 없거나 목록과 다르거나 자르지 못하면 `null` 이고 경고한다 */
  private async cut(
    file: AssetFileView,
    type: ImageCropType,
    crop: ImageCrop | null,
  ): Promise<CutFile | null> {
    try {
      const bytes = await this.store.read(file.file)
      if (bytes === null || bytes.length !== file.sizeBytes || sha256Of(bytes) !== file.sha256) {
        this.logger.warn(
          `그림을 자르지 못했습니다. 디스크의 파일이 목록과 다릅니다: ${file.file} (${type})`,
        )
        return null
      }
      const { data, width, height } = await cutBytes(
        bytes,
        cutRegion(file, type, crop),
        CUT_BOXES[type].out,
        CUT_BOXES[type].quality,
      )
      const sha256 = sha256Of(data)
      const name = `${sha256}.webp`
      await this.store.write(name, data)
      return { file: name, sha256, sizeBytes: data.length, width, height }
    } catch (error) {
      this.logger.warn(
        `그림을 자르지 못했습니다: ${file.file} (${type}) ${(error as Error).message}`,
      )
      return null
    }
  }
}
