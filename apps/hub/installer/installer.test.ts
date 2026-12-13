import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { appVersion, DOWNLOADS } from './build'
import { bundleHub } from './bundle'

// The installed hub runs from a bundle, not from the TypeScript sources: these tests build it and
// start it as the Windows service does (DATA_DIR, APP_DIR, FARO_SETUP, no window), so a
// dependency that does not survive bundling fails here and not on the register PC.

const here = (path: string) => fileURLToPath(new URL(`./${path}`, import.meta.url))
const read = (path: string) => readFileSync(here(path), 'utf8')

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0))
    })
  })

describe('installer files', () => {
  it('reads the app version that names the installer', () => {
    expect(appVersion("export const VERSION_APP = '0.11'\n")).toBe('0.11')
    expect(appVersion(read('../../pos/src/floor/engine.ts'))).toMatch(/^\d+\.\d+$/)
    expect(() => appVersion('const VERSION = 1')).toThrow('VERSION_APP')
  })

  it('pins every download to an https URL and a SHA-256', () => {
    for (const item of Object.values(DOWNLOADS)) {
      expect(item.url).toMatch(/^https:\/\//)
      expect(item.url).toContain(item.version)
      expect(item.sha256).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it('the service and the installer agree on names, port and folders', () => {
    const service = read('faro-hub.xml')
    const nsis = read('faro.nsi')
    expect(service).toContain('<id>faro-hub</id>')
    expect(nsis).toContain('!define SERVICE "faro-hub"')
    // The hub reads these variables (startup.ts and main.ts).
    expect(service).toContain('<env name="DATA_DIR" value="%ProgramData%\\Faro\\data"/>')
    expect(service).toContain('<env name="APP_DIR" value="%BASE%\\app"/>')
    expect(nsis).toContain('StrCpy $Data "$APPDATA\\Faro\\data"')
    expect(read('../src/main.ts')).toContain('const DEFAULT_PORT = 4000')
    expect(nsis).toContain('!define PORT "4000"')
    expect(read('tools/reset-admin.cmd')).toContain('set "DATA_DIR=%ProgramData%\\Faro\\data"')
    // A new register PC waits for the Faro account instead of creating a local restaurant.
    expect(service).toContain('<env name="FARO_SETUP" value="cloud"/>')
  })

  it('copies no data folder from another register PC: a new one downloads it from the cloud', () => {
    const nsis = read('faro.nsi')
    expect(nsis.split('\n').filter((line) => line.includes('CopyFiles'))).toEqual([])
    expect(nsis).not.toMatch(/\$ImportDir|Traer los datos/)
  })
})

describe('bundled hub', () => {
  let dir: string
  let hub: ChildProcess | null = null
  let output = ''

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'faro-bundle-'))
    await bundleHub(join(dir, 'hub'))
    mkdirSync(join(dir, 'app'))
    writeFileSync(join(dir, 'app/index.html'), '<!doctype html><title>Faro</title>')
  }, 120_000)

  afterAll(() => {
    hub?.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  })

  /** What the Windows service sets (`faro-hub.xml`), on a data folder of its own. */
  const service = (data: string, port: number) => ({
    ...process.env,
    DATA_DIR: join(dir, data),
    APP_DIR: join(dir, 'app'),
    NODE_ENV: 'production',
    FARO_SETUP: 'cloud',
    PORT: String(port),
    CLOUD_URL: '',
  })
  /** Development and the other tests: no FARO_SETUP, so an empty folder gets a local restaurant. */
  const local = (data: string, port: number) => ({ ...service(data, port), FARO_SETUP: '' })

  /** Starts `hub.mjs` and waits for its health check to answer. */
  async function startBundled(env: NodeJS.ProcessEnv, port: number) {
    output = ''
    hub = spawn(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', join(dir, 'hub/hub.mjs')],
      { env, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    hub.stdout?.on('data', (chunk) => {
      output += String(chunk)
    })
    hub.stderr?.on('data', (chunk) => {
      output += String(chunk)
    })
    const exited = new Promise<number | null>((resolve) => hub?.once('exit', resolve))
    let health: Response | null = null
    for (let i = 0; i < 100 && !health; i++) {
      health = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null)
      if (!health) await new Promise((r) => setTimeout(r, 200))
    }
    expect(health?.status, output).toBe(200)
    return { health: health as Response, exited }
  }

  /** WinSW stops the service with Ctrl+C, which Node receives as SIGINT. */
  async function stop(exited: Promise<number | null>) {
    hub?.kill('SIGINT')
    expect(await exited, output).toBe(0)
    hub = null
  }

  it('starts like the service on a new PC: serves the app and the installation screen, and stops cleanly', async () => {
    const port = await freePort()
    const { health, exited } = await startBundled(service('data-new', port), port)
    expect(await health.json()).toMatchObject({ status: 'setup', service: 'hub' })
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toContain('<title>Faro</title>')
    expect(await (await fetch(`http://127.0.0.1:${port}/api/setup`)).json()).toMatchObject({
      state: 'setup',
      local: true,
    })
    // No local restaurant, so no admin and no sign-in file: the owner signs in with their Faro
    // account.
    expect(existsSync(join(dir, 'data-new/admin-pin.txt')), output).toBe(false)
    expect(output).not.toMatch(/Password:/)
    await stop(exited)
  }, 60_000)

  it('without FARO_SETUP (development) an empty folder still gets a local admin, in a file', async () => {
    const port = await freePort()
    const { health, exited } = await startBundled(local('data', port), port)
    expect(await health.json()).toMatchObject({ status: 'ok', service: 'hub' })
    for (let i = 0; i < 50 && !output.includes('Hub running'); i++)
      await new Promise((r) => setTimeout(r, 100))
    // With no window, the new admin's details go to a file, never to the log.
    expect(existsSync(join(dir, 'data/admin-pin.txt')), output).toBe(true)
    expect(output).not.toMatch(/Password:/)
    await stop(exited)
  }, 60_000)

  it('gives the admin a new password with the hub stopped', () => {
    const before = readdirSync(join(dir, 'data'))
    const result = spawnSync(
      process.execPath,
      ['--disable-warning=ExperimentalWarning', join(dir, 'hub/reset.mjs')],
      { env: local('data', 1), encoding: 'utf8' },
    )
    expect(result.status, result.stderr).toBe(0)
    const created = readdirSync(join(dir, 'data')).filter((f) => !before.includes(f))
    expect(created.some((f) => /^reset-.*\.txt$/.test(f))).toBe(true)
  })
})
