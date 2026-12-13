import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server } from 'node:http'
import { type AddressInfo, createServer } from 'node:net'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { handle } from '@pos/cloud/api'
import { ADMIN, createWorld, type World } from '@pos/cloud/testing'
import { openDatabase } from '@pos/db/node'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { PENDING_FILE } from './install'
import {
  cleanFolders,
  eventIds,
  folder,
  INSTALLED_TABLES,
  Net,
  nothingInstalled,
  ownerOf,
  richOldPc,
  ticketOf,
} from './testing'

// The hub as a real process (task 1.12, ADR-018): `FARO_SETUP=cloud` serves the installation screen
// only from this PC, and a process that dies in the middle of the import (a power cut) leaves the
// database without restaurant, so the next start goes back to installing with what is pending.

const DIR_HUB = fileURLToPath(new URL('../..', import.meta.url))
const NOW = new Date('2026-10-26T15:00:00.000Z')

let world: World
beforeAll(async () => {
  world = await createWorld()
})
beforeEach(() => {
  world.clock.now = NOW
})

const children: ChildProcess[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const c of children.splice(0)) c.kill('SIGKILL')
  for (const s of servers.splice(0)) {
    s.closeAllConnections()
    await new Promise((r) => s.close(r))
  }
  cleanFolders()
})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo
      server.close(() => resolve(port))
    })
  })
}

/** The real cloud API (on embedded Postgres) over local HTTP, where a request can be held. */
async function serveCloud(hold?: (route: string) => Promise<void> | undefined) {
  const requests: string[] = []
  const server = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)
    const route = req.url ?? '/'
    requests.push(`${req.method} ${route}`)
    await hold?.(route)
    const response = await handle(
      new Request(`http://127.0.0.1${route}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        body: body.length > 0 ? body : undefined,
      }),
      { sql: world.sql, adminToken: ADMIN, clock: () => world.clock.now },
    )
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  return { url: `http://127.0.0.1:${port}`, requests }
}

interface Process {
  child: ChildProcess
  output: () => string
  /** Resolves when the output has this text. */
  until: (text: string) => Promise<void>
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

function run(args: string[], env: Record<string, string>): Process {
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', '--import', 'tsx', ...args],
    { cwd: DIR_HUB, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  children.push(child)
  let text = ''
  const waiting: { text: string; resolve: () => void; reject: (e: Error) => void }[] = []
  const check = () => {
    for (const w of [...waiting])
      if (text.includes(w.text)) {
        waiting.splice(waiting.indexOf(w), 1)
        w.resolve()
      }
  }
  const take = (chunk: Buffer) => {
    text += String(chunk)
    check()
  }
  child.stdout?.on('data', take)
  child.stderr?.on('data', take)
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once('exit', (code, signal) => {
      for (const w of waiting.splice(0))
        w.reject(new Error(`The process ended before «${w.text}»:\n${text}`))
      resolve({ code, signal })
    }),
  )
  return {
    child,
    output: () => text,
    exited,
    until: (wanted) =>
      new Promise<void>((resolve, reject) => {
        waiting.push({ text: wanted, resolve, reject })
        check()
      }),
  }
}

async function startHub(dataDir: string, cloudUrl: string, port: number) {
  const hub = run(['src/main.ts'], {
    DATA_DIR: dataDir,
    APP_DIR: join(dataDir, 'no-app'),
    PORT: String(port),
    CLOUD_URL: cloudUrl,
    FARO_SETUP: 'cloud',
  })
  await Promise.race([hub.until('has no restaurant yet'), hub.until('Hub running')])
  return hub
}

const api = async (port: number, route: string, body?: unknown, host = '127.0.0.1') => {
  const r = await fetch(`http://${host}:${port}${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: r.status, body: (await r.json()) as Record<string, unknown> }
}

async function oldPc() {
  const net = new Net(world)
  const old = await richOldPc(world, net)
  const owner = await ownerOf(world, old.m.restaurantId, `p-${old.m.restaurantId}@r.co`)
  const me = await ticketOf(world, owner.email)
  const locationId = me.restaurants.find((r) => r.id === old.m.restaurantId)?.locations[0]
    ?.id as string
  return { old, owner, ticket: me.ticket, restaurantId: old.m.restaurantId, locationId }
}

const readDb = (dataDir: string) => openDatabase(join(dataDir, 'pos.sqlite'))
const empty = Object.fromEntries(INSTALLED_TABLES.map((t) => [t, 0]))

describe('the hub process dies in the middle of the installation', () => {
  it('while downloading: the database has no restaurant, and the next start resumes and installs', async () => {
    const { old, owner, restaurantId, locationId } = await oldPc()
    let held = false
    let reached = () => {}
    const reachedEvents = new Promise<void>((r) => {
      reached = r
    })
    const cloud = await serveCloud((route) => {
      if (!route.startsWith('/v1/hubs/events') || held) return undefined
      held = true
      reached()
      return new Promise<void>(() => {})
    })
    const dataDir = folder('hub-process-')
    const port = await freePort()
    const first = await startHub(dataDir, cloud.url, port)
    expect((await api(port, '/api/setup/sign-in', owner)).status).toBe(200)
    // The install call never returns: the cloud holds the events.
    void fetch(`http://127.0.0.1:${port}/api/setup/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ restaurant_id: restaurantId, location_id: locationId, replace: true }),
    }).catch(() => {})
    await reachedEvents
    first.child.kill('SIGKILL')
    await first.exited

    const db = readDb(dataDir)
    expect(nothingInstalled(db)).toEqual(empty)
    db.close()
    const pending = JSON.parse(readFileSync(join(dataDir, PENDING_FILE), 'utf8'))
    expect(pending).toMatchObject({ stage: 'download', restaurant: { id: restaurantId } })

    // Next start: back to the installation, with what is pending, and no sign-in needed.
    const second = await startHub(dataDir, cloud.url, port)
    const state = await api(port, '/api/setup')
    expect(state.body).toMatchObject({ state: 'setup', local: true, session: null })
    expect(state.body.pending).toMatchObject({ sign_in: false })
    expect((await api(port, '/api/catalog')).status).toBe(503)
    const resumed = await api(port, '/api/setup/resume', {})
    expect(resumed.status).toBe(200)
    await second.until('Hub running')
    expect((await api(port, '/api/health')).body).toMatchObject({ service: 'hub' })
    second.child.kill('SIGKILL')
    await second.exited
    const done = readDb(dataDir)
    expect(eventIds(done, restaurantId)).toEqual(eventIds(old.m.db, restaurantId))
    expect(existsSync(join(dataDir, PENDING_FILE))).toBe(false)
    done.close()
  }, 120_000)

  const store = (n: number) => n
  for (const killAt of [
    { table: 'users', nth: 2, what: 'the second person' },
    { table: 'events', nth: 5, what: 'the fifth event' },
    { table: 'events', nth: store(0), what: 'the last event' },
  ]) {
    it(`killed while saving ${killAt.what}: nothing stays, and the next start installs the whole copy`, async () => {
      const { old, restaurantId, locationId, ticket } = await oldPc()
      const total = eventIds(old.m.db, restaurantId).length
      const cloud = await serveCloud()
      const dataDir = folder('hub-process-')
      const crash = run(
        [
          'src/setup/setup.crash.child.ts',
          dataDir,
          cloud.url,
          ticket,
          restaurantId,
          locationId,
          killAt.table,
          String(killAt.nth === 0 ? total : killAt.nth),
        ],
        {},
      )
      const end = await crash.exited
      expect(crash.output()).not.toContain('NOT KILLED')
      expect(end.signal).toBe('SIGKILL')

      // The transaction never committed: the file has no restaurant and no half-saved rows.
      const db = readDb(dataDir)
      expect(nothingInstalled(db)).toEqual(empty)
      expect(db.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
      db.close()
      expect(existsSync(join(dataDir, PENDING_FILE))).toBe(true)

      const port = await freePort()
      const next = await startHub(dataDir, cloud.url, port)
      expect((await api(port, '/api/setup')).body.pending).toMatchObject({ sign_in: false })
      expect((await api(port, '/api/setup/resume', {})).status).toBe(200)
      await next.until('Hub running')
      next.child.kill('SIGKILL')
      await next.exited
      const done = readDb(dataDir)
      expect(eventIds(done, restaurantId)).toEqual(eventIds(old.m.db, restaurantId))
      expect(done.prepare('SELECT count(*) AS n FROM users').get()?.n).toBe(
        old.m.db.prepare('SELECT count(*) AS n FROM users').get()?.n,
      )
      done.close()
    }, 120_000)
  }
})

describe('FARO_SETUP=cloud only answers from this same PC', () => {
  it('from 127.0.0.1 it installs; from the PC network address the setup routes are refused', async () => {
    const cloud = await serveCloud()
    const dataDir = folder('hub-process-')
    const port = await freePort()
    const hub = await startHub(dataDir, cloud.url, port)
    const lan = Object.values(networkInterfaces())
      .flat()
      .find((i) => i?.family === 'IPv4' && !i.internal)?.address
    // Everything else says the PC is not installed yet.
    expect((await api(port, '/api/setup')).body).toMatchObject({ local: true, state: 'setup' })
    expect((await api(port, '/api/devices')).status).toBe(503)
    if (lan) {
      const outside = await api(port, '/api/setup/sign-in', { email: 'a@b.co', password: 'x' }, lan)
      expect(outside.status).toBe(403)
      expect(outside.body.error).toBe('only_here')
      expect((await api(port, '/api/setup/resume', {}, lan)).status).toBe(403)
      const state = await api(port, '/api/setup', undefined, lan)
      expect(state.body).toMatchObject({ local: false, session: null })
    }
    // From this PC it does answer (a wrong password: the cloud refuses, not the hub).
    const here = await api(port, '/api/setup/sign-in', { email: 'a@b.co', password: 'x' })
    expect(here.status).toBe(401)
    hub.child.kill('SIGKILL')
    await hub.exited
  }, 60_000)
})
