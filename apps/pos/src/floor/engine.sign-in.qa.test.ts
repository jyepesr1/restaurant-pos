import 'fake-indexeddb/auto'
import { newId } from '@pos/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type Device, Floor, type Session } from './engine'
import { DeviceDatabase } from './store'
import { testCatalog } from './testing'

// QA of sign-in against the tab lock: the lock lost while the answer is saved, a new register
// whose cursor must stay untouched, and a lost sign-in that leaves no session behind.

const floors: Floor[] = []
const databases: DeviceDatabase[] = []
afterEach(async () => {
  for (const f of floors.splice(0)) f.simulateOffline(true)
  vi.unstubAllGlobals()
  await new Promise((r) => setTimeout(r, 10))
  for (const d of databases.splice(0)) await d.delete()
})

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

interface Call {
  url: string
  // biome-ignore lint/suspicious/noExplicitAny: free reading of what the device sent
  body: Record<string, any>
}

function fakeHub(respond: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const call = { url, body: init?.body ? JSON.parse(String(init.body)) : {} }
      calls.push(call)
      if (url === '/api/catalog') return json(testCatalog())
      return respond(call)
    }),
  )
  return calls
}

const device: Device = { deviceId: newId(), token: 'token-ana', name: 'Ana', type: 'waiter' }
function fakeLocks(): LockManager {
  let holder: { reject: (e: unknown) => void } | null = null
  return {
    request: (
      _n: string,
      options: { ifAvailable?: boolean; steal?: boolean },
      job: (lock: object | null) => Promise<void> | undefined,
    ) =>
      new Promise<void>((resolve, reject) => {
        if (holder && options.ifAvailable) {
          void job(null)
          resolve()
          return
        }
        if (holder && options.steal) {
          const stolen = holder
          holder = null
          stolen.reject(new DOMException('Lock broken by another request', 'AbortError'))
        }
        holder = { reject }
        void job({})?.then(resolve, reject)
      }),
  } as unknown as LockManager
}

const answer = (secret: string) =>
  json(
    {
      device: { device_id: newId(), token: 'token-nuevo', name: 'Caja', type: 'register' },
      type: 'register',
      session_id: newId(),
      secret,
      user: { id: newId(), name: 'Carla', role: 'Cajero' },
      permissions: ['record_payment'],
    },
    201,
  )

async function setup(opts: { paired: boolean }) {
  const locks = fakeLocks()
  const calls = fakeHub((c) => (c.url === '/api/sign-in' ? answer('secreto-tarde') : json({}, 204)))
  const db = new DeviceDatabase(`prueba-${newId()}`)
  databases.push(db)
  await db.saveSetting('catalog', testCatalog())
  if (opts.paired) await db.saveSetting('device', device)
  let opened = 0
  const tab = () => {
    const f = new Floor({
      db,
      locks,
      open: () => {
        opened++
        return { send: vi.fn(), close: vi.fn() }
      },
    })
    floors.push(f)
    return f
  }
  return { db, calls, tab, opened: () => opened }
}

describe('sign-in and the tab lock', () => {
  it('the lock lost while the device and session are being saved: it throws, starts no sync and the hub session is closed', async () => {
    const s = await setup({ paired: false })
    const a = s.tab()
    await a.load()
    const b = s.tab()
    await b.load()
    let openedAfterTakeOver = -1
    const real = s.db.changeSettings.bind(s.db)
    vi.spyOn(s.db, 'changeSettings').mockImplementationOnce(async (keys, change) => {
      await b.takeOverTab()
      await vi.waitFor(() => expect(a.snapshot().otherTab).toBe(true))
      openedAfterTakeOver = s.opened()
      return real(keys, change)
    })
    await expect(
      a.signIn({ email: 'carla@spritz.co', password: 'una-clave-larga' }),
    ).rejects.toMatchObject({ code: 'other_tab' })
    expect(openedAfterTakeOver).toBeGreaterThanOrEqual(0)
    expect(s.opened()).toBe(openedAfterTakeOver)
    expect(a.snapshot().session).toBeNull()
    // Taken over before the transaction wrote: the shared settings stay as the other tab has them.
    expect(await s.db.readSetting('device')).toBeUndefined()
    expect(await s.db.readSetting('session')).toBeUndefined()
    await vi.waitFor(() =>
      expect(s.calls.some((c: { url: string }) => c.url === '/api/sessions/close')).toBe(true),
    )
  })

  it('a quiet sign-in saves the device, the session and the zeroed cursor together, and syncs', async () => {
    const s = await setup({ paired: false })
    await s.db.saveSetting('cursor', { instance: 'vieja', until: 77 })
    const a = s.tab()
    await a.load()
    await a.signIn({ email: 'carla@spritz.co', password: 'una-clave-larga' })
    expect((await s.db.readSetting<Device>('device'))?.type).toBe('register')
    expect((await s.db.readSetting<Session>('session'))?.secret).toBe('secreto-tarde')
    expect(await s.db.readSetting<{ until: number }>('cursor')).toMatchObject({ until: 0 })
    expect(s.opened()).toBeGreaterThan(0)
  })

  it('the lock lost before the answer arrives leaves the old cursor untouched', async () => {
    const s = await setup({ paired: false })
    await s.db.saveSetting('cursor', { instance: 'vieja', until: 77 })
    let release: (r: Response) => void = () => {}
    vi.mocked(fetch).mockImplementation((async (url: string) =>
      url === '/api/sign-in'
        ? new Promise<Response>((r) => {
            release = r
          })
        : url === '/api/catalog'
          ? json(testCatalog())
          : json({}, 204)) as never)
    const a = s.tab()
    await a.load()
    const pending = a.signIn({ email: 'carla@spritz.co', password: 'una-clave-larga' })
    await vi.waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0))
    const b = s.tab()
    await b.load()
    await b.takeOverTab()
    await vi.waitFor(() => expect(a.snapshot().otherTab).toBe(true))
    release(answer('secreto-tarde'))
    await expect(pending).rejects.toMatchObject({ code: 'other_tab' })
    expect(await s.db.readSetting<{ until: number }>('cursor')).toMatchObject({ until: 77 })
    expect(await s.db.readSetting('session')).toBeUndefined()
  })
})
