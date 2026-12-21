import { newId } from '@pos/core'
import { eventFingerprint } from '@pos/sync'
import { describe, expect, it } from 'vitest'
import { auditedAction } from '../audit'
import { setupPrinting } from '../printing/printing-setup'
import { rescueTarget } from '../printing/register-status'
import { rejectDiscarded } from './discard'

// QA of the discard that is final and of the rejected money shown as settled (closing of phase 1).

function world() {
  const t = setupPrinting()
  const cashier = t.device('cashier', 'register')
  const ana = t.device('waiter')
  const now = () => new Date(t.clock()).toISOString()
  const review = async () =>
    (await t.post('/api/review', cashier.sessionBody, cashier.token)).json() as {
      rejected: { event_id: string; resolved: { resolution: string; by: string | null } | null }[]
      quarantine: { event_id: string }[]
    }
  const quarantine = (content: unknown, id = newId()) => {
    t.db
      .prepare(
        `INSERT INTO quarantined_events (restaurant_id, event_id, device_id, reason, content, received_at)
         VALUES (?, ?, ?, 'revoked_device', ?, ?)`,
      )
      .run(
        t.restaurantId,
        id,
        ana.connection.deviceId,
        typeof content === 'string' ? content : JSON.stringify(content),
        now(),
      )
    return id
  }
  /** A rejected row as the hub keeps it; returns its stored content. */
  const rejected = (type: string, id: string) => {
    const content = JSON.stringify({
      id,
      type,
      aggregate_type: 'order',
      aggregate_id: newId(),
      data: {},
    })
    t.db
      .prepare(
        `INSERT INTO rejected_events (restaurant_id, event_id, device_id, reason, content, content_hash, received_at)
         VALUES (?, ?, ?, 'other_register_shift', ?, ?, ?)`,
      )
      .run(t.restaurantId, id, ana.connection.deviceId, content, newId(), now())
    return content
  }
  const audit = (action: 'held_payment_recorded' | 'held_payment_discarded', target: string) =>
    t.hub.recordAudit(
      auditedAction(
        action,
        {
          userId: t.people.cashier.userId,
          deviceId: cashier.connection.deviceId,
          sessionId: cashier.session.sessionId,
          secret: cashier.session.secret,
        },
        { id: target, detail: 'x' },
        now(),
      ),
    )
  const rejections = (id: string) =>
    t.db.prepare('SELECT reason FROM rejected_events WHERE event_id = ?').all(id)
  return { t, review, quarantine, rejected, audit, rejections, now }
}

describe('rejectDiscarded', () => {
  it('content that is not an event object leaves no rejection', () => {
    const w = world()
    for (const content of ['[1,2]', 'null', '"texto"', '12']) {
      const id = w.quarantine(content)
      rejectDiscarded(w.t.db, w.t.restaurantId, id, content, w.now())
      expect(w.rejections(id)).toEqual([])
    }
  })

  it('an event that is not in quarantine leaves nothing, and a repeat does not duplicate', () => {
    const w = world()
    const raw = { id: newId(), type: 'PaymentRecorded', data: { amount: 1 } }
    rejectDiscarded(w.t.db, w.t.restaurantId, raw.id, JSON.stringify(raw), w.now())
    expect(w.rejections(raw.id)).toEqual([])
    w.quarantine(raw, raw.id)
    for (let i = 0; i < 3; i++)
      rejectDiscarded(w.t.db, w.t.restaurantId, raw.id, JSON.stringify(raw), w.now())
    expect(w.rejections(raw.id)).toEqual([{ reason: 'discarded' }])
    const hash = w.t.db
      .prepare('SELECT content_hash FROM rejected_events WHERE event_id = ?')
      .get(raw.id)
    expect(hash?.content_hash).toBe(eventFingerprint(raw))
  })

  it('does not touch another restaurant’s quarantine with the same event id', () => {
    const w = world()
    const raw = { id: newId(), type: 'PaymentRecorded', data: {} }
    w.quarantine(raw, raw.id)
    rejectDiscarded(w.t.db, 'otro-restaurante', raw.id, JSON.stringify(raw), w.now())
    expect(w.rejections(raw.id)).toEqual([])
  })
})

describe('rejected money settled at the register close', () => {
  it('a rejected void or refund shows as settled, like a payment', async () => {
    const w = world()
    for (const type of ['PaymentVoided', 'RefundRecorded', 'PaymentRecorded']) {
      const id = newId()
      w.rejected(type, id)
      expect((await w.review()).rejected.find((r) => r.event_id === id)?.resolved).toBeNull()
      w.audit('held_payment_recorded', id)
      expect((await w.review()).rejected.find((r) => r.event_id === id)?.resolved).toMatchObject({
        resolution: 'accepted',
      })
    }
  })

  it('the latest audit wins, and an event that is not money is never marked settled', async () => {
    const w = world()
    const money = newId()
    w.rejected('PaymentRecorded', money)
    w.audit('held_payment_recorded', money)
    w.audit('held_payment_discarded', money)
    const other = newId()
    w.rejected('ItemAdded', other)
    w.audit('held_payment_recorded', other)
    const r = (await w.review()).rejected
    expect(r.find((x) => x.event_id === money)?.resolved).toMatchObject({
      resolution: 'discarded',
    })
    expect(r.find((x) => x.event_id === other)?.resolved).toBeNull()
  })

  it('a rejected money event with an id that is not a ULID is settled through the rescue id', async () => {
    const w = world()
    const key = `no-id-${'a'.repeat(16)}`
    const content = w.rejected('PaymentRecorded', key)
    expect((await w.review()).rejected.find((r) => r.event_id === key)?.resolved).toBeNull()
    w.audit('held_payment_discarded', rescueTarget(key, content))
    expect((await w.review()).rejected.find((r) => r.event_id === key)?.resolved).toMatchObject({
      resolution: 'discarded',
    })
  })

  it('an audit for another payment does not settle this one', async () => {
    const w = world()
    const a = newId()
    const b = newId()
    w.rejected('PaymentRecorded', a)
    w.rejected('PaymentRecorded', b)
    w.audit('held_payment_recorded', a)
    const r = (await w.review()).rejected
    expect(r.find((x) => x.event_id === a)?.resolved).not.toBeNull()
    expect(r.find((x) => x.event_id === b)?.resolved).toBeNull()
  })
})
