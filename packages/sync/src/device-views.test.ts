import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { MemoryDeviceStore } from './device/store'
import { eventsOf, item, openOrder, setup } from './testing/setup'

// What each device type receives (closing of phase 1, docs/SYNC.md#suscripciones-por-tipo-de-dispositivo):
// the register everything; a waiter's phone and a kitchen screen neither the cash of the register
// shifts nor the audit, and still know nothing is missing (no pull for every event they skip).

const shift = (node: Awaited<ReturnType<typeof setup>>['network']['nodes'][number], id = newId()) =>
  node
    .create(
      id,
      'ShiftOpened',
      { register_id: node.deviceId, base: 100_000 },
      {
        aggregate_type: 'register_shift',
      },
    )
    .then(() => id)

describe('the events each device type sees', () => {
  for (const store of ['sqlite', 'memory'] as const)
    it(`a waiter and a kitchen screen get the orders but not the register cash (${store})`, async () => {
      const m = setup({ store })
      const register = m.network.device('caja')
      const waiter = m.network.device('ana', undefined, 'waiter')
      const kitchen = m.network.device('cocina', undefined, 'kds')
      await m.network.connectAll()
      // Counts the pulls of the waiter and the screen after connecting: skipping is not a gap.
      let pulls = 0
      for (const node of [waiter, kitchen]) {
        const link = node.link as NonNullable<typeof node.link>
        const receive = link.receive
        link.receive = (raw) => {
          if ((raw as { type?: string }).type === 'pull') pulls += 1
          receive(raw)
        }
      }
      const order = await openOrder(waiter)
      await m.network.settle()
      await shift(register)
      await m.network.settle()
      await waiter.create(order, 'ItemAdded', item())
      await m.network.settle()
      // Two in a row from two more registers (a register has one shift at a time).
      for (const name of ['caja2', 'caja3']) {
        const other = m.network.device(name)
        await other.connect()
        await m.network.settle()
        await shift(other)
      }
      await m.network.settle()
      await waiter.create(order, 'ItemAdded', item())
      await m.network.settle()

      const all = eventsOf(m)
      expect(all).toHaveLength(6)
      const forFloor = all.filter((e) => e.aggregate_type === 'order').map((e) => e.id)
      const confirmed = async (node: typeof register) =>
        (await node.client.locals()).filter((l) => l.status === 'confirmed').map((l) => l.event.id)
      expect(new Set(await confirmed(register))).toEqual(new Set(all.map((e) => e.id)))
      for (const node of [waiter, kitchen]) {
        expect(new Set(await confirmed(node))).toEqual(new Set(forFloor))
        // Its cursor reaches the hub's last sequence: it knows nothing is missing.
        expect((await node.store.cursor()).until).toBe(all.length)
        expect(await node.client.order(order)).toEqual(m.hub().order(order))
      }
      expect(pulls).toBe(0)
    })

  it('a phone that comes back from 0 gets the same view by pull', async () => {
    const m = setup()
    const register = m.network.device('caja')
    await m.network.connectAll()
    const order = await openOrder(register)
    await register.create(order, 'ItemAdded', item())
    await shift(register)
    await m.network.settle()
    const late = m.network.device('luis', new MemoryDeviceStore(), 'waiter')
    await late.connect()
    await m.network.settle()
    expect((await late.client.locals()).map((l) => l.event.id)).toHaveLength(2)
    // The page ended on the shift, which it does not see: its cursor is past its last event.
    expect((await late.store.cursor()).until).toBe(3)
    let pulls = 0
    const link = late.link as NonNullable<typeof late.link>
    const receive = link.receive
    link.receive = (raw) => {
      if ((raw as { type?: string }).type === 'pull') pulls += 1
      receive(raw)
    }
    // The next one says «after 2» (the last it sees): a cursor at 3 is missing nothing.
    await register.create(order, 'ItemAdded', item())
    await m.network.settle()
    expect((await late.client.locals()).map((l) => l.event.id)).toHaveLength(3)
    expect((await late.store.cursor()).until).toBe(4)
    expect(pulls).toBe(0)
  })

  it('a phone that becomes a kitchen screen is told by the hub: its open socket follows the new type', async () => {
    const m = setup()
    const register = m.network.device('caja')
    const tablet = m.network.device('tablet', undefined, 'waiter')
    await m.network.connectAll()
    const order = await openOrder(register)
    await m.network.settle()
    m.network.floor.deviceTypeChanged(tablet.deviceId, 'register')
    // As a register now it receives the register cash on the same socket.
    await shift(register)
    await m.network.settle()
    expect((await tablet.client.locals()).map((l) => l.event.aggregate_type)).toContain(
      'register_shift',
    )
    m.network.floor.deviceTypeChanged(tablet.deviceId, 'kds')
    const other = m.network.device('caja2')
    await other.connect()
    await m.network.settle()
    const before = (await tablet.client.locals()).length
    await shift(other)
    await m.network.settle()
    await register.create(order, 'ItemAdded', item())
    await m.network.settle()
    // As a screen: the order line, not the other register's shift.
    expect(
      eventsOf(m).some(
        (e) => e.aggregate_type === 'register_shift' && e.device_id === other.deviceId,
      ),
    ).toBe(true)
    expect((await tablet.client.locals()).length).toBe(before + 1)
  })

  it('previous_until skips what the type does not see; the register still gets sequence - 1', () => {
    const m = setup()
    const hub = m.hub()
    const at = (sequence: number, aggregate_type: string) =>
      ({ sequence, aggregate_type }) as Parameters<typeof hub.fresh>[0]
    expect(hub.sees('waiter', at(1, 'register_shift'))).toBe(false)
    expect(hub.sees('kds', at(1, 'system'))).toBe(false)
    expect(hub.sees('waiter', at(1, 'order'))).toBe(true)
    expect(hub.sees('waiter', at(1, 'product'))).toBe(true)
    expect(hub.sees('waiter', at(1, 'table'))).toBe(true)
    expect(hub.sees('register', at(1, 'system'))).toBe(true)
  })
})
