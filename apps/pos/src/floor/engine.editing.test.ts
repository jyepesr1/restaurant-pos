import 'fake-indexeddb/auto'
import { newId } from '@pos/core'
import type { Catalog, Channel } from '@pos/sync'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { editLock, OFFLINE_EDITING, REVOKED_EDITING } from './EditLock'
import { type Device, Floor, type Session } from './engine'
import { DeviceDatabase } from './store'
import { testCatalog } from './testing'

// Editing through the cloud (task 1.11b, ADR-021): each editor sends the catalog version it loaded,
// once, so a record someone else saved meanwhile is a conflict; and without internet the editors
// say why they cannot save. The hub is a fake `fetch`.

const floors: Floor[] = []
const databases: DeviceDatabase[] = []

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  for (const s of floors.splice(0)) s.simulateOffline(true)
  for (const b of databases.splice(0)) await b.delete()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const noNetwork = (): Channel => ({ send: () => {}, close: () => {} })
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const PRODUCT = 'P'.repeat(26)
const OTHER_PRODUCT = 'Q'.repeat(26)

function menu(
  version: number,
  brand: string | null = 'faro',
  photo: string | null = null,
): Catalog {
  return testCatalog({
    version,
    restaurant: { name: 'Prueba', sessionIdleMin: 30, brand },
    categories: [
      {
        id: newId(),
        name: 'Platos',
        stationId: null,
        products: [PRODUCT, OTHER_PRODUCT].map((id) => ({
          id,
          name: id === PRODUCT ? 'Burrata' : 'Pasta',
          description: null,
          favorite: false,
          photo: id === PRODUCT ? photo : null,
          price: 10_000,
          tax: { type: 'inc' as const, rate: 800 },
          variants: [],
          groups: [],
        })),
      },
    ],
  })
}

interface Call {
  httpMethod: string
  route: string
  token: string | null
  body: Record<string, unknown> | null
}
type ApiResponse = Response | Error | Promise<Response | Error>
type Hub = (call: Call) => ApiResponse | undefined

/** Simulated HTTP: `respond` decides each route; whatever it does not decide is a 404. */
function fakeHub(respond: Hub) {
  const calls: Call[] = []
  const fakeFetch = vi.fn(async (route: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>
    const call: Call = {
      httpMethod: String(init.method),
      route,
      token: headers.authorization?.replace('Bearer ', '') ?? null,
      body: init.body ? JSON.parse(String(init.body)) : null,
    }
    calls.push(call)
    const r = await (respond(call) ?? json({ error: 'not_found' }, 404))
    if (r instanceof Error) throw r
    return r
  })
  vi.stubGlobal('fetch', fakeFetch)
  return {
    calls,
    fakeFetch,
    forRoute: (route: string) => calls.filter((l) => l.route === route),
  }
}

const device: Device = {
  deviceId: newId(),
  token: 'token-del-equipo',
  name: 'Caja',
  type: 'register',
}
const oneSession = (fields: Partial<Session> = {}): Session => ({
  sessionId: newId(),
  secret: 'secreto-de-la-sesion',
  user: { id: newId(), name: 'Gloria', role: 'Administrador' },
  permissions: ['edit_catalog', 'manage_users'],
  lastUsed: Date.now(),
  ...fields,
})

async function open(options: { session?: Session | null; catalog?: Catalog | null } = {}) {
  const db = new DeviceDatabase(`prueba-${newId()}`)
  databases.push(db)
  const session = options.session === undefined ? oneSession() : options.session
  const catalog = options.catalog === undefined ? menu(5) : options.catalog
  await db.saveSetting('device', device)
  if (session) await db.saveSetting('session', session)
  if (catalog) await db.saveSetting('catalog', catalog)
  const floor = new Floor({ db, open: noNetwork })
  floors.push(floor)
  await floor.load()
  return { floor, db, session }
}

const editing = (version: number) => ({ version, categories: [], products: [], groups: [] })

describe('the version an editor loaded', () => {
  it('goes with the next save only: a second save without reloading is not checked', async () => {
    const hub = fakeHub((l) => {
      if (l.route === '/api/catalog/editing') return json(editing(7))
      if (l.route === '/api/catalog/changes') return json({ version: 8, changedCount: 1 })
      if (l.route === '/api/catalog') return json(menu(8))
      return undefined
    })
    const { floor } = await open()
    await floor.catalogForEditing()
    const change = { entity: 'products' as const, id: PRODUCT, data: { price: 12_000 } }
    await floor.editCatalog([change])
    await floor.editCatalog([change])
    const [first, second] = hub.forRoute('/api/catalog/changes')
    expect(first?.body?.base_version).toBe(7)
    // The screen did not reload: its own first save must not be a conflict.
    expect(second?.body).not.toHaveProperty('base_version')
  })

  it('the staff, kitchen and register screens send theirs too', async () => {
    const hub = fakeHub((l) => {
      if (l.route === '/api/staff/read') return json({ roles: [], people: [], version: 11 })
      if (l.route === '/api/staff/roles') return json({ id: 'R'.repeat(26) })
      if (l.route === '/api/register/config')
        return json({
          version: 12,
          payment_methods: [],
          custom_methods: [],
          suggested_tip: 1000,
          register_variance_threshold: 0,
          cardTerminals: [],
        })
      if (l.route === '/api/register/tip') return new Response(null, { status: 204 })
      return undefined
    })
    const { floor } = await open()
    await floor.staff()
    await floor.saveRole({ name: 'Bar', permissions: [] })
    await floor.registerConfig()
    await floor.suggestedTip(800)
    expect(hub.forRoute('/api/staff/roles')[0]?.body?.base_version).toBe(11)
    expect(hub.forRoute('/api/register/tip')[0]?.body?.base_version).toBe(12)
  })

  it('a conflict comes back with the hub’s words and keeps the version until a reload', async () => {
    const hub = fakeHub((l) => {
      if (l.route === '/api/catalog/editing') return json(editing(7))
      if (l.route === '/api/catalog/changes')
        return json(
          {
            error: 'conflict',
            code: 'conflict',
            message: 'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
          },
          409,
        )
      return undefined
    })
    const { floor } = await open()
    await floor.catalogForEditing()
    const change = { entity: 'products' as const, id: PRODUCT, data: { price: 12_000 } }
    const attempt = floor.editCatalog([change])
    await expect(attempt).rejects.toBeInstanceOf(ApiError)
    await expect(attempt).rejects.toMatchObject({
      code: 'conflict',
      message: 'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
    })
    // Retrying without reading again is still checked against what the screen saw…
    await floor.editCatalog([change]).catch(() => {})
    expect(hub.forRoute('/api/catalog/changes')[1]?.body).toMatchObject({ base_version: 7 })
    // …and a screen listening reads again (the settings screens do).
    let reloads = 0
    const stop = floor.onConflict(() => reloads++)
    await floor.editCatalog([change]).catch(() => {})
    stop()
    expect(reloads).toBe(1)
  })

  it('without internet the hub’s refusal reaches the screen as it is', async () => {
    const message = 'Sin internet no se puede editar.'
    fakeHub((l) =>
      l.route === '/api/register/tip'
        ? json({ error: 'offline', code: 'offline', message }, 503)
        : undefined,
    )
    const { floor } = await open()
    await expect(floor.suggestedTip(800)).rejects.toMatchObject({ code: 'offline', message })
  })
})

describe('when the editors cannot save', () => {
  const cloud = (state: string, reachable: boolean) =>
    ({ state, pending: 0, reachable }) as unknown as Parameters<typeof editLock>[1]

  it('a register PC of the cloud without internet: read-only, and it says why', () => {
    expect(editLock('connected', cloud('offline', false))).toBe(OFFLINE_EDITING)
    expect(editLock('connected', cloud('up_to_date', false))).toBe(OFFLINE_EDITING)
    expect(editLock('connected', cloud('revoked', true))).toBe(REVOKED_EDITING)
  })

  it('with internet, without the cloud, or without news from the hub: nothing is locked', () => {
    expect(editLock('connected', cloud('up_to_date', true))).toBeNull()
    expect(editLock('connected', cloud('uploading', true))).toBeNull()
    expect(editLock('connected', cloud('not_connected', false))).toBeNull()
    expect(editLock('connected', null)).toBeNull()
    // Without the hub what it last said is stale: the save fails with its own message.
    expect(editLock('disconnected', cloud('offline', false))).toBeNull()
  })
})
