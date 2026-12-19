import { describe, expect, it } from 'vitest'
import { permissionFor } from '../access/permissions'
import { type OrderEvent, validateNewEvent } from '../events/order'
import { newId } from '../id'
import { report, tipPoolBalance, tipPoolMovements } from '../reports/report'
import { cardPaymentData, cashPaymentData, DEVICE, event, TIME, WAITER } from '../testing/factory'
import { applyAll, orderOpened } from '../testing/helpers'
import { shiftReconciliation } from './shift'

// The register's pending items closed for Phase 1 (docs/DINERO.md#caja and #fondo-de-propinas):
// partial withdrawals, voiding a mistaken movement, the drawer opened without a sale, a payment
// void without its payment, and the tip pool carried from day to day.

const shift = newId()
const register = newId()
const shiftEvent = <T extends OrderEvent['type']>(type: T, data: never, extras = {}) =>
  event(shift, type, data, { aggregate_type: 'register_shift', ...extras } as never)
const open = (base: number) => shiftEvent('ShiftOpened', { register_id: register, base } as never)
type Kind = 'cash_in' | 'cash_out' | 'tip_payout' | 'withdrawal'
const move = (type: Kind, amount: number, id = newId(), extras = {}) =>
  shiftEvent(
    'CashMovementRecorded',
    {
      movement_id: id,
      type,
      amount,
      description: type === 'withdrawal' ? 'A la caja fuerte' : 'Prueba',
      to_whom: type === 'tip_payout' ? 'Equipo' : null,
      days: type === 'tip_payout' ? ['2026-10-24'] : [],
    } as never,
    extras,
  )
const voidMove = (id: string, extras = {}) =>
  shiftEvent('CashMovementVoided', { movement_id: id } as never, { reason: 'Error', ...extras })
const pay = (amount: number, fields = {}, extras = {}) =>
  event(
    newId(),
    'PaymentRecorded',
    cashPaymentData(amount, { register_shift_id: shift, ...fields }),
    extras,
  )

describe('the new register events: schema', () => {
  const base = {
    id: newId(),
    schema_version: 1,
    aggregate_type: 'register_shift',
    aggregate_id: newId(),
    related: [],
    session_id: null,
    user_id: WAITER,
    device_id: DEVICE,
    authorization_id: null,
    reason: 'Cambiar un billete',
    device_time: TIME,
    hub_estimated_time: TIME,
    base_sequence: 0,
  }

  it('the drawer without a sale and voiding a movement require a reason', () => {
    for (const [type, data] of [
      ['CashDrawerOpened', {}],
      ['CashMovementVoided', { movement_id: newId() }],
    ] as const) {
      expect(validateNewEvent({ ...base, type, data }).ok).toBe(true)
      expect(validateNewEvent({ ...base, type, data, reason: null }).ok).toBe(false)
      // A register event does not name orders.
      expect(validateNewEvent({ ...base, type, data, related: [newId()] }).ok).toBe(false)
    }
  })

  it('a withdrawal says where it went and takes neither to whom nor days', () => {
    const data = {
      movement_id: newId(),
      type: 'withdrawal',
      amount: 500_000,
      description: 'Caja fuerte',
    }
    expect(
      validateNewEvent({
        ...base,
        type: 'CashMovementRecorded',
        data: { ...data, to_whom: null, days: [] },
      }).ok,
    ).toBe(true)
    expect(
      validateNewEvent({
        ...base,
        type: 'CashMovementRecorded',
        data: { ...data, to_whom: 'Ana', days: [] },
      }).ok,
    ).toBe(false)
  })

  it('an audited action belongs to the system and names no order', () => {
    const audit = {
      ...base,
      type: 'ActionAudited',
      aggregate_type: 'system',
      reason: null,
      data: { action: 'z_report_reprinted', target_id: newId(), detail: null },
    }
    expect(validateNewEvent(audit).ok).toBe(true)
    expect(validateNewEvent({ ...audit, aggregate_type: 'order' }).ok).toBe(false)
    expect(validateNewEvent({ ...audit, data: { ...audit.data, action: 'other' } }).ok).toBe(false)
    // No device creates it: only the hub, when it does the action.
    expect(permissionFor(audit as never)).toBeNull()
  })

  it('the card closes per provider add up to what is reported, without repeating a provider', () => {
    const count = (providers: unknown) => ({
      ...base,
      type: 'CashCountRecorded',
      reason: null,
      data: {
        cash_count_id: newId(),
        tally: [],
        counted_cash: 0,
        others: [{ method: 'card', custom_method_id: null, reported: 30_000, providers }],
      },
    })
    const bold = { provider: 'bold', reported: 20_000 }
    const redeban = { provider: 'redeban', reported: 10_000 }
    expect(validateNewEvent(count([bold, redeban])).ok).toBe(true)
    expect(validateNewEvent(count([bold, { ...redeban, reported: 9_000 }])).ok).toBe(false)
    expect(validateNewEvent(count([bold, bold])).ok).toBe(false)
    expect(validateNewEvent(count(undefined)).ok).toBe(true)
  })
})

describe('shiftReconciliation: withdrawals, voided movements, drawer and orphan voids', () => {
  it('a partial withdrawal leaves the drawer: base 200.000 + 300.000 cash − 250.000 = 250.000', () => {
    const r = shiftReconciliation([open(200_000), pay(300_000), move('withdrawal', 250_000)], shift)
    expect(r?.cash.withdrawals).toBe(250_000)
    expect(r?.cash.expected).toBe(250_000)
  })

  it('a voided movement stays listed but no longer moves the cash (nor twice)', () => {
    const id = newId()
    const r = shiftReconciliation(
      [
        open(100_000),
        move('cash_out', 30_000, id),
        voidMove(id),
        voidMove(id),
        move('cash_out', 3_000),
      ],
      shift,
    )
    expect(r?.cash.cashOut).toBe(3_000)
    expect(r?.cash.expected).toBe(97_000)
    expect(r?.movements.map((m) => [m.amount, m.voided?.reason ?? null])).toEqual([
      [30_000, 'Error'],
      [3_000, null],
    ])
  })

  it('a movement of another shift is not voided here', () => {
    const id = newId()
    const other = event(newId(), 'CashMovementVoided', { movement_id: id }, {
      aggregate_type: 'register_shift',
      reason: 'Error',
    } as never)
    const r = shiftReconciliation([open(0), move('cash_in', 5_000, id), other], shift)
    expect(r?.cash.expected).toBe(5_000)
  })

  it('the drawer opened without a sale is listed and moves nothing', () => {
    const opened = shiftEvent('CashDrawerOpened', {} as never, { reason: 'Cambiar un billete' })
    const r = shiftReconciliation([open(50_000), opened], shift)
    expect(r?.drawerOpenings).toEqual([
      { eventId: opened.id, reason: 'Cambiar un billete', userId: WAITER, time: TIME },
    ])
    expect(r?.cash.expected).toBe(50_000)
  })

  it('a payment void without its payment is warned about instead of subtracting nothing', () => {
    const voided = event(
      newId(),
      'PaymentVoided',
      { payment_id: newId(), register_shift_id: shift },
      { reason: 'Error' },
    )
    const r = shiftReconciliation([open(10_000), voided], shift)
    expect(r?.orphanVoids.map((o) => o.eventId)).toEqual([voided.id])
    expect(r?.cash.expected).toBe(10_000)
  })
})

describe('tip pool carried from day to day', () => {
  const day = (business_day: string) => ({ business_day })
  const tipPayout = (amount: number, d: string, id = newId()) =>
    move('tip_payout', amount, id, day(d))

  it('a card tip paid out another day does not leave that day negative', () => {
    const events = [
      pay(50_000, { tip: 5_000 }, day('2026-10-24')),
      event(
        newId(),
        'PaymentRecorded',
        cardPaymentData(40_000, { tip: 4_000, register_shift_id: shift }),
        day('2026-10-24'),
      ),
      tipPayout(9_000, '2026-10-25'),
    ]
    const opening = tipPoolBalance(events.filter((e) => e.business_day < '2026-10-25'))
    expect(opening).toBe(9_000)
    const r = report({
      from: '2026-10-25',
      until: '2026-10-25',
      closings: [],
      related: [],
      events,
      config: { sales_by_waiter: 'added_by', rounding_mode: 'half_up' },
      tipPoolOpening: opening,
    })
    expect(r.tipPool).toEqual({ opening: 9_000, tips: 0, paidOut: 9_000, balance: 0 })
  })

  it('a voided payout returns to the pool on the day of the void', () => {
    const id = newId()
    const events = [
      pay(10_000, { tip: 2_000 }, day('2026-10-24')),
      tipPayout(2_000, '2026-10-24', id),
      voidMove(id, day('2026-10-25')),
    ]
    expect(tipPoolMovements(events, (e) => e.business_day === '2026-10-24')).toEqual({
      tips: 2_000,
      paidOut: 2_000,
    })
    expect(tipPoolMovements(events, (e) => e.business_day === '2026-10-25')).toEqual({
      tips: 0,
      paidOut: -2_000,
    })
    expect(tipPoolBalance(events)).toBe(2_000)
  })

  it('the tip of a voided payment leaves the pool; what the hub did not apply does not count', () => {
    const p = pay(10_000, { tip: 1_000 })
    const voided = event(
      p.aggregate_id,
      'PaymentVoided',
      { payment_id: p.data.payment_id, register_shift_id: shift },
      { reason: 'Error' },
    )
    const unapplied = { ...pay(5_000, { tip: 500 }), unapplied: true as const }
    expect(tipPoolBalance([p, voided, unapplied])).toBe(0)
  })

  it('the report warns about a payment void whose payment is not among the events', () => {
    const voided = event(
      newId(),
      'PaymentVoided',
      { payment_id: newId(), register_shift_id: shift },
      {
        reason: 'Error',
      },
    )
    const r = report({
      from: '2026-10-24',
      until: '2026-10-24',
      closings: [],
      related: [],
      events: [voided],
      config: { sales_by_waiter: 'added_by', rounding_mode: 'half_up' },
    })
    expect(r.orphanVoids.map((o) => o.eventId)).toEqual([voided.id])
  })
})

describe('permissions of the new actions', () => {
  it('removing a comp needs «Dar cortesías»; removing a discount, «Dar descuentos»', () => {
    const { order, status } = orderOpened()
    const item = newId()
    const comp = newId()
    const discount = newId()
    const state = applyAll(
      [
        event(order, 'ItemAdded', {
          item_id: item,
          product_id: newId(),
          variant_id: null,
          name: 'Cerveza',
          unit_price: 14_900,
          tax_type: 'inc',
          rate: 800,
          quantity: 2,
          guest: null,
          course: null,
          modifiers: [],
          notes: null,
          catalog_version: 1,
          price_channel_id: null,
        }),
        event(
          order,
          'DiscountApplied',
          {
            discount_id: comp,
            scope: 'item',
            rule: 'comp',
            value: 14_900,
            unit_count: 1,
            amounts: [{ item_id: item, amount: 14_900 }],
          },
          { reason: 'Cumpleaños' },
        ),
        event(
          order,
          'DiscountApplied',
          {
            discount_id: discount,
            scope: 'order',
            rule: 'value',
            value: 1_000,
            unit_count: null,
            amounts: [{ item_id: item, amount: 1_000 }],
          },
          { reason: 'Demora' },
        ),
      ],
      status,
    )
    const removal = (id: string) =>
      event(order, 'DiscountRemoved', { discount_id: id }, { reason: 'Error' })
    expect(permissionFor(removal(comp), state)).toBe('comp')
    expect(permissionFor(removal(discount), state)).toBe('apply_discount')
    expect(permissionFor(removal(comp))).toBe('apply_discount')
    expect(permissionFor(shiftEvent('CashDrawerOpened', {} as never, { reason: 'Billete' }))).toBe(
      'open_drawer_no_sale',
    )
    expect(permissionFor(voidMove(newId()))).toBe('cash_movement')
  })
})
