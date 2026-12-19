import { newId, PERMISSIONS } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { setupApi } from './api-setup'
import { passwordHash } from './secrets'
import { type AccessSetup, setupAccess } from './setup'
import { saveRole, saveStaffMember } from './staff'

// ADR-019 sign-in rules at the register and with PIN (task 1.15): the email as typed, the answers
// that must not reveal who exists, the growing wait, someone from before the email, a temporary
// password, and who may authorize with a PIN. Manual clock: nothing really waits.

const FP = 'a'.repeat(64)
const SYSTEM_AUTHOR = { userId: null, deviceId: null }

const cloud = (password: string, changedAt: string, mustChange = false) => ({
  verifier: passwordHash(password, 1),
  changedAt,
  mustChange,
})

/** A cashier with an email whose password already is the cloud's. */
function linkedCashier(
  m: AccessSetup,
  email = 'cajero@spritz.test',
  password = 'clave-de-la-nube',
) {
  const { userId } = m.access.createUser({
    name: 'Cajero Uno',
    roleId: m.roles.cashier,
    email,
    password: 'temporal-12345',
  })
  m.access.applyCloudPassword(userId, cloud(password, '2026-10-24T10:00:00.000Z'))
  return { userId, email, password }
}

describe('the email as it is typed', () => {
  const variants = (email: string) => [
    email,
    email.toUpperCase(),
    `  ${email}  `,
    `\t${email}\n`,
    email.replace(/^./, (c) => c.toUpperCase()),
  ]

  it('capitals and spaces around it open the same account, with the same must-change flag', () => {
    const m = setupAccess()
    const { email, password } = linkedCashier(m, 'Carlos.Perez@Spritz.Test')
    expect(m.access.emailOf(m.access.userByEmail(email)?.id as string)).toBe(
      'carlos.perez@spritz.test',
    )
    for (const [i, typed] of variants(email).entries()) {
      const r = m.access.signIn({ email: typed, password }, null, `10.0.1.${i}`)
      expect(r, typed).toMatchObject({ ok: true, mustChangePassword: false })
    }
  })

  it('the password is not trimmed or lowercased', () => {
    const m = setupAccess()
    const { email, password } = linkedCashier(m)
    for (const [i, typed] of [` ${password}`, `${password} `, password.toUpperCase()].entries())
      expect(m.access.signIn({ email, password: typed }, null, `10.0.2.${i}`)).toMatchObject({
        ok: false,
        code: 'invalid_credentials',
      })
  })

  it('an email in decomposed unicode (NFD) is the same email', () => {
    const m = setupAccess()
    const { password } = linkedCashier(m, 'josé@spritz.test')
    const r = m.access.signIn({ email: 'jose\u0301@SPRITZ.test', password }, null, '10.0.3.1')
    expect(r).toMatchObject({ ok: true })
  })

  it('a password longer than 200 never matches, even if its first 200 characters are the password', () => {
    const m = setupAccess()
    const long = 'x'.repeat(200)
    const { email } = linkedCashier(m, 'largo@spritz.test', long)
    expect(m.access.signIn({ email, password: long }, null, '10.0.4.1')).toMatchObject({ ok: true })
    expect(m.access.signIn({ email, password: `${long}y` }, null, '10.0.4.2')).toMatchObject({
      ok: false,
      code: 'invalid_credentials',
    })
  })

  it('an archived person cannot sign in and their email is free again', () => {
    const m = setupAccess()
    const { userId, email, password } = linkedCashier(m)
    m.access.archiveUser(userId)
    expect(m.access.signIn({ email, password }, null, '10.0.5.1')).toMatchObject({
      ok: false,
      code: 'invalid_credentials',
    })
    expect(() =>
      m.access.createUser({
        name: 'Otro',
        roleId: m.roles.cashier,
        email,
        password: 'otra-clave-1',
      }),
    ).not.toThrow()
  })

  it('two people cannot share an email in a restaurant, in any spelling', () => {
    const m = setupAccess()
    linkedCashier(m)
    for (const email of ['CAJERO@spritz.test', ' cajero@spritz.test '])
      expect(() =>
        m.access.createUser({
          name: 'Otro',
          roleId: m.roles.cashier,
          email,
          password: 'otra-clave-1',
        }),
      ).toThrow(/Ya hay alguien/)
  })
})

describe('a missing email and a wrong password answer the same', () => {
  const attempt = (m: AccessSetup, email: string, ip: string) =>
    m.access.signIn({ email, password: 'no-es-la-clave' }, null, ip)

  it('the same code, message and wait at every attempt of the sequence', () => {
    const real = setupAccess()
    const ghost = setupAccess()
    linkedCashier(real)
    for (let i = 0; i < 6; i++) {
      const a = attempt(real, 'cajero@spritz.test', '10.0.6.1')
      const b = attempt(ghost, 'nadie@spritz.test', '10.0.6.1')
      expect(a).toEqual(b)
      expect(a).toMatchObject({ ok: false })
      // After a wait, the next attempt (the clocks move together).
      real.advance(70_000)
      ghost.advance(70_000)
    }
  })

  it('also for what is not an email, an empty one and an archived person', () => {
    for (const email of ['nadie@spritz.test', 'no es correo', '', '   ', 'cajero@spritz.test']) {
      const m = setupAccess()
      const { userId } = linkedCashier(m)
      m.access.archiveUser(userId)
      expect(
        m.access.signIn({ email, password: 'no-es-la-clave' }, null, '10.0.7.1'),
        email,
      ).toEqual({
        ok: false,
        code: 'invalid_credentials',
        message: 'Correo o contraseña incorrectos',
        waitMs: 0,
      })
    }
  })

  it('through the API the status and body are identical, and no device is registered', async () => {
    const api = setupApi()
    linkedCashier(api)
    const a = await api.post('/api/sign-in', {
      email: 'cajero@spritz.test',
      password: 'mala-clave-x',
    })
    const b = await api.post('/api/sign-in', {
      email: 'fantasma@spritz.test',
      password: 'mala-clave-x',
    })
    expect(a.statusCode).toBe(401)
    expect(a.statusCode).toBe(b.statusCode)
    expect(a.json()).toEqual(b.json())
    expect(Number(api.db.prepare('SELECT count(*) AS n FROM devices').get()?.n)).toBe(0)
  })
})

describe('the wait grows per email and per device', () => {
  const wrong = (m: AccessSetup, email: string, source: string) =>
    m.access.signIn({ email, password: 'no-es-la-clave' }, null, source)

  it('per device: two free attempts, then 2 s, 4 s, 8 s…, and "wait" while it lasts', () => {
    const m = setupAccess()
    const waits: unknown[] = []
    for (let i = 0; i < 6; i++) {
      const r = wrong(m, `quien${i}@spritz.test`, '10.0.8.1')
      if (r.ok) throw new Error('should fail')
      waits.push(r.waitMs)
      // Right before the wait ends it still says wait; after it, the attempt counts again.
      if ((r.waitMs ?? 0) > 0)
        expect(wrong(m, `otro${i}@spritz.test`, '10.0.8.1')).toMatchObject({
          ok: false,
          code: 'wait',
        })
      m.advance((r.waitMs ?? 0) + 1)
    }
    expect(waits.slice(0, 3)).toEqual([0, 0, 2000])
    for (let i = 3; i < waits.length; i++)
      expect(waits[i] as number).toBeGreaterThanOrEqual(waits[i - 1] as number)
  })

  it('the right password does not skip the wait, and works once it ends', () => {
    const m = setupAccess()
    const { email, password } = linkedCashier(m)
    let last = 0
    for (let i = 0; i < 3; i++) {
      const r = wrong(m, email, '10.0.9.1')
      if (!r.ok) last = r.waitMs ?? 0
    }
    expect(last).toBeGreaterThan(0)
    expect(m.access.signIn({ email, password }, null, '10.0.9.1')).toMatchObject({
      ok: false,
      code: 'wait',
    })
    // From another device the email's own wait still holds (rotating IPs does not avoid it).
    expect(m.access.signIn({ email, password }, null, '10.0.9.2')).toMatchObject({
      ok: false,
      code: 'wait',
    })
    m.advance(last + 1)
    expect(m.access.signIn({ email, password }, null, '10.0.9.1')).toMatchObject({ ok: true })
  })

  it('per email: guessing from many IPs hits a brake on the email, capped at 10 s', () => {
    const m = setupAccess()
    const { email, password } = linkedCashier(m)
    let worst = 0
    let blocked = false
    for (let i = 0; i < 40; i++) {
      const r = wrong(m, email, `10.1.0.${i}`)
      if (!r.ok) {
        if (r.code === 'wait') blocked = true
        worst = Math.max(worst, r.waitMs ?? 0)
      }
    }
    expect(blocked).toBe(true)
    expect(worst).toBeLessThanOrEqual(10_000)
    // A fresh device that knows the password is made to wait at most that long, then gets in.
    m.advance(10_001)
    expect(m.access.signIn({ email, password }, null, '10.1.5.5')).toMatchObject({ ok: true })
  })

  it('per device, a single device guessing many emails reaches the 60 s cap', () => {
    const m = setupAccess()
    let worst = 0
    for (let i = 0; i < 30; i++) {
      const r = wrong(m, `x${i}@spritz.test`, '10.1.1.1')
      if (!r.ok) worst = Math.max(worst, r.waitMs ?? 0)
      m.advance(worst + 1)
    }
    expect(worst).toBe(60_000)
  })

  it('a registered device is counted by its device, not by its IP', () => {
    const m = setupAccess()
    const { connection } = m.pair('waiter')
    const codes: string[] = []
    for (let i = 0; i < 4; i++) {
      const r = m.access.signIn(
        { email: `q${i}@x.co`, password: 'no-es-la-clave' },
        connection,
        `10.9.9.${i}`,
      )
      codes.push(r.ok ? 'ok' : r.code)
    }
    expect(codes).toEqual([
      'invalid_credentials',
      'invalid_credentials',
      'invalid_credentials',
      'wait',
    ])
  })

  it('after ten quiet minutes the count starts again', () => {
    const m = setupAccess()
    for (let i = 0; i < 3; i++) wrong(m, 'a@spritz.test', '10.1.2.1')
    m.advance(11 * 60_000)
    const r = wrong(m, 'a@spritz.test', '10.1.2.1')
    expect(r).toMatchObject({ ok: false, code: 'invalid_credentials', waitMs: 0 })
  })
})

describe('someone from before the email (a username and no email)', () => {
  it('keeps signing in with username and password while they have no email, and is not asked to change it', () => {
    const m = setupAccess()
    m.withUsernames('cashier')
    const p = m.people.cashier
    const r = m.access.signIn(
      { user: ' CARLOS ', password: p.password as string },
      null,
      '10.2.0.1',
    )
    expect(r).toMatchObject({ ok: true, type: 'register', mustChangePassword: false })
    expect(m.access.takesUsernames()).toBe(true)
  })

  it('the username does not open an email account, and an email does not open a username account', () => {
    const m = setupAccess()
    m.withUsernames('cashier')
    const { email, password } = linkedCashier(m)
    expect(m.access.signIn({ user: 'cajero', password }, null, '10.2.1.1')).toMatchObject({
      ok: false,
    })
    expect(m.access.signIn({ user: email, password }, null, '10.2.1.2')).toMatchObject({
      ok: false,
    })
    expect(
      m.access.signIn(
        { email: 'carlos', password: m.people.cashier.password as string },
        null,
        '10.2.1.3',
      ),
    ).toMatchObject({ ok: false })
  })

  it('giving them an email retires the username at once and closes their sessions', () => {
    const m = setupAccess()
    m.withUsernames('cashier')
    const { connection } = m.pair('register')
    const s = m.signIn(connection, 'cashier')
    m.access.setEmail(m.people.cashier.userId, 'carlos@spritz.test', 'temporal-12345')
    expect(m.access.userOf(m.people.cashier.userId)).toBeNull()
    expect(m.access.userByEmail('carlos@spritz.test')).toMatchObject({ link: 'pending' })
    expect(
      m.access.userWithPermission(
        connection,
        { sessionId: s.sessionId, secret: s.secret },
        'record_payment',
      ),
    ).toMatchObject({ ok: false, code: 'invalid_session' })
    expect(
      m.access.signIn(
        { user: 'carlos', password: m.people.cashier.password as string },
        null,
        '10.2.2.1',
      ),
    ).toMatchObject({ ok: false })
    expect(
      m.access.signIn(
        { email: 'carlos@spritz.test', password: 'temporal-12345' },
        null,
        '10.2.2.2',
      ),
    ).toMatchObject({
      ok: true,
      mustChangePassword: true,
    })
    expect(m.access.takesUsernames()).toBe(false)
  })

  it('an archived username-person does not keep the register taking usernames, nor can they sign in', () => {
    const m = setupAccess()
    m.withUsernames('cashier')
    m.access.archiveUser(m.people.cashier.userId)
    expect(m.access.takesUsernames()).toBe(false)
    expect(
      m.access.signIn(
        { user: 'carlos', password: m.people.cashier.password as string },
        null,
        '10.2.3.1',
      ),
    ).toMatchObject({ ok: false })
  })

  it('linking the owner replaces the local password of the old admin: only the Faro one is valid', () => {
    const m = setupAccess()
    m.withUsernames('admin')
    const oldPassword = m.people.admin.password as string
    expect(
      m.access.signIn({ user: 'admin', password: oldPassword }, null, '10.2.4.1'),
    ).toMatchObject({ ok: true })
    m.access.setEmail(m.people.admin.userId, 'dueno@spritz.test', 'temporal-12345')
    m.access.applyCloudPassword(
      m.people.admin.userId,
      cloud('clave-de-faro-1', '2026-10-24T09:00:00.000Z'),
    )
    m.advance(70_000)
    for (const [i, password] of [oldPassword, 'temporal-12345'].entries())
      expect(
        m.access.signIn({ email: 'dueno@spritz.test', password }, null, `10.2.4.${10 + i}`),
      ).toMatchObject({ ok: false })
    m.advance(70_000)
    expect(
      m.access.signIn(
        { email: 'dueno@spritz.test', password: 'clave-de-faro-1' },
        null,
        '10.2.4.20',
      ),
    ).toMatchObject({
      ok: true,
      mustChangePassword: false,
    })
    expect(
      m.access.signIn({ user: 'admin', password: oldPassword }, null, '10.2.4.21'),
    ).toMatchObject({ ok: false })
  })

  it('a new person cannot be created with a username (only legacy ones remain)', () => {
    const m = setupAccess()
    expect(() =>
      saveStaffMember(
        m.db,
        m.restaurantId,
        m.access,
        {
          name: 'Nuevo',
          roleId: m.roles.cashier,
          access: { type: 'password', user: 'nuevo', password: 'clave-larga-1' },
        },
        SYSTEM_AUTHOR,
        m.clock(),
      ),
    ).toThrow(/correo/)
  })
})

describe('temporary password (must_change_password)', () => {
  it('a person created with an email must change it, and only a new one clears it', () => {
    const m = setupAccess()
    const { userId } = m.access.createUser({
      name: 'Nueva',
      roleId: m.roles.cashier,
      email: 'nueva@spritz.test',
      password: 'temporal-12345',
    })
    expect(m.access.accountOf(userId)).toMatchObject({ link: 'pending', mustChange: true })
    const { connection } = m.pair('register')
    const first = m.access.signIn(
      { email: 'nueva@spritz.test', password: 'temporal-12345' },
      connection,
      '10.3.0.1',
    )
    if (!first.ok) throw new Error(first.message)
    expect(first.mustChangePassword).toBe(true)
    // Too short, wrong current.
    expect(
      m.access.changeLocalPassword(userId, 'temporal-12345', 'corta', first.sessionId),
    ).toMatchObject({ ok: false, code: 'invalid_data' })
    expect(
      m.access.changeLocalPassword(userId, 'no-es-esa-12', 'mi-clave-propia', first.sessionId),
    ).toMatchObject({ ok: false, code: 'invalid_credentials' })
    expect(
      m.access.changeLocalPassword(userId, 'temporal-12345', 'mi-clave-propia', first.sessionId),
    ).toEqual({ ok: true })
    expect(m.access.accountOf(userId).mustChange).toBe(false)
    const second = m.access.signIn(
      { email: 'nueva@spritz.test', password: 'mi-clave-propia' },
      null,
      '10.3.0.2',
    )
    expect(second).toMatchObject({ ok: true, mustChangePassword: false })
    expect(
      m.access.signIn({ email: 'nueva@spritz.test', password: 'temporal-12345' }, null, '10.3.0.3'),
    ).toMatchObject({ ok: false })
  })

  it('changing it closes their other sessions but keeps the one that changed it', () => {
    const m = setupAccess()
    const { userId } = m.access.createUser({
      name: 'N',
      roleId: m.roles.cashier,
      email: 'n@spritz.test',
      password: 'temporal-12345',
    })
    const a = m.pair('register')
    const b = m.pair('register')
    const sa = m.access.signIn(
      { email: 'n@spritz.test', password: 'temporal-12345' },
      a.connection,
      '10.3.1.1',
    )
    const sb = m.access.signIn(
      { email: 'n@spritz.test', password: 'temporal-12345' },
      b.connection,
      '10.3.1.2',
    )
    if (!sa.ok || !sb.ok) throw new Error('sign in')
    m.access.changeLocalPassword(userId, 'temporal-12345', 'mi-clave-propia', sa.sessionId)
    expect(
      m.access.sessionUser(a.connection, { sessionId: sa.sessionId, secret: sa.secret }),
    ).toMatchObject({ ok: true })
    expect(
      m.access.sessionUser(b.connection, { sessionId: sb.sessionId, secret: sb.secret }),
    ).toMatchObject({ ok: false, code: 'invalid_session' })
  })

  it('the cloud decides: its flag turns the request on and off, an older answer does not', () => {
    const m = setupAccess()
    const { userId } = m.access.createUser({
      name: 'N',
      roleId: m.roles.cashier,
      email: 'n@spritz.test',
      password: 'temporal-12345',
    })
    expect(
      m.access.applyCloudPassword(
        userId,
        cloud('clave-de-faro-1', '2026-10-24T10:00:00.000Z', true),
      ),
    ).toBe(true)
    expect(m.access.accountOf(userId)).toMatchObject({ link: 'linked', mustChange: true })
    expect(
      m.access.applyCloudPassword(
        userId,
        cloud('clave-de-faro-2', '2026-10-24T11:00:00.000Z', false),
      ),
    ).toBe(true)
    expect(m.access.accountOf(userId).mustChange).toBe(false)
    // Out of order: the 10:00 answer arrives after the 11:00 one.
    expect(
      m.access.applyCloudPassword(
        userId,
        cloud('clave-de-faro-1', '2026-10-24T10:00:00.000Z', true),
      ),
    ).toBe(false)
    expect(m.access.accountOf(userId).mustChange).toBe(false)
    expect(
      m.access.signIn({ email: 'n@spritz.test', password: 'clave-de-faro-2' }, null, '10.3.2.1'),
    ).toMatchObject({ ok: true, mustChangePassword: false })
    // The same answer twice changes nothing.
    const same = cloud('clave-de-faro-3', '2026-10-24T12:00:00.000Z', false)
    expect(m.access.applyCloudPassword(userId, same)).toBe(true)
    expect(m.access.applyCloudPassword(userId, same)).toBe(false)
  })

  it('a temporary password set only for this PC also asks for a change, and the real one keeps working', () => {
    const m = setupAccess()
    const { userId, email, password } = linkedCashier(m)
    m.access.setLocalOverride(userId, 'solo-este-pc-1')
    expect(m.access.accountOf(userId).onlyThisPc).toBe(true)
    expect(m.access.signIn({ email, password: 'solo-este-pc-1' }, null, '10.3.3.1')).toMatchObject({
      ok: true,
      mustChangePassword: true,
    })
    expect(m.access.signIn({ email, password }, null, '10.3.3.2')).toMatchObject({
      ok: true,
      mustChangePassword: false,
    })
  })

  it("forgetting this PC's temporary password closes its sessions and tells their devices at once", async () => {
    const m = setupAccess()
    const { userId, email, password } = linkedCashier(m)
    const told: string[][] = []
    m.access.onSessionsClosed((ids) => told.push(ids))
    m.access.setLocalOverride(userId, 'solo-este-pc-1')
    const temporary = m.access.signIn(
      { email, password: 'solo-este-pc-1' },
      m.pair('register').connection,
      '10.3.3.1',
    )
    // Another device, with the Faro password: that session stays.
    const real = m.access.signIn({ email, password }, m.pair('register').connection, '10.3.3.2')
    if (!temporary.ok || !real.ok) throw new Error('no session')
    m.access.clearLocalOverride(userId)
    // Not inside the transaction: once it is saved.
    expect(told).toEqual([])
    await Promise.resolve()
    expect(told).toEqual([[temporary.sessionId]])
  })

  it('too short a temporary password is refused everywhere', () => {
    const m = setupAccess()
    const { userId } = linkedCashier(m)
    expect(() => m.access.setLocalOverride(userId, 'corta')).toThrow(/10 caracteres/)
    expect(() => m.access.setEmail(userId, 'otro@spritz.test', '123456789')).toThrow(
      /10 caracteres/,
    )
    expect(() =>
      m.access.createUser({
        name: 'X',
        roleId: m.roles.cashier,
        email: 'x@spritz.test',
        password: '123456789',
      }),
    ).toThrow(/10 caracteres/)
    expect(() =>
      m.access.createUser({ name: 'X', roleId: m.roles.cashier, email: 'x@spritz.test' }),
    ).toThrow(/10 caracteres/)
  })
})

describe('without internet', () => {
  it('the register signs in with the stored verifier, and the answer does not depend on the cloud', () => {
    const m = setupAccess()
    const { email, password } = linkedCashier(m)
    // No MembersSync exists in this setup at all: everything is local.
    expect(m.access.signIn({ email, password }, null, '10.4.0.1')).toMatchObject({ ok: true })
  })

  it('changing a password that lives in the cloud needs internet (503), but a pending one changes here', async () => {
    const api = setupApi()
    const { email, password, userId } = linkedCashier(api)
    const reg = await api.post('/api/sign-in', { email, password })
    const body = reg.json()
    const r = await api.post(
      '/api/account/password',
      {
        session_id: body.session_id,
        secret: body.secret,
        current: password,
        password: 'una-clave-nueva-1',
      },
      { token: body.device.token },
    )
    expect(r.statusCode).toBe(503)
    expect(r.json().error).toBe('offline')
    // Nothing changed: the old one still opens.
    expect(api.access.signIn({ email, password }, null, '10.4.1.1')).toMatchObject({ ok: true })

    // Pending (not yet in the cloud): changes here.
    const p = api.access.createUser({
      name: 'P',
      roleId: api.roles.cashier,
      email: 'p@spritz.test',
      password: 'temporal-12345',
    })
    const sp = await api.post(
      '/api/sign-in',
      { email: 'p@spritz.test', password: 'temporal-12345' },
      { ip: '10.4.1.9' },
    )
    const bp = sp.json()
    const ok = await api.post(
      '/api/account/password',
      {
        session_id: bp.session_id,
        secret: bp.secret,
        current: 'temporal-12345',
        password: 'una-clave-nueva-1',
      },
      { token: bp.device.token },
    )
    expect(ok.statusCode).toBe(204)
    expect(api.access.accountOf(p.userId).mustChange).toBe(false)
    expect(userId).not.toBe(p.userId)
  })

  it('a lost sign-in token or a revoked device cannot sign in', () => {
    const m = setupAccess()
    const { email, password } = linkedCashier(m)
    const { connection } = m.pair('register')
    expect(
      m.access.signIn(
        { email, password },
        { ...connection, revokedAt: '2026-10-24T00:00:00.000Z' },
        '10.4.2.1',
      ),
    ).toMatchObject({ ok: false, code: 'revoked_device' })
  })
})

describe('the PIN: who has one, who authorizes', () => {
  function onWaiterDevice(m: AccessSetup, who: 'waiter' | 'supervisor' = 'waiter') {
    const { connection } = m.pair('waiter')
    const s = m.signIn(connection, who)
    const ask = (pin: string, action: string) =>
      m.access.authorize(connection, {
        sessionId: s.sessionId,
        secret: s.secret,
        pin,
        action,
        aggregateId: newId(),
        eventId: newId(),
        fingerprint: FP,
      })
    return { connection, s, ask }
  }

  it('whoever has an email has no PIN: an empty one and a made-up one open nothing', () => {
    const m = setupAccess()
    for (const who of ['admin', 'manager', 'cashier'] as const) {
      expect(m.people[who].pin).toBe('')
      const row = m.db
        .prepare('SELECT pin_hash FROM user_credentials WHERE user_id = ?')
        .get(m.people[who].userId)
      expect(row?.pin_hash).toBeNull()
    }
    const { connection } = m.pair('waiter')
    for (const pin of ['', '0000', '1234']) {
      m.advance(70_000)
      expect(m.access.startSession(connection, pin)).toMatchObject({ ok: false, code: 'wrong_pin' })
    }
  })

  it('giving someone with a PIN an email takes the PIN away for good, and authorizing with it stops', () => {
    const m = setupAccess()
    const { ask } = onWaiterDevice(m)
    const pin = m.people.supervisor.pin
    expect(ask(pin, 'void_sent_item')).toMatchObject({ ok: true })
    m.access.setEmail(m.people.supervisor.userId, 'sofia@spritz.test', 'temporal-12345')
    const { ask: ask2 } = onWaiterDevice(m, 'waiter')
    expect(ask2(pin, 'void_sent_item')).toMatchObject({ ok: false })
    const { connection } = m.pair('waiter')
    expect(m.access.startSession(connection, pin)).toMatchObject({ ok: false, code: 'wrong_pin' })
  })

  it('takes back to PIN: removing the email gives a new PIN, only if the role allows it', () => {
    const m = setupAccess()
    const { userId } = linkedCashier(m)
    // A cashier role needs an email: the staff rule refuses to leave them with a PIN.
    expect(() =>
      saveStaffMember(
        m.db,
        m.restaurantId,
        m.access,
        { id: userId, name: 'Cajero Uno', roleId: m.roles.cashier, access: { type: 'pin' } },
        SYSTEM_AUTHOR,
        m.clock(),
      ),
    ).toThrow(/entra con PIN/)
    // The database still has their email: the refusal rolled back.
    expect(m.access.emailOf(userId)).toBe('cajero@spritz.test')
    const pin = saveStaffMember(
      m.db,
      m.restaurantId,
      m.access,
      { id: userId, name: 'Cajero Uno', roleId: m.roles.waiter, access: { type: 'pin' } },
      SYSTEM_AUTHOR,
      m.clock(),
    ).pin
    expect(pin).toMatch(/^\d{4}$/)
    expect(m.access.emailOf(userId)).toBeNull()
  })

  it('only the five actions are authorized; every other permission is refused without costing an attempt', () => {
    const m = setupAccess()
    const { ask } = onWaiterDevice(m)
    const allowed = new Set([
      'void_sent_item',
      'cancel_order',
      'apply_discount',
      'comp',
      'reassign_table',
    ])
    for (const p of PERMISSIONS) {
      const r = ask(m.people.supervisor.pin, p)
      if (allowed.has(p))
        expect(r, p).toMatchObject({ ok: true, supervisor: { id: m.people.supervisor.userId } })
      else expect(r, p).toMatchObject({ ok: false, code: 'invalid_data' })
    }
    // Unknown and odd actions.
    for (const action of [
      '',
      'void',
      'VOID_SENT_ITEM',
      'record_payment ',
      '__proto__',
      'constructor',
    ])
      expect(ask(m.people.supervisor.pin, action), action).toMatchObject({
        ok: false,
        code: 'invalid_data',
      })
    // Nothing above counted as a wrong PIN.
    expect(m.alerts).toEqual([])
    expect(ask(m.people.supervisor.pin, 'comp')).toMatchObject({ ok: true })
  })

  it("a waiter's PIN, and a cashier or admin who has no PIN, do not authorize", () => {
    const m = setupAccess()
    const { ask } = onWaiterDevice(m)
    // The other waiter's PIN: their role lacks the permission.
    expect(ask(m.people.waiter2.pin, 'void_sent_item')).toMatchObject({
      ok: false,
      code: 'wrong_pin',
      message: 'PIN incorrecto o sin permiso para esto',
    })
    m.advance(70_000)
    expect(ask(m.people.cashier.pin, 'void_sent_item')).toMatchObject({
      ok: false,
      code: 'wrong_pin',
    })
    m.advance(70_000)
    expect(ask(m.people.admin.pin, 'comp')).toMatchObject({ ok: false, code: 'wrong_pin' })
  })

  it('a wrong PIN and a PIN without permission answer the same (nobody learns whose PIN it is)', () => {
    const m = setupAccess()
    const { ask } = onWaiterDevice(m)
    const noPermission = ask(m.people.waiter2.pin, 'comp')
    m.advance(70_000)
    const nobody = ask('0007', 'comp')
    expect(noPermission).toEqual(nobody)
  })

  it('nobody authorizes themselves: the supervisor typing their own PIN is refused', () => {
    const m = setupAccess()
    const { ask } = onWaiterDevice(m, 'supervisor')
    for (const action of [
      'void_sent_item',
      'cancel_order',
      'apply_discount',
      'comp',
      'reassign_table',
    ]) {
      m.advance(70_000)
      expect(ask(m.people.supervisor.pin, action), action).toMatchObject({
        ok: false,
        code: 'self_authorization',
      })
    }
  })

  it('the same event cannot be authorized twice', () => {
    const m = setupAccess()
    const { connection, s } = onWaiterDevice(m)
    const data = {
      sessionId: s.sessionId,
      secret: s.secret,
      pin: m.people.supervisor.pin,
      action: 'comp',
      aggregateId: newId(),
      eventId: newId(),
      fingerprint: FP,
    }
    expect(m.access.authorize(connection, data)).toMatchObject({ ok: true })
    expect(m.access.authorize(connection, data)).toMatchObject({
      ok: false,
      code: 'already_authorized',
    })
  })

  it('a malformed fingerprint or a closed session is refused before any PIN is looked at', () => {
    const m = setupAccess()
    const { connection, s } = onWaiterDevice(m)
    const base = {
      sessionId: s.sessionId,
      secret: s.secret,
      pin: m.people.supervisor.pin,
      action: 'comp',
      aggregateId: newId(),
      eventId: newId(),
    }
    for (const fingerprint of ['', 'xyz', 'A'.repeat(64), 'a'.repeat(63)])
      expect(m.access.authorize(connection, { ...base, fingerprint })).toMatchObject({
        ok: false,
        code: 'invalid_data',
      })
    m.access.closeSession(connection, { sessionId: s.sessionId, secret: s.secret })
    expect(m.access.authorize(connection, { ...base, fingerprint: FP })).toMatchObject({
      ok: false,
      code: 'invalid_session',
    })
  })

  it('a supervisor whose role loses a permission stops authorizing it, the rest keep working', () => {
    const m = setupAccess()
    const { ask } = onWaiterDevice(m)
    const without = [...m.access.permissionsOf(m.people.supervisor.userId)].filter(
      (p) => p !== 'comp',
    )
    // The built-in role cannot be renamed, but its permissions can change.
    saveRole(
      m.db,
      m.restaurantId,
      m.access,
      { id: m.roles.supervisor, name: 'Supervisor', permissions: without },
      SYSTEM_AUTHOR,
      m.clock(),
    )
    expect(ask(m.people.supervisor.pin, 'comp')).toMatchObject({ ok: false, code: 'wrong_pin' })
    m.advance(70_000)
    expect(ask(m.people.supervisor.pin, 'cancel_order')).toMatchObject({ ok: true })
  })

  it('a supervisor archived stops authorizing', () => {
    const m = setupAccess()
    const { ask } = onWaiterDevice(m)
    m.access.archiveUser(m.people.supervisor.userId)
    expect(ask(m.people.supervisor.pin, 'comp')).toMatchObject({ ok: false, code: 'wrong_pin' })
  })
})

describe('a role with configure or register permissions needs an email', () => {
  const author = SYSTEM_AUTHOR
  const save = (m: AccessSetup, data: Parameters<typeof saveStaffMember>[3]) =>
    saveStaffMember(m.db, m.restaurantId, m.access, data, author, m.clock())

  it('a person with a PIN cannot be given a role with one of those permissions', () => {
    const m = setupAccess()
    for (const role of [m.roles.admin, m.roles.cashier, m.roles.reports, m.roles.manager])
      expect(() => save(m, { name: 'Nuevo', roleId: role, access: { type: 'pin' } }), role).toThrow(
        /entra con PIN/,
      )
    // A failed creation leaves nobody behind.
    expect(
      Number(m.db.prepare("SELECT count(*) AS n FROM users WHERE name = 'Nuevo'").get()?.n),
    ).toBe(0)
  })

  it('the same person with an email can have any of them', () => {
    const m = setupAccess()
    for (const [i, role] of [
      m.roles.admin,
      m.roles.cashier,
      m.roles.reports,
      m.roles.manager,
    ].entries())
      expect(() =>
        save(m, {
          name: `P${i}`,
          roleId: role,
          access: { type: 'email', email: `p${i}@spritz.test`, password: 'temporal-12345' },
        }),
      ).not.toThrow()
  })

  it('adding any one of those permissions to a role with PIN people is refused, and rolls back', () => {
    const m = setupAccess()
    const forbidden = [
      'record_payment',
      'void_payment',
      'close_table',
      'reopen_check',
      'open_register_shift',
      'close_register_shift',
      'cash_movement',
      'open_drawer_no_sale',
      'edit_catalog',
      'edit_prices',
      'manage_users',
      'manage_devices',
      'view_reports',
      'remote_access',
    ]
    const current = m.access.permissionsOf(m.people.supervisor.userId)
    for (const p of forbidden) {
      expect(
        () =>
          saveRole(
            m.db,
            m.restaurantId,
            m.access,
            { id: m.roles.supervisor, name: 'Supervisor', permissions: [...current, p] },
            author,
            m.clock(),
          ),
        p,
      ).toThrow(/entra con PIN/)
      expect(m.access.permissionsOf(m.people.supervisor.userId), p).toEqual(current)
    }
  })

  it('a new role can have them while nobody with a PIN is in it; moving a PIN person into it is refused', () => {
    const m = setupAccess()
    const role = saveRole(
      m.db,
      m.restaurantId,
      m.access,
      { name: 'Jefe de caja', permissions: ['record_payment', 'take_order'] },
      author,
      m.clock(),
    )
    expect(() => save(m, { id: m.people.waiter.userId, name: 'Ana', roleId: role })).toThrow(
      /entra con PIN/,
    )
    expect(() =>
      save(m, {
        id: m.people.waiter.userId,
        name: 'Ana',
        roleId: role,
        access: { type: 'email', email: 'ana@spritz.test', password: 'temporal-12345' },
      }),
    ).not.toThrow()
    // And back: an emailed person moved to a role with PIN keeps their email until given a PIN.
    expect(m.access.emailOf(m.people.waiter.userId)).toBe('ana@spritz.test')
  })

  it('removing the email of the only system administrator is refused (nobody could configure)', () => {
    const m = setupAccess()
    expect(() =>
      save(m, {
        id: m.people.admin.userId,
        name: 'Administrador del sistema',
        roleId: m.roles.supervisor,
        access: { type: 'pin' },
      }),
    ).toThrow()
    expect(m.access.emailOf(m.people.admin.userId)).toBe('admin@spritz.test')
  })
})

describe('edges found while testing ADR-019', () => {
  const author = SYSTEM_AUTHOR

  it('reactivating an archived person whose email someone else took meanwhile gives a message for the screen, not a raw database error', () => {
    const m = setupAccess()
    const first = m.access.createUser({
      name: 'Primera',
      roleId: m.roles.cashier,
      email: 'caja@spritz.test',
      password: 'temporal-12345',
    })
    saveStaffMember(
      m.db,
      m.restaurantId,
      m.access,
      { id: first.userId, name: 'Primera', roleId: m.roles.cashier, active: false },
      author,
      m.clock(),
    )
    m.access.createUser({
      name: 'Segunda',
      roleId: m.roles.cashier,
      email: 'caja@spritz.test',
      password: 'temporal-12345',
    })
    let error: unknown
    try {
      saveStaffMember(
        m.db,
        m.restaurantId,
        m.access,
        { id: first.userId, name: 'Primera', roleId: m.roles.cashier, active: true },
        author,
        m.clock(),
      )
    } catch (e) {
      error = e
    }
    expect(error).toBeDefined()
    // A StaffError carries a message the screen can show; a SQLite error would be a 500.
    expect((error as Error).message).not.toMatch(/UNIQUE|constraint/i)
  })

  it('a custom role with PIN people and one of the five permissions can authorize (the role, not the name «Supervisor», decides)', () => {
    const m = setupAccess()
    const role = saveRole(
      m.db,
      m.restaurantId,
      m.access,
      { name: 'Jefe de turno', permissions: ['take_order', 'comp'] },
      author,
      m.clock(),
    )
    const { userId, pin } = saveStaffMember(
      m.db,
      m.restaurantId,
      m.access,
      { name: 'Jefe', roleId: role },
      author,
      m.clock(),
    )
    const { connection } = m.pair('waiter')
    const s = m.signIn(connection, 'waiter')
    const ask = (action: string) =>
      m.access.authorize(connection, {
        sessionId: s.sessionId,
        secret: s.secret,
        pin: pin as string,
        action,
        aggregateId: newId(),
        eventId: newId(),
        fingerprint: FP,
      })
    expect(ask('comp')).toMatchObject({ ok: true, supervisor: { id: userId } })
    // But not what the role lacks.
    expect(ask('cancel_order')).toMatchObject({ ok: false })
  })

  it('a hub clock that jumps back does not make an older cloud password win', () => {
    const m = setupAccess()
    const { userId } = m.access.createUser({
      name: 'N',
      roleId: m.roles.cashier,
      email: 'n@spritz.test',
      password: 'temporal-12345',
    })
    const newer = cloud('clave-de-faro-2', '2026-10-24T11:00:00.000Z')
    const older = cloud('clave-de-faro-1', '2026-10-24T10:00:00.000Z')
    expect(m.access.applyCloudPassword(userId, newer)).toBe(true)
    // The PC's own time is far in the past or the future: only the cloud's times are compared.
    m.advance(-7 * 24 * 3_600_000)
    expect(m.access.applyCloudPassword(userId, older)).toBe(false)
    m.advance(30 * 24 * 3_600_000)
    expect(m.access.applyCloudPassword(userId, older)).toBe(false)
    expect(
      m.access.signIn({ email: 'n@spritz.test', password: 'clave-de-faro-2' }, null, '10.9.0.1'),
    ).toMatchObject({ ok: true })
  })

  it('an unlinked person (local) is untouched by a cloud answer for their id', () => {
    const m = setupAccess()
    expect(
      m.access.applyCloudPassword(
        m.people.waiter.userId,
        cloud('x'.repeat(12), '2026-10-24T10:00:00.000Z'),
      ),
    ).toBe(false)
    expect(m.access.startSession(m.pair('waiter').connection, m.people.waiter.pin)).toMatchObject({
      ok: true,
    })
  })
})
