import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'

import { AssetNotFound } from '../assets/asset-refs'
import { HuntLootPriceShape } from '../hunt-loot/hunt-loot.repository'
import { NoRegion, RegionHasCore } from '../hunting-grounds/hunting-grounds.repository'
import {
  ItemGroupExists,
  ItemGroupInUse,
  ItemGroupNameTaken,
  ItemGroupsRepository,
} from '../items/item-groups.repository'
import {
  CoreIconMissing,
  FollowingItem,
  InvalidItemGroup,
  ItemExists,
  ItemNameTaken,
  ItemRoleRemoved,
  ItemsRepository,
} from '../items/items.repository'
import { AdminItemsController } from './admin-items.controller'

const body = {
  name: '거대한 공포',
  groupKey: 'dark_boss_set',
  iconAssetId: null,
  isValuable: true,
  requiredLevel: 200,
  isDrop: true,
  isEquipment: true,
}

describe('AdminItemsController', () => {
  let app: NestFastifyApplication
  const items = {
    adminRows: jest.fn(),
    regionsWithoutCore: jest.fn(),
    create: jest.fn(),
    attachCore: jest.fn(),
    update: jest.fn(),
  }
  const groups = {
    tree: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    move: jest.fn(),
    remove: jest.fn(),
  }
  const tree = [{ key: 'cash', name: '캐시', groups: [{ key: 'cash', name: '캐시' }] }]

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminItemsController],
      providers: [
        { provide: ItemsRepository, useValue: items },
        { provide: ItemGroupsRepository, useValue: groups },
      ],
    }).compile()
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter())
    await app.init()
    await app.getHttpAdapter().getInstance().ready()
  })
  afterAll(() => app.close())
  beforeEach(() =>
    [...Object.values(items), ...Object.values(groups)].forEach((m) => m.mockReset()),
  )

  it('GET /items · /items/groups 는 화면, /items/rows 는 분류 트리와 아이템이다', async () => {
    for (const url of ['/items', '/items/groups']) {
      const page = await app.inject({ method: 'GET', url })
      expect(page.statusCode).toBe(200)
      expect(page.headers['content-type']).toContain('text/html')
      // 메뉴의 게임데이터 묶음 맨 위에 아이템이 서고, 드롭 아이템 · 장비 메뉴는 없다. 화면 안의 전환 막대는 따로 센다.
      const nav = page.body.slice(page.body.indexOf('<nav'), page.body.indexOf('</nav>'))
      expect(nav.match(/<a [^>]*aria-current="page"[^>]*>/g)).toEqual([
        '<a href="/items" aria-current="page">',
      ])
      expect(page.body).not.toContain('href="/drop-items"')
      expect(page.body).not.toContain('href="/equipment-items"')
    }

    items.adminRows.mockResolvedValue([])
    const regions = [{ key: 'geardrak', name: '기어드락' }]
    items.regionsWithoutCore.mockResolvedValue(regions)
    groups.tree.mockResolvedValue(tree)
    expect((await app.inject({ method: 'GET', url: '/items/rows' })).json()).toEqual({
      categories: tree,
      items: [],
      coreRegions: regions,
    })
  })

  it('POST 는 더하고 201, PUT 은 고치고 204, 모르는 key 는 404 다', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/items',
      payload: { key: 'giant_terror', ...body },
    })
    expect(created.statusCode).toBe(201)
    expect(items.create).toHaveBeenCalledWith('giant_terror', body, null)

    items.update.mockResolvedValue(true)
    expect(
      (await app.inject({ method: 'PUT', url: '/items/giant_terror', payload: body })).statusCode,
    ).toBe(204)
    items.update.mockResolvedValue(false)
    expect(
      (await app.inject({ method: 'PUT', url: '/items/nobody', payload: body })).statusCode,
    ).toBe(404)
  })

  it('본문 모양이 틀리면 400 이다. key 는 snake_case, 레벨은 1 이상, 그림은 uuid 다', async () => {
    for (const payload of [
      { key: 'Giant', ...body },
      { key: 'giant', ...body, requiredLevel: 0 },
      { key: 'giant', ...body, iconAssetId: 'items/giant.png' },
      { key: 'giant', ...body, name: '  ' },
    ])
      expect((await app.inject({ method: 'POST', url: '/items', payload })).statusCode).toBe(400)
    expect(items.create).not.toHaveBeenCalled()
  })

  describe('사냥 전리품으로 더하기', () => {
    const ticket = {
      key: 'safe_ticket',
      ...body,
      name: '금고 티켓 교환권',
      groupKey: 'hunt_loot',
      iconAssetId: '16ed9a51-d8ec-433f-8d15-4ee72b31d4f9',
      requiredLevel: null,
      isValuable: false,
      isDrop: false,
      isEquipment: false,
    }
    const event = {
      type: 'event',
      npcPriceMeso: null,
      validFrom: '2026-12-17',
      validUntil: '2027-01-21',
    }

    it('전리품 칸을 아이템과 함께 저장소에 넘긴다', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/items',
        payload: { ...ticket, huntLoot: event },
      })
      expect(res.statusCode).toBe(201)
      const { key, ...input } = ticket
      expect(items.create).toHaveBeenCalledWith(key, input, event)
    })

    it('그림이 없거나, NPC 가격이 종류와 안 맞거나, 기간이 거꾸로이면 400 이고 저장소를 안 부른다', async () => {
      for (const payload of [
        { ...ticket, iconAssetId: null, huntLoot: event },
        { ...ticket, huntLoot: { ...event, type: 'consumable' } },
        { ...ticket, huntLoot: { ...event, npcPriceMeso: 5100 } },
        { ...ticket, huntLoot: { ...event, validFrom: '2027-01-21', validUntil: '2026-12-17' } },
      ])
        expect((await app.inject({ method: 'POST', url: '/items', payload })).statusCode).toBe(400)
      expect(items.create).not.toHaveBeenCalled()
    })

    it('코어는 지역만 넘긴다. 지역이 없거나 그림이 없으면 400 이고 저장소를 안 부른다', async () => {
      const core = { type: 'core', region: 'ultima_polis' }
      for (const payload of [
        { ...ticket, huntLoot: { type: 'core' } },
        { ...ticket, iconAssetId: null, huntLoot: core },
      ])
        expect((await app.inject({ method: 'POST', url: '/items', payload })).statusCode).toBe(400)
      expect(items.create).not.toHaveBeenCalled()

      const res = await app.inject({
        method: 'POST',
        url: '/items',
        payload: { ...ticket, huntLoot: core },
      })
      expect(res.statusCode).toBe(201)
      const { key, ...input } = ticket
      expect(items.create).toHaveBeenCalledWith(key, input, core)
    })

    it('이미 있는 아이템을 지역의 코어로 붙이면 204, 모르는 아이템은 404 다', async () => {
      const attach = () =>
        app.inject({
          method: 'POST',
          url: '/items/core_ultima/core',
          payload: { region: 'ultima_polis' },
        })
      items.attachCore.mockResolvedValueOnce(true)
      expect((await attach()).statusCode).toBe(204)
      expect(items.attachCore).toHaveBeenCalledWith('core_ultima', 'ultima_polis')
      items.attachCore.mockResolvedValueOnce(false)
      expect((await attach()).statusCode).toBe(404)
    })

    it('표가 NPC 가격 모양을 거절하면 400 이다', async () => {
      items.create.mockRejectedValueOnce(new HuntLootPriceShape('safe_ticket'))
      const res = await app.inject({
        method: 'POST',
        url: '/items',
        payload: { ...ticket, huntLoot: event },
      })
      expect([res.statusCode, res.json<{ message: string }>().message]).toEqual([
        400,
        'NPC 가격은 소비에만 있고 소비에는 반드시 있다',
      ])
    })
  })

  it('저장소의 거절을 상태 코드로 옮긴다', async () => {
    const cases: [Error, number, string][] = [
      [new ItemExists('giant_terror'), 409, '이미 있는 아이템이다: giant_terror'],
      [
        new ItemNameTaken('great_terror'),
        409,
        '이름이 같은 아이템이 다른 key 로 있다: great_terror',
      ],
      [new ItemRoleRemoved('isDrop'), 409, '붙은 역할은 뺄 수 없다: 드롭 아이템'],
      [new InvalidItemGroup('equipment'), 400, '분류 트리에 없는 묶음이다: equipment'],
      [
        new FollowingItem('restraint_ring'),
        409,
        '원래 아이템 restraint_ring 을 따라 바뀌는 줄이라 직접 못 고친다',
      ],
      [new AssetNotFound('x'), 400, '그림 표에 없는 그림이다: x'],
      [new NoRegion('nowhere'), 404, '모르는 지역이다: nowhere'],
      [new RegionHasCore('ultima_polis'), 409, '이미 코어가 있는 지역이다: ultima_polis'],
      [new CoreIconMissing('core_blank'), 400, '코어는 그림이 있어야 한다: core_blank'],
    ]
    for (const [error, status, message] of cases) {
      items.update.mockRejectedValueOnce(error)
      const res = await app.inject({
        method: 'PUT',
        url: '/items/giant_terror',
        payload: body,
      })
      expect([res.statusCode, res.json<{ message: string }>().message]).toEqual([status, message])
    }
  })

  it('묶음은 POST 로 더하고 201, PUT 으로 이름 · 종류를 고치고, move 로 차례를 바꾸고, DELETE 로 지운다. 모르는 key 는 404 다', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/item-groups',
      payload: { key: 'boutique', type: 'consumable', name: ' 부티크 ' },
    })
    expect(created.statusCode).toBe(201)
    expect(groups.create).toHaveBeenCalledWith({
      key: 'boutique',
      type: 'consumable',
      name: '부티크',
    })

    const put = () =>
      app.inject({
        method: 'PUT',
        url: '/item-groups/boutique',
        payload: { type: 'cash', name: '부티크' },
      })
    groups.update.mockResolvedValue(true)
    expect((await put()).statusCode).toBe(204)
    expect(groups.update).toHaveBeenCalledWith('boutique', { type: 'cash', name: '부티크' })
    groups.update.mockResolvedValue(false)
    expect((await put()).statusCode).toBe(404)

    const move = () =>
      app.inject({
        method: 'POST',
        url: '/item-groups/boutique/move',
        payload: { direction: 'up' },
      })
    groups.move.mockResolvedValue(true)
    expect((await move()).statusCode).toBe(204)
    expect(groups.move).toHaveBeenCalledWith('boutique', 'up')
    groups.move.mockResolvedValue(false)
    expect((await move()).statusCode).toBe(404)

    const remove = () => app.inject({ method: 'DELETE', url: '/item-groups/boutique' })
    groups.remove.mockResolvedValue(true)
    expect((await remove()).statusCode).toBe(204)
    groups.remove.mockResolvedValue(false)
    expect((await remove()).statusCode).toBe(404)
  })

  it('묶음 본문 모양이 틀리면 400 이다. key 는 snake_case, 종류는 코드의 다섯 가운데 하나, 이름은 비지 않는다', async () => {
    for (const payload of [
      { key: 'Boutique', type: 'consumable', name: '부티크' },
      { key: 'boutique', type: 'weapon', name: '부티크' },
      { key: 'boutique', type: 'consumable', name: '  ' },
    ])
      expect((await app.inject({ method: 'POST', url: '/item-groups', payload })).statusCode).toBe(
        400,
      )
    expect(groups.create).not.toHaveBeenCalled()
  })

  it('묶음 저장소의 거절을 상태 코드로 옮긴다', async () => {
    groups.create.mockRejectedValueOnce(new ItemGroupExists('box'))
    const exists = await app.inject({
      method: 'POST',
      url: '/item-groups',
      payload: { key: 'box', type: 'consumable', name: '새 상자' },
    })
    expect([exists.statusCode, exists.json<{ message: string }>().message]).toEqual([
      409,
      '이미 있는 묶음이다: box',
    ])

    groups.update.mockRejectedValueOnce(new ItemGroupNameTaken('상자'))
    const taken = await app.inject({
      method: 'PUT',
      url: '/item-groups/boxes',
      payload: { type: 'consumable', name: '상자' },
    })
    expect([taken.statusCode, taken.json<{ message: string }>().message]).toEqual([
      409,
      '같은 종류에 이름이 같은 묶음이 있다: 상자',
    ])

    groups.remove.mockRejectedValueOnce(new ItemGroupInUse('cash'))
    const inUse = await app.inject({ method: 'DELETE', url: '/item-groups/cash' })
    expect([inUse.statusCode, inUse.json<{ message: string }>().message]).toEqual([
      409,
      '아이템이 든 묶음은 못 지운다: cash',
    ])
  })
})
