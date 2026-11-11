import { joinOrderNotes, newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { type Device, type PrintingSetup, setupPrinting } from './printing-setup'

// Joining two checks (owner, 10-nov-2026) and the paper around it: what is still in the print
// queue when the join happens, what a joined dish does later (change, void, a new send), and a
// source with a note that already went out to the kitchen.

function copiesOf(t: PrintingSetup, order: string) {
  const status = t.hub.order(order)
  return Object.values(status?.items ?? {})
    .filter((i) => i.status !== 'voided')
    .map((i) => ({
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
    }))
}

function join(t: PrintingSetup, e: Device, target: string, source: string) {
  return e.submit(
    target,
    'OrdersMerged',
    {
      source_order_id: source,
      items: copiesOf(t, source),
      order_note: joinOrderNotes(
        t.hub.order(target)?.notes ?? null,
        t.hub.order(source)?.notes ?? null,
        'Mesa 5',
      ),
    },
    { related: [source] },
  )
}

function twoTables() {
  const t = setupPrinting()
  const kitchen = t.newPrinter('Cocina', [t.kitchen])
  const bar = t.newPrinter('Barra', [t.bar])
  const ana = t.device('waiter')
  const three = t.table('3')
  const five = t.table('5')
  const target = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }], three)
  t.send(ana, target.order, target.items)
  const source = t.orderWith(
    ana,
    [
      { name: 'Risotto', station: t.kitchen },
      { name: 'Aperol Spritz', station: t.bar },
    ],
    five,
  )
  t.send(ana, source.order, source.items)
  return { t, kitchen, bar, ana, three, five, target, source }
}

describe('the print queue around a join', () => {
  it('tickets still waiting to print when the join happens print once, and nothing new is made', async () => {
    const { t, kitchen, bar, ana, target, source } = twoTables()
    // Nothing has printed yet: the three tickets are in the queue.
    expect(t.pendingList()).toBe(3)
    expect(join(t, ana, target.order, source.order).status).toBe('confirmed')
    expect(t.jobs()).toHaveLength(3)
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(2)
    expect(bar.paper.received).toHaveLength(1)
    expect(t.saveFailures).toEqual([])
    // Running again prints nothing else.
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(2)
  })

  it('a join rejected by the hub prints nothing either', async () => {
    const { t, kitchen, ana, target, source } = twoTables()
    await t.queue.runOnce()
    // The source has a note waiting for «Enviar»: the hub refuses the join.
    ana.submit(source.order, 'OrderNoteChanged', { notes: 'sin sal' })
    const before = t.jobs().length
    expect(join(t, ana, target.order, source.order).status).toBe('rejected')
    expect(t.jobs()).toHaveLength(before)
    expect(kitchen.paper.received).toHaveLength(2)
  })
})

describe('a joined dish later', () => {
  it('a note on it, once «Enviar» is tapped, goes as «CAMBIO» to its own station on the new table', async () => {
    const { t, kitchen, bar, ana, target, source } = twoTables()
    await t.queue.runOnce()
    expect(join(t, ana, target.order, source.order).status).toBe('confirmed')
    const spritz = source.items[1]
    const modified = ana.submit(target.order, 'ItemModifiedAfterSend', {
      item_id: spritz?.id,
      ticket_id: newId(),
      notes: 'sin hielo',
    })
    expect(modified.status).toBe('confirmed')
    const before = bar.paper.received.length
    const sent = ana.submit(target.order, 'ChangesSent', {
      item_ids: [spritz?.id],
      order_note: false,
    })
    expect(sent.status).toBe('confirmed')
    await t.queue.runOnce()
    expect(bar.paper.received.length).toBe(before + 1)
    const change = bar.paper.texts().at(-1) ?? ''
    expect(change).toContain('CAMBIO')
    expect(change).toContain('Mesa 3')
    expect(change).toContain('SIN HIELO')
    // The kitchen had no changes: it gets nothing.
    expect(kitchen.paper.received).toHaveLength(2)
  })

  it('a dish still unsent on the source goes out with the next «Enviar» of the joined check, on the new table', async () => {
    const { t, kitchen, ana, target, source } = twoTables()
    const dessert = t.add(ana, source.order, { name: 'Tiramisú', station: t.kitchen })
    await t.queue.runOnce()
    expect(join(t, ana, target.order, source.order).status).toBe('confirmed')
    expect(t.hub.order(target.order)?.items[dessert.id]?.status).toBe('pending')
    t.send(ana, target.order, [dessert])
    await t.queue.runOnce()
    const last = kitchen.paper.texts().at(-1) ?? ''
    expect(last).toContain('Tiramisú')
    expect(last).toContain('Mesa 3')
    expect(last).not.toContain('Mesa 5')
  })

  it('the note of the source, already in the kitchen, is not printed again by the join; the next ticket carries it', async () => {
    const { t, kitchen, ana, target, source } = twoTables()
    ana.submit(source.order, 'OrderNoteChanged', { notes: 'alérgico al maní' })
    ana.submit(source.order, 'ChangesSent', { item_ids: [], order_note: true })
    await t.queue.runOnce()
    const printed = kitchen.paper.received.length
    expect(join(t, ana, target.order, source.order).status).toBe('confirmed')
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(printed)
    const more = t.add(ana, target.order, { name: 'Tiramisú', station: t.kitchen })
    t.send(ana, target.order, [more])
    await t.queue.runOnce()
    expect(kitchen.paper.texts().at(-1)).toContain('NOTA DEL PEDIDO: MESA 5: ALÉRGICO AL MANÍ')
  })

  it('voiding a dish of the canceled source after the join is rejected: it is no longer there', () => {
    const { t, ana, source } = twoTables()
    const register = t.device('admin', 'register')
    const target = t.orderWith(ana, [], t.table('9')).order
    expect(join(t, ana, target, source.order).status).toBe('confirmed')
    const r = register.submit(source.order, 'ItemVoided', {
      item_id: source.items[0]?.id,
      quantity: 1,
      already_prepared: false,
      ticket_id: null,
    })
    expect(r.status).toBe('rejected')
  })
})

describe('«Enviar y juntar»: what the changes of the other table print', () => {
  it('only the note of the order waiting: it goes out as «NOTA NUEVA» of table 5 at each station, and the join adds no paper', async () => {
    const { t, kitchen, bar, ana, target, source } = twoTables()
    await t.queue.runOnce()
    const printed = { kitchen: kitchen.paper.received.length, bar: bar.paper.received.length }
    ana.submit(source.order, 'OrderNoteChanged', { notes: 'alérgico al maní' })
    expect(ana.submit(source.order, 'ChangesSent', { item_ids: [], order_note: true }).status).toBe(
      'confirmed',
    )
    await t.queue.runOnce()
    // One ticket for each station that has something of table 5 in the kitchen.
    expect(kitchen.paper.received).toHaveLength(printed.kitchen + 1)
    expect(bar.paper.received).toHaveLength(printed.bar + 1)
    for (const paper of [kitchen.paper.texts().at(-1) ?? '', bar.paper.texts().at(-1) ?? '']) {
      expect(paper).toContain('Mesa 5')
      expect(paper).toContain('ALÉRGICO AL MANÍ')
    }
    const jobs = t.jobs().length
    expect(join(t, ana, target.order, source.order).status).toBe('confirmed')
    await t.queue.runOnce()
    expect(t.jobs()).toHaveLength(jobs)
    expect(t.hub.order(target.order)?.notes).toBe('Mesa 5: alérgico al maní')
    expect(t.hub.order(target.order)?.unsentNote).toBe(false)
  })

  it('a dish never sent plus a change: only the change goes out as «CAMBIO» of table 5; the dish arrives pending and prints on table 3 later', async () => {
    const { t, kitchen, bar, ana, target, source } = twoTables()
    const dessert = t.add(ana, source.order, { name: 'Tiramisú', station: t.kitchen })
    await t.queue.runOnce()
    const spritz = source.items[1]
    expect(
      ana.submit(source.order, 'ItemModifiedAfterSend', {
        item_id: spritz?.id,
        ticket_id: newId(),
        notes: 'sin hielo',
      }).status,
    ).toBe('confirmed')
    const barBefore = bar.paper.received.length
    const kitchenBefore = kitchen.paper.received.length
    // «Enviar» takes only what the kitchen already has: the dessert is not in the list.
    expect(
      ana.submit(source.order, 'ChangesSent', { item_ids: [spritz?.id], order_note: false }).status,
    ).toBe('confirmed')
    await t.queue.runOnce()
    expect(bar.paper.received).toHaveLength(barBefore + 1)
    expect(bar.paper.texts().at(-1)).toContain('Mesa 5')
    expect(kitchen.paper.received).toHaveLength(kitchenBefore)
    expect(t.hub.order(source.order)?.items[dessert.id]?.status).toBe('pending')

    const jobs = t.jobs().length
    expect(join(t, ana, target.order, source.order).status).toBe('confirmed')
    expect(t.jobs()).toHaveLength(jobs)
    const joined = t.hub.order(target.order)
    expect(joined?.items[dessert.id]?.status).toBe('pending')
    expect(joined?.items[spritz?.id ?? '']?.notes).toBe('sin hielo')
    expect(joined?.unsentChanges).toEqual([])

    t.send(ana, target.order, [dessert])
    await t.queue.runOnce()
    const last = kitchen.paper.texts().at(-1) ?? ''
    expect(last).toContain('Tiramisú')
    expect(last).toContain('Mesa 3')
  })

  it('another phone already sent those changes: the second «Enviar» is rejected without paper, and the join goes through', async () => {
    const { t, bar, ana, target, source } = twoTables()
    const luis = t.device('waiter')
    const spritz = source.items[1]
    await t.queue.runOnce()
    ana.submit(source.order, 'ItemModifiedAfterSend', {
      item_id: spritz?.id,
      ticket_id: newId(),
      notes: 'sin hielo',
    })
    const send = (d: Device) =>
      d.submit(source.order, 'ChangesSent', { item_ids: [spritz?.id], order_note: false })
    expect(send(luis).status).toBe('confirmed')
    const jobs = t.jobs().length
    expect(send(ana).result).toMatchObject({ status: 'rejected', reason: 'nothing_to_send' })
    expect(t.jobs()).toHaveLength(jobs)
    await t.queue.runOnce()
    expect(bar.paper.texts().filter((p) => p.includes('SIN HIELO'))).toHaveLength(1)
    expect(join(t, ana, target.order, source.order).status).toBe('confirmed')
    expect(t.hub.order(source.order)?.status).toBe('canceled')
  })
})
