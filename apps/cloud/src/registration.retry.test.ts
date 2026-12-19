import { newId } from '@pos/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handle } from './api'
import { roomOf, SESSION_ENDED } from './live-protocol'
import { panelRequest } from './testing/panel'
import { type Rooms, realRooms } from './testing/rooms'
import { person, publish, signInAs } from './testing/session'
import { ADMIN, createWorld, secondActiveHub, type TestHub, type World } from './testing/world'

// One active register PC per location (task 1.11c-3), the edges: the same PC repeating its
// registration after losing the answer, a revoked PC coming back, and revoking one of two PCs
// (data from before the rule) not closing the panel's sockets.

let m: World
let rooms: Rooms
beforeEach(async () => {
  rooms = realRooms()
  m = await createWorld()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup() {
  const restaurantId = newId()
  await m.cloud.createRestaurant({ id: restaurantId, name: 'Restaurante' })
  return { restaurantId, locationId: newId() }
}

const data = (restaurantId: string, locationId: string, hubId = newId()) => ({
  restaurant_id: restaurantId,
  hub_id: hubId,
  location_id: locationId,
  name: 'Caja',
  instance: 'i',
})

const works = async (credential: string) =>
  (await m.request('GET', '/v1/events/last', undefined, credential)).status === 200

describe('the same PC repeating its registration', () => {
  it('after losing the answer, the same code and id work again, even with other PCs coming', async () => {
    const { restaurantId, locationId } = await setup()
    const code = (await m.cloud.createCode(restaurantId))?.code as string
    const hubId = newId()
    const first = await m.cloud.registerHub({ code, ...data(restaurantId, locationId, hubId) })
    if (!first.ok) throw new Error(first.reason)
    // Another PC tries the same location with a new code: refused.
    const other = (await m.cloud.createCode(restaurantId))?.code as string
    expect(await m.cloud.registerHub({ code: other, ...data(restaurantId, locationId) })).toEqual({
      ok: false,
      reason: 'location_has_hub',
    })
    // The first one repeats: still in, with a new credential; the lost one stops working.
    const again = await m.cloud.registerHub({ code, ...data(restaurantId, locationId, hubId) })
    if (!again.ok) throw new Error(again.reason)
    expect(again.credential).not.toBe(first.credential)
    expect(await works(again.credential)).toBe(true)
    expect(await works(first.credential)).toBe(false)
    // And through the API it is a 201, not a 409.
    const viaApi = await m.request('POST', '/v1/hubs/register', {
      code,
      ...data(restaurantId, locationId, hubId),
    })
    expect(viaApi.status).toBe(201)
  })

  it('repeating with the same code but another location is not a way into a taken location', async () => {
    const { restaurantId, locationId } = await setup()
    const code = (await m.cloud.createCode(restaurantId))?.code as string
    const hubId = newId()
    expect((await m.cloud.registerHub({ code, ...data(restaurantId, locationId, hubId) })).ok).toBe(
      true,
    )
    // A different PC with the used code: invalid, whatever the location.
    const stolen = await m.cloud.registerHub({ code, ...data(restaurantId, newId()) })
    expect(stolen).toEqual({ ok: false, reason: 'invalid_code' })
  })

  it('the same PC with another code is refused as already registered and the code stays unused', async () => {
    const { restaurantId, locationId } = await setup()
    const hubId = newId()
    const a = (await m.cloud.createCode(restaurantId))?.code as string
    expect(
      (await m.cloud.registerHub({ code: a, ...data(restaurantId, locationId, hubId) })).ok,
    ).toBe(true)
    const b = (await m.cloud.createCode(restaurantId))?.code as string
    expect(
      await m.cloud.registerHub({ code: b, ...data(restaurantId, locationId, hubId) }),
    ).toEqual({ ok: false, reason: 'hub_already_registered' })
    const unused = await m.owner.query(
      'SELECT 1 FROM registration_codes WHERE restaurant_id = $1 AND used_at IS NULL',
      [restaurantId],
    )
    expect(unused).toHaveLength(1)
  })
})

describe('a revoked PC coming back', () => {
  it('with its own id it is not revived, with a new id and code it joins an empty location', async () => {
    const { restaurantId, locationId } = await setup()
    const code = (await m.cloud.createCode(restaurantId))?.code as string
    const hubId = newId()
    const first = await m.cloud.registerHub({ code, ...data(restaurantId, locationId, hubId) })
    if (!first.ok) throw new Error(first.reason)
    expect(await m.cloud.revokeHub(hubId)).toBe(true)
    // Its old code and id: no.
    expect(await m.cloud.registerHub({ code, ...data(restaurantId, locationId, hubId) })).toEqual({
      ok: false,
      reason: 'invalid_code',
    })
    // A new code with the old id: the id exists.
    const fresh = (await m.cloud.createCode(restaurantId))?.code as string
    expect(
      await m.cloud.registerHub({ code: fresh, ...data(restaurantId, locationId, hubId) }),
    ).toEqual({ ok: false, reason: 'hub_already_registered' })
    // A new id with the new code: the location has no active PC, so it joins.
    const back = await m.cloud.registerHub({ code: fresh, ...data(restaurantId, locationId) })
    expect(back.ok).toBe(true)
    expect(await works(first.credential)).toBe(false)
  })

  it('the revoked PC (new id) is refused while the location has another active one, and the code survives', async () => {
    const { restaurantId, locationId } = await setup()
    const code = (await m.cloud.createCode(restaurantId))?.code as string
    const a = newId()
    expect((await m.cloud.registerHub({ code, ...data(restaurantId, locationId, a) })).ok).toBe(
      true,
    )
    expect(await m.cloud.revokeHub(a)).toBe(true)
    const replacement = (await m.cloud.createCode(restaurantId))?.code as string
    expect(
      (await m.cloud.registerHub({ code: replacement, ...data(restaurantId, locationId) })).ok,
    ).toBe(true)
    const late = (await m.cloud.createCode(restaurantId))?.code as string
    const answer = await m.request('POST', '/v1/hubs/register', {
      code: late,
      ...data(restaurantId, locationId),
    })
    expect(answer.status).toBe(409)
    expect(((await answer.json()) as { error: string }).error).toBe('location_has_hub')
    const unused = await m.owner.query(
      'SELECT 1 FROM registration_codes WHERE restaurant_id = $1 AND used_at IS NULL',
      [restaurantId],
    )
    expect(unused).toHaveLength(1)
  })

  it('a code from another restaurant is refused before the location rule is looked at', async () => {
    const one = await setup()
    const two = await setup()
    const mine = (await m.cloud.createCode(one.restaurantId))?.code as string
    expect(
      (await m.cloud.registerHub({ code: mine, ...data(one.restaurantId, one.locationId) })).ok,
    ).toBe(true)
    const theirs = (await m.cloud.createCode(two.restaurantId))?.code as string
    expect(
      await m.cloud.registerHub({ code: theirs, ...data(one.restaurantId, one.locationId) }),
    ).toEqual({ ok: false, reason: 'other_restaurant' })
  })
})

describe('revoking with the panel open', () => {
  const room = (h: TestHub) => roomOf(h.restaurantId, h.hub.locationId)
  const WS = {
    upgrade: 'websocket',
    connection: 'Upgrade',
    'sec-websocket-key': 'dGhlIHNhbXBsZQ==',
  }
  const revoke = (id: string, authorization = `Bearer ${ADMIN}`) =>
    handle(
      new Request('https://cloud.faro.test/v1/admin/hubs/revoke', {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ hub_id: id }),
      }),
      { sql: m.sql, clock: () => m.clock.now, adminToken: ADMIN, ...rooms.environment },
    )

  it('revoking one of two PCs of the location leaves the sockets open', async () => {
    const hub = await m.newHub()
    const second = await secondActiveHub(m, hub)
    const owner = person(['remote_access'])
    await publish(m, hub, [owner])
    const cookie = await signInAs(m, hub, owner)
    expect(
      (await panelRequest(m, 'GET', '/v1/panel/live', { cookie, headers: WS }, rooms.environment))
        .status,
    ).toBe(101)
    const [socket] = rooms.sockets(room(hub))
    expect((await revoke(hub.hub.id)).status).toBe(204)
    await rooms.settle()
    expect(socket?.closed).toBeFalsy()
    // The last one closes it.
    expect((await revoke(second.hub.id)).status).toBe(204)
    await rooms.settle()
    expect(socket?.closed?.code).toBe(SESSION_ENDED)
  })

  it('a socket of another location is not closed, and a revocation without the token or twice does nothing', async () => {
    const hub = await m.newHub()
    const elsewhere = await m.newHub()
    const owner = person(['remote_access'])
    const stranger = person(['remote_access'])
    await publish(m, hub, [owner])
    await publish(m, elsewhere, [stranger])
    for (const [h, user] of [
      [hub, owner],
      [elsewhere, stranger],
    ] as const) {
      const cookie = await signInAs(m, h, user)
      await panelRequest(m, 'GET', '/v1/panel/live', { cookie, headers: WS }, rooms.environment)
    }
    const [mine] = rooms.sockets(room(hub))
    const [theirs] = rooms.sockets(room(elsewhere))
    expect((await revoke(hub.hub.id, 'Bearer otro')).status).toBe(401)
    await rooms.settle()
    expect(mine?.closed).toBeFalsy()
    expect((await revoke(hub.hub.id)).status).toBe(204)
    expect((await revoke(hub.hub.id)).status).toBe(404)
    await rooms.settle()
    expect(mine?.closed?.code).toBe(SESSION_ENDED)
    expect(theirs?.closed).toBeFalsy()
  })
})
