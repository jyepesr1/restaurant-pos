import { newId } from '@pos/core'
import type { LocalEvent } from '@pos/sync'
import { describe, expect, it } from 'vitest'
import { openOrders, tableMarks } from './projection'
import { inOrder, itemData, local, opening } from './testing'
import { kitchenTickets } from './tickets'

// Closing of phase 1: a line split to move one unit of several stays on its ticket; a change
// waiting for «Enviar» does not reach the kitchen screen before it is sent; and the dirty and
// reserved tables.

const KITCHEN = newId()
const idOf = (l: LocalEvent) => (l.event.data as { item_id: string }).item_id
const sent = (p: string, ids: string[]) =>
  local('ItemsSent', p, { tickets: [{ ticket_id: newId(), station_id: KITCHEN, item_ids: ids }] })

describe('kitchen tickets and split lines', () => {
  it('the unit moved to another table keeps showing on the same ticket, with its new table', () => {
    const [a, b] = [newId(), newId()]
    const add = local('ItemAdded', a, itemData({ name: 'Tagliata', quantity: 3 }))
    const unit = newId()
    const locals = inOrder([
      local('OrderOpened', a, opening),
      local('OrderOpened', b, opening),
      add,
      sent(a, [idOf(add)]),
      local('ItemSplit', a, { item_id: idOf(add), new_item_id: unit, quantity: 1 }),
    ])
    const split = kitchenTickets(locals, openOrders(locals))
    expect(split).toHaveLength(1)
    expect(split[0]?.items.map((i) => i.quantity)).toEqual([2, 1])
    const item = openOrders(locals).find((o) => o.status.id === a)?.status.items[unit]
    if (!item) throw new Error('no unit')
    const moved = inOrder([
      ...locals,
      local(
        'ItemsMoved',
        a,
        {
          target_order_id: b,
          items: [
            {
              item: {
                item_id: unit,
                product_id: item.productId,
                variant_id: null,
                name: item.name,
                unit_price: item.unitPrice,
                tax_type: item.taxType,
                rate: item.rate,
                quantity: 1,
                guest: null,
                course: null,
                modifiers: [],
                notes: null,
              },
              status: 'sent',
              voided_quantity: 0,
              added_by: item.addedBy,
            },
          ],
        },
        'confirmed',
        { related: [b] },
      ),
    ])
    const r = kitchenTickets(moved, openOrders(moved))
    expect(r.map((c) => [c.order.status.id, c.items.map((i) => i.quantity)])).toEqual([
      [a, [2]],
      [b, [1]],
    ])
  })
})

describe('a line split before it was sent (review, closing of phase 1)', () => {
  it('goes on its own ticket only, not also on the ticket of the line it came from', () => {
    const p = newId()
    const add = local('ItemAdded', p, itemData({ name: 'Tagliata', quantity: 3 }))
    const unit = newId()
    const locals = inOrder([
      local('OrderOpened', p, opening),
      add,
      local('ItemSplit', p, { item_id: idOf(add), new_item_id: unit, quantity: 1 }),
      sent(p, [idOf(add)]),
      sent(p, [unit]),
    ])
    const r = kitchenTickets(locals, openOrders(locals))
    expect(r.map((c) => c.items.map((i) => i.quantity))).toEqual([[2], [1]])
  })
})

describe('a change waiting for «Enviar»', () => {
  it('a dish moved with a new note shows the note the move ticket printed', () => {
    const [a, b] = [newId(), newId()]
    const add = local('ItemAdded', a, itemData({ name: 'Limonada', notes: 'con hielo' }))
    const sentAdd = [local('OrderOpened', a, opening), local('OrderOpened', b, opening), add]
    const base = inOrder([...sentAdd, sent(a, [idOf(add)])])
    const item = openOrders(base).find((o) => o.status.id === a)?.status.items[idOf(add)]
    if (!item) throw new Error('no item')
    const move = local(
      'ItemsMoved',
      a,
      {
        target_order_id: b,
        items: [
          {
            item: {
              item_id: idOf(add),
              product_id: item.productId,
              variant_id: null,
              name: item.name,
              unit_price: item.unitPrice,
              tax_type: item.taxType,
              rate: item.rate,
              quantity: 1,
              guest: null,
              course: null,
              modifiers: [],
              notes: 'sin hielo',
            },
            status: 'sent',
            voided_quantity: 0,
            added_by: item.addedBy,
          },
        ],
      },
      'confirmed',
      { related: [b] },
    )
    const moved = inOrder([...sentAdd, sent(a, [idOf(add)]), move])
    expect(kitchenTickets(moved, openOrders(moved))[0]?.items[0]?.notes).toBe('sin hielo')
  })

  it('the kitchen screen shows the note as it went out until it is sent', () => {
    const p = newId()
    const add = local('ItemAdded', p, itemData({ name: 'Limonada', notes: 'con hielo' }))
    const before = [local('OrderOpened', p, opening), add, sent(p, [idOf(add)])]
    const change = local('ItemModifiedAfterSend', p, {
      item_id: idOf(add),
      ticket_id: newId(),
      notes: 'sin hielo',
    })
    const waiting = inOrder([...before, change])
    expect(kitchenTickets(waiting, openOrders(waiting))[0]?.items[0]?.notes).toBe('con hielo')
    const out = inOrder([
      ...before,
      change,
      local('ChangesSent', p, { item_ids: [idOf(add)], order_note: false }),
    ])
    expect(kitchenTickets(out, openOrders(out))[0]?.items[0]?.notes).toBe('sin hielo')
  })
})

describe('tableMarks', () => {
  const table = newId()
  const ev = (type: 'TableMarkedDirty' | 'TableCleaned' | 'TableReservationCanceled') =>
    local(type as never, table, { table_id: table } as never, 'confirmed', {
      aggregate_type: 'table',
    } as never)

  it('the last event decides; opening an order on the table takes the mark off', () => {
    const reserve = local(
      'TableReserved' as never,
      table,
      { table_id: table, note: 'Ana 8 p. m.' } as never,
      'confirmed',
      { aggregate_type: 'table' } as never,
    )
    expect(tableMarks(inOrder([ev('TableMarkedDirty')])).get(table)).toEqual({ kind: 'dirty' })
    expect(tableMarks(inOrder([ev('TableMarkedDirty'), ev('TableCleaned')])).has(table)).toBe(false)
    expect(tableMarks(inOrder([reserve])).get(table)).toEqual({
      kind: 'reserved',
      note: 'Ana 8 p. m.',
    })
    // Cleaning does not take off a reservation.
    expect(tableMarks(inOrder([reserve, ev('TableCleaned')])).get(table)?.kind).toBe('reserved')
    expect(tableMarks(inOrder([reserve, ev('TableReservationCanceled')])).has(table)).toBe(false)
    const open = local('OrderOpened', newId(), { ...opening, table_id: table })
    expect(tableMarks(inOrder([reserve, open])).has(table)).toBe(false)
  })

  it('a move the hub saved without applying it (unapplied) does not take a reservation off', () => {
    const reserve = local(
      'TableReserved' as never,
      table,
      { table_id: table, note: null } as never,
      'confirmed',
      { aggregate_type: 'table' } as never,
    )
    const move = local('OrderMovedTable', newId(), { target_table_id: table })
    const stale = { ...move, event: { ...move.event, unapplied: true } } as LocalEvent
    expect(tableMarks(inOrder([reserve, stale])).get(table)?.kind).toBe('reserved')
    expect(tableMarks(inOrder([reserve, move])).has(table)).toBe(false)
  })

  it('a pending one goes after every confirmed one', () => {
    const pending = local('TableCleaned' as never, table, { table_id: table } as never, 'pending', {
      aggregate_type: 'table',
    } as never)
    expect(tableMarks(inOrder([pending, ev('TableMarkedDirty')])).has(table)).toBe(false)
  })
})
