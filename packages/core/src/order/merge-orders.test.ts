import { describe, expect, it } from 'vitest'
import { newId } from '../id'
import { cashPaymentData, event, inOrder, itemCopy, WAITER } from '../testing/factory'
import { applyAll, issueOf, orderOpened, sendItems } from '../testing/helpers'
import { applyEvent } from './apply'
import { pendingChanges } from './changes'
import { joinOrderNotes } from './notes'
import type { OrderState } from './state'
import { orderTotals } from './totals'

// Joining two tables that already have an order into one check (owner, 10-nov-2026): the order of
// the table where the waiter is stays, the other one's items and note pass to it, and the other
// is canceled (its table becomes free). Nothing goes out on paper.

const note = (order: string, notes: string | null) => event(order, 'OrderNoteChanged', { notes })

type Copy = ReturnType<typeof itemCopy>

/** The merge of `source` into `target` as the app builds it: a copy of every live item. */
function merge(target: string, source: OrderState, copies: Copy[], orderNote?: string | null) {
  return event(
    target,
    'OrdersMerged',
    {
      source_order_id: source.id,
      items: copies.map((item) => ({
        item,
        status: (source.items[item.item_id]?.status ?? 'pending') as 'pending',
        voided_quantity: 0,
        added_by: WAITER,
      })),
      ...(orderNote !== undefined ? { order_note: orderNote } : {}),
    },
    { related: [source.id] },
  )
}

const tryOn = (status: OrderState, e: ReturnType<typeof merge>) =>
  applyEvent(status, inOrder(e, status.lastSequence))

/** An order with a dish; `sent` puts it in the kitchen, with the order note it had before. */
function withDish(sent = false, orderNote: string | null = null) {
  const { order, status } = orderOpened()
  const copy = itemCopy()
  return {
    order,
    dish: copy.item_id,
    copies: [copy],
    status: applyAll(
      [
        ...(orderNote ? [note(order, orderNote)] : []),
        event(order, 'ItemAdded', copy),
        ...(sent ? [sendItems(order, [copy.item_id])] : []),
      ],
      status,
    ),
  }
}

describe('joinOrderNotes', () => {
  it('puts the other note after this one, with where it came from', () => {
    expect(joinOrderNotes('cumpleaños', 'alérgico al maní', 'Mesa 5')).toBe(
      'cumpleaños · Mesa 5: alérgico al maní',
    )
  })

  it('with no note here, the other one with its table; with none there, this one', () => {
    expect(joinOrderNotes(null, 'sin gluten', 'Mesa 5')).toBe('Mesa 5: sin gluten')
    expect(joinOrderNotes('sin gluten', null, 'Mesa 5')).toBe('sin gluten')
    expect(joinOrderNotes(null, '   ', 'Mesa 5')).toBeNull()
    expect(joinOrderNotes(null, null, 'Mesa 5')).toBeNull()
  })

  it('does not repeat the very same note, and trims spaces', () => {
    expect(joinOrderNotes('Cumpleaños', 'cumpleaños ', 'Mesa 5')).toBe('Cumpleaños')
    // A note inside another one may say the opposite: both stay.
    expect(joinOrderNotes('sin maní', 'maní', 'Mesa 5')).toBe('sin maní · Mesa 5: maní')
    expect(joinOrderNotes('  a  ', '  b ', '')).toBe('a · b')
  })
})

describe('OrdersMerged: joining two checks', () => {
  it('the target gets the items and both notes; the source is canceled and empty', () => {
    const target = withDish(true, 'cumpleaños')
    const source = withDish(true, 'alérgico al maní')
    const s = source.status
    const t = target.status
    const e = merge(target.order, s, source.copies, joinOrderNotes(t.notes, s.notes, 'Mesa 5'))

    const after = applyAll([e], t)
    expect(Object.keys(after.items).sort()).toEqual([target.dish, source.dish].sort())
    expect(after.items[source.dish]?.status).toBe('sent')
    expect(after.notes).toBe('cumpleaños · Mesa 5: alérgico al maní')
    expect(after.assignedWaiterId).toBe(t.assignedWaiterId)
    expect(applyAll([e], s)).toMatchObject({
      status: 'canceled',
      mergedInto: target.order,
      items: {},
    })
  })

  it('nothing waits for «Enviar»: the kitchen screen reads the joined note (no paper)', () => {
    const target = withDish(true)
    const source = withDish(true, 'alérgico al maní')
    const s = source.status
    const after = applyAll(
      [merge(target.order, s, source.copies, 'Mesa 5: alérgico al maní')],
      target.status,
    )
    expect(after.unsentNote).toBe(false)
    expect(after.kitchenNote).toBe('Mesa 5: alérgico al maní')
    expect(pendingChanges(after)).toEqual({ itemIds: [], note: false })
  })

  it('a target note already waiting for «Enviar» keeps waiting, now with both', () => {
    const target = withDish(true)
    const source = withDish()
    const t = applyAll([note(target.order, 'cumpleaños')], target.status)
    expect(t.unsentNote).toBe(true)
    const s = applyAll([note(source.order, 'sin gluten')], source.status)
    const after = applyAll(
      [merge(target.order, s, source.copies, 'cumpleaños · Mesa 5: sin gluten')],
      t,
    )
    expect(after.unsentNote).toBe(true)
    expect(after.kitchenNote).toBeNull()
  })

  it('the source note must travel at the end of the joined one, or the source refuses it', () => {
    const source = withDish()
    const s = applyAll([note(source.order, 'alérgico al maní')], source.status)
    const target = orderOpened()
    const on = (orderNote: string | null) =>
      issueOf(s, inOrder(merge(target.order, s, source.copies, orderNote), s.lastSequence))
    expect(on('otra cosa')).toBe('mismatched_copy')
    expect(on(null)).toBe('mismatched_copy')
    // Contained is not enough: it must be what closes the joined note.
    expect(on('alérgico al maní · Mesa 5: no')).toBe('mismatched_copy')
    expect(on('x · Mesa 5: alérgico al maní')).toBeUndefined()
    expect(on('Alérgico al maní')).toBeUndefined()
    // A merge from before `order_note` (no screen made one) replays as it was.
    expect(
      issueOf(s, inOrder(merge(target.order, s, source.copies), s.lastSequence)),
    ).toBeUndefined()
  })

  it('a target note changed meanwhile is not overwritten: the merge is refused', () => {
    const target = orderOpened()
    const t = applyAll([note(target.order, 'alérgico al maní')], target.status)
    const source = withDish()
    const on = (orderNote: string | null) =>
      issueOf(
        t,
        inOrder(merge(target.order, source.status, source.copies, orderNote), t.lastSequence),
      )
    // Built when the target said «sin gluten»; another phone changed it.
    expect(on('sin gluten · Mesa 5: cumpleaños')).toBe('mismatched_copy')
    expect(on(null)).toBe('mismatched_copy')
    expect(on('alérgico al maní · Mesa 5: cumpleaños')).toBeUndefined()
  })

  it('without `order_note` (before 10-nov-2026) the target keeps its note', () => {
    const target = orderOpened()
    const t = applyAll([note(target.order, 'cumpleaños')], target.status)
    const source = withDish()
    expect(applyAll([merge(target.order, source.status, source.copies)], t).notes).toBe(
      'cumpleaños',
    )
    // An empty joined note removes nothing that was not already empty.
    expect(
      applyAll([merge(target.order, source.status, source.copies, '  ')], target.status).notes,
    ).toBeNull()
  })

  it('pending dishes of the source arrive pending: they go out with the next «Enviar»', () => {
    const target = orderOpened()
    const source = withDish()
    const after = applyAll([merge(target.order, source.status, source.copies, null)], target.status)
    expect(after.items[source.dish]?.status).toBe('pending')
  })

  it('rejects joining a source with payments, discounts or changes waiting', () => {
    const target = orderOpened()
    const paid = withDish()
    const withPayment = applyAll(
      [event(paid.order, 'PaymentRecorded', cashPaymentData(1000))],
      paid.status,
    )
    expect(
      tryOn(withPayment, merge(target.order, withPayment, paid.copies, null)).issue?.type,
    ).toBe('has_payments')

    const sent = withDish(true)
    const waiting = applyAll(
      [
        event(sent.order, 'ItemModifiedAfterSend', {
          item_id: sent.dish,
          ticket_id: newId(),
          notes: 'sin queso',
        }),
      ],
      sent.status,
    )
    const r = tryOn(waiting, merge(target.order, waiting, sent.copies, null))
    expect(r.issue?.type).toBe('unsent_changes')
    expect(r.issue?.description).toMatch(/cambios sin enviar/)
  })

  it('rejects a target whose check is split', () => {
    const target = withDish()
    const half = Math.floor(orderTotals(target.status).balance / 2)
    const part = (name: string) => ({
      check_id: newId(),
      name,
      amount: half,
      suggested_tip: 0,
      items: [],
    })
    const split = applyAll(
      [event(target.order, 'CheckSplit', { checks: [part('A'), part('B')] })],
      target.status,
    )
    const source = withDish()
    expect(tryOn(split, merge(target.order, source.status, source.copies, null)).issue?.type).toBe(
      'order_split',
    )
  })

  it('the schema takes a joined note up to 500 characters, or null', () => {
    // The factory validates every event with the schema.
    const d = withDish()
    for (const ok of [null, 'a'.repeat(500)])
      expect(() => merge(newId(), d.status, d.copies, ok)).not.toThrow()
    expect(() => merge(newId(), d.status, d.copies, 'a'.repeat(501))).toThrow()
  })

  it('the people at both tables add up; a changed count in the copy is refused', () => {
    const target = orderOpened()
    const source = withDish()
    const e = (guests: number) =>
      event(
        target.order,
        'OrdersMerged',
        { ...merge(target.order, source.status, source.copies, null).data, source_guests: guests },
        { related: [source.order] },
      )
    expect(source.status.guests).toBe(2)
    expect(applyAll([e(2)], target.status).guests).toBe(4)
    expect(tryOn(source.status, e(3)).issue?.type).toBe('mismatched_copy')
  })

  it('a printed pre-bill of the target goes stale: what arrived is not on it', () => {
    const target = withDish()
    const printed = applyAll(
      [
        event(target.order, 'PreBillPrinted', {
          check_id: null,
          subtotal: 9900,
          suggested_tip: 900,
        }),
      ],
      target.status,
    )
    const source = withDish()
    expect(printed.lastPreBill).not.toBeNull()
    expect(
      applyAll([merge(target.order, source.status, source.copies, null)], printed).lastPreBill,
    ).toBeNull()
  })

  it('rejects a source with a discount (the reducer, not only the screen)', () => {
    const source = withDish()
    const discounted = applyAll(
      [
        event(
          source.order,
          'DiscountApplied',
          {
            discount_id: newId(),
            scope: 'item',
            rule: 'value',
            value: 1000,
            unit_count: null,
            amounts: [{ item_id: source.dish, amount: 1000 }],
          },
          { reason: 'Cliente frecuente' },
        ),
      ],
      source.status,
    )
    expect(
      tryOn(discounted, merge(orderOpened().order, discounted, source.copies, null)).issue?.type,
    ).toBe('has_discounts')
  })
})
