import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { item, setupHub } from './hub-setup'

// The table lock by waiter (`table_lock_by_waiter`, ADR-011) and the hub's check that the tables an
// event names are on the plan (closing of phase 1).

const ACTIVE = newId()
const ARCHIVED = newId()
const OTHER = newId()

function scenario(lockOn = true, variance: string | null = null) {
  let lock = lockOn
  const m = setupHub(undefined, (s) => ({
    ...(variance ? { prices: { review: () => variance } } : {}),
    tableState: (id) =>
      id === ACTIVE || id === OTHER ? 'active' : id === ARCHIVED ? 'archived' : null,
    tableLock: {
      enabled: () => lock,
      exempt: (userId, event) => {
        const permissions = s.access.permissionsOf(userId)
        return (
          permissions.includes('reassign_table') ||
          (event.type === 'OrderCanceled' && permissions.includes('cancel_order'))
        )
      },
    },
  }))
  const base = () =>
    Number(m.db.prepare('SELECT coalesce(max(sequence), 0) AS s FROM events').get()?.s)
  const device = (who: 'waiter' | 'waiter2' | 'supervisor') => {
    const { connection } = m.pair('waiter', `cel-${who}`)
    const session = m.signIn(connection, who)
    const send = (type: string, data: unknown, extras: Record<string, unknown> = {}) =>
      m.hub.receiveBatch(connection, [
        m.event(connection, session, type, data, { base_sequence: base(), ...extras } as never),
      ]).results[0]
    return { connection, session, send }
  }
  const ana = device('waiter')
  const order = newId()
  const opened = ana.send(
    'OrderOpened',
    { channel: 'dine_in', table_id: ACTIVE, guests: 2 },
    { aggregate_id: order },
  )
  expect(opened?.status).toBe('confirmed')
  return { m, ana, order, device, setLock: (on: boolean) => (lock = on), base }
}

describe('table lock by waiter', () => {
  it("another waiter who knew whose table it was: rejected (table_locked) and the order doesn't change", () => {
    const s = scenario()
    const luis = s.device('waiter2')
    const it1 = item()
    expect(luis.send('ItemAdded', it1, { aggregate_id: s.order })).toMatchObject({
      status: 'rejected',
      reason: 'table_locked',
    })
    expect(s.m.hub.order(s.order)?.items[it1.item_id]).toBeUndefined()
  })

  it('another waiter who was offline: accepted and flagged for the register (table_locked)', () => {
    const s = scenario()
    const luis = s.device('waiter2')
    const it1 = item()
    // Ana adds something after Luis last synced: Luis is not up to date.
    expect(s.ana.send('ItemAdded', item(), { aggregate_id: s.order })?.status).toBe('confirmed')
    const r = luis.send('ItemAdded', it1, { aggregate_id: s.order, base_sequence: 1 })
    expect(r?.status).toBe('confirmed')
    expect(s.m.hub.order(s.order)?.items[it1.item_id]).toBeDefined()
    expect(s.m.hub.conflicts().map((c) => c.type)).toContain('table_locked')
  })

  it('offline with a price that does not match: the lock goes first and the price is its own conflict', () => {
    const s = scenario(true, 'costaba $12.900')
    const luis = s.device('waiter2')
    expect(s.ana.send('ItemAdded', item(), { aggregate_id: s.order })?.status).toBe('confirmed')
    const r = luis.send('ItemAdded', item(), { aggregate_id: s.order, base_sequence: 1 })
    expect(r).toMatchObject({ status: 'confirmed', conflict: 'table_locked' })
    // One of each type (migration 0011): the register filters the price as a price.
    const mine = s.m.hub.conflicts().filter((c) => c.eventId === r?.id)
    expect(mine.map((c) => [c.type, c.description])).toEqual([
      ['table_locked', 'Un mesero cambió la mesa de otro sin estar al día'],
      ['price_mismatch', 'costaba $12.900'],
    ])
  })

  it('the order waiter, and whoever may reassign tables, change it', () => {
    const s = scenario()
    expect(s.ana.send('ItemAdded', item(), { aggregate_id: s.order })?.status).toBe('confirmed')
    const supervisor = s.device('supervisor')
    expect(supervisor.send('ItemAdded', item(), { aggregate_id: s.order })?.status).toBe(
      'confirmed',
    )
  })

  it('with the lock off, any waiter changes it', () => {
    const s = scenario(false)
    const luis = s.device('waiter2')
    expect(luis.send('ItemAdded', item(), { aggregate_id: s.order })?.status).toBe('confirmed')
    s.setLock(true)
    expect(luis.send('ItemAdded', item(), { aggregate_id: s.order })?.status).toBe('rejected')
  })

  it('moving items into someone else’s order is also stopped', () => {
    const s = scenario()
    const luis = s.device('waiter2')
    const mine = newId()
    const line = item()
    expect(
      luis.send(
        'OrderOpened',
        { channel: 'dine_in', table_id: OTHER, guests: 1 },
        { aggregate_id: mine },
      )?.status,
    ).toBe('confirmed')
    expect(luis.send('ItemAdded', line, { aggregate_id: mine })?.status).toBe('confirmed')
    const { catalog_version: _c, price_channel_id: _p, ...copy } = line
    expect(
      luis.send(
        'ItemsMoved',
        {
          target_order_id: s.order,
          items: [
            { item: copy, status: 'pending', voided_quantity: 0, added_by: luis.session.user.id },
          ],
        },
        { aggregate_id: mine, related: [s.order] },
      ),
    ).toMatchObject({ status: 'rejected', reason: 'table_locked' })
  })
})

describe('freeing a table opened without products', () => {
  const free = { aggregate_id: '', reason: 'Se fueron' }

  it('its waiter frees it, without the permission to cancel orders', () => {
    const s = scenario()
    expect(s.ana.send('OrderCanceled', {}, { ...free, aggregate_id: s.order })?.status).toBe(
      'confirmed',
    )
  })

  it('another waiter does not (table_locked); without the lock, or a supervisor, yes', () => {
    const s = scenario()
    const luis = s.device('waiter2')
    const cancel = { ...free, aggregate_id: s.order }
    expect(luis.send('OrderCanceled', {}, cancel)).toMatchObject({
      status: 'rejected',
      reason: 'table_locked',
    })
    s.setLock(false)
    expect(luis.send('OrderCanceled', {}, cancel)?.status).toBe('confirmed')
    const other = scenario()
    const cancelOther = { ...free, aggregate_id: other.order }
    expect(other.device('supervisor').send('OrderCanceled', {}, cancelOther)?.status).toBe(
      'confirmed',
    )
  })

  it.each(['waiter', 'supervisor'] as const)(
    'if another device had already added products, not even with the permission (%s)',
    (who) => {
      const s = scenario(false)
      const seen = s.base()
      const line = item()
      s.device('waiter2').send('ItemAdded', line, { aggregate_id: s.order })
      const late = who === 'waiter' ? s.ana : s.device(who)
      const cancel = { ...free, aggregate_id: s.order }
      expect(late.send('OrderCanceled', {}, { ...cancel, base_sequence: seen })).toMatchObject({
        status: 'rejected',
        reason: 'order_not_empty',
      })
      expect(s.m.hub.order(s.order)?.items[line.item_id]).toBeDefined()
    },
  )

  it('an order whose products were seen is canceled as always, also behind', () => {
    const s = scenario(false)
    s.ana.send('ItemAdded', item(), { aggregate_id: s.order })
    const seen = s.base()
    s.ana.send('ItemAdded', item(), { aggregate_id: s.order })
    const boss = s.device('supervisor')
    expect(
      boss.send('OrderCanceled', {}, { ...free, aggregate_id: s.order, base_sequence: seen })
        ?.status,
    ).toBe('confirmed')
  })
})

describe('the tables an event names exist', () => {
  it('opening on a table that is not on the plan: rejected (unknown_table)', () => {
    const s = scenario()
    expect(
      s.ana.send(
        'OrderOpened',
        { channel: 'dine_in', table_id: newId(), guests: 2 },
        { aggregate_id: newId() },
      ),
    ).toMatchObject({ status: 'rejected', reason: 'unknown_table' })
  })

  it('opening on an archived table is accepted (an offline phone did not know); moving onto it is not', () => {
    const s = scenario()
    expect(
      s.ana.send(
        'OrderOpened',
        { channel: 'dine_in', table_id: ARCHIVED, guests: 2 },
        { aggregate_id: newId() },
      )?.status,
    ).toBe('confirmed')
    expect(
      s.ana.send('OrderMovedTable', { target_table_id: ARCHIVED }, { aggregate_id: s.order }),
    ).toMatchObject({ status: 'rejected', reason: 'table_archived' })
    expect(
      s.ana.send('OrderMovedTable', { target_table_id: newId() }, { aggregate_id: s.order }),
    ).toMatchObject({ status: 'rejected', reason: 'unknown_table' })
    expect(
      s.ana.send('TablesMerged', { table_ids: [ARCHIVED] }, { aggregate_id: s.order }),
    ).toMatchObject({ status: 'rejected', reason: 'table_archived' })
  })

  it('marking a table dirty or reserved: only a table on the plan', () => {
    const s = scenario()
    const table = (type: string, id: string, data: Record<string, unknown> = {}) =>
      s.ana.send(type, { table_id: id, ...data }, { aggregate_type: 'table', aggregate_id: id })
    expect(table('TableMarkedDirty', OTHER)?.status).toBe('confirmed')
    expect(table('TableCleaned', OTHER)?.status).toBe('confirmed')
    expect(table('TableReserved', OTHER, { note: 'Ana, 8 p. m.' })?.status).toBe('confirmed')
    expect(table('TableReservationCanceled', OTHER)?.status).toBe('confirmed')
    expect(table('TableMarkedDirty', newId())).toMatchObject({
      status: 'rejected',
      reason: 'unknown_table',
    })
  })
})
