import { describe, expect, it, vi } from 'vitest'
import { setupApi } from './api-setup'

// QA of POST /api/account/password: the session is checked again right before the change, so one
// closed (or a device retired) while scrypt runs changes nothing.

const TEMPORARY = 'temporal-12345'

async function signedIn() {
  const api = setupApi()
  const { userId } = api.access.createUser({
    name: 'P',
    roleId: api.roles.cashier,
    email: 'p@spritz.test',
    password: TEMPORARY,
  })
  const r = await api.post(
    '/api/sign-in',
    { email: 'p@spritz.test', password: TEMPORARY },
    { ip: '10.9.0.1' },
  )
  const body = r.json()
  const change = () =>
    api.post(
      '/api/account/password',
      {
        session_id: body.session_id,
        secret: body.secret,
        current: TEMPORARY,
        password: 'una-clave-nueva-1',
      },
      { token: body.device.token },
    )
  const stillOld = () =>
    api.access.signIn({ email: 'p@spritz.test', password: TEMPORARY }, null, '10.9.0.2')
  return { api, userId, body, change, stillOld }
}

describe('POST /api/account/password with the session closed meanwhile', () => {
  it('without interference it changes (control)', async () => {
    const s = await signedIn()
    expect((await s.change()).statusCode).toBe(204)
    expect(s.stillOld()).toMatchObject({ ok: false })
  })

  it('a session closed after the first check and before the change: refused, nothing changes', async () => {
    const s = await signedIn()
    const real = s.api.access.sessionUser.bind(s.api.access)
    let calls = 0
    vi.spyOn(s.api.access, 'sessionUser').mockImplementation((connection, session) => {
      calls++
      // The route's own check is the first; the second is right before the change.
      if (calls === 2)
        s.api.access.closeSession(connection, {
          sessionId: session.sessionId,
          secret: session.secret,
        })
      return real(connection, session)
    })
    const r = await s.change()
    expect(calls).toBeGreaterThanOrEqual(2)
    expect(r.statusCode).toBeGreaterThanOrEqual(400)
    expect(r.statusCode).toBeLessThan(500)
    vi.restoreAllMocks()
    expect(s.stillOld()).toMatchObject({ ok: true })
  })

  it('a device retired before the change: refused, nothing changes', async () => {
    const s = await signedIn()
    const real = s.api.access.sessionUser.bind(s.api.access)
    let calls = 0
    vi.spyOn(s.api.access, 'sessionUser').mockImplementation((connection, session) => {
      calls++
      // During the route's own check (its snapshot is stale), before the revalidation.
      if (calls === 1)
        s.api.db
          .prepare('UPDATE devices SET revoked_at = ? WHERE id = ?')
          .run('2026-12-18T20:00:00.000Z', connection.deviceId)
      return real(connection, session)
    })
    const r = await s.change()
    expect(r.statusCode).toBeGreaterThanOrEqual(400)
    expect(r.statusCode).toBeLessThan(500)
    vi.restoreAllMocks()
    expect(s.stillOld()).toMatchObject({ ok: true })
  })
})
