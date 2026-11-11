import { describe, expect, it } from 'vitest'
import { type OrderEvent, validateNewEvent } from '../events/order'
import { newId } from '../id'
import { ORDER_TOTAL_LIMIT } from '../money'
import { cashPaymentData, event, inOrder, itemCopy, WAITER } from '../testing/factory'
import { applyAll, orderOpened, sendItems } from '../testing/helpers'
import { applyEvent, rebuild } from './apply'
import { joinOrderNotes } from './notes'
import type { OrderState } from './state'
import { orderTotals } from './totals'

// Edge cases of joining two checks (`OrdersMerged`, owner 10-nov-2026): the order with itself, twice,
// closed or canceled orders, copies that do not match, the note at its limit, held dishes, what
// happens to the canceled source afterwards, and rebuilding from a log in any order.

type Copy = ReturnType<typeof itemCopy>

const note = (order: string, notes: string | null) => event(order, 'OrderNoteChanged', { notes })

/** The merge as the app builds it from the live items of `source`. */
function mergeOf(target: string, source: OrderState, orderNote?: string | null) {
  const live = Object.values(source.items)
    .filter((i) => i.status !== 'voided')
    .sort((a, b) => a.position - b.position)
  return event(
    target,
    'OrdersMerged',
    {
      source_order_id: source.id,
      items: live.map((i) => ({
        item: itemCopy({
          item_id: i.id,
          product_id: i.productId,
          unit_price: i.unitPrice,
          tax_type: i.taxType,
          rate: i.rate,
          quantity: i.quantity,
          name: i.name,
          course: i.course,
          notes: i.notes,
        }),
        status: i.status as 'pending',
        voided_quantity: i.voidedQuantity,
        added_by: i.addedBy,
      })),
      ...(orderNote !== undefined ? { order_note: orderNote } : {}),
    },
    { related: [source.id] },
  )
}

const issue = (status: OrderState | null, e: ReturnType<typeof mergeOf>) =>
  applyEvent(status, inOrder(e, status?.lastSequence ?? 0)).issue?.type

/** An order with `n` dishes of `price`; `sent` sends them. */
function withDishes(n = 1, price = 10_000, sent = false) {
  const { order, status } = orderOpened()
  const copies = Array.from({ length: n }, () => itemCopy({ unit_price: price }))
  const events = [
    ...copies.map((c) => event(order, 'ItemAdded', c)),
    ...(sent
      ? [
          sendItems(
            order,
            copies.map((c) => c.item_id),
          ),
        ]
      : []),
  ]
  return { order, copies, status: applyAll(events, status) }
}

describe('OrdersMerged: the order with itself, twice, or closed', () => {
  it('an order cannot be joined into itself: the schema refuses it before the reducer', () => {
    const a = withDishes(1, 10_000, true)
    const row = {
      item: a.copies[0] as Copy,
      status: 'sent' as const,
      voided_quantity: 0,
      added_by: WAITER,
    }
    expect(() =>
      event(
        a.order,
        'OrdersMerged',
        { source_order_id: a.order, items: [row] },
        { related: [a.order] },
      ),
    ).toThrow(/distinto/)
    // Hand-built, as a faulty device might send it: the schema says no.
    const other = mergeOf(newId(), a.status, null)
    const bad = { ...other, aggregate_id: a.order, related: [] }
    expect(validateNewEvent(bad).ok).toBe(false)
  })

  it('repeating the join: the canceled source refuses it, so does the target (same dishes)', () => {
    const target = withDishes(1)
    const source = withDishes(1)
    const e = mergeOf(target.order, source.status, null)
    const t1 = applyAll([e], target.status)
    const s1 = applyAll([e], source.status)
    expect(s1.status).toBe('canceled')
    expect(issue(s1, e)).toBe('order_closed')
    expect(issue(t1, e)).toBe('item_already_exists')
  })

  it('a canceled or closed target refuses it', () => {
    const source = withDishes(1)
    const target = orderOpened()
    const canceled = applyAll(
      [event(target.order, 'OrderCanceled', {}, { reason: 'x' })],
      target.status,
    )
    const closedTarget = orderOpened()
    const paid = applyAll([event(closedTarget.order, 'OrderClosed', {})], closedTarget.status)
    expect(issue(canceled, mergeOf(target.order, source.status, null))).toBe('order_closed')
    expect(issue(paid, mergeOf(closedTarget.order, source.status, null))).toBe('order_closed')
  })

  it('a closed or canceled source is not joined', () => {
    const target = orderOpened()
    const source = withDishes(1)
    const gone = applyAll(
      [event(source.order, 'OrderCanceled', {}, { reason: 'x' })],
      source.status,
    )
    expect(issue(gone, mergeOf(target.order, source.status, null))).toBe('order_closed')
  })

  it('the canceled source takes nothing more: adding, paying or reopening it is refused', () => {
    const target = withDishes(1)
    const source = withDishes(1)
    const e = mergeOf(target.order, source.status, null)
    const s = applyAll([e], source.status)
    const refused = (x: OrderEvent) => applyEvent(s, inOrder(x, s.lastSequence)).issue?.type
    expect(refused(event(source.order, 'ItemAdded', itemCopy()))).toBe('order_closed')
    expect(refused(event(source.order, 'PaymentRecorded', cashPaymentData(1000)))).toBe(
      'order_closed',
    )
    expect(refused(event(source.order, 'OrderReopened', {}, { reason: 'Prueba' }))).toBe(
      'order_not_closed',
    )
    expect(refused(event(source.order, 'OrderClosed', {}))).toBe('order_closed')
  })

  it('an empty source (just opened) joins with no dishes and is canceled', () => {
    const target = withDishes(1)
    const empty = orderOpened()
    const after = applyAll([mergeOf(target.order, empty.status, null)], empty.status)
    expect(after.status).toBe('canceled')
    const t = applyAll([mergeOf(target.order, empty.status, null)], target.status)
    expect(Object.keys(t.items)).toEqual(Object.keys(target.status.items))
  })
})

describe('OrdersMerged: the copy has to match the source', () => {
  it('a copy that leaves out a live dish, or adds an unknown one, is mismatched or not found', () => {
    const target = orderOpened()
    const source = withDishes(2)
    const full = mergeOf(target.order, source.status, null)
    const [first, second] = full.data.items
    const missing = event(
      target.order,
      'OrdersMerged',
      { source_order_id: source.order, items: [first as NonNullable<typeof first>] },
      { related: [source.order] },
    )
    expect(issue(source.status, missing)).toBe('mismatched_copy')
    const stranger = event(
      target.order,
      'OrdersMerged',
      {
        source_order_id: source.order,
        items: [
          first as NonNullable<typeof first>,
          second as NonNullable<typeof second>,
          { ...(second as NonNullable<typeof second>), item: itemCopy() },
        ],
      },
      { related: [source.order] },
    )
    expect(issue(source.status, stranger)).toBe('item_not_found')
  })

  it('a fully voided dish may travel as voided, keeping its gross and its void; never as live', () => {
    const target = orderOpened()
    const source = withDishes(2, 10_000, true)
    const [voidedCopy] = source.copies
    const s = applyAll(
      [
        event(
          source.order,
          'ItemVoided',
          {
            item_id: (voidedCopy as Copy).item_id,
            quantity: 1,
            already_prepared: false,
            ticket_id: null,
          },
          { reason: 'Prueba' },
        ),
      ],
      source.status,
    )
    // As the app builds it: only the live one.
    expect(issue(s, mergeOf(target.order, s, null))).toBeUndefined()
    // As «sent» it is refused by the schema: its units are all voided.
    const copyOf = (status: 'sent' | 'voided') =>
      event(
        target.order,
        'OrdersMerged',
        {
          source_order_id: s.id,
          items: Object.values(s.items).map((i) => ({
            item: itemCopy({ item_id: i.id, quantity: i.quantity }),
            status: i.status === 'voided' ? status : ('sent' as const),
            voided_quantity: i.voidedQuantity,
            added_by: i.addedBy,
          })),
        },
        { related: [s.id] },
      )
    expect(() => copyOf('sent')).toThrow(/anuladas no coinciden/)
    // As «voided» it goes: the target keeps the line, voided (money audit, 10-nov-2026).
    const withVoided = mergeOf(target.order, s, null)
    const all = event(
      target.order,
      'OrdersMerged',
      {
        ...withVoided.data,
        items: Object.values(s.items)
          .sort((a, b) => a.position - b.position)
          .map((i) => ({
            ...(withVoided.data.items[0] as NonNullable<(typeof withVoided.data.items)[0]>),
            item: {
              ...(withVoided.data.items[0] as NonNullable<(typeof withVoided.data.items)[0]>).item,
              item_id: i.id,
              product_id: i.productId,
              unit_price: i.unitPrice,
              name: i.name,
            },
            status: i.status as 'voided',
            voided_quantity: i.voidedQuantity,
            added_by: i.addedBy,
          })),
      },
      { related: [s.id] },
    )
    expect(issue(s, all)).toBeUndefined()
    const done = applyAll([all], target.status)
    expect(
      Object.values(done.items)
        .map((i) => i.status)
        .sort(),
    ).toEqual(['sent', 'voided'])
    // The old shape, only the live one, still replays.
    expect(issue(s, mergeOf(target.order, s, null))).toBeUndefined()
  })

  it('a different quantity, price, status or waiter in the copy is mismatched', () => {
    const target = orderOpened()
    const source = orderOpened()
    const twoCopies = itemCopy({ unit_price: 10_000, quantity: 3 })
    const sourceState = applyAll(
      [event(source.order, 'ItemAdded', twoCopies), sendItems(source.order, [twoCopies.item_id])],
      source.status,
    )
    const base = mergeOf(target.order, sourceState, null)
    const [row] = base.data.items
    const bad = (patch: object, itemPatch: object = {}) =>
      event(
        target.order,
        'OrdersMerged',
        {
          source_order_id: source.order,
          items: [
            {
              ...(row as NonNullable<typeof row>),
              ...patch,
              item: { ...(row as NonNullable<typeof row>).item, ...itemPatch },
            },
          ],
        },
        { related: [source.order] },
      )
    expect(issue(sourceState, bad({}, { quantity: 4 }))).toBe('mismatched_copy')
    expect(issue(sourceState, bad({}, { unit_price: 9_999 }))).toBe('mismatched_copy')
    expect(issue(sourceState, bad({ status: 'pending' }))).toBe('mismatched_copy')
    expect(issue(sourceState, bad({ added_by: newId() }))).toBe('mismatched_copy')
    expect(issue(sourceState, bad({ voided_quantity: 1 }))).toBe('mismatched_copy')
    expect(issue(sourceState, bad({}))).toBeUndefined()
  })

  it('a dish with units voided arrives with its voided units and its value', () => {
    const target = withDishes(1, 5_000)
    const source = orderOpened()
    const copy = itemCopy({ unit_price: 12_000, quantity: 3 })
    const s = applyAll(
      [
        event(source.order, 'ItemAdded', copy),
        sendItems(source.order, [copy.item_id]),
        event(
          source.order,
          'ItemVoided',
          { item_id: copy.item_id, quantity: 1, already_prepared: false, ticket_id: null },
          { reason: 'Prueba' },
        ),
      ],
      source.status,
    )
    const after = applyAll([mergeOf(target.order, s, null)], target.status)
    expect(after.items[copy.item_id]).toMatchObject({ quantity: 3, voidedQuantity: 1 })
    expect(orderTotals(after).net).toBe(orderTotals(target.status).net + orderTotals(s).net)
  })

  it('held dishes arrive held and the pending ones pending (the courses keep waiting)', () => {
    const target = orderOpened()
    const source = orderOpened()
    const dessert = itemCopy({ course: 'dessert' })
    const s = applyAll(
      [
        event(source.order, 'CourseHeld', { course: 'dessert' }),
        event(source.order, 'ItemAdded', dessert),
      ],
      source.status,
    )
    expect(s.items[dessert.item_id]?.status).toBe('held')
    const after = applyAll([mergeOf(target.order, s, null)], target.status)
    expect(after.items[dessert.item_id]?.status).toBe('held')
  })

  it('the waiter and the table of the target do not change; without `source_guests`, nor its people', () => {
    const target = withDishes(1)
    const source = withDishes(1)
    const after = applyAll([mergeOf(target.order, source.status, null)], target.status)
    expect(after.assignedWaiterId).toBe(target.status.assignedWaiterId)
    expect(after.guests).toBe(target.status.guests)
    expect(after.tableId).toBe(target.status.tableId)
  })

  it('what the target would have above the limit is refused, and the source is not canceled', () => {
    const target = orderOpened()
    const big = itemCopy({ unit_price: ORDER_TOTAL_LIMIT / 100, quantity: 100 })
    const bigState = applyAll([event(target.order, 'ItemAdded', big)], target.status)
    const source = withDishes(1, 1_000)
    const e = mergeOf(target.order, source.status, null)
    expect(issue(bigState, e)).toBe('total_exceeds')
    // The source side alone is fine: the hub would have refused the whole event.
    expect(issue(source.status, e)).toBeUndefined()
  })
})

describe('OrdersMerged: the joined note at its limit', () => {
  it('a joined note of exactly 500 characters is accepted, and 501 does not pass the schema', () => {
    const target = orderOpened()
    const source = withDishes(1)
    const sourceNote = 'x'.repeat(50)
    const s = applyAll([note(source.order, sourceNote)], source.status)
    const prefix = 'Mesa 5: '
    const own = 'a'.repeat(500 - ` · ${prefix}${sourceNote}`.length)
    const joined = joinOrderNotes(own, sourceNote, 'Mesa 5')
    expect(joined).toHaveLength(500)
    const t = applyAll([note(target.order, own)], target.status)
    const after = applyAll([mergeOf(target.order, s, joined)], t)
    expect(after.notes).toHaveLength(500)
    expect(() => mergeOf(target.order, s, `${joined}!`)).toThrow()
  })

  it('the same note in other capitals is not repeated; a piece of it is joined, so nothing is lost', () => {
    const target = orderOpened()
    const source = withDishes(1)
    const s = applyAll([note(source.order, 'SIN GLUTEN')], source.status)
    const t = applyAll([note(target.order, 'sin gluten')], target.status)
    const same = joinOrderNotes(t.notes, s.notes, 'Mesa 5')
    expect(same).toBe('sin gluten')
    expect(applyAll([mergeOf(target.order, s, same)], t).notes).toBe('sin gluten')
    // «sin» is a piece of «sin gluten» but not the same note: it is joined.
    const piece = applyAll([note(source.order, 'sin')], source.status)
    const joined = joinOrderNotes(t.notes, piece.notes, 'Mesa 5')
    expect(joined).toBe('sin gluten · Mesa 5: sin')
    expect(applyAll([mergeOf(target.order, piece, joined)], t).notes).toBe(joined)
  })

  it('a target note changed meanwhile is not overwritten: the join is refused and tried again', () => {
    const target = orderOpened()
    const source = withDishes(1)
    const s = applyAll([note(source.order, 'sin gluten')], source.status)
    const before = applyAll([note(target.order, 'cumpleaños')], target.status)
    const joined = joinOrderNotes(before.notes, s.notes, 'Mesa 5')
    const e = mergeOf(target.order, s, joined)
    const changed = applyAll([note(target.order, 'otra cosa')], target.status)
    expect(issue(changed, e)).toBe('mismatched_copy')
    // And a join that drops the target note, or has none while there is one.
    expect(issue(before, mergeOf(target.order, s, 'Mesa 5: sin gluten'))).toBe('mismatched_copy')
    expect(issue(before, mergeOf(target.order, s, null))).toBe('mismatched_copy')
    expect(issue(before, e)).toBeUndefined()
  })

  it('a note with spaces around it is joined trimmed and never loses the source one', () => {
    const target = orderOpened()
    const source = withDishes(1)
    const s = applyAll([note(source.order, '  alérgico  ')], source.status)
    const joined = joinOrderNotes(null, s.notes, 'Mesa 5')
    expect(joined).toBe('Mesa 5: alérgico')
    expect(applyAll([mergeOf(target.order, s, joined)], target.status).notes).toBe(
      'Mesa 5: alérgico',
    )
  })
})

describe('OrdersMerged: any order of the log gives the same orders', () => {
  /** Every permutation of a few events, rebuilt by sequence. */
  function permutations<T>(list: T[]): T[][] {
    if (list.length <= 1) return [list]
    return list.flatMap((x, i) =>
      permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest]),
    )
  }

  it('rebuilding either order from a shuffled log gives the same state', () => {
    const [source, target] = [newId(), newId()]
    const dish = itemCopy({ unit_price: 8_000 })
    const log = [
      event(
        source,
        'OrderOpened',
        { channel: 'dine_in', table_id: newId(), guests: 2 },
        { sequence: 1 },
      ),
      event(source, 'ItemAdded', dish, { sequence: 2 }),
      { ...note(source, 'sin gluten'), sequence: 3 },
      event(
        target,
        'OrderOpened',
        { channel: 'dine_in', table_id: newId(), guests: 1 },
        { sequence: 4 },
      ),
      event(
        target,
        'OrdersMerged',
        {
          source_order_id: source,
          items: [{ item: dish, status: 'pending', voided_quantity: 0, added_by: WAITER }],
          order_note: 'Mesa 5: sin gluten',
        },
        { related: [source], sequence: 5 },
      ),
    ]
    const sorted = (id: string) => JSON.stringify(rebuild(log, id))
    for (const order of permutations(log)) {
      expect(JSON.stringify(rebuild(order, target))).toBe(sorted(target))
      expect(JSON.stringify(rebuild(order, source))).toBe(sorted(source))
    }
    expect(rebuild(log, target)?.notes).toBe('Mesa 5: sin gluten')
    expect(rebuild(log, source)?.status).toBe('canceled')
  })

  it('a note changed on the source after the join is refused and the target keeps the joined one', () => {
    const [source, target] = [newId(), newId()]
    const base = [
      event(
        source,
        'OrderOpened',
        { channel: 'dine_in', table_id: newId(), guests: 2 },
        { sequence: 1 },
      ),
      event(
        target,
        'OrderOpened',
        { channel: 'dine_in', table_id: newId(), guests: 1 },
        { sequence: 2 },
      ),
      event(
        target,
        'OrdersMerged',
        { source_order_id: source, items: [], order_note: null },
        { related: [source], sequence: 3 },
      ),
    ]
    const late = { ...note(source, 'tarde'), sequence: 4 }
    expect(rebuild([...base, late], source)?.notes).toBeNull()
    expect(rebuild([...base, late], target)?.notes).toBeNull()
  })
})
