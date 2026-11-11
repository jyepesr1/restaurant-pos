import { describe, expect, it } from 'vitest'
import { permissionFor } from '../access/permissions'
import { newId } from '../id'
import { event, inOrder, itemCopy } from '../testing/factory'
import { applyAll, issueOf, orderOpened, sendItems } from '../testing/helpers'
import { pendingChangeCount, pendingChanges } from './changes'
import type { OrderState } from './state'

// After the first send, a note on a dish or on the whole order waits in the order until the waiter
// taps «Enviar» (`ChangesSent`): several changes go to the kitchen on one ticket (owner, 10-nov-2026).

const modified = (order: string, itemId: string, notes: string | null) =>
  event(order, 'ItemModifiedAfterSend', { item_id: itemId, ticket_id: newId(), notes })
const note = (order: string, notes: string | null) => event(order, 'OrderNoteChanged', { notes })
const changesSent = (order: string, itemIds: string[], orderNote = false) =>
  event(order, 'ChangesSent', { item_ids: itemIds, order_note: orderNote })
const issue = (status: OrderState, e: Parameters<typeof issueOf>[1]) =>
  issueOf(status, inOrder(e, status.lastSequence))

/** An order with two dishes already in the kitchen. */
function inKitchen() {
  const { order, status } = orderOpened()
  const a = itemCopy()
  const b = itemCopy()
  return {
    order,
    a: a.item_id,
    b: b.item_id,
    status: applyAll(
      [
        event(order, 'ItemAdded', a),
        event(order, 'ItemAdded', b),
        sendItems(order, [a.item_id, b.item_id]),
      ],
      status,
    ),
  }
}

describe('ChangesSent: what waits for «Enviar»', () => {
  it('a freshly opened order has nothing waiting', () => {
    const { status } = orderOpened()
    expect(status.unsentChanges).toEqual([])
    expect(status.unsentNote).toBe(false)
  })

  it('a change to a sent dish waits, once per dish, with its new note already on screen', () => {
    const { order, a, status } = inKitchen()
    const s = applyAll([modified(order, a, 'sin queso'), modified(order, a, 'sin sal')], status)
    expect(s.unsentChanges).toEqual([a])
    expect(s.items[a]?.notes).toBe('sin sal')
  })

  it('the order note waits only if something is already in the kitchen', () => {
    const { order, status } = orderOpened()
    expect(applyAll([note(order, 'alérgico al maní')], status).unsentNote).toBe(false)
    const k = inKitchen()
    expect(applyAll([note(k.order, 'alérgico al maní')], k.status).unsentNote).toBe(true)
  })

  it('writing the same note again does not leave anything waiting', () => {
    const k = inKitchen()
    const withNote = applyAll([note(k.order, 'cumpleaños')], k.status)
    const sent = applyAll([changesSent(k.order, [], true)], withNote)
    expect(applyAll([note(k.order, ' cumpleaños ')], sent).unsentNote).toBe(false)
  })

  it('«Enviar» clears what it sends and leaves the rest waiting', () => {
    const { order, a, b, status } = inKitchen()
    const s = applyAll(
      [modified(order, a, 'sin queso'), modified(order, b, 'aparte'), note(order, 'todo junto')],
      status,
    )
    const after = applyAll([changesSent(order, [a], true)], s)
    expect(after.unsentChanges).toEqual([b])
    expect(after.unsentNote).toBe(false)
  })

  it('sending what another device already sent is rejected: nothing goes out twice', () => {
    const { order, a, status } = inKitchen()
    const s = applyAll([modified(order, a, 'sin queso'), changesSent(order, [a])], status)
    expect(issue(s, changesSent(order, [a]))).toBe('nothing_to_send')
    expect(issue(s, changesSent(order, [], true))).toBe('nothing_to_send')
  })

  it('only unknown dishes: nothing to send', () => {
    const { order, status } = inKitchen()
    expect(issue(status, changesSent(order, [newId()]))).toBe('nothing_to_send')
  })

  it('what was changed before closing can still be sent with the order closed', () => {
    const { order, a, status } = inKitchen()
    const s = applyAll([modified(order, a, 'sin queso')], status)
    const closed: OrderState = { ...s, status: 'closed' }
    expect(issue(closed, changesSent(order, [a]))).toBeUndefined()
  })

  it('moving a dish to another table drops its change: the move ticket carries it as it is', () => {
    const { order, a, status } = inKitchen()
    const s = applyAll([modified(order, a, 'sin queso')], status)
    const item = s.items[a]
    if (!item) throw new Error('missing item')
    const moved = applyAll(
      [
        event(order, 'ItemsMoved', {
          target_order_id: newId(),
          items: [
            {
              item: {
                ...itemCopy(),
                item_id: a,
                product_id: item.productId,
                unit_price: item.unitPrice,
                tax_type: item.taxType,
                rate: item.rate,
                quantity: item.quantity,
                notes: item.notes,
              },
              status: 'sent',
              voided_quantity: 0,
              added_by: item.addedBy,
            },
          ],
        }),
      ],
      s,
    )
    expect(moved.unsentChanges).toEqual([])
  })

  it('an order with changes waiting cannot be joined into another', () => {
    const { order, a, status } = inKitchen()
    const s = applyAll([modified(order, a, 'sin queso')], status)
    const joined = event(newId(), 'OrdersMerged', { source_order_id: order, items: [] })
    expect(issue(s, { ...joined, related: [order] })).toBe('unsent_changes')
  })

  it('the schema needs something to send and no repeated dishes; it takes take_order', () => {
    const order = newId()
    const id = newId()
    // The factory validates with the schema.
    expect(() => changesSent(order, [])).toThrow('No hay cambios para enviar')
    expect(() => changesSent(order, [id, id])).toThrow('Ítems repetidos')
    expect(() => changesSent(order, [], true)).not.toThrow()
    expect(permissionFor(changesSent(order, [id]))).toBe('take_order')
  })
})

describe('ChangesSent: only what still matters to the kitchen waits (code review)', () => {
  const voided = (order: string, itemId: string) =>
    event(
      order,
      'ItemVoided',
      { item_id: itemId, quantity: 1, already_prepared: false, ticket_id: null },
      { reason: 'Motivo de prueba' },
    )

  it('a change to a dish voided since no longer waits, and does not block joining the order', () => {
    const { order, a, status } = inKitchen()
    const s = applyAll([modified(order, a, 'sin queso'), voided(order, a)], status)
    expect(pendingChanges(s).itemIds).toEqual([])
    expect(pendingChangeCount(s)).toBe(0)
    const joined = event(newId(), 'OrdersMerged', { source_order_id: order, items: [] })
    expect(issue(s, { ...joined, related: [order] })).not.toBe('unsent_changes')
  })

  it('the order note does not wait once nothing is left in the kitchen', () => {
    const { order, a, b, status } = inKitchen()
    const s = applyAll(
      [note(order, 'cumpleaños'), event(order, 'ItemServed', { item_ids: [a, b] })],
      status,
    )
    expect(pendingChanges(s).note).toBe(false)
  })

  it('a note changed and changed back to what the kitchen has does not wait', () => {
    const k = inKitchen()
    const withNote = applyAll([note(k.order, 'sin sal'), changesSent(k.order, [], true)], k.status)
    const back = applyAll([note(k.order, 'con sal'), note(k.order, 'sin sal')], withNote)
    expect(back.unsentNote).toBe(false)
    // Set and removed before the kitchen ever got it: nothing to tell.
    const fresh = inKitchen()
    const removed = applyAll([note(fresh.order, 'x'), note(fresh.order, null)], fresh.status)
    expect(removed.unsentNote).toBe(false)
  })

  it('the note that goes out with a new ticket is what the kitchen has', () => {
    const { order, status } = orderOpened()
    const it = itemCopy()
    const s = applyAll(
      [note(order, 'alérgico'), event(order, 'ItemAdded', it), sendItems(order, [it.item_id])],
      status,
    )
    expect(s.kitchenNote).toBe('alérgico')
    expect(applyAll([note(order, ' alérgico ')], s).unsentNote).toBe(false)
  })

  it('a canceled order sends nothing more', () => {
    const { order, a, status } = inKitchen()
    const s = applyAll([modified(order, a, 'sin queso')], status)
    const canceled: OrderState = { ...s, status: 'canceled' }
    expect(issue(canceled, changesSent(order, [a]))).toBe('order_closed')
  })

  it('a dish no longer in the order is skipped; the rest still goes out', () => {
    const { order, a, status } = inKitchen()
    const s = applyAll([modified(order, a, 'sin queso')], status)
    const after = applyAll([changesSent(order, [a, newId()])], s)
    expect(after.unsentChanges).toEqual([])
  })
})
