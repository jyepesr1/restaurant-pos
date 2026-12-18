import { newId } from '@pos/core'
import { beforeAll, describe, expect, it } from 'vitest'
import { Accounts } from './accounts'
import { cookieFrom, panelRequest, putSnapshot, verifierFor } from './testing/panel'
import { ADMIN, createWorld, type TestHub, type World } from './testing/world'

// The people's Faro accounts (task 1.15, ADR-019): what the register PC uploads and downloads
// (`/v1/hubs/members*`), the panel signed in with the account, and who can install a PC.

let m: World
beforeAll(async () => {
  m = await createWorld()
})

const PASSWORD = 'clave-de-prueba-1'

/** A hub of a new restaurant and a call to its members routes with its credential. */
async function withHub() {
  const h = await m.newHub()
  const call = (method: string, route: string, body?: unknown) =>
    m.request(method, `/v1/hubs/members${route}`, body, h.credential)
  return { h, call }
}

const email = () => `p${newId().slice(-10).toLowerCase()}@spritz.test`

/** A person uploaded by the hub, with a password; returns their id and email. */
async function uploaded(call: Awaited<ReturnType<typeof withHub>>['call'], address = email()) {
  const userId = newId()
  const r = await call('POST', '', {
    user_id: userId,
    email: address,
    name: 'Persona',
    verifier: verifierFor(PASSWORD),
  })
  return { userId, email: address, r, body: (await r.json()) as Record<string, unknown> }
}

/** The location's `members` snapshot, as the hub uploads it. */
const publishMembers = (
  h: TestHub,
  people: { user_id: string; email: string; permissions: string[]; name?: string }[],
) =>
  putSnapshot(
    m,
    h,
    'members',
    people.map((p) => ({ name: 'Persona', ...p })),
  )

describe('members from the register PC', () => {
  it('a new email gets an account with the temporary password, linked and to be changed', async () => {
    const { call } = await withHub()
    const p = await uploaded(call)
    expect(p.r.status).toBe(200)
    expect(p.body).toMatchObject({
      status: 'linked',
      member: { user_id: p.userId, email: p.email, must_change_password: true },
    })
    // Repeating it (the answer was lost) gives the same.
    const again = await call('POST', '', {
      user_id: p.userId,
      email: p.email,
      name: 'Persona',
      verifier: verifierFor('otra-cualquiera'),
    })
    expect(await again.json()).toMatchObject({ status: 'linked', member: { user_id: p.userId } })
    const list = (await (await call('GET', '')).json()) as {
      members: { user_id: string }[]
      stamp: string
    }
    expect(list.members.map((x) => x.user_id)).toEqual([p.userId])
    expect(list.stamp).toMatch(/^1\./)
  })

  it('an email that already had an account is never linked by the email alone: only with its password', async () => {
    const a = await withHub()
    const owner = await uploaded(a.call)
    const b = await withHub()
    const userB = newId()
    const r = await b.call('POST', '', {
      user_id: userB,
      email: owner.email,
      name: 'Intento',
      verifier: verifierFor('la-de-b-1234'),
    })
    expect(await r.json()).toEqual({ ok: true, status: 'needs_confirmation' })
    // B does not get the verifier, neither in the list.
    expect(((await (await b.call('GET', '')).json()) as { members: unknown[] }).members).toEqual([])
    // With a wrong password, nothing; with the account's, linked.
    const wrong = await b.call('POST', '/confirm', {
      user_id: userB,
      email: owner.email,
      password: 'no-es-esta-1',
    })
    expect(wrong.status).toBe(401)
    const right = await b.call('POST', '/confirm', {
      user_id: userB,
      email: owner.email,
      password: PASSWORD,
    })
    expect(right.status).toBe(200)
    expect(await right.json()).toMatchObject({ status: 'linked', member: { user_id: userB } })
    expect(
      ((await (await b.call('GET', '')).json()) as { members: { user_id: string }[] }).members,
    ).toMatchObject([{ user_id: userB }])
  })

  it('the person changes their password with the current one; every register PC sees the new stamp', async () => {
    const { h, call } = await withHub()
    const p = await uploaded(call)
    const before = (await m.request('GET', '/v1/events/last', undefined, h.credential)).headers.get(
      'x-faro-members',
    )
    const bad = await call('POST', '/password', {
      user_id: p.userId,
      email: p.email,
      current_password: 'otra-cosa-123',
      new_password: 'la-nueva-clave-1',
    })
    expect(bad.status).toBe(401)
    const short = await call('POST', '/password', {
      user_id: p.userId,
      email: p.email,
      current_password: PASSWORD,
      new_password: 'corta',
    })
    expect(short.status).toBe(400)
    m.clock.now = new Date(m.clock.now.getTime() + 60_000)
    const ok = await call('POST', '/password', {
      user_id: p.userId,
      email: p.email,
      current_password: PASSWORD,
      new_password: 'la-nueva-clave-1',
    })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ member: { must_change_password: false } })
    const after = (await m.request('GET', '/v1/events/last', undefined, h.credential)).headers.get(
      'x-faro-members',
    )
    expect(after).not.toBe(before)
  })

  it('a temporary password from the admin: only if the account is in no other restaurant', async () => {
    const a = await withHub()
    const p = await uploaded(a.call)
    const reset = await a.call('POST', '/reset', {
      user_id: p.userId,
      email: p.email,
      verifier: verifierFor('temporal-nueva-1'),
    })
    expect(reset.status).toBe(200)
    expect(await reset.json()).toMatchObject({ member: { must_change_password: true } })
    // Now she also works in B (confirmed): A can no longer reset her; only Faro.
    const b = await withHub()
    const userB = newId()
    await b.call('POST', '', {
      user_id: userB,
      email: p.email,
      name: 'Persona',
      verifier: verifierFor('x-x-x-x-x-x'),
    })
    await b.call('POST', '/confirm', {
      user_id: userB,
      email: p.email,
      password: 'temporal-nueva-1',
    })
    const refused = await a.call('POST', '/reset', {
      user_id: p.userId,
      email: p.email,
      verifier: verifierFor('otra-temporal-1'),
    })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ error: 'other_restaurant' })
  })

  it('without the hub credential, nothing; odd bodies, 400', async () => {
    const { call } = await withHub()
    expect((await m.request('GET', '/v1/hubs/members')).status).toBe(401)
    for (const body of [
      {},
      { user_id: 'x', email: 'a@b.co', name: 'X', verifier: verifierFor('x') },
      { user_id: newId(), email: 'no-es-correo', name: 'X', verifier: verifierFor('x') },
      { user_id: newId(), email: 'a@b.co', name: 'X', verifier: 'texto' },
    ])
      expect((await call('POST', '', body)).status, JSON.stringify(body)).toBe(400)
  })
})

describe('the panel with the Faro account', () => {
  /** A hub with a confirmed person who has remote_access, and the panel sign-in. */
  async function withPerson(permissions = ['remote_access', 'view_reports']) {
    const { h, call } = await withHub()
    const p = await uploaded(call)
    // The temporary password is changed first (as the person does at the register).
    await call('POST', '/password', {
      user_id: p.userId,
      email: p.email,
      current_password: PASSWORD,
      new_password: 'clave-propia-1',
    })
    expect(await publishMembers(h, [{ user_id: p.userId, email: p.email, permissions }])).toBe(204)
    const signIn = (body: object) => panelRequest(m, 'POST', '/v1/panel/sign-in', { body })
    return { h, call, p, signIn }
  }

  it('signs in with email and password and sees its restaurants', async () => {
    const w = await withPerson()
    const r = await w.signIn({ email: ` ${w.p.email.toUpperCase()} `, password: 'clave-propia-1' })
    expect(r.status).toBe(200)
    const me = (await r.json()) as {
      user: { id: string; permissions: string[] }
      account: { email: string; restaurants: { id: string }[] }
    }
    expect(me.user.id).toBe(w.p.userId)
    expect(me.account).toMatchObject({ email: w.p.email, restaurants: [{ id: w.h.restaurantId }] })
    const cookie = cookieFrom(r)
    expect((await panelRequest(m, 'GET', '/v1/panel/me', { cookie })).status).toBe(200)
  })

  it('without «Entrar desde fuera del local», the same failure as a wrong password', async () => {
    const w = await withPerson(['view_reports'])
    const r = await w.signIn({ email: w.p.email, password: 'clave-propia-1' })
    const wrong = await w.signIn({ email: w.p.email, password: 'mala-clave-1' })
    expect(r.status).toBe(401)
    expect(await r.json()).toEqual(await wrong.json())
  })

  it('a temporary password must be changed before entering', async () => {
    const { h, call } = await withHub()
    const p = await uploaded(call)
    await publishMembers(h, [{ user_id: p.userId, email: p.email, permissions: ['remote_access'] }])
    const signIn = (body: object) => panelRequest(m, 'POST', '/v1/panel/sign-in', { body })
    const first = await signIn({ email: p.email, password: PASSWORD })
    expect(first.status).toBe(403)
    expect(await first.json()).toMatchObject({ error: 'must_change_password' })
    expect(
      (await signIn({ email: p.email, password: PASSWORD, new_password: PASSWORD })).status,
    ).toBe(400)
    const changed = await signIn({
      email: p.email,
      password: PASSWORD,
      new_password: 'la-mia-1234',
    })
    expect(changed.status).toBe(200)
    expect((await signIn({ email: p.email, password: 'la-mia-1234' })).status).toBe(200)
  })

  it('changing the password in the panel ends the other sessions and the register PC learns it', async () => {
    const w = await withPerson()
    const one = cookieFrom(await w.signIn({ email: w.p.email, password: 'clave-propia-1' }))
    const two = cookieFrom(await w.signIn({ email: w.p.email, password: 'clave-propia-1' }))
    const stamp = async () =>
      (await m.request('GET', '/v1/events/last', undefined, w.h.credential)).headers.get(
        'x-faro-members',
      )
    const before = await stamp()
    m.clock.now = new Date(m.clock.now.getTime() + 60_000)
    const changed = await panelRequest(m, 'POST', '/v1/panel/password', {
      cookie: one,
      body: { current: 'clave-propia-1', password: 'otra-clave-propia' },
    })
    expect(changed.status).toBe(200)
    const fresh = cookieFrom(changed)
    expect((await panelRequest(m, 'GET', '/v1/panel/me', { cookie: two })).status).toBe(401)
    expect((await panelRequest(m, 'GET', '/v1/panel/me', { cookie: one })).status).toBe(401)
    expect((await panelRequest(m, 'GET', '/v1/panel/me', { cookie: fresh })).status).toBe(200)
    expect(await stamp()).not.toBe(before)
    const list = (await (await w.call('GET', '')).json()) as { members: { verifier: string }[] }
    expect(list.members[0]?.verifier).toMatch(/^scrypt\$15\$/)
  })

  it('an account in two restaurants chooses and switches; the session follows its membership', async () => {
    const a = await withPerson()
    const b = await withHub()
    const userB = newId()
    await b.call('POST', '', {
      user_id: userB,
      email: a.p.email,
      name: 'Persona',
      verifier: verifierFor('x-x-x-x-x-x'),
    })
    await b.call('POST', '/confirm', {
      user_id: userB,
      email: a.p.email,
      password: 'clave-propia-1',
    })
    await publishMembers(b.h, [
      { user_id: userB, email: a.p.email, permissions: ['remote_access'] },
    ])
    const r = await a.signIn({
      email: a.p.email,
      password: 'clave-propia-1',
      restaurant_id: b.h.restaurantId,
    })
    const me = (await r.json()) as {
      restaurant: { id: string }
      account: { restaurants: { id: string }[] }
    }
    expect(me.restaurant.id).toBe(b.h.restaurantId)
    expect(me.account.restaurants.map((x) => x.id).sort()).toEqual(
      [a.h.restaurantId, b.h.restaurantId].sort(),
    )
    const switched = await panelRequest(m, 'POST', '/v1/panel/restaurant', {
      cookie: cookieFrom(r),
      body: { restaurant_id: a.h.restaurantId },
    })
    expect(switched.status).toBe(200)
    expect(((await switched.json()) as { restaurant: { id: string } }).restaurant.id).toBe(
      a.h.restaurantId,
    )
    expect((await panelRequest(m, 'GET', '/v1/panel/me', { cookie: cookieFrom(r) })).status).toBe(
      401,
    )
    // A restaurant that is not hers: refused.
    const other = await withHub()
    expect(
      (
        await panelRequest(m, 'POST', '/v1/panel/restaurant', {
          cookie: cookieFrom(switched),
          body: { restaurant_id: other.h.restaurantId },
        })
      ).status,
    ).toBe(403)
    // The hub takes her remote_access away: the session dies.
    await publishMembers(a.h, [{ user_id: a.p.userId, email: a.p.email, permissions: [] }])
    expect(
      (await panelRequest(m, 'GET', '/v1/panel/me', { cookie: cookieFrom(switched) })).status,
    ).toBe(401)
  })
})

describe('who can install a register PC (ADR-019)', () => {
  it("Faro's account yes; a hub member only with «manage_devices»; a cashier no", async () => {
    const { h, call } = await withHub()
    const accounts = new Accounts(m.sql, () => m.clock.now)
    const cashier = await uploaded(call)
    const boss = await uploaded(call)
    for (const p of [cashier, boss])
      await call('POST', '/password', {
        user_id: p.userId,
        email: p.email,
        current_password: PASSWORD,
        new_password: 'clave-propia-1',
      })
    await publishMembers(h, [
      { user_id: cashier.userId, email: cashier.email, permissions: ['record_payment'] },
      { user_id: boss.userId, email: boss.email, permissions: ['manage_devices'] },
    ])
    const placesOf = async (address: string) => {
      const r = await accounts.signIn({ email: address, password: 'clave-propia-1', ip: null })
      if (!r.ok) throw new Error(r.reason)
      return r.restaurants.map((x) => x.id)
    }
    expect(await placesOf(cashier.email)).toEqual([])
    expect(await placesOf(boss.email)).toEqual([h.restaurantId])
    // Faro's own account for the restaurant (the owner).
    const owner = email()
    const created = await m.request(
      'POST',
      '/v1/admin/accounts',
      { email: owner, name: 'Dueña', restaurant_id: h.restaurantId },
      ADMIN,
    )
    expect(created.status).toBe(201)
    const temporary = ((await created.json()) as { temporary_password: string }).temporary_password
    const signed = await accounts.signIn({ email: owner, password: temporary, ip: null })
    if (!signed.ok) throw new Error('no sign-in')
    const changed = await accounts.changePassword(signed.ticket, 'clave-de-la-duena')
    expect(changed.ok && changed.restaurants.map((x) => x.id)).toEqual([h.restaurantId])
  })
})

describe('review of 1.15 (Codex)', () => {
  it("an account session stays in the location where it was opened, whatever another location's hub does", async () => {
    const a = await withHub()
    // A second location of the same restaurant, with its own register PC.
    const b = await m.newHub(a.h.restaurantId)
    const p = await uploaded(a.call)
    await a.call('POST', '/password', {
      user_id: p.userId,
      email: p.email,
      current_password: PASSWORD,
      new_password: 'clave-propia-1',
    })
    expect(
      await publishMembers(a.h, [
        { user_id: p.userId, email: p.email, permissions: ['remote_access', 'view_reports'] },
      ]),
    ).toBe(204)
    // Location A is the one that called last: the session opens there.
    m.clock.now = new Date(m.clock.now.getTime() + 60_000)
    await m.request('GET', '/v1/events/last', undefined, a.h.credential)
    const r = await panelRequest(m, 'POST', '/v1/panel/sign-in', {
      body: { email: p.email, password: 'clave-propia-1' },
    })
    expect(r.status).toBe(200)
    const cookie = cookieFrom(r)
    // Now location B (where she is not) is the most recent: her session does not move nor die.
    m.clock.now = new Date(m.clock.now.getTime() + 60_000)
    await m.request('GET', '/v1/events/last', undefined, b.credential)
    expect((await panelRequest(m, 'GET', '/v1/panel/me', { cookie })).status).toBe(200)
    expect((await panelRequest(m, 'GET', '/v1/panel/summary', { cookie })).status).toBe(200)
  })

  it('an unconfirmed membership in another restaurant does not block the legitimate reset', async () => {
    const a = await withHub()
    const p = await uploaded(a.call)
    // Another restaurant writes her email: it stays to confirm, and it does not count.
    const b = await withHub()
    expect(
      await (
        await b.call('POST', '', {
          user_id: newId(),
          email: p.email,
          name: 'Intento',
          verifier: verifierFor('la-de-b-1234'),
        })
      ).json(),
    ).toMatchObject({ status: 'needs_confirmation' })
    const reset = await a.call('POST', '/reset', {
      user_id: p.userId,
      email: p.email,
      verifier: verifierFor('temporal-nueva-1'),
    })
    expect(reset.status).toBe(200)
  })

  it('changing the password to the same one (also in another Unicode form) is refused and «must change» stays', async () => {
    const { call } = await withHub()
    const userId = newId()
    const address = email()
    const temporary = 'clave-ñandú-1'
    await call('POST', '', {
      user_id: userId,
      email: address,
      name: 'Persona',
      verifier: verifierFor(temporary),
    })
    const same = await call('POST', '/password', {
      user_id: userId,
      email: address,
      current_password: temporary,
      new_password: temporary.normalize('NFD'),
    })
    expect(same.status).toBe(400)
    expect(await same.json()).toMatchObject({ error: 'invalid_password' })
    const list = (await (await call('GET', '')).json()) as {
      members: { must_change_password: boolean }[]
    }
    expect(list.members[0]?.must_change_password).toBe(true)
  })
})
