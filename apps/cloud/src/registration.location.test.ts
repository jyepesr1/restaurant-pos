import { newId } from '@pos/core'
import { beforeEach, describe, expect, it } from 'vitest'
import { createWorld, type World } from './testing/world'

// One active register PC per location (pending item of 1.12, closed in 1.11c-3): the one-time code
// of task 1.10 no longer lets a revoked PC come back to a location that already has another one.

let m: World
beforeEach(async () => {
  m = await createWorld()
})

async function register(restaurantId: string, locationId: string, code?: string) {
  const c = code ?? (await m.cloud.createCode(restaurantId))?.code
  if (!c) throw new Error('no code')
  return {
    code: c,
    answer: await m.cloud.registerHub({
      code: c,
      restaurant_id: restaurantId,
      hub_id: newId(),
      location_id: locationId,
      name: 'Caja',
      instance: 'i',
    }),
  }
}

describe('a code into a location that already has an active register PC', () => {
  it('is refused and the code stays unused; once that PC is revoked, it registers', async () => {
    const restaurantId = newId()
    await m.cloud.createRestaurant({ id: restaurantId, name: 'Restaurante' })
    const location = newId()
    const first = await register(restaurantId, location)
    expect(first.answer.ok).toBe(true)
    // The old PC, revoked and replaced, comes back with a new code (and a new id).
    const back = await register(restaurantId, location)
    expect(back.answer).toEqual({ ok: false, reason: 'location_has_hub' })
    // Through the API: a 409 with what to do.
    const code = (await m.cloud.createCode(restaurantId))?.code
    const r = await m.request('POST', '/v1/hubs/register', {
      code,
      restaurant_id: restaurantId,
      hub_id: newId(),
      location_id: location,
      name: 'Caja',
      instance: 'i',
    })
    expect(r.status).toBe(409)
    expect(await r.json()).toMatchObject({ error: 'location_has_hub' })
    // Another location of the same restaurant is free.
    expect((await register(restaurantId, newId())).answer.ok).toBe(true)
    // With the first one revoked, the same code (not used up) now registers.
    const [hub] = await m.db
      .query<{ id: string }>('SELECT id FROM hubs WHERE location_id = $1', [location])
      .then((x) => x.rows)
    expect(await m.cloud.revokeHub(hub?.id as string)).toBe(true)
    expect((await register(restaurantId, location, back.code)).answer.ok).toBe(true)
  })

  it('two registrations into an empty location at once: only one gets in', async () => {
    const restaurantId = newId()
    await m.cloud.createRestaurant({ id: restaurantId, name: 'Restaurante' })
    const location = newId()
    const answers = await Promise.all([
      register(restaurantId, location),
      register(restaurantId, location),
      register(restaurantId, location),
    ])
    expect(answers.filter((a) => a.answer.ok)).toHaveLength(1)
    expect(answers.filter((a) => !a.answer.ok).map((a) => a.answer)).toEqual([
      { ok: false, reason: 'location_has_hub' },
      { ok: false, reason: 'location_has_hub' },
    ])
  })
})
