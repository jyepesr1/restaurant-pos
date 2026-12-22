import { eventFingerprint, ordersOf } from '@pos/sync'
import { z } from 'zod'
import type { Sql } from './sql'
import { missOrders, noteOrders } from './stock-queue'

// The cloud logic (task 1.10, ADR-016): restaurants, hub registration with a single-use code and
// receiving the events each hub uploads, without duplicates. It knows nothing about HTTP (that is
// `api.ts`) or how it connects to Postgres (`sql.ts`).

/** How many events fit in a batch. The hub uploads several at a time to catch up quickly. */
export const MAX_EVENTS_PER_BATCH = 500
/** An event bigger than this is not a POS event (the hub limits what it accepts). */
export const MAX_EVENT_BYTES = 64 * 1024
/** How long a registration code lasts. */
export const CODE_TTL_MS = 24 * 60 * 60 * 1000

const validYear = (t: string) => {
  const year = Number(t.slice(0, 4))
  return year >= 2000 && year <= 2999
}
/** "Z" or an offset of up to 14 hours (the largest that exists). */
const validOffset = (t: string) => {
  const m = /([+-])(\d{2}):?(\d{2})$/.exec(t)
  return !m || Number(m[2]) * 60 + Number(m[3]) <= 14 * 60
}

const Ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)

/**
 * The minimum the cloud requires of an event: the envelope with what the hub set. The data is not
 * checked here: the hub already accepted it, and the cloud does not reject what the hub accepted
 * (ADR-016).
 */
const EventUploaded = z.looseObject({
  id: Ulid,
  type: z.string().min(1).max(60),
  aggregate_type: z.string().min(1).max(30),
  aggregate_id: Ulid,
  sequence: z.int().min(1),
  // Reasonable dates for a POS: Postgres does not accept year 0 or impossible hour offsets.
  received_at: z.iso.datetime({ offset: true }).refine((t) => validYear(t) && validOffset(t)),
  business_day: z.iso.date().refine(validYear),
  data: z.record(z.string(), z.unknown()),
})

export const Registration = z.strictObject({
  code: z.string().min(1).max(40),
  /** The hub's restaurant: a code from another restaurant is refused without using it up. */
  restaurant_id: Ulid,
  hub_id: Ulid,
  location_id: Ulid,
  name: z.string().trim().min(1).max(60),
  instance: z.string().min(1).max(100),
})
export type Registration = z.infer<typeof Registration>

/** A restaurant's short name: lowercase letters and digits joined by single dashes. */
export const Slug = z
  .string()
  .max(60)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)

export const NewRestaurant = z.strictObject({
  /** The id it has in its hub; without it, a new restaurant (task 1.12): the cloud gives it one. */
  id: Ulid.optional(),
  name: z.string().trim().min(1).max(120),
  /** Without it, it comes from the name (`La Spritzzería` → `la-spritzzeria`). */
  slug: Slug.optional(),
})

/** The slug of a name: without accents, in lowercase, with dashes (the same as migration 2). */
export function slugOf(name: string): string {
  const slug = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '')
  return slug || 'restaurante'
}

const ULID_TEXT = /^[0-9A-HJKMNP-TV-Z]{26}$/
const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && ULID_TEXT.test(x)) : []

/**
 * The orders an uploaded event touches, as the hub indexes them (`ordersOf`): its aggregate, the
 * ones in `related` and the ones in `affects`. The cloud does not validate the data, so only
 * well-formed ids count.
 */
export function aggregatesOf(e: { aggregate_id: string; related?: unknown; affects?: unknown }) {
  return ordersOf({
    aggregate_id: e.aggregate_id,
    related: ids(e.related),
    affects: ids(e.affects),
  })
}

/**
 * What a business day's report reads beyond its own events (`reportData`): the whole history of
 * the orders and the shifts these events list. A new event of one of them can change those days.
 */
const READ_BY_DAY = [
  'OrderClosed',
  'ShiftClosed',
  'PaymentRecorded',
  'PaymentVoided',
  'RefundRecorded',
  'ItemVoided',
  'OrderCanceled',
  'CashMovementRecorded',
]

/** The charges of an order that a shift's close reads, also from another shift (`withOriginalPayments`). */
const CHARGES = ['PaymentRecorded', 'PaymentVoided', 'RefundRecorded']

/**
 * Marks old the report summaries (`report_days`, task 1.11c-3) that new events can change: the
 * days of the events themselves, and the days that read an order or a shift they touch (an
 * order's close, its voids and payments; a shift's close, which reads its charges). Also the
 * shifts of the charges already stored for those orders: a payment that arrives after its void
 * (an upload out of order) changes the close of the void's shift, which reads the payment it
 * reverses. Each day's `version` goes up; a missing day gets its row. In day order, so two hubs
 * of the location never wait on each other crosswise.
 */
async function staleReportDays(
  tx: Sql,
  hub: AuthenticatedHub,
  saved: readonly { row: Record<string, unknown>; aggregates: string[] }[],
) {
  const days = [...new Set(saved.map((v) => String(v.row.business_day)))]
  const keys = new Set<string>()
  for (const v of saved) {
    for (const a of v.aggregates) keys.add(a)
    const shift = (v.row.content as { data?: { register_shift_id?: unknown } }).data
      ?.register_shift_id
    if (typeof shift === 'string' && ULID_TEXT.test(shift)) keys.add(shift)
  }
  await tx.query(
    `WITH k AS (
       SELECT unnest($4::text[]) AS id
       UNION
       SELECT e.content -> 'data' ->> 'register_shift_id' FROM event_aggregates a
       JOIN events e ON e.restaurant_id = a.restaurant_id AND e.id = a.event_id
       WHERE a.restaurant_id = $1 AND a.aggregate_id = ANY($4::text[]) AND e.type = ANY($6::text[])
         AND e.content -> 'data' ->> 'register_shift_id' IS NOT NULL
     )
     INSERT INTO report_days (restaurant_id, location_id, business_day)
     SELECT $1, $2, x.d FROM (
       SELECT unnest($3::date[]) AS d
       UNION
       SELECT e.business_day FROM event_aggregates a
       JOIN events e ON e.restaurant_id = a.restaurant_id AND e.id = a.event_id
       WHERE a.restaurant_id = $1 AND a.aggregate_id IN (SELECT id FROM k)
         AND e.type = ANY($5::text[])
     ) x
     ORDER BY x.d
     ON CONFLICT (restaurant_id, location_id, business_day)
       DO UPDATE SET version = report_days.version + 1`,
    [hub.restaurantId, hub.locationId, days, [...keys], READ_BY_DAY, CHARGES],
  )
}

/**
 * Registrations into one location wait for each other until the end of the transaction: two of
 * them never both see the location without an active register PC.
 */
export async function lockLocation(tx: Sql, restaurantId: string, locationId: string) {
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1 || ':' || $2, 0))", [
    restaurantId,
    locationId,
  ])
}

/** What happened to each event in a batch. */
export type EventResult =
  | { id: string; status: 'saved' | 'already_stored' }
  /** The id already existed with other content: the stored one stays, the new one is for review. */
  | { id: string; status: 'divergent' }
  | { id: string | null; status: 'invalid'; reason: string }

export interface AuthenticatedHub {
  id: string
  restaurantId: string
  locationId: string
}

/**
 * Postgres does not store the null character or half a Unicode surrogate pair in `jsonb`: such a
 * text would make the whole batch fail. Values and keys are checked.
 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const NUL = String.fromCharCode(0)
const isInvalid = (text: string) => text.includes(NUL) || LONE_SURROGATE.test(text)
export function isValidText(value: unknown): boolean {
  // No recursion: deeply nested data does not exhaust the stack.
  const pendingList: unknown[] = [value]
  while (pendingList.length > 0) {
    const v = pendingList.pop()
    if (typeof v === 'string') {
      if (isInvalid(v)) return false
    } else if (Array.isArray(v)) pendingList.push(...v)
    else if (v && typeof v === 'object')
      for (const [k, x] of Object.entries(v)) {
        if (isInvalid(k)) return false
        pendingList.push(x)
      }
  }
  return true
}

/** A Postgres error for a value it rejects (class 22: dates, texts, numbers out of range). */
const isDataError = (e: unknown) => String((e as { code?: unknown })?.code ?? '').startsWith('22')

// ── Credentials ────────────────────────────────────────────────────────

/** SHA-256 in hexadecimal (Web Crypto: the same in Workers and in Node). */
export async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const randomBytes = (bytes: number) => crypto.getRandomValues(new Uint8Array(bytes))

/** A hub credential: 32 random bytes in base64url. Shown once; its fingerprint is stored. */
export function newCredential(): string {
  return btoa(String.fromCharCode(...randomBytes(32)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

/** No characters that get confused when read aloud (0/O, 1/I/L). */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

/** "K7PM-QX2R-9DHT": 12 characters to type by hand when installing the register PC. */
export function newCode(): string {
  const letters = [...randomBytes(12)].map((b) => ALPHABET[b % ALPHABET.length]).join('')
  return `${letters.slice(0, 4)}-${letters.slice(4, 8)}-${letters.slice(8)}`
}

/** The code however the person types it: without spaces or dashes and in uppercase. */
export const normalizeCode = (code: string) => code.replace(/[\s-]/g, '').toUpperCase()

// ── Operations ─────────────────────────────────────────────────────────

/**
 * Runs the job inside a single-restaurant transaction: the database's row-level security only
 * lets it see and write that restaurant's rows, even if a query forgets to filter.
 *
 * `readOnly`: the panel's reads. The whole transaction sees one snapshot of the database
 * (REPEATABLE READ: today's report, the open orders and the registers are the same photo even if
 * the hub uploads in between) and it cannot write. It must be the transaction's first statement.
 */
export function inRestaurant<T>(
  sql: Sql,
  restaurantId: string,
  job: (tx: Sql) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  return sql.transaction(async (tx) => {
    if (options.readOnly)
      await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    await tx.query("SELECT set_config('faro.restaurant_id', $1, true)", [restaurantId])
    await tx.query('SET LOCAL ROLE faro_data')
    return job(tx)
  })
}

/**
 * The location the panel shows: that of the restaurant's hub that called most recently (one not
 * revoked first). Today each restaurant has one location; several come later.
 */
export async function currentLocation(sql: Sql, restaurantId: string): Promise<string | null> {
  const [row] = await sql.query<{ location_id: string }>(
    `SELECT location_id FROM hubs WHERE restaurant_id = $1
     ORDER BY (revoked_at IS NULL) DESC, coalesce(last_seen_at, created_at) DESC, created_at DESC
     LIMIT 1`,
    [restaurantId],
  )
  return row?.location_id ?? null
}

export class Cloud {
  private readonly sql: Sql
  private readonly clock: () => Date

  constructor(sql: Sql, clock: () => Date = () => new Date()) {
    this.sql = sql
    this.clock = clock
  }

  private inRestaurant<T>(restaurantId: string, job: (tx: Sql) => Promise<T>): Promise<T> {
    return inRestaurant(this.sql, restaurantId, job)
  }

  /**
   * Creates the restaurant if it does not exist (with the same id it has in its hub). Without a
   * slug it gets one from its name; if that one is taken, `-2`, `-3`… A slug that was asked for and
   * is taken is not changed: `slug_taken`.
   */
  async createRestaurant(
    data: z.infer<typeof NewRestaurant> & { id: string },
  ): Promise<
    | { status: 'created'; slug: string }
    | { status: 'already_existed'; slug: string | null }
    | { status: 'slug_taken' }
  > {
    const existing = async () => {
      const [row] = await this.sql.query<{ slug: string | null }>(
        'SELECT slug FROM restaurants WHERE id = $1',
        [data.id],
      )
      return row ? ({ status: 'already_existed', slug: row.slug } as const) : null
    }
    const already = await existing()
    if (already) return already
    const base = data.slug ?? slugOf(data.name)
    for (let attempt = 0; attempt < 20; attempt++) {
      let slug = base
      if (!data.slug) {
        // The first free one among base, base-2, base-3…
        const taken = new Set(
          (
            await this.sql.query<{ slug: string }>(
              "SELECT slug FROM restaurants WHERE slug = $1 OR slug LIKE $1 || '-%'",
              [base],
            )
          ).map((r) => r.slug),
        )
        for (let n = 2; taken.has(slug); n++) slug = `${base.slice(0, 50)}-${n}`
      }
      try {
        const rows = await this.sql.query(
          `INSERT INTO restaurants (id, name, slug) VALUES ($1, $2, $3)
           ON CONFLICT (id) DO NOTHING RETURNING id`,
          [data.id, data.name, slug],
        )
        if (rows.length > 0) return { status: 'created', slug }
        return (await existing()) ?? { status: 'slug_taken' }
      } catch (e) {
        // Another restaurant took that slug in the meantime.
        if ((e as { code?: string }).code !== '23505') throw e
        if (data.slug) return (await existing()) ?? { status: 'slug_taken' }
      }
    }
    throw new Error('No se encontró un nombre corto libre para el restaurante')
  }

  /** A code to register one of the restaurant's hubs; null if the restaurant does not exist. */
  async createCode(restaurantId: string): Promise<{ code: string; expiresAt: string } | null> {
    const [exists] = await this.sql.query('SELECT 1 FROM restaurants WHERE id = $1', [restaurantId])
    if (!exists) return null
    const code = newCode()
    const expiresAt = new Date(this.clock().getTime() + CODE_TTL_MS).toISOString()
    await this.sql.query(
      'INSERT INTO registration_codes (fingerprint, restaurant_id, created_at, expires_at) VALUES ($1, $2, $3, $4)',
      [await sha256(normalizeCode(code)), restaurantId, this.clock().toISOString(), expiresAt],
    )
    return { code, expiresAt }
  }

  /**
   * Registers a hub with its code and returns its credential. The code expires after 24 hours and
   * belongs to a single hub: if the response was lost (the Wi-Fi dropped), the same hub can repeat
   * the registration with the same code until it expires and gets a new credential (the previous
   * one stops working). Another hub with a used code, or the same hub with another code, is not
   * registered. A code from another restaurant is refused and stays unused: the hub would end up
   * uploading its events to the wrong restaurant.
   */
  async registerHub(data: Registration): Promise<
    | { ok: true; credential: string; restaurantId: string }
    | {
        ok: false
        reason: 'invalid_code' | 'other_restaurant' | 'hub_already_registered' | 'location_has_hub'
      }
  > {
    const fingerprint = await sha256(normalizeCode(data.code))
    const credential = newCredential()
    const credentialHash = await sha256(credential)
    const now = this.clock().toISOString()
    try {
      return await this.sql.transaction(async (tx) => {
        // FOR UPDATE: two concurrent registrations with the same code do not both use it.
        const [code] = await tx.query<{ restaurant_id: string; hub_id: string | null }>(
          `SELECT restaurant_id, hub_id FROM registration_codes
           WHERE fingerprint = $1 AND expires_at > $2 FOR UPDATE`,
          [fingerprint, now],
        )
        if (!code) return { ok: false, reason: 'invalid_code' } as const
        if (code.restaurant_id !== data.restaurant_id)
          return { ok: false, reason: 'other_restaurant' } as const
        if (code.hub_id !== null) {
          // Already used: only the same hub can repeat it, and only if it was not revoked.
          if (code.hub_id !== data.hub_id) return { ok: false, reason: 'invalid_code' } as const
          const duplicate = await tx.query(
            `UPDATE hubs SET credential_hash = $2
             WHERE id = $1 AND revoked_at IS NULL RETURNING id`,
            [data.hub_id, credentialHash],
          )
          if (duplicate.length === 0) return { ok: false, reason: 'invalid_code' } as const
          return { ok: true, credential, restaurantId: code.restaurant_id } as const
        }
        const [already] = await tx.query('SELECT 1 FROM hubs WHERE id = $1', [data.hub_id])
        if (already) return { ok: false, reason: 'hub_already_registered' } as const
        // One active register PC per location (pending item of 1.12): a revoked PC that comes back
        // with a code does not join a location that already has another one. The code stays unused.
        await lockLocation(tx, code.restaurant_id, data.location_id)
        const [active] = await tx.query(
          `SELECT 1 FROM hubs
           WHERE restaurant_id = $1 AND location_id = $2 AND revoked_at IS NULL LIMIT 1`,
          [code.restaurant_id, data.location_id],
        )
        if (active) return { ok: false, reason: 'location_has_hub' } as const
        await tx.query(
          `INSERT INTO hubs (id, restaurant_id, location_id, name, instance, credential_hash, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            data.hub_id,
            code.restaurant_id,
            data.location_id,
            data.name,
            data.instance,
            credentialHash,
            now,
          ],
        )
        await tx.query(
          'UPDATE registration_codes SET used_at = $2, hub_id = $3 WHERE fingerprint = $1',
          [fingerprint, now, data.hub_id],
        )
        return { ok: true, credential, restaurantId: code.restaurant_id } as const
      })
    } catch (e) {
      // Two concurrent registrations of the same hub with different codes: the second hits the key.
      if ((e as { code?: string }).code === '23505')
        return { ok: false, reason: 'hub_already_registered' }
      throw e
    }
  }

  /** The hub that owns a credential, if it exists and is not revoked. */
  async authenticate(credential: string): Promise<AuthenticatedHub | null> {
    if (!credential || credential.length > 200) return null
    // Through a function: the API role does not read the credential fingerprints (migration 2).
    const [hub] = await this.sql.query<{ id: string; restaurant_id: string; location_id: string }>(
      'SELECT id, restaurant_id, location_id FROM hub_by_credential($1)',
      [await sha256(credential)],
    )
    return hub ? { id: hub.id, restaurantId: hub.restaurant_id, locationId: hub.location_id } : null
  }

  /** The restaurant and location of a hub (also a revoked one), to reach its channel. */
  async placeOf(hubId: string): Promise<{ restaurantId: string; locationId: string } | null> {
    const [hub] = await this.sql.query<{ restaurant_id: string; location_id: string }>(
      'SELECT restaurant_id, location_id FROM hubs WHERE id = $1',
      [hubId],
    )
    return hub ? { restaurantId: hub.restaurant_id, locationId: hub.location_id } : null
  }

  /**
   * Revokes a hub: its credential stops working. If its location is left without any active hub,
   * nobody can sign in to the panel with that location's users any more: they are removed (and
   * their panel sessions end) until another hub of the location uploads them again.
   */
  async revokeHub(
    hubId: string,
    /** The panel sessions it ended (task 1.11c-3): their open sockets close now. */
    onSessionsEnded?: (ended: { sessionIds: string[]; room: string }) => void,
  ): Promise<boolean> {
    const [hub] = await this.sql.query<{ restaurant_id: string; location_id: string }>(
      'SELECT restaurant_id, location_id FROM hubs WHERE id = $1 AND revoked_at IS NULL',
      [hubId],
    )
    if (!hub) return false
    const now = this.clock().toISOString()
    return this.inRestaurant(hub.restaurant_id, async (tx) => {
      const rows = await tx.query(
        'UPDATE hubs SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id',
        [hubId, now],
      )
      if (rows.length === 0) return false
      const [active] = await tx.query(
        `SELECT 1 FROM hubs WHERE restaurant_id = $1 AND location_id = $2 AND revoked_at IS NULL`,
        [hub.restaurant_id, hub.location_id],
      )
      const ended: string[] = []
      if (!active) {
        const byUser = await tx.query<{ id: string }>(
          `WITH gone AS (
             DELETE FROM remote_users WHERE restaurant_id = $1 AND location_id = $2 RETURNING user_id
           )
           UPDATE panel_sessions SET revoked_at = $3
           WHERE restaurant_id = $1 AND revoked_at IS NULL AND user_id IN (SELECT user_id FROM gone)
           RETURNING id`,
          [hub.restaurant_id, hub.location_id, now],
        )
        ended.push(...byUser.map((r) => r.id))
        // So the next hub's upload is not taken as «already the same».
        await tx.query(
          `UPDATE snapshots SET fingerprint = '', content = '{"users": 0}'::jsonb
           WHERE restaurant_id = $1 AND location_id = $2 AND kind = 'remote_users'`,
          [hub.restaurant_id, hub.location_id],
        )
        // The same for the Faro accounts (ADR-019): with no register PC in the location, nobody
        // there opens the panel or installs a PC by what its last hub said, and the sessions the
        // accounts opened in that location end. Faro's own access (`source = 'faro'`) stays.
        await tx.query(
          'DELETE FROM restaurant_members WHERE restaurant_id = $1 AND location_id = $2',
          [hub.restaurant_id, hub.location_id],
        )
        const byAccount = await tx.query<{ id: string }>(
          `UPDATE panel_sessions SET revoked_at = $3
           WHERE restaurant_id = $1 AND location_id = $2 AND account_id IS NOT NULL
             AND revoked_at IS NULL
           RETURNING id`,
          [hub.restaurant_id, hub.location_id, now],
        )
        ended.push(...byAccount.map((r) => r.id))
        // The record stays, emptied and dated now: «nobody there since the revocation». Without
        // it the restaurant would look like one from before task 1.15 and a new hub would get
        // every verifier, those of people archived included, before its first snapshot.
        await tx.query(
          `UPDATE snapshots SET fingerprint = '', content = '{"members": 0}'::jsonb, uploaded_at = $3
           WHERE restaurant_id = $1 AND location_id = $2 AND kind = 'members'`,
          [hub.restaurant_id, hub.location_id, now],
        )
      }
      return ended
    }).then((ended) => {
      if (ended === false) return false
      onSessionsEnded?.({
        sessionIds: [...new Set(ended)],
        room: `${hub.restaurant_id}:${hub.location_id}`,
      })
      return true
    })
  }

  /**
   * Saves a batch of the hub's events in one transaction. An event already stored (same id and
   * content) is not duplicated; one already stored with other content does not overwrite the
   * stored one and goes to `divergent_events`. Returns each one's result, in arrival order.
   */
  async receiveEvents(hub: AuthenticatedHub, rawList: readonly unknown[]): Promise<EventResult[]> {
    return (await this.receive(hub, rawList)).results
  }

  /** `receiveEvents`, and whether some of them may move the stock (`stock_queue`, task 2.3). */
  async receive(
    hub: AuthenticatedHub,
    rawList: readonly unknown[],
  ): Promise<{ results: EventResult[]; stock: boolean }> {
    const results: EventResult[] = []
    type ValidEntry = {
      index: number
      id: string
      fingerprint: string
      row: Record<string, unknown>
      /** The orders it touches (`event_aggregates`). */
      aggregates: string[]
    }
    const validEntries: ValidEntry[] = []
    /** The same id again in the batch: compared with whatever ends up stored. */
    const duplicatesInBatch: ValidEntry[] = []
    const seenSet = new Set<string>()
    rawList.forEach((raw, index) => {
      const r = EventUploaded.safeParse(raw)
      // The id is only returned if it looks like an id (the hub does not get arbitrary text back).
      const rawId = (raw as { id?: unknown } | null)?.id
      const id = typeof rawId === 'string' && rawId.length <= 26 ? rawId : null
      if (!r.success) {
        results[index] = { id, status: 'invalid', reason: 'format' }
        return
      }
      // The fingerprint also limits nesting: that way what follows does not walk bottomless data.
      let fingerprint: string
      try {
        fingerprint = eventFingerprint(r.data)
      } catch {
        results[index] = { id: r.data.id, status: 'invalid', reason: 'too_deeply_nested' }
        return
      }
      if (!isValidText(r.data)) {
        results[index] = { id: r.data.id, status: 'invalid', reason: 'invalid_character' }
        return
      }
      const content = JSON.stringify(r.data)
      if (new TextEncoder().encode(content).length > MAX_EVENT_BYTES) {
        results[index] = { id: r.data.id, status: 'invalid', reason: 'too_large' }
        return
      }
      const valid: ValidEntry = {
        index,
        id: r.data.id,
        fingerprint,
        row: {
          id: r.data.id,
          type: r.data.type,
          aggregate_type: r.data.aggregate_type,
          aggregate_id: r.data.aggregate_id,
          hub_sequence: r.data.sequence,
          business_day: r.data.business_day,
          received_at: r.data.received_at,
          content: r.data,
          fingerprint,
        },
        aggregates: aggregatesOf(r.data),
      }
      if (seenSet.has(r.data.id)) duplicatesInBatch.push(valid)
      else {
        seenSet.add(r.data.id)
        validEntries.push(valid)
      }
    })
    if (validEntries.length === 0) return { results, stock: false }
    const now = this.clock().toISOString()

    return this.inRestaurant(hub.restaurantId, async (tx) => {
      const insert = (rows: ValidEntry[]) =>
        tx.query<{ id: string }>(
          `INSERT INTO events (restaurant_id, id, hub_id, type, aggregate_type, aggregate_id,
                               hub_sequence, business_day, received_at, content, fingerprint,
                               saved_at)
           SELECT $1, x.id, $2, x.type, x.aggregate_type, x.aggregate_id,
                  x.hub_sequence, x.business_day, x.received_at, x.content, x.fingerprint, $4::timestamptz
           FROM jsonb_to_recordset($3::jsonb) AS x(
             id text, type text, aggregate_type text, aggregate_id text, hub_sequence bigint,
             business_day date, received_at timestamptz, content jsonb, fingerprint text)
           ON CONFLICT (restaurant_id, id) DO NOTHING
           RETURNING id`,
          [hub.restaurantId, hub.id, JSON.stringify(rows.map((v) => v.row)), now],
        )
      // A single statement for the whole batch. If the database rejects a value (a date Postgres
      // does not accept, for example), they are tried one by one: the bad one is invalid and the
      // rest go in. Otherwise the hub would retry forever a batch that never goes through.
      let toSave = validEntries
      let savedList: { id: string }[]
      await tx.query('SAVEPOINT batch')
      try {
        savedList = await insert(validEntries)
        await tx.query('RELEASE SAVEPOINT batch')
      } catch (e) {
        if (!isDataError(e)) throw e
        await tx.query('ROLLBACK TO SAVEPOINT batch')
        savedList = []
        toSave = []
        for (const v of validEntries) {
          await tx.query('SAVEPOINT single')
          try {
            savedList.push(...(await insert([v])))
            await tx.query('RELEASE SAVEPOINT single')
            toSave.push(v)
          } catch (e2) {
            if (!isDataError(e2)) throw e2
            await tx.query('ROLLBACK TO SAVEPOINT single')
            results[v.index] = { id: v.id, status: 'invalid', reason: 'rejected_by_database' }
          }
        }
      }

      const newer = new Set(savedList.map((g) => g.id))
      // What ended up stored for each id: the new one from this batch or the earlier one.
      const saved = new Map<string, string>()
      for (const v of toSave) if (newer.has(v.id)) saved.set(v.id, v.fingerprint)
      const toQuery = [
        ...new Set(
          [...toSave, ...duplicatesInBatch].map((v) => v.id).filter((id) => !saved.has(id)),
        ),
      ]
      if (toQuery.length > 0) {
        const rows = await tx.query<{ id: string; fingerprint: string }>(
          'SELECT id, fingerprint FROM events WHERE restaurant_id = $1 AND id = ANY($2::text[])',
          [hub.restaurantId, toQuery],
        )
        for (const f of rows) saved.set(f.id, f.fingerprint)
      }
      const inBatch = duplicatesInBatch.filter((v) => saved.has(v.id))
      const altered = [...toSave.filter((v) => !newer.has(v.id)), ...inBatch].filter(
        (v) => saved.get(v.id) !== v.fingerprint,
      )
      if (altered.length > 0)
        await tx.query(
          `INSERT INTO divergent_events (restaurant_id, event_id, hub_id, content, fingerprint)
           SELECT $1, x.id, $2, x.content, x.fingerprint
           FROM jsonb_to_recordset($3::jsonb) AS x(id text, content jsonb, fingerprint text)
           ON CONFLICT (restaurant_id, event_id, fingerprint) DO NOTHING`,
          [hub.restaurantId, hub.id, JSON.stringify(altered.map((d) => d.row))],
        )
      for (const v of [...toSave, ...duplicatesInBatch]) {
        if (!saved.has(v.id)) {
          // A repeat in the batch of one the database rejected: it shares the same fate.
          results[v.index] = { id: v.id, status: 'invalid', reason: 'rejected_by_database' }
          continue
        }
        const isNew = newer.has(v.id) && !duplicatesInBatch.includes(v)
        results[v.index] = {
          id: v.id,
          status: isNew
            ? 'saved'
            : saved.get(v.id) === v.fingerprint
              ? 'already_stored'
              : 'divergent',
        }
      }
      // What is stored with no gaps from sequence 1: the hub continues from there (`lastSequence`).
      // Besides the events this hub saved, what it just sent and was already stored with the same
      // content counts: a hub registered again after a revocation, or a new PC (task 1.12),
      // resends events that the previous registration already uploaded. A divergent one does not
      // count: its sequence is not the stored event's, so it would hide a gap.
      const received = [...toSave, ...duplicatesInBatch]
        .filter(
          (v) =>
            results[v.index]?.status === 'saved' || results[v.index]?.status === 'already_stored',
        )
        .map((v) => Number(v.row.hub_sequence))
      // The orders each event touches, in the same transaction: a report never sees an event
      // without its orders. Also for one already stored with the same content: the Worker from
      // before migration 2 saved events without them, and the hub resends them. The hub and the
      // sequence are the stored event's.
      const aggregateRows = [...toSave, ...duplicatesInBatch]
        .filter(
          (v) =>
            results[v.index]?.status === 'saved' || results[v.index]?.status === 'already_stored',
        )
        .flatMap((v) => v.aggregates.map((a) => ({ event_id: v.id, aggregate_id: a })))
      const linked = new Set<string>()
      if (aggregateRows.length > 0) {
        const added = await tx.query<{ event_id: string }>(
          `INSERT INTO event_aggregates (restaurant_id, event_id, aggregate_id, hub_id, hub_sequence)
           SELECT $1, e.id, x.aggregate_id, e.hub_id, e.hub_sequence
           FROM jsonb_to_recordset($2::jsonb) AS x(event_id text, aggregate_id text)
           JOIN events e ON e.restaurant_id = $1 AND e.id = x.event_id
           ON CONFLICT DO NOTHING
           RETURNING event_id`,
          [hub.restaurantId, JSON.stringify(aggregateRows)],
        )
        for (const r of added) linked.add(r.event_id)
      }
      // With it, what noting the orders needs to know, so that a restaurant without its inventory
      // on does not make one more trip for it.
      const [row] = await tx.query<{ inventory: boolean; shared: boolean }>(
        `UPDATE hubs SET contiguous_sequence = (
           SELECT coalesce(max(s.q), hubs.contiguous_sequence) FROM (
             SELECT q, row_number() OVER (ORDER BY q) AS n
             FROM (SELECT DISTINCT q FROM (
                     SELECT hub_sequence AS q FROM events WHERE restaurant_id = $1 AND hub_id = $2
                     UNION SELECT unnest($3::bigint[])
                   ) u WHERE q > hubs.contiguous_sequence) d
           ) s WHERE s.q = hubs.contiguous_sequence + s.n)
         WHERE id = $2
         RETURNING
           EXISTS (SELECT 1 FROM records r WHERE r.restaurant_id = $1
             AND r.entity = 'inventory_settings' AND r.content->>'enabled' = '1') AS inventory,
           EXISTS (SELECT 1 FROM hubs h WHERE h.restaurant_id = $1 AND h.id <> $2
             AND h.location_id = hubs.location_id AND h.revoked_at IS NULL) AS shared`,
        [hub.restaurantId, hub.id, received],
      )
      // The business days whose report summary these events can change (task 1.11c-3). After the
      // hub's row is locked (above): two batches of the same hub go one after the other, so the
      // second one sees the first one's events.
      // An event already stored that only now gets its orders (saved before migration 2) changes
      // what those days read too.
      const fresh = [
        ...toSave.filter((v) => results[v.index]?.status === 'saved'),
        ...[...toSave, ...duplicatesInBatch].filter(
          (v) => results[v.index]?.status === 'already_stored' && linked.has(v.id),
        ),
      ]
      if (fresh.length > 0) await staleReportDays(tx, hub, fresh)
      const stock =
        fresh.length > 0 &&
        row?.inventory === true &&
        (await this.noteStock(tx, hub, fresh, now, row.shared))
      return { results, stock }
    })
  }

  /**
   * Notes the orders that may move the stock (`noteOrders`). If only that fails, the sales are
   * stored all the same and the hub's row keeps from which one on they have to be looked at. If
   * not even that can be written, the batch is refused, as with any other failure of the database:
   * the hub sends it again and nothing is lost.
   */
  private async noteStock(
    tx: Sql,
    hub: AuthenticatedHub,
    fresh: Parameters<typeof noteOrders>[2],
    now: string,
    shared: boolean,
  ): Promise<boolean> {
    await tx.query('SAVEPOINT stock')
    try {
      return await noteOrders(tx, hub, fresh, now, shared)
    } catch (e) {
      const { code, message } = (e ?? {}) as Record<string, unknown>
      console.error('Could not note the orders that move the stock:', { code, message })
      await tx.query('ROLLBACK TO SAVEPOINT stock')
      await missOrders(tx, hub.id, fresh)
      return true
    }
  }

  /**
   * Up to which hub sequence everything is in the cloud, with no gaps from 1: it keeps uploading
   * from there. If an event could not be saved (invalid), it stays there and the hub must report
   * it.
   */
  async lastSequence(hub: AuthenticatedHub): Promise<number> {
    const [row] = await this.sql.query<{ s: string | number }>(
      'SELECT contiguous_sequence AS s FROM hubs WHERE id = $1',
      [hub.id],
    )
    return Number(row?.s ?? 0)
  }

  /**
   * The hub called: when, and up to which sequence it has (`x-faro-hub-max`, null if it did not
   * say). With that the panel knows since when there is no news from the location and how much is
   * left to upload. Returns when it had called before (`previous`, null if never): the API tells the
   * open panels when the location is back after a silence. Null if the hub is not there any more
   * (revoked meanwhile): nothing is written and nobody is told.
   *
   * The row is locked before reading it: of two calls at the same time, the second waits and sees
   * the first one's time, so only one of them can be «back after a silence».
   */
  async heartbeat(
    hub: AuthenticatedHub,
    hubMax: number | null,
  ): Promise<{ previous: Date | null } | null> {
    const [row] = await this.sql.query<{ previous: unknown }>(
      `WITH before AS (
         SELECT last_seen_at FROM hubs WHERE id = $1 AND revoked_at IS NULL FOR UPDATE
       )
       UPDATE hubs SET last_seen_at = $2, hub_max_sequence = coalesce($3::bigint, hub_max_sequence)
       FROM before WHERE hubs.id = $1
       RETURNING before.last_seen_at AS previous`,
      [hub.id, this.clock().toISOString(), hubMax],
    )
    if (!row) return null
    const previous = row.previous
    return {
      previous:
        previous === null || previous === undefined ? null : new Date(previous as string | Date),
    }
  }
}

/** The `x-faro-hub-max` header as an integer ≥ 0, or null if it is missing or malformed. */
export function hubMaxOf(header: string | null): number | null {
  if (header === null || !/^\d{1,15}$/.test(header.trim())) return null
  return Number(header.trim())
}
