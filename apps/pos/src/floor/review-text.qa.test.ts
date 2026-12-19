import type { OrderState } from '@pos/core'
import { describe, expect, it } from 'vitest'
import {
  changeOf,
  conflictText,
  pendingOf,
  quarantineText,
  type Review,
  type ReviewConflict,
  type ReviewEntry,
  type ReviewQuarantine,
  rejectionText,
  settledOf,
  whoAndWhen,
} from './review-text'
import { testCatalog } from './testing'

// QA of the review texts: garbage events, odd reasons and types never break the sentences, and
// nothing in them reads as «undefined», «NaN» or «[object Object]».

const catalog = testCatalog()
const TYPES = [
  'OrderOpened',
  'ItemAdded',
  'ItemChanged',
  'ItemRemoved',
  'ItemVoided',
  'ItemsSent',
  'ItemsMoved',
  'OrderMovedTable',
  'TablesMerged',
  'OrdersMerged',
  'DiscountApplied',
  'DiscountRemoved',
  'PaymentRecorded',
  'PaymentVoided',
  'RefundRecorded',
  'OrderClosed',
  'OrderReopened',
  'OrderCanceled',
  'ProductSoldOut',
  'ProductAvailable',
  'TableMarkedDirty',
  'ShiftOpened',
  'CashMovementRecorded',
  'SomethingNew',
  null,
]
const GARBAGE: unknown[] = [
  null,
  undefined,
  0,
  'x',
  [],
  [1],
  {},
  { data: null },
  { data: 'x' },
  { data: [] },
  { data: { quantity: 'dos', name: 42, amount: 'mil', method: {}, item_id: 7, payment_id: [] } },
  { data: { quantity: Number.NaN, amount: Infinity, tip: -5, name: '   ' } },
]
const order = (): OrderState =>
  ({
    id: 'O',
    channel: 'dine_in',
    tableId: null,
    mergedTables: [],
    status: 'open',
    dayNumber: null,
    items: {},
    payments: {},
  }) as unknown as OrderState
const entry = (
  type: string | null,
  event: unknown,
  o: OrderState | null = order(),
): ReviewEntry => ({
  event_id: 'E',
  type,
  order_id: o ? 'O' : null,
  order: o,
  event,
  user_name: null,
  device_name: null,
  at: 'not a date',
})
const BAD = /undefined|NaN|\[object|Infinity|null/

describe('review texts never break', () => {
  it('every type with every kind of garbage gives clean sentences', () => {
    for (const type of TYPES)
      for (const event of GARBAGE)
        for (const o of [order(), null]) {
          const what = changeOf(entry(type, event, o), catalog)
          expect([type, what]).toEqual([type, expect.any(String)])
          expect([type, what]).toEqual([type, expect.not.stringMatching(BAD)])
        }
  })

  it('a conflict of any kind, unapplied or not, with garbage, has what / why / todo', () => {
    for (const kind of [
      'duplicate_table',
      'table_locked',
      'item_moved',
      'price_mismatch',
      'order_closed',
      'unknown_table',
      'table_archived',
      'other',
      '',
    ]) {
      for (const unapplied of [true, false])
        for (const event of GARBAGE) {
          const c: ReviewConflict = {
            ...entry('ItemAdded', event),
            id: 'C',
            conflict: kind,
            description: kind === 'price_mismatch' ? 'Precio. Otra cosa' : '',
            unapplied,
            reviewed: null,
          }
          const t = conflictText(c, catalog)
          expect(t.what).toEqual(expect.any(String))
          expect(t.why).not.toMatch(BAD)
        }
    }
  })

  it('a quarantine or rejection reason that is a property of Object is not taken for a known one', () => {
    for (const reason of ['constructor', 'toString', '__proto__', 'hasOwnProperty', '']) {
      const q: ReviewQuarantine = {
        ...entry('ItemAdded', {}),
        reason,
        money: false,
        resolved: null,
      }
      expect(quarantineText(q, catalog).why, reason).not.toMatch(/function|\[native|object Object/i)
      expect(rejectionText({ ...entry('ItemAdded', {}), reason }, catalog).why, reason).not.toMatch(
        /function|\[native|object Object/i,
      )
    }
  })

  it('a payment id named like an Object property does not break the sentence', () => {
    for (const id of ['constructor', 'toString', '__proto__'])
      expect(
        () => changeOf(entry('PaymentVoided', { data: { payment_id: id } }), catalog),
        id,
      ).not.toThrow()
  })

  it('an item named like an Object property does not borrow its name', () => {
    const o = order()
    const what = changeOf(
      entry('ItemVoided', { data: { item_id: 'constructor', quantity: 1 } }, o),
      catalog,
    )
    expect(what).toContain('un producto')
  })

  it('whoAndWhen leaves out an invalid date and empty names', () => {
    expect(whoAndWhen(entry('ItemAdded', {}))).toBe('')
    expect(
      whoAndWhen({ ...entry('ItemAdded', {}), user_name: '', device_name: 'PC', at: '' }),
    ).toBe('PC')
  })

  it('a conflict whose order is gone does not claim there is nothing to do', () => {
    const c: ReviewConflict = {
      ...entry('OrderOpened', { type: 'OrderOpened', aggregate_type: 'order', data: {} }, null),
      id: 'C',
      conflict: 'duplicate_table',
      description: 'dos pedidos',
      unapplied: false,
      reviewed: null,
    }
    expect(conflictText(c, catalog).todo).not.toBe('Ya no está abierta: no hay que hacer nada.')
  })

  it('pendingOf and settledOf are a partition and keep order', () => {
    const r = {
      conflicts: [
        { reviewed: null, id: 'a' },
        { reviewed: { at: 'x', by: null }, id: 'b' },
        { reviewed: null, id: 'c' },
      ],
      quarantined: [],
      rejected: [],
      pending: 2,
      can_discard: false,
    } as unknown as Review
    expect(pendingOf(r).conflicts.map((c) => c.id)).toEqual(['a', 'c'])
    expect(settledOf(r).conflicts.map((c) => c.id)).toEqual(['b'])
  })
})
