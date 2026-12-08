import { createHash } from 'node:crypto'

import { Injectable, Logger } from '@nestjs/common'
import sharp from 'sharp'

import { AssetStore } from './asset-store'
import type { AssetNeeds } from './asset-uses'
import type { AssetFileView } from './assets.repository'
import type { ImageCrop, ImageCropType, ImageCropView } from './image-crops.repository'

// DB 박스의 메모리가 1GB 다. 그림을 한 장씩 자르므로 libvips 의 일꾼 스레드와 연산 캐시를 쓰지 않는다.
sharp.concurrency(1)
sharp.cache(false)

/**
 * 크롭 종류마다 자르는 기준 상자. `width` · `height` 는 상자의 비율이고, `size` 를 주면 자른 그림을 그 크기의 정사각으로 줄인다.
 * 주지 않으면 원본 화소 그대로 둔다.
 */
const CUT_BOXES: Record<ImageCropType, { width: number; height: number; size: number | null }> = {
  // 앱 카드는 높이 56 이고 가장 좁은 것이 폭 288 이다. 카드가 넓을수록 보이는 띠가 좁아져, 280 에서 보이던 곳 안에 든다.
  boss_portrait: { width: 280, height: 56, size: null },
  // 가장 큰 아이콘 상자 48 의 3배라 화면 배율 3 에서도 흐려지지 않는다.
  boss_portrait_icon: { width: 1, height: 1, size: 144 },
  daily_quest_region: { width: 280, height: 56, size: null },
}

/** 원본 webp 와 같은 품질. 낮추면 넓은 카드에서 원본보다 흐려진다 */
const WEBP_QUALITY = 95

const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 }

const sha256Of = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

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
  size: number | null,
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
    }).resize(size, size)
  }
  const { data, info } = await out
    .webp({ quality: WEBP_QUALITY })
    .toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

type CutFile = Omit<AssetFileView, 'id'>

/**
 * 크롭으로 잘라 쓰는 그림을 쓰는 곳 크기로 잘라 그림 디렉터리에 두는 곳. 게임 데이터 응답을 다시 만들 때 묶음보다 먼저 부른다.
 *
 * 앱 · 웹은 원본을 상자보다 훨씬 크게 키워 한 곳만 보였다. 그래서 보이는 만큼만 잘라 싣고, 잘라 쓰기만 하는 원본은 목록에서
 * 뺀다. 자르지 못한 그림은 원본을 남기고 경고한다. 그림 하나 때문에 응답이 실패하면 처음 켠 앱이 잠금 화면을 넘지 못한다.
 * 옛 자른 그림은 지우지 않는다. 옛 목록을 받은 앱이 아직 받는 중일 수 있다.
 */
@Injectable()
export class ImageCuts {
  private readonly logger = new Logger(ImageCuts.name)
  /** 지난번 목록의 자른 그림. 키는 원본 해시 · 크롭 종류 · 크롭 숫자라, 같으면 다시 자르지 않는다 */
  private made = new Map<string, CutFile>()

  constructor(private readonly store: AssetStore) {}

  /**
   * 앱이 받는 그림 목록. 쓰는 곳이 없는 그림은 빼고, 잘라 쓰는 그림은 크롭 종류마다 자른 그림을 원본 자리에 넣는다. 원본은
   * 그대로 쓰는 칸이 있거나 자르지 못했을 때만 남는다.
   *
   * @param needs 그림 id 마다 앱이 받는 모양(`assetNeeds`)
   */
  async filesOf(
    files: AssetFileView[],
    crops: ImageCropView[],
    needs: Map<string, AssetNeeds>,
  ): Promise<AssetFileView[]> {
    const cropOf = new Map(crops.map((crop) => [`${crop.type}/${crop.assetId}`, crop]))
    const made = new Map<string, CutFile>()
    const out: AssetFileView[] = []
    // 한꺼번에 자르면 원본을 모두 동시에 풀어 박스의 메모리를 넘는다.
    for (const file of files) {
      const need = needs.get(file.id)
      if (need === undefined) continue
      let whole = need.whole
      const cuts: AssetFileView[] = []
      for (const type of need.cutTypes) {
        const crop = cropOf.get(`${type}/${file.id}`) ?? null
        const key = [
          file.sha256,
          type,
          crop?.widthPercent,
          crop?.positionXPercent,
          crop?.positionYPercent,
        ].join(':')
        const cut = made.get(key) ?? this.made.get(key) ?? (await this.cut(file, type, crop))
        if (cut === null) {
          whole = true
          continue
        }
        made.set(key, cut)
        cuts.push({ id: cutAssetId(type, file.id), ...cut })
      }
      if (whole) out.push(file)
      out.push(...cuts)
    }
    this.made = made
    return out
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
        CUT_BOXES[type].size,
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
