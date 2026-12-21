import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { item } from '../access/hub-setup'
import { setupPrinting } from './printing-setup'

// QA of the rescue of held money: the length of the id the store keeps, and the discard of a held
// copy that is later sent again.

function world() {
  const t = setupPrinting()
  const register = t.device('cashier', 'register')
  const other = t.device('admin', 'register')
  const waiter = t.device('waiter')
  const shift = newId()
  register.submit(
    shift,
    'ShiftOpened',
    { register_id: register.connection.deviceId, base: 0 },
    { aggregate_type: 'register_shift' },
  )
  const order = t.open(waiter)
  waiter.submit(order, 'ItemAdded', { ...item(), unit_price: 40_000 })
  const payment = (amount: number) => ({
    payment_id: newId(),
    check_id: null,
    register_shift_id: shift,
    method: 'cash',
    amount,
    tip: 0,
    tendered: amount,
    change: 0,
    rounding_adjustment: 0,
    rounding: null,
    cardTerminal: null,
    charge_reference: null,
  })
  const signed = (amount: number, id: string) => ({
    ...(t.event(
      other.connection,
      other.session,
      'PaymentRecorded',
      payment(amount) as never,
      { aggregate_id: order, base_sequence: 0 } as never,
    ) as Record<string, unknown>),
    id,
  })
  const held = async () =>
    (
      await t.post(
        '/api/register/status',
        { ...register.sessionBody, shift_id: shift },
        register.token,
      )
    ).json().held_payments as { event_id: string; amount: number }[]
  const resolve = (eventId: string, action: 'record' | 'discard') =>
    t.post(
      '/api/register/held-payments/resolve',
      {
        ...register.sessionBody,
        shift_id: shift,
        event_id: eventId,
        action,
        reason: 'Lo confirmé con el cliente',
      },
      register.token,
    )
  return { t, other, signed, held, resolve }
}

describe('held money ids of 100 and 101 characters', () => {
  it('an id of exactly 100 characters is held and can be recorded', async () => {
    const w = world()
    const id = 'A'.repeat(100)
    const sent = w.t.hub.receiveBatch(w.other.connection, [w.signed(4_000, id)])
    expect(sent.results[0]?.status).toBe('rejected')
    const held = await w.held()
    expect(held.map((h) => h.event_id)).toEqual([id])
    expect((await w.resolve(id, 'record')).statusCode).toBe(200)
    expect(await w.held()).toEqual([])
  })

  it('an id of 101 characters never reaches the resolve route as longer than the store keeps', async () => {
    const w = world()
    const id = 'B'.repeat(101)
    w.t.hub.receiveBatch(w.other.connection, [w.signed(4_000, id)])
    const held = await w.held()
    // Whatever the store kept, what the screen got is accepted by the route (up to 100).
    expect(held).toHaveLength(1)
    const key = held[0]?.event_id ?? ''
    expect(key.length).toBeLessThanOrEqual(100)
    expect((await w.resolve(key, 'discard')).statusCode).toBe(200)
    // And a 101-character id typed straight to the route is refused as data.
    expect((await w.resolve(id, 'discard')).statusCode).toBe(400)
    expect((await w.resolve('', 'discard')).statusCode).toBe(400)
  })
})

describe('a discarded held copy sent again', () => {
  it('a rejected copy discarded stays rejected when resent, and nothing is applied', async () => {
    const w = world()
    const id = 'C'.repeat(40)
    const raw = w.signed(4_000, id)
    w.t.hub.receiveBatch(w.other.connection, [raw])
    expect((await w.resolve(id, 'discard')).statusCode).toBe(200)
    const again = w.t.hub.receiveBatch(w.other.connection, [raw])
    expect(again.results[0]?.status).toBe('rejected')
    expect(
      w.t.db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'PaymentRecorded'").get()?.n,
    ).toBe(0)
  })
})
