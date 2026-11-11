import { newId, type OrderEvent } from '@pos/core'
import { HubSync } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import { describe, expect, it } from 'vitest'
import { type Device, type PrintingSetup, setupPrinting } from './printing-setup'
import { jobsForEvent } from './tickets'

// «Enviar» with the changes made after the first send (`ChangesSent`, owner 10-nov-2026), on the
// hub: several devices, dishes that moved tables, voids, a note that changes again and again, an
// order already closed, a phone that was offline, and the hub going down. The basic cases are in
// `order-note.test.ts` and `tickets.events.test.ts`.

function setup() {
  const t = setupPrinting()
  const kitchen = t.newPrinter('Cocina', [t.kitchen])
  const bar = t.newPrinter('Barra', [t.bar])
  return { t, kitchen, bar, ana: t.device('waiter'), luis: t.device('waiter') }
}

const modify = (device: Device, order: string, itemId: string | undefined, notes: string | null) =>
  device.submit(order, 'ItemModifiedAfterSend', { item_id: itemId, ticket_id: newId(), notes })
const note = (device: Device, order: string, notes: string | null) =>
  device.submit(order, 'OrderNoteChanged', { notes })
const enviar = (
  device: Device,
  order: string,
  itemIds: (string | undefined)[],
  orderNote = false,
  extras: Record<string, unknown> = {},
) => device.submit(order, 'ChangesSent', { item_ids: itemIds, order_note: orderNote }, extras)
const voidAll = (register: Device, order: string, itemId: string | undefined, quantity = 1) =>
  register.submit(order, 'ItemVoided', {
    item_id: itemId,
    quantity,
    already_prepared: false,
    ticket_id: null,
  })

const ofType = (t: PrintingSetup, type: string) =>
  t.jobs().filter((j) => t.content(j).type === type)

/** The moved item as the device sends it, taken from the real order. */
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
const moveItems = (t: PrintingSetup, e: Device, source: string, target: string, ids: string[]) =>
  e.submit(
    source,
    'ItemsMoved',
    { target_order_id: target, items: ids.map((id) => movedFrom(t, source, id)) },
    { related: [target] },
  )

describe('two devices sending the same changes', () => {
  it('the second «Enviar» of the same dishes is rejected and prints nothing', async () => {
    const { t, kitchen, ana, luis } = setup()
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Risotto', station: t.kitchen },
    ])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    modify(luis, order, items[1]?.id, 'bien caliente')
    const ids = items.map((i) => i.id)
    // Both phones saw the same waiting changes and tapped at the same time (stale base).
    expect(enviar(ana, order, ids, false, { base_sequence: 0 }).status).toBe('confirmed')
    const second = enviar(luis, order, ids, false, { base_sequence: 0 })
    expect(second.status).toBe('rejected')
    expect(second.result).toMatchObject({ reason: expect.stringContaining('nothing_to_send') })
    await t.queue.runOnce()
    const texts = kitchen.paper.texts()
    expect(texts).toHaveLength(2)
    expect(texts[1]).toContain('SIN SAL')
    expect(texts[1]).toContain('BIEN CALIENTE')
    expect(t.saveFailures).toEqual([])
  })

  it('when the lists only overlap, the second ticket carries only what was not out yet', async () => {
    const { t, kitchen, ana, luis } = setup()
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Risotto', station: t.kitchen },
    ])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    modify(ana, order, items[1]?.id, 'bien caliente')
    expect(enviar(ana, order, [items[0]?.id]).status).toBe('confirmed')
    expect(enviar(luis, order, [items[0]?.id, items[1]?.id]).status).toBe('confirmed')
    await t.queue.runOnce()
    const texts = kitchen.paper.texts()
    expect(texts).toHaveLength(3)
    expect(texts[1]).toContain('Tagliata')
    expect(texts[1]).not.toContain('Risotto')
    // The Tagliata is not repeated in the second one.
    expect(texts[2]).toContain('Risotto')
    expect(texts[2]).not.toContain('Tagliata')
  })

  it('the same event id from two paths (phone retry and a second hub message) prints once', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    const same = { id: newId() }
    for (let i = 0; i < 3; i++) {
      const r = enviar(ana, order, [items[0]?.id], false, same)
      expect(r.status).toBe('confirmed')
    }
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(2)
    expect(
      t.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'ChangesSent'").get(),
    ).toEqual({ n: 1 })
  })

  it('a change written on one phone and sent from another still goes out once, with the new text', async () => {
    const { t, kitchen, ana, luis } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    modify(luis, order, items[0]?.id, 'sin sal y poco cocida')
    expect(enviar(luis, order, [items[0]?.id]).status).toBe('confirmed')
    expect(enviar(ana, order, [items[0]?.id]).status).toBe('rejected')
    await t.queue.runOnce()
    expect(kitchen.paper.texts()).toHaveLength(2)
    expect(kitchen.paper.texts()[1]).toContain('NOTA: SIN SAL Y POCO COCIDA')
  })
})

describe('a dish that moved to another table', () => {
  it('changed in its new order, the «CAMBIO» goes out with the ticket it first went with (global lookup)', async () => {
    const { t, kitchen, ana } = setup()
    const here = t.table('5')
    const there = t.table('9')
    const { order, items } = t.orderWith(
      ana,
      [
        { name: 'Tagliata', station: t.kitchen },
        { name: 'Risotto', station: t.kitchen },
      ],
      here,
    )
    t.send(ana, order, items)
    const target = t.open(ana, there)
    expect(moveItems(t, ana, order, target, [items[0]?.id as string]).status).toBe('confirmed')
    expect(modify(ana, target, items[0]?.id, 'sin sal').status).toBe('confirmed')
    expect(enviar(ana, target, [items[0]?.id]).status).toBe('confirmed')
    await t.queue.runOnce()
    const change = ofType(t, 'modification')
    expect(change).toHaveLength(1)
    // The ticket of the dish's first send: number 1 of the kitchen; and the table is the new one.
    expect(t.content(change[0])).toMatchObject({ number: 1, target: 'Mesa 9', station: 'Cocina' })
    const text = kitchen.paper.texts().at(-1) as string
    expect(text).toContain('CAMBIO')
    expect(text).toContain('Tagliata')
    expect(text).not.toContain('Risotto')
    expect(t.saveFailures).toEqual([])
  })

  it('a change waiting when it moves goes on the move ticket as it is now, and nothing waits after', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(
      ana,
      [{ name: 'Tagliata', station: t.kitchen }],
      t.table('5'),
    )
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    const target = t.open(ana, t.table('9'))
    moveItems(t, ana, order, target, [items[0]?.id as string])
    expect(t.hub.order(order)?.unsentChanges).toEqual([])
    expect(t.hub.order(target)?.unsentChanges).toEqual([])
    // The dish is no longer in the source: sending it from there is rejected, nothing extra prints.
    expect(enviar(ana, order, [items[0]?.id]).status).toBe('rejected')
    await t.queue.runOnce()
    const texts = kitchen.paper.texts()
    expect(texts).toHaveLength(2)
    expect(texts[1]).toContain('CAMBIO DE MESA')
    expect(texts[1]).toContain('NOTA: SIN SAL')
    expect(ofType(t, 'modification')).toHaveLength(0)
  })

  it('moved from an order of another table and changed twice, it is still one ticket', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(
      ana,
      [{ name: 'Tagliata', station: t.kitchen }],
      t.table('5'),
    )
    t.send(ana, order, items)
    const target = t.open(ana, t.table('9'))
    moveItems(t, ana, order, target, [items[0]?.id as string])
    modify(ana, target, items[0]?.id, 'uno')
    modify(ana, target, items[0]?.id, 'dos')
    enviar(ana, target, [items[0]?.id])
    await t.queue.runOnce()
    const texts = kitchen.paper.texts()
    expect(texts).toHaveLength(3)
    expect(texts[2]).toContain('NOTA: DOS')
    expect(texts[2]).not.toContain('NOTA: UNO')
  })
})

describe('a change and then a total void before «Enviar»', () => {
  it('prints the void at once and then nothing for the voided dish', async () => {
    const { t, kitchen, ana } = setup()
    const register = t.device('admin', 'register')
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Risotto', station: t.kitchen },
    ])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    modify(ana, order, items[1]?.id, 'bien caliente')
    expect(voidAll(register, order, items[0]?.id).status).toBe('confirmed')
    // The app's list may still have the voided dish: the hub does not print it.
    expect(enviar(ana, order, [items[0]?.id, items[1]?.id]).status).toBe('confirmed')
    await t.queue.runOnce()
    const texts = kitchen.paper.texts()
    expect(texts).toHaveLength(3)
    expect(texts[1]).toContain('ANULAR')
    expect(texts[2]).toContain('CAMBIO')
    expect(texts[2]).toContain('Risotto')
    expect(texts[2]).not.toContain('Tagliata')
    expect(texts[2]).not.toContain('sin sal')
  })

  it('if the voided dish was the only change, «Enviar» is accepted and prints nothing', async () => {
    const { t, kitchen, ana } = setup()
    const register = t.device('admin', 'register')
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Risotto', station: t.kitchen },
    ])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    voidAll(register, order, items[0]?.id)
    const before = t.jobs().length
    const r = enviar(ana, order, [items[0]?.id])
    expect(r.status).toBe('confirmed')
    expect(t.jobs()).toHaveLength(before)
    expect(t.hub.order(order)?.unsentChanges).toEqual([])
    await t.queue.runOnce()
    expect(kitchen.paper.texts().some((x) => x.includes('CAMBIO'))).toBe(false)
    expect(t.saveFailures).toEqual([])
  })

  it('with only some units voided, the «CAMBIO» carries the units that are left', async () => {
    const { t, kitchen, ana } = setup()
    const register = t.device('admin', 'register')
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen, quantity: 3 },
    ])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    voidAll(register, order, items[0]?.id, 2)
    enviar(ana, order, [items[0]?.id])
    await t.queue.runOnce()
    const text = kitchen.paper.texts().at(-1) as string
    expect(text).toContain('CAMBIO')
    expect(text).toMatch(/1 x Tagliata/i)
  })

  it('canceling the whole order with changes waiting prints the void and no change afterwards', async () => {
    const { t, kitchen, ana } = setup()
    const register = t.device('admin', 'register')
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    note(ana, order, 'alérgico')
    expect(register.submit(order, 'OrderCanceled', {}, { reason: 'Se fueron' }).status).toBe(
      'confirmed',
    )
    // Whatever the hub says to a late «Enviar», nothing new reaches the kitchen.
    enviar(ana, order, [items[0]?.id], true)
    await t.queue.runOnce()
    const texts = kitchen.paper.texts()
    expect(texts.some((x) => x.includes('ANULAR'))).toBe(true)
    expect(texts.some((x) => x.includes('CAMBIO') || x.includes('NOTA NUEVA'))).toBe(false)
  })
})

describe('the order note changed, sent and changed again', () => {
  it('each «Enviar» prints the note there is at that moment, once per station', async () => {
    const { t, kitchen, bar, ana } = setup()
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Aperol Spritz', station: t.bar },
    ])
    t.send(ana, order, items)
    note(ana, order, 'primera')
    expect(enviar(ana, order, [], true).status).toBe('confirmed')
    note(ana, order, 'segunda')
    expect(enviar(ana, order, [], true).status).toBe('confirmed')
    await t.queue.runOnce()
    for (const p of [kitchen.paper, bar.paper]) {
      const texts = p.texts()
      expect(texts).toHaveLength(3)
      expect(texts[1]).toContain('NOTA DEL PEDIDO: PRIMERA')
      expect(texts[2]).toContain('NOTA DEL PEDIDO: SEGUNDA')
      expect(texts[2]).not.toContain('primera')
    }
  })

  it('changed several times before «Enviar», only the last one goes out, on one ticket', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    note(ana, order, 'uno')
    note(ana, order, 'dos')
    note(ana, order, 'tres')
    expect(enviar(ana, order, [], true).status).toBe('confirmed')
    await t.queue.runOnce()
    const texts = kitchen.paper.texts()
    expect(texts).toHaveLength(2)
    expect(texts[1]).toContain('NOTA DEL PEDIDO: TRES')
    expect(texts[1]).not.toMatch(/uno|dos/)
  })

  it('set, removed and set again: the removal prints «SE QUITÓ» and the new one prints the new text', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    note(ana, order, 'sin picante')
    enviar(ana, order, [], true)
    note(ana, order, null)
    enviar(ana, order, [], true)
    note(ana, order, 'con picante')
    enviar(ana, order, [], true)
    await t.queue.runOnce()
    const texts = kitchen.paper.texts()
    expect(texts).toHaveLength(4)
    expect(texts[1]).toContain('NOTA DEL PEDIDO: SIN PICANTE')
    expect(texts[2]).toContain('SE QUITÓ LA NOTA DEL PEDIDO')
    expect(texts[3]).toContain('NOTA DEL PEDIDO: CON PICANTE')
  })

  it('a note changed after the last «Enviar», with nothing sent for it, does not print by itself', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    note(ana, order, 'primera')
    enviar(ana, order, [], true)
    note(ana, order, 'segunda')
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(2)
    expect(t.hub.order(order)?.unsentNote).toBe(true)
  })

  it('changed and put back to what the kitchen already has, nothing waits and «Enviar» has nothing to send', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    note(ana, order, 'a')
    t.send(ana, order, items)
    note(ana, order, 'b')
    expect(t.hub.order(order)?.unsentNote).toBe(true)
    note(ana, order, 'a')
    expect(t.hub.order(order)?.unsentNote).toBe(false)
    expect(enviar(ana, order, [], true).status).toBe('rejected')
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(1)
  })

  it('the note rides on a new ticket for a station that gets one, and a «NOTA NUEVA» goes to the other', async () => {
    const { t, kitchen, bar, ana } = setup()
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Aperol Spritz', station: t.bar },
    ])
    t.send(ana, order, items)
    note(ana, order, 'cumpleaños')
    const extra = t.add(ana, order, { name: 'Risotto', station: t.kitchen })
    t.send(ana, order, [extra])
    expect(enviar(ana, order, [], true).status).toBe('confirmed')
    await t.queue.runOnce()
    // Kitchen: the original and the new ticket, which already carries the note.
    expect(kitchen.paper.texts()).toHaveLength(2)
    expect(kitchen.paper.texts()[1]).toContain('NOTA DEL PEDIDO: CUMPLEAÑOS')
    expect(kitchen.paper.texts()[1]).not.toContain('NOTA NUEVA')
    // Bar: got no new ticket, so it gets the alert.
    expect(bar.paper.texts()).toHaveLength(2)
    expect(bar.paper.texts()[1]).toContain('NOTA NUEVA')
  })
})

describe('the order is closed with changes waiting', () => {
  function closedWithChanges() {
    const { t, kitchen, bar, ana } = setup()
    const register = t.device('admin', 'register')
    const shift = newId()
    register.submit(
      shift,
      'ShiftOpened',
      { register_id: register.connection.deviceId, base: 0 },
      { aggregate_type: 'register_shift' },
    )
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    note(ana, order, 'alérgico')
    const paid = register.submit(order, 'PaymentRecorded', {
      payment_id: newId(),
      check_id: null,
      register_shift_id: shift,
      method: 'nequi',
      amount: 32_000,
      tip: 0,
      tendered: null,
      change: null,
      rounding_adjustment: 0,
      rounding: null,
      cardTerminal: null,
      charge_reference: null,
    })
    expect(paid.status, JSON.stringify(paid.result)).toBe('confirmed')
    expect(register.submit(order, 'OrderClosed', {}).status).toBe('confirmed')
    return { t, kitchen, bar, ana, order, items }
  }

  it('the changes still reach the kitchen when the waiter taps «Enviar» afterwards', async () => {
    const { t, kitchen, ana, order, items } = closedWithChanges()
    expect(t.hub.order(order)?.status).toBe('closed')
    const r = enviar(ana, order, [items[0]?.id], true)
    expect(r.status, JSON.stringify(r.result)).toBe('confirmed')
    await t.queue.runOnce()
    const text = kitchen.paper.texts().at(-1) as string
    expect(text).toContain('CAMBIO')
    expect(text).toContain('NOTA: SIN SAL')
    expect(text).toContain('NOTA DEL PEDIDO: ALÉRGICO')
    expect(t.saveFailures).toEqual([])
  })

  it('sending it a second time after closing is rejected and prints nothing more', async () => {
    const { t, kitchen, ana, order, items } = closedWithChanges()
    enviar(ana, order, [items[0]?.id], true)
    const before = t.jobs().length
    expect(enviar(ana, order, [items[0]?.id], true).status).toBe('rejected')
    expect(t.jobs()).toHaveLength(before)
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(2)
  })
})

describe('the waiter phone was offline', () => {
  /** What the phone sends when it gets back: its events in order, with a base from long ago. */
  function offlinePhone(t: PrintingSetup, who: Device) {
    const make = (type: string, order: string, data: unknown, id = newId()) =>
      t.event(who.connection, who.session, type, data, {
        id,
        aggregate_id: order,
        base_sequence: 0,
      } as never)
    return make
  }

  it('the change and the «Enviar» arrive together, long after other events, and print once', async () => {
    const { t, kitchen, ana, luis } = setup()
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Risotto', station: t.kitchen },
    ])
    t.send(ana, order, items)
    // While the phone was offline, others kept working on the order.
    luis.submit(order, 'ItemReady', { item_ids: [items[1]?.id] })
    luis.submit(order, 'GuestsChanged', { guests: 5 })
    const make = offlinePhone(t, ana)
    const batch = [
      make('ItemModifiedAfterSend', order, {
        item_id: items[0]?.id,
        ticket_id: newId(),
        notes: 'sin sal',
      }),
      make('OrderNoteChanged', order, { notes: 'alérgico' }),
      make('ChangesSent', order, { item_ids: [items[0]?.id], order_note: true }),
    ]
    const r = t.hub.receiveBatch(ana.connection, batch)
    expect(r.results.map((x) => x.status)).toEqual(['confirmed', 'confirmed', 'confirmed'])
    // The same batch again (the answer was lost): every event is a duplicate.
    const again = t.hub.receiveBatch(ana.connection, batch)
    expect(again.results.map((x) => x.status)).toEqual(['confirmed', 'confirmed', 'confirmed'])
    expect(again.acceptedEvents).toEqual([])
    await t.queue.runOnce()
    const texts = kitchen.paper.texts()
    expect(texts).toHaveLength(2)
    expect(texts[1]).toContain('CAMBIO')
    expect(texts[1]).toContain('NOTA: SIN SAL')
    expect(texts[1]).toContain('NOTA DEL PEDIDO: ALÉRGICO')
    expect(t.saveFailures).toEqual([])
  })

  it('an «Enviar» that arrives before its change (out of order) is rejected and the change stays waiting', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    const make = offlinePhone(t, ana)
    const early = make('ChangesSent', order, { item_ids: [items[0]?.id], order_note: false })
    const change = make('ItemModifiedAfterSend', order, {
      item_id: items[0]?.id,
      ticket_id: newId(),
      notes: 'sin sal',
    })
    // The rejected one drags the rest of the batch for that order down with it.
    const r = t.hub.receiveBatch(ana.connection, [early, change])
    expect(r.results[0]?.status).toBe('rejected')
    expect(r.results[1]?.status).toBe('rejected')
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(1)
    // Retried in the right order afterwards, the change prints once.
    expect(modify(ana, order, items[0]?.id, 'sin sal').status).toBe('confirmed')
    expect(enviar(ana, order, [items[0]?.id]).status).toBe('confirmed')
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(2)
  })

  it('a change for a dish the kitchen already delivered while the phone was offline does not print', async () => {
    const { t, kitchen, ana, luis } = setup()
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Risotto', station: t.kitchen },
    ])
    t.send(ana, order, items)
    luis.submit(order, 'ItemServed', { item_ids: [items[0]?.id] })
    const make = offlinePhone(t, ana)
    const r = t.hub.receiveBatch(ana.connection, [
      make('ItemModifiedAfterSend', order, {
        item_id: items[0]?.id,
        ticket_id: newId(),
        notes: 'sin sal',
      }),
      make('ChangesSent', order, { item_ids: [items[0]?.id], order_note: false }),
    ])
    expect(r.results.map((x) => x.status)).not.toContain('quarantine')
    await t.queue.runOnce()
    expect(kitchen.paper.texts().some((x) => x.includes('CAMBIO'))).toBe(false)
  })
})

describe('the hub goes down around the «Enviar»', () => {
  it('the «CAMBIO» was queued with the event: after a restart, it prints from the saved queue', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    await t.queue.runOnce()
    modify(ana, order, items[0]?.id, 'sin sal')
    kitchen.paper.off = true
    expect(enviar(ana, order, [items[0]?.id]).status).toBe('confirmed')
    // The hub goes down before printing anything.
    t.queue.stop()
    expect(t.jobs("WHERE status = 'pending'")).toHaveLength(1)
    expect(t.content(t.jobs("WHERE status = 'pending'")[0])).toMatchObject({ type: 'modification' })
    kitchen.paper.off = false
    const started = t.createQueue()
    await started.runOnce()
    expect(kitchen.paper.texts()).toHaveLength(2)
    expect(kitchen.paper.texts()[1]).toContain('CAMBIO')
    // And a second restart prints nothing again.
    await t.createQueue().runOnce()
    expect(kitchen.paper.received).toHaveLength(2)
  })

  it('a restarted hub that receives the same «Enviar» again (the phone did not get the answer) queues nothing new', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    const same = { id: newId() }
    expect(enviar(ana, order, [items[0]?.id], false, same).status).toBe('confirmed')
    const restarted = t.createHub()
    expect(enviar(ana, order, [items[0]?.id], false, same).status).toBe('confirmed')
    const r = restarted.receiveBatch(ana.connection, [
      t.event(
        ana.connection,
        ana.session,
        'ChangesSent',
        {
          item_ids: [items[0]?.id],
          order_note: false,
        },
        { id: same.id, aggregate_id: order, base_sequence: 0 } as never,
      ),
    ])
    expect(r.results[0]?.status).toBe('confirmed')
    expect(r.acceptedEvents).toEqual([])
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(2)
  })

  it('the power goes out before the event commits: neither the event nor its ticket exist, and the retry prints once', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    modify(ana, order, items[0]?.id, 'sin sal')
    const jobsBefore = t.jobs().length

    class PowerCut extends SqliteStore {
      cut = true
      override transaction<R>(job: () => R): R {
        return super.transaction(() => {
          const result = job()
          if (this.cut) throw new Error('power cut before commit')
          return result
        })
      }
    }
    const store = new PowerCut(t.db, t.restaurantId)
    const crashing = new HubSync(store, {
      restaurantId: t.restaurantId,
      timeZone: t.timeZone,
      businessDayStart: '06:00',
      instance: 'hub-1',
      clock: t.clock as never,
      access: t.access,
      onSave: (event: OrderEvent, changes) => {
        jobsForEvent(t.ticketOptions, event, changes)
      },
      // A hub that cannot even save the rejection is down: the exception reaches the caller.
    })
    const event = t.event(
      ana.connection,
      ana.session,
      'ChangesSent',
      {
        item_ids: [items[0]?.id],
        order_note: false,
      },
      { aggregate_id: order, base_sequence: 0 } as never,
    )
    expect(() => crashing.receiveBatch(ana.connection, [event])).toThrow()
    expect(
      t.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'ChangesSent'").get(),
    ).toEqual({ n: 0 })
    expect(t.jobs()).toHaveLength(jobsBefore)

    // The hub comes back and the phone resends the same event.
    store.cut = false
    const r = crashing.receiveBatch(ana.connection, [event])
    expect(r.results[0]?.status).toBe('confirmed')
    await t.queue.runOnce()
    expect(kitchen.paper.texts()).toHaveLength(2)
    expect(kitchen.paper.texts()[1]).toContain('CAMBIO')
  })

  it('all or nothing across stations: if the bar ticket cannot be saved, the kitchen «CAMBIO» is not left half done', async () => {
    const { t, kitchen, bar, ana } = setup()
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Aperol Spritz', station: t.bar },
    ])
    t.send(ana, order, items)
    await t.queue.runOnce()
    modify(ana, order, items[0]?.id, 'sin sal')
    modify(ana, order, items[1]?.id, 'sin hielo')
    t.db.exec(
      `CREATE TRIGGER bar_down BEFORE INSERT ON print_jobs
       WHEN NEW.printer_id = '${bar.id}'
       BEGIN SELECT RAISE(ABORT, 'bar printer broken'); END`,
    )
    const before = t.jobs().length
    const r = enviar(
      ana,
      order,
      items.map((i) => i.id),
    )
    // The order is not held up, the failure is reported with the event id, and nothing is half saved.
    expect(r.status).toBe('confirmed')
    expect(t.saveFailures.map((f) => f.id)).toEqual([r.accepted?.id])
    expect(t.jobs()).toHaveLength(before)
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(1)
    expect(bar.paper.received).toHaveLength(1)
  })

  it('with the kitchen printer off the «CAMBIO» waits in the queue and prints when it comes back', async () => {
    const { t, kitchen, ana } = setup()
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    await t.queue.runOnce()
    kitchen.paper.off = true
    modify(ana, order, items[0]?.id, 'sin sal')
    enviar(ana, order, [items[0]?.id])
    await t.queue.runOnce()
    expect(kitchen.paper.received).toHaveLength(1)
    expect(t.jobs("WHERE status = 'pending'")).toHaveLength(1)
    kitchen.paper.off = false
    t.advance(60_000)
    await t.queue.runOnce()
    expect(kitchen.paper.texts()).toHaveLength(2)
    expect(t.jobs("WHERE status = 'pending'")).toHaveLength(0)
  })
})
