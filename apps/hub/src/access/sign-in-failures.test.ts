import { describe, expect, it } from 'vitest'
import { setupAccess } from './setup'

// The failed sign-ins stay recorded on the register PC (task «Caja y dinero», migration 0008) so
// the register can warn about them: whose it was if the hub knows, from which device and whether
// it locked them for a while. What was typed (a PIN, a password) is never kept.

const day = '2026-10-24'

describe('sign-in failures', () => {
  it('a PIN that is nobody’s, one without permission and a wrong password are recorded', () => {
    const m = setupAccess()
    const { connection } = m.pair('waiter', 'Celular de Ana')
    expect(m.access.startSession(connection, '0000').ok).toBe(false)
    expect(
      m.access.signIn({ email: 'carlos@spritz.test', password: 'mala' }, null, '10.0.0.5').ok,
    ).toBe(false)
    expect(
      m.access.signIn({ email: 'nadie@spritz.test', password: 'x' }, null, '10.0.0.5').ok,
    ).toBe(false)
    const failures = m.access.signInFailures(day)
    expect(failures).toHaveLength(3)
    expect(failures.map((f) => [f.kind, f.label, f.user_name])).toEqual(
      expect.arrayContaining([
        ['pin', 'PIN que no es de nadie', null],
        ['password', 'carlos@spritz.test', 'Carlos'],
        ['password', 'nadie@spritz.test', null],
      ]),
    )
    expect(failures.find((f) => f.kind === 'pin')?.device_name).toBe('Celular de Ana')
    // Nothing typed is kept.
    const raw = JSON.stringify(m.db.prepare('SELECT * FROM sign_in_failures').all())
    for (const typed of ['0000', 'mala', '"x"']) expect(raw).not.toContain(typed)
  })

  it('after three wrong PINs it says it locked them (there is a wait now)', () => {
    const m = setupAccess()
    const { connection } = m.pair('waiter')
    for (let i = 0; i < 3; i++) m.access.startSession(connection, '0000')
    const failures = m.access.signInFailures(day)
    // While it waits, another attempt is not even tried (nor recorded).
    expect(failures.map((f) => f.locked)).toEqual([true, false, false])
    expect(m.access.startSession(connection, '0000').ok).toBe(false)
    expect(m.access.signInFailures(day)).toHaveLength(3)
  })

  it('a password typed in the username field is not kept', () => {
    const m = setupAccess()
    m.withUsernames('cashier')
    expect(m.access.signIn({ user: 'secreto-123', password: 'x' }, null, '10.0.0.5').ok).toBe(false)
    expect(m.access.signIn({ user: 'carlos', password: 'mala-clave' }, null, '10.0.0.5').ok).toBe(
      false,
    )
    const failures = m.access.signInFailures(day)
    expect(failures.map((f) => f.label).sort()).toEqual(['Carlos', 'Usuario o correo desconocido'])
    expect(JSON.stringify(failures)).not.toContain('secreto')
  })

  it('only the asked business day, newest first, at most the limit', () => {
    const m = setupAccess()
    const { connection } = m.pair('waiter')
    m.access.startSession(connection, '0000')
    m.advance(60_000)
    m.access.startSession(connection, '0001')
    expect(m.access.signInFailures('2026-10-23')).toEqual([])
    const [newest, oldest] = m.access.signInFailures(day)
    expect((newest?.at ?? '') > (oldest?.at ?? '')).toBe(true)
    expect(m.access.signInFailures(day, 1)).toHaveLength(1)
  })
})
