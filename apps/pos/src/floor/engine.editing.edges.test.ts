import 'fake-indexeddb/auto'
import { newId } from '@pos/core'
import type { Catalog, Channel } from '@pos/sync'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Device, Floor, type Session } from './engine'
import { DeviceDatabase } from './store'
import { testCatalog } from './testing'

// Edge cases of the editors' base version (task 1.11b). Editing through the cloud (task 1.11b, ADR-021): each editor sends the catalog version it loaded,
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
const change = { entity: 'products' as const, id: PRODUCT, data: { price: 12_000 } }

describe('re-arming the version an editor loaded', () => {
  it('reloading arms the new version; a second reload replaces it', async () => {
    let version = 7
    const hub = fakeHub((l) => {
      if (l.route === '/api/catalog/editing') return json(editing(version))
      if (l.route === '/api/catalog/changes') return json({ version: version + 1, changedCount: 1 })
      return undefined
    })
    const { floor } = await open()
    await floor.catalogForEditing()
    version = 9
    await floor.catalogForEditing()
    await floor.editCatalog([change])
    await floor.catalogForEditing()
    await floor.editCatalog([change])
    expect(hub.forRoute('/api/catalog/changes').map((c) => c.body?.base_version)).toEqual([9, 9])
  })

  it('a read that fails does not arm anything (and does not leave a stale version)', async () => {
    const hub = fakeHub((l) => {
      if (l.route === '/api/catalog/editing') return json({ error: 'x' }, 500)
      if (l.route === '/api/catalog/changes') return json({ version: 8, changedCount: 1 })
      return undefined
    })
    const { floor } = await open()
    await floor.catalogForEditing().catch(() => {})
    await floor.editCatalog([change])
    expect(hub.forRoute('/api/catalog/changes')[0]?.body).not.toHaveProperty('base_version')
  })

  it('a hub that answers without a version (an older one) arms nothing', async () => {
    const hub = fakeHub((l) => {
      if (l.route === '/api/staff/read') return json({ roles: [], people: [] })
      if (l.route === '/api/staff/roles') return json({ id: 'R'.repeat(26) })
      return undefined
    })
    const { floor } = await open()
    await floor.staff()
    await floor.saveRole({ name: 'Bar', permissions: [] })
    expect(hub.forRoute('/api/staff/roles')[0]?.body).not.toHaveProperty('base_version')
  })

  it('saving a new person sends the same id twice, so the hub can tell it is one', async () => {
    const hub = fakeHub((l) => {
      if (l.route === '/api/staff/people') return json({ id: 'U'.repeat(26), pin: '1234' })
      return undefined
    })
    const { floor } = await open()
    const person = {
      new_id: 'N'.repeat(26),
      name: 'Mario',
      role_id: 'R'.repeat(26),
      active: true,
    } as unknown as Parameters<Floor['saveStaffMember']>[0]
    await floor.saveStaffMember(person)
    await floor.saveStaffMember(person)
    const ids = hub
      .forRoute('/api/staff/people')
      .map((c) => (c.body?.person as { new_id?: string } | undefined)?.new_id)
    expect(ids).toEqual(['N'.repeat(26), 'N'.repeat(26)])
  })

  it('a save that failed for lack of internet keeps the version, so the retry is still checked', async () => {
    let up = false
    const hub = fakeHub((l) => {
      if (l.route === '/api/catalog/editing') return json(editing(7))
      if (l.route === '/api/catalog/changes')
        return up
          ? json({ version: 8, changedCount: 1 })
          : json(
              { error: 'offline', code: 'offline', message: 'Sin internet no se puede editar.' },
              503,
            )
      return undefined
    })
    const { floor } = await open()
    await floor.catalogForEditing()
    await floor.editCatalog([change]).catch(() => {})
    up = true
    await floor.editCatalog([change])
    expect(hub.forRoute('/api/catalog/changes').map((c) => c.body?.base_version)).toEqual([7, 7])
  })
})
