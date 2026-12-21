import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { businessDay, fullConfig, newId, type OrderEvent } from '@pos/core'
import { inTransaction, type SqliteDatabase } from '@pos/db'
import { Attempts } from '../access/attempts'
import { ensureRoles } from '../access/initial'
import { insertVersioned, SYSTEM } from '../access/records'
import { generatePassword, loadKey } from '../access/secrets'
import { AccessService } from '../access/service'
import { type ImportSummary, importCopy, type LocationCopy } from '../cloud/copy'
import { readLink, saveLink } from '../cloud/link'
import { REQUEST_TIMEOUT_MS } from '../cloud/uploader'

// Installing a register PC from the cloud (task 1.12, ADR-018): someone who manages the restaurant
// signs in with their Faro account, chooses the restaurant and the location, and the cloud
// registers this hub and gives it everything: the location's copy and the events it needs to
// operate without internet. A restaurant with no data starts empty, with that person as its admin.

/** A location the account can install (from the cloud). */
export interface SetupLocation {
  id: string
  name: string
  ready: boolean
  hub: { name: string; last_seen_at: string | null } | null
}
export interface SetupPlace {
  id: string
  name: string
  slug: string | null
  locations: SetupLocation[]
}
export interface SignedIn {
  ticket: string
  account: { email: string; name: string }
  must_change_password: boolean
  restaurants: SetupPlace[]
}

/** A refusal or failure with the message for the screen. */
export class SetupError extends Error {
  readonly status: number
  readonly code: string
  readonly extra: Record<string, unknown>

  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

const OFFLINE = 'No hay conexión con la nube. Revisa el internet de este PC y vuelve a intentar.'

export interface CloudClientOptions {
  url: string
  fetch?: typeof fetch
  timeoutMs?: number
}

/** The cloud's routes for installing, with their errors as `SetupError`. */
export class SetupCloud {
  private readonly url: string
  private readonly fetch: typeof fetch
  private readonly timeoutMs: number

  constructor(o: CloudClientOptions) {
    this.url = o.url
    this.fetch = o.fetch ?? ((input, init) => globalThis.fetch(input, init))
    this.timeoutMs = o.timeoutMs ?? REQUEST_TIMEOUT_MS
  }

  async request<T>(method: string, route: string, body?: unknown, credential?: string): Promise<T> {
    let response: Response
    try {
      response = await this.fetch(`${this.url}${route}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(credential ? { authorization: `Bearer ${credential}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      })
    } catch {
      throw new SetupError(503, 'offline', OFFLINE)
    }
    let data: Record<string, unknown> = {}
    try {
      data = (await response.json()) as Record<string, unknown>
    } catch {
      // An answer without JSON: only its status says something.
    }
    if (response.ok) return data as T
    const code = typeof data.error === 'string' ? data.error : 'cloud_error'
    const message =
      typeof data.message === 'string'
        ? data.message
        : response.status === 404
          ? 'La nube todavía no tiene esta función: avísale a Faro.'
          : 'La nube no pudo responder. Vuelve a intentar en un momento.'
    const { error: _e, message: _m, ...extra } = data
    throw new SetupError(response.status >= 500 ? 502 : response.status, code, message, extra)
  }

  /**
   * Faro's WhatsApp number for «Escribir a Faro por WhatsApp» (public in the cloud), or null if it
   * is not set or the cloud did not answer: the screen then only says «avisa a Faro».
   */
  async support(): Promise<string | null> {
    try {
      const r = await this.request<{ whatsapp?: unknown }>('GET', '/v1/support')
      return typeof r.whatsapp === 'string' && /^[1-9]\d{7,14}$/.test(r.whatsapp)
        ? r.whatsapp
        : null
    } catch {
      return null
    }
  }

  signIn(email: string, password: string) {
    return this.request<SignedIn>('POST', '/v1/accounts/sign-in', { email, password })
  }

  changePassword(ticket: string, password: string) {
    return this.request<SignedIn>('POST', '/v1/accounts/password', { ticket, password })
  }
}

/** What the cloud answers when it registers this hub. */
interface Claimed {
  credential: string
  restaurant: { id: string; name: string; slug: string | null }
  location_id: string
  start_sequence: number
  new_restaurant: boolean
  /** The id the cloud linked the account to in this restaurant (ADR-019; a cloud from before: none). */
  admin: {
    name: string
    email: string
    verifier: string
    user_id?: string
    password_changed_at?: string
  } | null
}

/** What the person chose on the screen. */
export interface Choice {
  restaurantId: string
  /** null: a new location (only in a restaurant with no data). */
  locationId: string | null
  locationName?: string
  /** They confirmed replacing the location's current register PC. */
  replace: boolean
  /** The restaurant's name, as the cloud gave it at sign-in: for «La instalación quedó a medias». */
  restaurantName?: string
}

export interface Installed {
  restaurant: string
  location: string
  newRestaurant: boolean
  summary: ImportSummary | null
  /**
   * The first admin of a new restaurant: they sign in at the register with the email and password
   * of their Faro account (ADR-019), with no PIN.
   */
  admin: { name: string; email: string } | null
  /** From this business day on the reports are whole on this PC (the rest, in the panel). */
  historyFrom: string | null
  /** The downloaded network printers that did not answer from this PC (names). */
  printersDown: string[]
}

/**
 * An installation that was cut. Written before registering in the cloud (`claim`: the PC may restart
 * without knowing whether the cloud registered it; it signs in again and repeats the same
 * registration) and again once registered (`download`: it goes on with the credential already
 * saved, without signing in). Removed when the data is in.
 */
export const PENDING_FILE = 'setup-pending.json'

interface ClaimBody {
  restaurant_id: string
  location_id: string
  new_location: boolean
  replace: boolean
  location_name?: string
}

type Pending =
  | { stage: 'claim'; restaurant: { id: string; name: string }; claim: ClaimBody }
  | {
      stage: 'download'
      restaurant: { id: string; name: string }
      location_id: string
      start_sequence: number
    }

export function readPending(dataDir: string): Pending | null {
  const route = join(dataDir, PENDING_FILE)
  if (!existsSync(route)) return null
  try {
    const p = JSON.parse(readFileSync(route, 'utf8')) as Pending
    if (typeof p.restaurant?.id !== 'string') return null
    if (p.stage === 'claim') return typeof p.claim?.location_id === 'string' ? p : null
    // A file from before the stages is a download.
    return typeof (p as { start_sequence?: unknown }).start_sequence === 'number'
      ? { ...p, stage: 'download' }
      : null
  } catch {
    return null
  }
}

const writePending = (dataDir: string, pending: Pending) =>
  writeFileSync(join(dataDir, PENDING_FILE), JSON.stringify(pending), { mode: 0o600 })

export interface InstallOptions {
  db: SqliteDatabase
  dataDir: string
  cloud: SetupCloud
  /** The hub installation (`hub-instance`). */
  instance: string
  clock?: () => Date
  /** For the tests: whether a printer answers. */
  probe?: (host: string, port: number) => Promise<boolean>
}

/** The name this PC takes in the cloud (the owner sees it when replacing it). */
const pcName = () => `PC de caja (${hostname().slice(0, 40)})`.slice(0, 60)

/**
 * Registers this hub in the location the person chose and leaves it ready: the location's data and
 * events, or a new restaurant with that person as admin. Throws `SetupError` with what to show.
 */
export async function install(
  o: InstallOptions,
  ticket: string,
  choice: Choice,
): Promise<Installed> {
  if (o.db.prepare('SELECT 1 FROM restaurants LIMIT 1').get())
    throw new SetupError(409, 'already_installed', 'Este PC de caja ya tiene su restaurante.')
  const claim: ClaimBody = {
    restaurant_id: choice.restaurantId,
    // A new location's id is decided here, so that repeating the registration names the same one.
    location_id: choice.locationId ?? newId(),
    new_location: choice.locationId === null,
    replace: choice.replace,
    ...(choice.locationName !== undefined ? { location_name: choice.locationName } : {}),
  }
  const restaurant = { id: choice.restaurantId, name: choice.restaurantName ?? '' }
  writePending(o.dataDir, { stage: 'claim', restaurant, claim })
  return register(o, ticket, claim)
}

/** Registers this hub with the cloud (or repeats it) and brings the data in. */
async function register(o: InstallOptions, ticket: string, claim: ClaimBody): Promise<Installed> {
  // The same hub id on a retry: the cloud then repeats the registration instead of refusing it.
  const link = readLink(o.dataDir)
  const hubId = link?.hubId ?? newId()
  if (!link) saveLink(o.dataDir, { hubId, credential: null, registeredAt: null })
  const { location_name, ...body } = claim
  const claimed = await o.cloud.request<Claimed>('POST', '/v1/hubs/claim', {
    ticket,
    ...body,
    hub_id: hubId,
    name: pcName(),
    instance: o.instance,
  })
  const now = (o.clock ?? (() => new Date()))().toISOString()
  saveLink(o.dataDir, { hubId, credential: claimed.credential, registeredAt: now })
  const restaurant = { id: claimed.restaurant.id, name: claimed.restaurant.name }
  if (claimed.new_restaurant) {
    const installed = startEmpty(o, claimed, location_name)
    rmSync(join(o.dataDir, PENDING_FILE), { force: true })
    return installed
  }
  const pending: Pending = {
    stage: 'download',
    restaurant,
    location_id: claimed.location_id,
    start_sequence: claimed.start_sequence,
  }
  writePending(o.dataDir, pending)
  return download(o, pending, claimed.credential)
}

/**
 * Goes on with an installation that was cut: the download with the saved credential, or the
 * registration again, which needs whoever installs to sign in again (`ticket`).
 */
export async function resume(o: InstallOptions, ticket?: string): Promise<Installed> {
  const pending = readPending(o.dataDir)
  if (!pending)
    throw new SetupError(
      409,
      'nothing_pending',
      'No hay una instalación a medias: entra con tu correo.',
    )
  if (o.db.prepare('SELECT 1 FROM restaurants LIMIT 1').get())
    throw new SetupError(409, 'already_installed', 'Este PC de caja ya tiene su restaurante.')
  if (pending.stage === 'claim') {
    if (!ticket)
      throw new SetupError(
        401,
        'invalid_ticket',
        'Vuelve a entrar con tu correo para seguir instalando.',
      )
    return register(o, ticket, pending.claim)
  }
  const credential = readLink(o.dataDir)?.credential
  if (!credential)
    throw new SetupError(
      409,
      'nothing_pending',
      'No hay una instalación a medias: entra con tu correo.',
    )
  return download(o, pending, credential)
}

/** The location's copy and events, written in one go. */
async function download(
  o: InstallOptions,
  pending: Extract<Pending, { stage: 'download' }>,
  credential: string,
): Promise<Installed> {
  const copy = await o.cloud.request<{ content: LocationCopy }>(
    'GET',
    '/v1/hubs/copy',
    undefined,
    credential,
  )
  const restaurantRow = copy.content.tables.restaurants?.find((r) => r.id === pending.restaurant.id)
  const location = copy.content.tables.locations?.find((l) => l.id === pending.location_id)
  if (!restaurantRow || !location)
    throw new SetupError(
      502,
      'invalid_copy',
      'La copia de la nube está incompleta. Avísale a Faro.',
    )
  // From yesterday's business day: the day's numbering and its reports, and what was left open.
  const config = fullConfig(JSON.parse(String(restaurantRow.config ?? '{}')))
  const today = businessDay(
    (o.clock ?? (() => new Date()))().toISOString(),
    String(location.time_zone ?? 'America/Bogota'),
    config.business_day_start,
  )
  const fromDay = previousDay(today)
  const events: OrderEvent[] = []
  let historyFrom = fromDay
  let after = 0
  for (;;) {
    const page = await o.cloud.request<{
      events: OrderEvent[]
      history_from: string
      next_after: number | null
    }>('GET', `/v1/hubs/events?from_day=${fromDay}&after=${after}`, undefined, credential)
    events.push(...page.events)
    historyFrom = page.history_from
    if (page.next_after === null) break
    after = page.next_after
  }
  // The tip pool of the days before what came down (closing of the Phase 1 money items): without
  // it this PC would start the pool at 0.
  const pool = await o.cloud.request<{ days?: unknown }>(
    'GET',
    `/v1/hubs/tip-pool?before=${historyFrom}`,
    undefined,
    credential,
  )
  const tipPoolDays = carriedDays(pool.days)
  if (!tipPoolDays)
    throw new SetupError(
      502,
      'invalid_copy',
      'La nube no mandó el fondo de propinas. Avísale a Faro.',
    )
  const summary = importCopy(o.db, {
    restaurantId: pending.restaurant.id,
    copy: copy.content,
    events,
    startSequence: pending.start_sequence,
    historyFrom,
    tipPoolDays,
  })
  rmSync(join(o.dataDir, PENDING_FILE), { force: true })
  return {
    restaurant: pending.restaurant.name,
    location: String(location.name),
    newRestaurant: false,
    summary,
    admin: null,
    historyFrom,
    printersDown: await printersDown(o.db, pending.restaurant.id, o.probe ?? reachable),
  }
}

/** Whether something answers at that address and port within the time. */
export function reachable(host: string, port: number, timeoutMs = 2_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    const end = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => end(false))
    socket.once('connect', () => end(true))
    socket.once('error', () => end(false))
  })
}

/**
 * The active network printers that do not answer: their addresses came from the old PC, and this
 * one may be on another network or the printer off. The screen says which ones to check.
 */
async function printersDown(
  db: SqliteDatabase,
  restaurantId: string,
  probe: (host: string, port: number) => Promise<boolean>,
): Promise<string[]> {
  const printers = db
    .prepare(
      `SELECT name, address, port FROM printers
       WHERE restaurant_id = ? AND active = 1 AND connection = 'network' ORDER BY name`,
    )
    .all(restaurantId)
  const answers = await Promise.all(
    printers.map(async (p) => ({
      name: String(p.name),
      ok: await probe(String(p.address), Number(p.port ?? 9100)).catch(() => false),
    })),
  )
  return answers.filter((a) => !a.ok).map((a) => a.name)
}

/**
 * The cloud's tip pool days, if they are what they must be: real days and whole pesos. A day from
 * the history on can come too: a void or refund from before it of a payment of that day (its
 * tip leaves that day, and that void did not come down), so it is kept as it came.
 */
export function carriedDays(raw: unknown): Record<string, number> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const days: Record<string, number> = {}
  for (const [day, n] of Object.entries(raw)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isSafeInteger(n)) return null
    if (n !== 0) days[day] = n as number
  }
  return days
}

/** The business day before `day` (YYYY-MM-DD). */
export function previousDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

/**
 * A restaurant with no data: created here with the cloud's id, its first location, the default
 * roles and the person who signed in as its system administrator, with their Faro account: the same
 * email and password, and no username nor PIN (ADR-019). The hub never sees the password, only the
 * account's scrypt verifier, and the account is already linked (it proved its password to install).
 */
function startEmpty(o: InstallOptions, claimed: Claimed, locationName?: string): Installed {
  const { db } = o
  const restaurantId = claimed.restaurant.id
  const now = (o.clock ?? (() => new Date()))().toISOString()
  const location = (locationName ?? '').trim().slice(0, 60) || 'Principal'
  // Everything in one transaction: a cut halfway leaves no restaurant without its admin, and the
  // next start is still the installation.
  return inTransaction(db, () => {
    db.prepare(
      `INSERT INTO restaurants (id, restaurant_id, created_at, updated_at, version, name, config)
       VALUES (?, ?, ?, ?, 1, ?, '{}')`,
    ).run(restaurantId, restaurantId, now, now, claimed.restaurant.name.slice(0, 80))
    db.prepare("INSERT INTO counters (restaurant_id, name, value) VALUES (?, 'catalog', 1)").run(
      restaurantId,
    )
    insertVersioned(
      db,
      'locations',
      restaurantId,
      { name: location, address: null, time_zone: 'America/Bogota' },
      SYSTEM,
      now,
      claimed.location_id,
    )
    // The cloud already has every event of this restaurant up to here (none).
    db.prepare(
      `INSERT INTO counters (restaurant_id, name, value) VALUES (?, 'sequence_start', ?), (?, 'cloud_confirmed', ?)`,
    ).run(restaurantId, claimed.start_sequence, restaurantId, claimed.start_sequence)
    const roles = ensureRoles(db, restaurantId, now)
    let admin: Installed['admin'] = null
    if (claimed.admin) {
      const { key, createdAt } = loadKey(o.dataDir)
      const access = new AccessService({
        db,
        restaurantId,
        key,
        attempts: new Attempts(Date.now, () => {}),
        keyFrom: createdAt,
      })
      const name = claimed.admin.name.trim().slice(0, 60) || 'Administrador del sistema'
      // A throwaway temporary password, replaced right away by the account's verifier.
      const { userId } = access.createUser({
        id: claimed.admin.user_id,
        name,
        roleId: roles.admin,
        email: claimed.admin.email,
        password: generatePassword(),
      })
      access.applyCloudPassword(userId, {
        verifier: claimed.admin.verifier,
        changedAt: claimed.admin.password_changed_at ?? now,
        mustChange: false,
      })
      admin = { name, email: claimed.admin.email }
    }
    return {
      restaurant: claimed.restaurant.name,
      location,
      newRestaurant: true,
      summary: null,
      admin,
      historyFrom: null,
      printersDown: [],
    } satisfies Installed
  })
}
