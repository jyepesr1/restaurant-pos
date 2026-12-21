import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { setupPrinting } from '../printing/printing-setup'

// QA of «Revisar lo apartado»: edges of the discard (final), what the list hides, the window of
// settled entries, the permissions and the garbage in the stored content.

function world() {
  const t = setupPrinting()
  const cashier = t.device('cashier', 'register')
  const admin = t.device('admin', 'register')
  const ana = t.device('waiter')
  const review = (e = cashier) => t.post('/api/review', e.sessionBody, e.token)
  const discard = (eventId: string, e = admin) =>
    t.post('/api/review/quarantine/discard', { ...e.sessionBody, event_id: eventId }, e.token)
  const reviewed = (conflictId: string, e = cashier) =>
    t.post('/api/review/conflicts/reviewed', { ...e.sessionBody, conflict_id: conflictId }, e.token)
  const put = (
    table: 'quarantined_events' | 'rejected_events',
    content: unknown,
    at: string,
    extra: { id?: string; reason?: string; type?: string } = {},
  ) => {
    const id = extra.id ?? newId()
    const text = typeof content === 'string' ? content : JSON.stringify(content)
    if (table === 'quarantined_events')
      t.db
        .prepare(
          `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          t.restaurantId,
          id,
          ana.connection.deviceId,
          extra.reason ?? 'revoked_device',
          text,
          at,
        )
    else
      t.db
        .prepare(
          `INSERT INTO rejected_events (restaurant_id, event_id, device_id, reason, content, content_hash, received_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          t.restaurantId,
          id,
          ana.connection.deviceId,
          extra.reason ?? 'no_permission',
          text,
          newId(),
          at,
        )
    return id
  }
  const now = () => new Date(t.clock()).toISOString()
  const ago = (days: number) => new Date(t.clock() - days * 86_400_000).toISOString()
  const content = (id: string, type: string, data: object, order = newId()) => ({
    id,
    type,
    aggregate_type: 'order',
    aggregate_id: order,
    data,
    user_id: t.people.waiter.userId,
    device_id: ana.connection.deviceId,
  })
  return { t, cashier, admin, ana, review, discard, reviewed, put, now, ago, content }
}

describe('review QA: the list', () => {
  it('a rejected event also hides the session and the signature', async () => {
    const w = world()
    const id = newId()
    w.put(
      'rejected_events',
      { ...w.content(id, 'ItemAdded', {}), session_id: newId(), signature: 'sig', secret: 's' },
      w.now(),
      { id },
    )
    const [r] = (await w.review()).json().rejected
    expect(r.event).not.toHaveProperty('session_id')
    expect(r.event).not.toHaveProperty('signature')
  })

  it('settled entries older than the window leave the list; pending ones never do', async () => {
    const w = world()
    const oldPending = newId()
    w.put('quarantined_events', w.content(oldPending, 'ItemAdded', {}), w.ago(30), {
      id: oldPending,
    })
    const oldResolved = newId()
    w.put('quarantined_events', w.content(oldResolved, 'ItemAdded', {}), w.ago(30), {
      id: oldResolved,
    })
    w.t.db
      .prepare(
        `UPDATE quarantined_events SET resolved_at = ?, resolution = 'discarded' WHERE event_id = ?`,
      )
      .run(w.ago(20), oldResolved)
    w.put('rejected_events', w.content(newId(), 'ItemAdded', {}), w.ago(10))
    const r = (await w.review()).json()
    expect(r.quarantined.map((q: { event_id: string }) => q.event_id)).toEqual([oldPending])
    expect(r.rejected).toEqual([])
    expect(r.pending).toBe(1)
  })

  it('an event of another aggregate type is not taken for an order', async () => {
    const w = world()
    const id = newId()
    w.put(
      'quarantined_events',
      { ...w.content(id, 'TableMoved', {}), aggregate_type: 'table' },
      w.now(),
      {
        id,
      },
    )
    const [q] = (await w.review()).json().quarantined
    expect(q.order_id).toBeNull()
    expect(q.opened).toBeNull()
  })

  it('a quarantined content that is a JSON array or a number does not break the list', async () => {
    const w = world()
    w.put('quarantined_events', '[1,2]', w.now())
    w.put('quarantined_events', '42', w.now())
    w.put('quarantined_events', 'null', w.now())
    const r = await w.review()
    expect(r.statusCode).toBe(200)
    expect(r.json().quarantined).toHaveLength(3)
    expect(r.json().pending).toBe(3)
  })

  it('a quarantined opening without data or with odd data gives no «opened»', async () => {
    const w = world()
    const order = newId()
    w.put(
      'quarantined_events',
      { ...w.content(newId(), 'OrderOpened', {}, order), data: 'x' },
      w.now(),
    )
    const item = newId()
    w.put('quarantined_events', w.content(item, 'ItemAdded', {}, order), w.now(), { id: item })
    const r = (await w.review()).json()
    const q = r.quarantined.find((x: { event_id: string }) => x.event_id === item)
    expect(q.opened).toBeNull()
  })
})

describe('review QA: permissions and input', () => {
  it('a wrong secret or a session of another kind cannot list or discard', async () => {
    const w = world()
    const id = newId()
    w.put('quarantined_events', w.content(id, 'ItemAdded', {}), w.now(), { id })
    const bad = { ...w.admin.sessionBody, secret: 'nope' }
    const list = await w.t.post('/api/review', bad, w.admin.token)
    expect([401, 403]).toContain(list.statusCode)
    const d = await w.t.post(
      '/api/review/quarantine/discard',
      { ...bad, event_id: id },
      w.admin.token,
    )
    expect([401, 403]).toContain(d.statusCode)
    // Extra fields are refused (strict body) and ids of the wrong length too.
    expect(
      (await w.t.post('/api/review', { ...w.admin.sessionBody, extra: 1 }, w.admin.token))
        .statusCode,
    ).toBe(400)
    expect((await w.discard('short')).statusCode).toBe(400)
    expect((await w.reviewed('short')).statusCode).toBe(400)
    expect((await w.reviewed(newId())).statusCode).toBe(404)
    expect((await w.review()).json().pending).toBe(1)
  })

  it('a waiter cannot mark a conflict as reviewed nor discard', async () => {
    const w = world()
    const id = newId()
    w.put('quarantined_events', w.content(id, 'ItemAdded', {}), w.now(), { id })
    expect((await w.discard(id, w.ana)).statusCode).toBe(403)
    expect((await w.reviewed(newId(), w.ana)).statusCode).toBe(403)
  })

  it('every money type stays in quarantine when discarding', async () => {
    const w = world()
    for (const type of ['PaymentRecorded', 'PaymentVoided', 'RefundRecorded']) {
      const id = newId()
      w.put('quarantined_events', w.content(id, type, {}), w.now(), { id })
      const r = await w.discard(id)
      // A type the hub does not list as money would be discardable: that is the finding.
      expect([type, r.statusCode]).toEqual([type, 409])
    }
  })

  it('a content that is JSON but not an event can be discarded and does not crash', async () => {
    const w = world()
    const id = w.put('quarantined_events', '[1]', w.now())
    expect((await w.discard(id)).statusCode).toBe(204)
    expect((await w.review()).json().pending).toBe(0)
  })
})

describe('review QA: discarding is final', () => {
  it('a resend with a session the PC does not know does not bring it back to pending', async () => {
    const w = world()
    const order = w.t.open(w.ana)
    const raw = w.t.event(
      w.ana.connection,
      w.ana.session,
      'ItemAdded',
      { item_id: newId(), product_id: newId(), name: 'Tagliata', quantity: 1 } as never,
      { aggregate_id: order, base_sequence: 1 } as never,
    ) as { id: string }
    w.put('quarantined_events', raw, w.now(), { id: raw.id, reason: 'unknown_session' })
    expect((await w.discard(raw.id)).statusCode).toBe(204)
    // Sent again with a session that does not exist: it must not be quarantined again.
    const again = w.t.hub.receiveBatch(w.ana.connection, [{ ...raw, session_id: newId() }])
    expect(again.results[0]).toMatchObject({ status: 'rejected' })
    const r = (await w.review()).json()
    expect(r.pending).toBe(0)
    expect(w.t.db.prepare('SELECT 1 FROM events WHERE id = ?').get(raw.id)).toBeUndefined()
  })

  it('the same id sent again with other content is not applied either', async () => {
    const w = world()
    const order = w.t.open(w.ana)
    const raw = w.t.event(
      w.ana.connection,
      w.ana.session,
      'ItemAdded',
      { item_id: newId(), product_id: newId(), name: 'Tagliata', quantity: 1 } as never,
      { aggregate_id: order, base_sequence: 1 } as never,
    ) as { id: string; data: Record<string, unknown> }
    w.put('quarantined_events', raw, w.now(), { id: raw.id })
    await w.discard(raw.id)
    const changed = { ...raw, data: { ...raw.data, quantity: 9 } }
    const again = w.t.hub.receiveBatch(w.ana.connection, [changed])
    expect(w.t.db.prepare('SELECT 1 FROM events WHERE id = ?').get(raw.id)).toBeUndefined()
    expect(again.results[0]?.status).not.toBe('confirmed')
  })

  it('discarding twice leaves one «discarded» rejection and one audit', async () => {
    const w = world()
    const id = newId()
    w.put('quarantined_events', w.content(id, 'ItemAdded', {}), w.now(), { id })
    await w.discard(id)
    expect((await w.discard(id)).statusCode).toBe(409)
    const n = w.t.db
      .prepare(
        `SELECT COUNT(*) AS n FROM rejected_events WHERE event_id = ? AND reason = 'discarded'`,
      )
      .get(id)?.n
    expect(n).toBe(1)
    expect(w.t.audits().filter((a) => a.data.action === 'quarantine_discarded')).toHaveLength(1)
  })
})
