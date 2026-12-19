import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { orderWithSentItem, setupHub, voidData } from '../access/hub-setup'
import { createAppServer } from '../server'
import { RemoteActions } from './actions'

// The HTTP side of task 1.11d on the register PC: blocking and unblocking from the staff screen
// (only with `manage_users`, with a reason, telling the devices), and the device asking for a
// remote authorization, reading it and canceling it with its session in the body.

function server(options: { connected?: boolean } = {}) {
  const m = setupHub()
  const closed: string[][] = []
  const remote = new RemoteActions({
    db: m.db,
    restaurantId: m.restaurantId,
    access: m.access,
    floor: () => null,
    order: (id) => m.hub.order(id),
    connected: () => options.connected ?? true,
    clock: m.clock,
    timers: { set: () => 0, clear: () => {} },
  })
  const app = createAppServer({
    access: m.access,
    catalog: {
      db: m.db,
      restaurantId: m.restaurantId,
      access: m.access,
      clock: m.clock,
      onSessionsClosed: (ids) => closed.push(ids),
    },
    remote,
  })
  const post = (url: string, body: unknown, token?: string) =>
    app.inject({
      method: 'POST',
      url,
      payload: body as object,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
  const admin = async () => {
    const r = await post('/api/sign-in', {
      email: m.people.admin.email,
      password: m.people.admin.password,
    })
    const body = r.json()
    return {
      token: body.device.token as string,
      session: { session_id: body.session_id, secret: body.secret },
    }
  }
  return { m, app, post, admin, closed, remote }
}

describe('blocking from the staff screen', () => {
  it('only with manage_users and a reason; the devices of that person leave now', async () => {
    const s = server()
    const phone = s.m.pair('waiter')
    const waiterSession = s.m.signIn(phone.connection, 'waiter')
    const a = await s.admin()
    const body = { ...a.session, person_id: s.m.people.waiter.userId, reason: 'Llegó tomado' }
    expect((await s.post('/api/staff/people/block', body)).statusCode).toBe(401)
    expect(
      (await s.post('/api/staff/people/block', { ...body, reason: '  ' }, a.token)).statusCode,
    ).toBe(400)
    const r = await s.post('/api/staff/people/block', body, a.token)
    expect(r.statusCode).toBe(200)
    expect(r.json()).toEqual({ closed_sessions: 1 })
    expect(s.closed).toEqual([[waiterSession.sessionId]])
    const staff = (await s.post('/api/staff/read', a.session, a.token)).json()
    expect(
      staff.people.find((p: { id: string }) => p.id === s.m.people.waiter.userId).blocked,
    ).toMatchObject({
      reason: 'Llegó tomado',
      byName: 'Administrador del sistema',
    })
    // The PIN no longer opens a session; unblocked, it does again.
    const pin = await s.post('/api/sessions', { pin: s.m.people.waiter.pin }, phone.token)
    expect(pin.statusCode).toBe(403)
    expect(pin.json()).toMatchObject({ error: 'blocked' })
    const un = await s.post(
      '/api/staff/people/unblock',
      { ...a.session, person_id: s.m.people.waiter.userId },
      a.token,
    )
    expect(un.statusCode).toBe(200)
    expect(
      (await s.post('/api/sessions', { pin: s.m.people.waiter.pin }, phone.token)).statusCode,
    ).toBe(201)
  })

  it('a cashier without manage_users cannot block', async () => {
    const s = server()
    const r = await s.post('/api/sign-in', {
      email: s.m.people.cashier.email,
      password: s.m.people.cashier.password,
    })
    const c = r.json()
    const block = await s.post(
      '/api/staff/people/block',
      {
        session_id: c.session_id,
        secret: c.secret,
        person_id: s.m.people.waiter.userId,
        reason: 'x',
      },
      c.device.token,
    )
    expect(block.statusCode).toBe(403)
  })
})

describe('asking for a remote authorization from the device', () => {
  function ask(s: ReturnType<typeof server>) {
    const p = orderWithSentItem(s.m)
    const event = s.m.event(p.connection, p.session, 'ItemVoided', voidData(p.itemId), {
      aggregate_id: p.order,
      base_sequence: 3,
      reason: 'Error',
    })
    const { signature: _s, ...unsigned } = event
    const session = { session_id: p.session.sessionId, secret: p.session.secret }
    // The event to authorize, unsigned: the hub describes it from its own order.
    const body = { ...session, event: unsigned }
    return { p, session, body }
  }

  it('asks, reads and cancels with the session in the body', async () => {
    const s = server()
    const { p, session, body } = ask(s)
    const r = await s.post('/api/authorizations/remote', body, p.token)
    expect(r.statusCode).toBe(201)
    const created = r.json()
    expect(created).toMatchObject({ status: 'pending', authorization_id: null })
    const state = await s.post(
      '/api/authorizations/remote/state',
      { ...session, id: created.id },
      p.token,
    )
    expect(state.json()).toMatchObject({ id: created.id, status: 'pending' })
    const cancel = await s.post(
      '/api/authorizations/remote/cancel',
      { ...session, id: created.id },
      p.token,
    )
    expect(cancel.json()).toMatchObject({ status: 'canceled' })
  })

  it('without the cloud’s channel: 503 with words to ask for the PIN', async () => {
    const s = server({ connected: false })
    const { p, body } = ask(s)
    const r = await s.post('/api/authorizations/remote', body, p.token)
    expect(r.statusCode).toBe(503)
    expect(r.json()).toMatchObject({ error: 'offline' })
    expect(r.json().message).toMatch(/PIN/)
  })

  it('without a token or with odd data: 401 and 400', async () => {
    const s = server()
    const { p, body } = ask(s)
    expect((await s.post('/api/authorizations/remote', body)).statusCode).toBe(401)
    expect(
      (await s.post('/api/authorizations/remote', { ...body, extra: 1 }, p.token)).statusCode,
    ).toBe(400)
    expect(
      (await s.post('/api/authorizations/remote/state', { id: newId() }, p.token)).statusCode,
    ).toBe(400)
  })
})

describe('the device checks its session on reconnecting', () => {
  it('open: 200 with the permissions now; closed from the panel or blocked: 401 invalid_session', async () => {
    const s = server()
    const phone = s.m.pair('waiter')
    const session = s.m.signIn(phone.connection, 'waiter')
    const body = { session_id: session.sessionId, secret: session.secret }
    const open = await s.post('/api/sessions/check', body, phone.token)
    expect(open.statusCode).toBe(200)
    expect(open.json()).toEqual({
      permissions: s.m.access.permissionsOf(s.m.people.waiter.userId),
    })
    expect((await s.post('/api/sessions/check', body)).statusCode).toBe(401)
    expect(
      (await s.post('/api/sessions/check', { ...body, secret: 'otro' }, phone.token)).json(),
    ).toMatchObject({ error: 'invalid_session' })
    const a = await s.admin()
    await s.post(
      '/api/staff/people/block',
      { ...a.session, person_id: s.m.people.waiter.userId, reason: 'Se fue' },
      a.token,
    )
    const r = await s.post('/api/sessions/check', body, phone.token)
    expect(r.statusCode).toBe(401)
    expect(r.json()).toMatchObject({ error: 'invalid_session' })
  })
})
