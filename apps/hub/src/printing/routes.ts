import {
  EditConflict,
  EditError,
  fullConfig,
  MAX_SUGGESTED_TIP,
  MAX_VARIANCE_THRESHOLD,
  newId,
  PaymentMethod,
  type Permission,
  PrintLogo,
  percentText,
  SETTINGS_OPERATIONS,
  type Secrets,
  type TipDays,
} from '@pos/core'
import type { SqliteDatabase } from '@pos/db'
import { CODE_PAGES } from '@pos/printing'
import type { Connection, EventResult } from '@pos/sync'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { ZodError, z } from 'zod'
import { type Author, updateVersioned } from '../access/records'
import { type AccessService, forbidden } from '../access/service'
import { type Audit, auditedAction, recordAudit } from '../audit'
import type { EarlierReport } from '../cloud/connection'
import { EditRefused, OfflineError } from '../cloud/records'
import { type CloudEditor, editRecords } from '../records/edit'
import { catalogVersion } from '../records/local'
import { CashDrawer } from './cash-drawer'
import type { PrintQueue, PrintTest } from './queue'
import { PrinterError } from './transport'
import { listWindowsPrinters, type WindowsPrinter } from './windows-print'

// Kitchen and printers (ADR-015): which printer and which screen each station gets, the test
// page, the queue of what has not printed and turning a device into a kitchen screen. Everything
// requires a device with a token and a session with permission; the session goes in the body,
// as everywhere else.

export interface PrintingOptions {
  db: SqliteDatabase
  restaurantId: string
  access: AccessService
  queue: PrintQueue
  timeZone: string
  /** Something devices read with the menu changed (stations, screens, times). */
  onChange?: (version: number) => void
  clock?: () => string
  /**
   * Accepts printers on this same machine (127.0.0.1) and on any port: only for the test
   * printer (`TEST_PRINTER=1`). At the location, only private IPs and ports 9100 to 9109.
   */
  allowLocal?: boolean
  /** Whether the request comes from the hub's own PC (that machine is not turned into a screen). */
  isHubDevice?: (ip: string) => boolean
  /** The cash drawer (task 1.13); by default, one that sends like the queue does. */
  drawer?: CashDrawer
  /** The printers installed in Windows, or `null` if the hub is not on Windows. */
  windowsPrinters?: () => Promise<WindowsPrinter[] | null>
  /** The cloud, owner of the data (task 1.11b): connected, the edits go there. */
  records?: CloudEditor
  /**
   * The reports of the days before what a PC installed from the cloud has (task 1.11c-3): asked to
   * the cloud. Without it, the report covers only the days this PC has, and says so.
   */
  earlierReport?: (from: string, until: string) => Promise<EarlierReport>
  /**
   * Records a sensitive action without an event of its own (`ActionAudited`: the drawer tested, a
   * ticket discarded, a Z report reprinted). Without it, nothing is recorded (tests).
   */
  audit?: Audit
  /**
   * What each business day still has to pay out of the tip pool (the hub keeps the events in
   * memory); without it, read from the stored events.
   */
  tipPoolDays?: () => TipDays
  /**
   * Takes events as if that device had sent them (the floor checks, saves and tells the devices):
   * a held payment rescued at the close. Without it, rescuing is not available (503).
   */
  submit?: (connection: Connection, events: readonly unknown[]) => EventResult[]
}

// The printer address rules are shared with the cloud (task 1.11b): they live in `@pos/core`.
export { validAddress, validWindowsName } from '@pos/core'

const Session = z.strictObject({
  session_id: z.string().length(26),
  secret: z.string().min(1).max(100),
})
const Id = z.string().length(26)
const Stations = z.array(Id).max(50)
/** The catalog version the screen loaded: a record changed after it gives `conflict` (409). */
const BaseVersion = z.int().min(0).optional()

/** The configuration operations need no credentials. */
export const NO_SECRETS: Secrets = {
  newPin: () => {
    throw new Error('No PIN here')
  },
  pinVerifier: () => {
    throw new Error('No PIN here')
  },
  passwordHash: () => {
    throw new Error('No password here')
  },
}

/** An IP or a host name on the local network (no scheme or path). */

const Printer = z.strictObject({
  id: Id.optional(),
  name: z.string().trim().min(1).max(60),
  connection: z.enum(['network', 'usb']),
  address: z.string().trim().min(1).max(255),
  port: z.int().min(1).max(65535).nullable(),
  width: z.union([z.literal(58), z.literal(80)]),
  code_page: z.enum(CODE_PAGES),
  fallback_id: Id.nullable(),
  station_ids: Stations,
  active: z.boolean(),
})

/** The answer when an edit is refused or the screen was out of date; `null` if it went through. */
export function editFailure(error: unknown): { status: number; body: Record<string, string> } {
  if (error instanceof EditConflict)
    return { status: 409, body: { error: 'conflict', code: 'conflict', message: error.message } }
  if (error instanceof EditError)
    return { status: 400, body: { error: 'invalid_data', message: error.message } }
  if (error instanceof ZodError)
    return { status: 400, body: { error: 'invalid_data', message: 'Datos con formato inesperado' } }
  // Connected to the cloud (task 1.11b): without internet nothing is saved, and the screens say so.
  if (error instanceof OfflineError)
    return { status: 503, body: { error: 'offline', code: 'offline', message: error.message } }
  if (error instanceof EditRefused)
    return error.status === 403 || error.status === 404
      ? { status: 403, body: { error: 'no_permission', message: error.message } }
      : { status: 503, body: { error: 'offline', code: error.code, message: error.message } }
  throw error
}

const list = (v: unknown): string[] => {
  const l = JSON.parse(String(v ?? '[]'))
  return Array.isArray(l) ? l.map(String) : []
}

/**
 * What the routes of a paired device share: the device token is checked before reading the
 * body, and each action requires the session of someone with permission.
 */
export function deviceGuards(access: AccessService) {
  const connectionOf = (req: FastifyRequest): Connection | null => {
    const [schema, token] = (req.headers.authorization ?? '').split(' ')
    const connection = schema === 'Bearer' && token ? access.authenticate(token) : null
    return connection && !connection.revokedAt ? connection : null
  }
  // The device is checked before reading the body: without a token nothing is read or validated.
  const withDevice = {
    onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
      if (!connectionOf(req))
        return reply.code(401).send({
          error: 'invalid_token',
          message: 'Este equipo ya no tiene acceso: vuelve a entrar',
        })
    },
  }
  const invalidData = (reply: FastifyReply, message = 'Datos con formato inesperado') =>
    reply.code(400).send({ error: 'invalid_data', message })

  /** Who is asking, if their session has any of those permissions; otherwise it sends the error. */
  const who = (
    req: FastifyRequest,
    reply: FastifyReply,
    session: { session_id: string; secret: string },
    permissions: Permission[],
  ) => {
    const connection = connectionOf(req) as Connection
    let r = access.userWithPermission(
      connection,
      { sessionId: session.session_id, secret: session.secret },
      permissions[0] as Permission,
    )
    for (const p of permissions.slice(1)) {
      if (r.ok || r.code !== 'no_permission') break
      r = access.userWithPermission(
        connection,
        { sessionId: session.session_id, secret: session.secret },
        p,
      )
    }
    if (!r.ok) {
      reply.code(forbidden(r.code) ? 403 : 401).send({ error: r.code, message: r.message })
      return null
    }
    return { userId: r.userId, deviceId: connection.deviceId }
  }
  return { connectionOf, withDevice, invalidData, who }
}

export async function printingRoutes(
  app: FastifyInstance,
  {
    db,
    restaurantId,
    access,
    queue,
    timeZone,
    onChange,
    clock = () => new Date().toISOString(),
    allowLocal = false,
    isHubDevice = () => false,
    drawer = new CashDrawer({ db, restaurantId }),
    windowsPrinters = () => listWindowsPrinters(),
    records,
    audit,
  }: PrintingOptions,
) {
  const { connectionOf, withDevice, invalidData, who } = deviceGuards(access)
  const activeStations = () =>
    db
      .prepare(
        'SELECT id, name FROM stations WHERE restaurant_id = ? AND active = 1 ORDER BY position, name',
      )
      .all(restaurantId)
      .map((f) => ({ id: String(f.id), name: String(f.name) }))
  /**
   * The chosen stations, without repeats. An archived one is dropped without error (the screen
   * does not show it and it could not be unchecked); one not from this restaurant gives `null`.
   */
  const stationsOf = (ids: readonly string[]): string[] | null => {
    const allRows = new Map(
      db
        .prepare('SELECT id, active FROM stations WHERE restaurant_id = ?')
        .all(restaurantId)
        .map((f) => [String(f.id), f.active === 1]),
    )
    if (ids.some((id) => !allRows.has(id))) return null
    return [...new Set(ids)].filter((id) => allRows.get(id))
  }
  const version = () =>
    Number(
      db
        .prepare("SELECT value FROM counters WHERE restaurant_id = ? AND name = 'catalog'")
        .get(restaurantId)?.value ?? 0,
    )
  const notify = () => {
    onChange?.(version())
    queue.wake()
  }

  /**
   * Runs a configuration operation (`@pos/core`, the same rules as the cloud) on this hub's
   * records and answers its result, or the refusal. `null` if it already answered.
   */
  const edit = async <R>(
    reply: FastifyReply,
    name: string,
    data: unknown,
    author: Author,
    baseVersion: number | undefined,
  ): Promise<R | null> => {
    try {
      return (
        await editRecords<R>(
          {
            db,
            restaurantId,
            clock,
            secrets: NO_SECRETS,
            allowLocalPrinters: allowLocal,
            cloud: records,
          },
          name,
          SETTINGS_OPERATIONS[name] as (typeof SETTINGS_OPERATIONS)[string],
          data,
          author,
          baseVersion === undefined ? {} : { baseVersion },
        )
      ).result
    } catch (error) {
      const failure = editFailure(error)
      reply.code(failure.status).send(failure.body)
      return null
    }
  }
  /** A configuration change: tells the devices only if something changed. */
  const editConfig = async (
    reply: FastifyReply,
    name: string,
    data: unknown,
    author: Author,
    baseVersion: number | undefined,
  ) => {
    const r = await edit<{ changed: boolean }>(reply, name, data, author, baseVersion)
    if (!r) return reply
    if (r.changed) notify()
    return reply.code(204).send()
  }

  // Everything for the «Cocina e impresoras» screen.
  app.post('/api/kitchen/config', withDevice, async (req, reply) => {
    const body = Session.safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (!who(req, reply, body.data, ['manage_devices'])) return reply
    const config = fullConfig(
      JSON.parse(
        String(
          db.prepare('SELECT config FROM restaurants WHERE id = ?').get(restaurantId)?.config ??
            '{}',
        ),
      ),
    )
    return {
      // The version this screen loaded: a save with it is a conflict if someone saved first.
      version: catalogVersion(db, restaurantId),
      stations: activeStations(),
      printers: db
        .prepare('SELECT * FROM printers WHERE restaurant_id = ? ORDER BY active DESC, name, id')
        .all(restaurantId)
        .map((f) => ({
          id: String(f.id),
          name: String(f.name),
          connection: String(f.connection),
          address: String(f.address),
          port: f.port === null ? null : Number(f.port),
          width: Number(f.width),
          code_page: String(f.code_page),
          fallback_id: f.fallback_id === null ? null : String(f.fallback_id),
          station_ids: list(f.station_ids),
          active: f.active === 1,
        })),
      statuses: queue.status(),
      screens: db
        .prepare(
          `SELECT d.id, d.name, d.station_ids, (SELECT max(last_used) FROM sessions s WHERE s.device_id = d.id) AS use
           FROM devices d WHERE d.restaurant_id = ? AND d.active = 1 AND d.type = 'kds' AND d.revoked_at IS NULL
           ORDER BY d.name, d.id`,
        )
        .all(restaurantId)
        .map((f) => ({
          device_id: String(f.id),
          name: String(f.name),
          station_ids: list(f.station_ids),
          last_used: f.use === null ? null : String(f.use),
        })),
      timers: { yellow: config.kitchen_yellow_min, red: config.kitchen_red_min },
      courses_enabled: config.courses_enabled,
      quick_notes: config.quick_notes,
      table_lock_by_waiter: config.table_lock_by_waiter,
      printer_beep_ids: config.printer_beep_ids,
      pre_bill_printer_id: config.pre_bill_printer_id,
      pre_bill_header: config.pre_bill_header,
      print_logo: config.print_logo,
      cash_drawer_printer_id: config.cash_drawer_printer_id,
    }
  })

  // The printers installed in Windows, to choose a USB one by tapping instead of typing its name.
  // Off Windows (or if Windows does not answer) the name is typed.
  app.post('/api/printers/windows', withDevice, async (req, reply) => {
    const body = Session.safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (!who(req, reply, body.data, ['manage_devices'])) return reply
    try {
      const printers = await windowsPrinters()
      return printers ? { available: true, printers } : { available: false, printers: [] }
    } catch (error) {
      req.log.warn({ err: error }, 'Could not list the Windows printers')
      return { available: false, printers: [] }
    }
  })

  app.post('/api/printers', withDevice, async (req, reply) => {
    const body = Session.extend({ printer: Printer, base_version: BaseVersion }).safeParse(req.body)
    if (!body.success) return invalidData(reply, 'Revisa los datos de la impresora')
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const r = await edit<{ id: string }>(
      reply,
      'settings.printer',
      body.data.printer,
      author,
      body.data.base_version,
    )
    if (!r) return reply
    notify()
    return reply.send({ id: r.id })
  })

  app.post('/api/printers/test', withDevice, async (req, reply) => {
    const body = Session.extend({ printer_id: Id }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (!who(req, reply, body.data, ['manage_devices'])) return reply
    const printer = db
      .prepare('SELECT * FROM printers WHERE restaurant_id = ? AND id = ? AND active = 1')
      .get(restaurantId, body.data.printer_id)
    if (!printer) return invalidData(reply, 'Esa impresora no existe')
    const names = new Map(activeStations().map((e) => [e.id, e.name]))
    const now = clock()
    const content: PrintTest = {
      printer: String(printer.name),
      stations: list(printer.station_ids).flatMap((e) => names.get(e) ?? []),
      time: new Intl.DateTimeFormat('es-CO', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: timeZone,
      }).format(new Date(now)),
    }
    const id = insertJob(db, restaurantId, String(printer.id), content, now)
    queue.wake()
    return reply.code(201).send({ job_id: id })
  })

  // What has not printed, for the register: see why and discard what is no longer needed.
  const QUEUE_PERMISSIONS: Permission[] = ['manage_devices', 'record_payment']

  app.post('/api/printing/pending', withDevice, async (req, reply) => {
    const body = Session.safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (!who(req, reply, body.data, QUEUE_PERMISSIONS)) return reply
    return db
      .prepare(
        `SELECT t.id, t.type, t.content, t.attempts, t.last_error, t.created_at, i.name AS printer
         FROM print_jobs t JOIN printers i ON i.id = t.printer_id
         WHERE t.restaurant_id = ? AND t.status = 'pending' ORDER BY t.created_at, t.id LIMIT 200`,
      )
      .all(restaurantId)
      .map((f) => {
        const c = JSON.parse(String(f.content)) as {
          target?: string
          reprinted?: string | null
          station?: string
          number?: number | null
        }
        return {
          id: String(f.id),
          printer: String(f.printer),
          what:
            f.type === 'test'
              ? 'Página de prueba'
              : f.type === 'preBill'
                ? ['Precuenta', c.target].filter(Boolean).join(' · ')
                : f.type === 'report'
                  ? c.reprinted
                    ? 'Cierre de caja (reimpresión)'
                    : 'Cierre de caja'
                  : [c.station, c.target, c.number ? `#${c.number}` : null]
                      .filter(Boolean)
                      .join(' · '),
          attempts: Number(f.attempts),
          error: f.last_error === null ? null : String(f.last_error),
          created_at: String(f.created_at),
        }
      })
  })

  app.post('/api/printing/discard', withDevice, async (req, reply) => {
    const body = Session.extend({ job_id: Id }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, QUEUE_PERMISSIONS)
    if (!author) return reply
    const r = db
      .prepare(
        `UPDATE print_jobs SET status = 'discarded', finished_at = ?, discarded_by_id = ?,
           discarded_device_id = ?
         WHERE restaurant_id = ? AND id = ? AND status = 'pending'`,
      )
      .run(clock(), author.userId, author.deviceId, restaurantId, body.data.job_id)
    if (Number(r.changes) === 0) return invalidData(reply, 'Esa comanda ya salió o ya se descartó')
    const job = db
      .prepare(
        `SELECT t.type, p.name FROM print_jobs t LEFT JOIN printers p ON p.id = t.printer_id
         WHERE t.restaurant_id = ? AND t.id = ?`,
      )
      .get(restaurantId, body.data.job_id)
    recordAudit(audit, () =>
      auditedAction(
        'print_job_discarded',
        { ...author, sessionId: body.data.session_id, secret: body.data.secret },
        { id: body.data.job_id, detail: job ? `${job.type} · ${job.name ?? ''}` : null },
        clock(),
      ),
    )
    queue.wake()
    return reply.code(204).send()
  })

  // Turn the requesting device into a kitchen screen (ADR-015).
  app.post('/api/screens', withDevice, async (req, reply) => {
    const body = Session.extend({
      name: z.string().max(100),
      station_ids: Stations,
    }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (isHubDevice(req.ip))
      return invalidData(
        reply,
        'Este es el PC de la caja, donde corre el sistema: no se convierte en pantalla. Hazlo desde la tablet de la cocina.',
      )
    const r = access.convertToScreen(connectionOf(req) as Connection, {
      sessionId: body.data.session_id,
      secret: body.data.secret,
      name: body.data.name,
      stationIds: body.data.station_ids,
    })
    if (!r.ok)
      return reply
        .code(forbidden(r.code) ? 403 : r.code === 'invalid_data' ? 400 : 401)
        .send({ error: r.code, message: r.message })
    notify()
    return reply.code(201).send({
      session_id: r.sessionId,
      secret: r.secret,
      user: r.user,
      permissions: r.permissions,
      type: 'kds',
    })
  })

  // Change what a screen shows, from the register.
  app.post('/api/screens/stations', withDevice, async (req, reply) => {
    const body = Session.extend({ device_id: Id, station_ids: Stations.min(1) }).safeParse(req.body)
    if (!body.success) return invalidData(reply, 'Elige al menos una estación')
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const stationIds = stationsOf(body.data.station_ids)
    if (!stationIds) return invalidData(reply, 'Esa estación no existe')
    if (stationIds.length === 0) return invalidData(reply, 'Elige al menos una estación')
    const screen = db
      .prepare(
        "SELECT 1 FROM devices WHERE restaurant_id = ? AND id = ? AND type = 'kds' AND active = 1 AND revoked_at IS NULL",
      )
      .get(restaurantId, body.data.device_id)
    if (!screen) return invalidData(reply, 'Esa pantalla no existe')
    updateVersioned(
      db,
      'devices',
      restaurantId,
      body.data.device_id,
      { station_ids: JSON.stringify(stationIds) },
      author,
      clock(),
    )
    notify()
    return reply.code(204).send()
  })

  // Turn courses (starter, main, dessert) on or off for the whole restaurant.
  app.post('/api/kitchen/courses', withDevice, async (req, reply) => {
    const body = Session.extend({ enabled: z.boolean(), base_version: BaseVersion }).safeParse(
      req.body,
    )
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { enabled, base_version } = body.data
    return editConfig(reply, 'settings.courses', { enabled }, author, base_version)
  })

  // The notes a line takes with one tap («sin hielo»), in order (closing of phase 1).
  app.post('/api/kitchen/quick-notes', withDevice, async (req, reply) => {
    const body = Session.extend({
      notes: z.array(z.string()).max(12),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success) return invalidData(reply, 'Hasta 12 notas')
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { notes, base_version } = body.data
    return editConfig(reply, 'settings.quick_notes', { notes }, author, base_version)
  })

  // The table lock by waiter (ADR-011): only the order's waiter changes it; whoever may reassign
  // tables passes it to another.
  app.post('/api/floor/table-lock', withDevice, async (req, reply) => {
    const body = Session.extend({ enabled: z.boolean(), base_version: BaseVersion }).safeParse(
      req.body,
    )
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { enabled, base_version } = body.data
    return editConfig(reply, 'settings.table_lock', { enabled }, author, base_version)
  })

  // Whether a printer sounds its buzzer when a ticket arrives (closing of phase 1).
  app.post('/api/printers/beep', withDevice, async (req, reply) => {
    const body = Session.extend({
      printer_id: Id,
      enabled: z.boolean(),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { printer_id, enabled, base_version } = body.data
    return editConfig(reply, 'settings.printer_beep', { printer_id, enabled }, author, base_version)
  })

  // Minutes for amber and red on what is running late in the kitchen.
  app.post('/api/kitchen/timers', withDevice, async (req, reply) => {
    const body = Session.extend({
      yellow: z.int().min(1).max(240),
      red: z.int().min(1).max(240),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success) return invalidData(reply, 'Escribe minutos entre 1 y 240')
    if (body.data.red <= body.data.yellow)
      return invalidData(reply, '«Muy demorada» debe llegar después de «demorada»')
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { yellow, red, base_version } = body.data
    return editConfig(reply, 'settings.timers', { yellow, red }, author, base_version)
  })

  // ── Register (task 1.6): pre-bill printer, payment methods and card terminals ──

  // Where the pre-bill prints; without a printer, it is only shown on screen.
  app.post('/api/register/pre-bill', withDevice, async (req, reply) => {
    const body = Session.extend({ printer_id: Id.nullable(), base_version: BaseVersion }).safeParse(
      req.body,
    )
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { printer_id, base_version } = body.data
    return editConfig(reply, 'settings.pre_bill_printer', { printer_id }, author, base_version)
  })

  // Which printer the cash drawer is wired to (task 1.13); without one, nothing opens on its own.
  app.post('/api/register/cash-drawer', withDevice, async (req, reply) => {
    const body = Session.extend({ printer_id: Id.nullable(), base_version: BaseVersion }).safeParse(
      req.body,
    )
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { printer_id, base_version } = body.data
    return editConfig(reply, 'settings.cash_drawer_printer', { printer_id }, author, base_version)
  })

  // «Probar el cajón»: opens it now, and says why if it does not.
  app.post('/api/register/cash-drawer/test', withDevice, async (req, reply) => {
    const body = Session.safeParse(req.body)
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    if (!drawer.connected())
      return invalidData(reply, 'Elige primero a qué impresora está conectado el cajón monedero')
    try {
      await drawer.open()
    } catch (error) {
      if (!(error instanceof PrinterError)) throw error
      return reply.code(502).send({ error: 'printer_failed', message: error.message })
    }
    // The drawer opened without a sale: it stays recorded with who opened it.
    recordAudit(audit, () =>
      auditedAction(
        'cash_drawer_tested',
        { ...author, sessionId: body.data.session_id, secret: body.data.secret },
        { id: null },
        clock(),
      ),
    )
    return reply.code(204).send()
  })

  // What goes at the top of the pre-bill: the name or the logo, already in black and white.
  // Without a logo there is nothing to print instead of the name.
  app.post('/api/register/pre-bill-header', withDevice, async (req, reply) => {
    const body = Session.extend({
      header: z.enum(['name', 'logo']),
      logo: PrintLogo.nullable(),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { header, logo, base_version } = body.data
    return editConfig(reply, 'settings.pre_bill_header', { header, logo }, author, base_version)
  })

  const cardTerminals = () =>
    db
      .prepare(
        'SELECT * FROM card_terminals WHERE restaurant_id = ? ORDER BY active DESC, name, id',
      )
      .all(restaurantId)
      .map((f) => ({
        id: String(f.id),
        name: String(f.name),
        provider: String(f.provider),
        active: f.active === 1,
      }))

  // What the «Caja y pagos» screen needs.
  app.post('/api/register/config', withDevice, async (req, reply) => {
    const body = Session.safeParse(req.body)
    if (!body.success) return invalidData(reply)
    if (!who(req, reply, body.data, ['manage_devices'])) return reply
    const config = fullConfig(
      JSON.parse(
        String(
          db.prepare('SELECT config FROM restaurants WHERE id = ?').get(restaurantId)?.config ??
            '{}',
        ),
      ),
    )
    return {
      version: catalogVersion(db, restaurantId),
      payment_methods: config.payment_methods,
      custom_methods: config.custom_methods,
      suggested_tip: config.suggested_tip,
      register_variance_threshold: config.register_variance_threshold,
      checkout_order: config.checkout_order,
      cardTerminals: cardTerminals(),
    }
  })

  // The order of the methods at checkout: keys of the methods and ids of the custom ones. Repeats
  // are dropped; an unknown key is refused (`settings.checkout_order`, through the cloud since
  // 1.11b). What is not listed goes after, as usual.
  app.post('/api/register/checkout-order', withDevice, async (req, reply) => {
    const body = Session.extend({
      order: z.array(z.string().min(1).max(40)).max(40),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const order = [...new Set(body.data.order)]
    const r = await edit<{ changed: boolean }>(
      reply,
      'settings.checkout_order',
      { order },
      author,
      body.data.base_version,
    )
    if (!r) return reply
    if (r.changed) notify()
    return { checkout_order: order }
  })

  app.post('/api/register/payment-methods', withDevice, async (req, reply) => {
    const body = Session.extend({
      methods: z.array(PaymentMethod).min(1).max(10),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success) return invalidData(reply)
    const methods = [...new Set(body.data.methods)]
    if (methods.includes('other'))
      return invalidData(reply, 'Los medios propios se crean aparte, con su nombre')
    if (!methods.includes('cash')) return invalidData(reply, 'El efectivo siempre se recibe')
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    return editConfig(
      reply,
      'settings.payment_methods',
      { methods },
      author,
      body.data.base_version,
    )
  })

  // A restaurant's custom method (Sodexo, bank QR): create, rename or archive.
  app.post('/api/register/custom-methods', withDevice, async (req, reply) => {
    const body = Session.extend({
      method: z.strictObject({
        id: Id.optional(),
        name: z.string().trim().min(1).max(30),
        active: z.boolean(),
      }),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success) return invalidData(reply, 'Escribe el nombre del medio (hasta 30 letras)')
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const r = await edit<{ id: string; custom_methods: unknown; changed?: boolean }>(
      reply,
      'settings.custom_method',
      body.data.method,
      author,
      body.data.base_version,
    )
    if (!r) return reply
    if (r.changed) notify()
    return { id: r.id, custom_methods: r.custom_methods }
  })

  // The suggested tip percentage, in basis points (1000 = 10 %). Capped at 10 % — (validate)
  // with the accountant (Ley 1935 de 2018).
  app.post('/api/register/tip', withDevice, async (req, reply) => {
    const body = Session.extend({
      points: z.int().min(0).max(MAX_SUGGESTED_TIP),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success)
      return invalidData(reply, `La propina sugerida va de 0 % a ${percentText(MAX_SUGGESTED_TIP)}`)
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { points, base_version } = body.data
    return editConfig(reply, 'settings.tip', { points }, author, base_version)
  })

  // From what variance the register close asks for a justification (task 1.7).
  app.post('/api/register/threshold', withDevice, async (req, reply) => {
    const body = Session.extend({
      pesos: z.int().min(0).max(MAX_VARIANCE_THRESHOLD),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success)
      return invalidData(
        reply,
        `Escribe un valor entre 0 y ${MAX_VARIANCE_THRESHOLD.toLocaleString('es-CO')}`,
      )
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const { pesos, base_version } = body.data
    return editConfig(reply, 'settings.threshold', { pesos }, author, base_version)
  })

  app.post('/api/card-terminals', withDevice, async (req, reply) => {
    const body = Session.extend({
      cardTerminal: z.strictObject({
        id: Id.optional(),
        name: z.string().trim().min(1).max(60),
        provider: z.enum(['bold', 'redeban', 'credibanco', 'other']),
        active: z.boolean(),
      }),
      base_version: BaseVersion,
    }).safeParse(req.body)
    if (!body.success) return invalidData(reply, 'Revisa los datos del datáfono')
    const author = who(req, reply, body.data, ['manage_devices'])
    if (!author) return reply
    const r = await edit<{ id: string }>(
      reply,
      'settings.card_terminal',
      body.data.cardTerminal,
      author,
      body.data.base_version,
    )
    if (!r) return reply
    notify()
    return { id: r.id, cardTerminals: cardTerminals() }
  })
}

function insertJob(
  db: SqliteDatabase,
  restaurantId: string,
  printerId: string,
  content: PrintTest,
  now: string,
): string {
  const id = newId()
  db.prepare(
    `INSERT INTO print_jobs (id, restaurant_id, printer_id, type, content, created_at)
     VALUES (?, ?, ?, 'test', ?, ?)`,
  ).run(id, restaurantId, printerId, JSON.stringify(content), now)
  return id
}
