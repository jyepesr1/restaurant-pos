import type { RemoteCommand } from '@pos/core'
import { newId } from '@pos/core'
import type { SqliteDatabase } from '@pos/db'
import { type CloudStatus, cloudReachable, type PeriodSummary } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import type { AccessService } from '../access/service'
import { type ChannelOptions, CloudChannel } from './channel'
import { type CloudLink, readLink, saveLink } from './link'
import { MembersSync } from './members'
import { type CloudRecordsOptions, CloudRecordsSync } from './records'
import { RemoteReporter, type RemoteSource, type ReporterOptions } from './remote-reporter'
import { SqliteSignInFailures } from './sign-in-failures'
import { type Snapshots, SnapshotUploader, type SnapshotUploaderOptions } from './snapshots'
import { SupportNumber } from './support'
import { CloudUploader, REQUEST_TIMEOUT_MS, type UploaderOptions } from './uploader'

// This register PC with the cloud (task 1.11): registering it with the single-use code the
// Faro admin gives, and the upload of its events. The credential stays in the data folder.

/** The cloud's address for every restaurant; `CLOUD_URL` changes it (tests, another account). */
export const DEFAULT_CLOUD_URL = 'https://faro-api.johanyepes.workers.dev'

/** Counter (local table `counters`) with the last sequence the cloud confirmed. */
const CONFIRMED = 'cloud_confirmed'

export type RegistrationResult =
  | { ok: true }
  | {
      ok: false
      code:
        | 'already_connected'
        | 'invalid_code'
        | 'other_restaurant'
        | 'location_has_hub'
        | 'offline'
        | 'cloud_error'
      message: string
    }

export interface CloudConnectionOptions {
  db: SqliteDatabase
  restaurantId: string
  dataDir: string
  /** The hub installation (`hub-instance`): the cloud keeps it with the registration. */
  instance: string
  url?: string
  onStatus?: (status: CloudStatus) => void
  onFailure?: (error: unknown) => void
  fetch?: typeof fetch
  clock?: () => Date
  /** For the tests: the uploader's waits and timers. */
  uploader?: Pick<
    UploaderOptions,
    'timers' | 'retryDelaysMs' | 'stuckRetryMs' | 'requestTimeoutMs' | 'maxBatchBytes'
  >
  /**
   * The snapshots for the owner's panel (docs/PANEL.md#instantáneas): what to upload. Without it,
   * only events go up.
   */
  snapshots?: () => Snapshots
  /** For the tests: the snapshots' waits. */
  snapshotOptions?: Pick<
    SnapshotUploaderOptions,
    'now' | 'routineEveryMs' | 'refusedRetryMs' | 'requestTimeoutMs' | 'maxBytes'
  >
  /**
   * The people's Faro accounts (ADR-019): the passwords come down from the cloud and the people
   * created here go up. Without it, nothing about accounts goes or comes.
   */
  access?: AccessService
  /** For the tests: the cost of the verifiers this PC computes. */
  passwordCost?: number
  /**
   * The owner's panel acting on the location (task 1.11d, ADR-020): the cloud's channel brings the
   * commands and the reporter takes back their results and the remote authorization requests.
   * Without it, the panel sees this location as having no connection.
   */
  remote?: {
    actions: RemoteSource & { receive(command: RemoteCommand): boolean }
    onChannel?: (connected: boolean) => void
    /** For the tests. */
    channel?: Pick<ChannelOptions, 'socket' | 'timers' | 'random'>
    reporter?: Pick<ReporterOptions, 'timers' | 'retryDelaysMs' | 'requestTimeoutMs'>
  }
  /**
   * The restaurant's data owned by the cloud (task 1.11b, ADR-021): what changed comes down and the
   * register's edits go up. Without it, this PC edits on its own (as before 1.11b).
   */
  records?: Pick<
    CloudRecordsOptions,
    | 'photosDir'
    | 'onApplied'
    | 'occupiedTable'
    | 'timers'
    | 'retryDelaysMs'
    | 'syncEveryMs'
    | 'requestTimeoutMs'
  > & { start?: boolean }
}

/**
 * The days before this PC's history (task 1.11c-3), added up by the cloud: `ready` with its
 * configuration, `preparing` while it still adds them up, or null when it cannot be asked (no
 * internet, not connected, revoked, an answer it does not understand).
 */
export type EarlierReport =
  | {
      status: 'ready'
      config: PeriodSummary['report']['config']
      summary: PeriodSummary
      /** The tip pool's balance before `from`, as the cloud computes it; null if it did not say. */
      tipPoolOpening?: number | null
    }
  | { status: 'preparing'; ready: number; total: number }
  | null

/** How many times the register asks again while the cloud adds the days up, and the pause. */
export const EARLIER_ROUNDS = 3
export const EARLIER_GAP_MS = 300
/**
 * The whole lookup, every round included: the register gives the hub 8 s (`WAIT_MS` of the app),
 * and past this the hub still answers with its own days and the notice.
 */
export const EARLIER_DEADLINE_MS = 6_000

/** The cloud did not answer the registration (no internet, timeout). */
class NetworkError extends Error {}

/**
 * The credential travels in a header: only over HTTPS. Plain HTTP only to this same machine (tests
 * and a local fake cloud).
 */
export function checkCloudUrl(url: string): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`CLOUD_URL is not a valid address: ${url}`)
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local))
    throw new Error(`CLOUD_URL must start with https:// (it is ${parsed.protocol}//)`)
  return url.replace(/\/+$/, '')
}

export class CloudConnection {
  readonly uploader: CloudUploader
  readonly snapshots: SnapshotUploader | null
  readonly members: MembersSync | null
  readonly channel: CloudChannel | null
  readonly reporter: RemoteReporter | null
  readonly records: CloudRecordsSync | null
  /** Faro's WhatsApp number, as the cloud last said it (closing of phase 1). */
  readonly support: SupportNumber
  private readonly o: CloudConnectionOptions
  private readonly url: string
  private readonly fetch: typeof fetch
  private link: CloudLink | null
  private registering = false
  /** Whether the cloud answered last time the upload status changed: a new answer syncs accounts. */
  private wasReachable = false

  constructor(options: CloudConnectionOptions) {
    this.o = options
    this.url = checkCloudUrl(options.url ?? DEFAULT_CLOUD_URL)
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
    this.link = readLink(options.dataDir, () =>
      options.onFailure?.(
        new Error(
          'El archivo de conexión con la nube está dañado: el PC de caja queda sin conectar hasta escribir un código nuevo',
        ),
      ),
    )
    const { db, restaurantId } = options
    this.support = new SupportNumber(db, restaurantId)
    this.uploader = new CloudUploader({
      url: this.url,
      events: new SqliteStore(db, restaurantId),
      credential: () => this.link?.credential ?? null,
      confirmed: {
        read: () =>
          Number(
            db
              .prepare('SELECT value FROM counters WHERE restaurant_id = ? AND name = ?')
              .get(restaurantId, CONFIRMED)?.value ?? 0,
          ),
        write: (sequence) => this.writeConfirmed(sequence),
      },
      onStatus: (status) => {
        // Revoked (a 401): the panel's channel closes too, so no command is applied by a PC that
        // no longer belongs to the location (ADR-020).
        if (status.state === 'revoked') this.channel?.revoke()
        // The cloud answers again: what was set without internet (a temporary password of this
        // PC, an email given meanwhile) goes up now, even if the restaurant's stamp did not change
        // (Codex, 1.15: it waited for another staff change or a restart).
        if (status.reachable === true && !this.wasReachable) this.members?.check()
        this.wasReachable = status.reachable === true
        options.onStatus?.(this.withSupport(status))
      },
      // Up to date: a routine look at whether a snapshot changed without anyone saying so.
      onUpToDate: () => this.snapshots?.check(),
      // The cloud says in every answer whether the restaurant's passwords changed (ADR-019), and
      // Faro's support number.
      onHeaders: (headers) => this.noticeHeaders(headers),
      onFailure: options.onFailure,
      fetch: this.fetch,
      clock: options.clock,
      ...options.uploader,
    })
    this.snapshots = options.snapshots
      ? new SnapshotUploader({
          url: this.url,
          // A revoked PC sends nothing until it is registered again.
          credential: () =>
            this.uploader.current().state === 'revoked' ? null : (this.link?.credential ?? null),
          hubId: () => this.link?.hubId ?? null,
          build: options.snapshots,
          dataDir: options.dataDir,
          onFailure: options.onFailure,
          fetch: this.fetch,
          ...options.snapshotOptions,
        })
      : null
    this.members = options.access
      ? new MembersSync({
          url: this.url,
          db,
          restaurantId,
          access: options.access,
          credential: () =>
            this.uploader.current().state === 'revoked' ? null : (this.link?.credential ?? null),
          fetch: this.fetch,
          onFailure: options.onFailure,
          onAnswer: (good) => this.uploader.noteAnswer(good),
          passwordCost: options.passwordCost,
          onStampChanged: (stamp) => this.snapshots?.revalidate('members', stamp),
        })
      : null
    // Whoever has a temporary password can only change it while the cloud answers (18-dic-2026):
    // by its last answer, not by the upload's state (`uploading` is said before an attempt that
    // may fail without internet).
    options.access?.setCloudOnline(() => cloudReachable(this.uploader.current()))
    // On startup the whole list is read once, and whatever is pending goes up.
    this.members?.check()
    const remote = options.remote
    const credential = () =>
      this.uploader.current().state === 'revoked' ? null : (this.link?.credential ?? null)
    const { start: startRecords = true, ...recordOptions } = options.records ?? {}
    this.records = options.records
      ? new CloudRecordsSync({
          url: this.url,
          db,
          restaurantId,
          // Connected (even revoked): the cloud owns the data and this PC no longer edits alone.
          credential: () => this.link?.credential ?? null,
          onHeaders: (headers) => this.noticeHeaders(headers),
          onFailure: options.onFailure,
          fetch: this.fetch,
          clock: options.clock,
          ...recordOptions,
        })
      : null
    this.reporter = remote
      ? new RemoteReporter({
          url: this.url,
          credential,
          source: remote.actions,
          signInFailures: new SqliteSignInFailures(db, restaurantId),
          fetch: this.fetch,
          onFailure: options.onFailure,
          ...remote.reporter,
        })
      : null
    this.channel = remote
      ? new CloudChannel({
          url: this.url,
          credential,
          onCommand: (command) => {
            // Only a notice (task 1.11b): what changed is downloaded, nothing is applied from it.
            if (command.kind === 'records_changed') {
              this.records?.wake()
              return true
            }
            return remote.actions.receive(command)
          },
          onState: (connected) => {
            remote.onChannel?.(connected)
            // Back online: whatever could not go up goes now, and what changed comes down.
            if (connected) {
              this.reporter?.wake()
              this.records?.wake()
            }
          },
          onFailure: options.onFailure,
          ...remote.channel,
        })
      : null
    this.channel?.start()
    // A failed sign-in goes up right away (for the panel), as the panel's actions do.
    options.access?.onSignInFailure(() => this.reporter?.wake())
    this.reporter?.wake()
    if (startRecords) this.records?.start()
  }

  /** Whether the cloud's channel is open: the panel can act on this location now. */
  channelConnected(): boolean {
    return this.channel?.connected() ?? false
  }

  /** The menu, the staff or the configuration changed: uploads the snapshots that differ. */
  checkSnapshots() {
    this.snapshots?.check({ force: true })
    // A person may have been created or given an email: their account goes up.
    this.members?.check()
  }

  /** Stops the uploads for good (closing the hub). */
  stop() {
    this.uploader.stop()
    this.snapshots?.stop()
    this.members?.stop()
    this.channel?.stop()
    this.reporter?.stop()
    this.records?.stop()
  }

  /** Resolves once the uploads in progress finish. */
  async idle() {
    await this.uploader.idle()
    await this.snapshots?.idle()
    await this.members?.idle()
    await this.reporter?.idle()
    await this.records?.idle()
  }

  status(): CloudStatus {
    return this.withSupport(this.uploader.current())
  }

  /** The status with Faro's number, when there is one (without it, the screens say «avisa a Faro»). */
  private withSupport(status: CloudStatus): CloudStatus {
    const whatsapp = this.support.current()
    return whatsapp === null ? status : { ...status, support_whatsapp: whatsapp }
  }

  private noticeHeaders(headers: Headers) {
    this.members?.notice(headers)
    // A new number reaches the devices at once, with the upload's status.
    if (this.support.notice(headers)) this.o.onStatus?.(this.status())
  }

  /**
   * Whether the cloud has this location's copy as it is now (task 1.12): then a new register PC can
   * be installed from it. null if this PC does not upload snapshots.
   */
  copyUploaded(): boolean | null {
    // Since 1.11b the cloud owns the data: it has this location's once this PC is in step with it.
    if (!this.records) return null
    return this.link?.credential ? this.records.inStep() : false
  }

  private writeConfirmed(sequence: number) {
    this.o.db
      .prepare(
        `INSERT INTO counters (restaurant_id, name, value) VALUES (?, ?, ?)
         ON CONFLICT (restaurant_id, name) DO UPDATE SET value = excluded.value`,
      )
      .run(this.o.restaurantId, CONFIRMED, sequence)
  }

  /** The main location: the cloud keeps which one this register PC serves. */
  private location(): { id: string; name: string } {
    const row = this.o.db
      .prepare(
        'SELECT id, name FROM locations WHERE restaurant_id = ? AND active = 1 ORDER BY created_at LIMIT 1',
      )
      .get(this.o.restaurantId)
    if (!row) throw new Error('El restaurante no tiene sede')
    return { id: String(row.id), name: String(row.name) }
  }

  /**
   * Connects this register PC to the cloud with the code. The hub id is saved before asking, so if
   * the answer is lost the same code works again. A revoked PC gets a new id: the cloud does not
   * revive a revoked one.
   */
  /**
   * The summary of the business days `from`–`until` that the cloud keeps (task 1.11c-3), for the
   * reports of a register PC installed from the cloud that does not have them. At most 62 days.
   */
  async earlierReport(from: string, until: string): Promise<EarlierReport> {
    const credential =
      this.uploader.current().state === 'revoked' ? null : (this.link?.credential ?? null)
    if (!credential) return null
    const path = `${this.url}/v1/hubs/report-summary?${new URLSearchParams({ from, until })}`
    let last: EarlierReport = null
    const deadline = Date.now() + EARLIER_DEADLINE_MS
    const left = () => deadline - Date.now()
    for (let round = 0; round < EARLIER_ROUNDS; round++) {
      if (round > 0) {
        if (left() <= EARLIER_GAP_MS) break
        await new Promise((done) => setTimeout(done, EARLIER_GAP_MS))
      }
      // One signal for the request and its body: a body that stalls also ends at the deadline.
      const signal = AbortSignal.timeout(Math.max(1, Math.min(REQUEST_TIMEOUT_MS, left())))
      let r: Response
      let data: Record<string, unknown> | null
      try {
        r = await this.fetch(path, { headers: { authorization: `Bearer ${credential}` }, signal })
        data = (await r.json().catch((e) => {
          if (signal.aborted) throw e
          return null
        })) as Record<string, unknown> | null
      } catch {
        // At the deadline the cloud was still adding up (if it had said so); anything else, nothing.
        return signal.aborted && left() <= 0 ? last : null
      }
      if (r.status === 202) {
        const p = data?.preparing as { ready?: unknown; total?: unknown } | undefined
        last = { status: 'preparing', ready: Number(p?.ready) || 0, total: Number(p?.total) || 0 }
        continue
      }
      if (r.status !== 200 || !data) return null
      const summary = data.summary as PeriodSummary | undefined
      const config = data.config as { sales_by_waiter?: unknown; rounding_mode?: unknown }
      if (
        !summary?.report ||
        !Array.isArray(summary.closings) ||
        typeof config?.sales_by_waiter !== 'string' ||
        typeof config.rounding_mode !== 'string'
      )
        return null
      // Compared with this PC's own configuration before adding anything up.
      const opening = data.tip_pool_opening
      return {
        status: 'ready',
        config: config as PeriodSummary['report']['config'],
        summary,
        tipPoolOpening: Number.isSafeInteger(opening) ? (opening as number) : null,
      }
    }
    return last
  }

  async register(rawCode: string): Promise<RegistrationResult> {
    const state = this.uploader.current().state
    if (this.link?.credential && state !== 'revoked')
      return {
        ok: false,
        code: 'already_connected',
        message: 'Este PC de caja ya está conectado a la nube.',
      }
    if (this.registering)
      return {
        ok: false,
        code: 'cloud_error',
        message: 'Ya se está conectando. Espera un momento.',
      }
    this.registering = true
    try {
      const location = this.location()
      if (!this.link || this.link.credential) this.setLink(newId())
      let r = await this.ask(rawCode, location)
      const conflict = (x: { data: unknown }) =>
        String((x.data as { error?: unknown } | null)?.error ?? '')
      // This id is already registered with another code (an earlier attempt whose answer was
      // lost): it starts over with a new id, so the code typed now is the one that counts.
      if (r.status === 409 && conflict(r) !== 'location_has_hub') {
        const earlier = (this.link as CloudLink).hubId
        this.setLink(newId())
        try {
          r = await this.ask(rawCode, location)
        } catch (e) {
          // No answer: the earlier attempt may still be the one that counts.
          this.setLink(earlier)
          throw e
        }
        // Unless this code connected it, this PC keeps the earlier id: if that attempt is the
        // location's register PC (its answer was lost), typing the earlier code again connects it.
        if (r.status !== 201) this.setLink(earlier)
        if (r.status === 409 && conflict(r) === 'location_has_hub')
          return {
            ok: false,
            code: 'location_has_hub',
            message:
              'Puede que este PC ya haya quedado conectado con el código que escribiste antes: escribe ese mismo código otra vez. Si no sirve, la sede tiene otro PC de caja conectado: para cambiar de PC, instala este con la cuenta de Faro.',
          }
      }
      if (r.status === 201) {
        const data = r.data as { credential?: unknown; restaurant_id?: unknown } | null
        const credential = data?.credential
        // Empty is no credential, and what the link file cannot keep would be lost on restart.
        if (
          typeof credential !== 'string' ||
          credential.length === 0 ||
          credential.length > 200 ||
          data?.restaurant_id !== this.o.restaurantId
        )
          return this.cloudError()
        const link: CloudLink = {
          hubId: (this.link as CloudLink).hubId,
          credential,
          registeredAt: (this.o.clock?.() ?? new Date()).toISOString(),
        }
        // Saved first: if the disk fails, the hub does not upload with a credential it will lose.
        saveLink(this.o.dataDir, link)
        this.link = link
        // A new registration starts from zero in the cloud: it asks again how far it is.
        this.writeConfirmed(0)
        this.uploader.restart()
        // The new registration has none of the snapshots yet (they are kept by hub id).
        this.checkSnapshots()
        // And opens the panel's channel with the new credential.
        this.channel?.restart()
        this.reporter?.wake()
        // The cloud gets what this PC has, and this PC what the cloud has.
        this.records?.wake()
        return { ok: true }
      }
      const error = conflict(r)
      // The location already has another register PC (one revoked that comes back, task 1.12).
      if (r.status === 409 && error === 'location_has_hub')
        return {
          ok: false,
          code: 'location_has_hub',
          message:
            'Esta sede ya tiene otro PC de caja conectado a la nube. Para cambiar de PC, instala este con la cuenta de Faro: reemplaza al anterior.',
        }
      if (r.status === 403 && error === 'other_restaurant')
        return {
          ok: false,
          code: 'other_restaurant',
          message: 'Ese código es de otro restaurante. Pide uno para este restaurante.',
        }
      if (r.status === 403 || r.status === 400)
        return {
          ok: false,
          code: 'invalid_code',
          message: 'El código no existe, ya se usó o venció. Revísalo o pide uno nuevo.',
        }
      return this.cloudError()
    } catch (error) {
      if (error instanceof NetworkError)
        return {
          ok: false,
          code: 'offline',
          message:
            'No hay conexión con la nube. Revisa el internet del PC de caja e intenta de nuevo.',
        }
      // Not the internet (the disk, the database): it goes to the hub's log.
      this.o.onFailure?.(error)
      return this.cloudError()
    } finally {
      this.registering = false
    }
  }

  private setLink(hubId: string) {
    this.link = { hubId, credential: null, registeredAt: null }
    saveLink(this.o.dataDir, this.link)
  }

  private cloudError(): RegistrationResult {
    return {
      ok: false,
      code: 'cloud_error',
      message: 'La nube tuvo un problema. Intenta de nuevo en unos minutos.',
    }
  }

  private async ask(
    rawCode: string,
    location: { id: string; name: string },
  ): Promise<{ status: number; data: unknown }> {
    let r: Response
    try {
      r = await this.fetch(`${this.url}/v1/hubs/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          // The route already limits it; whoever calls this directly does not send a novel.
          code: rawCode.trim().slice(0, 40),
          restaurant_id: this.o.restaurantId,
          hub_id: (this.link as CloudLink).hubId,
          location_id: location.id,
          name: `Caja de ${location.name}`.slice(0, 60),
          instance: this.o.instance,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new NetworkError('network')
    }
    return { status: r.status, data: await r.json().catch(() => null) }
  }
}
