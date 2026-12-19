import { existsSync } from 'node:fs'
import fastifyStatic from '@fastify/static'
import fastifyWebsocket from '@fastify/websocket'
import Fastify, { type FastifyInstance } from 'fastify'
import { accessRoutes } from './access/routes'
import type { AccessService } from './access/service'
import { staffRoutes } from './access/staff-routes'
import { type CatalogOptions, catalogRoutes } from './catalog'
import { type CloudRouteOptions, cloudRoutes } from './cloud/routes'
import { type DiagnosticsOptions, diagnosticsRoutes } from './diagnostics'
import { registerStatusRoutes } from './printing/register-status'
import { type PrintingOptions, printingRoutes } from './printing/routes'
import type { RemoteActions } from './remote/actions'
import { remoteRoutes } from './remote/routes'
import { reportRoutes } from './reports/routes'
import { reviewRoutes } from './review/routes'
import { type SyncOptions, syncRoutes } from './sync'

export interface ServerOptions {
  /** Folder with the built app (`apps/pos/dist`). Without it, the hub only exposes the API. */
  appDir?: string
  /** Without this option the diagnostics routes are not exposed. */
  diagnostics?: DiagnosticsOptions
  /** Without this option pairing, sessions and authorizations are not exposed. */
  access?: AccessService
  /** Without this option there is no sync WebSocket. */
  sync?: SyncOptions
  /** Without this option the catalog is not served and staff is not managed. */
  catalog?: CatalogOptions
  /** Without this option there are no printers, ticket queue or kitchen screens (ADR-015). */
  printOptions?: PrintingOptions
  /** Without this option the register PC cannot be connected to the cloud (task 1.11). */
  cloud?: CloudRouteOptions
  /** The owner's panel acting on the location (task 1.11d): remote authorization requests. */
  remote?: RemoteActions
  /** Database version, to show it in the health check. */
  dbVersion?: number
  /** Where the phones open the hub (`http://<ip>:<port>`), for the register to show them. */
  addresses?: () => string[]
  logger?: boolean
}

export function createAppServer({
  appDir,
  diagnostics,
  access,
  sync,
  catalog,
  printOptions,
  cloud,
  remote,
  dbVersion,
  addresses,
  logger = false,
}: ServerOptions = {}): FastifyInstance {
  const app = Fastify({ logger })
  // A batch is 100 events of a few hundred bytes: 1 MB is plenty and stops absurd messages.
  app.register(fastifyWebsocket, { options: { maxPayload: 1024 * 1024 } })

  if (diagnostics) {
    app.register(diagnosticsRoutes, diagnostics)
  }
  if (access) {
    app.register(accessRoutes, {
      access,
      members: catalog?.members,
      // A screen that stops being one changes what the stations have: the devices hear it as with
      // the screens of «Cocina e impresoras» (they read the catalog again).
      onDevicesChange: printOptions?.onChange
        ? () => {
            const { db, restaurantId, onChange } = printOptions
            const row = db
              .prepare("SELECT value FROM counters WHERE restaurant_id = ? AND name = 'catalog'")
              .get(restaurantId)
            onChange?.(Number(row?.value ?? 0))
          }
        : undefined,
    })
  }
  if (sync) {
    app.register(syncRoutes, sync)
  }
  if (catalog) {
    app.register(catalogRoutes, catalog)
    app.register(staffRoutes, catalog)
  }
  if (printOptions) {
    app.register(printingRoutes, printOptions)
    app.register(reportRoutes, printOptions)
    app.register(registerStatusRoutes, printOptions)
    app.register(reviewRoutes, printOptions)
  }
  if (cloud) {
    app.register(cloudRoutes, cloud)
  }
  if (remote && access) {
    app.register(remoteRoutes, { access, remote })
  }

  // An internal error is not shown to the device (it could carry SQL or PC paths): it stays in the
  // hub log and the device gets a clear message. Request errors (400, 413) keep their usual
  // response.
  app.setErrorHandler((error, req, reply) => {
    const status = (error as { statusCode?: number }).statusCode ?? 500
    if (status < 500) return reply.send(error)
    req.log.error(error)
    return reply
      .code(500)
      .send({ error: 'internal', message: 'Algo falló en la caja. Intenta de nuevo.' })
  })

  // Each device checks health every few seconds: do not fill the log with that.
  app.get('/api/health', { logLevel: 'silent' }, async () => ({
    status: 'ok',
    service: 'hub',
    time: new Date().toISOString(),
    ...(dbVersion === undefined ? {} : { db_version: dbVersion }),
  }))

  // The app asks it on opening: this hub already has its restaurant (task 1.12).
  app.get('/api/setup', async () => ({ state: 'ready' }))

  if (addresses) {
    app.get('/api/addresses', async () => ({ addresses: addresses() }))
  }

  if (appDir && existsSync(appDir)) {
    app.register(fastifyStatic, { root: appDir })

    // The app is a single page: app routes return index.html. A file that does not exist
    // (e.g. a JS file from an earlier version) responds 404, not HTML.
    app.setNotFoundHandler((req, reply) => {
      const route = req.url.split('?')[0] ?? ''
      const isApi = route === '/api' || route.startsWith('/api/')
      const isFile = /\.[a-z0-9]+$/i.test(route)
      const isRead = req.method === 'GET' || req.method === 'HEAD'

      if (isRead && !isApi && !isFile) {
        return reply.sendFile('index.html')
      }
      return reply.code(404).send({ error: 'No encontrado' })
    })
  }

  return app
}
