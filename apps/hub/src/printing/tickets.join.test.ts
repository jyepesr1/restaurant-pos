import { joinOrderNotes, newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { type Device, type PrintingSetup, setupPrinting } from './printing-setup'

// Joining the check of another occupied table into this one (owner, 10-nov-2026) at the hub: the
// target takes the products and both notes, the other table becomes free, and nothing goes out on
// paper (the kitchen screen already shows the new table). What the reducer refuses is a rejection.

/** The live items of an order as the device copies them for `OrdersMerged`. */
function copiesOf(t: PrintingSetup, order: string) {
  const status = t.hub.order(order)
  if (!status) throw new Error('no order')
  return Object.values(status.items)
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

/** The join as the device sends it; `orderNote` replaces the joined note it builds. */
function join(t: PrintingSetup, e: Device, target: string, source: string, orderNote?: string) {
  const joined =
    orderNote ??
    joinOrderNotes(t.hub.order(target)?.notes ?? null, t.hub.order(source)?.notes ?? null, 'Mesa 5')
  return e.submit(
    target,
    'OrdersMerged',
    {
      source_order_id: source,
      items: copiesOf(t, source),
      order_note: joined,
    },
    { related: [source] },
  )
}

/** Table 3 and table 5, each with something in the kitchen; table 5 with an allergy noted. */
function twoTables() {
  const t = setupPrinting()
  t.newPrinter('Cocina', [t.kitchen])
  t.newPrinter('Barra', [t.bar])
  const ana = t.device('waiter')
  const three = t.table('3')
  const five = t.table('5')
  const target = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }], three)
  t.send(ana, target.order, target.items)
  const source = t.open(ana, five)
  expect(ana.submit(source, 'OrderNoteChanged', { notes: 'alérgico al maní' }).status).toBe(
    'confirmed',
  )
  const spritz = t.add(ana, source, { name: 'Aperol Spritz', station: t.bar, quantity: 2 })
  t.send(ana, source, [spritz])
  return { t, ana, three, five, target: target.order, source, spritz }
}

describe('joining two checks at the hub', () => {
  it('the target takes the products and the note; the other is canceled and nothing prints', async () => {
    const { t, ana, target, source, spritz } = twoTables()
    await t.queue.runOnce()
    const before = t.jobs().length
    expect(join(t, ana, target, source).status).toBe('confirmed')
    expect(t.jobs()).toHaveLength(before)
    const joined = t.hub.order(target)
    expect(joined?.items[spritz.id]).toMatchObject({ status: 'sent', quantity: 2 })
    expect(joined?.notes).toBe('Mesa 5: alérgico al maní')
    expect(t.hub.order(source)).toMatchObject({ status: 'canceled', mergedInto: target })
  })

  it('the joined table becomes free: another order can open there', () => {
    const { t, ana, five, target, source } = twoTables()
    expect(join(t, ana, target, source).status).toBe('confirmed')
    expect(() => t.open(t.device('waiter'), five)).not.toThrow()
  })

  it('voiding a joined dish later prints ANULAR on this table, with the ticket it went out on', async () => {
    const { t, ana, target, source, spritz } = twoTables()
    await t.queue.runOnce()
    expect(join(t, ana, target, source).status).toBe('confirmed')
    const register = t.device('admin', 'register')
    expect(
      register.submit(target, 'ItemVoided', {
        item_id: spritz.id,
        quantity: 1,
        already_prepared: false,
        ticket_id: null,
      }).status,
    ).toBe('confirmed')
    const voids = t.jobs().filter((f) => t.content(f).type === 'void')
    expect(voids).toHaveLength(1)
    expect(t.content(voids[0])).toMatchObject({ target: 'Mesa 3', station: 'Barra', number: 2 })
  })

  it('the next ticket of the joined check carries both notes', () => {
    const { t, ana, target, source } = twoTables()
    expect(ana.submit(target, 'OrderNoteChanged', { notes: 'cumpleaños' }).status).toBe('confirmed')
    // The note changed with something in the kitchen: send it first so the join is allowed.
    expect(ana.submit(target, 'ChangesSent', { item_ids: [], order_note: true }).status).toBe(
      'confirmed',
    )
    expect(join(t, ana, target, source).status).toBe('confirmed')
    const more = t.add(ana, target, { name: 'Tiramisú', station: t.kitchen })
    const before = t.jobs().length
    t.send(ana, target, [more])
    const fresh = t.jobs().slice(before)
    expect(fresh).toHaveLength(1)
    expect(t.content(fresh[0]).orderNote).toBe('cumpleaños · Mesa 5: alérgico al maní')
  })

  it('without the other note, or with changes waiting there, the hub rejects it', () => {
    const { t, ana, target, source } = twoTables()
    expect(join(t, ana, target, source, 'cumpleaños').result).toMatchObject({
      status: 'rejected',
      reason: 'mismatched_copy',
    })
    expect(ana.submit(source, 'OrderNoteChanged', { notes: 'sin gluten' }).status).toBe('confirmed')
    expect(join(t, ana, target, source).result).toMatchObject({
      status: 'rejected',
      reason: 'unsent_changes',
    })
    expect(t.hub.order(source)?.status).toBe('open')
  })

  it('if another phone changed this note meanwhile, the join is refused instead of erasing it', () => {
    const { t, ana, target, source } = twoTables()
    const stale = 'Mesa 5: alérgico al maní'
    const bea = t.device('waiter')
    expect(bea.submit(target, 'OrderNoteChanged', { notes: 'sin gluten' }).status).toBe('confirmed')
    expect(join(t, ana, target, source, stale).result).toMatchObject({
      status: 'rejected',
      reason: 'mismatched_copy',
    })
    expect(t.hub.order(target)?.notes).toBe('sin gluten')
  })

  it('changes waiting there go out first as «CAMBIO» of table 5, then the join prints nothing', async () => {
    const { t, ana, target, source, spritz } = twoTables()
    await t.queue.runOnce()
    expect(
      ana.submit(source, 'ItemModifiedAfterSend', {
        item_id: spritz.id,
        ticket_id: newId(),
        notes: 'sin hielo',
      }).status,
    ).toBe('confirmed')
    // What «Enviar y juntar» records: the changes of table 5, then the join.
    const before = t.jobs().length
    expect(
      ana.submit(source, 'ChangesSent', { item_ids: [spritz.id], order_note: false }).status,
    ).toBe('confirmed')
    const changes = t.jobs().slice(before)
    expect(changes).toHaveLength(1)
    expect(t.content(changes[0])).toMatchObject({ type: 'modification', target: 'Mesa 5' })
    expect(join(t, ana, target, source).status).toBe('confirmed')
    expect(t.jobs()).toHaveLength(before + 1)
    expect(t.hub.order(target)?.items[spritz.id]?.notes).toBe('sin hielo')
  })
})
