import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { groupDraft, groupUndo, productDraft, productUndo } from './drafts'
import type { EditableCatalog } from './engine'

// «Deshacer» after saving a product or an option group (closing of phase 1), with small hand-built
// menus: the cases a person actually hits (the new, the unknown, the nothing-changed).

const reg = { version: 1, active: true }
function menu() {
  const category = newId()
  const product = newId()
  const tax = newId()
  const group = newId()
  const small = newId()
  const big = newId()
  const option = newId()
  const c: EditableCatalog = {
    version: 3,
    zones: [],
    tables: [],
    elements: [],
    taxes: [{ id: tax, ...reg, name: 'INC 8 %', type: 'inc', rate: 800 }],
    stations: [],
    categories: [{ id: category, ...reg, name: 'Bibite', position: 0, station_id: null }],
    products: [
      {
        id: product,
        ...reg,
        category_id: category,
        name: 'Limonada',
        description: null,
        price: 9_900,
        tax_id: tax,
        favorite: false,
      },
    ],
    variants: [
      { id: small, ...reg, product_id: product, name: 'Pequeña', price: 9_900, position: 0 },
      { id: big, ...reg, product_id: product, name: 'Grande', price: 12_900, position: 1 },
    ],
    groups: [{ id: group, ...reg, name: 'Sabor', minimum: 0, maximum: 1 }],
    links: [],
    modifiers: [
      { id: option, ...reg, group_id: group, name: 'Menta', extra_price: 0, position: 0 },
    ],
  }
  return { c, category, product, tax, group, small, big, option }
}

describe('productUndo', () => {
  it('an id that does not exist, for a product that was new, undoes nothing', () => {
    const { c } = menu()
    expect(productUndo(c, null, newId())).toEqual([])
  })

  it('nothing edited, nothing to undo', () => {
    const { c, product } = menu()
    expect(productUndo(c, productDraft(c, product), product)).toEqual([])
  })

  it('a price change is put back, and only the price', () => {
    const { c, product } = menu()
    const before = productDraft(c, product)
    const after = structuredClone(c)
    const row = after.products.find((p) => p.id === product)
    if (row) row.price = 11_000
    const changes = productUndo(after, before, product)
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({
      entity: 'products',
      id: product,
      data: { price: 9_900 },
    })
  })

  it('a size added by the edit is archived, not deleted, and the old ones keep their price', () => {
    const { c, product, small, big } = menu()
    const before = productDraft(c, product)
    const extra = newId()
    const after = structuredClone(c)
    after.variants.push({
      id: extra,
      ...reg,
      product_id: product,
      name: 'Jarra',
      price: 30_000,
      position: 2,
    })
    const changes = productUndo(after, before, product)
    expect(changes).toEqual([{ entity: 'variants', id: extra, data: { active: false } }])
    expect(changes.some((x) => x.id === small || x.id === big)).toBe(false)
  })

  it('a product that was new is archived, and with its sizes left as they are', () => {
    const { c, product } = menu()
    const changes = productUndo(c, null, product)
    expect(changes).toContainEqual({ entity: 'products', id: product, data: { active: false } })
    expect(changes.every((x) => x.entity === 'products' || x.entity === 'variants')).toBe(true)
  })

  it('undoing twice is the same as undoing once (the second finds nothing to change)', () => {
    const { c, product } = menu()
    const before = productDraft(c, product)
    const after = structuredClone(c)
    const row = after.products.find((p) => p.id === product)
    if (row) row.name = 'Limonada de coco'
    const changes = productUndo(after, before, product)
    const undone = structuredClone(after)
    for (const x of changes) {
      const target = undone.products.find((p) => p.id === x.id)
      if (target) Object.assign(target, { name: x.data.name })
    }
    expect(productUndo(undone, before, product)).toEqual([])
  })
})

describe('groupUndo', () => {
  it('an unknown group that was new undoes nothing; an unedited one, nothing', () => {
    const { c, group } = menu()
    expect(groupUndo(c, null, newId())).toEqual([])
    expect(groupUndo(c, groupDraft(c, group), group)).toEqual([])
  })

  it('an option added by the edit is archived and the group limits come back', () => {
    const { c, group, option } = menu()
    const before = groupDraft(c, group)
    const extra = newId()
    const after = structuredClone(c)
    after.modifiers.push({
      id: extra,
      ...reg,
      group_id: group,
      name: 'Jengibre',
      extra_price: 1_000,
      position: 1,
    })
    const g = after.groups.find((x) => x.id === group)
    if (g) g.maximum = 3
    const changes = groupUndo(after, before, group)
    expect(changes).toContainEqual({ entity: 'modifiers', id: extra, data: { active: false } })
    expect(changes).toContainEqual({ entity: 'modifier_groups', id: group, data: { maximum: 1 } })
    expect(changes.some((x) => x.id === option)).toBe(false)
  })

  it('a group that was new is archived', () => {
    const { c, group } = menu()
    expect(groupUndo(c, null, group)).toContainEqual({
      entity: 'modifier_groups',
      id: group,
      data: { active: false },
    })
  })
})
