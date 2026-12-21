import { createWorld, type World } from '@pos/cloud/testing'
import { newId } from '@pos/core'
import { savedReconciliation, tipPoolBefore } from '@pos/sync'
import { IMPORTED_FINGERPRINT } from '@pos/sync/sqlite'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { item } from '../access/hub-setup'
import {
  cleanFolders,
  DAY,
  eventIds,
  hubOn,
  Net,
  newPc,
  ownerOf,
  richOldPc,
  ticketOf,
} from './testing'

// Rebuilding a register PC from the cloud (task 1.12, ADR-018): an open order from days ago, a shift
// open since the day before yesterday with its charges, merged tables and items moved between
// orders. The new PC must end in the same state as the old one and number the next ticket the same.

let world: World
beforeAll(async () => {
  world = await createWorld()
})
const NOW = new Date('2026-10-26T15:00:00.000Z')
beforeEach(() => {
  world.clock.now = NOW
})
afterEach(cleanFolders)

/** Installs the old PC's location on an empty PC through the real routes. */
async function reinstall(
  old: Awaited<ReturnType<typeof richOldPc>>,
  net: Net,
  owner: { email: string; password: string },
  clock?: () => Date,
) {
  const pc = newPc(net, { clock })
  expect((await pc.post('sign-in', owner)).status).toBe(200)
  const place = (await ticketOf(world, owner.email, owner.password)).restaurants[0]
  const done = await pc.post('install', {
    restaurant_id: old.m.restaurantId,
    location_id: place?.locations[0]?.id,
    replace: true,
  })
  expect(done.status).toBe(200)
  return pc
}

async function scenario(options: Parameters<typeof richOldPc>[2] = {}) {
  const net = new Net(world)
  const old = await richOldPc(world, net, options)
  const owner = await ownerOf(world, old.m.restaurantId, `dueno-${old.m.restaurantId}@r.co`)
  return { net, old, owner }
}

describe('a new register PC takes over an old one with history', () => {
  it('open orders, merged tables, moved items and the open shift come out the same', async () => {
    const { net, old, owner } = await scenario()
    const pc = await reinstall(old, net, owner)
    const fresh = hubOn(pc.db, old.m.restaurantId, old)

    // Orders A (merged tables, one item moved out, a partial payment), B (received the item),
    // D (from yesterday) and E (today) are open and equal; C was paid and closed.
    for (const id of [old.ids.A, old.ids.B, old.ids.D, old.ids.E])
      expect(fresh.hub.order(id), `order ${id}`).toEqual(old.m.hub.order(id))
    expect(fresh.hub.order(old.ids.A)?.status).toBe('open')
    expect(fresh.hub.order(old.ids.B)?.status).toBe('open')
    const [t1, t2, t3, t4] = old.ids.tables
    for (const table of [t1, t2, t3, t4] as string[])
      expect(fresh.hub.hasOpenOrder(table), `table ${table}`).toBe(old.m.hub.hasOpenOrder(table))
    expect(fresh.hub.hasOpenOrder(t2 as string)).toBe(true)
    expect(fresh.hub.hasOpenOrder(t4 as string)).toBe(false)

    // The shift opened the day before yesterday is open and reconciles to the same cash.
    expect(fresh.hub.openShift(old.ids.register)).toEqual(old.m.hub.openShift(old.ids.register))
    expect(fresh.hub.openShift(old.ids.register)).not.toBeNull()
    expect(savedReconciliation(fresh.store, old.ids.shift)).toEqual(
      savedReconciliation(old.store, old.ids.shift),
    )
    // The charges of the shift came down, including those of the order paid and closed.
    expect(fresh.store.shiftCharges(old.ids.shift, '2026-10-24')).toEqual(
      old.store.shiftCharges(old.ids.shift, '2026-10-24'),
    )
    expect(fresh.store.shiftCharges(old.ids.shift, '2026-10-24')).toHaveLength(2)
  })

  it('every event comes with the hub sequence of the old PC, saved as imported', async () => {
    const { net, old, owner } = await scenario()
    const pc = await reinstall(old, net, owner)
    const fresh = hubOn(pc.db, old.m.restaurantId, old)
    expect(eventIds(pc.db, old.m.restaurantId)).toEqual(eventIds(old.m.db, old.m.restaurantId))
    expect(fresh.store.eventsSince(0, 1000)).toEqual(old.store.eventsSince(0, 1000))
    const fingerprints = pc.db.prepare('SELECT DISTINCT content_hash AS h FROM events').all()
    expect(fingerprints).toEqual([{ h: IMPORTED_FINGERPRINT }])
  })

  it('the next order and ticket of the day are numbered as the old PC would have', async () => {
    const { net, old, owner } = await scenario()
    const pc = await reinstall(old, net, owner)
    const fresh = hubOn(pc.db, old.m.restaurantId, old)
    const device = fresh.register()

    // The same actions on each PC: open an order, add a dish and send it to the kitchen.
    const run = (
      hub: typeof old.m.hub,
      store: typeof old.store,
      who: {
        connection: typeof device.connection
        session: Parameters<typeof old.m.event>[1]
      },
    ) => {
      const order = newId()
      const dish = item()
      const ticket = { ticket_id: newId(), station_id: newId(), item_ids: [dish.item_id] }
      const events = (
        [
          ['OrderOpened', { channel: 'takeout', table_id: null, guests: 0 }],
          ['ItemAdded', dish],
          ['ItemsSent', { tickets: [ticket] }],
        ] as const
      ).map(([type, data]) =>
        old.m.event(who.connection, who.session, type, data, {
          aggregate_id: order,
          base_sequence: store.maxSequence(),
        }),
      )
      return hub.receiveBatch(who.connection, events).results.map((r) => {
        if (r.status !== 'confirmed') throw new Error(JSON.stringify(r))
        return r.acceptance
      })
    }
    const oldOnes = run(old.m.hub, old.store, {
      connection: old.register.connection,
      session: old.cashier,
    })
    const newOnes = run(fresh.hub, fresh.store, {
      connection: device.connection,
      session: device.session,
    })
    expect(newOnes.map((a) => a.sequence)).toEqual(oldOnes.map((a) => a.sequence))
    expect(newOnes.map((a) => a.assignments.day_number)).toEqual(
      oldOnes.map((a) => a.assignments.day_number),
    )
    expect(newOnes.map((a) => Object.values(a.assignments.ticket_numbers ?? {}))).toEqual(
      oldOnes.map((a) => Object.values(a.assignments.ticket_numbers ?? {})),
    )
    expect(newOnes.map((a) => a.business_day)).toEqual(['2026-10-26', '2026-10-26', '2026-10-26'])
    // Today already had order E and one ticket: these are the second order and the second ticket.
    expect(newOnes[0]?.assignments.day_number).toBe(2)
    expect(Object.values(newOnes[2]?.assignments.ticket_numbers ?? {})).toEqual([2])
    // And the days before are counted the same.
    for (const day of ['2026-10-24', '2026-10-25', '2026-10-26']) {
      expect(fresh.store.ticketsOfDay(day), day).toBe(old.store.ticketsOfDay(day))
      expect(fresh.store.dayOpenings(day), day).toBe(old.store.dayOpenings(day))
    }
  })

  it('the sequence goes on right after the old last one even if that event was not downloaded', async () => {
    const { net, old, owner } = await scenario({ lateOldEvent: true })
    const last = old.store.maxSequence()
    const pc = await reinstall(old, net, owner)
    const fresh = hubOn(pc.db, old.m.restaurantId, old)
    // The two events of the old day (opened and closed order) are not on the new PC...
    const highest = Number(pc.db.prepare('SELECT max(sequence) AS s FROM events').get()?.s)
    expect(highest).toBeLessThan(last)
    expect(fresh.store.byId(old.lateOrder as string)).toBeUndefined()
    // ...but its sequence starts where the cloud says, so the next event is last + 1.
    expect(fresh.store.maxSequence()).toBe(last)
    const device = fresh.register()
    const opened = old.m.event(
      device.connection,
      device.session,
      'OrderOpened',
      { channel: 'takeout', table_id: null, guests: 0 },
      { base_sequence: fresh.store.maxSequence() },
    )
    const r = fresh.hub.receiveBatch(device.connection, [opened]).results[0]
    if (r?.status !== 'confirmed')
      throw new Error(`${JSON.stringify(r)} ${String(fresh.internalErrors[0])}`)
    expect(r.acceptance.sequence).toBe(last + 1)
  })

  it('closed orders from long ago leave a gap at the start of the sequence and the PC still installs', async () => {
    const { net, old, owner } = await scenario({ ancientOrder: true })
    expect(old.store.byId(old.sent[0]?.id as string)?.event.sequence).toBe(1)
    const pc = await reinstall(old, net, owner)
    const fresh = hubOn(pc.db, old.m.restaurantId, old)
    expect(fresh.store.byId(old.sent[0]?.id as string)).toBeUndefined()
    for (const id of [old.ids.A, old.ids.B, old.ids.D, old.ids.E])
      expect(fresh.hub.order(id), `order ${id}`).toEqual(old.m.hub.order(id))
    expect(fresh.store.maxSequence()).toBe(old.store.maxSequence())
  })

  it('the tip pool of the days it did not download comes with it, day by day (closing of the Phase 1 money items)', async () => {
    const { net, old, owner } = await scenario({ ancientTips: true })
    expect(old.m.hub.tipPool()).toBe(11_000)
    const pc = await reinstall(old, net, owner)
    const fresh = hubOn(pc.db, old.m.restaurantId, old)
    // Those days are not on the new PC: what they had pending is.
    expect(fresh.store.periodEvents(['CashMovementRecorded'], '0000-01-01', '9999-12-31')).toEqual(
      [],
    )
    expect(fresh.hub.tipPool()).toBe(11_000)
    expect([...fresh.hub.tipPoolDays()].sort()).toEqual([...old.m.hub.tipPoolDays()].sort())
    expect(fresh.hub.tipPoolDays().size).toBe(2)
    // A report from the day it brought gives the old PC's opening.
    const since = fresh.store.tipPoolCarried()?.since as string
    expect(tipPoolBefore(fresh.store, since)).toBe(tipPoolBefore(old.store, since))
    expect(tipPoolBefore(fresh.store, '2026-10-27')).toBe(tipPoolBefore(old.store, '2026-10-27'))
    // What the cloud gave is kept as it came.
    expect(() => pc.db.prepare('DELETE FROM tip_pool_carried').run()).toThrow()
    // A PC installed before migration 0010 has `history_from` but never downloaded a carry: it
    // keeps counting every event it has, as it did, instead of starting those days at 0.
    pc.db.prepare("DELETE FROM hub_settings WHERE name = 'tip_pool_carried'").run()
    expect(fresh.store.tipPoolCarried()).toBeNull()
    expect(fresh.hub.tipPool()).toBe(0)
  })

  it('a phone that sends again an event the PC imported gets the confirmation of the stored one', async () => {
    const { net, old, owner } = await scenario({ lateOldEvent: true })
    const pc = await reinstall(old, net, owner)
    const fresh = hubOn(pc.db, old.m.restaurantId, old)
    const device = fresh.register()
    const before = pc.db.prepare('SELECT count(*) AS n FROM events').get()?.n
    const maxBefore = fresh.store.maxSequence()
    // What the phone had in its outbox: the events as it sent them, from the old device.
    const imported = old.sent.filter((e) => fresh.store.byId(e.id))
    expect(imported.length).toBeGreaterThan(10)
    const { results } = fresh.hub.receiveBatch(device.connection, imported)
    expect(results.every((r) => r.status === 'confirmed')).toBe(true)
    results.forEach((r, i) => {
      if (r.status !== 'confirmed') return
      const stored = old.store.byId((imported[i] as { id: string }).id)
      expect(r.acceptance.sequence).toBe(stored?.event.sequence)
      expect(r.acceptance.business_day).toBe(stored?.event.business_day)
      expect(r.acceptance.assignments).toEqual(stored?.event.assignments)
    })
    // Nothing was written, and the sequence did not move.
    expect(pc.db.prepare('SELECT count(*) AS n FROM events').get()?.n).toBe(before)
    expect(fresh.store.maxSequence()).toBe(maxBefore)
  })

  it('an old event the PC did not download is not saved as a new one by another device', async () => {
    const { net, old, owner } = await scenario({ lateOldEvent: true })
    const pc = await reinstall(old, net, owner)
    const fresh = hubOn(pc.db, old.m.restaurantId, old)
    const device = fresh.register()
    const maxBefore = fresh.store.maxSequence()
    const late = old.sent.filter((e) => e.aggregate_id === old.lateOrder)
    expect(late).toHaveLength(2)
    const { results } = fresh.hub.receiveBatch(device.connection, late)
    // The old device does not exist on this PC: it is refused, not given a sequence.
    expect(results.map((r) => r.status)).not.toContain('confirmed')
    expect(fresh.store.maxSequence()).toBe(maxBefore)
    expect(fresh.store.byId((late[0] as { id: string }).id)).toBeUndefined()
  })

  it('the PC clock being wrong does not change what is rebuilt', async () => {
    const { net, old, owner } = await scenario()
    for (const skew of [-3 * DAY, DAY, 40 * DAY]) {
      const pc = await reinstall(old, net, owner, () => new Date(NOW.getTime() + skew))
      const fresh = hubOn(pc.db, old.m.restaurantId, old)
      for (const id of [old.ids.A, old.ids.B, old.ids.D, old.ids.E])
        expect(fresh.hub.order(id), `skew ${skew}: order ${id}`).toEqual(old.m.hub.order(id))
      expect(fresh.hub.openShift(old.ids.register)).toEqual(old.m.hub.openShift(old.ids.register))
      expect(savedReconciliation(fresh.store, old.ids.shift)).toEqual(
        savedReconciliation(old.store, old.ids.shift),
      )
      expect(fresh.store.maxSequence()).toBe(old.store.maxSequence())
    }
  })
})
