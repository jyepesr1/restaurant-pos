import { newId, type OrderEvent, report } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { cashPaymentData, event, itemCopy } from '../../core/src/testing/factory'
import { reportData } from './hub/report'
import { MemoryStore } from './hub/store'
import { SqliteStore } from './hub/store-sqlite'
import { enumerate, load } from './testing/histories'
import { sqliteDatabase } from './testing/setup'

// Reports after joining two checks (`OrdersMerged`, owner 10-nov-2026): the source is canceled by
// the join, not by anybody, so it is not an annulment and its sales are not counted twice: they
// come with the target when it closes. Hand-built histories, in both stores.

const D24 = '2026-10-24'
const ANA = newId()
const LUIS = newId()
const ADDED_BY = { sales_by_waiter: 'added_by', rounding_mode: 'half_up' } as const
const ASSIGNED = { sales_by_waiter: 'assigned_waiter', rounding_mode: 'half_up' } as const

const both = (events: OrderEvent[]) => {
  const memory = new MemoryStore()
  const { db, restaurantId } = sqliteDatabase()
  const sqlite = new SqliteStore(db, restaurantId)
  const list = enumerate(events)
  load(memory, list)
  load(sqlite, list)
  return [memory, sqlite] as const
}

const open = (id: string, user: string, guests = 2) =>
  event(id, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests }, { user_id: user })
const send = (id: string, itemId: string) =>
  event(id, 'ItemsSent', {
    tickets: [{ ticket_id: newId(), station_id: newId(), item_ids: [itemId] }],
  })

type Copy = ReturnType<typeof itemCopy>

/** Luis's table (source) with a spritz and Ana's (target) with a pizza, joined and paid at Ana's. */
function joined(orderNote: string | null = null) {
  const target = newId()
  const source = newId()
  const pizza = itemCopy({ name: 'Pizza', unit_price: 30_000, product_id: newId() })
  const spritz = itemCopy({ name: 'Spritz', unit_price: 20_000, quantity: 2, product_id: newId() })
  const merge = (s: Copy) =>
    event(
      target,
      'OrdersMerged',
      {
        source_order_id: source,
        items: [{ item: s, status: 'sent', voided_quantity: 0, added_by: LUIS }],
        ...(orderNote !== null ? { order_note: orderNote } : {}),
      },
      { related: [source] },
    )
  const events = [
    open(target, ANA),
    open(source, LUIS, 3),
    event(target, 'ItemAdded', pizza, { user_id: ANA }),
    event(source, 'ItemAdded', spritz, { user_id: LUIS }),
    send(target, pizza.item_id),
    send(source, spritz.item_id),
    merge(spritz),
    event(target, 'PaymentRecorded', cashPaymentData(70_000)),
    event(target, 'OrderClosed', {}),
  ]
  return { target, source, pizza, spritz, events }
}

describe('reports with a joined check', () => {
  it('the join is not an annulment: no cancellation, no void, and the source has no sale', () => {
    const j = joined()
    for (const a of both(j.events)) {
      const r = report({ ...reportData(a, D24, D24), config: ADDED_BY })
      expect(r.cancellations).toEqual([])
      expect(r.voids).toEqual([])
      expect(r.sales.voided).toBe(0)
      expect(r.sales.net).toBe(70_000)
      // One check, not two: the source was never closed.
      expect(r.sales.checks).toBe(1)
    }
  })

  it('products are not duplicated: each one once, with the units of the joined check', () => {
    const j = joined()
    for (const a of both(j.events)) {
      const r = report({ ...reportData(a, D24, D24), config: ADDED_BY })
      expect(r.byProduct.map((p) => [p.name, p.units, p.net]).sort()).toEqual([
        ['Pizza', 1, 30_000],
        ['Spritz', 2, 40_000],
      ])
    }
  })

  it('by waiter «added_by»: each one keeps what they took; «assigned»: all to the target waiter', () => {
    const j = joined()
    for (const a of both(j.events)) {
      const added = report({ ...reportData(a, D24, D24), config: ADDED_BY })
      expect(added.byWaiter.map((w) => [w.userId, w.net]).sort()).toEqual(
        [
          [ANA, 30_000],
          [LUIS, 40_000],
        ].sort(),
      )
      const assigned = report({ ...reportData(a, D24, D24), config: ASSIGNED })
      expect(assigned.byWaiter).toHaveLength(1)
      expect(assigned.byWaiter[0]).toMatchObject({ userId: ANA, net: 70_000 })
    }
  })

  it('the joined note does not change any figure', () => {
    const withNote = joined('Mesa 5: alérgico al maní')
    const without = joined()
    for (const [a, b] of [
      [both(withNote.events)[0], both(without.events)[0]],
      [both(withNote.events)[1], both(without.events)[1]],
    ] as const) {
      const x = report({ ...reportData(a, D24, D24), config: ADDED_BY })
      const y = report({ ...reportData(b, D24, D24), config: ADDED_BY })
      expect(x.sales).toEqual(y.sales)
    }
  })

  it('a void after the join counts once, on the target, with the product it had', () => {
    const j = joined()
    const voided = event(
      j.target,
      'ItemVoided',
      { item_id: j.spritz.item_id, quantity: 1, already_prepared: false, ticket_id: null },
      { reason: 'Se cayó' },
    )
    // Before paying: the void goes right after the join.
    const events = [
      ...j.events.slice(0, 7),
      voided,
      event(j.target, 'PaymentRecorded', cashPaymentData(50_000)),
      event(j.target, 'OrderClosed', {}),
    ]
    for (const a of both(events)) {
      const r = report({ ...reportData(a, D24, D24), config: ADDED_BY })
      expect(r.voids).toEqual([
        expect.objectContaining({ name: 'Spritz', units: 1, value: 20_000, orderId: j.target }),
      ])
      expect(r.cancellations).toEqual([])
      expect(r.sales.net).toBe(50_000)
    }
  })

  it('a join that is not closed yet adds no sales on its own', () => {
    const j = joined()
    const open = j.events.slice(0, 7)
    for (const a of both(open)) {
      const r = report({ ...reportData(a, D24, D24), config: ADDED_BY })
      expect(r.sales.net).toBe(0)
      expect(r.sales.checks).toBe(0)
      expect(r.cancellations).toEqual([])
    }
  })

  it('a real cancellation of the joined check does count, once, with the sum of both', () => {
    const j = joined()
    const events = [
      ...j.events.slice(0, 7),
      event(j.target, 'OrderCanceled', {}, { reason: 'Se fueron' }),
    ]
    for (const a of both(events)) {
      const r = report({ ...reportData(a, D24, D24), config: ADDED_BY })
      expect(r.cancellations).toHaveLength(1)
      expect(r.cancellations[0]).toMatchObject({ orderId: j.target, value: 70_000 })
    }
  })
})
