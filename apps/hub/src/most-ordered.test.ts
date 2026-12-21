import { newId } from '@pos/core'
import { HubSync } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import { describe, expect, it } from 'vitest'
import { setupServer } from './catalog-fixtures'
import { daysBefore, locationMostOrdered, MOST_ORDERED_DAYS } from './most-ordered'

// «Lo más pedido» of the location (pending from 1.3): the hub counts every device's orders of the
// last days and sends the list with the menu, so a phone that joined today shows the same.

async function setup() {
  const m = await setupServer()
  let now = m.clock()
  const hub = new HubSync(new SqliteStore(m.db, m.restaurantId), {
    restaurantId: m.restaurantId,
    timeZone: 'America/Bogota',
    businessDayStart: '06:00',
    instance: 'hub-1',
    clock: () => now,
    access: {
      verify: () => ({ ok: true, authorizedById: null, authorizationId: null }),
      recordUse: () => {},
    },
  })
  const order = (device: { deviceId: string; type: 'waiter' }, products: [string, number][]) => {
    const orderId = newId()
    const envelope = (type: string, d: unknown) => ({
      id: newId(),
      type,
      schema_version: 1,
      aggregate_type: 'order',
      aggregate_id: orderId,
      related: [],
      data: d,
      session_id: null,
      user_id: newId(),
      device_id: device.deviceId,
      authorization_id: null,
      reason: null,
      device_time: now,
      hub_estimated_time: now,
      base_sequence: 0,
    })
    const items = products.map(([name, quantity]) => {
      const p = m.product(name)
      return envelope('ItemAdded', {
        item_id: newId(),
        product_id: p.id,
        variant_id: null,
        name: p.name,
        unit_price: p.price,
        tax_type: p.tax.type,
        rate: p.tax.rate,
        quantity,
        guest: null,
        course: null,
        modifiers: [],
        notes: null,
        catalog_version: m.catalog().version,
        price_channel_id: null,
      })
    })
    const r = hub.receiveBatch({ ...device, revokedAt: null }, [
      envelope('OrderOpened', { channel: 'takeout', table_id: null, guests: 0 }),
      ...items,
    ])
    expect(r.results.every((x) => x.status === 'confirmed')).toBe(true)
  }
  const at = (iso: string) => {
    now = iso
  }
  return { ...m, order, at, now: () => now }
}

describe('«Lo más pedido» of the location', () => {
  it('counts what every device ordered, and the menu carries it', async () => {
    const m = await setup()
    const phoneA = m.pair('waiter').connection as { deviceId: string; type: 'waiter' }
    const phoneB = m.pair('waiter').connection as { deviceId: string; type: 'waiter' }
    m.order(phoneA, [['Burrata Spritz', 1]])
    m.order(phoneB, [['Tagliata di Manzo', 2]])
    m.order(phoneB, [['Burrata Spritz', 2]])
    const ids = locationMostOrdered(m.db, m.restaurantId, m.now())
    expect(ids.slice(0, 2)).toEqual([
      m.product('Burrata Spritz').id,
      m.product('Tagliata di Manzo').id,
    ])
    // A third phone that never saw those orders gets the same list with the menu.
    const fresh = m.pair('waiter')
    const r = await m.app.inject({
      method: 'GET',
      url: '/api/catalog',
      headers: { authorization: `Bearer ${fresh.token}` },
    })
    expect(r.json().mostOrdered).toEqual(ids)
  })

  it(`only the last ${MOST_ORDERED_DAYS} business days count`, async () => {
    const m = await setup()
    const phone = m.pair('waiter').connection as { deviceId: string; type: 'waiter' }
    m.at('2026-10-01T20:00:00.000Z')
    m.order(phone, [['Tagliata di Manzo', 9]])
    m.at('2026-10-20T20:00:00.000Z')
    m.order(phone, [['Burrata Spritz', 1]])
    expect(locationMostOrdered(m.db, m.restaurantId, m.now())).toEqual([
      m.product('Burrata Spritz').id,
    ])
    expect(locationMostOrdered(m.db, m.restaurantId, '2026-10-02T20:00:00.000Z')).toEqual([
      m.product('Tagliata di Manzo').id,
      m.product('Burrata Spritz').id,
    ])
  })

  it('daysBefore counts calendar days across months', () => {
    expect(daysBefore('2026-11-03', 13)).toBe('2026-10-21')
    expect(daysBefore('2026-03-01', 1)).toBe('2026-02-28')
  })
})
