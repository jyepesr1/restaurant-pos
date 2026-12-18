import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { type Device, type PrintingSetup, setupPrinting } from './printing-setup'

// Closing of phase 1: moving one unit of a line of several (`ItemSplit` and then `ItemsMoved` of
// the new line) announces the move with the ticket the dish went out on; and a station that only
// has dishes brought from another table gets the «NOTA NUEVA» of this order.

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
      modifiers: i.modifiers.map((m) => ({
        modifier_id: m.modifierId,
        name: m.name,
        extra_price: m.extraPrice,
      })),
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

describe('moving one unit of several', () => {
  it('splits the line and the kitchen gets «CAMBIO DE MESA» for that unit, with its ticket number', async () => {
    const t = setupPrinting()
    const kitchen = t.newPrinter('Cocina', [t.kitchen])
    const ana = t.device('waiter')
    const { order, items } = t.orderWith(
      ana,
      [{ name: 'Tagliata', station: t.kitchen, quantity: 3 }],
      t.table('5'),
    )
    t.send(ana, order, items)
    const line = items[0]?.id as string
    const unit = newId()
    expect(
      ana.submit(order, 'ItemSplit', { item_id: line, new_item_id: unit, quantity: 1 }).status,
    ).toBe('confirmed')
    // Splitting prints nothing: the kitchen sees the same three.
    expect(t.jobs()).toHaveLength(1)
    const target = newId()
    ana.submit(target, 'OrderOpened', { channel: 'dine_in', table_id: t.table('8'), guests: 1 })
    expect(move(t, ana, order, target, [unit]).status).toBe('confirmed')
    const moves = jobsOfType(t, 'move')
    expect(moves).toHaveLength(1)
    expect(t.content(moves[0])).toMatchObject({ target: 'Mesa 8', before: 'Mesa 5', number: 1 })
    expect(t.content(moves[0]).items).toMatchObject([{ name: 'Tagliata', quantity: 1 }])
    expect(t.hub.order(order)?.items[line]?.quantity).toBe(2)
    expect(t.hub.order(target)?.items[unit]?.quantity).toBe(1)
    await t.queue.runOnce()
    expect(kitchen.paper.texts().at(-1)).toContain('Antes: Mesa 5')
  })

  it('reprinting the ticket in the source order still lists the split unit while it is there', () => {
    const t = setupPrinting()
    t.newPrinter('Cocina', [t.kitchen])
    const ana = t.device('waiter')
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen, quantity: 3 },
    ])
    const { tickets } = t.send(ana, order, items)
    const unit = newId()
    ana.submit(order, 'ItemSplit', { item_id: items[0]?.id, new_item_id: unit, quantity: 1 })
    ana.submit(order, 'TicketReprinted', { ticket_id: tickets[0]?.ticket_id })
    const reprint = jobsOfType(t, 'reprint')
    expect(t.content(reprint[0]).items.map((i: { quantity: number }) => i.quantity)).toEqual([2, 1])
  })
})

describe('«NOTA NUEVA» at a station that only has dishes brought from another table', () => {
  it('the bar, with only a drink moved from table 5, gets the new note of table 8', async () => {
    const t = setupPrinting()
    const kitchen = t.newPrinter('Cocina', [t.kitchen])
    const bar = t.newPrinter('Barra', [t.bar])
    const ana = t.device('waiter')
    const five = t.orderWith(ana, [{ name: 'Aperol Spritz', station: t.bar }], t.table('5'))
    t.send(ana, five.order, five.items)
    const eight = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }], t.table('8'))
    t.send(ana, eight.order, eight.items)
    expect(move(t, ana, five.order, eight.order, [five.items[0]?.id as string]).status).toBe(
      'confirmed',
    )
    await t.queue.runOnce()
    ana.submit(eight.order, 'OrderNoteChanged', { notes: 'alérgico al maní' })
    ana.submit(eight.order, 'ChangesSent', { item_ids: [], order_note: true })
    const notes = jobsOfType(t, 'note').map((j) => t.content(j).station)
    expect(notes.sort()).toEqual(['Barra', 'Cocina'])
    await t.queue.runOnce()
    expect(bar.paper.texts().at(-1)).toContain('NOTA NUEVA')
    expect(kitchen.paper.texts().at(-1)).toContain('NOTA NUEVA')
  })
})
