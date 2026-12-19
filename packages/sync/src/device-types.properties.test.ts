import { newId, type OrderEvent } from '@pos/core'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { MemoryDeviceStore } from './device/store'
import type { DeviceType } from './protocol'
import type { NetNode } from './testing/network'
import { type CrashingStore, eventsOf, item, setup } from './testing/setup'

// Random histories with waiters, kitchen screens and registers (closing of phase 1): nobody but a
// register receives the cash of the shifts or the audit, nobody is left with gaps, a device that
// is always connected never asks for what it already has, and a device that changes type starts
// again from 0 and ends with the view of its new type.

const SEED = Number(process.env.FC_SEED ?? 20_261_105)
const RUNS = Number(process.env.FC_RUNS ?? 40)

const HIDDEN = ['register_shift', 'system']
const TYPES: DeviceType[] = ['waiter', 'waiter', 'kds', 'register', 'register']

type Action =
  | { t: 'open'; node: number }
  | { t: 'add'; node: number; order: number }
  | { t: 'shift'; node: number }
  | { t: 'audit'; node: number }
  | { t: 'soldOut'; node: number }
  | { t: 'disconnect'; node: number }
  | { t: 'connect'; node: number }
  | { t: 'serve'; node: number; toHub: boolean; index: number }
  | { t: 'drop'; node: number; toHub: boolean }
  | { t: 'duplicate'; node: number; toHub: boolean }
  | { t: 'settle' }
  | { t: 'crashHub' }
  | { t: 'crashOnSave'; at: number }

const sel = fc.nat({ max: 9 })
const arbAction: fc.Arbitrary<Action> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ t: fc.constant('open' as const), node: sel }) },
  {
    weight: 6,
    arbitrary: fc.record({ t: fc.constant('add' as const), node: sel, order: sel }),
  },
  { weight: 6, arbitrary: fc.record({ t: fc.constant('shift' as const), node: sel }) },
  { weight: 4, arbitrary: fc.record({ t: fc.constant('audit' as const), node: sel }) },
  { weight: 2, arbitrary: fc.record({ t: fc.constant('soldOut' as const), node: sel }) },
  { weight: 4, arbitrary: fc.record({ t: fc.constant('disconnect' as const), node: sel }) },
  { weight: 5, arbitrary: fc.record({ t: fc.constant('connect' as const), node: sel }) },
  {
    weight: 8,
    arbitrary: fc.record({
      t: fc.constant('serve' as const),
      node: sel,
      toHub: fc.boolean(),
      index: sel,
    }),
  },
  {
    weight: 3,
    arbitrary: fc.record({ t: fc.constant('drop' as const), node: sel, toHub: fc.boolean() }),
  },
  {
    weight: 3,
    arbitrary: fc.record({ t: fc.constant('duplicate' as const), node: sel, toHub: fc.boolean() }),
  },
  { weight: 4, arbitrary: fc.constant({ t: 'settle' as const }) },
  { weight: 1, arbitrary: fc.constant({ t: 'crashHub' as const }) },
  {
    weight: 1,
    arbitrary: fc.record({
      t: fc.constant('crashOnSave' as const),
      at: fc.integer({ min: 1, max: 4 }),
    }),
  },
)

const asShift = { aggregate_type: 'register_shift' as const }
const hiddenFor = (type: DeviceType, e: OrderEvent) =>
  type !== 'register' && HIDDEN.includes(e.aggregate_type)

async function run(actions: Action[], ordered: boolean) {
  const m = setup()
  const store = m.store as CrashingStore
  const nodes = TYPES.map((type, i) => ({ type, node: m.network.device(`d${i}`, undefined, type) }))
  const orders: string[] = []
  const table = newId()
  /** Pulls the hub received from each node, and how many times it connected. */
  const pulls = new Map<NetNode, number>()
  const connects = new Map<NetNode, number>()
  const connect = async (node: NetNode) => {
    await node.connect()
    connects.set(node, (connects.get(node) ?? 0) + 1)
    const link = node.link as NonNullable<typeof node.link>
    const receive = link.receive
    link.receive = (raw) => {
      if ((raw as { type?: string }).type === 'pull') pulls.set(node, (pulls.get(node) ?? 0) + 1)
      receive(raw)
    }
  }
  const shiftsOpen = new Set<NetNode>()
  const productId = newId()

  for (const action of actions) {
    if (ordered && (action.t === 'drop' || action.t === 'duplicate')) continue
    const { node } = nodes[
      ('node' in action ? action.node : 0) % nodes.length
    ] as (typeof nodes)[number]
    switch (action.t) {
      case 'open': {
        const id = newId()
        orders.push(id)
        await node.create(id, 'OrderOpened', { channel: 'dine_in', table_id: table, guests: 1 })
        break
      }
      case 'add': {
        const id = orders[action.order % Math.max(orders.length, 1)]
        if (id && (await node.client.order(id))?.status === 'open')
          await node.create(id, 'ItemAdded', item())
        break
      }
      case 'shift':
        // Only a register opens a shift, one at a time.
        if (nodes.find((n) => n.node === node)?.type === 'register' && !shiftsOpen.has(node)) {
          shiftsOpen.add(node)
          await node.create(
            newId(),
            'ShiftOpened',
            { register_id: node.deviceId, base: 100_000 },
            asShift,
          )
        }
        break
      case 'audit': {
        if (nodes.find((n) => n.node === node)?.type !== 'register') break
        const id = newId()
        await node.create(
          id,
          'ActionAudited',
          { action: 'cash_drawer_tested', target_id: null, detail: null },
          { aggregate_type: 'system' },
        )
        break
      }
      case 'soldOut':
        await node.create(
          productId,
          'ProductSoldOut',
          { product_id: productId, variant_id: null },
          { aggregate_type: 'product' },
        )
        break
      case 'disconnect':
        node.disconnect()
        break
      case 'connect':
        if (!node.online) await connect(node)
        break
      case 'serve':
        await m.network.deliverOne(
          node,
          action.toHub ? 'to_hub' : 'to_device',
          ordered ? 0 : action.index,
        )
        break
      case 'drop':
        node.rule(action.toHub ? 'to_hub' : 'to_device', action.toHub ? 'push' : 'new', 'drop')
        break
      case 'duplicate':
        node.rule(action.toHub ? 'to_hub' : 'to_device', action.toHub ? 'push' : 'new', 'duplicate')
        break
      case 'settle':
        await m.network.settle()
        break
      case 'crashHub':
        m.network.crashHub()
        break
      case 'crashOnSave':
        store.crashAt = action.at
        break
    }
  }
  store.crashAt = 0
  for (const { node } of nodes) {
    node.rules = []
    if (!ordered) node.disconnect()
  }
  for (const { node } of nodes) if (!node.online) await connect(node)
  await m.network.settle()
  return { m, nodes, orders, pulls, connects }
}

async function verify({ m, nodes, orders }: Awaited<ReturnType<typeof run>>) {
  const hub = eventsOf(m)
  expect(hub.map((e) => e.sequence)).toEqual(hub.map((_, i) => i + 1))
  for (const { type, node } of nodes) {
    const confirmed = (await node.client.locals())
      .filter((l) => l.status === 'confirmed')
      .map((l) => l.event)
    // Exactly what its type sees: no more (no cash for a waiter), no less.
    expect(new Set(confirmed.map((e) => e.id)), `${node.name} (${type})`).toEqual(
      new Set(hub.filter((e) => !hiddenFor(type, e)).map((e) => e.id)),
    )
    if (type !== 'register')
      for (const e of confirmed)
        expect(HIDDEN, `${node.name} got ${e.type}`).not.toContain(e.aggregate_type)
    expect(await node.client.pendingList()).toBe(0)
    // Nothing is missing: the cursor is at or past its last visible event, never past the hub's.
    const lastVisible = hub.filter((e) => !hiddenFor(type, e)).at(-1)?.sequence ?? 0
    const cursor = (await node.store.cursor()).until
    expect(cursor).toBeGreaterThanOrEqual(lastVisible)
    expect(cursor).toBeLessThanOrEqual(hub.length)
    for (const id of orders)
      expect(await node.client.order(id), `order ${id} on ${node.name}`).toEqual(m.hub().order(id))
  }
}

const arbActions = fc.array(arbAction, { minLength: 8, maxLength: 70, size: 'max' })

describe('device types (properties)', () => {
  it.skipIf(!process.env.FC_REPLAY)('replay', async () => {
    const actions = JSON.parse(
      require('node:fs').readFileSync(process.env.FC_REPLAY as string, 'utf8'),
    )
    await verify(await run(actions, false))
  })

  it('with cuts, losses, duplicates and hub crashes each type ends up with exactly its view', async () => {
    await fc.assert(
      fc.asyncProperty(arbActions, async (actions) => {
        if (process.env.FC_TRACE)
          require('node:fs').writeFileSync(process.env.FC_TRACE, JSON.stringify(actions))
        await verify(await run(actions, false))
      }),
      { seed: SEED, numRuns: RUNS },
    )
  }, 120_000)

  it('on an ordered, lossless channel live devices catch up without reconnecting', async () => {
    await fc.assert(
      fc.asyncProperty(arbActions, async (actions) => verify(await run(actions, true))),
      { seed: SEED, numRuns: RUNS },
    )
  }, 120_000)

  it('a connected device asks for events only once per connection, whatever it does not see', async () => {
    // Every step settles: no message races with the first pull. Skipped events are not gaps.
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.oneof(
            fc.record({ t: fc.constant('open' as const), node: sel }),
            fc.record({ t: fc.constant('add' as const), node: sel, order: sel }),
            fc.record({ t: fc.constant('shift' as const), node: sel }),
            fc.record({ t: fc.constant('audit' as const), node: sel }),
            fc.record({ t: fc.constant('soldOut' as const), node: sel }),
          ),
          { minLength: 5, maxLength: 40 },
        ),
        async (steps) => {
          const interleaved: Action[] = steps.flatMap((s) => [s, { t: 'settle' as const }])
          const r = await run([{ t: 'settle' }, ...interleaved] as Action[], true)
          await verify(r)
          for (const { node } of r.nodes)
            expect(r.pulls.get(node) ?? 0, `pulls of ${node.name}`).toBe(r.connects.get(node) ?? 0)
        },
      ),
      { seed: SEED, numRuns: RUNS },
    )
  }, 120_000)

  it('a waiter that comes back as a register starts again from 0 and gets the cash too', async () => {
    const m = setup()
    const register = m.network.device('caja')
    const phone = m.network.device('tel', undefined, 'waiter')
    await m.network.connectAll()
    const order = newId()
    await phone.create(order, 'OrderOpened', { channel: 'dine_in', table_id: newId(), guests: 1 })
    await register.create(
      newId(),
      'ShiftOpened',
      { register_id: register.deviceId, base: 5 },
      asShift,
    )
    await register.create(
      newId(),
      'ActionAudited',
      { action: 'cash_drawer_tested', target_id: null, detail: null },
      { aggregate_type: 'system' },
    )
    await m.network.settle()
    expect((await phone.client.locals()).map((l) => l.event.aggregate_type)).toEqual(['order'])
    // Same device, now a register (the token's type changes in the hub), with an empty copy.
    const token = m.network.tokens.get('token-tel')
    if (!token) throw new Error('missing token')
    token.type = 'register'
    const again = m.network.device('tel', new MemoryDeviceStore(), 'register')
    await again.connect()
    await m.network.settle()
    expect((await again.client.locals()).map((l) => l.event.aggregate_type).sort()).toEqual([
      'order',
      'register_shift',
      'system',
    ])
    expect((await again.store.cursor()).until).toBe(3)
  })
})
