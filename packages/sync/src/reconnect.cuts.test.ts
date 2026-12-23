import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { MemoryStore } from './hub/store'
import { BATCH_SIZE, type DeviceMessage } from './protocol'
import type { NetNode, SimulatedNetwork } from './testing/network'
import { item, openOrder, seeTheSame, setup } from './testing/setup'

// A device sends nothing until the hub greets it. Wherever the connection drops around `hello`,
// `welcome` and `result`, nothing stays unsent and nothing is stored twice.

/** Delivers one message of the node, to the hub first; false when nothing is in flight. */
async function step(network: SimulatedNetwork, node: NetNode) {
  const moved =
    (await network.deliverOne(node, 'to_hub')) || (await network.deliverOne(node, 'to_device'))
  await node.client.ready()
  return moved
}

/** Reconnects, records `during` before the hub answers, and cuts after `steps` messages. */
async function reconnectAndCut(
  network: SimulatedNetwork,
  node: NetNode,
  steps: number,
  during: () => Promise<unknown>,
) {
  await node.connect()
  await during()
  // Only the greeting is in flight: the batch waits for `welcome`.
  expect(node.toHub.map((m) => m.type)).toEqual(['hello'])
  for (let i = 0; i < steps; i++) await step(network, node)
  node.disconnect()
}

/** The ids in the batches waiting to reach the hub. */
const inFlight = (node: NetNode) =>
  node.toHub
    .filter((m): m is Extract<DeviceMessage, { type: 'push' }> => m.type === 'push')
    .flatMap((m) => m.events.map((e) => (e as { id: string }).id))

describe('cuts while reconnecting with many events saved offline', () => {
  // 0: `hello` lost; 1: `welcome` lost; 2: `pull` and first batch lost; 4: `result` lost; the
  // rest: halfway through the echoes and the following batches.
  it.each([0, 1, 2, 3, 4, 5, 6, BATCH_SIZE + 6, 2 * BATCH_SIZE + 9])(
    'cut after %i messages: everything arrives once',
    async (steps) => {
      const m = setup()
      const ana = m.network.device('ana')
      const orders: string[] = []
      const record = async () => orders.push(await openOrder(ana, newId(), null))
      for (let i = 0; i < 2 * BATCH_SIZE + 5; i++) await record()

      await reconnectAndCut(m.network, ana, steps, record)
      await ana.connect()
      await record()
      while (await step(m.network, ana)) {
        // Never the same event twice among what is in flight on one connection.
        expect(new Set(inFlight(ana)).size).toBe(inFlight(ana).length)
      }

      const stored = m.store.eventsSince(0, 10_000)
      expect(stored).toHaveLength(orders.length)
      expect(stored.map((e) => e.aggregate_id)).toEqual(orders)
      expect(m.db.prepare('SELECT count(*) AS n FROM rejected_events').get()?.n).toBe(0)
      await seeTheSame(m.hub(), stored, [ana], orders.slice(0, 3))
    },
  )
})

describe('cuts while reconnecting to a restored hub', () => {
  it.each([0, 1, 2, 3, 4, 5, 6])(
    'cut after %i messages: what was recorded meanwhile is not rejected nor doubled',
    async (steps) => {
      const m = setup({ store: 'memory' })
      const ana = m.network.device('ana')
      await m.network.connectAll()
      const order = await openOrder(ana)
      await m.network.settle()
      const backup = structuredClone((m.store as MemoryStore).events)
      for (let i = 0; i < 3; i++) await ana.create(order, 'ItemAdded', item())
      await m.network.settle()

      ana.disconnect()
      const restored = new MemoryStore()
      restored.events = backup
      m.status.instance = 'hub-2'
      m.network.floor = m.createFloor(restored)
      // Made knowing sequence 4, which the restored hub does not have: sent before `welcome` it
      // would be refused for that.
      const add = () => ana.create(order, 'ItemAdded', item())
      await reconnectAndCut(m.network, ana, steps, add)
      await m.network.connectAll()

      expect(restored.rejections).toEqual([])
      const stored = restored.eventsSince(0, 100)
      expect(stored).toHaveLength(5)
      await seeTheSame(m.hub(), stored, [ana], [order])
    },
  )
})

describe('a revoked device with more than one batch pending', () => {
  it('is greeted and hands everything over to quarantine', async () => {
    const m = setup()
    const ana = m.network.device('ana')
    for (let i = 0; i < BATCH_SIZE + 3; i++) await openOrder(ana, newId(), null)
    m.network.advance(60_000)
    const connection = m.network.tokens.get('token-ana')
    if (connection) connection.revokedAt = m.network.isoTime()

    await m.network.connectAll()

    expect(await ana.client.pendingList()).toBe(0)
    const statuses = (await ana.client.locals()).map((l) => l.status)
    expect(new Set(statuses)).toEqual(new Set(['quarantine']))
    expect(m.db.prepare('SELECT count(*) AS n FROM quarantined_events').get()?.n).toBe(
      BATCH_SIZE + 3,
    )
  })
})
