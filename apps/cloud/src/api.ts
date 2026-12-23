import {
  COMMAND_TTL_MS,
  inventoryOperationNamed,
  isValidId,
  newId,
  SignInFailure,
  StockMovementData,
} from '@pos/core'
import { z } from 'zod'
import { Accounts, Claim, Email, type SignInResult } from './accounts'
import { bootstrapEvents } from './bootstrap'
import {
  type AuthenticatedHub,
  Cloud,
  hubMaxOf,
  inRestaurant,
  isValidText,
  MAX_EVENTS_PER_BATCH,
  NewRestaurant,
  Registration,
  sha256,
} from './cloud'
import { settleStock } from './consumption'
import { MAX_COPY_BYTES, readCopy, saveCopy } from './copies'
import { copyFromRecords, importHubCopy, reviewRestaurantMenu } from './copy-import'
import { HUB_HEADER, type HubChannels } from './hub-channel-protocol'
import { Inventory, isHistoryKind } from './inventory'
import {
  EXPIRES_HEADER,
  type LiveReason,
  type LiveRooms,
  roomOf,
  SESSION_HEADER,
} from './live-protocol'
import {
  Confirmation,
  type MemberAnswer,
  Members,
  NewMember,
  PasswordChange,
  Reset,
} from './members'
import {
  COOKIE_NAME,
  isDay,
  MANAGE_USERS,
  Panel,
  type PanelSession,
  REMOTE_ACCESS,
  SESSION_MS,
  VIEW_REPORTS,
} from './panel'
import { normalizeUsername } from './password'
import { bytesOfDataUrl, MAX_PHOTO_BYTES, PHOTO_NAME, type PhotoBucket, Photos } from './photos'
import { CloudRecords, type EditAnswer, forHubs, panelRecord, type StoredRecord } from './records'
import { RemoteActions, RequestsBody, ResultsBody } from './remote'
import {
  type Budget,
  prepareRestaurant,
  saveDays,
  staleAllDays,
  summarizePeriod,
} from './report-days'
import { locationScopes, tipDaysBefore, tipPoolBefore } from './reports'
import { SIGN_IN_FAILURE_PERMISSIONS, saveSignInFailures } from './sign-in-failures'
import { isSnapshotKind, MAX_SNAPSHOT_BYTES, readConfig, saveSnapshot } from './snapshots'
import type { Sql } from './sql'
import type { Place } from './stock-queue'
import { normalizeWhatsapp, SUPPORT_HEADER, Support } from './support'

/** What a register PC uploads of its failed sign-ins (at most 100 per request, as it sends them). */
const SignInFailuresBody = z.strictObject({ failures: z.array(SignInFailure).max(200) })

// The cloud HTTP API (task 1.10, ADR-016), as a standard `fetch`: the same function runs on
// Cloudflare Workers and in the Node tests. Everything goes over HTTPS with a token in
// `Authorization: Bearer`: the Faro admin's to create restaurants and codes, and each hub's
// credential to upload its events.

/** A batch of 500 events fits easily; anything bigger does not come from the POS. */
export const MAX_BODY_BYTES = 4 * 1024 * 1024

/** Workers Rate Limiting binding (`ratelimits` in wrangler.jsonc). Optional. */
export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

export interface ApiEnv {
  /** The database. In the Worker it connects only on the first query (`lazySql`). */
  sql: Sql
  /** The Faro admin token (a Worker secret). Without it, there are no admin routes. */
  adminToken?: string
  clock?: () => Date
  /** First, cheap barrier on panel sign-ins (per IP and per restaurant:user). */
  limiter?: RateLimiter
  /** The panel's address, for the `Origin` check. By default, the request's own origin. */
  panelOrigin?: string
  /**
   * The live panel's Durable Objects (worker.ts). Without them there is no `GET /v1/panel/live`
   * and nobody is told; the panels still poll.
   */
  live?: LiveRooms
  /**
   * The cloud → hub channel's Durable Objects (worker.ts, task 1.11d). Without them no hub is ever
   * connected: the panel's actions say the location has no connection.
   */
  channels?: HubChannels
  /** Keeps a promise going after the response (the Worker's `ctx.waitUntil`). */
  waitUntil?: (promise: Promise<unknown>) => void
  /** The R2 bucket of the product photos (`PHOTOS`, task 1.11b). Without it, no photos. */
  photos?: PhotoBucket
  /** How many days' report summaries one request computes at most (task 1.11c-3; tests use less). */
  reportBudget?: Budget
}

/** A location that said nothing for longer than this is «back» on its next call (as the panel's NO_NEWS_MS). */
export const BACK_ONLINE_AFTER_MS = 2 * 60_000

/**
 * Tells the room's panels, after the response and without holding it: a failed notice is only
 * logged (the panels poll anyway; the truth is in Postgres).
 */
function tellLive(
  environment: ApiEnv,
  what: string,
  call: (live: LiveRooms) => Promise<unknown>,
): void {
  const live = environment.live
  if (!live) return
  const sent = Promise.resolve()
    .then(() => call(live))
    .catch((e) => {
      const { message } = (e ?? {}) as Record<string, unknown>
      console.error('Could not tell the live panel:', { what, message })
    })
  environment.waitUntil?.(sent)
}

/** How often a location's calls look for orders whose stock could not be taken yet. */
export const STOCK_RETRY_MS = 5 * 60_000

/** Whether this call is the location's first one in its stretch of `STOCK_RETRY_MS`. */
const retriesStock = (previous: Date | null | undefined, now: Date) =>
  previous instanceof Date &&
  Math.floor(previous.getTime() / STOCK_RETRY_MS) !== Math.floor(now.getTime() / STOCK_RETRY_MS)

/**
 * Takes from the stock what the location's orders sent (task 2.3), after the answer: the hub is
 * not kept waiting, and a failure is only logged (what is missing stays noted in `stock_queue`).
 * The last thing a route does: it uses the same connection. Without `waitUntil` (Node) it is
 * waited for.
 */
async function settleLater(environment: ApiEnv, place: Place): Promise<void> {
  const job = settleStock(environment.sql, place, environment.clock)
    .then(({ failed }) => {
      if (failed > 0) console.error('Orders whose stock could not be taken yet:', { failed })
    })
    .catch((e) => {
      const { code, message } = (e ?? {}) as Record<string, unknown>
      console.error('Could not take the stock of the orders:', { code, message })
    })
  if (environment.waitUntil) environment.waitUntil(job)
  else await job
}

const notify = (environment: ApiEnv, hub: AuthenticatedHub, reason: LiveReason) =>
  tellLive(environment, reason, (live) =>
    live.notify(roomOf(hub.restaurantId, hub.locationId), reason),
  )

/** Something for the hub channel after the response, like `tellLive` (a failure is only logged). */
function tellChannel(
  environment: ApiEnv,
  what: string,
  call: (channels: HubChannels) => Promise<unknown>,
): void {
  const channels = environment.channels
  if (!channels) return
  const sent = Promise.resolve()
    .then(() => call(channels))
    .catch((e) => {
      const { message } = (e ?? {}) as Record<string, unknown>
      console.error('Could not reach the hub channel:', { what, message })
    })
  environment.waitUntil?.(sent)
}

/**
 * On every response of the Worker: Static Assets' `_headers` does not apply to what the Worker
 * generates (docs/integraciones/panel-cloudflare.md, section 5).
 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status: status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  })
const error = (status: number, code: string, message: string, headers?: Record<string, string>) =>
  json(status, { error: code, message }, headers)
const noContent = (headers: Record<string, string> = {}) =>
  new Response(null, { status: 204, headers })

function withSecurityHeaders(r: Response): Response {
  const headers = new Headers(r.headers)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!headers.has(k)) headers.set(k, v)
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers })
}

const bearer = (req: Request) => {
  const [scheme, token] = (req.headers.get('authorization') ?? '').split(' ')
  return scheme === 'Bearer' && token ? token : null
}

const TOO_LARGE = Symbol('too_large')

/**
 * The body as JSON, read without going over the limit even without `content-length`. Returns
 * TOO_LARGE if it goes over, or null if it is not JSON.
 */
async function jsonBody(req: Request, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  if (Number(req.headers.get('content-length') ?? 0) > maxBytes) return TOO_LARGE
  if (!req.body) return null
  const reader = req.body.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      return TOO_LARGE
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(total)
  let pos = 0
  for (const p of parts) {
    bytes.set(p, pos)
    pos += p.byteLength
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return null
  }
}

const tooLarge = () =>
  error(413, 'batch_too_large', 'El lote es demasiado grande: súbelo en lotes más pequeños')

/** Compares the admin token by its fingerprint: the time does not depend on how much matches. */
async function isAdmin(req: Request, adminToken: string | undefined) {
  const token = bearer(req)
  if (!adminToken || !token) return false
  return (await sha256(token)) === (await sha256(adminToken))
}

const Batch = z.strictObject({ events: z.array(z.unknown()).min(1).max(MAX_EVENTS_PER_BATCH) })

export async function handle(req: Request, environment: ApiEnv): Promise<Response> {
  const r = await respond(req, environment)
  // The live panel's 101 carries the WebSocket: a new Response would lose it (and with status 101
  // it fails). It goes back exactly as the Durable Object gave it.
  return r.status === 101 ? r : withSecurityHeaders(r)
}

/**
 * The support number for a hub's answer. A failed read leaves the header out (the hub keeps the
 * number it had) instead of saying it is not set.
 */
async function supportHeader(environment: ApiEnv): Promise<string | undefined> {
  try {
    return (await new Support(environment.sql, environment.clock).whatsapp()) ?? ''
  } catch {
    return undefined
  }
}

async function respond(req: Request, environment: ApiEnv): Promise<Response> {
  const cloud = new Cloud(environment.sql, environment.clock)
  const clock = environment.clock ?? (() => new Date())
  const { pathname } = new URL(req.url)
  const route = `${req.method} ${pathname}`

  try {
    if (route === 'GET /v1/health') return json(200, { ok: true })
    // Faro's support line (public: the screens before signing in show it too).
    if (route === 'GET /v1/support')
      return json(200, { whatsapp: await new Support(environment.sql, clock).whatsapp() })

    // ── Faro administration ──
    if (pathname.startsWith('/v1/admin/')) {
      if (!(await isAdmin(req, environment.adminToken)))
        return error(401, 'no_permission', 'El token de administración falta o no es el correcto')
      const body = await jsonBody(req)
      if (body === TOO_LARGE) return tooLarge()
      if (route === 'POST /v1/admin/restaurants') {
        const data = NewRestaurant.safeParse(body)
        if (!data.success) return error(400, 'invalid_data', 'Falta el nombre')
        // Without an id it is a new restaurant with no hub yet (task 1.12): the cloud gives it one.
        const id = data.data.id ?? newId()
        const r = await cloud.createRestaurant({ ...data.data, id })
        if (r.status === 'slug_taken')
          return error(409, 'slug_taken', 'Ese nombre corto ya es de otro restaurante')
        return json(r.status === 'created' ? 201 : 200, { ...r, id })
      }
      if (route === 'POST /v1/admin/codes') {
        const data = z.strictObject({ restaurant_id: z.string().length(26) }).safeParse(body)
        if (!data.success) return error(400, 'invalid_data', 'Falta el restaurante')
        const r = await cloud.createCode(data.data.restaurant_id)
        if (!r) return error(404, 'no_restaurant', 'Ese restaurante no existe')
        return json(201, { code: r.code, expires_at: r.expiresAt })
      }
      if (route === 'POST /v1/admin/accounts') {
        const data = z
          .strictObject({
            email: Email,
            name: z.string().trim().min(1).max(120),
            restaurant_id: z.string().length(26),
          })
          .safeParse(body)
        if (!data.success)
          return error(400, 'invalid_data', 'Falta el correo, el nombre o el restaurante')
        const r = await new Accounts(environment.sql, environment.clock).create({
          email: data.data.email,
          name: data.data.name,
          restaurantId: data.data.restaurant_id,
        })
        if (!r) return error(404, 'no_restaurant', 'Ese restaurante no existe')
        return r.status === 'created'
          ? json(201, { status: r.status, temporary_password: r.temporaryPassword })
          : json(200, { status: r.status })
      }
      if (route === 'POST /v1/admin/accounts/reset') {
        const data = z.strictObject({ email: Email }).safeParse(body)
        if (!data.success) return error(400, 'invalid_data', 'Falta el correo')
        const r = await new Accounts(environment.sql, environment.clock).resetPassword(
          data.data.email,
        )
        if (!r) return error(404, 'no_account', 'Ese correo no tiene cuenta')
        return json(200, { temporary_password: r.temporaryPassword })
      }
      if (route === 'POST /v1/admin/hubs/revoke') {
        const data = z.strictObject({ hub_id: z.string().length(26) }).safeParse(body)
        if (!data.success) return error(400, 'invalid_data', 'Falta el hub')
        const place = await cloud.placeOf(data.data.hub_id)
        const revoked = await cloud.revokeHub(data.data.hub_id, ({ sessionIds, room }) =>
          // The panel sessions it ended close their sockets now, not at the hourly check; and the
          // rest of the location's panels read again (what is live changed, D1). Task 1.11c-3.
          tellLive(environment, 'revoked', (live) =>
            Promise.all([
              ...sessionIds.map((id) => live.closeSession(room, id)),
              live.notify(room, 'snapshot'),
            ]),
          ),
        )
        if (!revoked || !place)
          return error(404, 'no_hub', 'Ese hub no existe o ya estaba revocado')
        // Its open channel closes now: a revoked PC receives no more actions (ADR-020).
        tellChannel(environment, 'revoke', (channels) =>
          channels.closeHub(roomOf(place.restaurantId, place.locationId), data.data.hub_id),
        )
        return noContent()
      }
      if (route === 'POST /v1/admin/support') {
        // Faro's WhatsApp number for «Escribir a Faro por WhatsApp»; null clears it.
        const data = z.strictObject({ whatsapp: z.string().max(40).nullable() }).safeParse(body)
        if (!data.success) return error(400, 'invalid_data', 'Falta el número')
        const digits = data.data.whatsapp === null ? null : normalizeWhatsapp(data.data.whatsapp)
        if (data.data.whatsapp !== null && digits === null)
          return error(
            400,
            'invalid_data',
            'Escribe el número con el indicativo del país, por ejemplo +57 300 123 4567',
          )
        await new Support(environment.sql, clock).setWhatsapp(digits)
        return json(200, { whatsapp: digits })
      }
      if (route === 'POST /v1/admin/reports/rebuild') {
        // Every day's report summary of the restaurant is computed again (task 1.11c-3).
        const data = z.strictObject({ restaurant_id: z.string().length(26) }).safeParse(body)
        if (!data.success) return error(400, 'invalid_data', 'Falta el restaurante')
        return json(200, { days: await staleAllDays(environment.sql, data.data.restaurant_id) })
      }
      if (route === 'POST /v1/admin/menu/review') {
        // The menu with the editor's rules (1.11b review): what has one answer is fixed and goes
        // down to the hubs; the rest is listed for someone to fix in the editor.
        const data = z.strictObject({ restaurant_id: z.string().length(26) }).safeParse(body)
        if (!data.success) return error(400, 'invalid_data', 'Falta el restaurante')
        const r = await reviewRestaurantMenu(environment.sql, data.data.restaurant_id, clock())
        if (r.fixed > 0) await tellHubs(environment, data.data.restaurant_id, r.version, null)
        return json(200, { fixed: r.fixed, problems: r.problems })
      }
      if (route === 'POST /v1/admin/reports/prepare') {
        const data = z.strictObject({ restaurant_id: z.string().length(26) }).safeParse(body)
        if (!data.success) return error(400, 'invalid_data', 'Falta el restaurante')
        return json(
          200,
          await prepareRestaurant(
            environment.sql,
            data.data.restaurant_id,
            clock(),
            environment.reportBudget,
          ),
        )
      }
      return error(404, 'not_found', 'Esa ruta no existe')
    }

    // ── Registering a hub (with the code, no credential yet) ──
    if (route === 'POST /v1/hubs/register') {
      const body = await jsonBody(req)
      if (body === TOO_LARGE) return tooLarge()
      const data = Registration.safeParse(body)
      if (!data.success) return error(400, 'invalid_data', 'Datos con formato inesperado')
      const r = await cloud.registerHub(data.data)
      if (!r.ok) {
        if (r.reason === 'invalid_code')
          return error(
            403,
            'invalid_code',
            'El código no existe, ya se usó o venció. Pide uno nuevo.',
          )
        if (r.reason === 'other_restaurant')
          return error(
            403,
            'other_restaurant',
            'Ese código es de otro restaurante. Pide uno para este restaurante.',
          )
        if (r.reason === 'location_has_hub')
          return error(
            409,
            'location_has_hub',
            'Esta sede ya tiene otro PC de caja conectado. Para cambiar de PC, instala el nuevo con la cuenta de Faro: reemplaza al anterior.',
          )
        return error(409, 'hub_already_registered', 'Este PC de caja ya está registrado')
      }
      return json(201, { credential: r.credential, restaurant_id: r.restaurantId })
    }

    // ── Accounts with an email: installing a register PC (task 1.12) ──
    if (route === 'POST /v1/accounts/sign-in' || route === 'POST /v1/accounts/password')
      return await accountRoute(req, route, environment)
    if (route === 'POST /v1/hubs/claim') {
      const body = await jsonBody(req, 8 * 1024)
      if (body === TOO_LARGE) return tooLarge()
      const data = Claim.safeParse(body)
      if (!data.success) return error(400, 'invalid_data', 'Datos con formato inesperado')
      const r = await new Accounts(environment.sql, environment.clock).claim(data.data)
      if (r.ok) {
        const { ok: _ok, ...answer } = r
        // The PC it replaced (if any) is revoked: its channel closes (ADR-020).
        const newHub = data.data.hub_id
        tellChannel(environment, 'replace', (channels) =>
          channels.closeOthers(roomOf(r.restaurant.id, data.data.location_id), newHub),
        )
        // What is live is now the new PC's (D1): the location's panels read again (task 1.11c-3).
        tellLive(environment, 'replace', (live) =>
          live.notify(roomOf(r.restaurant.id, data.data.location_id), 'snapshot'),
        )
        return json(201, answer)
      }
      switch (r.reason) {
        case 'invalid_ticket':
          return error(401, 'invalid_ticket', 'La sesión venció. Vuelve a entrar con tu correo.')
        case 'no_access':
          return error(403, 'no_access', 'Tu cuenta no administra ese restaurante.')
        case 'not_empty':
          return error(409, 'not_empty', 'Ese restaurante ya tiene datos: elige una de sus sedes.')
        case 'no_copy':
          return error(
            409,
            'no_copy',
            'El PC de caja de esa sede todavía no subió sus datos a la nube. Actualízalo y ábrelo con internet, y vuelve a intentar.',
          )
        case 'location_has_hub':
          return json(409, {
            error: 'location_has_hub',
            message: 'Esa sede ya tiene un PC de caja. Si sigues, ese PC deja de funcionar.',
            hub: r.hub,
          })
        default:
          return error(409, 'hub_already_registered', 'Este PC de caja ya está registrado')
      }
    }

    // ── The owner's panel (session cookie) ──
    if (pathname.startsWith('/v1/panel/')) return await panelRoute(req, route, environment)
    if (req.method === 'GET' && pathname.startsWith('/v1/photos/'))
      return await photoRoute(req, route, environment)

    // ── What a registered hub does ──
    const snapshotKind = /^PUT \/v1\/snapshots\/([a-z_]{1,30})$/.exec(route)?.[1]
    if (
      route === 'POST /v1/events' ||
      route === 'GET /v1/events/last' ||
      route === 'GET /v1/hubs/copy' ||
      route === 'GET /v1/hubs/events' ||
      route.startsWith('GET /v1/hubs/members') ||
      route.startsWith('POST /v1/hubs/members') ||
      route === 'GET /v1/hubs/channel' ||
      route === 'POST /v1/hubs/commands/results' ||
      route === 'POST /v1/hubs/authorization-requests' ||
      route === 'POST /v1/hubs/sign-in-failures' ||
      route === 'GET /v1/hubs/records' ||
      route === 'POST /v1/hubs/edits' ||
      route === 'GET /v1/hubs/photos' ||
      /^(GET|PUT) \/v1\/hubs\/photos\/[^/]+$/.test(route) ||
      route === 'GET /v1/hubs/report-summary' ||
      route === 'GET /v1/hubs/tip-pool' ||
      snapshotKind
    ) {
      // The channel's upgrade says what is wrong before the credential (as the panel's live).
      if (
        route === 'GET /v1/hubs/channel' &&
        req.headers.get('upgrade')?.toLowerCase() !== 'websocket'
      )
        return error(
          426,
          'websocket_expected',
          'Esta dirección es solo para el canal del PC de caja',
          {
            upgrade: 'websocket',
          },
        )
      const credential = bearer(req)
      const hub = credential ? await cloud.authenticate(credential) : null
      if (!hub)
        return error(401, 'invalid_credential', 'Este PC de caja no está registrado o fue revocado')
      if (pathname.startsWith('/v1/hubs/members'))
        return await membersRoute(req, route, hub, environment)
      if (route === 'GET /v1/hubs/channel') return await channelRoute(req, hub, environment)
      if (route === 'GET /v1/hubs/records' || route === 'POST /v1/hubs/edits')
        return await hubRecordsRoute(req, route, hub, environment)
      if (pathname.startsWith('/v1/hubs/photos'))
        return await hubPhotoRoute(req, route, hub, environment)
      if (
        route === 'POST /v1/hubs/commands/results' ||
        route === 'POST /v1/hubs/authorization-requests'
      ) {
        const body = await jsonBody(req, 256 * 1024)
        if (body === TOO_LARGE) return tooLarge()
        const remote = new RemoteActions(environment.sql, environment.clock)
        let changed: number
        if (route === 'POST /v1/hubs/commands/results') {
          // Text Postgres cannot store (a NUL, a broken surrogate) is a 400, not a 500: the hub
          // isolates that record instead of retrying it forever.
          const data = ResultsBody.safeParse(body)
          if (!data.success || !isValidText(data.data))
            return error(400, 'invalid_data', 'Resultados con formato inesperado')
          changed = await remote.saveResults(hub, data.data.results)
        } else {
          const data = RequestsBody.safeParse(body)
          if (!data.success || !isValidText(data.data))
            return error(400, 'invalid_data', 'Solicitudes con formato inesperado')
          changed = await remote.saveRequests(hub, data.data.requests)
        }
        // The panels of the location read the actions again (only if something changed).
        if (changed > 0) notify(environment, hub, 'actions')
        return noContent()
      }
      if (route === 'POST /v1/hubs/sign-in-failures') {
        const body = await jsonBody(req, 256 * 1024)
        if (body === TOO_LARGE) return tooLarge()
        const data = SignInFailuresBody.safeParse(body)
        if (!data.success || !isValidText(data.data))
          return error(400, 'invalid_data', 'Intentos fallidos con formato inesperado')
        const saved = await saveSignInFailures(environment.sql, hub, data.data.failures, clock())
        // The «Caja» of the location's panels reads them again (only if something new came).
        if (saved > 0) notify(environment, hub, 'events')
        return noContent()
      }
      if (snapshotKind === 'copy') {
        const body = await jsonBody(req, MAX_COPY_BYTES)
        if (body === TOO_LARGE) return error(413, 'too_large', 'La copia pasa de 4 MB')
        const r = await saveCopy(environment.sql, hub, body, clock())
        if (typeof r === 'object') return error(400, 'invalid_data', r.invalid)
        if (r === 'revoked')
          return error(
            401,
            'invalid_credential',
            'Este PC de caja no está registrado o fue revocado',
          )
        // A hub from before 1.11b still edits on its own, and one that seeds an empty cloud sends
        // it once: what it brings becomes records (task 1.11b), without undoing the cloud's edits.
        const imported = await importHubCopy(environment.sql, hub, body, clock())
        if (imported.changed > 0)
          await tellHubs(environment, hub.restaurantId, imported.version, null)
        return noContent()
      }
      if (route === 'GET /v1/hubs/copy') {
        // A new register PC starts from the records (task 1.11b); from the last copy only if the
        // restaurant has none yet.
        const copy =
          (await copyFromRecords(environment.sql, hub)) ?? (await readCopy(environment.sql, hub))
        return copy ? json(200, copy) : error(404, 'no_copy', 'Esta sede no tiene copia en la nube')
      }
      if (route === 'GET /v1/hubs/report-summary')
        return await hubReportSummary(req, hub, environment, clock())
      if (route === 'GET /v1/hubs/tip-pool') {
        // What a new register PC starts its tip pool with: each day before what it downloads.
        const before = new URL(req.url).searchParams.get('before') ?? ''
        if (!isDay(before)) return error(400, 'invalid_data', 'Falta el día o no es válido')
        const days = await inRestaurant(
          environment.sql,
          hub.restaurantId,
          async (tx) => {
            const { live } = await locationScopes(tx, hub.restaurantId, hub.locationId)
            return tipDaysBefore(tx, live, before)
          },
          { readOnly: true },
        )
        return json(200, { days })
      }
      if (route === 'GET /v1/hubs/events') {
        const query = new URL(req.url).searchParams
        const fromDay = query.get('from_day') ?? ''
        const after = Number(query.get('after') ?? '0')
        // A real calendar day (2026-02-30 is not): Postgres would refuse it with a 500.
        const realDay =
          /^\d{4}-\d{2}-\d{2}$/.test(fromDay) &&
          !Number.isNaN(Date.parse(`${fromDay}T12:00:00Z`)) &&
          new Date(`${fromDay}T12:00:00Z`).toISOString().slice(0, 10) === fromDay
        if (!realDay || !Number.isSafeInteger(after) || after < 0)
          return error(400, 'invalid_data', 'Falta el día o la secuencia')
        return json(200, await bootstrapEvents(environment.sql, hub, fromDay, after))
      }
      if (snapshotKind !== undefined) {
        if (!isSnapshotKind(snapshotKind))
          return error(400, 'invalid_data', 'Ese tipo de instantánea no existe')
        const body = await jsonBody(req, MAX_SNAPSHOT_BYTES)
        if (body === TOO_LARGE) return error(413, 'too_large', 'La instantánea pasa de 2 MB')
        const r = await saveSnapshot(
          environment.sql,
          hub,
          snapshotKind,
          body,
          clock(),
          // Someone blocked or without «Entrar desde fuera»: their open panels close now.
          ({ sessionIds, rooms }) =>
            tellLive(environment, 'revoked', (live) =>
              Promise.all(
                sessionIds.flatMap((id) => rooms.map((room) => live.closeSession(room, id))),
              ),
            ),
        )
        if (typeof r === 'object') return error(400, 'invalid_data', r.invalid)
        if (r === 'revoked')
          return error(
            401,
            'invalid_credential',
            'Este PC de caja no está registrado o fue revocado',
          )
        if (r === 'saved') notify(environment, hub, 'snapshot')
        return noContent()
      }
      // Any call from the hub is a heartbeat; `x-faro-hub-max` says how far it has. It is never
      // what makes uploading fail.
      const previous = await cloud
        .heartbeat(hub, hubMaxOf(req.headers.get('x-faro-hub-max')))
        .catch((e) => {
          const { code, message } = (e ?? {}) as Record<string, unknown>
          console.error('Could not record the hub heartbeat:', { code, message })
          return undefined
        })
      // Back after a silence (or its first call ever): the panels stop saying «Sin noticias». A
      // hub that is no longer there (revoked meanwhile) or a heartbeat that failed tells nobody.
      const seen = previous?.previous
      const backOnline =
        previous !== null &&
        previous !== undefined &&
        (seen === null ||
          (seen instanceof Date && clock().getTime() - seen.getTime() > BACK_ONLINE_AFTER_MS))
      // Whether the restaurant's passwords changed (ADR-019): the hub reads the list if it differs.
      // Faro's support number: the hub keeps the last one for its screens (empty: not set).
      const support = await supportHeader(environment)
      const members: Record<string, string> = {
        'x-faro-members': await new Members(environment.sql, environment.clock)
          .stamp(hub.restaurantId)
          .catch(() => ''),
        ...(support !== undefined ? { [SUPPORT_HEADER]: support } : {}),
      }
      if (route === 'GET /v1/events/last') {
        const answer = json(200, { last_sequence: await cloud.lastSequence(hub) }, members)
        if (backOnline) notify(environment, hub, 'back_online')
        if (retriesStock(seen, clock())) await settleLater(environment, hub)
        return answer
      }
      const body = await jsonBody(req)
      if (body === TOO_LARGE) return tooLarge()
      const batch = Batch.safeParse(body)
      if (!batch.success)
        return error(400, 'invalid_data', `Un lote trae de 1 a ${MAX_EVENTS_PER_BATCH} eventos`)
      const { results, stock } = await cloud.receive(hub, batch.data.events)
      const answer = json(200, { results, last_sequence: await cloud.lastSequence(hub) }, members)
      // Only after the commit, and only if something new was stored: one notice per batch.
      if (results.some((r) => r.status === 'saved')) notify(environment, hub, 'events')
      else if (backOnline) notify(environment, hub, 'back_online')
      if (stock || retriesStock(seen, clock())) await settleLater(environment, hub)
      return answer
    }

    return error(404, 'not_found', 'Esa ruta no existe')
  } catch (e) {
    // An internal error is not shown to the hub, and only the bare minimum goes to the log: the
    // detail of a Postgres error may carry row values (restaurant data).
    const { code, constraint, message } = (e ?? {}) as Record<string, unknown>
    console.error('Cloud API error:', { route, code, constraint, message })
    return error(500, 'internal_error', 'La nube tuvo un problema. Se reintentará.')
  }
}

// ── Reports of the days before a register PC was installed (task 1.11c-3) ──

/** The longest period a register PC asks for (its own `MAX_REPORT_DAYS`). */
const MAX_HUB_SUMMARY_DAYS = 62

/**
 * The sum of the location's business-day summaries for a period, for a register PC installed from
 * the cloud (task 1.12): it has the events only from the day it was installed, and it adds this to
 * its own. With the cloud's configuration, which the hub compares with its own.
 */
/**
 * Shorter than the panel's: the register waits 8 s for the hub, and the hub adds its own days
 * after the cloud answers (it asks again on a 202).
 */
const HUB_REPORT_BUDGET = { days: 62, ms: 2_500 }

async function hubReportSummary(
  req: Request,
  hub: AuthenticatedHub,
  environment: ApiEnv,
  now: Date,
): Promise<Response> {
  const query = new URL(req.url).searchParams
  const from = query.get('from') ?? ''
  const until = query.get('until') ?? ''
  if (!isDay(from) || !isDay(until) || from > until)
    return error(400, 'invalid_data', 'Faltan las fechas o no son válidas')
  if (dayCount(from, until) > MAX_HUB_SUMMARY_DAYS)
    return error(400, 'invalid_data', `Elige un período de ${MAX_HUB_SUMMARY_DAYS} días o menos`)
  const answer = await inRestaurant(
    environment.sql,
    hub.restaurantId,
    async (tx) => {
      const { config: full } = await readConfig(tx, hub.restaurantId, hub.locationId)
      const config = { sales_by_waiter: full.sales_by_waiter, rounding_mode: full.rounding_mode }
      const { all } = await locationScopes(tx, hub.restaurantId, hub.locationId)
      const period = await summarizePeriod(tx, all, hub.locationId, from, until, config, {
        budget: environment.reportBudget ?? HUB_REPORT_BUDGET,
      })
      // The tip pool's balance before the period: the hub adds it at the end, as the panel does.
      const tipPoolOpening = period.status === 'ready' ? await tipPoolBefore(tx, all, from) : 0
      return { period, config, tipPoolOpening }
    },
    { readOnly: true },
  )
  if (answer.period.computed.length > 0)
    await inRestaurant(environment.sql, hub.restaurantId, (tx) =>
      saveDays(tx, hub.restaurantId, hub.locationId, answer.period.computed, now),
    ).catch((e) => {
      const { code, message } = (e ?? {}) as Record<string, unknown>
      console.error('Could not save the report summaries:', { code, message })
    })
  const p = answer.period
  if (p.status === 'preparing') return json(202, { preparing: { ready: p.ready, total: p.total } })
  return json(200, {
    config: answer.config,
    summary: p.summary,
    tip_pool_opening: answer.tipPoolOpening,
  })
}

const dayCount = (from: string, until: string) =>
  Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1

// ── People's accounts, from the register PC (ADR-019) ──────────────────

const MEMBER_ERRORS: Record<Extract<MemberAnswer, { ok: false }>['reason'], [number, string]> = {
  not_member: [404, 'Esa persona no tiene su cuenta de Faro ligada a este restaurante.'],
  invalid_credentials: [401, 'Revisa el correo y la contraseña.'],
  wait: [429, 'Demasiados intentos. Espera un momento y vuelve a intentar.'],
  invalid_password: [
    400,
    'La contraseña nueva debe tener al menos 10 caracteres y ser distinta de la actual.',
  ],
  other_restaurant: [
    409,
    'Esta persona también trabaja en otro restaurante: solo Faro le restablece la contraseña.',
  ],
  taken: [409, 'Ese correo ya está ligado a otra persona de este restaurante.'],
}

async function membersRoute(
  req: Request,
  route: string,
  hub: AuthenticatedHub,
  environment: ApiEnv,
): Promise<Response> {
  const members = new Members(environment.sql, environment.clock)
  if (route === 'GET /v1/hubs/members') return json(200, await members.list(hub))
  const body = await jsonBody(req, 8 * 1024)
  if (body === TOO_LARGE) return tooLarge()
  const answer = (r: MemberAnswer) => {
    if (r.ok) return json(200, r)
    const [status, message] = MEMBER_ERRORS[r.reason]
    return json(status, {
      error: r.reason,
      message,
      ...(r.waitMs ? { wait_ms: r.waitMs } : {}),
    })
  }
  const invalid = () => error(400, 'invalid_data', 'Datos con formato inesperado')
  if (route === 'POST /v1/hubs/members') {
    const data = NewMember.safeParse(body)
    return data.success ? answer(await members.upload(hub, data.data)) : invalid()
  }
  if (route === 'POST /v1/hubs/members/confirm') {
    const data = Confirmation.safeParse(body)
    return data.success ? answer(await members.confirm(hub, data.data)) : invalid()
  }
  if (route === 'POST /v1/hubs/members/password') {
    const data = PasswordChange.safeParse(body)
    return data.success ? answer(await members.changePassword(hub, data.data)) : invalid()
  }
  if (route === 'POST /v1/hubs/members/reset') {
    const data = Reset.safeParse(body)
    return data.success ? answer(await members.reset(hub, data.data)) : invalid()
  }
  return error(404, 'not_found', 'Esa ruta no existe')
}

// ── Accounts ───────────────────────────────────────────────────────────

const AccountSignIn = z.strictObject({
  email: z.string().min(1).max(254),
  password: z.string().min(1).max(200),
})
const NewPassword = z.strictObject({
  ticket: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
})

const signedIn = (r: Extract<SignInResult, { ok: true }>) =>
  json(200, {
    ticket: r.ticket,
    account: { email: r.account.email, name: r.account.name },
    must_change_password: r.must_change_password,
    restaurants: r.restaurants,
  })

/** The same for everything: it does not say whether the email has an account. */
const INVALID_ACCOUNT = 'Revisa el correo y la contraseña.'

async function accountRoute(req: Request, route: string, environment: ApiEnv): Promise<Response> {
  const accounts = new Accounts(environment.sql, environment.clock)
  const body = await jsonBody(req, 4 * 1024)
  if (body === TOO_LARGE) return tooLarge()
  if (route === 'POST /v1/accounts/sign-in') {
    const data = AccountSignIn.safeParse(body)
    if (!data.success) return error(400, 'invalid_data', 'Faltan el correo o la contraseña')
    const ip = req.headers.get('cf-connecting-ip')
    if (environment.limiter) {
      const keys = [
        ...(ip ? [`ip:${ip}`] : []),
        `email:${data.data.email.trim().toLowerCase().slice(0, 254)}`,
      ]
      for (const key of keys)
        if (!(await environment.limiter.limit({ key })).success) return waitResponse(60_000)
    }
    const r = await accounts.signIn({ ...data.data, ip })
    if (r.ok) return signedIn(r)
    if (r.reason === 'wait') return waitResponse(r.waitMs)
    return json(401, {
      error: 'invalid_credentials',
      message: INVALID_ACCOUNT,
      ...(r.waitMs > 0 ? { wait_ms: r.waitMs } : {}),
    })
  }
  const data = NewPassword.safeParse(body)
  if (!data.success) return error(400, 'invalid_data', 'Falta la contraseña nueva')
  const r = await accounts.changePassword(data.data.ticket, data.data.password)
  if (r.ok) return signedIn(r)
  if (r.reason === 'invalid_password')
    return error(400, 'invalid_password', 'La contraseña debe tener al menos 10 caracteres.')
  return error(401, 'invalid_ticket', 'La sesión venció. Vuelve a entrar con tu correo.')
}

// ── Panel ──────────────────────────────────────────────────────────────

/** With a username from before ADR-019 (it lasts while the restaurant's hub still uploads them). */
const SignIn = z.strictObject({
  restaurant: z.string().min(1).max(80),
  username: z.string().min(1).max(100),
  password: z.string().min(1).max(200),
})
/** With the email and password of the Faro account (ADR-019). */
const AccountSignIn2 = z.strictObject({
  email: z.string().min(1).max(254),
  password: z.string().min(1).max(200),
  restaurant_id: z.string().length(26).optional(),
  new_password: z.string().min(1).max(200).optional(),
})
const SwitchRestaurant = z.strictObject({ restaurant_id: z.string().length(26) })
const PanelPassword = z.strictObject({
  current: z.string().min(1).max(200),
  password: z.string().min(1).max(200),
})

const sessionCookie = (value: string, maxAgeSeconds: number) =>
  `${COOKIE_NAME}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}`
const CLEAR_COOKIE = { 'set-cookie': sessionCookie('', 0) }

/** The panel cookie's value, if the request brings one. */
function cookieOf(req: Request): string | null {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const [name, ...value] = part.trim().split('=')
    if (name === COOKIE_NAME) return value.join('=')
  }
  return null
}

/** The same for everything: it does not say which of the three was wrong. */
const INVALID_CREDENTIALS = 'Revisa el restaurante, el usuario y la contraseña.'
const waitResponse = (waitMs: number) =>
  error(
    429,
    'wait',
    `Demasiados intentos. Espera ${Math.ceil(waitMs / 1000)} segundos y vuelve a intentar.`,
    { 'retry-after': String(Math.ceil(waitMs / 1000)) },
  )

/**
 * The panel's routes with a session, and the permission each one asks for besides the session
 * (which already requires `remote_access`). docs/PANEL.md#quién-entra.
 */
const PANEL_ROUTES = {
  'GET /v1/panel/me': null,
  'GET /v1/panel/summary': VIEW_REPORTS,
  'GET /v1/panel/reports': VIEW_REPORTS,
  'GET /v1/panel/floor': REMOTE_ACCESS,
  'GET /v1/panel/register': VIEW_REPORTS,
  'GET /v1/panel/alerts': VIEW_REPORTS,
  'GET /v1/panel/live': REMOTE_ACCESS,
  // Remote actions (task 1.11d): each command also asks for its own permission (`remote.ts`).
  'GET /v1/panel/actions': REMOTE_ACCESS,
  'POST /v1/panel/commands': REMOTE_ACCESS,
  'GET /v1/panel/menu': REMOTE_ACCESS,
  'GET /v1/panel/staff': MANAGE_USERS,
  // The restaurant's data (task 1.11b): each edit asks for its own permission (`records.ts`).
  'GET /v1/panel/records': REMOTE_ACCESS,
  'POST /v1/panel/edits': REMOTE_ACCESS,
  'POST /v1/panel/photos': REMOTE_ACCESS,
  // The inventory (tasks 2.1 and 2.2): each one also asks for `manage_inventory` (`inventory.ts`).
  'GET /v1/panel/inventory': REMOTE_ACCESS,
  'GET /v1/panel/inventory/movements': REMOTE_ACCESS,
  'POST /v1/panel/inventory/movements': REMOTE_ACCESS,
  // Closing the register or reading the reports: checked in the route (either one).
  'GET /v1/panel/sign-in-failures': null,
} as const satisfies Record<string, string | null>
type PanelRoute = keyof typeof PANEL_ROUTES

const NO_PERMISSION: Record<NonNullable<(typeof PANEL_ROUTES)[PanelRoute]>, string> = {
  [VIEW_REPORTS]: 'No tienes permiso para ver los reportes',
  [REMOTE_ACCESS]: 'No tienes permiso para entrar desde fuera del local',
  [MANAGE_USERS]: 'Tu rol no puede administrar el personal',
}

async function panelRoute(req: Request, route: string, environment: ApiEnv): Promise<Response> {
  const panel = new Panel(environment.sql, environment.clock, {
    // A session revoked while being checked: its open sockets close too (review 1.11c-2, point 8).
    onSessionRevoked: ({ sessionId, rooms }) =>
      tellLive(environment, 'revoked', (live) =>
        Promise.all(rooms.map((room) => live.closeSession(room, sessionId))),
      ),
    reportBudget: environment.reportBudget,
  })
  const url = new URL(req.url)

  if (req.method === 'POST') {
    // Everything that changes something comes from the panel's own page (CSRF, OWASP): `Origin`
    // missing, `null` or from another site is refused.
    const origin = req.headers.get('origin')
    if (!origin || origin !== (environment.panelOrigin ?? url.origin))
      return error(403, 'invalid_origin', 'Esta acción solo se puede hacer desde el panel')
  }

  if (route === 'POST /v1/panel/sign-in') {
    if (!(req.headers.get('content-type') ?? '').startsWith('application/json'))
      return error(400, 'invalid_data', 'Datos con formato inesperado')
    const body = await jsonBody(req, 4 * 1024)
    if (body === TOO_LARGE) return tooLarge()
    const ip = req.headers.get('cf-connecting-ip')
    const withAccount = AccountSignIn2.safeParse(body)
    if (withAccount.success) {
      const d = withAccount.data
      if (environment.limiter) {
        const keys = [
          ...(ip ? [`ip:${ip}`] : []),
          `email:${d.email.trim().toLowerCase().slice(0, 254)}`,
        ]
        for (const key of keys)
          if (!(await environment.limiter.limit({ key })).success) return waitResponse(60_000)
      }
      const r = await panel.signInWithAccount({
        email: d.email,
        password: d.password,
        restaurantId: d.restaurant_id,
        newPassword: d.new_password,
        ip,
      })
      if (r.ok) return json(200, r.me, { 'set-cookie': sessionCookie(r.cookie, SESSION_MS / 1000) })
      if (r.reason === 'wait') return waitResponse(r.waitMs)
      if (r.reason === 'must_change_password')
        return error(
          403,
          'must_change_password',
          'Tu contraseña es temporal: pon una nueva para entrar.',
        )
      if (r.reason === 'invalid_password')
        return error(
          400,
          'invalid_password',
          'La contraseña nueva debe tener al menos 10 caracteres y ser distinta de la temporal.',
        )
      const waitMs = r.waitMs ?? 0
      return json(
        401,
        {
          error: 'invalid_credentials',
          message: INVALID_ACCOUNT,
          ...(waitMs > 0 ? { wait_ms: waitMs } : {}),
        },
        waitMs > 0 ? { 'retry-after': String(Math.ceil(waitMs / 1000)) } : {},
      )
    }
    const data = SignIn.safeParse(body)
    if (!data.success) return error(400, 'invalid_data', 'Faltan el correo o la contraseña')
    if (environment.limiter) {
      const keys = [
        ...(ip ? [`ip:${ip}`] : []),
        // Normalized as in panel_attempts: «ANA» and «ana» are the same user.
        `user:${data.data.restaurant.trim().toLowerCase()}:${normalizeUsername(data.data.username) ?? data.data.username.trim().toLowerCase().slice(0, 100)}`,
      ]
      for (const key of keys)
        if (!(await environment.limiter.limit({ key })).success) return waitResponse(60_000)
    }
    const r = await panel.signIn({ ...data.data, ip })
    if (r.ok) return json(200, r.me, { 'set-cookie': sessionCookie(r.cookie, SESSION_MS / 1000) })
    if (r.reason === 'wait') return waitResponse(r.waitMs)
    return json(
      401,
      {
        error: 'invalid_credentials',
        message: INVALID_CREDENTIALS,
        ...(r.waitMs > 0 ? { wait_ms: r.waitMs } : {}),
      },
      r.waitMs > 0 ? { 'retry-after': String(Math.ceil(r.waitMs / 1000)) } : {},
    )
  }

  if (route === 'POST /v1/panel/sign-out') {
    const ended = await panel.signOut(cookieOf(req))
    // Its open live sockets close too (the others of the person stay).
    if (ended)
      tellLive(environment, 'sign-out', (live) =>
        live.closeSession(roomOf(ended.restaurant.id, ended.locationId), ended.sessionId),
      )
    return noContent(CLEAR_COOKIE)
  }

  if (route === 'GET /v1/panel/live') return await liveRoute(req, panel, environment)

  // Another restaurant of the same account, and «Cambiar contraseña» (ADR-019).
  if (route === 'POST /v1/panel/restaurant' || route === 'POST /v1/panel/password') {
    const cookie = cookieOf(req)
    const session = await panel.session(cookie)
    if (!session)
      return error(
        401,
        'no_session',
        'Tu sesión terminó. Vuelve a entrar.',
        cookie === null ? {} : CLEAR_COOKIE,
      )
    if (!session.accountId)
      return error(403, 'no_account', 'Entra con tu correo para usar esta opción.')
    const body = await jsonBody(req, 4 * 1024)
    if (body === TOO_LARGE) return tooLarge()
    if (route === 'POST /v1/panel/restaurant') {
      const data = SwitchRestaurant.safeParse(body)
      if (!data.success) return error(400, 'invalid_data', 'Falta el restaurante')
      const r = await panel.switchRestaurant(session, data.data.restaurant_id)
      if (!r.ok) return error(403, 'no_permission', 'No puedes entrar a ese restaurante')
      tellLive(environment, 'sign-out', (live) =>
        live.closeSession(roomOf(session.restaurant.id, session.locationId), session.sessionId),
      )
      return json(200, r.me, { 'set-cookie': sessionCookie(r.cookie, SESSION_MS / 1000) })
    }
    const data = PanelPassword.safeParse(body)
    if (!data.success) return error(400, 'invalid_data', 'Faltan la contraseña actual o la nueva')
    const r = await panel.changePassword(session, data.data.current, data.data.password)
    if (r.ok) return json(200, r.me, { 'set-cookie': sessionCookie(r.cookie, SESSION_MS / 1000) })
    if (r.reason === 'wait') return waitResponse(r.waitMs ?? 60_000)
    if (r.reason === 'invalid_password')
      return error(
        400,
        'invalid_password',
        'La contraseña nueva debe tener al menos 10 caracteres y ser distinta de la actual.',
      )
    return error(401, 'invalid_credentials', 'La contraseña actual no es esa.')
  }

  if (!Object.hasOwn(PANEL_ROUTES, route)) return error(404, 'not_found', 'Esa ruta no existe')
  const needs = PANEL_ROUTES[route as PanelRoute]

  const cookie = cookieOf(req)
  const session: PanelSession | null = await panel.session(cookie)
  if (!session)
    return error(
      401,
      'no_session',
      'Tu sesión terminó. Vuelve a entrar.',
      cookie === null ? {} : CLEAR_COOKIE,
    )
  if (needs && !session.user.permissions.includes(needs))
    return error(403, 'no_permission', NO_PERMISSION[needs])
  if (route === 'GET /v1/panel/me') return json(200, await panel.me(session))
  if (route === 'GET /v1/panel/summary') return json(200, await panel.summary(session))
  const param = (name: string) => url.searchParams.get(name) || undefined
  if (route === 'GET /v1/panel/floor') {
    // The version of the plan the panel already has: if it is the current one, it does not travel.
    const plan = param('plan')
    return json(200, await panel.floor(session, plan && plan.length <= 128 ? plan : null))
  }
  if (route === 'GET /v1/panel/register') return json(200, await panel.register(session))
  if (
    route === 'GET /v1/panel/records' ||
    route === 'POST /v1/panel/edits' ||
    route === 'POST /v1/panel/photos'
  )
    return await panelRecordsRoute(req, route, session, environment)
  if (
    route === 'GET /v1/panel/inventory' ||
    route === 'GET /v1/panel/inventory/movements' ||
    route === 'POST /v1/panel/inventory/movements'
  )
    return await inventoryRoute(req, route, session, environment)
  if (
    route === 'GET /v1/panel/actions' ||
    route === 'POST /v1/panel/commands' ||
    route === 'GET /v1/panel/menu' ||
    route === 'GET /v1/panel/staff'
  )
    return await actionsRoute(req, route, session, environment)
  if (route === 'GET /v1/panel/sign-in-failures') {
    if (!SIGN_IN_FAILURE_PERMISSIONS.some((p) => session.user.permissions.includes(p)))
      return error(
        403,
        'no_permission',
        'Solo quien cierra la caja o ve los reportes ve los intentos fallidos',
      )
    const r = await panel.signInFailures(session, param('day'))
    if ('error' in r) return error(400, 'invalid_data', r.error)
    return json(200, r)
  }
  if (route === 'GET /v1/panel/alerts') {
    const r = await panel.alerts(session, param('day'))
    if ('error' in r) return error(400, 'invalid_data', r.error)
    return json(200, r)
  }

  const r = await panel.report(session, param('from'), param('until'))
  if ('error' in r) return error(400, 'invalid_data', r.error)
  // A long period still being prepared (task 1.11c-3): the panel asks again in a moment.
  if ('preparing' in r) return json(202, r)
  return json(200, r)
}

// ── Remote actions (task 1.11d, ADR-020) ──────────────────────────────

const roomOfSession = (s: PanelSession) => roomOf(s.restaurant.id, s.locationId)

/** Whether the location's PC is on the channel; without channels (tests of the hub), never. */
async function hubConnected(
  environment: ApiEnv,
  s: PanelSession,
  activeHub: string | null,
): Promise<boolean> {
  if (!environment.channels) return false
  try {
    return (await environment.channels.status(roomOfSession(s), activeHub)).connected
  } catch (e) {
    const { message } = (e ?? {}) as Record<string, unknown>
    console.error('Could not ask the hub channel:', { message })
    return false
  }
}

const HUB_OFFLINE = 'El local no tiene conexión: no se puede aplicar ahora'

async function actionsRoute(
  req: Request,
  route: string,
  session: PanelSession,
  environment: ApiEnv,
): Promise<Response> {
  const remote = new RemoteActions(environment.sql, environment.clock)
  if (route === 'GET /v1/panel/menu') return json(200, await remote.menu(session))
  if (route === 'GET /v1/panel/staff') return json(200, await remote.staff(session))
  // Commands go only to the location's active hub: a revoked PC whose socket is still open
  // never counts as connected and never gets one (ADR-020).
  const activeHub = await remote.activeHub(session)
  if (route === 'GET /v1/panel/actions')
    return json(
      200,
      await remote.list(session, await hubConnected(environment, session, activeHub)),
    )

  const body = await jsonBody(req, 8 * 1024)
  if (body === TOO_LARGE) return tooLarge()
  // Said before trying: without the location on the channel nothing is recorded or sent.
  if (!(await hubConnected(environment, session, activeHub)))
    return error(409, 'hub_offline', HUB_OFFLINE)
  const r = await remote.createCommand(session, body)
  if (!r.ok) return error(r.status, r.code, r.message)
  let delivered = false
  try {
    delivered = (
      await (environment.channels as HubChannels).send(roomOfSession(session), r.command, activeHub)
    ).delivered
  } catch (e) {
    const { message } = (e ?? {}) as Record<string, unknown>
    console.error('Could not send the command to the hub channel:', { message })
  }
  if (!delivered) {
    await remote.notDelivered(session, r.command.id)
    return error(409, 'hub_offline', HUB_OFFLINE)
  }
  // The other panels of the location see it «on its way».
  tellLive(environment, 'actions', (live) => live.notify(roomOfSession(session), 'actions'))
  return json(201, { id: r.command.id, expires_at: r.command.expires_at })
}

/**
 * `GET /v1/hubs/channel`: the register PC's WebSocket to the cloud (ADR-020). The credential was
 * already checked; the room is the hub's own location, never something it says.
 */
async function channelRoute(
  req: Request,
  hub: AuthenticatedHub,
  environment: ApiEnv,
): Promise<Response> {
  if (!environment.channels)
    return error(503, 'no_channel', 'El canal no está disponible; se vuelve a intentar.')
  const url = new URL(req.url)
  // What the Durable Object receives: the handshake without the credential and without any
  // `x-faro-*` the PC made up, plus the hub the Worker checked.
  const headers = new Headers()
  req.headers.forEach((value, name) => {
    if (!name.startsWith('x-faro-') && name !== 'authorization' && name !== 'cookie')
      headers.set(name, value)
  })
  headers.set(HUB_HEADER, hub.id)
  return environment.channels.connect(
    roomOf(hub.restaurantId, hub.locationId),
    new Request(`${url.origin}/v1/hubs/channel`, { method: 'GET', headers }),
  )
}

/**
 * `GET /v1/panel/live`: the panel's WebSocket (docs/PANEL.md#aviso-en-vivo-websocket). Everything is checked here,
 * before touching the Durable Object: the upgrade, the `Origin` (a page from another site can open
 * a WebSocket with the cookie: CSWSH, OWASP), the session and its permission. The room comes from
 * the session, never from the address.
 */
async function liveRoute(req: Request, panel: Panel, environment: ApiEnv): Promise<Response> {
  const url = new URL(req.url)
  if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket')
    return error(426, 'websocket_expected', 'Esta dirección es solo para el panel en vivo', {
      upgrade: 'websocket',
    })
  const origin = req.headers.get('origin')
  if (!origin || origin !== (environment.panelOrigin ?? url.origin))
    return error(403, 'invalid_origin', 'El panel en vivo solo se abre desde el panel')
  const cookie = cookieOf(req)
  const session = await panel.session(cookie)
  if (!session)
    return error(
      401,
      'no_session',
      'Tu sesión terminó. Vuelve a entrar.',
      cookie === null ? {} : CLEAR_COOKIE,
    )
  const needs = PANEL_ROUTES['GET /v1/panel/live']
  if (!session.user.permissions.includes(needs))
    return error(403, 'no_permission', NO_PERMISSION[needs])
  if (!environment.live)
    return error(503, 'no_live', 'El panel en vivo no está disponible; se actualiza solo.')
  // What the Durable Object receives: the browser's handshake without its cookie and without any
  // `x-faro-*` it made up, plus the session the Worker checked.
  const headers = new Headers()
  req.headers.forEach((value, name) => {
    if (!name.startsWith('x-faro-') && name !== 'cookie') headers.set(name, value)
  })
  headers.set(SESSION_HEADER, session.sessionId)
  headers.set(EXPIRES_HEADER, session.expiresAt)
  return environment.live.connect(
    roomOf(session.restaurant.id, session.locationId),
    new Request(`${url.origin}/v1/panel/live`, { method: 'GET', headers }),
  )
}

// ── The restaurant's data, owned by the cloud (task 1.11b, ADR-021) ────────

const EditBody = z.strictObject({
  operation: z.string().min(1).max(60),
  data: z.unknown(),
  /** The last version the editor had (the hub's cursor, or the panel's `version`). */
  after: z.int().min(0).optional(),
})
const HubEditBody = EditBody.extend({
  user_id: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  /** `entity:id` → the version the hub has, for what it has past `after` (its own saves). */
  known: z.record(z.string().max(80), z.int().min(0)).optional(),
})

/** The answer of an edit as HTTP: a conflict carries the records as they are now. */
function editResponse(
  r: EditAnswer,
  view: (records: StoredRecord[]) => StoredRecord[],
  headers: Record<string, string> = {},
): Response {
  if (r.ok)
    return json(200, { result: r.result, version: r.version, records: view(r.records) }, headers)
  if (r.status === 409)
    return json(409, { error: r.code, message: r.message, records: view(r.records) }, headers)
  return error(r.status, r.code, r.message, headers)
}

/**
 * Tells every location's hub that the restaurant's data changed (a `records_changed` command on
 * its channel, ADR-020): it downloads what it is missing. Only a hint: a hub that is not connected
 * downloads everything when it comes back (its `welcome`, and on startup).
 */
async function tellHubs(
  environment: ApiEnv,
  restaurantId: string,
  version: number,
  by: string | null,
): Promise<void> {
  if (!environment.channels) return
  // The lookup goes during the request: the Worker closes its database client right after the
  // answer, so only the sends to the channels are left for after (`waitUntil`).
  let hubs: { id: string; location_id: string }[]
  try {
    hubs = await inRestaurant(environment.sql, restaurantId, (tx) =>
      tx.query<{ id: string; location_id: string }>(
        `SELECT DISTINCT ON (location_id) id, location_id FROM hubs
         WHERE restaurant_id = $1 AND revoked_at IS NULL
         ORDER BY location_id, created_at DESC, id DESC`,
        [restaurantId],
      ),
    )
  } catch (e) {
    const { message } = (e ?? {}) as Record<string, unknown>
    console.error('Could not look up the hubs to tell:', { message })
    return
  }
  const now = (environment.clock ?? (() => new Date()))()
  tellChannel(environment, 'records', (channels) =>
    Promise.all(
      hubs.map((h) =>
        channels.send(
          roomOf(restaurantId, h.location_id),
          {
            id: newId(),
            kind: 'records_changed',
            data: { version },
            // Whoever edited; for what the cloud itself brought (a copy), the restaurant's id.
            by: { user_id: by ?? restaurantId, name: '' },
            issued_at: now.toISOString(),
            expires_at: new Date(now.getTime() + COMMAND_TTL_MS).toISOString(),
          },
          h.id,
        ),
      ),
    ),
  )
}

/** The records a hub downloads, and the edits its register forwards. */
async function hubRecordsRoute(
  req: Request,
  route: string,
  hub: AuthenticatedHub,
  environment: ApiEnv,
): Promise<Response> {
  const records = new CloudRecords(environment.sql, environment.clock)
  if (route === 'GET /v1/hubs/records') {
    const query = new URL(req.url).searchParams
    const after = Number(query.get('after') ?? '0')
    const limit = Number(query.get('limit') ?? '500')
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1)
      return error(400, 'invalid_data', 'Falta desde qué versión')
    return json(200, await records.pull(hub, after, Math.min(limit, 1000)))
  }
  const body = await jsonBody(req, 512 * 1024)
  if (body === TOO_LARGE) return tooLarge()
  const data = HubEditBody.safeParse(body)
  if (!data.success || !isValidText(data.data))
    return error(400, 'invalid_data', 'Edición con formato inesperado')
  const r = await records.edit({
    restaurantId: hub.restaurantId,
    locationId: hub.locationId,
    operation: data.data.operation,
    data: data.data.data,
    userId: data.data.user_id,
    origin: 'hub',
    hubId: hub.id,
    ...(data.data.after !== undefined ? { after: data.data.after } : {}),
    ...(data.data.known !== undefined ? { known: data.data.known } : {}),
  })
  if (r.ok) await tellHubs(environment, hub.restaurantId, r.version, data.data.user_id)
  // A new email may have created an account: the hub reads the members if this changed.
  const members = {
    'x-faro-members': await new Members(environment.sql, environment.clock)
      .stamp(hub.restaurantId)
      .catch(() => ''),
  }
  // What the hub applies carries the linked emails' verifiers, as its download does.
  const forHub =
    r.ok || r.status === 409
      ? await inRestaurant(
          environment.sql,
          hub.restaurantId,
          (tx) => forHubs(tx, hub.restaurantId, r.records),
          {
            readOnly: true,
          },
        )
      : []
  return editResponse(r, () => forHub, members)
}

/** Which entities the panel sees: the staff only for whoever manages it. */
const STAFF_ENTITIES = new Set(['roles', 'role_permissions', 'users', 'user_credentials'])

/** What the panel edits (`GET /v1/panel/records`) and its edits (`POST /v1/panel/edits`). */
async function panelRecordsRoute(
  req: Request,
  route: string,
  session: PanelSession,
  environment: ApiEnv,
): Promise<Response> {
  const records = new CloudRecords(environment.sql, environment.clock)
  const sees = (list: StoredRecord[]) =>
    list
      .filter(
        (r) => !STAFF_ENTITIES.has(r.entity) || session.user.permissions.includes(MANAGE_USERS),
      )
      .map(panelRecord)
  if (route === 'GET /v1/panel/records') {
    const r = await records.forPanel(session.restaurant.id, session.locationId)
    return json(200, {
      version: r.version,
      location_id: session.locationId,
      records: sees(r.records),
    })
  }
  if (route === 'POST /v1/panel/photos') {
    if (!session.user.permissions.includes('edit_catalog'))
      return error(403, 'no_permission', 'Tu rol no puede cambiar la carta')
    const body = await jsonBody(req, 2 * 1024 * 1024)
    if (body === TOO_LARGE) return error(413, 'too_large', 'La foto pesa más de 1 MB')
    const bytes = bytesOfDataUrl((body as { image?: unknown } | null)?.image)
    if (!bytes) return error(400, 'invalid_data', 'La foto debe ser una imagen WebP, JPEG o PNG')
    const r = await new Photos(environment.sql, environment.photos, environment.clock).save(
      session.restaurant.id,
      bytes,
      { userId: session.user.id },
    )
    if (!r.ok) return error(r.status, r.status === 503 ? 'no_photos' : 'invalid_data', r.message)
    return json(201, { photo: r.name })
  }
  const body = await jsonBody(req, 512 * 1024)
  if (body === TOO_LARGE) return tooLarge()
  const data = EditBody.safeParse(body)
  if (!data.success || !isValidText(data.data))
    return error(400, 'invalid_data', 'Edición con formato inesperado')
  const r = await records.edit({
    restaurantId: session.restaurant.id,
    locationId: session.locationId,
    operation: data.data.operation,
    data: data.data.data,
    userId: session.user.id,
    origin: 'panel',
    hubId: null,
    ...(data.data.after !== undefined ? { after: data.data.after } : {}),
  })
  // No hub has the inventory: there is nothing for them to download.
  if (r.ok && !inventoryOperationNamed(data.data.operation))
    await tellHubs(environment, session.restaurant.id, r.version, session.user.id)
  return editResponse(r, sees)
}

const MovementBody = z.strictObject({
  movement: StockMovementData,
  /** The last movement of that stock the screen had; null: it had none. */
  after: z.int().min(0).nullable(),
  /** A count: how many orders that cannot be taken the screen said there were (`pending.stuck`). */
  stuck: z.int().min(0).optional(),
})

/** The panel's «Inventario» (tasks 2.1 and 2.2, docs/PANEL.md). Its edits go through `edits`. */
async function inventoryRoute(
  req: Request,
  route: string,
  session: PanelSession,
  environment: ApiEnv,
): Promise<Response> {
  const inventory = new Inventory(environment.sql, environment.clock)
  const scope = {
    restaurantId: session.restaurant.id,
    locationId: session.locationId,
    userId: session.user.id,
  }
  const notAllowed = () => error(403, 'no_permission', 'Tu rol no puede administrar el inventario')
  if (route === 'GET /v1/panel/inventory') {
    const view = await inventory.read(scope)
    if (!view) return notAllowed()
    const answer = json(200, view)
    // Whoever opens it with something pending gets it done, also with the register PC off.
    if (view.pending.orders > 0 || view.pending.missed) await settleLater(environment, scope)
    return answer
  }
  if (route === 'GET /v1/panel/inventory/movements') {
    const query = new URL(req.url).searchParams
    const ingredient = query.get('ingredient')
    const before = query.get('before')
    const id = query.get('id')
    const kind = query.get('kind') ?? 'all'
    if (
      !ingredient ||
      !isHistoryKind(kind) ||
      !isValidId(ingredient) ||
      (id !== null && !isValidId(id)) ||
      (before !== null && !/^[1-9]\d{0,14}$/.test(before))
    )
      return error(400, 'invalid_data', 'Falta de qué insumo')
    const page = await inventory.history(
      scope,
      ingredient,
      before === null ? null : Number(before),
      id,
      kind,
    )
    return page ? json(200, page) : notAllowed()
  }
  const body = await jsonBody(req, 8 * 1024)
  if (body === TOO_LARGE) return tooLarge()
  const data = MovementBody.safeParse(body)
  if (!data.success || !isValidText(data.data))
    return error(400, 'invalid_data', 'Movimiento con formato inesperado')
  const r = await inventory.move(scope, data.data.movement, data.data.after, data.data.stuck)
  if (!r.ok) {
    // What there is now goes with the refusal: the person reads it before saving again.
    const { status, code, message, balance } = r
    const answer = json(status, { error: code, message, ...(balance ? { balance } : {}) })
    if (code === 'stock_pending' || code === 'stock_stuck') await settleLater(environment, scope)
    return answer
  }
  return json(200, { balance: r.balance, repeated: r.repeated })
}

/** Reads a raw body (a photo) without going over the limit. */
async function bytesBody(req: Request, maxBytes: number): Promise<Uint8Array | typeof TOO_LARGE> {
  if (Number(req.headers.get('content-length') ?? 0) > maxBytes) return TOO_LARGE
  const buffer = new Uint8Array(await req.arrayBuffer())
  return buffer.byteLength > maxBytes ? TOO_LARGE : buffer
}

/** A hub uploads its photos (once) and downloads the ones it is missing. */
async function hubPhotoRoute(
  req: Request,
  route: string,
  hub: AuthenticatedHub,
  environment: ApiEnv,
): Promise<Response> {
  const photos = new Photos(environment.sql, environment.photos, environment.clock)
  if (route === 'GET /v1/hubs/photos')
    return json(200, { photos: await photos.names(hub.restaurantId) })
  const name = route.split('/').pop() ?? ''
  if (!PHOTO_NAME.test(name)) return error(404, 'not_found', 'Esa foto no existe')
  if (req.method === 'GET')
    return photos.serve(hub.restaurantId, name, req.headers.get('if-none-match'))
  const bytes = await bytesBody(req, MAX_PHOTO_BYTES)
  if (bytes === TOO_LARGE) return error(413, 'too_large', 'La foto pesa más de 1 MB')
  const r = await photos.save(hub.restaurantId, bytes, { hubId: hub.id }, name)
  if (!r.ok) return error(r.status, r.status === 503 ? 'no_photos' : 'invalid_data', r.message)
  return noContent()
}

/**
 * `GET /v1/photos/<restaurant>/<name>`: a product photo for the panel (its session must be of that
 * restaurant) or for a hub of it (its credential). Never listed; with its ETag and cached by the
 * browser a year (`private`: no shared cache keeps it).
 */
async function photoRoute(req: Request, route: string, environment: ApiEnv): Promise<Response> {
  const [, , , restaurantId = '', name = ''] = route.split(' ')[1]?.split('/') ?? []
  if (!PHOTO_NAME.test(name) || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(restaurantId))
    return error(404, 'not_found', 'Esa foto no existe')
  const credential = bearer(req)
  let allowed = false
  if (credential) {
    const hub = await new Cloud(environment.sql, environment.clock).authenticate(credential)
    allowed = hub?.restaurantId === restaurantId
  } else {
    const session = await new Panel(environment.sql, environment.clock).session(cookieOf(req))
    allowed = session?.restaurant.id === restaurantId
  }
  if (!allowed) return error(404, 'not_found', 'Esa foto no existe')
  return new Photos(environment.sql, environment.photos, environment.clock).serve(
    restaurantId,
    name,
    req.headers.get('if-none-match'),
  )
}
