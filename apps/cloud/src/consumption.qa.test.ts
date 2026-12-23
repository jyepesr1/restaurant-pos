import { newId, type OrderEvent } from '@pos/core'
import { describe, expect, it, vi } from 'vitest'
import { type ApiEnv, handle } from './api'
import { settleStock } from './consumption'
import type { Sql } from './sql'
import { adjustment, inventoryWorld, KG } from './testing/inventory'
import { kitchenWorld, later, ledgerMatches, Register } from './testing/kitchen'
import { count, createWorld, type World } from './testing/world'

// QA of task 2.3: above all, nothing of the inventory refuses, loses or delays a sale.

type Kitchen = Awaited<ReturnType<typeof kitchenWorld>>

/** An upload as the hub makes it, with whatever API environment the test needs. */
async function upload(
  m: World,
  w: { hub: { credential: string } },
  events: readonly OrderEvent[],
  environment: Partial<ApiEnv> = {},
) {
  const r = await handle(
    new Request('https://cloud.faro.test/v1/events', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${w.hub.credential}`,
      },
      body: JSON.stringify({ events }),
    }),
    { sql: m.sql, adminToken: 'x', clock: () => m.clock.now, ...environment },
  )
  return { status: r.status, text: await r.text() }
}

/** The database, but the statements that match fail. */
function failing(sql: Sql, when: (text: string) => boolean): Sql {
  const wrap = (s: Sql): Sql => ({
    query: (text, params = []) => {
      if (when(text)) return Promise.reject(Object.assign(new Error('broken'), { code: 'XX000' }))
      return s.query(text, params)
    },
    execute: (script) => s.execute(script),
    transaction: (job) => s.transaction((tx) => job(wrap(tx))),
  })
  return wrap(sql)
}

const quietly = () => vi.spyOn(console, 'error').mockImplementation(() => {})

function service(w: Kitchen, orders: number) {
  for (let i = 0; i < orders; i++) w.register.sold(w.pizza)
  return w.register.events
}

describe('receiving never depends on the calculation', () => {
  const breaks: [string, (text: string) => boolean][] = [
    ['reading the notes', (t) => t.includes('SELECT id::text, order_id FROM stock_queue')],
    ['the restaurant’s lock', (t) => t.includes('FOR UPDATE')],
    ['reading the orders’ events', (t) => t.includes('WITH RECURSIVE reached')],
    ['writing the movements', (t) => t.includes('INSERT INTO stock_movements')],
    ['deleting the notes', (t) => t.includes('DELETE FROM stock_queue')],
    [
      'the calculation and putting it off',
      (t) => t.includes('WITH RECURSIVE reached') || t.includes('UPDATE stock_queue'),
    ],
  ]
  for (const [name, when] of breaks)
    it(`a failure ${name}: the same answer, the events stored and the note kept`, async () => {
      const log = quietly()
      const m = await createWorld()
      const w = await kitchenWorld(m)
      later(m)
      const events = service(w, 3)
      const r = await upload(m, w, events, { sql: failing(m.sql, when) })
      expect(r.status).toBe(200)
      expect(JSON.parse(r.text).last_sequence).toBe(9)
      expect(await count(m.db, 'events')).toBe(9)
      expect(await count(m.db, 'stock_queue')).toBe(3)
      // Nothing half done, and it all goes in once the database answers.
      expect((await w.left()).flour).toBe(10 * KG)
      later(m, 10)
      await settleStock(m.sql, w.hub.hub, () => m.clock.now)
      expect((await w.left()).flour).toBe(10 * KG - 750_000)
      expect(await ledgerMatches(m)).toBe(true)
      log.mockRestore()
    })

  it('a `waitUntil` that throws loses nothing: the resend is already stored', async () => {
    const log = quietly()
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const events = service(w, 1)
    const r = await upload(m, w, events, {
      waitUntil: () => {
        throw new Error('no context')
      },
    })
    // The batch is committed whatever the answer is.
    expect(await count(m.db, 'events')).toBe(3)
    expect([200, 500]).toContain(r.status)
    const again = await upload(m, w, events)
    expect(again.status).toBe(200)
    expect(JSON.parse(again.text).last_sequence).toBe(3)
    log.mockRestore()
  })

  it('the answer does not wait for the calculation', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const pending: Promise<unknown>[] = []
    let release = () => {}
    const gate = new Promise<void>((done) => {
      release = done
    })
    // The calculation's transaction does not start until the test says so.
    const slow: Sql = {
      ...m.sql,
      transaction: async (job) => {
        let held = false
        return m.sql.transaction(async (tx) => {
          const query: Sql['query'] = async (text, params) => {
            if (!held && text.includes('SELECT id::text, order_id FROM stock_queue')) {
              held = true
              await gate
            }
            return tx.query(text, params)
          }
          return job({ ...tx, query })
        })
      },
    }
    const r = await upload(m, w, service(w, 1), {
      sql: slow,
      waitUntil: (p) => pending.push(p),
    })
    expect(r.status).toBe(200)
    expect(pending).toHaveLength(1)
    release()
    await Promise.all(pending)
    expect((await w.left()).flour).toBe(10 * KG - 250_000)
  })

  it('the answer is the same with the inventory on and off, byte by byte', async () => {
    const answer = async (on: boolean) => {
      const m = await createWorld()
      const w = await inventoryWorld(m, { on })
      const register = new Register(m, w.hub)
      const order = newId()
      register.add(order, 'OrderOpened', {
        channel: 'takeout',
        table_id: null,
        guests: 1,
      })
      const item = register.order(order, newId())
      register.send(order, [item])
      const first = await upload(m, w, register.events)
      const repeated = await upload(m, w, register.events)
      const ids = register.events.map((e) => e.id)
      return [first, repeated].map((r) => ({
        status: r.status,
        text: ids.reduce((t, id, i) => t.replaceAll(id, `event-${i}`), r.text),
      }))
    }
    expect(await answer(true)).toEqual(await answer(false))
  })

  it('a note that cannot be written refuses nothing, and its orders are looked at later', async () => {
    // ADR-022: the sales go in anyway, and the hub's row keeps from which one on to look.
    const log = quietly()
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const events = service(w, 2)
    const broken = { sql: failing(m.sql, (t) => t.includes('INSERT INTO stock_queue')) }
    const missed = async () =>
      (await m.db.query<{ n: string | null }>('SELECT stock_missed_from::text AS n FROM hubs'))
        .rows[0]?.n
    for (const batch of [events.slice(3), events.slice(0, 3)]) {
      const r = await upload(m, w, batch, broken)
      expect(r.status).toBe(200)
    }
    expect(await count(m.db, 'events')).toBe(6)
    expect(await count(m.db, 'stock_queue')).toBe(0)
    // From the first number of any of them, not of the last batch.
    expect(await missed()).toBe('1')
    expect((await w.left()).flour).toBe(10 * KG)
    // The next thing that settles the location finds them: here, a call of the register PC.
    later(m, 6)
    await m.request('GET', '/v1/events/last', undefined, w.hub.credential)
    expect((await w.left()).flour).toBe(10 * KG - 500_000)
    expect(await missed()).toBe(null)
    expect(await count(m.db, 'stock_queue')).toBe(0)
    expect(await ledgerMatches(m)).toBe(true)
    log.mockRestore()
  })

  it('if not even that can be written, the batch is refused and sent again whole', async () => {
    const log = quietly()
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const events = service(w, 1)
    const r = await upload(m, w, events, {
      sql: failing(m.sql, (t) => /INSERT INTO stock_queue|SET stock_missed_from/.test(t)),
    })
    expect(r.status).toBe(500)
    expect(await count(m.db, 'events')).toBe(0)
    expect((await upload(m, w, events)).status).toBe(200)
    expect(await count(m.db, 'events')).toBe(3)
    log.mockRestore()
  })

  it('with it off, nothing about the stock can refuse a batch', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    await w.edit('inventory.activation', { enabled: false })
    later(m)
    const r = await upload(m, w, service(w, 1), {
      sql: failing(m.sql, (t) => /stock_|SAVEPOINT stock/.test(t)),
    })
    expect(r.status).toBe(200)
    expect(await count(m.db, 'events')).toBe(3)
  })

  it('two batches of 500 at once, each twice: every event once and the stock once', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m, { flour: 1000 * KG, cheese: 1000 * KG })
    later(m)
    const events = service(w, 334).slice(0, 1000)
    const [one, two] = [events.slice(0, 500), events.slice(500)]
    const answers = await Promise.all([one, two, one, two].map((batch) => upload(m, w, batch)))
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200])
    for (let i = 0; i < 4; i++) await settleStock(m.sql, w.hub.hub, () => m.clock.now)
    expect(await count(m.db, 'events')).toBe(1000)
    expect(await count(m.db, 'stock_queue')).toBe(0)
    // 1000 events: 333 whole orders, and the 334th without its send.
    expect((await w.left()).flour).toBe(1000 * KG - 333 * 250_000)
    expect(await ledgerMatches(m)).toBe(true)
  }, 120_000)

  it('a note that arrives while its order is calculated is kept', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const sold = w.register.sold(w.pizza)
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    let noted = false
    const meanwhile: Sql = {
      ...m.sql,
      transaction: (job) =>
        m.sql.transaction((tx) =>
          job({
            ...tx,
            query: async (text, params) => {
              const rows = await tx.query(text, params)
              if (!noted && text.includes('WITH RECURSIVE reached')) {
                noted = true
                await tx.query(
                  `INSERT INTO stock_queue
                     (restaurant_id, location_id, order_id, added_at, retry_at)
                   VALUES ($1, $2, $3, $4, $4)`,
                  [w.hub.restaurantId, w.hub.hub.locationId, sold.order, m.clock.now.toISOString()],
                )
              }
              return rows as never
            },
          }),
        ),
    }
    await settleStock(meanwhile, w.hub.hub, () => m.clock.now)
    expect(await count(m.db, 'stock_queue')).toBe(1)
    await settleStock(m.sql, w.hub.hub, () => m.clock.now)
    expect(await count(m.db, 'stock_queue')).toBe(0)
    expect((await w.left()).flour).toBe(10 * KG - 250_000)
  })

  it('more failing orders than one go takes do not hold back the one after them', async () => {
    const log = quietly()
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    for (let i = 0; i < 12; i++) {
      w.register.sold(w.pizza)
      // An event no register PC sends: it cannot be calculated.
      Object.assign((w.register.events.at(-2) as OrderEvent).data, { quantity: 1.5 })
    }
    w.register.sold(w.pizza)
    await m.cloud.receiveEvents(w.hub.hub, w.register.events)
    const budget = { orders: 5, ms: 20_000 }
    const run = () => settleStock(m.sql, w.hub.hub, () => m.clock.now, budget)
    expect(await run()).toEqual({ settled: 1, failed: 12 })
    expect((await w.left()).flour).toBe(10 * KG - 250_000)
    expect(await count(m.db, 'stock_queue')).toBe(12)
    log.mockRestore()
  })
})

describe('a restaurant with its inventory off', () => {
  it('gets no rows, and receiving does not cost it one more trip to the database', async () => {
    const m = await createWorld()
    const w = await inventoryWorld(m, { on: false })
    const register = new Register(m, w.hub)
    register.sold(newId())
    const seen: string[] = []
    const watched = failing(m.sql, (t) => {
      if (/stock/.test(t)) seen.push(t.trim().split(/\s+/).slice(0, 3).join(' '))
      return false
    })
    expect((await upload(m, w, register.events, { sql: watched })).status).toBe(200)
    expect(seen).toEqual([])
    for (const table of ['stock_queue', 'stock_movements', 'stock_balances'])
      expect(await count(m.db, table)).toBe(0)
  })
})

describe('where the accuracy ends', () => {
  for (const [name, splitLast] of [
    ['in order', false],
    ['the split last, after the void of its new line two moves away', true],
  ] as const)
    it(`a divided line voided on a third table, uploaded ${name}`, async () => {
      const m = await createWorld()
      const w = await kitchenWorld(m)
      later(m)
      const r = w.register
      const [a, b, c] = [r.open(), r.open(), r.open()]
      const item = r.order(a, w.pizza, { quantity: 2 })
      r.send(a, [item])
      const data = (r.events.find((e) => e.type === 'ItemAdded') as OrderEvent).data as Record<
        string,
        unknown
      >
      const { catalog_version: _v, price_channel_id: _p, ...copy } = data
      const moved = (id: string, quantity: number) => [
        {
          item: { ...copy, item_id: id, quantity },
          status: 'sent',
          voided_quantity: 0,
          added_by: (r.events[0] as OrderEvent).user_id,
        },
      ]
      r.add(a, 'ItemsMoved', { target_order_id: b, items: moved(item, 2) } as never, {
        related: [b],
      })
      const half = newId()
      const split = r.add(b, 'ItemSplit', { item_id: item, new_item_id: half, quantity: 1 })
      r.add(b, 'ItemsMoved', { target_order_id: c, items: moved(half, 1) } as never, {
        related: [c],
      })
      r.void(c, half)
      if (splitLast) {
        await r.upload(r.events.filter((e) => e !== split))
        await r.upload([split])
      } else await r.upload()
      await settleStock(m.sql, w.hub.hub, () => m.clock.now)
      // Two sent and one voided unmade: one pizza of flour is out. The arrival order does not matter.
      expect((await w.left()).flour).toBe(10 * KG - 250_000)
    })

  it('a return to a warehouse archived meanwhile goes to the one its station has now', async () => {
    const m = await createWorld()
    const w = await kitchenWorld(m)
    const bar = { id: newId(), name: 'Barra', active: true }
    await w.edit('inventory.warehouse', bar)
    await w.edit('inventory.station_warehouse', {
      station_id: w.ids.station,
      warehouse_id: bar.id,
    })
    later(m)
    const { order, item } = w.register.sold(w.pizza, {}, w.ids.station)
    await w.register.upload()
    const of = async () =>
      (await w.read()).balances.filter((x) => x.warehouse_id === bar.id && x.quantity !== 0)
    for (const balance of await of())
      await w.move(adjustment(bar.id, balance.ingredient_id, -balance.quantity), balance.by_hand)
    later(m)
    await w.edit('inventory.warehouse', { ...bar, active: false })
    later(m)
    w.register.void(order, item)
    await w.register.upload()
    // An archived warehouse does not move: they are where that station takes from today.
    expect(await of()).toEqual([])
    expect(await w.left()).toEqual({ flour: 10 * KG + 250_000, cheese: 5 * KG + 133_333 })
    const back = (await w.history(w.flour)).movements[0]
    expect(back).toMatchObject({ type: 'return', warehouse_id: w.warehouse, correction: false })
    // Looked at again, it is the same: the return is not taken back nor repeated.
    await w.register.upload(w.register.events)
    w.register.add(order, 'OrderCanceled', {}, { reason: 'Se fueron' })
    await w.register.upload()
    expect(await w.left()).toEqual({ flour: 10 * KG + 250_000, cheese: 5 * KG + 133_333 })
    await w.move(adjustment(w.warehouse, w.flour, -250_000), back?.sequence ?? null)
    expect(await ledgerMatches(m)).toBe(true)
  })

  it('a register PC a day behind: what it sends after turning it on takes nothing, and the panel says it', async () => {
    // docs/DINERO.md, «Qué hora manda»: its time is what says whether it was after `enabled_at`.
    const m = await createWorld()
    const w = await kitchenWorld(m)
    later(m)
    const behind = new Date(m.clock.now.getTime() - 24 * 60 * 60_000).toISOString()
    const order = w.register.open()
    const item = w.register.order(order, w.pizza)
    w.register.send(order, [item], newId(), {
      hub_estimated_time: behind,
      received_at: behind,
    } as Partial<OrderEvent>)
    await w.register.upload()
    expect((await w.left()).flour).toBe(10 * KG)
    const { pending } = await w.read()
    expect(pending).toEqual({
      orders: 0,
      failing: 0,
      stuck: 0,
      retry_at: null,
      before_activation: 1,
      missed: false,
    })
  })
})
