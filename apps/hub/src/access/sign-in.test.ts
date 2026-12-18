import { PERMISSIONS } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { createAppServer } from '../server'
import { ensureAdmin, ensureRoles } from './initial'
import { insertVersioned, SYSTEM } from './records'
import { setupAccess } from './setup'

// Sign in without pairing (task 1.3b, ADR-013, ADR-019): waiters and supervisors with a PIN from
// any browser; everyone else with email and password (or a username from before, while it lasts).
// The old roles are converted at startup.

function setupApi() {
  const m = setupAccess()
  const app = createAppServer({
    access: m.access,
    catalog: { db: m.db, restaurantId: m.restaurantId, access: m.access, clock: m.clock },
  })
  const post = (url: string, body: unknown, token?: string, ip = '10.0.0.20') =>
    app.inject({
      method: 'POST',
      url,
      payload: body as object,
      remoteAddress: ip,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
  const admin = { email: m.people.admin.email, password: m.people.admin.password }
  return { ...m, app, post, admin }
}

const savedType = (m: ReturnType<typeof setupAccess>, id: string) =>
  m.db.prepare('SELECT type, name FROM devices WHERE id = ?').get(id)

describe('sign in without pairing', () => {
  it('a waiter with their PIN: the hub registers the browser as a waiter device and opens the session', async () => {
    const api = setupApi()
    const r = await api.post('/api/sign-in', { pin: api.people.waiter.pin })
    expect(r.statusCode).toBe(201)
    const body = r.json()
    expect(body).toMatchObject({
      type: 'waiter',
      user: { name: 'Ana', role: 'Mesero' },
      device: { type: 'waiter', name: 'Equipo de Ana' },
    })
    expect(body.permissions).toContain('take_order')
    expect(savedType(api, body.device.device_id)).toMatchObject({ type: 'waiter' })
    // With that token it is already a device: next time it does not register another.
    const another = await api.post(
      '/api/sign-in',
      { pin: api.people.waiter2.pin },
      body.device.token,
    )
    expect(another.json()).toMatchObject({ device: null, user: { name: 'Luis' } })
    // And it closed Ana's session on that device.
    const close = await api.post(
      '/api/sessions/close',
      { session_id: body.session_id, secret: body.secret },
      body.device.token,
    )
    expect(close.statusCode).toBe(401)
  })

  it('whoever has an email has no PIN (ADR-019): an empty one opens nothing', async () => {
    const api = setupApi()
    const r = await api.post('/api/sign-in', { pin: api.people.admin.pin })
    expect(r.statusCode).toBe(401)
    expect(r.json()).toMatchObject({ error: 'wrong_pin', message: 'PIN incorrecto' })
    expect(Number(api.db.prepare('SELECT count(*) AS n FROM devices').get()?.n)).toBe(0)
  })

  it('with email and password: register device, regardless of case or spaces in the email', async () => {
    const api = setupApi()
    const r = await api.post('/api/sign-in', {
      email: `  ${String(api.admin.email).toUpperCase()} `,
      password: api.admin.password,
    })
    expect(r.statusCode).toBe(201)
    expect(r.json()).toMatchObject({
      type: 'register',
      user: { role: 'Administrador del sistema' },
      device: { type: 'register' },
      // The setup gave the admin a temporary password.
      must_change_password: true,
    })
    expect(r.json().permissions).toContain('manage_users')
  })

  it('a username from before ADR-019 still signs in while someone active has one; then it is not taken', async () => {
    const api = setupApi()
    expect(api.access.takesUsernames()).toBe(false)
    const caja = api.access.createUser({
      name: 'Caja',
      roleId: api.roles.cashier,
      user: 'caja',
      password: 'clave-de-la-caja',
    })
    expect(api.access.takesUsernames()).toBe(true)
    const r = await api.post('/api/sign-in', { user: ' CAJA ', password: 'clave-de-la-caja' })
    expect(r.statusCode).toBe(201)
    expect(r.json()).toMatchObject({ type: 'register', must_change_password: false })
    // The admin gives them their email: from then on, only with it.
    api.access.setEmail(caja.userId, 'caja@spritz.test', 'temporal-de-caja')
    expect(api.access.takesUsernames()).toBe(false)
    const old = await api.post(
      '/api/sign-in',
      { user: 'caja', password: 'clave-de-la-caja' },
      undefined,
      '10.0.0.61',
    )
    expect(old.statusCode).toBe(401)
    const fresh = await api.post(
      '/api/sign-in',
      { email: 'caja@spritz.test', password: 'temporal-de-caja' },
      undefined,
      '10.0.0.62',
    )
    expect(fresh.statusCode).toBe(201)
  })

  it('wrong password and nonexistent user give the same response, without registering devices', async () => {
    const api = setupApi()
    const bad = await api.post('/api/sign-in', {
      email: api.admin.email,
      password: 'no-es-esta',
    })
    const nobody = await api.post('/api/sign-in', {
      email: 'nadie@spritz.test',
      password: 'no-es-esta',
    })
    const notAnEmail = await api.post('/api/sign-in', { email: 'nadie', password: 'no-es-esta' })
    for (const r of [bad, nobody, notAnEmail]) {
      expect(r.statusCode).toBe(401)
      expect(r.json()).toMatchObject({
        error: 'invalid_credentials',
        message: 'Correo o contraseña incorrectos',
      })
    }
    expect(Number(api.db.prepare('SELECT count(*) AS n FROM devices').get()?.n)).toBe(0)
  })

  it('trying passwords for one account from several IPs also waits', async () => {
    const api = setupApi()
    for (const [i, ip] of ['10.0.0.31', '10.0.0.32', '10.0.0.33'].entries())
      await api.post(
        '/api/sign-in',
        { email: api.admin.email, password: `mala-${i}-xxx` },
        undefined,
        ip,
      )
    const otherIp = await api.post('/api/sign-in', api.admin, undefined, '10.0.0.34')
    expect(otherIp.statusCode).toBe(429)
    expect(Number(otherIp.headers['retry-after'])).toBeGreaterThan(0)
    api.advance(61_000)
    expect((await api.post('/api/sign-in', api.admin, undefined, '10.0.0.34')).statusCode).toBe(201)
  })

  it('trying PINs without a token waits per IP; another IP does not inherit the wait', async () => {
    const api = setupApi()
    for (const pin of ['0001', '0002', '0003']) await api.post('/api/sign-in', { pin })
    expect((await api.post('/api/sign-in', { pin: api.people.waiter.pin })).statusCode).toBe(429)
    const another = await api.post(
      '/api/sign-in',
      { pin: api.people.waiter.pin },
      undefined,
      '10.0.0.99',
    )
    expect(another.statusCode).toBe(201)
  })

  it('with a password on a waiter phone, the device becomes a register', async () => {
    const api = setupApi()
    const phone = (await api.post('/api/sign-in', { pin: api.people.waiter.pin })).json()
    const r = await api.post('/api/sign-in', api.admin, phone.device.token)
    expect(r.json()).toMatchObject({ device: null, type: 'register' })
    expect(savedType(api, phone.device.device_id)).toMatchObject({ type: 'register' })
    // A waiter PIN afterwards does not turn it back into a waiter device.
    const later = await api.post('/api/sign-in', { pin: api.people.waiter.pin }, phone.device.token)
    expect(later.json()).toMatchObject({ type: 'register' })
  })

  it('with a fake token it replies 401 and registers no other device; with a revoked one, 403', async () => {
    const api = setupApi()
    const fake = await api.post('/api/sign-in', { pin: api.people.waiter.pin }, 'inventado')
    expect(fake.statusCode).toBe(401)
    expect(fake.json()).toMatchObject({ error: 'invalid_token' })

    const register = (await api.post('/api/sign-in', api.admin)).json()
    const phone = (
      await api.post('/api/sign-in', { pin: api.people.waiter.pin }, undefined, '10.0.0.50')
    ).json()
    const revoke = await api.post(
      `/api/devices/${phone.device.device_id}/revoke`,
      { session_id: register.session_id, secret: register.secret },
      register.device.token,
    )
    expect(revoke.statusCode).toBe(200)
    const after = await api.post('/api/sign-in', { pin: api.people.waiter.pin }, phone.device.token)
    expect(after.statusCode).toBe(403)
    expect(after.json()).toMatchObject({ error: 'revoked_device' })
  })

  it('a body with both PIN and password, or with extra fields, is rejected', async () => {
    const api = setupApi()
    for (const body of [
      { pin: '1234', user: 'admin', password: 'x' },
      { user: 'admin' },
      { pin: 1234 },
      {},
    ])
      expect((await api.post('/api/sign-in', body)).statusCode, JSON.stringify(body)).toBe(400)
  })
})

describe('startup of a hub from before ADR-013', () => {
  it('Contador becomes Reportes; Gerente and Cocina stay as custom roles, with their people', () => {
    const m = setupAccess()
    const legacyRole = (name: string) =>
      insertVersioned(m.db, 'roles', m.restaurantId, { name, system: 1 }, SYSTEM, m.clock())
    // An old database: without Reportes and with the three old ones.
    m.db
      .prepare("UPDATE roles SET name = 'Contador', system_key = NULL WHERE id = ?")
      .run(m.roles.reports)
    const manager = legacyRole('Gerente')
    const kitchen = legacyRole('Cocina')
    const gloria = m.access.createUser({ name: 'Gloria V', roleId: manager })

    const roles = ensureRoles(m.db, m.restaurantId, m.clock())
    expect(roles.reports).toBe(m.roles.reports)
    const row = (id: string) =>
      m.db.prepare('SELECT name, system, active FROM roles WHERE id = ?').get(id)
    expect(row(m.roles.reports)).toEqual({ name: 'Reportes', system: 1, active: 1 })
    expect(row(manager)).toEqual({ name: 'Gerente', system: 0, active: 1 })
    expect(row(kitchen)).toEqual({ name: 'Cocina', system: 0, active: 1 })
    expect(m.access.permissionsOf(gloria.userId)).toEqual([])
    // Running it again changes nothing.
    expect(ensureRoles(m.db, m.restaurantId, m.clock())).toEqual(roles)
  })

  it('an admin who signed in with a PIN gets a user and password at startup', () => {
    const m = setupAccess()
    m.access.removePassword(m.people.admin.userId)
    const r = ensureAdmin(m.db, m.access, m.roles.admin, false)
    expect(r.user).toBe('admin')
    expect(r.password).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/)
    expect(r.pin).toBeNull()
    expect(r.alerts.join(' ')).toMatch(/username and password/)
    const register = m.access.signIn({ user: 'admin', password: r.password as string }, null, 'ip')
    expect(register).toMatchObject({ ok: true, user: { name: 'Administrador del sistema' } })
  })

  it('if someone else already has «admin», it gives «admin2»', () => {
    const m = setupAccess()
    m.access.removePassword(m.people.admin.userId)
    m.access.createUser({
      name: 'Otra',
      roleId: m.roles.cashier,
      user: 'admin',
      password: 'otra-clave-123',
    })
    expect(ensureAdmin(m.db, m.access, m.roles.admin, false).user).toBe('admin2')
  })
})

describe('all permissions exist on the roles screen', () => {
  it('the built-in «Administrador del sistema» role has everything except «sus propias ventas»', () => {
    const m = setupAccess()
    expect(m.access.permissionsOf(m.people.admin.userId)).toEqual(
      PERMISSIONS.filter((p) => p !== 'view_own_reports').sort(),
    )
  })
})
