import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  type CloudRecord,
  CREDENTIAL_FIELDS,
  EditConflict,
  EditError,
  isRecordEntity,
  RECORD_ENTITIES,
  type RecordEntity,
  type RecordRow,
  type RecordWrite,
  sameContent,
} from '@pos/core'
import { inTransaction, type SqliteDatabase } from '@pos/db'
import type { Author } from '../access/records'
import { closeSessionsOf } from '../access/staff'
import { hasPhoto, PHOTO_NAME, storePhoto } from '../photos'
import { catalogVersion, loadRecords, writeRecords } from '../records/local'
import { buildCopy } from './copy'
import { REQUEST_TIMEOUT_MS } from './uploader'

// The restaurant's data comes down from the cloud (task 1.11b, ADR-021): the menu, the
// configuration, the staff, and this location's floor plan, printers and card terminals. The
// cloud keeps the only version; this register PC keeps what it last downloaded in its own tables
// (it serves the devices without internet) and, in `cloud_records`, the cloud's version of each
// record. It downloads what it is missing on starting, when the cloud's channel opens, when the
// cloud says something changed (`records_changed`) and every few minutes; a PC that comes back
// after days gets everything at once. Its edits go to the cloud (`edit`) and what the cloud saved
// is applied here.

/** Counter (`counters`): the last cloud version this PC downloaded. */
export const RECORDS_CURSOR = 'cloud_records'
/**
 * Counter: the hub's catalog version once it was in step with the cloud. Above it, something was
 * written here without going through the cloud (the seed, a hub from before 1.11b, a block): the
 * location's copy goes up once and the cloud merges it (the newest of each record wins).
 */
export const RECORDS_IN_STEP = 'cloud_records_in_step'
/** A routine look, in case a notice was lost. */
export const SYNC_EVERY_MS = 5 * 60_000
/** Waits after a failed download, the last one repeating. */
export const RETRY_DELAYS_MS = [5_000, 15_000, 60_000, 5 * 60_000]
/** Records per page of the download. */
export const PAGE = 500

export const OFFLINE_MESSAGE =
  'Sin internet no se puede editar. La caja sigue vendiendo con lo último que bajó de la nube; vuelve a intentarlo cuando vuelva la conexión.'

/** The cloud did not answer (no internet, timeout, it failed): nothing was saved. */
export class OfflineError extends Error {
  constructor(message = OFFLINE_MESSAGE) {
    super(message)
  }
}

/** The cloud refused the edit for a reason other than its content (permission, the PC revoked). */
export class EditRefused extends Error {
  readonly status: 401 | 403 | 404
  readonly code: string
  constructor(status: 401 | 403 | 404, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export interface CloudRecordsOptions {
  url: string
  db: SqliteDatabase
  restaurantId: string
  credential: () => string | null
  /** Where the photos are; without it, they do not come down nor go up. */
  photosDir?: string
  /** Something changed here: the devices fetch the menu again; sessions closed by the change. */
  onApplied?: (change: { version: number; sessionIds: string[] }) => void
  /** Each answer of the cloud (the members stamp, ADR-019). */
  onHeaders?: (headers: Headers) => void
  onFailure?: (error: unknown) => void
  fetch?: typeof fetch
  clock?: () => Date
  timers?: { set: (job: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
  requestTimeoutMs?: number
  retryDelaysMs?: readonly number[]
  syncEveryMs?: number
  /** Records per page (tests). */
  pageSize?: number
}

const counter = (db: SqliteDatabase, restaurantId: string, name: string) =>
  Number(
    db
      .prepare('SELECT value FROM counters WHERE restaurant_id = ? AND name = ?')
      .get(restaurantId, name)?.value ?? 0,
  )

const setCounter = (db: SqliteDatabase, restaurantId: string, name: string, value: number) =>
  db
    .prepare(
      `INSERT INTO counters (restaurant_id, name, value) VALUES (?, ?, ?)
       ON CONFLICT (restaurant_id, name) DO UPDATE SET value = excluded.value`,
    )
    .run(restaurantId, name, value)

const COMMON = new Set(['created_at', 'updated_at', 'user_id', 'device_id', 'version'])

const columnsCache = new WeakMap<SqliteDatabase, Map<string, Set<string>>>()
/** The columns this hub's table has: a field a newer cloud brings that the hub lacks is left out. */
function columnsOf(db: SqliteDatabase, table: string): Set<string> {
  let byTable = columnsCache.get(db)
  if (!byTable) {
    byTable = new Map()
    columnsCache.set(db, byTable)
  }
  let columns = byTable.get(table)
  if (!columns) {
    columns = new Set(
      db
        .prepare(`SELECT name FROM pragma_table_info(?)`)
        .all(table)
        .map((r) => String(r.name)),
    )
    byTable.set(table, columns)
  }
  return columns
}

/** The record's fields as this hub stores them, or what of them it leaves as it is. */
function hubFields(
  db: SqliteDatabase,
  record: CloudRecord,
  current: RecordRow | undefined,
): RecordRow {
  const columns = columnsOf(db, record.entity)
  const fields: RecordRow = {}
  for (const [key, value] of Object.entries(record.content)) {
    if (COMMON.has(key) || key === 'id' || key === 'restaurant_id') continue
    if (record.entity === 'user_credentials') {
      if (!(CREDENTIAL_FIELDS as readonly string[]).includes(key)) continue
    } else if (key !== 'config' && !columns.has(key)) continue
    // The configuration is compared by its content, not by the order of its keys.
    if (
      key === 'config' &&
      current &&
      sameContent({ config: current.config ?? null }, { config: value })
    )
      continue
    fields[key] = value
  }
  if (record.entity === 'locations' && !('config' in record.content)) delete fields.config
  if (record.entity === 'user_credentials' && fields.email !== null && fields.email !== undefined) {
    // An email's password is its Faro account's: the members keep it up to date (ADR-019). The
    // record's (the account's, or the temporary one of someone still to confirm) is taken only
    // when this PC has none for that email: a new person, or one who just got the email.
    if (current?.email === fields.email && current.password_hash) {
      delete fields.password_hash
      delete fields.password_changed_at
    }
    // The cloud confirmed it already, or this PC is about to: it is not taken back.
    if (
      current?.email === fields.email &&
      (current.account_link === 'linked' || current.account_link === 'pending') &&
      fields.account_link !== 'linked'
    )
      delete fields.account_link
  }
  return fields
}

/** Why a change closes the person's sessions: another role, archived, another way to sign in. */
function closesSessions(w: RecordWrite): string | null {
  if (w.created) return null
  if (w.entity === 'users' && ('role_id' in w.fields || w.fields.active === 0)) return w.id
  if (
    w.entity === 'user_credentials' &&
    ['pin_hash', 'email', 'username', 'password_hash'].some((f) => f in w.fields)
  )
    return w.id
  return null
}

const order = (entity: string) => RECORD_ENTITIES.indexOf(entity as RecordEntity)

/**
 * Applies records the cloud sent, all or nothing: each one only if the cloud's version is newer
 * than the one this PC has. Inside the same transaction, `cursor` (how far it downloaded) is saved.
 * Returns how many records changed here and the sessions it closed.
 */
export function applyCloudRecords(
  db: SqliteDatabase,
  restaurantId: string,
  records: readonly CloudRecord[],
  options: { cursor?: number; onSkipped?: (error: unknown) => void } = {},
): { changed: number; sessionIds: string[]; version: number } {
  return inTransaction(db, () => {
    // A record can arrive before one it references (they come by version): checked at the end.
    db.exec('PRAGMA defer_foreign_keys = ON')
    const inStep = counter(db, restaurantId, RECORDS_IN_STEP) === catalogVersion(db, restaurantId)
    const set = loadRecords(db, restaurantId)
    const known = db.prepare(
      'SELECT version FROM cloud_records WHERE restaurant_id = ? AND entity = ? AND id = ?',
    )
    const remember = db.prepare(
      `INSERT INTO cloud_records (restaurant_id, entity, id, version) VALUES (?, ?, ?, ?)
       ON CONFLICT (restaurant_id, entity, id) DO UPDATE SET version = excluded.version`,
    )
    const byKey = new Map<string, CloudRecord>()
    const sorted = [...records]
      .filter((r) => isRecordEntity(r.entity))
      .sort((a, b) => order(a.entity) - order(b.entity) || a.version - b.version)
    for (const r of sorted) {
      const mine = Number(known.get(restaurantId, r.entity, r.id)?.version ?? 0)
      if (mine >= r.version) continue
      remember.run(restaurantId, r.entity, r.id, r.version)
      const current = set.get(r.entity, r.id)
      try {
        const fields = hubFields(db, r, current)
        if (current) set.update(r.entity, r.id, fields)
        else set.insert(r.entity, r.id, fields)
        byKey.set(`${r.entity}:${r.id}`, r)
      } catch (error) {
        // An id another kind of record already has here: it is reported and left out, so the
        // rest still comes down.
        options.onSkipped?.(error)
      }
    }
    const writes = set.writes()
    const closing = new Set<string>()
    for (const w of writes) {
      const r = byKey.get(`${w.entity}:${w.id}`)
      const author: Author = {
        userId: typeof r?.content.user_id === 'string' ? r.content.user_id : null,
        deviceId: null,
      }
      const at =
        typeof r?.content.updated_at === 'string' ? r.content.updated_at : new Date().toISOString()
      // Each one apart: a record this PC cannot take (a pair a role already has under another id)
      // is reported and does not stop the others.
      db.exec('SAVEPOINT cloud_record')
      try {
        writeRecords(db, restaurantId, [w], author, at)
        db.exec('RELEASE cloud_record')
      } catch (error) {
        db.exec('ROLLBACK TO cloud_record')
        db.exec('RELEASE cloud_record')
        options.onSkipped?.(error)
        continue
      }
      const userId = closesSessions(w)
      if (userId) closing.add(userId)
    }
    const now = new Date().toISOString()
    const sessionIds = [...closing].flatMap((userId) =>
      closeSessionsOf(db, restaurantId, userId, now),
    )
    if (options.cursor !== undefined && options.cursor > counter(db, restaurantId, RECORDS_CURSOR))
      setCounter(db, restaurantId, RECORDS_CURSOR, options.cursor)
    const version = catalogVersion(db, restaurantId)
    if (inStep) setCounter(db, restaurantId, RECORDS_IN_STEP, version)
    return { changed: writes.length, sessionIds, version }
  })
}

/** The names of the photos the menu uses that this PC does not have. */
export function missingPhotos(db: SqliteDatabase, restaurantId: string, photosDir: string) {
  const names = db
    .prepare(
      `SELECT photo FROM products WHERE restaurant_id = ? AND photo IS NOT NULL
       UNION SELECT photo FROM categories WHERE restaurant_id = ? AND photo IS NOT NULL`,
    )
    .all(restaurantId, restaurantId)
    .map((r) => String(r.photo))
  return names.filter((n) => PHOTO_NAME.test(n) && !hasPhoto(photosDir, n))
}

interface Answer {
  status: number
  data: unknown
  headers: Headers
}

export class CloudRecordsSync {
  private readonly o: CloudRecordsOptions
  private readonly fetch: typeof fetch
  private readonly timers: NonNullable<CloudRecordsOptions['timers']>
  private running: Promise<void> | null = null
  private again = false
  private failures = 0
  private timer: unknown = null
  private routine: unknown = null
  private stopped = false
  /** The photos this PC has that the cloud does not: they go up once per run. */
  private photosUp = false
  /** The copy went up in this run: a failed download does not send it again. */
  private copySent = false

  constructor(options: CloudRecordsOptions) {
    this.o = options
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
    this.timers = options.timers ?? {
      set: (job, ms) => {
        const t = setTimeout(job, ms)
        t.unref?.()
        return t
      },
      clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
    }
  }

  /** Connected to the cloud: then the cloud owns the data and the edits go there. */
  linked(): boolean {
    return this.o.credential() !== null
  }

  /** The last cloud version this PC downloaded. */
  cursor(): number {
    return counter(this.o.db, this.o.restaurantId, RECORDS_CURSOR)
  }

  /** The cloud has what this PC has, and this PC has downloaded the cloud's (the copy is there). */
  inStep(): boolean {
    const { db, restaurantId } = this.o
    return (
      this.cursor() > 0 &&
      counter(db, restaurantId, RECORDS_IN_STEP) === catalogVersion(db, restaurantId)
    )
  }

  /** Starts: downloads now and then every few minutes. */
  start() {
    this.stopped = false
    this.wake()
    this.scheduleRoutine()
  }

  stop() {
    this.stopped = true
    if (this.timer !== null) this.timers.clear(this.timer)
    if (this.routine !== null) this.timers.clear(this.routine)
    this.timer = null
    this.routine = null
  }

  /** Download what is missing, now (or as soon as the one in progress ends). */
  wake() {
    if (this.stopped) return
    if (this.running) {
      this.again = true
      return
    }
    if (this.timer !== null) {
      this.timers.clear(this.timer)
      this.timer = null
    }
    this.running = this.sync()
      .catch((error) => this.o.onFailure?.(error))
      .finally(() => {
        this.running = null
        if (this.again) {
          this.again = false
          this.wake()
        }
      })
  }

  async idle() {
    while (this.running) await this.running
  }

  private scheduleRoutine() {
    if (this.stopped) return
    this.routine = this.timers.set(() => {
      this.wake()
      this.scheduleRoutine()
    }, this.o.syncEveryMs ?? SYNC_EVERY_MS)
  }

  private retryLater() {
    if (this.stopped) return
    const delays = this.o.retryDelaysMs ?? RETRY_DELAYS_MS
    const delay = delays[Math.min(this.failures, delays.length) - 1] ?? 60_000
    if (this.timer !== null) this.timers.clear(this.timer)
    this.timer = this.timers.set(() => {
      this.timer = null
      this.wake()
    }, delay)
  }

  /** Uploads the copy if something changed here, downloads what is missing and its photos. */
  async sync(): Promise<void> {
    const credential = this.o.credential()
    if (!credential) return
    try {
      if (!(await this.uploadCopyIfNeeded(credential))) return this.failed()
      if (!(await this.download(credential))) return this.failed()
      await this.photos(credential)
      this.failures = 0
    } catch (error) {
      this.failed()
      throw error
    }
  }

  private failed() {
    this.failures++
    this.retryLater()
  }

  /**
   * Something was written here without the cloud (or this PC never told it what it has): the
   * location's copy goes up, without the price history (the cloud keeps its own), and the cloud
   * merges it. True if nothing was needed or it went up.
   */
  private async uploadCopyIfNeeded(credential: string): Promise<boolean> {
    const { db, restaurantId } = this.o
    const version = catalogVersion(db, restaurantId)
    if (
      counter(db, restaurantId, RECORDS_IN_STEP) === version &&
      (this.cursor() > 0 || this.copySent)
    )
      return true
    const copy = buildCopy(db, restaurantId)
    copy.tables.catalog_changes = []
    const answer = await this.ask('PUT', '/v1/snapshots/copy', credential, {
      fingerprint: `hub-${version}-${Date.now()}`,
      content: copy,
    })
    if (!answer || answer.status >= 500 || answer.status === 401) return false
    if (answer.status !== 204) {
      // A copy the cloud does not take does not fix itself: it is reported, and what the cloud
      // has still comes down.
      this.o.onFailure?.(
        new Error(`The cloud did not take this location's copy (${answer.status})`),
      )
      return true
    }
    this.copySent = true
    // Only if nothing was written meanwhile.
    inTransaction(db, () => {
      if (catalogVersion(db, restaurantId) === version)
        setCounter(db, restaurantId, RECORDS_IN_STEP, version)
    })
    if (!this.photosUp) await this.uploadPhotos(credential)
    return true
  }

  /** Every page of what is missing, applied together (a record may come before one it uses). */
  private async download(credential: string): Promise<boolean> {
    const { db, restaurantId } = this.o
    let after = this.cursor()
    const records: CloudRecord[] = []
    for (;;) {
      const answer = await this.ask(
        'GET',
        `/v1/hubs/records?after=${after}&limit=${this.o.pageSize ?? PAGE}`,
        credential,
      )
      if (answer?.status !== 200) return false
      const page = answer.data as { records?: CloudRecord[]; next?: number; more?: boolean }
      if (!Array.isArray(page.records) || typeof page.next !== 'number') return false
      records.push(...page.records)
      after = Math.max(after, page.next)
      if (!page.more) break
    }
    if (records.length === 0 && after === this.cursor()) return true
    const r = applyCloudRecords(db, restaurantId, records, {
      cursor: after,
      onSkipped: (error) => this.o.onFailure?.(error),
    })
    if (r.changed > 0 || r.sessionIds.length > 0)
      this.o.onApplied?.({ version: r.version, sessionIds: r.sessionIds })
    return true
  }

  /** The photos the menu uses that this PC lacks come down (a new PC, one the panel uploaded). */
  private async photos(credential: string) {
    const dir = this.o.photosDir
    if (!dir) return
    for (const name of missingPhotos(this.o.db, this.o.restaurantId, dir)) {
      if (this.stopped) return
      try {
        const r = await this.fetch(`${this.o.url}/v1/photos/${this.o.restaurantId}/${name}`, {
          headers: { authorization: `Bearer ${credential}` },
          signal: AbortSignal.timeout(this.o.requestTimeoutMs ?? REQUEST_TIMEOUT_MS),
        })
        if (r.status !== 200) {
          await r.arrayBuffer().catch(() => undefined)
          continue
        }
        storePhoto(dir, Buffer.from(await r.arrayBuffer()), name)
      } catch (error) {
        this.o.onFailure?.(error)
      }
    }
  }

  /** Uploads one photo this PC saved (the register's editor), so the panel and the other PCs see it. */
  async uploadPhoto(name: string): Promise<boolean> {
    const credential = this.o.credential()
    const dir = this.o.photosDir
    if (!credential || !dir || !hasPhoto(dir, name)) return false
    try {
      const r = await this.fetch(`${this.o.url}/v1/hubs/photos/${name}`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${credential}`,
          'content-type': 'application/octet-stream',
        },
        body: readFileSync(join(dir, name)),
        signal: AbortSignal.timeout(this.o.requestTimeoutMs ?? REQUEST_TIMEOUT_MS),
      })
      await r.arrayBuffer().catch(() => undefined)
      return r.status === 204
    } catch {
      return false
    }
  }

  /** Once: the photos of this PC's menu the cloud does not have go up (a hub from before 1.11b). */
  private async uploadPhotos(credential: string) {
    const dir = this.o.photosDir
    if (!dir) return
    const answer = await this.ask('GET', '/v1/hubs/photos', credential)
    if (answer?.status !== 200) return
    const there = new Set(((answer.data as { photos?: string[] }).photos ?? []).map(String))
    const mine = this.o.db
      .prepare(
        `SELECT photo FROM products WHERE restaurant_id = ? AND photo IS NOT NULL
         UNION SELECT photo FROM categories WHERE restaurant_id = ? AND photo IS NOT NULL`,
      )
      .all(this.o.restaurantId, this.o.restaurantId)
      .map((r) => String(r.photo))
      .filter((n) => !there.has(n) && hasPhoto(dir, n))
    let all = true
    for (const name of mine) if (!(await this.uploadPhoto(name))) all = false
    this.photosUp = all
  }

  /**
   * An edit of the shared rules, saved in the cloud; what it saved is applied here before
   * answering. With `check`, a record the cloud changed after what this PC downloaded is a
   * conflict. Throws `OfflineError` without internet, `EditConflict`, `EditError` or `EditRefused`.
   */
  async edit(
    operation: string,
    data: unknown,
    userId: string,
    options: { check?: boolean } = {},
  ): Promise<{ result: unknown; version: number; sessionIds: string[] }> {
    const credential = this.o.credential()
    if (!credential) throw new OfflineError()
    const answer = await this.ask('POST', '/v1/hubs/edits', credential, {
      operation,
      data,
      user_id: userId,
      ...(options.check ? { after: this.cursor() } : {}),
    })
    if (!answer || answer.status >= 500) throw new OfflineError()
    const body = (answer.data ?? {}) as {
      result?: unknown
      records?: CloudRecord[]
      message?: string
      error?: string
    }
    const message = typeof body.message === 'string' ? body.message : undefined
    if (answer.status === 409) {
      // How they are now comes down, so the screen shows it when it reads again.
      if (Array.isArray(body.records)) this.applyNow(body.records)
      this.wake()
      throw new EditConflict(message)
    }
    if (answer.status === 400) throw new EditError(message ?? 'Datos con formato inesperado')
    if (answer.status === 401)
      throw new EditRefused(401, 'revoked', 'Este PC de caja ya no está conectado a la nube.')
    if (answer.status === 403 || answer.status === 404)
      throw new EditRefused(
        answer.status,
        String(body.error ?? 'no_permission'),
        message ?? 'No tienes permiso para hacer esto.',
      )
    if (answer.status !== 200) throw new OfflineError()
    const applied = this.applyNow(Array.isArray(body.records) ? body.records : [])
    // Whatever else changed meanwhile comes down too.
    this.wake()
    return { result: body.result, version: applied.version, sessionIds: applied.sessionIds }
  }

  private applyNow(records: CloudRecord[]) {
    const r = applyCloudRecords(this.o.db, this.o.restaurantId, records, {
      onSkipped: (error) => this.o.onFailure?.(error),
    })
    if (r.changed > 0 || r.sessionIds.length > 0)
      this.o.onApplied?.({ version: r.version, sessionIds: r.sessionIds })
    return r
  }

  /** The cloud's answer, or null if it did not answer. */
  private async ask(
    method: 'GET' | 'PUT' | 'POST',
    route: string,
    credential: string,
    body?: unknown,
  ): Promise<Answer | null> {
    try {
      const r = await this.fetch(`${this.o.url}${route}`, {
        method,
        headers: {
          authorization: `Bearer ${credential}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.o.requestTimeoutMs ?? REQUEST_TIMEOUT_MS),
      })
      this.o.onHeaders?.(r.headers)
      const text = await r.text()
      let data: unknown = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = null
      }
      return { status: r.status, data, headers: r.headers }
    } catch {
      return null
    }
  }
}
