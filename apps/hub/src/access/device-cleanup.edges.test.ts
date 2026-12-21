import { describe, expect, it } from 'vitest'
import { DEVICE_CAP, DEVICE_CAP_IDLE_HOURS, DEVICE_IDLE_DAYS } from './service'
import { setupAccess } from './setup'

// Edges of retiring idle devices: the exact limits, open sessions, the sockets, and a registration
// that fails half way.

const HOUR = 3_600_000
const DAY = 24 * HOUR

type M = ReturnType<typeof setupAccess>

function freshPhone(m: M) {
  const r = m.access.signIn({ pin: m.people.waiter.pin as string }, null, '10.0.1.1')
  if (!r.ok || !r.device) throw new Error(r.ok ? 'no device' : r.message)
  return { id: r.device.deviceId, sessionId: r.sessionId }
}
const revoked = (m: M, id: string) =>
  m.db.prepare('SELECT revoked_at FROM devices WHERE id = ?').get(id)?.revoked_at ?? null
const sessionClosed = (m: M, id: string) =>
  m.db.prepare('SELECT closed_at FROM sessions WHERE id = ?').get(id)?.closed_at ?? null
const active = (m: M) =>
  Number(m.db.prepare('SELECT count(*) AS n FROM devices WHERE revoked_at IS NULL').get()?.n)

describe('retiring idle devices: edges', () => {
  it('exactly 30 days idle is retired; one millisecond less is not', async () => {
    const m = setupAccess()
    const a = freshPhone(m)
    m.advance(DEVICE_IDLE_DAYS * DAY - 1)
    freshPhone(m)
    expect(revoked(m, a.id)).toBeNull()
    m.advance(1)
    // `a` is now exactly 30 days idle (the phone above signed in 1 ms earlier).
    freshPhone(m)
    expect(revoked(m, a.id)).toBe(m.clock())
    await Promise.resolve()
    expect(m.revokedIds.filter((x) => x === a.id)).toHaveLength(1)
  })

  it('a retired phone has its open sessions closed', () => {
    const m = setupAccess()
    const a = freshPhone(m)
    expect(sessionClosed(m, a.sessionId)).toBeNull()
    m.advance(DEVICE_IDLE_DAYS * DAY)
    // Its session was last used when it signed in: idle as long as the device.
    freshPhone(m)
    expect(revoked(m, a.id)).not.toBeNull()
    expect(sessionClosed(m, a.sessionId)).toBe(m.clock())
  })

  it('every idle phone is retired in one go and each socket is told once', async () => {
    const m = setupAccess()
    const old = [freshPhone(m), freshPhone(m), freshPhone(m)]
    m.advance(DEVICE_IDLE_DAYS * DAY + 1)
    const next = freshPhone(m)
    await Promise.resolve()
    for (const p of old) {
      expect(revoked(m, p.id)).not.toBeNull()
      expect(m.revokedIds.filter((x) => x === p.id)).toHaveLength(1)
    }
    expect(revoked(m, next.id)).toBeNull()
  })

  it('below the cap nobody is retired for the cap; at it, the 12 hour limit is exact', () => {
    const m = setupAccess()
    const phones: string[] = []
    while (active(m) < DEVICE_CAP - 1) {
      phones.push(freshPhone(m).id)
      m.advance(1000)
    }
    m.advance(DEVICE_CAP_IDLE_HOURS * HOUR)
    freshPhone(m) // 59 active before: now 60, nothing retired.
    expect(active(m)).toBe(DEVICE_CAP)
    expect(revoked(m, phones[0] as string)).toBeNull()
    // 60 active: the oldest (idle a little over 12 h) makes room... but only if >= 12 h.
    const oldest = phones[0] as string
    const used = Date.parse(
      String(
        m.db.prepare('SELECT max(last_used) AS u FROM sessions WHERE device_id = ?').get(oldest)?.u,
      ),
    )
    const wait = used + DEVICE_CAP_IDLE_HOURS * HOUR - Date.parse(m.clock())
    expect(wait).toBeLessThanOrEqual(0)
  })

  it('a registration that fails afterwards leaves the idle phones as they were', async () => {
    const m = setupAccess()
    const a = freshPhone(m)
    m.advance(DEVICE_IDLE_DAYS * DAY + 1)
    const prepare = m.db.prepare.bind(m.db)
    m.db.prepare = ((sql: string) => {
      if (sql.includes('INSERT INTO device_credentials')) throw new Error('disk full')
      return prepare(sql)
    }) as typeof m.db.prepare
    expect(() => freshPhone(m)).toThrow()
    m.db.prepare = prepare as typeof m.db.prepare
    expect(revoked(m, a.id)).toBeNull()
    expect(sessionClosed(m, a.sessionId)).toBeNull()
    await Promise.resolve()
    // Rolled back: its socket must not be closed for a retirement that never happened.
    expect(m.revokedIds).not.toContain(a.id)
  })
})
