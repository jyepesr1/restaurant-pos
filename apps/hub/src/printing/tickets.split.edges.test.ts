import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { type Device, type PrintingSetup, setupPrinting } from './printing-setup'

// Edges of the split lines and of the «NOTA NUEVA» at stations that only have brought dishes
// (closing of phase 1): a split of a split, a void of the split unit, and who does not get the note.

const jobsOfType = (t: PrintingSetup, type: string) =>
  t.jobs().filter((f) => t.content(f).type === type)

function movedFrom(t: PrintingSetup, order: string, itemId: string) {
  const i = t.hub.order(order)?.items[itemId]
  if (!i) throw new Error('no item')
  return {
    item: {
      item_id: i.id,
      product_id: i.productId,
      variant_id: i.variantId,
      name: i.name,
      unit_price: i.unitPrice,
      tax_type: i.taxType,
      rate: i.rate,
      quantity: i.quantity,
      guest: i.guest,
      course: i.course,
      modifiers: [],
      notes: i.notes,
    },
    status: i.status,
    voided_quantity: i.voidedQuantity,
    added_by: i.addedBy,
  }
}
const move = (t: PrintingSetup, e: Device, source: string, target: string, ids: string[]) =>
  e.submit(
    source,
    'ItemsMoved',
    { target_order_id: target, items: ids.map((id) => movedFrom(t, source, id)) },
    { related: [target] },
  )

describe('a split of a split', () => {
  it('the unit split from a unit split from the line still goes with the first ticket, with its number', async () => {
    const t = setupPrinting()
    const kitchen = t.newPrinter('Cocina', [t.kitchen])
    const ana = t.device('waiter')
    const { order, items } = t.orderWith(
      ana,
      [{ name: 'Tagliata', station: t.kitchen, quantity: 5 }],
      t.table('5'),
    )
    const sent = t.send(ana, order, items)
    expect(sent.status).toBe('confirmed')
    const line = items[0]?.id as string
    const first = newId()
    const second = newId()
    expect(
      ana.submit(order, 'ItemSplit', { item_id: line, new_item_id: first, quantity: 3 }).status,
    ).toBe('confirmed')
    expect(
      ana.submit(order, 'ItemSplit', { item_id: first, new_item_id: second, quantity: 1 }).status,
    ).toBe('confirmed')
    const target = newId()
    ana.submit(target, 'OrderOpened', { channel: 'dine_in', table_id: t.table('8'), guests: 1 })
    expect(move(t, ana, order, target, [second]).status).toBe('confirmed')
    const moves = jobsOfType(t, 'move')
    expect(moves).toHaveLength(1)
    expect(t.content(moves[0])).toMatchObject({ target: 'Mesa 8', before: 'Mesa 5', number: 1 })
    expect(t.content(moves[0]).items).toMatchObject([{ name: 'Tagliata', quantity: 1 }])
    await t.queue.runOnce()
    expect(kitchen.paper.texts().at(-1)).toContain('Antes: Mesa 5')
  })

  it('reprinting the ticket lists every piece split off it, at any depth', () => {
    const t = setupPrinting()
    t.newPrinter('Cocina', [t.kitchen])
    const ana = t.device('waiter')
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen, quantity: 6 },
    ])
    const { tickets } = t.send(ana, order, items)
    const a = newId()
    const b = newId()
    ana.submit(order, 'ItemSplit', { item_id: items[0]?.id, new_item_id: a, quantity: 3 })
    ana.submit(order, 'ItemSplit', { item_id: a, new_item_id: b, quantity: 1 })
    ana.submit(order, 'TicketReprinted', { ticket_id: tickets[0]?.ticket_id })
    const quantities = t
      .content(jobsOfType(t, 'reprint')[0])
      .items.map((i: { quantity: number }) => i.quantity)
      .sort()
    expect(quantities).toEqual([1, 2, 3])
  })

  it('splitting never prints anything by itself, even on a sent line', () => {
    const t = setupPrinting()
    t.newPrinter('Cocina', [t.kitchen])
    const ana = t.device('waiter')
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen, quantity: 2 },
    ])
    t.send(ana, order, items)
    const before = t.jobs().length
    ana.submit(order, 'ItemSplit', { item_id: items[0]?.id, new_item_id: newId(), quantity: 1 })
    expect(t.jobs()).toHaveLength(before)
  })
})

describe('«NOTA NUEVA» only to whoever has a dish in the kitchen', () => {
  function twoTables() {
    const t = setupPrinting()
    const kitchen = t.newPrinter('Cocina', [t.kitchen])
    const bar = t.newPrinter('Barra', [t.bar])
    const ana = t.device('waiter')
    const five = t.orderWith(ana, [{ name: 'Aperol Spritz', station: t.bar }], t.table('5'))
    t.send(ana, five.order, five.items)
    const eight = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }], t.table('8'))
    t.send(ana, eight.order, eight.items)
    return { t, kitchen, bar, ana, five, eight }
  }
  const noteTo = (t: PrintingSetup) => jobsOfType(t, 'note').map((j) => t.content(j).station)

  it('the brought drink was already served: the bar gets no note, the kitchen does', async () => {
    const { t, ana, five, eight } = twoTables()
    const drink = five.items[0]?.id as string
    expect(ana.submit(five.order, 'ItemReady', { item_ids: [drink] }).status).toBe('confirmed')
    expect(ana.submit(five.order, 'ItemServed', { item_ids: [drink] }).status).toBe('confirmed')
    expect(move(t, ana, five.order, eight.order, [drink]).status).toBe('confirmed')
    ana.submit(eight.order, 'OrderNoteChanged', { notes: 'sin gluten' })
    ana.submit(eight.order, 'ChangesSent', { item_ids: [], order_note: true })
    expect(noteTo(t)).toEqual(['Cocina'])
  })

  it('the note was already sent after the move: a second «Enviar» with nothing new is not repeated to the bar', async () => {
    const { t, ana, five, eight } = twoTables()
    expect(move(t, ana, five.order, eight.order, [five.items[0]?.id as string]).status).toBe(
      'confirmed',
    )
    ana.submit(eight.order, 'OrderNoteChanged', { notes: 'sin gluten' })
    ana.submit(eight.order, 'ChangesSent', { item_ids: [], order_note: true })
    const once = noteTo(t).sort()
    expect(once).toEqual(['Barra', 'Cocina'])
    // The same note is not pending any more: a second send is refused or prints nothing new.
    ana.submit(eight.order, 'ChangesSent', { item_ids: [], order_note: true })
    expect(noteTo(t).sort()).toEqual(once)
  })

  it('a note on an order whose only dish came from another table, with no dish of its own', async () => {
    const t = setupPrinting()
    t.newPrinter('Barra', [t.bar])
    const ana = t.device('waiter')
    const five = t.orderWith(ana, [{ name: 'Aperol Spritz', station: t.bar }], t.table('5'))
    t.send(ana, five.order, five.items)
    const eight = t.open(ana, t.table('8'))
    expect(move(t, ana, five.order, eight, [five.items[0]?.id as string]).status).toBe('confirmed')
    ana.submit(eight, 'OrderNoteChanged', { notes: 'cumpleaños' })
    ana.submit(eight, 'ChangesSent', { item_ids: [], order_note: true })
    expect(noteTo(t)).toEqual(['Barra'])
  })
})
