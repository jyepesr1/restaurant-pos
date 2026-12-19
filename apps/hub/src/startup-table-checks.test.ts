import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { newId } from '@pos/core'
import type { HubMessage } from '@pos/sync'
import { describe, expect, it } from 'vitest'
import { item } from './access/hub-setup'
import { setupAccess } from './access/setup'
import { prepareSync } from './startup'

// `prepareSync` wired to the real database: the tables an event names come from `dining_tables`,
// and the table lock reads the restaurant config and the person's permissions on every event
// (closing of phase 1).

function world() {
  const m = setupAccess()
  const sync = prepareSync(
    m.db,
    mkdtempSync(join(tmpdir(), 'pos-table-')),
    m.restaurantId,
    m.access,
  )
  const now = m.clock()
  const location = String(m.db.prepare('SELECT id FROM locations').get()?.id)
  const zone = newId()
  m.db
    .prepare(
      `INSERT INTO zones (id, restaurant_id, created_at, updated_at, version, location_id, name)
       VALUES (?, ?, ?, ?, 1, ?, 'Salón')`,
    )
    .run(zone, m.restaurantId, now, now, location)
  const table = (active = true) => {
    const id = newId()
    m.db
      .prepare(
        `INSERT INTO dining_tables (id, restaurant_id, created_at, updated_at, version, active, zone_id, name, shape, x, y, width, height, capacity)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, 'square', 0, 0, 80, 80, 4)`,
      )
      .run(id, m.restaurantId, now, now, active ? 1 : 0, zone, id.slice(-4))
    return id
  }
  const setConfig = (config: object) =>
    m.db
      .prepare('UPDATE restaurants SET config = ? WHERE id = ?')
      .run(JSON.stringify(config), m.restaurantId)
  const maxSequence = () =>
    Number(m.db.prepare('SELECT coalesce(max(sequence), 0) AS s FROM events').get()?.s)

  function person(who: 'waiter' | 'waiter2' | 'supervisor' | 'manager') {
    const { token, connection } = m.pair('waiter', `cel-${who}`)
    const session = m.signIn(connection, who)
    const inbox: HubMessage[] = []
    const link = sync.connect((msg) => inbox.push(msg))
    link.receive({ type: 'hello', token, hub_instance: null, until: 0, version_app: '1' })
    let batch = 0
    const send = (type: string, data: unknown, extras: Record<string, unknown> = {}) => {
      const e = m.event(connection, session, type, data, {
        base_sequence: maxSequence(),
        ...extras,
      } as never)
      inbox.length = 0
      link.receive({ type: 'push', batch_id: `b${++batch}`, events: [e] })
      const result = inbox.find((x) => x.type === 'result')
      if (result?.type !== 'result') throw new Error('no result')
      return result.results[0]
    }
    return { send, session }
  }
  return { m, table, setConfig, person, maxSequence }
}

const open = (table: string) => ({ channel: 'dine_in', table_id: table, guests: 2 })

describe('the hub checks the tables against the floor plan in the database', () => {
  it('a table that was never drawn, and an archived one: unknown_table versus table_archived', () => {
    const w = world()
    const ana = w.person('waiter')
    const live = w.table()
    const gone = w.table(false)
    const order = newId()
    expect(ana.send('OrderOpened', open(live), { aggregate_id: order })?.status).toBe('confirmed')
    expect(ana.send('OrderOpened', open(newId()), { aggregate_id: newId() })).toMatchObject({
      status: 'rejected',
      reason: 'unknown_table',
    })
    // Opening on an archived table is accepted (an offline phone did not know); moving there is not.
    expect(ana.send('OrderOpened', open(gone), { aggregate_id: newId() })?.status).toBe('confirmed')
    expect(
      ana.send('OrderMovedTable', { target_table_id: gone }, { aggregate_id: order }),
    ).toMatchObject({ status: 'rejected', reason: 'table_archived' })
  })

  it('a table archived while the hub runs is seen on the next event (nothing is cached)', () => {
    const w = world()
    const ana = w.person('waiter')
    const a = w.table()
    const b = w.table()
    const order = newId()
    ana.send('OrderOpened', open(a), { aggregate_id: order })
    w.m.db.prepare('UPDATE dining_tables SET active = 0 WHERE id = ?').run(b)
    expect(
      ana.send('OrderMovedTable', { target_table_id: b }, { aggregate_id: order }),
    ).toMatchObject({ status: 'rejected', reason: 'table_archived' })
    w.m.db.prepare('UPDATE dining_tables SET active = 1 WHERE id = ?').run(b)
    expect(
      ana.send('OrderMovedTable', { target_table_id: b }, { aggregate_id: order })?.status,
    ).toBe('confirmed')
  })

  it('a rejected table event leaves no trace in the events table', () => {
    const w = world()
    const ana = w.person('waiter')
    const before = w.maxSequence()
    const ghost = newId()
    expect(
      ana.send(
        'TableMarkedDirty',
        { table_id: ghost },
        { aggregate_type: 'table', aggregate_id: ghost },
      ),
    ).toMatchObject({ status: 'rejected', reason: 'unknown_table' })
    expect(w.maxSequence()).toBe(before)
  })
})

describe('the table lock reads the config and the permissions on every event', () => {
  function scenario() {
    const w = world()
    const ana = w.person('waiter')
    const order = newId()
    expect(ana.send('OrderOpened', open(w.table()), { aggregate_id: order })?.status).toBe(
      'confirmed',
    )
    return { ...w, ana, order }
  }

  it('turned on while running: another waiter is stopped; turned off: not', () => {
    const s = scenario()
    const luis = s.person('waiter2')
    expect(luis.send('ItemAdded', item(), { aggregate_id: s.order })?.status).toBe('confirmed')
    s.setConfig({ table_lock_by_waiter: true })
    expect(luis.send('ItemAdded', item(), { aggregate_id: s.order })).toMatchObject({
      status: 'rejected',
      reason: 'table_locked',
    })
    s.setConfig({ table_lock_by_waiter: false })
    expect(luis.send('ItemAdded', item(), { aggregate_id: s.order })?.status).toBe('confirmed')
  })

  it('whoever has reassign_table (supervisor, manager) passes; the owner waiter too', () => {
    const s = scenario()
    s.setConfig({ table_lock_by_waiter: true })
    for (const who of ['supervisor', 'manager'] as const)
      expect(s.person(who).send('ItemAdded', item(), { aggregate_id: s.order })?.status, who).toBe(
        'confirmed',
      )
    expect(s.ana.send('ItemAdded', item(), { aggregate_id: s.order })?.status).toBe('confirmed')
  })

  it('opening an order is never stopped by the lock, even with another waiter on the floor', () => {
    const s = scenario()
    s.setConfig({ table_lock_by_waiter: true })
    const luis = s.person('waiter2')
    const free = s.table()
    expect(luis.send('OrderOpened', open(free), { aggregate_id: newId() })?.status).toBe(
      'confirmed',
    )
    const conflicts = s.m.db.prepare('SELECT count(*) AS n FROM conflicts').get()
    expect(Number(conflicts?.n)).toBe(0)
  })
})
