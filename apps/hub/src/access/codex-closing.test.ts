import { sessionCloseProof } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { setupAccess } from './setup'

// Findings of the Codex review at the closing of phase 1: a session closed later with a proof
// that only closes it, and sign-ins that wait for scrypt with the device as it is after the wait.

describe('closing later a session closed without connection', () => {
  it('the proof of the secret closes it; a wrong one, or from another device, does not', () => {
    const m = setupAccess()
    const phone = m.pair('waiter')
    const other = m.pair('waiter')
    const s = m.signIn(phone.connection, 'waiter')
    const open = () =>
      m.db.prepare('SELECT closed_at FROM sessions WHERE id = ?').get(s.sessionId)?.closed_at ===
      null
    const proof = sessionCloseProof(s.secret)
    expect(
      m.access.closeSessionLater(phone.connection, {
        sessionId: s.sessionId,
        proof: 'a'.repeat(64),
      }),
    ).toMatchObject({ ok: false, code: 'invalid_session' })
    expect(
      m.access.closeSessionLater(other.connection, { sessionId: s.sessionId, proof }),
    ).toMatchObject({ ok: false, code: 'invalid_session' })
    expect(open()).toBe(true)
    expect(m.access.closeSessionLater(phone.connection, { sessionId: s.sessionId, proof })).toEqual(
      { ok: true },
    )
    expect(open()).toBe(false)
    // Told twice (the answer was lost): still fine, nothing else changes.
    expect(m.access.closeSessionLater(phone.connection, { sessionId: s.sessionId, proof })).toEqual(
      { ok: true },
    )
  })

  it('the proof does not sign events nor open a session: it is not the secret', () => {
    const m = setupAccess()
    const phone = m.pair('waiter')
    const s = m.signIn(phone.connection, 'waiter')
    const r = m.access.closeSession(phone.connection, {
      sessionId: s.sessionId,
      secret: sessionCloseProof(s.secret),
    })
    expect(r.ok).toBe(false)
  })
})

describe('signing in while scrypt is computed (Codex, closing of phase 1)', () => {
  it('a device retired during the wait does not get a session', async () => {
    const m = setupAccess()
    const phone = m.pair('waiter')
    const pending = m.access.signInAsync(
      { pin: m.people.waiter.pin as string },
      phone.connection,
      '10.0.0.9',
    )
    m.db
      .prepare('UPDATE devices SET revoked_at = ? WHERE id = ?')
      .run(new Date(m.clock()).toISOString(), phone.connection.deviceId)
    expect(await pending).toMatchObject({ ok: false, code: 'revoked_device' })
    expect(
      m.db
        .prepare('SELECT count(*) AS n FROM sessions WHERE device_id = ? AND closed_at IS NULL')
        .get(phone.connection.deviceId)?.n,
    ).toBe(0)
  })

  it('a device that is still fine signs in as always', async () => {
    const m = setupAccess()
    const phone = m.pair('waiter')
    const r = await m.access.signInAsync(
      { pin: m.people.waiter.pin as string },
      phone.connection,
      '10.0.0.9',
    )
    expect(r.ok).toBe(true)
  })
})
