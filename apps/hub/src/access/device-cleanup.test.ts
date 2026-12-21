import { describe, expect, it } from 'vitest'
import { DEVICE_CAP, DEVICE_CAP_IDLE_HOURS, DEVICE_IDLE_DAYS } from './service'
import { setupAccess } from './setup'

// Devices that pile up (closing of phase 1): every browser without saved data that signs in is a
// new device. When one more is registered, the waiter phones unused for a month are retired, and
// past the cap the one unused the longest; registers and kitchen screens only by hand.

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** A waiter signing in from a browser without saved data: a new device. */
function freshPhone(m: ReturnType<typeof setupAccess>) {
  const r = m.access.signIn({ pin: m.people.waiter.pin as string }, null, '10.0.1.1')
  if (!r.ok || !r.device) throw new Error(r.ok ? 'no device' : r.message)
  return r.device.deviceId
}

const revoked = (m: ReturnType<typeof setupAccess>, id: string) =>
  m.db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(id)?.revoked_at ?? null

const active = (m: ReturnType<typeof setupAccess>) =>
  Number(m.db.prepare('SELECT count(*) AS n FROM devices WHERE revoked_at IS NULL').get()?.n)

describe('retiring devices nobody uses', () => {
  it('a phone unused for a month is retired when another one signs in; one used recently stays', async () => {
    const m = setupAccess()
    const old = freshPhone(m)
    m.advance((DEVICE_IDLE_DAYS - 2) * DAY)
    const recent = freshPhone(m)
    m.advance(3 * DAY)
    expect(revoked(m, old)).toBeNull()
    const another = freshPhone(m)
    expect(revoked(m, old)).toBe(m.clock())
    expect(revoked(m, recent)).toBeNull()
    expect(revoked(m, another)).toBeNull()
    // Its socket closes, as when it is retired by hand.
    await Promise.resolve()
    expect(m.revokedIds).toContain(old)
    expect(m.revokedIds).not.toContain(recent)
  })

  it('a session used counts as use: a phone signed in yesterday is not idle', () => {
    const m = setupAccess()
    const phone = freshPhone(m)
    m.advance((DEVICE_IDLE_DAYS - 1) * DAY)
    // The phone is used again (its session touched) a day before the month.
    m.db.prepare('UPDATE sessions SET last_used = ? WHERE device_id = ?').run(m.clock(), phone)
    m.advance(2 * DAY)
    freshPhone(m)
    expect(revoked(m, phone)).toBeNull()
  })

  it('registers and kitchen screens are never retired on their own', () => {
    const m = setupAccess()
    const register = m.pair('register')
    const screen = m.pair('kds')
    m.advance((DEVICE_IDLE_DAYS + 5) * DAY)
    freshPhone(m)
    expect(revoked(m, register.connection.deviceId)).toBeNull()
    expect(revoked(m, screen.connection.deviceId)).toBeNull()
  })

  it(`with ${DEVICE_CAP} active, the one unused the longest makes room, if it was idle long enough`, () => {
    const m = setupAccess()
    const phones: string[] = []
    // The admin's register is one of them.
    while (active(m) < DEVICE_CAP) {
      phones.push(freshPhone(m))
      m.advance(60_000)
    }
    // All used in the last hours: the new one is registered anyway (nobody is left out).
    const extra = freshPhone(m)
    expect(active(m)).toBe(DEVICE_CAP + 1)
    expect(revoked(m, extra)).toBeNull()
    m.advance(DEVICE_CAP_IDLE_HOURS * HOUR)
    const next = freshPhone(m)
    expect(revoked(m, phones[0] as string)).toBe(m.clock())
    expect(revoked(m, next)).toBeNull()
    expect(active(m)).toBe(DEVICE_CAP + 1)
  })
})
