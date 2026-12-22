import { describe, expect, it } from 'vitest'
import { copyIds, copyOf, putCopy } from './testing/records'
import { createWorld, type TestHub, type World } from './testing/world'

// A register PC on 0.15 keeps sending the brand through the cloud (ADR-024): it is accepted, saved
// and sent back down, with the same permission as before.

async function seeded() {
  const m = await createWorld()
  const hub = await m.newHub()
  const ids = copyIds(hub.restaurantId, hub.hub.locationId)
  await putCopy(m, hub, copyOf(ids))
  return { m, hub, ids }
}

const edit = (m: World, hub: TestHub, data: unknown, userId: string) =>
  m.request(
    'POST',
    '/v1/hubs/edits',
    { operation: 'settings.brand', data, user_id: userId },
    hub.credential,
  )

const config = async (m: World, hub: TestHub) => {
  const r = await m.request('GET', '/v1/hubs/records?after=0', undefined, hub.credential)
  const body = (await r.json()) as {
    records: { entity: string; content: { config?: string } }[]
  }
  return JSON.parse(String(body.records.find((x) => x.entity === 'restaurants')?.content.config))
}

describe('settings.brand from a hub on 0.15', () => {
  it('is accepted and comes down in the configuration, keeping the rest', async () => {
    const { m, hub, ids } = await seeded()
    const r = await edit(m, hub, { brand: 'la-spritzzeria' }, ids.admin)
    expect(r.status).toBe(200)
    expect(await config(m, hub)).toMatchObject({ suggested_tip: 1000, brand: 'la-spritzzeria' })
    // Sent twice (the answer was lost): the same.
    expect((await edit(m, hub, { brand: 'la-spritzzeria' }, ids.admin)).status).toBe(200)
    expect(await config(m, hub)).toMatchObject({ suggested_tip: 1000, brand: 'la-spritzzeria' })
  })

  it('a value outside the two it knows is refused and changes nothing', async () => {
    const { m, hub, ids } = await seeded()
    const r = await edit(m, hub, { brand: 'another' }, ids.admin)
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(r.status).toBeLessThan(500)
    expect(await config(m, hub)).toEqual({ suggested_tip: 1000 })
  })
})
