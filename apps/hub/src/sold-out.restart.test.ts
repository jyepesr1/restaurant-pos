import { newId } from '@pos/core'
import { HubSync } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import { describe, expect, it } from 'vitest'
import { item, OPEN_ORDER, setupHub } from './access/hub-setup'

// The hub's own memory of what is sold out (`soldOut`, closing of phase 1): rebuilt from the events
// when the hub starts, so an item added after a restart is still flagged; and an event with
// several things to review stores one conflict of each type.

const FOR_PRODUCT = (product: string) => ({
  aggregate_type: 'product' as const,
  aggregate_id: product,
})

function restarted(m: ReturnType<typeof setupHub>) {
  return new HubSync(new SqliteStore(m.db, m.restaurantId), {
    restaurantId: m.restaurantId,
    timeZone: 'America/Bogota',
    businessDayStart: '06:00',
    instance: 'hub-1',
    clock: m.clock,
    access: m.access,
  })
}

describe('sold out after a hub restart', () => {
  it('a product sold out before the restart is still flagged when added after it', () => {
    const m = setupHub()
    const register = m.pair('register')
    const cashier = m.signIn(register.connection, 'cashier')
    const product = newId()
    const order = newId()
    m.hub.receiveBatch(register.connection, [
      m.event(
        register.connection,
        cashier,
        'ProductSoldOut',
        { product_id: product, variant_id: null },
        FOR_PRODUCT(product),
      ),
      m.event(register.connection, cashier, 'OrderOpened', OPEN_ORDER, { aggregate_id: order }),
    ])
    const hub = restarted(m)
    const r = hub.receiveBatch(register.connection, [
      m.event(
        register.connection,
        cashier,
        'ItemAdded',
        { ...item(), product_id: product },
        { aggregate_id: order },
      ),
    ])
    expect(r.results[0]).toMatchObject({ status: 'confirmed', conflict: 'sold_out' })
  })

  it('available again before the restart: no conflict afterwards', () => {
    const m = setupHub()
    const register = m.pair('register')
    const cashier = m.signIn(register.connection, 'cashier')
    const product = newId()
    const order = newId()
    const mark = (type: 'ProductSoldOut' | 'ProductAvailable') =>
      m.event(
        register.connection,
        cashier,
        type,
        { product_id: product, variant_id: null },
        FOR_PRODUCT(product),
      )
    m.hub.receiveBatch(register.connection, [
      mark('ProductSoldOut'),
      mark('ProductAvailable'),
      m.event(register.connection, cashier, 'OrderOpened', OPEN_ORDER, { aggregate_id: order }),
    ])
    const r = restarted(m).receiveBatch(register.connection, [
      m.event(
        register.connection,
        cashier,
        'ItemAdded',
        { ...item(), product_id: product },
        { aggregate_id: order },
      ),
    ])
    expect(r.results[0]).toMatchObject({ status: 'confirmed', conflict: null })
  })
})

describe('an event with several things to review', () => {
  it('sold out and a price that does not match: both conflicts are saved, one of each type', () => {
    const m = setupHub(
      (a) => a,
      () => ({ prices: { review: () => 'costaba $9.900' } }),
    )
    const register = m.pair('register')
    const cashier = m.signIn(register.connection, 'cashier')
    const product = newId()
    const order = newId()
    m.hub.receiveBatch(register.connection, [
      m.event(
        register.connection,
        cashier,
        'ProductSoldOut',
        { product_id: product, variant_id: null },
        FOR_PRODUCT(product),
      ),
      m.event(register.connection, cashier, 'OrderOpened', OPEN_ORDER, { aggregate_id: order }),
    ])
    const r = m.hub.receiveBatch(register.connection, [
      m.event(
        register.connection,
        cashier,
        'ItemAdded',
        { ...item(), product_id: product },
        { aggregate_id: order },
      ),
    ])
    const id = r.results[0]?.id
    const mine = m.hub.conflicts().filter((c) => c.eventId === id)
    expect(mine.map((c) => c.type).sort()).toEqual(['price_mismatch', 'sold_out'])
  })
})
