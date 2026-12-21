import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { currentVersion, type SqliteDatabase } from '@pos/db'
import type { FloorSync } from '@pos/sync'
import { phoneAddresses } from './addresses'
import { CloudConnection, checkCloudUrl, DEFAULT_CLOUD_URL } from './cloud/connection'
import { readSnapshots } from './cloud/snapshots'
import { CashDrawer } from './printing/cash-drawer'
import { PrintQueue } from './printing/queue'
import { jobsForEvent } from './printing/tickets'
import { RemoteActions } from './remote/actions'
import { createAppServer } from './server'
import { type Installed, SetupCloud } from './setup/install'
import { createSetupServer } from './setup/server'
import {
  adminLines,
  dataDirOf,
  hubInstance,
  openData,
  prepareAccess,
  prepareSync,
  showPins,
  timeZoneOf,
} from './startup'

const DEFAULT_PORT = 4000
const ADMIN_PIN_FILE = 'admin-pin.txt'
// They can be changed with environment variables; the e2e tests use their own folders so as not
// to overwrite the app or the data of a hub that is serving real phones.
const appDir = process.env.APP_DIR || fileURLToPath(new URL('../../pos/dist', import.meta.url))
const dataDir = dataDirOf()

function readPort(): number {
  const value = process.env.PORT
  if (value === undefined) return DEFAULT_PORT
  const port = Number(value)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid PORT: "${value}". Use a number between 1 and 65535.`)
    process.exit(1)
  }
  return port
}

/** Opens the database exclusively (one hub per data folder) and brings it to the latest version. */
function prepareDatabase(): SqliteDatabase {
  try {
    const { db: base, appliedMigrations } = openData(dataDir)
    console.log(
      appliedMigrations.length > 0
        ? `Database updated to version ${currentVersion(base)}.`
        : `Database at version ${currentVersion(base)}.`,
    )
    return base
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.error(`Could not open the hub database: ${detail}`)
    process.exit(1)
  }
}

/** Restaurant, roles, admin and the PIN key (task 0.7). */
function prepareAll(db: SqliteDatabase) {
  try {
    // The floor is created after access, but a device revocation must reach it.
    let floor: FloorSync | null = null
    // For now the alert to the admin goes to the hub window; with the register (Phase 1), to its
    // screen.
    const access = prepareAccess(
      db,
      dataDir,
      (alert) => console.warn(`⚠ Security: ${alert}`),
      (deviceId, revokedAt) => floor?.revoke(deviceId, revokedAt),
    )
    // Sessions the access service closes by itself (a temporary password of this PC forgotten):
    // their devices leave them at once.
    access.access.onSessionsClosed((ids) => floor?.closeSessions(ids))
    // A device that changes type (register, kitchen screen) receives what the new type sees.
    access.access.onDeviceTypeChanged((id, type) => floor?.deviceTypeChanged(id, type))
    const timeZone = timeZoneOf(db, access.restaurantId)
    // Tickets left in the queue before the hub was closed are printed on startup.
    const queue = new PrintQueue({
      db,
      restaurantId: access.restaurantId,
      onChange: (statuses) => floor?.notifyPrinters(statuses),
      onFailure: (error) => console.error('The print queue failed:', error),
    })
    const tickets = { db, restaurantId: access.restaurantId, timeZone }
    // The cash drawer opens on its own when cash goes in or out (task 1.13).
    const drawer = new CashDrawer({
      db,
      restaurantId: access.restaurantId,
      onFailure: (error) => console.error('The cash drawer did not open:', error),
    })
    // The owner's panel acting on the location (task 1.11d, ADR-020): commands through the cloud's
    // channel and the waiters' remote authorization requests.
    let cloud: CloudConnection | null = null
    const catalogVersion = () =>
      Number(
        db
          .prepare("SELECT value FROM counters WHERE restaurant_id = ? AND name = 'catalog'")
          .get(access.restaurantId)?.value ?? 0,
      )
    const remote = new RemoteActions({
      db,
      restaurantId: access.restaurantId,
      access: access.access,
      floor: () => floor,
      connected: () => cloud?.channelConnected() ?? false,
      onReport: () => cloud?.reporter?.wake(),
      onStaffChange: () => {
        floor?.notifyCatalog(catalogVersion())
        cloud?.checkSnapshots()
      },
      onFailure: (error) => console.error('A remote action failed:', error),
    })
    // A command left halfway by a stop whose time is over: it ends as interrupted.
    remote.recover()
    // Each event the hub saves goes up to the cloud right away; without internet it waits in the
    // hub and goes up when it comes back (ADR-016).
    cloud = new CloudConnection({
      db,
      restaurantId: access.restaurantId,
      dataDir,
      instance: hubInstance(dataDir),
      url: process.env.CLOUD_URL || undefined,
      onStatus: (status) => floor?.notifyCloud(status),
      onFailure: (error) => console.error('Uploading to the cloud failed:', error),
      // The menu, the configuration and the staff for the owner's panel (docs/PANEL.md).
      snapshots: () => readSnapshots(db, access.restaurantId),
      // The people's Faro accounts and their passwords (ADR-019).
      access: access.access,
      remote: { actions: remote },
      // The cloud owns the menu, the configuration and the staff (task 1.11b, ADR-021): what
      // changed comes down, and the devices fetch the menu again.
      records: {
        photosDir: join(dataDir, 'photos'),
        // A table the panel archived while it has an open order here stays until it closes.
        occupiedTable: (tableId) => floor?.hasOpenOrder(tableId) ?? false,
        onApplied: ({ version, sessionIds }) => {
          floor?.notifyCatalog(version)
          if (sessionIds.length > 0) floor?.closeSessions(sessionIds)
          cloud?.checkSnapshots()
        },
      },
    })
    floor = prepareSync(
      db,
      dataDir,
      access.restaurantId,
      access.access,
      (error, id) => console.error(`An event made the hub fail and was rejected (${id}):`, error),
      {
        // Inside the event's transaction; the queue starts once it has been saved.
        onSave: (event, changes) => {
          if (jobsForEvent(tickets, event, changes) > 0) setImmediate(() => queue.wake())
          setImmediate(() => cloud?.uploader.wake())
          // Once saved: the drawer must not open for a payment that was not stored.
          setImmediate(() => drawer.afterSave(event))
        },
        onSaveFailure: (error, id) => {
          console.error(`Could not build the ticket for event ${id}:`, error)
          queue.unbuiltTicket()
        },
      },
    )
    queue.wake()
    floor.notifyCloud(cloud.status())
    cloud.uploader.wake()
    return { ...access, floor, queue, drawer, timeZone, cloud, remote }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    console.error(`Could not prepare the hub's access: ${detail}`)
    process.exit(1)
  }
}

/**
 * A register PC installed with the Windows installer (`FARO_SETUP=cloud`) and still without a
 * restaurant: it serves the installation screen until someone signs in with their Faro account and
 * the cloud gives it the location (task 1.12, ADR-018). Elsewhere (development, tests) an empty
 * folder creates a new local restaurant, as before.
 */
async function setUpFromCloud(db: SqliteDatabase, port: number): Promise<Installed | null> {
  const empty = !db.prepare('SELECT 1 FROM restaurants LIMIT 1').get()
  if (!empty || process.env.FARO_SETUP !== 'cloud') return null
  const url = checkCloudUrl(process.env.CLOUD_URL || DEFAULT_CLOUD_URL)
  let done: (installed: Installed) => void = () => {}
  const installed = new Promise<Installed>((resolve) => {
    done = resolve
  })
  const setup = createSetupServer({
    db,
    dataDir,
    cloud: new SetupCloud({ url }),
    instance: hubInstance(dataDir),
    appDir,
    onInstalled: (result) => done(result),
    logger: true,
  })
  const stop = async () => {
    await setup.close()
    db.close()
    process.exit(0)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  try {
    await setup.listen({ host: '0.0.0.0', port })
  } catch (error) {
    console.error('Could not start the hub:', error)
    process.exit(1)
  }
  console.log(
    `\nThis register PC has no restaurant yet. Open http://127.0.0.1:${port} on this PC and sign in with your Faro account.`,
  )
  const result = await installed
  await setup.close()
  process.removeListener('SIGINT', stop)
  process.removeListener('SIGTERM', stop)
  console.log(`Installed from the cloud: ${result.restaurant} (${result.location}).`)
  return result
}

const port = readPort()
const db = prepareDatabase()
await setUpFromCloud(db, port)
const { access, restaurantId, floor, queue, drawer, timeZone, cloud, remote, admin, alerts } =
  prepareAll(db)
const app = createAppServer({
  appDir,
  diagnostics: { dataDir },
  access,
  sync: { floor, onFailure: (error) => console.error('Sync failed:', error) },
  catalog: {
    db,
    restaurantId,
    access,
    // Menu, floor plan, staff and roles: the devices fetch them again and the cloud gets its copy.
    onChange: (version) => {
      floor.notifyCatalog(version)
      cloud.checkSnapshots()
    },
    occupiedTable: (tableId) => floor.hasOpenOrder(tableId),
    photosDir: join(dataDir, 'photos'),
    members: cloud.members ?? undefined,
    onSessionsClosed: (ids) => floor.closeSessions(ids),
    records: cloud.records ?? undefined,
  },
  printOptions: {
    db,
    restaurantId,
    access,
    queue,
    timeZone,
    // Kitchen, printers and register configuration.
    onChange: (version) => {
      floor.notifyCatalog(version)
      cloud.checkSnapshots()
    },
    drawer,
    // The drawer tested, a ticket discarded, a Z report reprinted (`ActionAudited`).
    audit: (event) => floor.audit(event),
    tipPoolDays: () => floor.tipPoolDays(),
    submit: (connection, events) => floor.submit(connection, events),
    allowLocal: process.env.TEST_PRINTER === '1',
    records: cloud.records ?? undefined,
    isHubDevice: (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1',
    // The days before what this PC brought when it was installed from the cloud (task 1.11c-3).
    earlierReport: (from, until) => cloud.earlierReport(from, until),
  },
  cloud: { access, cloud },
  remote,
  dbVersion: currentVersion(db),
  addresses: () => phoneAddresses(port),
  logger: true,
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    queue.stop()
    cloud.stop()
    remote.stop()
    await app.close()
    // Together: a stuck USB print and a drawer pulse must fit in the service's stop time.
    await Promise.all([queue.ready(), drawer.idle()])
    await cloud.idle()
    db.close()
    process.exit(0)
  })
}

try {
  await app.listen({ host: '0.0.0.0', port: port })
} catch (error) {
  if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Is the hub already open in another window?`)
  } else {
    console.error('Could not start the hub:', error)
  }
  process.exit(1)
}

if (!existsSync(appDir)) {
  console.warn('\n⚠ The app is not built: run `pnpm --filter @pos/app build` and restart the hub.')
}

for (const alert of alerts) console.warn(`⚠ ${alert}`)
const adminData = adminLines(admin)
if (adminData.length > 0)
  showPins(dataDir, {
    consoleLines: [
      '\nAdmin (to sign in at the register):',
      ...adminData,
      'Write it down somewhere safe: it is not shown again.',
    ],
    file: ADMIN_PIN_FILE,
    content: `${adminData.join('\n')}\n`,
    alert: (route) =>
      `\nThe admin's sign-in details were saved to ${route}: write them down and delete that file.`,
  })

console.log('\nHub running. Open it on the devices on the same network:')
for (const address of phoneAddresses(port)) console.log(`  ${address}`)
