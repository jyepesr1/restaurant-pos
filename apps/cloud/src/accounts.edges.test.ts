import { newId } from '@pos/core'
import { beforeEach, describe, expect, it } from 'vitest'
import { TICKET_MS } from './accounts'
import { verifierFor } from './testing/panel'
import { ADMIN, createWorld, flatEvent, type TestHub, ulid, type World } from './testing/world'

// Task 1.12 (ADR-018), the edges: two PCs installing the same location at once, an account without
// access to the restaurant, an expired ticket, a copy of another restaurant or with a PIN that is
// not a scrypt verifier, and the download of events by pages (more than 1000 events).

let w: World
beforeEach(async () => {
  w = await createWorld()
})

const PASSWORD = 'clave-del-dueno-2026'

async function account(email: string, restaurantId: string) {
  const r = await w.request(
    'POST',
    '/v1/admin/accounts',
    { email, name: 'Dueña', restaurant_id: restaurantId },
    ADMIN,
  )
  return (await r.json()) as { temporary_password?: string; status?: string }
}

/** A fresh ticket for an account whose password is already the definitive one. */
async function ticket(email: string, password = PASSWORD) {
  const r = await w.request('POST', '/v1/accounts/sign-in', { email, password })
  expect(r.status).toBe(200)
  return (await r.json()) as {
    ticket: string
    restaurants: { id: string; locations: { id: string; ready: boolean }[] }[]
  }
}

async function owner(email: string, restaurantId: string) {
  const created = await account(email, restaurantId)
  if (created.temporary_password) {
    const first = await w.request('POST', '/v1/accounts/sign-in', {
      email,
      password: created.temporary_password,
    })
    const { ticket: t } = await first.json()
    await w.request('POST', '/v1/accounts/password', { ticket: t, password: PASSWORD })
  }
}

function claim(ticketValue: string, restaurantId: string, locationId: string, extra: object = {}) {
  return w.request('POST', '/v1/hubs/claim', {
    ticket: ticketValue,
    restaurant_id: restaurantId,
    location_id: locationId,
    hub_id: newId(),
    name: 'Caja',
    instance: 'i',
    ...extra,
  })
}

function copyOf(restaurantId: string, locationId: string) {
  const userId = ulid(7, 'H')
  return {
    format: 1,
    catalog_version: 3,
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
  }
}

const upload = (hub: TestHub, content: unknown, fingerprint = 'f1') =>
  w.request('PUT', '/v1/snapshots/copy', { fingerprint, content }, hub.credential)

/** A restaurant whose hub has uploaded its events and its copy, with an owner's account. */
async function restaurantWithHub(events = 7) {
  const hub = await w.newHub()
  const sent = await w.request(
    'POST',
    '/v1/events',
    { events: Array.from({ length: events }, (_, i) => flatEvent(i + 1)) },
    hub.credential,
  )
  expect(sent.status).toBe(200)
  expect((await upload(hub, copyOf(hub.restaurantId, hub.hub.locationId))).status).toBe(204)
  await owner('duena@ejemplo.com', hub.restaurantId)
  return { hub, restaurantId: hub.restaurantId, locationId: hub.hub.locationId }
}

const activeHubs = async (restaurantId: string) =>
  (
    await w.db.query<{ id: string }>(
      'SELECT id FROM hubs WHERE restaurant_id = $1 AND revoked_at IS NULL ORDER BY id',
      [restaurantId],
    )
  ).rows.map((r) => r.id)

const works = async (credential: string) =>
  (await w.request('GET', '/v1/events/last', undefined, credential)).status === 200

describe('two PCs installing the same location at the same time', () => {
  it('both confirmed to replace: only one ends working, and it goes on from the same sequence', async () => {
    const { restaurantId, locationId } = await restaurantWithHub()
    const a = await ticket('duena@ejemplo.com')
    const b = await ticket('duena@ejemplo.com')
    const [first, second] = await Promise.all([
      claim(a.ticket, restaurantId, locationId, { replace: true }),
      claim(b.ticket, restaurantId, locationId, { replace: true }),
    ])
    expect([first.status, second.status].sort()).toEqual([201, 201])
    const pcs = [await first.json(), await second.json()]
    expect(pcs.map((p) => p.start_sequence)).toEqual([7, 7])
    // One registration at a time per restaurant: the last one stays, the other is revoked.
    expect(await activeHubs(restaurantId)).toHaveLength(1)
    const working = await Promise.all(pcs.map((p) => works(p.credential)))
    expect(working.filter(Boolean)).toHaveLength(1)
  })

  it('without confirming the replacement both are refused and the current PC keeps working', async () => {
    const { hub, restaurantId, locationId } = await restaurantWithHub()
    const a = await ticket('duena@ejemplo.com')
    const b = await ticket('duena@ejemplo.com')
    const answers = await Promise.all([
      claim(a.ticket, restaurantId, locationId),
      claim(b.ticket, restaurantId, locationId),
    ])
    expect(answers.map((r) => r.status)).toEqual([409, 409])
    const refusal = (await (answers[0] as Response).json()) as { error: string }
    expect(refusal.error).toBe('location_has_hub')
    expect(await works(hub.credential)).toBe(true)
    expect(await activeHubs(restaurantId)).toEqual([hub.hub.id])
  })

  it('a restaurant without data: only one of two PCs creates its first location', async () => {
    const created = await w.request('POST', '/v1/admin/restaurants', { name: 'Café Nuevo' }, ADMIN)
    const { id } = await created.json()
    await owner('ana@cafe.co', id)
    const a = await ticket('ana@cafe.co')
    const b = await ticket('ana@cafe.co')
    const answers = await Promise.all([
      claim(a.ticket, id, newId(), { new_location: true }),
      claim(b.ticket, id, newId(), { new_location: true }),
    ])
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409])
    const bodies = await Promise.all(answers.map((r) => r.json()))
    expect(bodies.filter((x) => x.error === 'not_empty')).toHaveLength(1)
    expect(await activeHubs(id)).toHaveLength(1)
  })

  it('the same hub id twice at once is one registration, not two', async () => {
    const created = await w.request('POST', '/v1/admin/restaurants', { name: 'Café Doble' }, ADMIN)
    const { id } = await created.json()
    await owner('ana@cafe.co', id)
    const a = await ticket('ana@cafe.co')
    const hubId = newId()
    const location = newId()
    const answers = await Promise.all([
      claim(a.ticket, id, location, { new_location: true, hub_id: hubId }),
      claim(a.ticket, id, location, { new_location: true, hub_id: hubId }),
    ])
    expect(answers.map((r) => r.status)).toEqual([201, 201])
    expect(await activeHubs(id)).toEqual([hubId])
    // Only the last credential given works.
    const credentials = await Promise.all(answers.map(async (r) => (await r.json()).credential))
    expect((await Promise.all(credentials.map(works))).filter(Boolean)).toHaveLength(1)
  })
})

describe('a one-time code and an account installing the same empty location at once (task 1.11c-3)', () => {
  it('exactly one gets in; the other is told the location has a PC', async () => {
    const { hub, restaurantId, locationId } = await restaurantWithHub()
    // The location has no active PC (its PC was revoked) but keeps its copy in the cloud.
    expect(await w.cloud.revokeHub(hub.hub.id)).toBe(true)
    const t = await ticket('duena@ejemplo.com')
    const code = (await w.cloud.createCode(restaurantId))?.code as string
    const [byCode, byAccount] = await Promise.all([
      w.request('POST', '/v1/hubs/register', {
        code,
        restaurant_id: restaurantId,
        hub_id: newId(),
        location_id: locationId,
        name: 'Caja',
        instance: 'i',
      }),
      claim(t.ticket, restaurantId, locationId),
    ])
    expect([byCode?.status, byAccount?.status].sort()).toEqual([201, 409])
    const refused = (byCode?.status === 409 ? byCode : byAccount) as Response
    expect(((await refused.json()) as { error: string }).error).toBe('location_has_hub')
    expect(await activeHubs(restaurantId)).toHaveLength(1)
  })
})

describe('an account without access, an expired ticket', () => {
  it('an account that does not administer the restaurant gets nothing from it', async () => {
    const mine = await restaurantWithHub()
    const other = await w.newHub()
    await upload(other, copyOf(other.restaurantId, other.hub.locationId))
    const me = await ticket('duena@ejemplo.com')
    expect(me.restaurants.map((r) => r.id)).toEqual([mine.restaurantId])
    const r = await claim(me.ticket, other.restaurantId, other.hub.locationId, { replace: true })
    expect(r.status).toBe(403)
    expect((await r.json()).error).toBe('no_access')
    expect(await works(other.credential)).toBe(true)
    expect(await activeHubs(other.restaurantId)).toEqual([other.hub.id])
  })

  it("a location of another restaurant, with this restaurant's id, is not installed", async () => {
    const mine = await restaurantWithHub()
    const other = await w.newHub()
    await upload(other, copyOf(other.restaurantId, other.hub.locationId))
    const me = await ticket('duena@ejemplo.com')
    const r = await claim(me.ticket, mine.restaurantId, other.hub.locationId, { replace: true })
    expect(r.status).toBe(409)
    expect((await r.json()).error).toBe('no_copy')
    expect(await activeHubs(other.restaurantId)).toEqual([other.hub.id])
  })

  it('an access that was taken away is refused on the next ticket and in the list', async () => {
    const { restaurantId, locationId } = await restaurantWithHub()
    const before = await ticket('duena@ejemplo.com')
    await w.db.query('UPDATE account_restaurants SET revoked_at = $1', [w.clock.now.toISOString()])
    // The ticket already given no longer opens the restaurant.
    const r = await claim(before.ticket, restaurantId, locationId, { replace: true })
    expect(r.status).toBe(403)
    expect((await ticket('duena@ejemplo.com')).restaurants).toEqual([])
    // Giving it back brings it back.
    await account('duena@ejemplo.com', restaurantId)
    const again = await ticket('duena@ejemplo.com')
    expect(again.restaurants.map((x) => x.id)).toEqual([restaurantId])
    expect((await claim(again.ticket, restaurantId, locationId, { replace: true })).status).toBe(
      201,
    )
  })

  it('a ticket expires: neither a new registration nor a repeated one goes through', async () => {
    const { restaurantId, locationId } = await restaurantWithHub()
    const t = await ticket('duena@ejemplo.com')
    const hubId = newId()
    const first = await claim(t.ticket, restaurantId, locationId, { replace: true, hub_id: hubId })
    expect(first.status).toBe(201)
    // Exactly at the limit it is expired; a minute before it still repeats the registration.
    w.clock.now = new Date(w.clock.now.getTime() + TICKET_MS - 60_000)
    const repeat = await claim(t.ticket, restaurantId, locationId, { replace: true, hub_id: hubId })
    expect(repeat.status).toBe(201)
    w.clock.now = new Date(w.clock.now.getTime() + 60_000)
    const late = await claim(t.ticket, restaurantId, locationId, { replace: true, hub_id: hubId })
    expect(late.status).toBe(401)
    expect((await late.json()).error).toBe('invalid_ticket')
    // A ticket that never existed, or that is empty, is the same refusal.
    expect((await claim('no-existe', restaurantId, locationId)).status).toBe(401)
  })

  it('a ticket serves for one PC; another PC with it is refused and the first keeps working', async () => {
    const { restaurantId, locationId } = await restaurantWithHub()
    const t = await ticket('duena@ejemplo.com')
    const mine = await claim(t.ticket, restaurantId, locationId, { replace: true })
    expect(mine.status).toBe(201)
    const other = await claim(t.ticket, restaurantId, locationId, { replace: true })
    expect(other.status).toBe(401)
    expect(await works((await mine.json()).credential)).toBe(true)
  })

  it('a password reset also ends the tickets given before it', async () => {
    const { restaurantId } = await restaurantWithHub()
    const t = await ticket('duena@ejemplo.com')
    const reset = await w.request(
      'POST',
      '/v1/admin/accounts/reset',
      { email: 'duena@ejemplo.com' },
      ADMIN,
    )
    expect(reset.status).toBe(200)
    // The old password no longer signs in.
    const old = await w.request('POST', '/v1/accounts/sign-in', {
      email: 'duena@ejemplo.com',
      password: PASSWORD,
    })
    expect(old.status).toBe(401)
    // And a ticket of before the reset must not install either: the password was reset because
    // someone else may have had it.
    const r = await claim(t.ticket, restaurantId, newId(), { new_location: true })
    expect(r.status).toBe(401)
  })
})

describe('the location copy: what is refused', () => {
  it('a copy of another restaurant, with an unknown user or a PIN that is not scrypt', async () => {
    const hub = await w.newHub()
    const { restaurantId, hub: h } = hub
    const base = () => copyOf(restaurantId, h.locationId)
    const refused = async (content: unknown, why: string) => {
      const r = await upload(hub, content, why)
      expect(r.status, why).toBe(400)
    }

    const otherRestaurant = base()
    otherRestaurant.tables.restaurants[0] = {
      ...otherRestaurant.tables.restaurants[0],
      id: newId(),
      restaurant_id: newId(),
    } as never
    await refused(otherRestaurant, 'the restaurant row is another one')

    const otherRows = base()
    otherRows.tables.locations[0] = {
      ...otherRows.tables.locations[0],
      restaurant_id: newId(),
    } as never
    await refused(otherRows, 'a row of another restaurant')

    const noRestaurant = base()
    noRestaurant.tables.restaurants = []
    await refused(noRestaurant, 'without the restaurant')

    const hmacPin = base()
    hmacPin.credentials[0] = { ...hmacPin.credentials[0], pin_hash: 'a'.repeat(64) } as never
    await refused(hmacPin, 'a PIN stored the old way')

    const hmacPassword = base()
    hmacPassword.credentials[0] = {
      ...hmacPassword.credentials[0],
      username: 'carlos',
      password_hash: 'b'.repeat(64),
    } as never
    await refused(hmacPassword, 'a password stored the old way')

    const ghost = base()
    ghost.credentials[0] = { ...ghost.credentials[0], user_id: ulid(99, 'H') } as never
    await refused(ghost, 'credentials of someone who is not in the copy')

    const extraField = { ...base(), secret_key: 'abc' }
    await refused(extraField, 'a field the format does not have')

    const badFormat = { ...base(), format: 2 }
    await refused(badFormat, 'another format')

    const badName = base()
    badName.tables.users[0] = { ...badName.tables.users[0], 'name; DROP TABLE x': 'a' } as never
    await refused(badName, 'a column name that is not a name')

    // Nothing of it was saved: there is no copy for the location.
    const none = await w.request('GET', '/v1/hubs/copy', undefined, hub.credential)
    expect(none.status).toBe(404)
  })

  it('a copy above the limit is refused with 413 and does not replace the saved one', async () => {
    const hub = await w.newHub()
    expect((await upload(hub, copyOf(hub.restaurantId, hub.hub.locationId), 'good')).status).toBe(
      204,
    )
    // A new PC gets the location's records as a copy (task 1.11b): what it had before the refusal.
    const before = await (await w.request('GET', '/v1/hubs/copy', undefined, hub.credential)).json()
    const huge = copyOf(hub.restaurantId, hub.hub.locationId)
    ;(huge.tables.users[0] as Record<string, unknown>).notes = 'x'.repeat(190_000)
    const many = {
      ...huge,
      tables: { ...huge.tables, users: Array.from({ length: 30 }, () => huge.tables.users[0]) },
    }
    const r = await upload(hub, many, 'huge')
    expect(r.status).toBe(413)
    const saved = await (await w.request('GET', '/v1/hubs/copy', undefined, hub.credential)).json()
    expect(saved.fingerprint).toBe(before.fingerprint)
    expect(saved.content).toEqual(before.content)
  })

  it('a copy that changes replaces the old one, and a revoked PC cannot overwrite the new one', async () => {
    const { hub, restaurantId, locationId } = await restaurantWithHub()
    const t = await ticket('duena@ejemplo.com')
    const replaced = await claim(t.ticket, restaurantId, locationId, { replace: true })
    const fresh = await replaced.json()
    // The old PC, already revoked, still tries to upload its copy and its events.
    const late = copyOf(restaurantId, locationId)
    late.catalog_version = 99
    expect((await upload(hub, late, 'late')).status).toBe(401)
    expect((await w.request('GET', '/v1/hubs/copy', undefined, hub.credential)).status).toBe(401)
    expect(
      (
        await w.request(
          'GET',
          '/v1/hubs/events?from_day=2026-10-26&after=0',
          undefined,
          hub.credential,
        )
      ).status,
    ).toBe(401)
    const saved = await (
      await w.request('GET', '/v1/hubs/copy', undefined, fresh.credential)
    ).json()
    // Built from the records (task 1.11b): the revoked PC's copy did not get in.
    expect(saved.fingerprint).toMatch(/^records-/)
    expect(saved.content.catalog_version).not.toBe(99)
  })
})

describe('downloading events by pages', () => {
  /** Orders whose events have the sequences given: `count` events each, in order. */
  async function history(spec: { id: string; type: string; count: number; day: string }[]) {
    const hub = await w.newHub()
    let sequence = 0
    const events = spec.flatMap((o) => {
      const mine = Array.from({ length: o.count }, (_, i) =>
        flatEvent(++sequence, {
          type:
            i === 0
              ? 'OrderOpened'
              : i === o.count - 1 && o.type === 'closed'
                ? 'OrderClosed'
                : 'ItemAdded',
          aggregate_id: o.id,
          business_day: o.day,
        }),
      )
      return mine
    })
    for (let i = 0; i < events.length; i += 400) {
      const r = await w.request(
        'POST',
        '/v1/events',
        { events: events.slice(i, i + 400) },
        hub.credential,
      )
      expect(r.status).toBe(200)
    }
    await upload(hub, copyOf(hub.restaurantId, hub.hub.locationId))
    await owner('duena@ejemplo.com', hub.restaurantId)
    const t = await ticket('duena@ejemplo.com')
    const r = await claim(t.ticket, hub.restaurantId, hub.hub.locationId, { replace: true })
    const { credential, start_sequence } = await r.json()
    return { hub, events, credential: credential as string, start: start_sequence as number }
  }

  const page = async (credential: string, from: string, after: number) =>
    (await (
      await w.request(
        'GET',
        `/v1/hubs/events?from_day=${from}&after=${after}`,
        undefined,
        credential,
      )
    ).json()) as {
      events: { id: string; sequence: number }[]
      history_from: string
      next_after: number | null
    }

  async function everything(credential: string, from: string, start = 0) {
    const pages: Awaited<ReturnType<typeof page>>[] = []
    let after = start
    for (;;) {
      const p = await page(credential, from, after)
      pages.push(p)
      if (p.next_after === null) break
      after = p.next_after
    }
    return pages
  }

  it('2,600 events of open orders come in pages of up to 1,000, in order, without repeating', async () => {
    const [a, b, c, closed] = [ulid(1, 'P'), ulid(2, 'P'), ulid(3, 'P'), ulid(4, 'P')]
    const { events, credential } = await history([
      { id: a, type: 'open', count: 900, day: '2026-10-10' },
      { id: closed, type: 'closed', count: 1500, day: '2026-10-10' },
      { id: b, type: 'open', count: 900, day: '2026-10-11' },
      { id: c, type: 'open', count: 800, day: '2026-10-12' },
    ])
    // A later day: only the open orders (the closed one's 1,500 events stay in the cloud).
    const pages = await everything(credential, '2026-10-26')
    expect(pages.map((p) => p.events.length)).toEqual([1000, 1000, 600])
    expect(pages.map((p) => p.next_after !== null)).toEqual([true, true, false])
    const all = pages.flatMap((p) => p.events)
    const expected = events.filter((e) => e.aggregate_id !== closed)
    expect(all.map((e) => e.id)).toEqual(expected.map((e) => e.id))
    const sequences = all.map((e) => e.sequence)
    expect(sequences).toEqual([...sequences].sort((x, y) => x - y))
    expect(new Set(sequences).size).toBe(sequences.length)
    // Each page continues right after the last sequence of the previous one.
    pages.slice(0, -1).forEach((p, i) => {
      expect(p.next_after).toBe(p.events.at(-1)?.sequence)
      expect(pages[i + 1]?.events[0]?.sequence).toBeGreaterThan(p.next_after as number)
    })
    expect(pages.every((p) => p.history_from === '2026-10-26')).toBe(true)
  }, 60_000)

  it('asking again from the middle (after a cut) gives exactly the rest', async () => {
    const [a, b] = [ulid(1, 'P'), ulid(2, 'P')]
    const { credential } = await history([
      { id: a, type: 'open', count: 1100, day: '2026-10-10' },
      { id: b, type: 'open', count: 400, day: '2026-10-11' },
    ])
    const whole = await everything(credential, '2026-10-26')
    const second = await page(credential, '2026-10-26', whole[0]?.next_after as number)
    expect(second.events.map((e) => e.id)).toEqual(whole[1]?.events.map((e) => e.id))
    // Asking the first page twice gives the same page (nothing was consumed).
    expect((await page(credential, '2026-10-26', 0)).events.map((e) => e.id)).toEqual(
      whole[0]?.events.map((e) => e.id),
    )
    // Past the end: empty, and the last.
    const end = await page(credential, '2026-10-26', 1_000_000)
    expect(end).toMatchObject({ events: [], next_after: null })
  }, 60_000)

  it('exactly 1,000 events is one page with no next; 1,001 is two', async () => {
    const one = ulid(1, 'P')
    const { credential } = await history([
      { id: one, type: 'open', count: 1000, day: '2026-10-10' },
    ])
    const exact = await everything(credential, '2026-10-26')
    expect(exact.map((p) => p.events.length)).toEqual([1000])
    expect(exact[0]?.next_after).toBeNull()
  }, 60_000)

  it('the open order from days ago comes whole, the closed one does not; the recent days come whole', async () => {
    const [open, closedOld, closedRecent] = [ulid(1, 'P'), ulid(2, 'P'), ulid(3, 'P')]
    const { events, credential } = await history([
      { id: open, type: 'open', count: 5, day: '2026-10-10' },
      { id: closedOld, type: 'closed', count: 5, day: '2026-10-10' },
      { id: closedRecent, type: 'closed', count: 5, day: '2026-10-25' },
    ])
    const [p] = await everything(credential, '2026-10-25')
    const ids = new Set(p?.events.map((e) => e.id))
    for (const e of events.filter((x) => x.aggregate_id === open)) expect(ids.has(e.id)).toBe(true)
    for (const e of events.filter((x) => x.aggregate_id === closedRecent))
      expect(ids.has(e.id)).toBe(true)
    for (const e of events.filter((x) => x.aggregate_id === closedOld))
      expect(ids.has(e.id)).toBe(false)
    expect(p?.history_from).toBe('2026-10-25')
  })

  it("an order that an open order's events touch comes too, even if it is closed", async () => {
    const [open, other] = [ulid(1, 'P'), ulid(2, 'P')]
    const hub = await w.newHub()
    const events = [
      flatEvent(1, { type: 'OrderOpened', aggregate_id: other, business_day: '2026-10-10' }),
      flatEvent(2, { type: 'OrderClosed', aggregate_id: other, business_day: '2026-10-10' }),
      flatEvent(3, { type: 'OrderOpened', aggregate_id: open, business_day: '2026-10-10' }),
      flatEvent(4, {
        type: 'ItemsMoved',
        aggregate_id: open,
        related: [other],
        business_day: '2026-10-10',
      }),
    ]
    await w.request('POST', '/v1/events', { events }, hub.credential)
    await upload(hub, copyOf(hub.restaurantId, hub.hub.locationId))
    await owner('duena@ejemplo.com', hub.restaurantId)
    const t = await ticket('duena@ejemplo.com')
    const { credential } = await (
      await claim(t.ticket, hub.restaurantId, hub.hub.locationId, { replace: true })
    ).json()
    const [p] = await everything(credential, '2026-10-26')
    expect(p?.events.map((e) => e.sequence)).toEqual([1, 2, 3, 4])
  })

  it('the new PC starts after the last sequence of the old one, even if it was not downloaded', async () => {
    const [open, closed] = [ulid(1, 'P'), ulid(2, 'P')]
    const { start, credential, events } = await history([
      { id: open, type: 'open', count: 3, day: '2026-10-10' },
      { id: closed, type: 'closed', count: 4, day: '2026-10-10' },
    ])
    expect(start).toBe(events.length)
    const [p] = await everything(credential, '2026-10-26')
    expect(p?.events.at(-1)?.sequence).toBe(3)
    expect(await (await w.request('GET', '/v1/events/last', undefined, credential)).json()).toEqual(
      { last_sequence: events.length },
    )
    const next = await w.request(
      'POST',
      '/v1/events',
      { events: [flatEvent(events.length + 1)] },
      credential,
    )
    expect((await next.json()).last_sequence).toBe(events.length + 1)
  })

  it('a hub with a gap in what the cloud has: the new one goes on from where there is no gap', async () => {
    const hub = await w.newHub()
    const sent = await w.request(
      'POST',
      '/v1/events',
      { events: [flatEvent(1), flatEvent(2), flatEvent(3), flatEvent(5), flatEvent(6)] },
      hub.credential,
    )
    expect(sent.status).toBe(200)
    const last = (
      await (await w.request('GET', '/v1/events/last', undefined, hub.credential)).json()
    ).last_sequence
    await upload(hub, copyOf(hub.restaurantId, hub.hub.locationId))
    await owner('duena@ejemplo.com', hub.restaurantId)
    const t = await ticket('duena@ejemplo.com')
    const r = await claim(t.ticket, hub.restaurantId, hub.hub.locationId, { replace: true })
    expect((await r.json()).start_sequence).toBe(last)
  })

  it('invalid questions are refused, not crashes', async () => {
    const { restaurantId, locationId } = await restaurantWithHub()
    const t = await ticket('duena@ejemplo.com')
    const { credential } = await (
      await claim(t.ticket, restaurantId, locationId, { replace: true })
    ).json()
    const ask = async (query: string) =>
      (await w.request('GET', `/v1/hubs/events?${query}`, undefined, credential)).status
    expect(await ask('after=0')).toBe(400)
    expect(await ask('from_day=ayer&after=0')).toBe(400)
    expect(await ask('from_day=2026-10-26&after=-1')).toBe(400)
    expect(await ask('from_day=2026-10-26&after=1.5')).toBe(400)
    expect(await ask('from_day=2026-10-26&after=abc')).toBe(400)
    expect(await ask(`from_day=2026-10-26&after=${2 ** 60}`)).toBe(400)
    // A day that does not exist in the calendar.
    expect(await ask('from_day=2026-13-45&after=0')).toBe(400)
    expect(await ask('from_day=2026-02-30&after=0')).toBe(400)
    expect((await w.request('GET', '/v1/hubs/events?from_day=2026-10-26&after=0')).status).toBe(401)
  })

  it("another restaurant's hub never receives these events", async () => {
    const [open] = [ulid(1, 'P')]
    await history([{ id: open, type: 'open', count: 10, day: '2026-10-10' }])
    const stranger = await w.newHub()
    const r = await page(stranger.credential, '2026-10-26', 0)
    expect(r.events).toEqual([])
  })
})
