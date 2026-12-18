import { newId } from '@pos/core'
import { beforeEach, describe, expect, it } from 'vitest'
import { verifierFor } from './testing/panel'
import { ADMIN, createWorld, flatEvent, type TestHub, ulid, type World } from './testing/world'

// Task 1.12 (ADR-018): accounts with an email, registering a register PC by signing in, the full
// copy of the location and what a new PC downloads to operate without internet.

let w: World

beforeEach(async () => {
  w = await createWorld()
})

const PASSWORD = 'clave-del-dueno-2026'

async function account(email: string, restaurantId: string, name = 'Dueña') {
  const r = await w.request(
    'POST',
    '/v1/admin/accounts',
    { email, name, restaurant_id: restaurantId },
    ADMIN,
  )
  return { status: r.status, body: await r.json() }
}

/** Signs in with the temporary password and sets the definitive one; returns the second answer. */
async function signedIn(email: string, temporary: string, password = PASSWORD) {
  const first = await w.request('POST', '/v1/accounts/sign-in', { email, password: temporary })
  expect(first.status).toBe(200)
  const a = await first.json()
  if (!a.must_change_password) return a
  const second = await w.request('POST', '/v1/accounts/password', { ticket: a.ticket, password })
  expect(second.status).toBe(200)
  return second.json()
}

function claim(ticket: string, restaurantId: string, locationId: string, extra: object = {}) {
  return w.request('POST', '/v1/hubs/claim', {
    ticket,
    restaurant_id: restaurantId,
    location_id: locationId,
    hub_id: newId(),
    name: 'Caja de Principal',
    instance: 'instancia',
    ...extra,
  })
}

/** A minimal copy, as a hub of this restaurant builds it. */
function copyOf(restaurantId: string, locationId: string, extra: object = {}) {
  const userId = ulid(7, 'H')
  return {
    format: 1,
    catalog_version: 12,
    tables: {
      restaurants: [
        { id: restaurantId, restaurant_id: restaurantId, name: 'La Prueba', config: '{}' },
      ],
      locations: [
        {
          id: locationId,
          restaurant_id: restaurantId,
          name: 'Envigado',
          time_zone: 'America/Bogota',
        },
      ],
      users: [{ id: userId, restaurant_id: restaurantId, name: 'Ana', role_id: ulid(1, 'R') }],
    },
    credentials: [
      {
        user_id: userId,
        pin_hash: verifierFor('1357'),
        pin_generated_at: '2026-10-01T00:00:00.000Z',
        current: 1,
        username: null,
        password_hash: null,
        password_changed_at: null,
      },
    ],
    ...extra,
  }
}

const upload = (hub: TestHub, content: unknown, fingerprint = 'f1') =>
  w.request('PUT', '/v1/snapshots/copy', { fingerprint, content }, hub.credential)

describe('accounts created by the Faro admin', () => {
  it('a new restaurant without a hub: temporary password, change it, and it starts empty', async () => {
    const created = await w.request('POST', '/v1/admin/restaurants', { name: 'Café Nuevo' }, ADMIN)
    expect(created.status).toBe(201)
    const { id, slug } = await created.json()
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/)
    expect(slug).toBe('cafe-nuevo')
    const a = await account('Duena@Ejemplo.com', id)
    expect(a.status).toBe(201)
    expect(a.body.temporary_password).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/)

    // Before changing it, the temporary one gives no restaurants.
    const first = await w.request('POST', '/v1/accounts/sign-in', {
      email: ' duena@ejemplo.com ',
      password: a.body.temporary_password,
    })
    const firstBody = await first.json()
    expect(firstBody.must_change_password).toBe(true)
    expect(firstBody.restaurants).toEqual([])
    // A too short password is refused.
    const short = await w.request('POST', '/v1/accounts/password', {
      ticket: firstBody.ticket,
      password: 'corta',
    })
    expect(short.status).toBe(400)
    const me = await signedIn('duena@ejemplo.com', a.body.temporary_password)
    expect(me.must_change_password).toBe(false)
    expect(me.account).toEqual({ email: 'duena@ejemplo.com', name: 'Dueña' })
    expect(me.restaurants).toEqual([{ id, name: 'Café Nuevo', slug: 'cafe-nuevo', locations: [] }])

    // The temporary one no longer works; the new one does.
    const old = await w.request('POST', '/v1/accounts/sign-in', {
      email: 'duena@ejemplo.com',
      password: a.body.temporary_password,
    })
    expect(old.status).toBe(401)

    // Its first register PC creates the location; the admin comes with the account's password.
    const locationId = newId()
    const r = await claim(me.ticket, id, locationId, { new_location: true })
    expect(r.status).toBe(201)
    const body = await r.json()
    expect(body.new_restaurant).toBe(true)
    expect(body.start_sequence).toBe(0)
    expect(body.location_id).toBe(locationId)
    expect(body.admin.email).toBe('duena@ejemplo.com')
    expect(body.admin.verifier).toMatch(/^scrypt\$15\$8\$1\$/)
    // The credential works: the hub uploads from zero.
    const last = await w.request('GET', '/v1/events/last', undefined, body.credential)
    expect(await last.json()).toEqual({ last_sequence: 0 })
  })

  it('an email that already has an account only gets the other restaurant', async () => {
    const one = newId()
    const two = newId()
    await w.cloud.createRestaurant({ id: one, name: 'Uno' })
    await w.cloud.createRestaurant({ id: two, name: 'Dos' })
    const a = await account('socia@ejemplo.com', one)
    const b = await account('socia@ejemplo.com', two)
    expect(b).toEqual({ status: 200, body: { status: 'linked' } })
    expect((await account('socia@ejemplo.com', two)).body.status).toBe('already_linked')
    const me = await signedIn('socia@ejemplo.com', a.body.temporary_password)
    expect(me.restaurants.map((r: { name: string }) => r.name)).toEqual(['Dos', 'Uno'])
  })

  it('giving back a revoked membership is a new link, not «ya administraba» (task 1.11b)', async () => {
    const one = newId()
    await w.cloud.createRestaurant({ id: one, name: 'Uno' })
    await account('socio@ejemplo.com', one)
    await w.db.query(
      `UPDATE account_restaurants SET revoked_at = now()
       WHERE restaurant_id = $1 AND account_id = (SELECT id FROM accounts WHERE email = $2)`,
      [one, 'socio@ejemplo.com'],
    )
    expect((await account('socio@ejemplo.com', one)).body.status).toBe('linked')
    expect((await account('socio@ejemplo.com', one)).body.status).toBe('already_linked')
  })

  it('a restaurant that does not exist, or no token, is refused', async () => {
    expect((await account('x@ejemplo.com', newId())).status).toBe(404)
    const r = await w.request('POST', '/v1/admin/accounts', {
      email: 'x@ejemplo.com',
      name: 'X',
      restaurant_id: newId(),
    })
    expect(r.status).toBe(401)
  })

  it('restoring the password gives a temporary one and asks to change it again', async () => {
    const id = newId()
    await w.cloud.createRestaurant({ id, name: 'Uno' })
    const a = await account('olvido@ejemplo.com', id)
    await signedIn('olvido@ejemplo.com', a.body.temporary_password)
    const reset = await w.request(
      'POST',
      '/v1/admin/accounts/reset',
      { email: 'olvido@ejemplo.com' },
      ADMIN,
    )
    const { temporary_password } = await reset.json()
    const before = await w.request('POST', '/v1/accounts/sign-in', {
      email: 'olvido@ejemplo.com',
      password: PASSWORD,
    })
    expect(before.status).toBe(401)
    const after = await w.request('POST', '/v1/accounts/sign-in', {
      email: 'olvido@ejemplo.com',
      password: temporary_password,
    })
    expect((await after.json()).must_change_password).toBe(true)
    const missing = await w.request(
      'POST',
      '/v1/admin/accounts/reset',
      { email: 'nadie@ejemplo.com' },
      ADMIN,
    )
    expect(missing.status).toBe(404)
  })
})

describe('signing in', () => {
  it('a wrong password and an email without an account give the same answer', async () => {
    const id = newId()
    await w.cloud.createRestaurant({ id, name: 'Uno' })
    await account('ana@ejemplo.com', id)
    const wrong = await w.request('POST', '/v1/accounts/sign-in', {
      email: 'ana@ejemplo.com',
      password: 'otra-clave-1',
    })
    const nobody = await w.request('POST', '/v1/accounts/sign-in', {
      email: 'nadie@ejemplo.com',
      password: 'otra-clave-1',
    })
    expect(wrong.status).toBe(401)
    expect(nobody.status).toBe(401)
    expect((await wrong.json()).message).toBe((await nobody.json()).message)
  })

  it('after several failures it asks to wait, even with the right password', async () => {
    const id = newId()
    await w.cloud.createRestaurant({ id, name: 'Uno' })
    const a = await account('ana@ejemplo.com', id)
    for (let i = 0; i < 3; i++)
      await w.request('POST', '/v1/accounts/sign-in', {
        email: 'ana@ejemplo.com',
        password: 'mala-clave-1',
      })
    const blocked = await w.request('POST', '/v1/accounts/sign-in', {
      email: 'ana@ejemplo.com',
      password: a.body.temporary_password,
    })
    expect(blocked.status).toBe(429)
    w.clock.now = new Date(w.clock.now.getTime() + 61_000)
    const later = await w.request('POST', '/v1/accounts/sign-in', {
      email: 'ana@ejemplo.com',
      password: a.body.temporary_password,
    })
    expect(later.status).toBe(200)
  })

  it('a ticket expires and is not usable while the password must be changed', async () => {
    const id = newId()
    await w.cloud.createRestaurant({ id, name: 'Uno' })
    const a = await account('ana@ejemplo.com', id)
    const first = await (
      await w.request('POST', '/v1/accounts/sign-in', {
        email: 'ana@ejemplo.com',
        password: a.body.temporary_password,
      })
    ).json()
    const r = await claim(first.ticket, id, newId(), { new_location: true })
    expect(r.status).toBe(401)
    const me = await signedIn('ana@ejemplo.com', a.body.temporary_password)
    w.clock.now = new Date(w.clock.now.getTime() + 31 * 60_000)
    expect((await claim(me.ticket, id, newId(), { new_location: true })).status).toBe(401)
  })
})

describe("replacing a location's register PC", () => {
  async function pilot() {
    const old = await w.newHub()
    const restaurantId = old.restaurantId
    const locationId = old.hub.locationId
    // An order closed two days ago, one still open from then, an open shift and today's events.
    const closedOrder = ulid(100, 'P')
    const openOrder = ulid(101, 'P')
    const shift = ulid(102, 'S')
    const events = [
      flatEvent(1, { type: 'OrderOpened', aggregate_id: closedOrder, business_day: '2026-10-24' }),
      flatEvent(2, { type: 'ItemAdded', aggregate_id: closedOrder, business_day: '2026-10-24' }),
      flatEvent(3, { type: 'OrderClosed', aggregate_id: closedOrder, business_day: '2026-10-24' }),
      flatEvent(4, { type: 'OrderOpened', aggregate_id: openOrder, business_day: '2026-10-24' }),
      flatEvent(5, {
        type: 'ShiftOpened',
        aggregate_type: 'register',
        aggregate_id: shift,
        business_day: '2026-10-25',
      }),
      flatEvent(6, { type: 'ItemAdded', aggregate_id: openOrder, business_day: '2026-10-25' }),
      flatEvent(7, {
        type: 'OrderOpened',
        aggregate_id: ulid(103, 'P'),
        business_day: '2026-10-26',
      }),
    ]
    const sent = await w.request('POST', '/v1/events', { events }, old.credential)
    expect(sent.status).toBe(200)
    expect((await upload(old, copyOf(restaurantId, locationId))).status).toBe(204)
    const a = await account('duena@ejemplo.com', restaurantId)
    const me = await signedIn('duena@ejemplo.com', a.body.temporary_password)
    return { old, restaurantId, locationId, me, openOrder, closedOrder }
  }

  it('lists the location with its PC; replacing asks first and revokes the old one', async () => {
    const { old, restaurantId, locationId, me } = await pilot()
    expect(me.restaurants[0].locations).toEqual([
      {
        id: locationId,
        name: 'Envigado',
        ready: true,
        hub: { name: 'Caja', last_seen_at: expect.any(String) },
      },
    ])
    const asked = await claim(me.ticket, restaurantId, locationId)
    expect(asked.status).toBe(409)
    expect((await asked.json()).hub.name).toBe('Caja')
    const r = await claim(me.ticket, restaurantId, locationId, { replace: true })
    expect(r.status).toBe(201)
    const body = await r.json()
    expect(body).toMatchObject({ new_restaurant: false, admin: null, start_sequence: 7 })
    // The old PC can no longer upload; the new one goes on after 7.
    expect((await w.request('GET', '/v1/events/last', undefined, old.credential)).status).toBe(401)
    expect(
      await (await w.request('GET', '/v1/events/last', undefined, body.credential)).json(),
    ).toEqual({
      last_sequence: 7,
    })
    const next = await w.request('POST', '/v1/events', { events: [flatEvent(8)] }, body.credential)
    expect((await next.json()).last_sequence).toBe(8)
    // The copy comes down whole.
    const copy = await (await w.request('GET', '/v1/hubs/copy', undefined, body.credential)).json()
    // Built from the records the old PC's copy became (task 1.11b).
    expect(copy.fingerprint).toMatch(/^records-/)
    expect(copy.content.credentials[0].pin_hash).toMatch(/^scrypt\$/)
  })

  it('downloads only what operation needs: open orders, the open shift and the recent days', async () => {
    const { restaurantId, locationId, me, openOrder, closedOrder } = await pilot()
    const { credential } = await (
      await claim(me.ticket, restaurantId, locationId, { replace: true })
    ).json()
    const page = await (
      await w.request('GET', '/v1/hubs/events?from_day=2026-10-26&after=0', undefined, credential)
    ).json()
    // From the open shift's day (the 25th); the open order from the 24th whole; not the closed one.
    expect(page.history_from).toBe('2026-10-25')
    expect(page.events.map((e: { sequence: number }) => e.sequence)).toEqual([4, 5, 6, 7])
    expect(page.events.some((e: { aggregate_id: string }) => e.aggregate_id === closedOrder)).toBe(
      false,
    )
    expect(page.events[0].aggregate_id).toBe(openOrder)
    expect(page.next_after).toBeNull()
    const bad = await w.request('GET', '/v1/hubs/events?from_day=ayer', undefined, credential)
    expect(bad.status).toBe(400)
  })

  it('closes the window over what it needs: an old payment voided today, a shift closed today', async () => {
    const old = await w.newHub()
    const { restaurantId } = old
    const locationId = old.hub.locationId
    const order = ulid(200, 'P')
    const otherOrder = ulid(201, 'P')
    const closedShift = ulid(202, 'S')
    const openShift = ulid(203, 'S')
    const shiftEvent = (n: number, type: string, id: string, day: string) =>
      flatEvent(n, { type, aggregate_type: 'register_shift', aggregate_id: id, business_day: day })
    const events = [
      // Charged and closed on the 20th, reopened and its payment voided today (the 26th).
      flatEvent(1, { type: 'OrderOpened', aggregate_id: order, business_day: '2026-10-20' }),
      flatEvent(2, {
        type: 'PaymentRecorded',
        aggregate_id: order,
        business_day: '2026-10-20',
        data: { payment_id: 'p1', register_shift_id: ulid(204, 'S') },
      }),
      flatEvent(3, { type: 'OrderClosed', aggregate_id: order, business_day: '2026-10-20' }),
      // A shift opened on the 22nd and closed in the early hours of today's business day.
      shiftEvent(4, 'ShiftOpened', closedShift, '2026-10-22'),
      flatEvent(5, {
        type: 'PaymentRecorded',
        aggregate_id: otherOrder,
        business_day: '2026-10-23',
        data: { payment_id: 'p2', register_shift_id: closedShift },
      }),
      shiftEvent(6, 'ShiftClosed', closedShift, '2026-10-26'),
      shiftEvent(7, 'ShiftOpened', openShift, '2026-10-26'),
      flatEvent(8, { type: 'OrderReopened', aggregate_id: order, business_day: '2026-10-26' }),
      flatEvent(9, {
        type: 'PaymentVoided',
        aggregate_id: order,
        business_day: '2026-10-26',
        data: { payment_id: 'p1', register_shift_id: openShift },
      }),
    ]
    expect((await w.request('POST', '/v1/events', { events }, old.credential)).status).toBe(200)
    expect((await upload(old, copyOf(restaurantId, locationId))).status).toBe(204)
    const a = await account('cierre@ejemplo.com', restaurantId)
    const me = await signedIn('cierre@ejemplo.com', a.body.temporary_password)
    const { credential } = await (
      await claim(me.ticket, restaurantId, locationId, { replace: true })
    ).json()
    const page = await (
      await w.request('GET', '/v1/hubs/events?from_day=2026-10-26&after=0', undefined, credential)
    ).json()
    // The closed shift's days from its opening, and the reopened order whole (its first payment).
    expect(page.history_from).toBe('2026-10-22')
    expect(page.events.map((e: { sequence: number }) => e.sequence)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9,
    ])
  })

  it('repeating the same registration gives a new credential; another PC with the ticket does not', async () => {
    const { restaurantId, locationId, me } = await pilot()
    const hubId = newId()
    const first = await claim(me.ticket, restaurantId, locationId, { replace: true, hub_id: hubId })
    expect(first.status).toBe(201)
    const again = await claim(me.ticket, restaurantId, locationId, { replace: true, hub_id: hubId })
    expect(again.status).toBe(201)
    const { credential } = await again.json()
    expect((await w.request('GET', '/v1/events/last', undefined, credential)).status).toBe(200)
    expect(
      (await w.request('GET', '/v1/events/last', undefined, (await first.json()).credential))
        .status,
    ).toBe(401)
    expect((await claim(me.ticket, restaurantId, locationId, { replace: true })).status).toBe(401)
  })

  it('a location whose PC never uploaded its copy cannot be installed yet', async () => {
    const old = await w.newHub()
    const a = await account('duena@ejemplo.com', old.restaurantId)
    const me = await signedIn('duena@ejemplo.com', a.body.temporary_password)
    expect(me.restaurants[0].locations).toEqual([
      expect.objectContaining({ id: old.hub.locationId, ready: false }),
    ])
    const r = await claim(me.ticket, old.restaurantId, old.hub.locationId, { replace: true })
    expect(r.status).toBe(409)
    expect((await r.json()).error).toBe('no_copy')
    // Nor can a new location be made up: the restaurant has data.
    const fresh = await claim(me.ticket, old.restaurantId, newId(), { new_location: true })
    expect((await fresh.json()).error).toBe('not_empty')
  })

  it('an account cannot install a restaurant it does not administer', async () => {
    const { me } = await pilot()
    const other = await w.newHub()
    const r = await claim(me.ticket, other.restaurantId, other.hub.locationId, { replace: true })
    expect(r.status).toBe(403)
  })
})

describe('the location copy', () => {
  it('refuses rows of another restaurant and PINs that are not scrypt verifiers', async () => {
    const hub = await w.newHub()
    const { restaurantId, hub: h } = hub
    const foreign = copyOf(restaurantId, h.locationId)
    foreign.tables.users[0] = { ...foreign.tables.users[0], restaurant_id: newId() } as never
    const r1 = await upload(hub, foreign)
    expect(r1.status).toBe(400)
    expect((await r1.json()).message).toContain('otro restaurante')
    const hmac = copyOf(restaurantId, h.locationId)
    hmac.credentials[0] = { ...hmac.credentials[0], pin_hash: 'a'.repeat(64) } as never
    expect((await upload(hub, hmac)).status).toBe(400)
    const unknownTable = {
      ...copyOf(restaurantId, h.locationId),
      tables: { device_credentials: [] },
    }
    expect((await upload(hub, unknownTable)).status).toBe(400)
    // The same fingerprint again does nothing.
    expect((await upload(hub, copyOf(restaurantId, h.locationId))).status).toBe(204)
    expect((await upload(hub, copyOf(restaurantId, h.locationId))).status).toBe(204)
  })

  it("one restaurant's hub never reads another's copy", async () => {
    const a = await w.newHub()
    const b = await w.newHub()
    await upload(a, copyOf(a.restaurantId, a.hub.locationId))
    const r = await w.request('GET', '/v1/hubs/copy', undefined, b.credential)
    expect(r.status).toBe(404)
  })
})
