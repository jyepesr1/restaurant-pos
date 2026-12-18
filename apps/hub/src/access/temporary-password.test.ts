import type { Connection } from '@pos/sync'
import { describe, expect, it } from 'vitest'
import type { MembersCloud } from '../cloud/members'
import { createAppServer } from '../server'
import { setupApi } from './api-setup'
import { passwordHash } from './secrets'
import { type AccessSetup, setupAccess } from './setup'

// Task 1.15, second review. Owner's decision of 18-dic-2026: while someone has a temporary password
// of their Faro account, with internet they can only change it; the hub (not just the app) holds
// every other action of that session. Without internet they keep working. And whoever must still
// confirm their account (the email already had one) links it with their Faro password.

const cloud = (password: string, mustChange: boolean, changedAt = '2026-10-24T10:00:00.000Z') => ({
  verifier: passwordHash(password, 1),
  changedAt,
  mustChange,
})

/** A cashier whose Faro password is a temporary one, signed in on a register device. */
function cashierWithTemporary(m: AccessSetup) {
  const { userId, email } = m.people.cashier as { userId: string; email: string }
  m.access.applyCloudPassword(userId, cloud('temporal-de-faro', true))
  const { connection } = m.pair('register')
  const r = m.access.signIn({ email, password: 'temporal-de-faro' }, connection, '10.0.5.1')
  if (!r.ok) throw new Error(r.message)
  expect(r).toMatchObject({ mustChangePassword: true, needsConfirmation: false })
  return { userId, connection, session: r }
}

const permissionOf = (m: AccessSetup, userId: string) =>
  m.access.permissionsOf(userId)[0] as Parameters<AccessSetup['access']['userWithPermission']>[2]

describe('a temporary password with internet: only changing it', () => {
  it('the hub holds every other action and keeps what was done for review', () => {
    const m = setupAccess()
    let online = true
    m.access.setCloudOnline(() => online)
    const { userId, connection, session } = cashierWithTemporary(m)
    const data = { sessionId: session.sessionId, secret: session.secret }
    expect(m.access.userWithPermission(connection, data, permissionOf(m, userId))).toMatchObject({
      ok: false,
      code: 'must_change_password',
    })
    const event = m.event(connection, { ...session, user: { id: userId } }, 'OrderOpened', {})
    expect(m.access.verify(connection, event, null)).toEqual({
      ok: false,
      reason: 'must_change_password',
      quarantine: true,
    })
    // Their own account's actions still work: changing (or confirming) the password.
    expect(m.access.sessionUser(connection, data)).toEqual({ ok: true, userId })

    // Without internet they keep working (ADR-019).
    online = false
    expect(m.access.userWithPermission(connection, data, permissionOf(m, userId))).toMatchObject({
      ok: true,
    })
    expect(m.access.verify(connection, event, null)).not.toMatchObject({
      reason: 'must_change_password',
    })

    // Once it is changed, nothing is held, with internet too.
    online = true
    m.access.applyCloudPassword(
      userId,
      cloud('la-suya-propia-1', false, '2026-10-24T11:00:00.000Z'),
      { keepSession: session.sessionId },
    )
    expect(m.access.userWithPermission(connection, data, permissionOf(m, userId))).toMatchObject({
      ok: true,
    })
    // Signing out is never held.
    expect(m.access.closeSession(connection, data)).toEqual({ ok: true })
  })

  it('whoever must still confirm their account is not held: only their Faro password links it', () => {
    const m = setupAccess()
    m.access.setCloudOnline(() => true)
    const { userId } = m.access.createUser({
      name: 'Ana',
      roleId: m.roles.cashier,
      email: 'ana@otro.co',
      password: 'temporal-12345',
    })
    m.access.markNeedsConfirmation(userId)
    const { connection } = m.pair('register')
    const r = m.access.signIn(
      { email: 'ana@otro.co', password: 'temporal-12345' },
      connection,
      '10.0.5.2',
    )
    expect(r).toMatchObject({ ok: true, mustChangePassword: true, needsConfirmation: true })
    if (!r.ok) return
    expect(
      m.access.userWithPermission(
        connection as Connection,
        { sessionId: r.sessionId, secret: r.secret },
        permissionOf(m, userId),
      ),
    ).toMatchObject({ ok: true })
  })

  it('over HTTP the held action is a 403 with its own code, not «sign in again»', async () => {
    const api = setupApi()
    api.access.setCloudOnline(() => true)
    const admin = api.people.admin
    api.access.applyCloudPassword(admin.userId, cloud(admin.password as string, true))
    const { token, session } = await api.signInAdmin()
    const r = await api.post('/api/staff/read', api.withSession(session, {}), { token })
    expect(r.statusCode).toBe(403)
    expect(r.json()).toMatchObject({ error: 'must_change_password' })
  })
})

describe('«Liga tu cuenta de Faro» from the register', () => {
  function withMembers(answer: Awaited<ReturnType<MembersCloud['confirmAccount']>>) {
    const m = setupAccess()
    const asked: { userId: string; password: string; sessionId: string }[] = []
    const members: MembersCloud = {
      refresh: async () => false,
      changePassword: async () => ({
        ok: false,
        status: 401,
        code: 'needs_confirmation',
        message: 'Escribe la contraseña que usas en Faro',
      }),
      resetPassword: async () => ({ ok: true, scope: 'faro' }),
      confirmAccount: async (data) => {
        asked.push(data)
        return answer
      },
      check: () => {},
    }
    const app = createAppServer({
      access: m.access,
      catalog: { db: m.db, restaurantId: m.restaurantId, access: m.access, members },
    })
    const { userId } = m.access.createUser({
      name: 'Ana',
      roleId: m.roles.cashier,
      email: 'ana@otro.co',
      password: 'temporal-12345',
    })
    m.access.markNeedsConfirmation(userId)
    const post = (url: string, payload: object, token?: string) =>
      app.inject({
        method: 'POST',
        url,
        payload,
        remoteAddress: '10.0.6.1',
        headers: token ? { authorization: `Bearer ${token}` } : {},
      })
    return { m, app, post, asked, userId }
  }

  it('the sign-in says so, and the Faro password links it keeping the session', async () => {
    const w = withMembers({ ok: true, mustChange: false })
    const signIn = await w.post('/api/sign-in', {
      email: 'ana@otro.co',
      password: 'temporal-12345',
    })
    expect(signIn.statusCode).toBe(201)
    const body = signIn.json()
    expect(body).toMatchObject({ must_change_password: true, needs_confirmation: true })
    const r = await w.post(
      '/api/account/confirm',
      { session_id: body.session_id, secret: body.secret, password: 'su-clave-de-faro' },
      body.device.token,
    )
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ must_change_password: false })
    expect(w.asked).toEqual([
      { userId: w.userId, password: 'su-clave-de-faro', sessionId: body.session_id },
    ])
  })

  it('a wrong Faro password, no internet and a linked account are told apart', async () => {
    for (const [answer, status, code] of [
      [
        {
          ok: false,
          status: 401,
          code: 'invalid_credentials',
          message: 'Esa no es tu contraseña de Faro',
        },
        401,
        'invalid_credentials',
      ],
      [{ ok: false, status: 503, code: 'offline', message: 'Sin internet' }, 503, 'offline'],
    ] as const) {
      const w = withMembers(answer)
      const body = (
        await w.post('/api/sign-in', { email: 'ana@otro.co', password: 'temporal-12345' })
      ).json()
      const r = await w.post(
        '/api/account/confirm',
        { session_id: body.session_id, secret: body.secret, password: 'otra-cosa-123' },
        body.device.token,
      )
      expect(r.statusCode).toBe(status)
      expect(r.json().error).toBe(code)
    }
    // Someone already linked has nothing to confirm.
    const w = withMembers({ ok: true, mustChange: false })
    const { email, password } = w.m.people.cashier as { email: string; password: string }
    const body = (await w.post('/api/sign-in', { email, password })).json()
    const r = await w.post(
      '/api/account/confirm',
      { session_id: body.session_id, secret: body.secret, password },
      body.device.token,
    )
    expect(r.statusCode).toBe(400)
    expect(w.asked).toEqual([])
  })
})
