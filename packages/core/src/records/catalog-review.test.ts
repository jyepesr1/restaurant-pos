import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { newId } from '../id'
import { menuRecordProblem, reviewMenu } from './catalog'
import type { RecordEntity, RecordRow } from './entities'
import { RecordSet } from './record-set'

// Reviewing a whole menu that did not come through the editor (two locations' copies merged, an
// old hub's copy): the same rules as the editor, fixing only what has one right answer.

const at = '2026-12-01T12:00:00.000Z'
const row = (id: string, fields: RecordRow): RecordRow => ({
  id,
  active: 1,
  version: 1,
  created_at: at,
  updated_at: at,
  user_id: null,
  device_id: null,
  ...fields,
})

function menu() {
  const ids = {
    tax: newId(),
    station: newId(),
    category: newId(),
    product: newId(),
    group: newId(),
  }
  const records: { entity: RecordEntity; row: RecordRow }[] = [
    { entity: 'taxes', row: row(ids.tax, { name: 'INC 8 %', type: 'inc', rate: 800 }) },
    { entity: 'stations', row: row(ids.station, { name: 'Barra', position: 0 }) },
    {
      entity: 'categories',
      row: row(ids.category, { name: 'Vinos', position: 0, station_id: ids.station, photo: null }),
    },
    {
      entity: 'products',
      row: row(ids.product, {
        category_id: ids.category,
        name: 'Ramón Bilbao Crianza',
        description: null,
        price: 30900,
        tax_id: ids.tax,
        favorite: 0,
        photo: null,
      }),
    },
    {
      entity: 'modifier_groups',
      row: row(ids.group, { name: 'Temperatura', minimum: 0, maximum: 1 }),
    },
  ]
  return { ids, records }
}

const variant = (productId: string, price: number, active: 0 | 1 = 1) => ({
  entity: 'variants' as const,
  row: row(newId(), { product_id: productId, name: `De ${price}`, price, position: 0, active }),
})

describe('one record checked alone', () => {
  it('passes what the editor would save, with the hub’s 0/1 and the fields it does not edit', () => {
    const { records } = menu()
    for (const r of records)
      expect(menuRecordProblem(r.entity as 'taxes', r.row), r.entity).toBeNull()
  })

  it('refuses what the editor refuses: a negative price, an exempt tax with a rate, max < min', () => {
    const { records, ids } = menu()
    const product = records.find((r) => r.row.id === ids.product)?.row as RecordRow
    expect(menuRecordProblem('products', { ...product, price: -1 })).toMatch(/precio/)
    expect(menuRecordProblem('products', { ...product, name: '' })).toMatch(/nombre/)
    expect(menuRecordProblem('taxes', row(newId(), { name: 'X', type: 'exempt', rate: 800 }))).toBe(
      'Un impuesto exento no lleva tarifa',
    )
    expect(
      menuRecordProblem('modifier_groups', row(newId(), { name: 'X', minimum: 3, maximum: 2 })),
    ).toMatch(/máximo/)
    // A boolean that is neither 0 nor 1 is not a boolean.
    expect(menuRecordProblem('products', { ...product, favorite: 2 })).toMatch(/favorito/)
  })
})

describe('the merged menu', () => {
  it('is left alone when it already follows the rules', () => {
    const { records, ids } = menu()
    const set = new RecordSet([
      ...records,
      variant(ids.product, 30900),
      variant(ids.product, 129900),
    ])
    expect(reviewMenu(set)).toEqual({ fixes: [], problems: [] })
  })

  it('a product with the variants of two locations takes the cheapest active one’s price', () => {
    const { records, ids } = menu()
    const set = new RecordSet([
      ...records,
      variant(ids.product, 129900),
      variant(ids.product, 35900),
      // An archived variant does not count.
      variant(ids.product, 1000, 0),
    ])
    expect(reviewMenu(set).fixes).toEqual([
      expect.objectContaining({ entity: 'products', id: ids.product, fields: { price: 35900 } }),
    ])
  })

  it('the same group linked twice to a product: reported, not archived (a hub may have that link)', () => {
    const { records, ids } = menu()
    const first = newId()
    const second = newId()
    const link = (id: string) => ({
      entity: 'product_modifier_groups' as const,
      row: row(id, { product_id: ids.product, group_id: ids.group, position: 0 }),
    })
    const { fixes, problems } = reviewMenu(new RecordSet([...records, link(second), link(first)]))
    expect(fixes).toEqual([])
    expect(problems).toEqual([
      expect.objectContaining({
        entity: 'product_modifier_groups',
        id: [first, second].sort()[1],
      }),
    ])
  })

  it('reports, without fixing, an invalid record and one that points to an archived category', () => {
    const { records, ids } = menu()
    const set = new RecordSet(
      records.map((r) =>
        r.row.id === ids.category
          ? { ...r, row: { ...r.row, active: 0 } }
          : r.row.id === ids.tax
            ? { ...r, row: { ...r.row, type: 'exempt' } }
            : r,
      ),
    )
    const { fixes, problems } = reviewMenu(set)
    expect(fixes).toEqual([])
    expect(problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ entity: 'taxes', problem: 'Un impuesto exento no lleva tarifa' }),
        expect.objectContaining({
          entity: 'products',
          id: ids.product,
          problem: expect.stringMatching(/categoria/),
        }),
      ]),
    )
  })

  it('property: after the fixes, every product with active variants costs its cheapest one, and nothing else moves', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            price: fc.integer({ min: 0, max: 100_000_000 }),
            variants: fc.array(
              fc.record({ price: fc.integer({ min: 0, max: 100_000_000 }), active: fc.boolean() }),
              { maxLength: 4 },
            ),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        (products) => {
          const { records, ids } = menu()
          const base = records.filter((r) => r.entity !== 'products')
          const set = new RecordSet(base)
          const expected = new Map<string, number>()
          for (const p of products) {
            const id = newId()
            set.load(
              'products',
              row(id, {
                category_id: ids.category,
                name: 'P',
                description: null,
                price: p.price,
                tax_id: ids.tax,
                favorite: 0,
                photo: null,
              }),
            )
            const active = p.variants.filter((v) => v.active).map((v) => v.price)
            for (const v of p.variants) {
              const r = variant(id, v.price, v.active ? 1 : 0)
              set.load(r.entity, r.row)
            }
            expected.set(id, active.length > 0 ? Math.min(...active) : p.price)
          }
          const { fixes, problems } = reviewMenu(set)
          expect(problems).toEqual([])
          for (const f of fixes) {
            expect(f.entity).toBe('products')
            set.update('products', f.id, f.fields)
          }
          for (const [id, price] of expected) expect(set.get('products', id)?.price).toBe(price)
          // Reviewing again finds nothing: the fixes are final.
          expect(reviewMenu(set).fixes).toEqual([])
        },
      ),
      { numRuns: 200 },
    )
  })
})
