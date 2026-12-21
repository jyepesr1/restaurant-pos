import { describe, expect, it } from 'vitest'
import { type ItemEvent, mostOrdered } from './most-ordered'

// «Lo más pedido», the fold the hub and the devices share (pending from 1.3).

const added = (item: string, product: string, quantity = 1): ItemEvent => ({
  type: 'ItemAdded',
  data: { item_id: item, product_id: product, quantity },
})

describe('mostOrdered', () => {
  it('counts the units left on each line: changed, removed and voided', () => {
    const list = mostOrdered([
      added('i1', 'pizza', 2),
      added('i2', 'pasta', 1),
      { type: 'ItemChanged', data: { item_id: 'i2', quantity: 5 } },
      added('i3', 'vino', 9),
      { type: 'ItemRemoved', data: { item_id: 'i3' } },
      added('i4', 'tiramisu', 4),
      { type: 'ItemVoided', data: { item_id: 'i4', quantity: 3 } },
    ])
    expect(list).toEqual(['pasta', 'pizza', 'tiramisu'])
  })

  it('a split line keeps counting, and voiding the new line takes off only its units', () => {
    const list = mostOrdered([
      added('i1', 'pizza', 3),
      { type: 'ItemSplit', data: { item_id: 'i1', new_item_id: 'i2', quantity: 1 } },
      { type: 'ItemVoided', data: { item_id: 'i2', quantity: 1 } },
      added('i3', 'pasta', 1),
    ])
    expect(list).toEqual(['pizza', 'pasta'])
    expect(
      mostOrdered([
        added('i1', 'pizza', 3),
        { type: 'ItemSplit', data: { item_id: 'i1', new_item_id: 'i2', quantity: 2 } },
      ]),
    ).toEqual(['pizza'])
  })

  it('skips what the hub saved without applying, and odd data', () => {
    expect(
      mostOrdered([
        { ...added('i1', 'pizza', 5), unapplied: true },
        added('i2', 'pasta'),
        { type: 'ItemAdded', data: null },
        { type: 'ItemVoided', data: { item_id: 'nadie', quantity: 1 } },
      ]),
    ).toEqual(['pasta'])
  })

  it('on a tie, the product ordered first goes first (the same list on every node)', () => {
    expect(mostOrdered([added('1', 'b'), added('2', 'a'), added('3', 'c')])).toEqual([
      'b',
      'a',
      'c',
    ])
    expect(mostOrdered([added('1', 'c'), added('2', 'b'), added('3', 'a')], 2)).toEqual(['c', 'b'])
  })
})
