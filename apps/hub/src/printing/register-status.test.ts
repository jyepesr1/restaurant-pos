import { newId, otherMethodsReconciliation } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { item } from '../access/hub-setup'
import { type Device, setupPrinting } from './printing-setup'

// `POST /api/register/status` (task «Caja y dinero»): the tip pool carried from day to day, the
// shift's money in quarantine or rejected, the day's failed sign-ins and the closes of earlier
// shifts of the day (to split the card terminal's close). And `POST /api/register/checkout-order`.

const asShift = { aggregate_type: 'register_shift' }

function world() {
  const t = setupPrinting()
  const register = t.device('cashier', 'register')
  const register2 = t.device('admin', 'register')
  const waiter = t.device('waiter')
  const shift = newId()
  expect(
    register.submit(
      shift,
      'ShiftOpened',
      { register_id: register.connection.deviceId, base: 100_000 },
      asShift,
    ).status,
  ).toBe('confirmed')
  const order = t.open(waiter)
  expect(waiter.submit(order, 'ItemAdded', { ...item(), unit_price: 40_000 }).status).toBe(
    'confirmed',
  )
  const payment = (method: 'cash' | 'nequi', amount: number, tip = 0, onShift = shift) => ({
    payment_id: newId(),
    check_id: null,
    register_shift_id: onShift,
    method,
    amount,
    tip,
    tendered: method === 'cash' ? amount + tip : null,
    change: method === 'cash' ? 0 : null,
    rounding_adjustment: 0,
    rounding: null,
    cardTerminal: null,
    charge_reference: null,
  })
  const status = (e: Device = register, extra: Record<string, unknown> = { shift_id: shift }) =>
    t.post('/api/register/status', { ...e.sessionBody, ...extra }, e.token)
  return { t, register, register2, waiter, shift, order, payment, status }
}

describe('POST /api/register/status', () => {
  it('only whoever charges, closes or moves cash; a waiter gets 403', async () => {
    const w = world()
    expect((await w.status()).statusCode).toBe(200)
    expect((await w.status(w.waiter)).statusCode).toBe(403)
    expect((await w.t.post('/api/register/status', w.register.sessionBody)).statusCode).toBe(401)
    expect((await w.status(w.register, { shift_id: 'x' })).statusCode).toBe(400)
  })

  it('the tip pool: the tips charged minus what was paid out', async () => {
    const w = world()
    expect(
      w.register.submit(w.order, 'PaymentRecorded', w.payment('nequi', 10_000, 3_000)).status,
    ).toBe('confirmed')
    expect(
      w.register.submit(
        w.shift,
        'CashMovementRecorded',
        {
          movement_id: newId(),
          type: 'tip_payout',
          amount: 1_000,
          description: 'Propinas',
          to_whom: 'Equipo',
          days: ['2026-10-24'],
        },
        asShift,
      ).status,
    ).toBe('confirmed')
    expect((await w.status()).json().tip_pool).toBe(2_000)
  })

  it('the money of the shift the hub did not take: rejected and in quarantine', async () => {
    const w = world()
    // Another register charges on this shift: rejected (other_register_shift).
    const rejected = w.register2.submit(w.order, 'PaymentRecorded', w.payment('cash', 5_000, 500))
    expect(rejected.status).toBe('rejected')
    // A payment of a revoked device, from before revoking it: in quarantine (inserted as the hub
    // would leave it).
    const quarantined = {
      id: newId(),
      type: 'PaymentRecorded',
      aggregate_id: w.order,
      data: w.payment('nequi', 7_000),
    }
    w.t.db
      .prepare(
        `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
         VALUES (?, ?, ?, 'revoked_device', ?, ?)`,
      )
      .run(
        w.t.restaurantId,
        quarantined.id,
        w.register.connection.deviceId,
        JSON.stringify(quarantined),
        w.t.clock(),
      )
    // Another shift's rejected payment is not this shift's.
    w.register2.submit(w.order, 'PaymentRecorded', w.payment('cash', 1_000, 0, newId()))
    const held = (await w.status()).json().held_payments
    expect(held).toHaveLength(2)
    expect(held).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'rejected',
          type: 'PaymentRecorded',
          order_id: w.order,
          method: 'cash',
          amount: 5_000,
          tip: 500,
          reason: 'other_register_shift',
        }),
        expect.objectContaining({
          event_id: quarantined.id,
          kind: 'quarantined',
          method: 'nequi',
          amount: 7_000,
          reason: 'revoked_device',
        }),
      ]),
    )
    // Without a shift, there is nothing to list.
    expect((await w.status(w.register, {})).json().held_payments).toEqual([])
  })

  it('a held payment with amounts that are not whole pesos shows $0, never breaks the close', async () => {
    const w = world()
    const bad = {
      id: newId(),
      type: 'PaymentRecorded',
      aggregate_id: w.order,
      data: { ...w.payment('nequi', 0), amount: 1.5, tip: 1e300 },
    }
    w.t.db
      .prepare(
        `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
         VALUES (?, ?, ?, 'revoked_device', ?, ?)`,
      )
      .run(
        w.t.restaurantId,
        bad.id,
        w.register.connection.deviceId,
        JSON.stringify(bad),
        w.t.clock(),
      )
    expect((await w.status()).json().held_payments).toEqual([
      expect.objectContaining({ event_id: bad.id, amount: 0, tip: 0 }),
    ])
  })

  it('the failed sign-ins of the day on this PC', async () => {
    const w = world()
    const { connection } = w.t.pair('waiter', 'Celular 3')
    w.t.access.startSession(connection, '0000')
    const failures = (await w.status()).json().sign_in_failures
    expect(failures).toEqual([
      expect.objectContaining({
        kind: 'pin',
        label: 'PIN que no es de nadie',
        device_name: 'Celular 3',
        locked: false,
      }),
    ])
  })

  it('the closes of earlier shifts of the day, with each provider of the card', async () => {
    const w = world()
    const earlier = newId()
    const r2 = w.register2
    expect(
      r2.submit(earlier, 'ShiftOpened', { register_id: r2.connection.deviceId, base: 0 }, asShift)
        .status,
    ).toBe('confirmed')
    const cashCount = newId()
    expect(
      r2.submit(
        earlier,
        'CashCountRecorded',
        {
          cash_count_id: cashCount,
          tally: [],
          counted_cash: 0,
          others: [
            {
              method: 'card',
              custom_method_id: null,
              reported: 30_000,
              providers: [
                { provider: 'bold', reported: 20_000 },
                { provider: 'redeban', reported: 10_000 },
              ],
            },
          ],
        },
        asShift,
      ).status,
    ).toBe('confirmed')
    const reconciliation = w.t.hub.reconciliation(earlier)
    const count = reconciliation?.cashCounts.find((c) => c.id === cashCount)
    if (!reconciliation || !count) throw new Error('missing count')
    const others = otherMethodsReconciliation(reconciliation, count).map((o) => ({
      method: o.method,
      custom_method_id: o.customMethodId,
      expected: o.expected,
      reported: o.reported,
      variance: o.variance,
    }))
    const closed = r2.submit(
      earlier,
      'ShiftClosed',
      {
        cash_count_id: cashCount,
        expected_cash: 0,
        counted_cash: 0,
        variance: 0,
        justification: 'Prueba',
        other_methods: others,
      },
      asShift,
    )
    expect(closed.status, JSON.stringify(closed.result)).toBe('confirmed')
    const closes = (await w.status()).json().earlier_closes_today
    expect(closes).toEqual([
      {
        shift_id: earlier,
        register_id: r2.connection.deviceId,
        closed_at: expect.any(String),
        others: [
          {
            method: 'card',
            custom_method_id: null,
            reported: 30_000,
            providers: [
              { provider: 'bold', reported: 20_000 },
              { provider: 'redeban', reported: 10_000 },
            ],
          },
        ],
      },
    ])
    // The shift asked about is never among the earlier ones.
    expect((await w.status(r2, { shift_id: earlier })).json().earlier_closes_today).toEqual([])
  })
})

describe('POST /api/register/checkout-order', () => {
  it('saves the order without repeats; refuses an unknown method; only manage_devices', async () => {
    const w = world()
    const admin = w.register2
    const save = (order: unknown, e: Device = admin) =>
      w.t.post('/api/register/checkout-order', { ...e.sessionBody, order }, e.token)
    const r = await save(['nequi', 'cash', 'nequi', 'card'])
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ checkout_order: ['nequi', 'cash', 'card'] })
    const config = await w.t.post('/api/register/config', admin.sessionBody, admin.token)
    expect(config.json().checkout_order).toEqual(['nequi', 'cash', 'card'])
    expect((await save(['bitcoin'])).statusCode).toBe(400)
    expect((await save([newId()])).statusCode).toBe(400)
    expect((await save(['cash'], w.register)).statusCode).toBe(403)
  })
})
