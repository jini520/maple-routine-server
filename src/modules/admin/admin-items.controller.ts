import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Put,
} from '@nestjs/common'
import { z } from 'zod'

import { ZodValidationPipe } from '../../common/zod-validation.pipe'
import { AssetNotFound } from '../assets/asset-refs'
import { HuntLootPriceShape } from '../hunt-loot/hunt-loot.repository'
import { NoRegion, RegionHasCore } from '../hunting-grounds/hunting-grounds.repository'
import {
  ItemGroupExists,
  ItemGroupInUse,
  ItemGroupNameTaken,
  ItemGroupsRepository,
} from '../items/item-groups.repository'
import { ITEM_KIND_KEYS } from '../items/items'
import {
  CoreIconMissing,
  FollowingItem,
  InvalidItemGroup,
  type ItemInput,
  ItemExists,
  ItemNameTaken,
  ItemRoleRemoved,
  ItemsRepository,
} from '../items/items.repository'
import { huntLootRoleBody, moveBody, snakeKey } from './admin.dto'
import { ITEM_GROUPS_HTML, ITEMS_HTML } from './views/items'

const itemBody = z.object({
  name: z.string().trim().min(1).max(100),
  groupKey: z.string().min(1).nullable(),
  iconAssetId: z.string().uuid().nullable(),
  isValuable: z.boolean(),
  requiredLevel: z.number().int().min(1).max(300).nullable(),
  isDrop: z.boolean(),
  isEquipment: z.boolean(),
})
/** 지역의 코어로 붙이는 칸. 코어는 사냥 전리품 표가 아니라 사냥 지역이 든다. */
const coreBody = z.object({ region: snakeKey })
const coreRoleBody = coreBody.extend({ type: z.literal('core') })
/** 사냥 전리품으로 더하면 그림이 있어야 한다. 가계부 폼이 전리품마다 그림을 세운다. */
const itemCreateBody = itemBody
  .extend({ key: snakeKey.max(80), huntLoot: z.union([coreRoleBody, huntLootRoleBody]).nullish() })
  .refine((b) => b.huntLoot == null || b.iconAssetId !== null, {
    message: '사냥 전리품은 그림이 있어야 한다',
    path: ['iconAssetId'],
  })

const groupBody = z.object({ type: z.enum(ITEM_KIND_KEYS), name: z.string().trim().min(1).max(50) })
const groupCreateBody = groupBody.extend({ key: snakeKey.max(80) })

const ROLE_NAMES: Record<string, string> = { isDrop: '드롭 아이템', isEquipment: '강화 장비' }

/** 아이템 화면과 묶음 화면. 표의 칸에서 아이템 표 하나를 고치고, 묶음 화면에서 묶음을 고친다(앱 저장소 ADR-187 결정 2 · 6). */
@Controller()
export class AdminItemsController {
  constructor(
    private readonly items: ItemsRepository,
    private readonly groups: ItemGroupsRepository,
  ) {}

  @Get('items')
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('cache-control', 'no-store')
  page(): string {
    return ITEMS_HTML
  }

  @Get('items/groups')
  @Header('content-type', 'text/html; charset=utf-8')
  @Header('cache-control', 'no-store')
  itemGroupsPage(): string {
    return ITEM_GROUPS_HTML
  }

  @Get('items/rows')
  @Header('cache-control', 'no-store')
  async rows() {
    const [categories, rows, coreRegions] = await Promise.all([
      this.groups.tree(),
      this.items.adminRows(),
      this.items.regionsWithoutCore(),
    ])
    return { categories, items: rows, coreRegions }
  }

  @Post('items')
  @HttpCode(201)
  async create(
    @Body(new ZodValidationPipe(itemCreateBody)) body: z.infer<typeof itemCreateBody>,
  ): Promise<void> {
    const { key, huntLoot, ...input } = body
    try {
      await this.items.create(
        key,
        input satisfies ItemInput,
        huntLoot == null
          ? null
          : huntLoot.type === 'core'
            ? huntLoot
            : {
                type: huntLoot.type,
                npcPriceMeso: huntLoot.npcPriceMeso ?? null,
                validFrom: huntLoot.validFrom ?? null,
                validUntil: huntLoot.validUntil ?? null,
              },
      )
    } catch (error) {
      throw httpError(error)
    }
  }

  /** 이미 있는 아이템을 지역의 코어로 붙인다. 모르는 아이템 · 지역은 404, 이미 코어가 있는 지역은 409 다. */
  @Post('items/:key/core')
  @HttpCode(204)
  async attachCore(
    @Param('key', new ZodValidationPipe(snakeKey)) key: string,
    @Body(new ZodValidationPipe(coreBody)) body: z.infer<typeof coreBody>,
  ): Promise<void> {
    let found: boolean
    try {
      found = await this.items.attachCore(key, body.region)
    } catch (error) {
      throw httpError(error)
    }
    if (!found) throw new NotFoundException(`모르는 아이템이다: ${key}`)
  }

  @Put('items/:key')
  @HttpCode(204)
  async update(
    @Param('key', new ZodValidationPipe(snakeKey)) key: string,
    @Body(new ZodValidationPipe(itemBody)) body: ItemInput,
  ): Promise<void> {
    let found: boolean
    try {
      found = await this.items.update(key, body)
    } catch (error) {
      throw httpError(error)
    }
    if (!found) throw new NotFoundException(`모르는 아이템이다: ${key}`)
  }

  @Post('item-groups')
  @HttpCode(201)
  async createGroup(
    @Body(new ZodValidationPipe(groupCreateBody)) body: z.infer<typeof groupCreateBody>,
  ): Promise<void> {
    try {
      await this.groups.create(body)
    } catch (error) {
      throw httpError(error)
    }
  }

  @Put('item-groups/:key')
  @HttpCode(204)
  async updateGroup(
    @Param('key', new ZodValidationPipe(snakeKey)) key: string,
    @Body(new ZodValidationPipe(groupBody)) body: z.infer<typeof groupBody>,
  ): Promise<void> {
    let found: boolean
    try {
      found = await this.groups.update(key, body)
    } catch (error) {
      throw httpError(error)
    }
    if (!found) throw new NotFoundException(`모르는 묶음이다: ${key}`)
  }

  @Post('item-groups/:key/move')
  @HttpCode(204)
  async moveGroup(
    @Param('key', new ZodValidationPipe(snakeKey)) key: string,
    @Body(new ZodValidationPipe(moveBody)) body: z.infer<typeof moveBody>,
  ): Promise<void> {
    if (!(await this.groups.move(key, body.direction)))
      throw new NotFoundException(`모르는 묶음이다: ${key}`)
  }

  @Delete('item-groups/:key')
  @HttpCode(204)
  async removeGroup(@Param('key', new ZodValidationPipe(snakeKey)) key: string): Promise<void> {
    let found: boolean
    try {
      found = await this.groups.remove(key)
    } catch (error) {
      throw httpError(error)
    }
    if (!found) throw new NotFoundException(`모르는 묶음이다: ${key}`)
  }
}

/** 아이템 · 묶음 쓰기의 거절을 HTTP 로 옮긴다. 겹침 · 쓰는 중은 409, 모양은 맞는데 없는 값은 400 이다. */
function httpError(error: unknown): unknown {
  if (error instanceof ItemExists)
    return new ConflictException(`이미 있는 아이템이다: ${error.message}`)
  if (error instanceof ItemNameTaken)
    return new ConflictException(`이름이 같은 아이템이 다른 key 로 있다: ${error.message}`)
  if (error instanceof ItemRoleRemoved)
    return new ConflictException(
      `붙은 역할은 뺄 수 없다: ${ROLE_NAMES[error.message] ?? error.message}`,
    )
  if (error instanceof InvalidItemGroup)
    return new BadRequestException(`분류 트리에 없는 묶음이다: ${error.message}`)
  if (error instanceof FollowingItem)
    return new ConflictException(
      `원래 아이템 ${error.message} 을 따라 바뀌는 줄이라 직접 못 고친다`,
    )
  if (error instanceof ItemGroupExists)
    return new ConflictException(`이미 있는 묶음이다: ${error.message}`)
  if (error instanceof ItemGroupNameTaken)
    return new ConflictException(`같은 종류에 이름이 같은 묶음이 있다: ${error.message}`)
  if (error instanceof ItemGroupInUse)
    return new ConflictException(`아이템이 든 묶음은 못 지운다: ${error.message}`)
  if (error instanceof AssetNotFound)
    return new BadRequestException(`그림 표에 없는 그림이다: ${error.message}`)
  if (error instanceof HuntLootPriceShape)
    return new BadRequestException('NPC 가격은 소비에만 있고 소비에는 반드시 있다')
  if (error instanceof NoRegion) return new NotFoundException(`모르는 지역이다: ${error.message}`)
  if (error instanceof RegionHasCore)
    return new ConflictException(`이미 코어가 있는 지역이다: ${error.message}`)
  if (error instanceof CoreIconMissing)
    return new BadRequestException(`코어는 그림이 있어야 한다: ${error.message}`)
  return error
}
