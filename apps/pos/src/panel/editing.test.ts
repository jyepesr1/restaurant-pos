import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../floor/api'
import { PanelError, type PanelRecord } from './api'
import { configOf, editableCatalogOf, panelSource, photoPath } from './editing'
import { editTabsFor } from './PanelEdit'

// The panel edits with the register's editors (task 1.11b): the cloud's records become the same
// editing catalog the hub gives, and each screen's save carries the version it loaded, once.

const ID = (c: string) => c.repeat(26)
const record = (
  entity: string,
  id: string,
  content: Record<string, unknown>,
  version = 1,
): PanelRecord => ({ entity, id, location_id: null, version, content })

const RECORDS = [
  record('products', ID('B'), { name: 'Pizza', price: 30_000, active: 1, favorite: 0 }, 4),
  record('products', ID('A'), { name: 'Arepa', price: 9_000, active: 0, favorite: 1 }),
  record('zones', ID('Z'), {
    name: 'Terraza',
    position: 1,
    level: 1,
    active: 1,
    location_id: ID('L'),
    restaurant_id: ID('R'),
  }),
  record('restaurants', ID('R'), { name: 'Prueba', config: '{"suggested_tip":500}' }),
]

describe('the editing catalog from the cloud’s records', () => {
  it('has the hub’s shape: booleans, versions, its order, and nothing of other places', () => {
    const c = editableCatalogOf(9, RECORDS)
    expect(c.version).toBe(9)
    expect(c.products.map((p) => [p.name, p.active, p.favorite, p.version])).toEqual([
      ['Arepa', false, true, 1],
      ['Pizza', true, false, 4],
    ])
    expect(c.zones[0]).not.toHaveProperty('location_id')
    expect(c.zones[0]).not.toHaveProperty('restaurant_id')
    expect(c.tables).toEqual([])
  })

  it('the settings come from the restaurant; a damaged one is empty', () => {
    expect(configOf(RECORDS)).toEqual({ suggested_tip: 500 })
    expect(configOf([record('restaurants', ID('R'), { config: '{' })])).toEqual({})
    expect(configOf([])).toEqual({})
  })
})

function fakeApi() {
  return {
    records: vi.fn(async () => ({ version: 9, location_id: ID('L'), records: RECORDS })),
    edit: vi.fn(async (_operation: string, _data: object, _after?: number) => ({
      result: {},
      version: 10,
      records: [],
    })),
    uploadPhoto: vi.fn(async (_image: string) => ({ photo: `${'a'.repeat(24)}.webp` })),
  }
}

describe('the panel’s source', () => {
  it('a save after loading carries that version; the next one, the version that save gave', async () => {
    const api = fakeApi()
    const source = panelSource(api, { restaurantId: ID('R') })
    await source.catalogForEditing()
    const changes = [{ entity: 'products' as const, id: ID('B'), data: { price: 31_000 } }]
    expect(await source.editCatalog(changes)).toBe(10)
    await source.editCatalog(changes)
    expect(api.edit.mock.calls.map((c) => (c.length === 3 ? c[2] : 'none'))).toEqual([9, 10])
    expect(api.edit.mock.calls[0]?.[0]).toBe('catalog.changes')
  })

  it('a conflict reaches the editors as theirs, with the cloud’s words', async () => {
    const api = fakeApi()
    api.edit.mockRejectedValueOnce(
      new PanelError(
        'conflict',
        'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
        409,
      ),
    )
    const source = panelSource(api, { restaurantId: ID('R') })
    const attempt = source.editCatalog([])
    await expect(attempt).rejects.toBeInstanceOf(ApiError)
    await expect(attempt).rejects.toMatchObject({
      code: 'conflict',
      message: 'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
    })
  })

  it('a photo goes up first and then goes on the product; removing it goes without upload', async () => {
    const api = fakeApi()
    const source = panelSource(api, { restaurantId: ID('R') })
    const name = `${'a'.repeat(24)}.webp`
    expect(await source.uploadPhoto(ID('B'), 'data:image/webp;base64,AAAA')).toBe(
      photoPath(ID('R'), name),
    )
    expect(api.edit).toHaveBeenLastCalledWith('catalog.photo', { product_id: ID('B'), photo: name })
    expect(await source.uploadPhoto(ID('B'), null)).toBeNull()
    expect(api.uploadPhoto).toHaveBeenCalledTimes(1)
    expect(api.edit).toHaveBeenLastCalledWith('catalog.photo', { product_id: ID('B'), photo: null })
  })

  it('the brand is saved and the panel is told', async () => {
    const api = fakeApi()
    const onBrand = vi.fn()
    await panelSource(api, { restaurantId: ID('R'), onBrand }).changeBrand('spritz')
    expect(api.edit).toHaveBeenCalledWith('settings.brand', { brand: 'spritz' })
    expect(onBrand).toHaveBeenCalledWith('spritz')
  })
})

describe('what each role can edit from the panel', () => {
  it('by its permissions', () => {
    expect(editTabsFor(['edit_prices']).map((t) => t.tab)).toEqual(['menu'])
    expect(
      editTabsFor(['edit_catalog', 'manage_users', 'manage_devices']).map((t) => t.tab),
    ).toEqual(['menu', 'floor_plan', 'kitchen', 'register', 'staff', 'brand'])
    expect(editTabsFor(['manage_devices']).map((t) => t.tab)).toEqual(['kitchen', 'register'])
    expect(editTabsFor(['manage_users']).map((t) => t.tab)).toEqual(['staff', 'brand'])
    expect(editTabsFor(['view_reports'])).toEqual([])
  })
})
