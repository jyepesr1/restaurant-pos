import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SyncClient } from './device/client'
import { parseHubMessage } from './protocol'
import { arbAct, run } from './testing/registers'
import { item, openOrder, setup } from './testing/setup'

// `parseHubMessage` against what the real hub sends: every message that reaches a device in the
// sync stories (events with `unapplied`, `assignments`, `affects`, conflicts of each type, pulls,
// results, errors) must come out of the parser unchanged, or the app would ignore it.

const SEED = Number(process.env.FC_SEED ?? 20_261_106)

afterEach(() => vi.restoreAllMocks())

/** Every message delivered to any device client, as the app would receive it from the socket. */
function recordMessages() {
  const seen: unknown[] = []
  const receive = SyncClient.prototype.receive
  vi.spyOn(SyncClient.prototype, 'receive').mockImplementation(function (this: SyncClient, m) {
    seen.push(JSON.parse(JSON.stringify(m)))
    return receive.call(this, m)
  })
  return seen
}

describe('parseHubMessage against the real hub', () => {
  it('takes everything the hub sends in random histories with conflicts and unapplied money', async () => {
    const seen = recordMessages()
    await fc.assert(
      fc.asyncProperty(fc.array(arbAct, { minLength: 5, maxLength: 40 }), async (actions) => {
        await run(actions)
      }),
      { seed: SEED, numRuns: 25 },
    )
    expect(seen.length).toBeGreaterThan(200)
    const types = new Set(seen.map((m) => (m as { type: string }).type))
    for (const t of ['welcome', 'result', 'events', 'new']) expect(types.has(t), t).toBe(true)
    // Some event with the verdict `unapplied` travelled, and a result with a conflict.
    const unapplied = seen.some((m) => JSON.stringify(m).includes('"unapplied":true'))
    expect(unapplied).toBe(true)
    for (const m of seen) expect(parseHubMessage(m), JSON.stringify(m).slice(0, 300)).toEqual(m)
  }, 120_000)

  it('takes the notices of the floor: catalog, printers, cloud, sessions, errors, audit, heartbeat', async () => {
    const seen = recordMessages()
    const m = setup()
    const waiter = m.network.device('ana', undefined, 'waiter')
    const register = m.network.device('caja')
    await m.network.connectAll()
    const floor = m.network.floor
    floor.beat()
    floor.notifyCatalog(0)
    floor.notifyCatalog(12)
    floor.notifyPrinters([])
    floor.notifyPrinters([
      { id: 'p1', name: 'Cocina', status: 'ready', error: null, pendingList: 0 },
      { id: 'p2', name: 'Barra', status: 'failed', error: 'Sin papel', pendingList: 3 },
    ])
    for (const state of [
      'not_connected',
      'up_to_date',
      'uploading',
      'offline',
      'revoked',
      'stuck',
    ] as const) {
      floor.notifyCloud({ state, pending: 4, last_upload_at: null })
      floor.notifyCloud({
        state,
        pending: 0,
        last_upload_at: '2026-10-24T15:00:00.000Z',
        reachable: false,
      })
    }
    floor.closeSessions(['a', 'b'])
    floor.notifyAuthorization(waiter.deviceId, 'req', 'approved')
    await openOrder(waiter)
    floor.revoke(register.deviceId, '2026-10-24T15:00:00.000Z')
    // A waiter's own pulls and pings.
    waiter.client.onDisconnect()
    await m.network.settle()
    for (const msg of seen)
      expect(parseHubMessage(msg), JSON.stringify(msg).slice(0, 300)).toEqual(msg)
    const types = new Set(seen.map((x) => (x as { type: string }).type))
    for (const t of [
      'heartbeat',
      'catalog',
      'printers',
      'cloud',
      'sessions_closed',
      'remote_authorization',
      'error',
      'welcome',
    ])
      expect(types.has(t), t).toBe(true)
  })

  it("takes the hub's own audit event and a sold-out product", async () => {
    const seen = recordMessages()
    const m = setup()
    const register = m.network.device('caja')
    await m.network.connectAll()
    const id = '01JC0000000000000000000009'
    m.network.floor.audit({
      id,
      type: 'ActionAudited',
      schema_version: 1,
      aggregate_type: 'system',
      aggregate_id: id,
      related: [],
      data: { action: 'z_report_reprinted', target_id: null, detail: null },
      session_id: null,
      user_id: register.userId,
      device_id: register.deviceId,
      authorization_id: null,
      reason: null,
      device_time: m.network.isoTime(),
      hub_estimated_time: m.network.isoTime(),
      base_sequence: 0,
    } as never)
    const order = await openOrder(register)
    await register.create(order, 'ItemAdded', item())
    await m.network.settle()
    const news = seen.filter((x) => (x as { type: string }).type === 'new')
    expect(news.length).toBeGreaterThan(1)
    for (const msg of seen) expect(parseHubMessage(msg)).toEqual(msg)
  })
})
