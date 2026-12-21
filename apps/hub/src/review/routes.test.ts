import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { type Device, setupPrinting } from '../printing/printing-setup'

// «Revisar lo apartado» (closing of phase 1): `POST /api/review` lists what the register PC saved as
// a conflict, put in quarantine or rejected; a conflict can be marked as reviewed and a quarantined
// event that moves no money can be discarded, each one audited (`ActionAudited`).

const OPEN = { channel: 'dine_in', guests: 2 }

function world() {
  const t = setupPrinting()
  const cashier = t.device('cashier', 'register')
  const admin = t.device('admin', 'register')
  const ana = t.device('waiter')
  const beto = t.device('waiter')
  const review = (e: Device = cashier) => t.post('/api/review', e.sessionBody, e.token)
  const reviewed = (conflictId: string, e: Device = cashier) =>
    t.post('/api/review/conflicts/reviewed', { ...e.sessionBody, conflict_id: conflictId }, e.token)
  const discard = (eventId: string, e: Device = admin) =>
    t.post('/api/review/quarantine/discard', { ...e.sessionBody, event_id: eventId }, e.token)
  /** An event as a withdrawn device would leave it in quarantine. */
  const quarantine = (type: string, data: Record<string, unknown>, order = newId()) => {
    const id = newId()
    t.db
      .prepare(
        `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
         VALUES (?, ?, ?, 'revoked_device', ?, ?)`,
      )
      .run(
        t.restaurantId,
        id,
        ana.connection.deviceId,
        JSON.stringify({
          id,
          type,
          aggregate_type: 'order',
          aggregate_id: order,
          data,
          user_id: t.people.waiter.userId,
          device_id: ana.connection.deviceId,
        }),
        new Date(t.clock()).toISOString(),
      )
    return id
  }
  return { t, cashier, admin, ana, beto, review, reviewed, discard, quarantine }
}

/** Two waiters open the same free table, the second without being up to date. */
function duplicateTable(w: ReturnType<typeof world>) {
  const table = w.t.table('12')
  const first = w.t.open(w.ana, table)
  const second = newId()
  const r = w.beto.submit(second, 'OrderOpened', { ...OPEN, table_id: table }, { base_sequence: 0 })
  expect(r.status).toBe('confirmed')
  expect(r.result).toMatchObject({ conflict: 'duplicate_table' })
  return { table, first, second }
}

describe('POST /api/review', () => {
  it('whoever closes the register or reads the reports; a waiter gets 403', async () => {
    const w = world()
    expect((await w.review()).statusCode).toBe(200)
    expect((await w.review(w.admin)).statusCode).toBe(200)
    expect((await w.review(w.ana)).statusCode).toBe(403)
    expect((await w.t.post('/api/review', w.cashier.sessionBody)).statusCode).toBe(401)
    expect((await w.t.post('/api/review', { session_id: 'x' }, w.cashier.token)).statusCode).toBe(
      400,
    )
  })

  it('only whoever manages the devices can discard', async () => {
    const w = world()
    expect((await w.review()).json().can_discard).toBe(false)
    expect((await w.review(w.admin)).json().can_discard).toBe(true)
  })

  it('an empty register PC has nothing pending', async () => {
    const w = world()
    expect((await w.review()).json()).toMatchObject({
      conflicts: [],
      quarantined: [],
      rejected: [],
      pending: 0,
    })
  })

  it('lists a conflict with its event, the order, who and from which device', async () => {
    const w = world()
    const { second, table } = duplicateTable(w)
    const r = (await w.review()).json()
    expect(r.pending).toBe(1)
    expect(r.conflicts).toHaveLength(1)
    expect(r.conflicts[0]).toMatchObject({
      conflict: 'duplicate_table',
      type: 'OrderOpened',
      order_id: second,
      unapplied: false,
      reviewed: null,
      user_name: expect.any(String),
      device_name: expect.any(String),
    })
    expect(r.conflicts[0].description).toContain('misma mesa')
    expect(r.conflicts[0].order).toMatchObject({ id: second, tableId: table, status: 'open' })
  })

  it('a conflict saved without applying says so', async () => {
    const w = world()
    const { order, items } = w.t.orderWith(w.ana, [{ name: 'Tagliata', station: w.t.kitchen }])
    w.t.send(w.ana, order, items)
    const stale = Number(w.t.db.prepare('SELECT max(sequence) AS s FROM events').get()?.s ?? 0)
    const sent = {
      tickets: [{ ticket_id: newId(), station_id: w.t.kitchen, item_ids: [items[0]?.id] }],
    }
    const late = w.beto.submit(order, 'ItemsSent', sent, { base_sequence: stale - 1 })
    expect(late.accepted?.unapplied).toBe(true)
    const [conflict] = (await w.review()).json().conflicts
    expect(conflict).toMatchObject({ conflict: 'item_already_sent', unapplied: true })
    expect(conflict.event).toMatchObject({ type: 'ItemsSent', unapplied: true })
    expect(Object.values(conflict.order.items)).toHaveLength(1)
  })

  it('marking a conflict as reviewed takes it out of what is pending, once, and audits it', async () => {
    const w = world()
    duplicateTable(w)
    const id = (await w.review()).json().conflicts[0].id
    expect((await w.reviewed(id, w.ana)).statusCode).toBe(403)
    expect((await w.reviewed(id)).statusCode).toBe(204)
    expect((await w.reviewed(id)).statusCode).toBe(409)
    expect((await w.reviewed(newId())).statusCode).toBe(404)
    const r = (await w.review()).json()
    expect(r.pending).toBe(0)
    expect(r.conflicts[0].reviewed).toMatchObject({
      at: expect.any(String),
      by: expect.any(String),
    })
    const audits = w.t.audits()
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      user_id: w.t.people.cashier.userId,
      data: {
        action: 'conflict_reviewed',
        target_id: r.conflicts[0].event_id,
        detail: 'duplicate_table',
      },
    })
  })

  it('each conflict of an event names who reviewed that one', async () => {
    const w = world()
    duplicateTable(w)
    // The same event also had a price that did not match (one conflict per type, migration 0011).
    w.t.db
      .prepare(
        `INSERT INTO conflicts (id, restaurant_id, type, event_id, aggregate_id, description, detected_at)
         SELECT ?, restaurant_id, 'price_mismatch', event_id, aggregate_id, 'Precio distinto', detected_at
         FROM conflicts WHERE type = 'duplicate_table'`,
      )
      .run(newId())
    const listed = (await w.review()).json().conflicts as { id: string; conflict: string }[]
    expect(listed).toHaveLength(2)
    const idOf = (type: string) => listed.find((c) => c.conflict === type)?.id ?? ''
    expect((await w.reviewed(idOf('duplicate_table'))).statusCode).toBe(204)
    expect((await w.reviewed(idOf('price_mismatch'), w.admin)).statusCode).toBe(204)
    const nameOf = (userId: string) =>
      w.t.db.prepare('SELECT name FROM users WHERE id = ?').get(userId)?.name
    const by = Object.fromEntries(
      (
        (await w.review()).json().conflicts as {
          conflict: string
          order_id: string
          reviewed: { by: string }
        }[]
      ).map((c) => [c.conflict, c.reviewed.by]),
    )
    expect(by).toEqual({
      duplicate_table: nameOf(w.t.people.cashier.userId),
      price_mismatch: nameOf(w.t.people.admin.userId),
    })
    expect(by.duplicate_table).not.toBe(by.price_mismatch)
  })

  it('a reviewed conflict stays in the list a week, then leaves it', async () => {
    const w = world()
    duplicateTable(w)
    const id = (await w.review()).json().conflicts[0].id
    await w.reviewed(id)
    w.t.db
      .prepare('UPDATE conflicts SET resolved_at = ? WHERE id = ?')
      .run('2000-01-01T00:00:00.000Z', id)
    expect((await w.review()).json().conflicts).toEqual([])
  })

  it('lists what is in quarantine and marks the money', async () => {
    const w = world()
    const item = w.quarantine('ItemAdded', { item_id: newId(), name: 'Tagliata', quantity: 1 })
    const payment = w.quarantine('PaymentRecorded', { amount: 7_000, method: 'nequi', tip: 0 })
    const r = (await w.review()).json()
    expect(r.pending).toBe(2)
    const byId = Object.fromEntries(r.quarantined.map((q: { event_id: string }) => [q.event_id, q]))
    expect(byId[item]).toMatchObject({
      type: 'ItemAdded',
      reason: 'revoked_device',
      money: false,
      resolved: null,
      device_name: expect.any(String),
      user_name: expect.any(String),
    })
    expect(byId[payment]).toMatchObject({ type: 'PaymentRecorded', money: true })
  })

  it('discards an event in quarantine that moves no money, once, and audits it', async () => {
    const w = world()
    const item = w.quarantine('ItemAdded', { item_id: newId(), name: 'Tagliata', quantity: 1 })
    expect((await w.discard(item, w.cashier)).statusCode).toBe(403)
    expect((await w.discard(item)).statusCode).toBe(204)
    expect((await w.discard(item)).statusCode).toBe(409)
    expect((await w.discard(newId())).statusCode).toBe(404)
    const [q] = (await w.review()).json().quarantined
    expect(q.resolved).toMatchObject({ resolution: 'discarded', by: expect.any(String) })
    expect((await w.review()).json().pending).toBe(0)
    expect(w.t.audits()[0]).toMatchObject({
      user_id: w.t.people.admin.userId,
      data: { action: 'quarantine_discarded', target_id: item, detail: 'ItemAdded' },
    })
    // It is never applied: no event with that id.
    expect(w.t.db.prepare('SELECT 1 FROM events WHERE id = ?').get(item)).toBeUndefined()
  })

  it('a discarded event sent again is never applied, even with a valid session', async () => {
    const w = world()
    const order = w.t.open(w.ana)
    // The event as the waiter's phone sent it while the PC did not know its session.
    const raw = w.t.event(
      w.ana.connection,
      w.ana.session,
      'ItemAdded',
      {
        item_id: newId(),
        product_id: newId(),
        name: 'Tagliata',
        quantity: 1,
      } as never,
      { aggregate_id: order, base_sequence: 1 } as never,
    ) as { id: string }
    w.t.db
      .prepare(
        `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
         VALUES (?, ?, ?, 'unknown_session', ?, ?)`,
      )
      .run(
        w.t.restaurantId,
        raw.id,
        w.ana.connection.deviceId,
        JSON.stringify(raw),
        new Date(w.t.clock()).toISOString(),
      )
    expect((await w.discard(raw.id)).statusCode).toBe(204)
    // The phone lost the answer and sends it again, now with its session valid.
    const again = w.t.hub.receiveBatch(w.ana.connection, [raw])
    expect(again.results[0]).toMatchObject({ status: 'rejected', reason: 'discarded' })
    expect(w.t.db.prepare('SELECT 1 FROM events WHERE id = ?').get(raw.id)).toBeUndefined()
    // It shows once, as discarded, not also as «No aceptado».
    const r = (await w.review()).json()
    expect(r.rejected).toEqual([])
    expect(r.quarantined[0].resolved).toMatchObject({ resolution: 'discarded' })
  })

  it('an order the PC never took is named by its opening, also put aside', async () => {
    const w = world()
    const order = newId()
    const table = w.t.table('7')
    w.quarantine('OrderOpened', { ...OPEN, table_id: table }, order)
    const item = w.quarantine(
      'ItemAdded',
      { item_id: newId(), name: 'Tagliata', quantity: 1 },
      order,
    )
    const byId = Object.fromEntries(
      (await w.review()).json().quarantined.map((q: { event_id: string }) => [q.event_id, q]),
    )
    expect(byId[item]).toMatchObject({
      order: null,
      opened: { table_id: table, channel: 'dine_in' },
    })
    // An order the PC has does not need it.
    const taken = w.t.open(w.ana)
    const other = w.quarantine('ItemAdded', { item_id: newId(), name: 'Pizza', quantity: 1 }, taken)
    const q = (await w.review())
      .json()
      .quarantined.find((x: { event_id: string }) => x.event_id === other)
    expect(q.opened).toBeNull()
    expect(q.order).not.toBeNull()
  })

  it('never shows another device’s session or the signature', async () => {
    const w = world()
    const id = w.quarantine('ItemAdded', { item_id: newId(), name: 'Tagliata', quantity: 1 })
    const content = JSON.parse(
      String(
        w.t.db.prepare('SELECT content FROM quarantined_events WHERE event_id = ?').get(id)
          ?.content,
      ),
    )
    w.t.db
      .prepare('UPDATE quarantined_events SET content = ? WHERE event_id = ?')
      .run(JSON.stringify({ ...content, session_id: newId(), signature: 'firma' }), id)
    const [q] = (await w.review()).json().quarantined
    expect(q.event).not.toHaveProperty('session_id')
    expect(q.event).not.toHaveProperty('signature')
    expect(q.event).toMatchObject({ type: 'ItemAdded' })
  })

  it('a payment in quarantine is not discarded here: the register close reviews it', async () => {
    const w = world()
    const payment = w.quarantine('PaymentRecorded', { amount: 7_000, method: 'nequi', tip: 0 })
    const r = await w.discard(payment)
    expect(r.statusCode).toBe(409)
    expect(r.json().error).toBe('money_event')
    expect((await w.review()).json().quarantined[0].resolved).toBeNull()
  })

  it('lists what was rejected in the last days, once per event, and not what was taken later', async () => {
    const w = world()
    const order = w.t.open(w.ana)
    // A waiter cannot charge: rejected.
    const payment = {
      payment_id: newId(),
      check_id: null,
      register_shift_id: newId(),
      method: 'cash',
      amount: 1_000,
      tip: 0,
      tendered: 1_000,
      change: 0,
      rounding_adjustment: 0,
      rounding: null,
      cardTerminal: null,
      charge_reference: null,
    }
    expect(w.ana.submit(order, 'PaymentRecorded', payment).status).toBe('rejected')
    const r = (await w.review()).json()
    expect(r.rejected).toHaveLength(1)
    expect(r.rejected[0]).toMatchObject({ type: 'PaymentRecorded', order_id: order })
    expect(r.rejected[0].reason).toBeTruthy()
    // Rejected is not pending: the device already said so and there is nothing to do here.
    expect(r.pending).toBe(0)
  })

  it('a stored content that is not JSON does not break the list', async () => {
    const w = world()
    w.t.db
      .prepare(
        `INSERT INTO rejected_events (restaurant_id, event_id, device_id, reason, content, content_hash, received_at)
         VALUES (?, ?, ?, 'invalid_message', '{roto', 'h', ?)`,
      )
      .run(
        w.t.restaurantId,
        newId(),
        w.ana.connection.deviceId,
        new Date(w.t.clock()).toISOString(),
      )
    const r = await w.review()
    expect(r.statusCode).toBe(200)
    expect(r.json().rejected[0]).toMatchObject({ type: null, order_id: null, event: null })
  })
})
