import { isValidId, newId, otherMethodsReconciliation } from '@pos/core'
import { describe, expect, it, vi } from 'vitest'
import { item } from '../access/hub-setup'
import { buildZReport } from '../reports/z-report'
import { rescueEventId, rescueTarget } from './held-money'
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
    const body = (await w.status()).json()
    expect(body.tip_pool).toBe(2_000)
    // What the payout can choose from: today, with what it has left.
    expect(body.tip_days).toEqual([{ day: '2026-10-24', pending: 2_000 }])
  })

  it('with more than 62 days pending it lists the oldest 62: payouts go oldest first', async () => {
    const w = world()
    const days = new Map<string, number>()
    for (let i = 0; i < 70; i++)
      days.set(new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), 1_000)
    vi.spyOn(w.t.hub, 'tipPoolDays').mockReturnValue(days)
    const body = (await w.status()).json()
    expect(body.tip_pool).toBe(70_000)
    expect(body.tip_days).toHaveLength(62)
    expect(body.tip_days[0]).toEqual({ day: '2026-01-01', pending: 1_000 })
    expect(body.tip_days.at(-1).day).toBe('2026-03-03')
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

describe('POST /api/register/held-payments/resolve', () => {
  /** A payment of a revoked device on this shift, in quarantine as the hub leaves it. */
  const quarantine = (w: ReturnType<typeof world>, amount: number, tip = 0) => {
    const held = {
      id: newId(),
      type: 'PaymentRecorded',
      aggregate_id: w.order,
      related: [],
      data: w.payment('nequi', amount, tip),
    }
    w.t.db
      .prepare(
        `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
         VALUES (?, ?, ?, 'revoked_device', ?, ?)`,
      )
      .run(
        w.t.restaurantId,
        held.id,
        w.register.connection.deviceId,
        JSON.stringify(held),
        w.t.clock(),
      )
    return held
  }
  const resolve = (
    w: ReturnType<typeof world>,
    eventId: string,
    action: 'record' | 'discard',
    reason = 'Lo confirmé con el cliente',
    e: Device = w.register,
  ) =>
    w.t.post(
      '/api/register/held-payments/resolve',
      { ...e.sessionBody, shift_id: w.shift, event_id: eventId, action, reason },
      e.token,
    )
  const resolution = (w: ReturnType<typeof world>, id: string) =>
    w.t.db
      .prepare('SELECT resolution, resolved_by FROM quarantined_events WHERE event_id = ?')
      .get(id)
  const paymentsOf = (w: ReturnType<typeof world>) =>
    w.t.db
      .prepare(
        "SELECT id, user_id, json_extract(data, '$.amount') AS amount FROM events WHERE type = 'PaymentRecorded'",
      )
      .all()

  it('«record» makes it again as the cashier’s event: it counts, is no longer held, and is audited', async () => {
    const w = world()
    const held = quarantine(w, 7_000, 700)
    const r = await resolve(w, held.id, 'record')
    expect(r.statusCode).toBe(200)
    const body = r.json()
    expect(body).toMatchObject({ status: 'recorded', conflict: null })
    // A new event, of whoever closes; the held copy stays where it was.
    expect(body.event_id).not.toBe(held.id)
    expect(paymentsOf(w)).toEqual([
      expect.objectContaining({
        id: body.event_id,
        amount: 7_000,
        user_id: w.register.session.user.id,
      }),
    ])
    expect((await w.status()).json().held_payments).toEqual([])
    expect((await w.status()).json().tip_pool).toBe(700)
    expect(resolution(w, held.id)).toMatchObject({ resolution: 'accepted' })
    expect(w.t.audits().at(-1)).toMatchObject({
      data: {
        action: 'held_payment_recorded',
        target_id: held.id,
        detail: 'PaymentRecorded · 7700 · Lo confirmé con el cliente',
      },
    })
    // Asking again: it is no longer held (not recorded twice).
    expect((await resolve(w, held.id, 'record')).statusCode).toBe(404)
    expect(paymentsOf(w)).toHaveLength(1)
  })

  it('a rescue cut short after the payment was saved is finished on retry, not charged twice', async () => {
    const w = world()
    const held = quarantine(w, 7_000, 700)
    // The PC goes down between saving the payment and auditing it.
    const real = w.t.hub.recordAudit.bind(w.t.hub)
    const spy = vi.spyOn(w.t.hub, 'recordAudit').mockImplementationOnce(() => {
      throw new Error('crash')
    })
    expect((await resolve(w, held.id, 'record')).statusCode).toBe(500)
    expect(paymentsOf(w)).toHaveLength(1)
    // Still held (no audit says it was rescued), and the retry finishes the same payment.
    expect((await w.status()).json().held_payments).toHaveLength(1)
    spy.mockImplementation(real)
    const r = await resolve(w, held.id, 'record')
    expect(r.statusCode).toBe(200)
    expect(r.json().event_id).toBe(rescueEventId(held.id))
    expect(paymentsOf(w)).toEqual([expect.objectContaining({ id: rescueEventId(held.id) })])
    expect((await w.status()).json().held_payments).toEqual([])
    expect((await w.status()).json().tip_pool).toBe(700)
    expect(w.t.audits().filter((a) => a.data.target_id === held.id)).toHaveLength(1)
  })

  it('the rescue id is a canonical ULID, always the same for the same held event', () => {
    for (let i = 0; i < 200; i++) {
      const id = newId()
      expect(isValidId(rescueEventId(id))).toBe(true)
      expect(rescueEventId(id)).toBe(rescueEventId(id))
      expect(rescueEventId(id)).not.toBe(rescueEventId(newId()))
    }
    expect(isValidId(rescueEventId('not-a-ulid'))).toBe(true)
  })

  it('a rejected payment (another register charged on this shift) is recorded from this one', async () => {
    const w = world()
    const rejected = w.register2.submit(w.order, 'PaymentRecorded', w.payment('cash', 5_000))
    expect(rejected.status).toBe('rejected')
    const id = (rejected.result as { id: string }).id
    const r = await resolve(w, id, 'record')
    expect(r.statusCode).toBe(200)
    expect(paymentsOf(w)).toEqual([expect.objectContaining({ amount: 5_000 })])
    expect((await w.status()).json().held_payments).toEqual([])
  })

  it('«discard» leaves it out with its reason: nothing is charged and nothing is erased', async () => {
    const w = world()
    const held = quarantine(w, 7_000)
    const r = await resolve(w, held.id, 'discard', 'Era una prueba del equipo viejo')
    expect(r.statusCode).toBe(200)
    expect(r.json()).toMatchObject({ status: 'discarded', event_id: null })
    expect(paymentsOf(w)).toEqual([])
    expect((await w.status()).json().held_payments).toEqual([])
    expect(resolution(w, held.id)).toMatchObject({ resolution: 'discarded' })
    expect(w.t.db.prepare('SELECT count(*) AS n FROM quarantined_events').get()?.n).toBe(1)
    expect(w.t.audits().at(-1)).toMatchObject({
      data: { action: 'held_payment_discarded', target_id: held.id },
    })
  })

  it('what the hub would refuse is refused with words, and stays held', async () => {
    const w = world()
    // More than the check owes (40.000).
    const held = quarantine(w, 50_000)
    const r = await resolve(w, held.id, 'record')
    expect(r.statusCode).toBe(409)
    expect(r.json()).toMatchObject({ error: 'payment_exceeds_balance' })
    expect(r.json().message).toContain('Es más de lo que falta por cobrar')
    expect((await w.status()).json().held_payments).toHaveLength(1)
    expect(w.t.audits()).toEqual([])
    // The refused attempt is kept as rejected, but it is the same payment: listed once.
    expect((await w.status()).json().held_payments[0].event_id).toBe(held.id)
    // It can still be discarded, and then neither copy is held.
    expect((await resolve(w, held.id, 'discard')).statusCode).toBe(200)
    expect((await w.status()).json().held_payments).toEqual([])
  })

  it('a rescue cut short after its payment was saved cannot be discarded: only finished', async () => {
    const w = world()
    const held = quarantine(w, 7_000)
    vi.spyOn(w.t.hub, 'recordAudit').mockImplementationOnce(() => {
      throw new Error('crash')
    })
    expect((await resolve(w, held.id, 'record')).statusCode).toBe(500)
    const r = await resolve(w, held.id, 'discard')
    expect(r.statusCode).toBe(409)
    expect(r.json().error).toBe('already_recorded')
    expect((await resolve(w, held.id, 'record')).statusCode).toBe(200)
    expect(paymentsOf(w)).toHaveLength(1)
  })

  it('what is confirmed is the copy that was shown: if it changed, it is refused', async () => {
    const w = world()
    const held = quarantine(w, 7_000)
    const shown = (await w.status()).json().held_payments[0]
    expect(shown.content_hash).toMatch(/^[0-9a-f]{16}$/)
    const send = (hash: string) =>
      w.t.post(
        '/api/register/held-payments/resolve',
        {
          ...w.register.sessionBody,
          shift_id: w.shift,
          event_id: held.id,
          action: 'record',
          reason: 'Lo confirmé',
          content_hash: hash,
        },
        w.register.token,
      )
    const stale = await send('0000000000000000')
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error).toBe('held_changed')
    expect(paymentsOf(w)).toEqual([])
    expect((await send(shown.content_hash)).statusCode).toBe(200)
  })

  it('another register cannot rescue or discard what is held on this shift', async () => {
    const w = world()
    const held = quarantine(w, 7_000)
    const r = await resolve(w, held.id, 'discard', 'No es mío', w.register2)
    expect(r.statusCode).toBe(409)
    expect(r.json().error).toBe('other_register_shift')
    expect((await w.status()).json().held_payments).toHaveLength(1)
    expect(w.t.audits()).toEqual([])
  })

  it('a held row whose id is not a ULID is discarded under the rescue’s id', async () => {
    const w = world()
    const id = 'not-a-ulid-but-26-chars-xx'
    const content = JSON.stringify({
      id,
      type: 'PaymentRecorded',
      aggregate_id: w.order,
      data: w.payment('nequi', 7_000),
    })
    w.t.db
      .prepare(
        `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
         VALUES (?, ?, ?, 'revoked_device', ?, ?)`,
      )
      .run(w.t.restaurantId, id, w.register.connection.deviceId, content, w.t.clock())
    expect(
      (await w.status()).json().held_payments.map((h: { event_id: string }) => h.event_id),
    ).toEqual([id])
    expect((await resolve(w, id, 'discard', 'Venía dañado')).statusCode).toBe(200)
    expect(w.t.audits().at(-1)).toMatchObject({ data: { target_id: rescueTarget(id, content) } })
    expect((await w.status()).json().held_payments).toEqual([])
  })

  /** A payment the register signed while the PC did not take it, kept in quarantine as sent. */
  const quarantineSigned = (w: ReturnType<typeof world>, amount: number) => {
    const raw = w.t.event(
      w.register.connection,
      w.register.session,
      'PaymentRecorded',
      w.payment('nequi', amount) as never,
      { aggregate_id: w.order, base_sequence: 0 } as never,
    ) as { id: string }
    w.t.db
      .prepare(
        `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
         VALUES (?, ?, ?, 'permissions_changed', ?, ?)`,
      )
      .run(
        w.t.restaurantId,
        raw.id,
        w.register.connection.deviceId,
        JSON.stringify(raw),
        w.t.clock(),
      )
    return raw
  }

  it('a discarded payment sent again (its permission came back) is never applied', async () => {
    const w = world()
    const raw = quarantineSigned(w, 7_000)
    expect((await resolve(w, raw.id, 'discard', 'Lo cobraron de nuevo')).statusCode).toBe(200)
    // The register lost the answer and sends it again, now with everything valid.
    const again = w.t.hub.receiveBatch(w.register.connection, [raw])
    expect(again.results[0]).toMatchObject({ status: 'rejected', reason: 'discarded' })
    expect(paymentsOf(w)).toEqual([])
    expect((await w.status()).json().held_payments).toEqual([])
    expect((await w.status()).json().tip_pool).toBe(0)
  })

  it('a recorded payment sent again is not charged twice', async () => {
    const w = world()
    const raw = quarantineSigned(w, 7_000)
    expect((await resolve(w, raw.id, 'record')).statusCode).toBe(200)
    // Answered before the order rules: never saved as a second, unapplied copy.
    const again = w.t.hub.receiveBatch(w.register.connection, [raw])
    expect(again.results[0]).toMatchObject({ status: 'rejected', reason: 'recorded_at_close' })
    expect(paymentsOf(w)).toHaveLength(1)
    expect(w.t.db.prepare('SELECT 1 FROM events WHERE id = ?').get(raw.id)).toBeUndefined()
    expect((await w.status()).json().held_payments).toEqual([])
  })

  it('a discard cut short before its audit is already final, stays held and can be finished', async () => {
    const w = world()
    const raw = quarantineSigned(w, 7_000)
    vi.spyOn(w.t.hub, 'recordAudit').mockImplementationOnce(() => {
      throw new Error('crash')
    })
    expect((await resolve(w, raw.id, 'discard')).statusCode).toBe(500)
    // The resend is refused already, and the cashier still sees it to finish.
    const again = w.t.hub.receiveBatch(w.register.connection, [raw])
    expect(again.results[0]).toMatchObject({ status: 'rejected', reason: 'discarded' })
    expect(paymentsOf(w)).toEqual([])
    const held = (await w.status()).json().held_payments
    expect(held).toEqual([expect.objectContaining({ event_id: raw.id, kind: 'quarantined' })])
    expect((await resolve(w, raw.id, 'discard')).statusCode).toBe(200)
    expect((await w.status()).json().held_payments).toEqual([])
  })

  it('«Para revisar» knows a settled quarantine from its audit, even cut short before marking it', async () => {
    const w = world()
    const review = async () =>
      (await w.t.post('/api/review', w.register.sessionBody, w.register.token)).json()
    const recorded = quarantine(w, 7_000)
    expect((await resolve(w, recorded.id, 'record')).statusCode).toBe(200)
    const discarded = quarantine(w, 3_000)
    expect((await resolve(w, discarded.id, 'discard')).statusCode).toBe(200)
    // The PC went down after the audit, before marking the quarantine as resolved.
    w.t.db
      .prepare(
        'UPDATE quarantined_events SET resolved_at = NULL, resolution = NULL WHERE event_id = ?',
      )
      .run(discarded.id)
    const r = await review()
    const byId = Object.fromEntries(
      r.quarantined.map((q: { event_id: string; resolved: unknown }) => [q.event_id, q.resolved]),
    )
    expect(byId[recorded.id]).toMatchObject({ resolution: 'accepted', by: expect.any(String) })
    expect(byId[discarded.id]).toMatchObject({ resolution: 'discarded', by: expect.any(String) })
    expect(r.pending).toBe(0)
    // The settling rejections are not listed as «not taken».
    expect(r.rejected).toEqual([])
  })

  it('a refused rescue attempt is settled with its held payment, even one older than the list', async () => {
    const w = world()
    const review = async () =>
      (await w.t.post('/api/review', w.register.sessionBody, w.register.token)).json()
    // Rejected long ago (older than the list's window), as the hub keeps it.
    const id = newId()
    w.t.db
      .prepare(
        `INSERT INTO rejected_events (restaurant_id, event_id, device_id, reason, content, content_hash, received_at)
         VALUES (?, ?, ?, 'other_register_shift', ?, 'h', '2000-01-01T00:00:00.000Z')`,
      )
      .run(
        w.t.restaurantId,
        id,
        w.register2.connection.deviceId,
        JSON.stringify({
          id,
          type: 'PaymentRecorded',
          aggregate_id: w.order,
          data: w.payment('cash', 50_000),
        }),
      )
    // Its rescue is refused now (more than the check owes): that attempt is in the window.
    expect((await resolve(w, id, 'record')).statusCode).toBe(409)
    expect((await review()).rejected).toEqual([
      expect.objectContaining({ event_id: rescueEventId(id), resolved: null }),
    ])
    expect((await resolve(w, id, 'discard')).statusCode).toBe(200)
    expect((await review()).rejected).toEqual([
      expect.objectContaining({
        event_id: rescueEventId(id),
        resolved: expect.objectContaining({ resolution: 'discarded' }),
      }),
    ])
  })

  it('a quarantined payment the hub took on a resend is no longer held, and is never discarded', async () => {
    const w = world()
    const raw = quarantineSigned(w, 7_000)
    // Its permission came back and the device sent it again: the hub took it.
    const sent = w.t.hub.receiveBatch(w.register.connection, [raw])
    expect(sent.results[0]?.status).toBe('confirmed')
    expect((await w.status()).json().held_payments).toEqual([])
    expect((await resolve(w, raw.id, 'discard')).statusCode).toBe(404)
    // Another resend still gets its confirmation, not «discarded».
    expect(w.t.hub.receiveBatch(w.register.connection, [raw]).results[0]?.status).toBe('confirmed')
    expect(paymentsOf(w)).toHaveLength(1)
  })

  it('a malformed id used again for other money is not settled with the first', async () => {
    const w = world()
    const rejectAs = (amount: number, shift: string) =>
      w.t.hub.receiveBatch(w.register2.connection, [
        {
          ...(w.t.event(
            w.register2.connection,
            w.register2.session,
            'PaymentRecorded',
            w.payment('cash', amount, 0, shift) as never,
            { aggregate_id: w.order, base_sequence: 0 } as never,
          ) as Record<string, unknown>),
          id: '1',
        },
      ])
    expect(rejectAs(5_000, w.shift).results[0]?.status).toBe('rejected')
    expect((await resolve(w, '1', 'discard', 'Venía dañado')).statusCode).toBe(200)
    expect((await w.status()).json().held_payments).toEqual([])
    // The same id, other money, later: it is held, and its rescue is its own.
    w.t.advance(60_000)
    expect(rejectAs(3_000, w.shift).results[0]?.status).toBe('rejected')
    const held = (await w.status()).json().held_payments
    expect(held).toEqual([expect.objectContaining({ event_id: '1', amount: 3_000 })])
    expect((await resolve(w, '1', 'record')).statusCode).toBe(200)
    expect(paymentsOf(w)).toEqual([expect.objectContaining({ amount: 3_000 })])
  })

  it('a rejected payment without an id, or with a long one, can be recorded or discarded', async () => {
    const w = world()
    const signed = (amount: number) =>
      w.t.event(
        w.register2.connection,
        w.register2.session,
        'PaymentRecorded',
        w.payment('cash', amount) as never,
        { aggregate_id: w.order, base_sequence: 0 } as never,
      ) as Record<string, unknown>
    const { id: _id, ...withoutId } = signed(5_000)
    const longId = `${'L'.repeat(60)}`
    const withLongId = { ...signed(3_000), id: longId }
    const sent = w.t.hub.receiveBatch(w.register2.connection, [withoutId, withLongId])
    expect(sent.results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
    const held = (await w.status()).json().held_payments as { event_id: string; amount: number }[]
    const noId = held.find((h) => h.amount === 5_000)?.event_id ?? ''
    expect(noId).toMatch(/^no-id-/)
    expect(held.find((h) => h.amount === 3_000)?.event_id).toBe(longId)
    expect((await resolve(w, noId, 'discard', 'Venía sin id')).statusCode).toBe(200)
    expect((await resolve(w, longId, 'record')).statusCode).toBe(200)
    expect(paymentsOf(w)).toEqual([expect.objectContaining({ amount: 3_000 })])
    expect((await w.status()).json().held_payments).toEqual([])
    // Longer than any id the store keeps: refused as data, not looked up.
    expect((await resolve(w, 'x'.repeat(101), 'discard')).statusCode).toBe(400)
  })

  it('«Para revisar» shows a rescued rejection as settled, without «do it again»', async () => {
    const w = world()
    const review = async () =>
      (await w.t.post('/api/review', w.register.sessionBody, w.register.token)).json()
    // Another register charged on this shift: rejected, then recorded at this register's close.
    const rejected = w.register2.submit(w.order, 'PaymentRecorded', w.payment('cash', 5_000))
    const id = (rejected.result as { id: string }).id
    expect((await review()).rejected).toEqual([
      expect.objectContaining({ event_id: id, resolved: null }),
    ])
    expect((await resolve(w, id, 'record')).statusCode).toBe(200)
    expect((await review()).rejected).toEqual([
      expect.objectContaining({
        event_id: id,
        resolved: expect.objectContaining({ resolution: 'accepted', by: expect.any(String) }),
      }),
    ])
    // A rescue the hub refused (more than the check owes) is rejected under the rescue's id: once
    // the held payment is discarded, that attempt is settled with it.
    const held = quarantine(w, 50_000)
    expect((await resolve(w, held.id, 'record')).statusCode).toBe(409)
    const attempt = () =>
      (review() as Promise<{ rejected: { event_id: string; resolved: unknown }[] }>).then((r) =>
        r.rejected.find((x) => x.event_id === rescueEventId(held.id)),
      )
    expect((await attempt())?.resolved).toBeNull()
    expect((await resolve(w, held.id, 'discard')).statusCode).toBe(200)
    expect((await attempt())?.resolved).toMatchObject({ resolution: 'discarded' })
  })

  it('only whoever closes the register, with a reason, and only what is held on that shift', async () => {
    const w = world()
    const held = quarantine(w, 7_000)
    expect((await resolve(w, held.id, 'record', 'Lo confirmé', w.waiter)).statusCode).toBe(403)
    expect((await resolve(w, held.id, 'record', ' ')).statusCode).toBe(400)
    expect((await resolve(w, newId(), 'record')).statusCode).toBe(404)
    expect(
      (
        await w.t.post(
          '/api/register/held-payments/resolve',
          {
            ...w.register.sessionBody,
            shift_id: newId(),
            event_id: held.id,
            action: 'discard',
            reason: 'Prueba',
          },
          w.register.token,
        )
      ).statusCode,
    ).toBe(404)
    expect((await w.status()).json().held_payments).toHaveLength(1)
  })

  const rounded = (w: ReturnType<typeof world>, balance: number, tip = 0) => {
    const charged = Math.round(balance / 100) * 100
    return {
      ...w.payment('cash', balance, tip),
      tendered: charged + tip,
      rounding_adjustment: charged - balance,
      rounding: { multiple: 100, mode: 'nearest_half_down' },
    }
  }
  const rejectOnOther = (w: ReturnType<typeof world>, data: unknown) =>
    (w.register2.submit(w.order, 'PaymentRecorded', data).result as { id: string }).id

  it('a rejected payment the check already has again asks if they are two', async () => {
    const w = world()
    // Refused (from another register), and charged again by hand with another method.
    const id = rejectOnOther(w, w.payment('cash', 5_000, 500))
    w.t.advance(60_000)
    expect(
      w.register.submit(w.order, 'PaymentRecorded', w.payment('nequi', 5_000, 500)).status,
    ).toBe('confirmed')
    const r = await resolve(w, id, 'record')
    expect(r.statusCode).toBe(409)
    expect(r.json()).toMatchObject({ error: 'same_payment' })
    expect(paymentsOf(w)).toHaveLength(1)
    // They are: the customer did pay twice the same.
    const sure = await w.t.post(
      '/api/register/held-payments/resolve',
      {
        ...w.register.sessionBody,
        shift_id: w.shift,
        event_id: id,
        action: 'record',
        reason: 'Son dos abonos iguales',
        distinct: true,
      },
      w.register.token,
    )
    expect(sure.json()).toMatchObject({ status: 'recorded' })
    expect(paymentsOf(w)).toHaveLength(2)
  })

  it('it does not ask for one of before, a voided one or another amount', async () => {
    const w = world()
    w.register.submit(w.order, 'PaymentRecorded', w.payment('nequi', 5_000, 500))
    w.t.advance(60_000)
    const id = rejectOnOther(w, w.payment('cash', 5_000, 500))
    w.t.advance(60_000)
    const voided = w.payment('nequi', 5_000, 500)
    w.register.submit(w.order, 'PaymentRecorded', voided)
    w.register.submit(w.order, 'PaymentRecorded', w.payment('nequi', 4_000, 500))
    // The cashier cannot void: the manager does it from the other register.
    const shift2 = newId()
    const { register2 } = w
    register2.submit(
      shift2,
      'ShiftOpened',
      { register_id: register2.connection.deviceId, base: 0 },
      asShift,
    )
    expect(
      register2.submit(
        w.order,
        'PaymentVoided',
        { payment_id: voided.payment_id, register_shift_id: shift2 },
        { reason: 'Repetido' },
      ).status,
    ).toBe('confirmed')
    expect((await resolve(w, id, 'record')).json()).toMatchObject({ status: 'recorded' })
  })

  it('it also asks with another tip, and says both', async () => {
    const w = world()
    const id = rejectOnOther(w, w.payment('cash', 5_000, 500))
    w.t.advance(60_000)
    w.register.submit(w.order, 'PaymentRecorded', w.payment('nequi', 5_000))
    const r = await resolve(w, id, 'record')
    expect(r.json()).toMatchObject({ error: 'same_payment' })
    expect(r.json().message).toMatch(/\$5\.000.*sin propina.*\$5\.000.*con propina de \$500/)
  })

  it.each([
    ['charged again for what the customer handed over', 46_800],
    ['charged again for what was owed', 46_810],
  ])('it also asks when the cash was rounded: %s', async (_, amount) => {
    const w = world()
    w.waiter.submit(w.order, 'ItemAdded', { ...item(), unit_price: 6_810 })
    const id = rejectOnOther(w, rounded(w, 46_810))
    w.t.advance(60_000)
    expect(w.register.submit(w.order, 'PaymentRecorded', w.payment('nequi', amount)).status).toBe(
      'confirmed',
    )
    expect((await resolve(w, id, 'record')).json()).toMatchObject({ error: 'same_payment' })
  })

  it('one whose rounding no longer fits says what to do, without asking for the money again', async () => {
    const w = world()
    w.waiter.submit(w.order, 'ItemAdded', { ...item(), unit_price: 6_810 })
    const id = rejectOnOther(w, rounded(w, 46_810, 3_000))
    // Something else was ordered: what was charged is no longer the whole balance.
    w.waiter.submit(w.order, 'ItemAdded', { ...item(), unit_price: 10_000 })
    const r = await resolve(w, id, 'record')
    expect(r.statusCode).toBe(409)
    expect(r.json().error).toBe('invalid_adjustment')
    expect(r.json().message).toMatch(
      /cuenta cambió.*descártalo.*abono.*sin pedir el dinero otra vez/i,
    )
  })

  it('recorded in cash with its tip and rounding, the drawer and the Z report count it once', async () => {
    const w = world()
    w.waiter.submit(w.order, 'ItemAdded', { ...item(), unit_price: 6_810 })
    const id = rejectOnOther(w, rounded(w, 46_810, 3_000))
    expect((await resolve(w, id, 'record')).statusCode).toBe(200)
    // 100.000 of base + 46.810 − 10 of rounding + 3.000 of tip.
    expect(w.t.hub.reconciliation(w.shift)).toMatchObject({ cash: { expected: 149_800 } })
    const cashCount = newId()
    w.register.submit(
      w.shift,
      'CashCountRecorded',
      {
        cash_count_id: cashCount,
        tally: [{ value: 100, quantity: 1_498 }],
        counted_cash: 149_800,
      },
      asShift,
    )
    const closed = w.register.submit(
      w.shift,
      'ShiftClosed',
      {
        cash_count_id: cashCount,
        expected_cash: 149_800,
        counted_cash: 149_800,
        variance: 0,
        justification: null,
        other_methods: [],
      },
      asShift,
    )
    expect(closed.status, JSON.stringify(closed.result)).toBe('confirmed')
    const z = buildZReport(
      { db: w.t.db, restaurantId: w.t.restaurantId, timeZone: w.t.timeZone },
      w.shift,
      null,
    )
    expect(z).toMatchObject({
      cash: { base: 100_000, charged: 49_800, refunds: 0, expected: 149_800, variance: 0 },
      charged: [{ name: 'Efectivo', sale: 46_800, tip: 3_000 }],
    })
  })
})

describe('POST /api/register/order-money', () => {
  function held(w: ReturnType<typeof world>, shift = w.shift) {
    const event = {
      id: newId(),
      type: 'PaymentRecorded',
      aggregate_id: w.order,
      data: w.payment('nequi', 7_000, 0, shift),
    }
    w.t.db
      .prepare(
        `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
         VALUES (?, ?, ?, 'unknown_session', ?, ?)`,
      )
      .run(
        w.t.restaurantId,
        event.id,
        w.register.connection.deviceId,
        JSON.stringify(event),
        w.t.clock(),
      )
    return event
  }
  const ask = (w: ReturnType<typeof world>, e: Device = w.register, order = w.order) =>
    w.t.post('/api/register/order-money', { ...e.sessionBody, order_id: order }, e.token)

  it('another register sees what this one has set aside on the order, and nobody else’s', async () => {
    const w = world()
    const event = held(w)
    const body = (await ask(w, w.register2)).json()
    expect(body.held).toEqual([
      expect.objectContaining({ event_id: event.id, shift_id: w.shift, shift_open: true }),
    ])
    expect(body.held[0]).not.toHaveProperty('content')
    expect((await ask(w, w.register2, newId())).json().held).toEqual([])
  })

  it('of a register no longer in use, another one can discard it but not record it', async () => {
    const w = world()
    const event = held(w)
    const resolve = (action: string) =>
      w.t.post(
        '/api/register/held-payments/resolve',
        {
          ...w.register2.sessionBody,
          shift_id: w.shift,
          event_id: event.id,
          action,
          reason: 'Caja retirada',
        },
        w.register2.token,
      )
    // While it is in use, only that register.
    expect((await ask(w, w.register2)).json().held[0].register_retired).toBe(false)
    expect((await resolve('discard')).json().error).toBe('other_register_shift')
    w.t.db
      .prepare('UPDATE devices SET revoked_at = ? WHERE id = ?')
      .run(w.t.clock(), w.register.connection.deviceId)
    expect((await ask(w, w.register2)).json().held[0].register_retired).toBe(true)
    expect((await resolve('record')).json().error).toBe('other_register_shift')
    expect((await resolve('discard')).json().status).toBe('discarded')
    expect((await ask(w, w.register2)).json().held).toEqual([])
  })

  it('the hub itself refuses other money of the order until it is resolved', async () => {
    const w = world()
    const event = held(w)
    const pay = (amount: number) =>
      w.register.submit(w.order, 'PaymentRecorded', w.payment('nequi', amount))
    expect(pay(7_000).result).toMatchObject({ status: 'rejected', reason: 'money_held' })
    expect(
      w.register.submit(w.order, 'OrderCanceled', {}, { reason: 'Se fueron' }).result,
    ).toMatchObject({ status: 'rejected', reason: 'money_held' })
    // Another order is not stopped, and what is not money goes on.
    const other = w.t.open(w.waiter)
    w.waiter.submit(other, 'ItemAdded', { ...item(), unit_price: 10_000 })
    expect(w.register.submit(other, 'PaymentRecorded', w.payment('nequi', 1_000)).status).toBe(
      'confirmed',
    )
    expect(w.waiter.submit(w.order, 'ItemAdded', item()).status).toBe('confirmed')
    const rescue = await w.t.post(
      '/api/register/held-payments/resolve',
      {
        ...w.register.sessionBody,
        shift_id: w.shift,
        event_id: event.id,
        action: 'record',
        reason: 'Sí pagó',
      },
      w.register.token,
    )
    expect(rescue.statusCode).toBe(200)
    expect(pay(1_000).status).toBe('confirmed')
  })

  it('a restored hub takes again only what a hub had already confirmed', async () => {
    const w = world()
    held(w)
    // The copy it was restored from has the held one, and not that it was resolved, nor this one.
    const restored = w.t.createHub(newId())
    const send = (amount: number, base: number, said: boolean) => {
      const { connection, session } = w.register
      const data = w.payment('nequi', amount)
      const event = w.t.event(connection, session, 'PaymentRecorded', data, {
        aggregate_id: w.order,
        base_sequence: base,
      } as never)
      const batch = restored.receiveBatch(connection, [event], new Set(said ? [event.id] : []))
      return { result: batch.results[0], id: data.payment_id }
    }
    const refused = { status: 'rejected', reason: 'money_held' }
    // Pending when the hub was restored: its device resends it with base 0 too, and says nothing.
    expect(send(1_000, 0, false).result).toMatchObject(refused)
    // Said to be resent, but made knowing what this hub has: it is new.
    expect(send(1_000, 1, true).result).toMatchObject(refused)
    const paid = send(5_000, 0, true)
    expect(paid.result?.status).toBe('confirmed')
    expect((await ask(w)).json().taken.recorded).toEqual([paid.id])
  })

  it('its products do not go to another table, nor others come to it', async () => {
    const w = world()
    held(w)
    const other = w.t.open(w.waiter)
    const line = item()
    w.waiter.submit(other, 'ItemAdded', line)
    const here = Object.keys(w.t.hub.order(w.order)?.items ?? {})[0] as string
    const move = (from: string, to: string, id: string) => {
      const { catalog_version: _v, price_channel_id: _c, ...copy } = line as Record<string, unknown>
      const moved = {
        item: { ...copy, item_id: id, unit_price: w.t.hub.order(from)?.items[id]?.unitPrice },
        status: 'pending',
        voided_quantity: 0,
        added_by: w.waiter.session.user.id,
      }
      const data = { target_order_id: to, items: [moved] }
      return w.waiter.submit(from, 'ItemsMoved', data, { related: [to] })
    }
    for (const r of [move(w.order, other, here), move(other, w.order, line.item_id)])
      expect(r.result).toMatchObject({ status: 'rejected', reason: 'money_held' })
    // Between others it goes on as always.
    const third = w.t.open(w.waiter)
    expect(move(other, third, line.item_id).status).toBe('confirmed')
  })

  it('a discount is not refused: the products added after it would go with it', async () => {
    const w = world()
    held(w)
    const line = Object.keys(w.t.hub.order(w.order)?.items ?? {})[0]
    const r = w.register.submit(
      w.order,
      'DiscountApplied',
      {
        discount_id: newId(),
        scope: 'order',
        rule: 'value',
        value: 1_000,
        unit_count: null,
        amounts: [{ item_id: line, amount: 1_000 }],
      },
      { reason: 'Demora' },
    )
    expect(r.status, JSON.stringify(r.result)).toBe('confirmed')
  })

  it('with two set aside, each one can still be recorded (the same twice, said on purpose)', async () => {
    const w = world()
    const events = [held(w), held(w)]
    for (const e of events) {
      const r = await w.t.post(
        '/api/register/held-payments/resolve',
        {
          ...w.register.sessionBody,
          shift_id: w.shift,
          event_id: e.id,
          action: 'record',
          reason: 'Sí pagó',
          distinct: true,
        },
        w.register.token,
      )
      expect(r.statusCode).toBe(200)
    }
    expect((await ask(w)).json()).toMatchObject({ held: [], taken: { recorded: { length: 2 } } })
  })

  it('sent again and refused for something else, it is still set aside', async () => {
    const w = world()
    const event = held(w)
    w.t.db
      .prepare(
        `INSERT INTO rejected_events (restaurant_id, event_id, device_id, reason, content, content_hash, received_at)
         VALUES (?, ?, ?, 'method_not_enabled', ?, 'f', '2126-01-01T00:00:00.000Z')`,
      )
      .run(w.t.restaurantId, event.id, w.register.connection.deviceId, JSON.stringify(event))
    expect((await ask(w)).json().held).toEqual([
      expect.objectContaining({ event_id: event.id, kind: 'quarantined' }),
    ])
  })

  it('a rejected payment without data does not break it', async () => {
    const w = world()
    const bad = JSON.stringify({
      id: newId(),
      type: 'PaymentRecorded',
      aggregate_id: w.order,
      data: null,
    })
    w.t.db
      .prepare(
        `INSERT INTO rejected_events (restaurant_id, event_id, device_id, reason, content, content_hash, received_at)
         VALUES (?, ?, ?, 'schema', ?, 'f', ?)`,
      )
      .run(w.t.restaurantId, newId(), w.register.connection.deviceId, bad, w.t.clock())
    expect((await ask(w)).json().held).toEqual([])
  })

  it('a shift that is not open cannot take it any more', async () => {
    const w = world()
    held(w, newId())
    expect((await ask(w)).json().held).toEqual([expect.objectContaining({ shift_open: false })])
  })

  it('a rejected payment is not set aside: it is charged again', async () => {
    const w = world()
    w.register2.submit(w.order, 'PaymentRecorded', w.payment('cash', 5_000, 500))
    expect((await ask(w)).json().held).toEqual([])
  })

  it('says the money the order already has, also what a rescue just recorded', async () => {
    const w = world()
    const paid = w.payment('nequi', 1_000)
    w.register.submit(w.order, 'PaymentRecorded', paid)
    const event = held(w)
    const rescue = await w.t.post(
      '/api/register/held-payments/resolve',
      {
        ...w.register.sessionBody,
        shift_id: w.shift,
        event_id: event.id,
        action: 'record',
        reason: 'Sí pagó',
      },
      w.register.token,
    )
    expect(rescue.statusCode).toBe(200)
    expect((await ask(w)).json()).toEqual({
      stopped: false,
      held: [],
      taken: {
        recorded: expect.arrayContaining([paid.payment_id, event.data.payment_id]),
        voided: [],
        refunded: [],
      },
    })
  })

  /** Someone who closes the register, on a device that is not one (a role without charging). */
  const onPhone = (w: ReturnType<typeof world>) => {
    const phone = w.t.device('cashier', 'waiter')
    w.t.db.prepare("UPDATE devices SET type = 'waiter' WHERE id = ?").run(phone.connection.deviceId)
    return phone
  }

  it('whoever can change the check is told yes or no, without the payment', async () => {
    const w = world()
    const supervisor = w.t.device('supervisor', 'register')
    const phone = w.t.device('waiter2')
    const cashierPhone = onPhone(w)
    const all = [supervisor, phone, w.waiter, cashierPhone]
    for (const e of all) expect((await ask(w, e)).json()).toEqual({ stopped: false })
    held(w)
    for (const e of all) expect((await ask(w, e)).json()).toEqual({ stopped: true })
    expect((await ask(w)).json()).toMatchObject({ stopped: true, held: [{ amount: 7_000 }] })
  })

  it('of a register no longer in use, only another register discards it', async () => {
    const w = world()
    const event = held(w)
    const phone = onPhone(w)
    w.t.db
      .prepare('UPDATE devices SET revoked_at = ? WHERE id = ?')
      .run(w.t.clock(), w.register.connection.deviceId)
    const discard = (e: Device) =>
      w.t.post(
        '/api/register/held-payments/resolve',
        {
          ...e.sessionBody,
          shift_id: w.shift,
          event_id: event.id,
          action: 'discard',
          reason: 'Caja retirada',
        },
        e.token,
      )
    const r = await discard(phone)
    expect(r.statusCode).toBe(403)
    expect(r.json().error).toBe('register_only')
    expect((await discard(w.register2)).json().status).toBe('discarded')
  })

  it('without a session 401 and with a bad order 400', async () => {
    const w = world()
    expect(
      (
        await w.t.post('/api/register/order-money', {
          ...w.register.sessionBody,
          order_id: w.order,
        })
      ).statusCode,
    ).toBe(401)
    expect((await ask(w, w.register, 'x')).statusCode).toBe(400)
  })
})
