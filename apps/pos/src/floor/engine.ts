import {
  type AuthorizationStatus,
  aggregateOf,
  authorizableFingerprint,
  type ChargedByMethod,
  type DiscountSpec,
  discountAmount,
  discountData,
  type NewEvent,
  newId,
  type OrderDiscount,
  type OrderEventType,
  type PaymentMethod,
  type PrintLogo,
  type Report,
  type RoundingMode,
  type ShiftReconciliation,
  sessionCloseProof,
  signEvent,
  withoutDiscount,
} from '@pos/core'
import {
  type Catalog,
  type Channel,
  type CloudStatus,
  ConnectionManager,
  type ConnectionState,
  cloudReachable,
  type DeviceType,
  type ErrorCode,
  type Handlers,
  type LocalEvent,
  ordersOf,
  type PrinterStatus,
  parseHubMessage,
  SyncClient,
} from '@pos/sync'
import { ApiError, makeCall, NO_HUB } from './api'
import { isOrderMoney } from './checks'
import type { Review } from './review-text'
import { CURSOR, DeviceDatabase, IndexedDbStore } from './store'
import { tabLocks } from './tab-lock'
import { needsNotice, UnappliedError, unappliedText } from './unapplied'

// The app engine on the device: the device credentials, the session (PIN or password), the
// saved catalog and sync (SyncClient over IndexedDB and a WebSocket kept by
// ConnectionManager). The screen reads it with `useFloor` and creates events with `record`.

export const VERSION_APP = '0.15'

export interface Device {
  deviceId: string
  token: string
  name: string
  type: DeviceType
}

export interface Session {
  sessionId: string
  secret: string
  user: { id: string; name: string; role: string }
  permissions: string[]
  /** Last use on this device (ms): after `sessionIdleMin` without use the PIN is requested. */
  lastUsed: number
  /** Signed in with a password (email or a username from before), not with a PIN (ADR-019). */
  withPassword?: boolean
  /**
   * Signed in with a username from before ADR-019: a password of this PC alone, which changes here
   * without internet (only the register PC is needed).
   */
  withUsername?: boolean
  /** They signed in with a temporary password: the app asks for a new one first. */
  mustChangePassword?: boolean
  /**
   * Their email already had a Faro account and they came in with the temporary password of this PC:
   * only their Faro password links it (ADR-019). The hub does not block them meanwhile.
   */
  needsConfirmation?: boolean
  /**
   * They went on with the temporary password because the register PC had no internet: when the
   * internet comes back the app asks for the new one again, as the hub then requires it.
   */
  passwordPostponed?: boolean
}

/** How to sign in: the PIN, the email of the Faro account, or a username from before ADR-019. */
export type SignInData =
  | string
  | { email: string; password: string }
  | { user: string; password: string }

/** How a person's Faro account stands with the cloud (ADR-019); `local` without email. */
export type AccountLink = 'local' | 'pending' | 'linked' | 'needs_confirmation'

/** What `POST /api/staff/read` returns. */
export interface Staff {
  roles: {
    id: string
    name: string
    /** Built in: it is not renamed or archived. */
    system: boolean
    active: boolean
    permissions: string[]
    people: number
  }[]
  people: {
    id: string
    name: string
    roleId: string
    active: boolean
    /** A username from before ADR-019; usually `null`. */
    user: string | null
    /** The email of their Faro account; `null` if they sign in with their PIN (or a username). */
    email: string | null
    account: AccountLink
    /** They have a temporary password and must put their own. */
    mustChangePassword: boolean
    /** They have a temporary password that works only on this PC (set without internet). */
    onlyThisPc: boolean
    /** Blocked (task 1.11d): who, when and why. They cannot sign in until unblocked. */
    blocked: { at: string; by: string | null; byName: string | null; reason: string } | null
  }[]
  /** The devices the hub registered, from the most recently used to the least. */
  devices: {
    id: string
    name: string
    type: DeviceType
    registeredAt: string | null
    revokedAt: string | null
    lastUsed: string | null
    lastPerson: string | null
  }[]
}

/** A menu editor change: creates the record if it does not exist, or changes those fields. */
export interface CatalogChange {
  entity:
    | 'zones'
    | 'dining_tables'
    | 'floor_plan_elements'
    | 'taxes'
    | 'stations'
    | 'categories'
    | 'products'
    | 'variants'
    | 'modifier_groups'
    | 'product_modifier_groups'
    | 'modifiers'
  id: string
  data: Record<string, string | number | boolean | null>
}

interface Registration {
  id: string
  version: number
  active: boolean
}

/** What `GET /api/catalog/editing` returns: the catalog rows, archived ones too. */
export type TableShape = 'round' | 'square' | 'rectangular' | 'bar'
export type ElementType = 'wall' | 'door' | 'plant' | 'bar' | 'text'

/** Geometry on the floor plan, in centimeters: top-left corner, sizes and rotation in degrees. */
export interface Geometry {
  x: number
  y: number
  width: number
  height: number
  rotation: number
}

export interface EditableCatalog {
  version: number
  zones: (Registration & { name: string; position: number; level: number })[]
  tables: (Registration &
    Geometry & { zone_id: string; name: string; shape: TableShape; capacity: number })[]
  elements: (Registration &
    Geometry & { zone_id: string; type: ElementType; text: string | null })[]
  taxes: (Registration & { name: string; type: 'inc' | 'iva' | 'exempt'; rate: number })[]
  stations: (Registration & { name: string; position: number })[]
  categories: (Registration & { name: string; position: number; station_id: string | null })[]
  products: (Registration & {
    category_id: string
    name: string
    description: string | null
    price: number
    tax_id: string
    favorite: boolean
    /** File name of its photo on the hub (`/photos/<name>`), or nothing. */
    photo?: string | null
  })[]
  variants: (Registration & { product_id: string; name: string; price: number; position: number })[]
  groups: (Registration & { name: string; minimum: number; maximum: number })[]
  links: (Registration & { product_id: string; group_id: string; position: number })[]
  modifiers: (Registration & {
    group_id: string
    name: string
    extra_price: number
    position: number
  })[]
}

/** A ticket printer as «Cocina e impresoras» edits it (ADR-015). */
export interface KitchenPrinter {
  id?: string
  name: string
  connection: 'network' | 'usb'
  address: string
  port: number | null
  width: 58 | 80
  code_page: 'pc850' | 'wpc1252' | 'no_accents'
  fallback_id: string | null
  station_ids: string[]
  active: boolean
}

/** What `POST /api/kitchen/config` returns. */
export interface KitchenConfig {
  stations: { id: string; name: string }[]
  printers: (KitchenPrinter & { id: string })[]
  statuses: PrinterStatus[]
  screens: {
    device_id: string
    name: string
    station_ids: string[]
    last_used: string | null
  }[]
  timers: { yellow: number; red: number }
  courses_enabled?: boolean
  /** Closing of phase 1; an older hub does not send them. */
  quick_notes?: string[]
  table_lock_by_waiter?: boolean
  printer_beep_ids?: string[]
  /** Where the pre-bill prints (task 1.6); an older hub does not send it. */
  pre_bill_printer_id?: string | null
  /** The pre-bill's header: the name or the logo; an older hub does not send them. */
  pre_bill_header?: 'name' | 'logo'
  print_logo?: PrintLogo | null
  /** The printer the cash drawer is wired to (task 1.13); an older hub does not send it. */
  cash_drawer_printer_id?: string | null
}

/** A printer installed in Windows on the register PC, to choose a USB one (task 1.13). */
export interface WindowsPrinter {
  name: string
  port: string | null
  driver: string | null
}

/** What `POST /api/printers/windows` returns: `available` is false off Windows. */
export interface WindowsPrinters {
  available: boolean
  printers: WindowsPrinter[]
}

export interface CustomMethod {
  id?: string
  name: string
  active: boolean
}

export type CardTerminalProvider = 'bold' | 'redeban' | 'credibanco' | 'other'

export interface CardTerminal {
  id?: string
  name: string
  provider: CardTerminalProvider
  active: boolean
}

/** What the «Caja y pagos» screen shows (`POST /api/register/config`, task 1.6). */
export interface RegisterConfig {
  payment_methods: PaymentMethod[]
  /** Basis points: 1000 = 10 %. */
  suggested_tip: number
  /** The methods the restaurant created (Sodexo, the bank's QR). */
  custom_methods: CustomMethod[]
  /** From what variance the register close asks for a justification. */
  register_variance_threshold?: number
  cardTerminals: (CardTerminal & { id: string })[]
  /** The order of the methods at checkout: method keys and custom method ids. */
  checkout_order?: string[]
}

/** A money event of the shift the hub holds (quarantine) or refused: warned at the close. */
export interface HeldPayment {
  event_id: string
  kind: 'quarantined' | 'rejected'
  type: 'PaymentRecorded' | 'PaymentVoided' | 'RefundRecorded'
  order_id: string
  /** The register shift it belongs to: only its register resolves it. */
  shift_id: string
  method: string | null
  amount: number
  tip: number
  reason: string
  received_at: string
  /** Fingerprint of the copy shown: the rescue sends it back (an older hub does not say it). */
  content_hash?: string
}

/** A failed sign-in of today (PIN or password): never what was typed. */
export interface SignInFailure {
  at: string
  kind: 'pin' | 'password'
  label: string
  user_name: string | null
  device_name: string | null
  locked: boolean
}

/** What another register close of today reported, to split the day's card terminal close. */
export interface EarlierClose {
  shift_id: string
  register_id: string
  closed_at: string
  others: {
    method: string
    custom_method_id: string | null
    reported: number
    providers?: { provider: string; reported: number }[]
  }[]
}

/** What the register needs from the hub beyond its events (`POST /api/register/status`). */
/** What the hub knows of an order's money that its check does not show. */
export interface OrderMoney {
  /**
   * In quarantine; of a closed shift it can no longer be recorded, and of a register no longer in
   * use it can only be discarded, from any other one.
   */
  held: (HeldPayment & { shift_open: boolean; register_retired: boolean })[]
  /** The order has to wait until that is resolved. Without the payments' permission, only this. */
  stopped: boolean
  /** The hub has money of the order that has not arrived here: what is owed here is not true yet. */
  behind: boolean
}

export interface RegisterStatus {
  /** The tip pool's balance carried from day to day: a payout cannot exceed it. */
  tip_pool: number
  /**
   * The business days with tips still to pay out, oldest first (DINERO.md#fondo-de-propinas): a
   * payout names some of them and cannot exceed what they have. Absent from an older hub.
   */
  tip_days?: { day: string; pending: number }[]
  held_payments: HeldPayment[]
  sign_in_failures: SignInFailure[]
  earlier_closes_today: EarlierClose[]
}

/** A register close of the period, with its reconciliation (`POST /api/reports`, task 1.9). */
export interface ReportClose {
  shiftId: string
  businessDay: string
  openedAt: string
  openedBy: string
  closedBy: string
  base: number
  byMethod: ChargedByMethod[]
  closed: NonNullable<ShiftReconciliation['closed']>
}

/** The report of a period of business days (docs/KPIS.md). */
export interface PeriodReport {
  /** Today's business day according to the hub. */
  today: string
  report: Report
  closings: ReportClose[]
  /** Names of the people that appear, by id. */
  users: Record<string, string>
  /** Whether there is a pre-bill printer to reprint the Z report. */
  printer: boolean
  /**
   * A register PC installed from the cloud (task 1.12) has every event from this business day on;
   * before it, the reports are in the owner's panel. null: it has always had them.
   */
  history_from?: string | null
  /**
   * A register PC installed from the cloud asks the cloud for the days before `history_from`
   * (task 1.11c-3): `cloud`, they are included; `preparing`, the cloud is still adding them up;
   * `missing`, no internet (or not connected): the report covers only from `history_from` on.
   */
  earlier?: 'cloud' | 'preparing' | 'missing' | null
  /**
   * The closes that came from the cloud (before `history_from`): this PC does not have their
   * events, so it cannot reprint them.
   */
  cloud_closings?: string[]
  /**
   * The owner's panel, for periods longer than 31 days (task 1.11c-3): the voids, cancellations
   * and discounts come only as totals (their lists are empty). Null or absent: the lists are full.
   */
  detail_totals?: DetailTotals | null
  /** The owner's panel: each business day's sales, for the CSV. */
  by_day?: DaySales[]
}

/** How many voids, cancellations and discounts a long period has, and their value. */
export interface DetailTotals {
  voids: { count: number; units: number; value: number }
  cancellations: { count: number; value: number }
  discounts: { count: number; amount: number }
}

/** One business day's sales (the CSV's «Ventas por día»). */
export interface DaySales {
  day: string
  net: number
  checks: number
  guests: number
  tips: number
}

/** A ticket that has not come out of its printer (`POST /api/printing/pending`). */
export interface PendingJob {
  id: string
  printer: string
  what: string
  attempts: number
  error: string | null
  created_at: string
}

/** What some events carry besides their data. */
export interface EventOptions {
  /** Required in voids and cancellations (docs/MODELO_DATOS.md). */
  reason?: string
  /** The other order it touches (the target when moving products). */
  related?: string[]
  /** The PIN of whoever authorizes, if whoever is on the device lacks the permission. */
  authorizes?: { pin: string; permission: string }
}

/**
 * A remote authorization asked from this device (task 1.11d, ADR-020): someone with «Autorizar a
 * distancia» answers it from the panel. `expiresAtMs` is in this device's clock.
 */
export interface RemoteAuthorization {
  id: string
  status: AuthorizationStatus
  expiresAtMs: number
  /** Once approved: the approval the event carries. */
  authorizationId: string | null
  /** Who decided, by name. */
  decidedBy: string | null
  /** The reason of a rejection, if they wrote one. */
  reason: string | null
}

interface RemoteState {
  id: string
  status: AuthorizationStatus
  expires_at: string
  authorization_id: string | null
  decided_by: string | null
  reason: string | null
}

/**
 * Something this device did that the hub saved without applying (task 1.7b): it stays on screen
 * until someone taps «Entendido», even after closing the app.
 */
export interface UnappliedNotice {
  eventId: string
  text: string
  /** Who did it (the event's user): the notice says «(lo hizo Ana)» on a shared device. */
  userId: string
}

export interface Snapshot {
  loaded: boolean
  device: Device | null
  session: Session | null
  catalog: Catalog | null
  connection: ConnectionState
  /** The user turned off the connection for the demo (docs/ROADMAP.md, 0.10). */
  simulatingOffline: boolean
  /**
   * The app is open in another tab of this browser, which syncs: this one waits (closing of phase
   * 1: two tabs on the same data could disorder the local view). «Usar aquí» takes it over.
   */
  otherTab: boolean
  pendingList: number
  /** Goes up every time something saved changes: the screen rereads. */
  changes: number
  /** Why the last session was closed, to explain it on the PIN screen. */
  /** Why the session closed by itself: idle, or closed from the panel or by a block (1.11d). */
  sessionClosedBy: 'inactivity' | 'remote' | null
  /** The hub rejected the device (invalid or revoked token, old app). */
  hubError: { code: ErrorCode; message: string } | null
  /** How the ticket printers are, according to the hub's last notice (ADR-015). */
  printers: PrinterStatus[]
  /** How the upload to the cloud is going, according to the hub (task 1.11); null if unknown. */
  cloud: CloudStatus | null
  /** This device's events the hub did not apply, until someone taps «Entendido» (task 1.7b). */
  unappliedNotices: UnappliedNotice[]
}

const DEFAULT_MINUTES = 30

/** Whatever is missing from the editing catalog (a hub of another version) is taken as empty. */
export function completeEdit(c: Partial<EditableCatalog> & { version: number }): EditableCatalog {
  return {
    version: c.version,
    zones: c.zones ?? [],
    tables: c.tables ?? [],
    elements: c.elements ?? [],
    taxes: c.taxes ?? [],
    stations: c.stations ?? [],
    categories: c.categories ?? [],
    products: c.products ?? [],
    variants: c.variants ?? [],
    groups: c.groups ?? [],
    links: c.links ?? [],
    modifiers: c.modifiers ?? [],
  }
}

/**
 * A menu saved by an earlier version of the app may not bring what was added later
 * (the floor plan of 1.2): it is completed with empty values until the hub's arrives. That way an
 * update does not leave the screen blank.
 */
export function completeCatalog(c: Catalog): Catalog {
  const saved = c as Partial<Catalog> &
    Pick<Catalog, 'version' | 'restaurant' | 'stations' | 'categories'>
  return {
    ...c,
    zones: (saved.zones ?? []).map((z) => ({ ...z, level: z.level ?? 1 })),
    tables: (saved.tables ?? []).map((m) => ({
      ...m,
      width: m.width ?? 80,
      height: m.height ?? 80,
      rotation: m.rotation ?? 0,
    })),
    elements: saved.elements ?? [],
    staff: saved.staff ?? [],
  }
}

/** A background job failed (IndexedDB full or closed): it stays in the console. */
const notifyFailure = (error: unknown) => console.error('Device:', error)
/** A session closed here that the hub has not heard of yet: its id and `sessionCloseProof`. */
interface PendingClose {
  session_id: string
  proof: string
}
/**
 * The saved list of closes, as it is now: an entry of the version before (with the secret) becomes
 * its proof, and anything else is dropped. At most the newest 20.
 */
function pendingCloses(saved: unknown): PendingClose[] {
  if (!Array.isArray(saved)) return []
  const list: PendingClose[] = []
  for (const p of saved as { session_id?: unknown; proof?: unknown; secret?: unknown }[]) {
    if (typeof p?.session_id !== 'string') continue
    if (typeof p.proof === 'string') list.push({ session_id: p.session_id, proof: p.proof })
    else if (typeof p.secret === 'string')
      list.push({ session_id: p.session_id, proof: sessionCloseProof(p.secret) })
  }
  return list.slice(-20)
}

/** The list with one more session to close (once). */
const withPending = (list: PendingClose[], pending: PendingClose) =>
  list.some((p) => p.session_id === pending.session_id) ? list : [...list, pending].slice(-20)

/** How often a close the hub did not hear is tried again (besides on reconnecting). */
const CLOSE_RETRY_MS = 30_000

/** What a tab that lost the lock answers to a sign-in it had started. */
const otherTab = () =>
  new ApiError(
    'other_tab',
    'Otra pestaña está usando Faro en este navegador: entra desde esa, o toca «Usar aquí».',
  )

/** The same permissions, in any order. */
const samePermissions = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join(',') === [...b].sort().join(',')

/** The Web Lock of the app in this browser: one tab syncs at a time. */
const TAB_LOCK = 'faro-floor'
const KEYS = {
  device: 'device',
  session: 'session',
  catalog: 'catalog',
  /** The ids of the unapplied events whose notice someone already acknowledged. */
  unappliedSeen: 'unappliedSeen',
  /** A session closed here without connection: the hub is told once it answers again. */
  closeLater: 'closeLater',
}

function openWebSocket(m: Handlers): Channel {
  const schema = location.protocol === 'https:' ? 'wss' : 'ws'
  const ws = new WebSocket(`${schema}://${location.host}/api/sync/ws`)
  ws.onopen = () => m.onOpen()
  ws.onclose = () => m.onClose()
  ws.onmessage = (e) => {
    // Each message is checked with the schema of its type (closing of phase 1): what is not JSON,
    // of an unknown type or with a field of the wrong kind is ignored.
    let raw: unknown
    try {
      raw = JSON.parse(String(e.data))
    } catch {
      return
    }
    const message = parseHubMessage(raw)
    if (message) m.onMessage(message)
  }
  return {
    send: (message) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
    },
    close: () => ws.close(),
  }
}

export class Floor {
  private readonly db: DeviceDatabase
  private readonly store: IndexedDbStore
  private readonly open: (m: Handlers) => Channel
  private client: SyncClient | null = null
  private connectionManager: ConnectionManager | null = null
  private channel: Channel | null = null
  private status: Snapshot = {
    loaded: false,
    device: null,
    session: null,
    catalog: null,
    connection: 'disconnected',
    simulatingOffline: false,
    otherTab: false,
    pendingList: 0,
    changes: 0,
    sessionClosedBy: null,
    hubError: null,
    printers: [],
    cloud: null,
    unappliedNotices: [],
  }
  /** Notices already acknowledged («Entendido»): they do not come back on restart. */
  private unappliedSeen = new Set<string>()
  private readonly listeners = new Set<() => void>()
  /** How many `cloud` notices came over the WebSocket (see `askCloud`). */
  private cloudNotices = 0
  /**
   * Events waiting for a remote authorization, by request: built and fixed when asked (the
   * approval is bound to their exact content), signed and saved only once approved. In memory only:
   * closing the app drops the wait, as with a PIN that was never typed.
   */
  private readonly remoteEvents = new Map<string, NewEvent>()
  private readonly remoteListeners = new Set<(id: string) => void>()
  private loading: Promise<void> | null = null
  /** The temporary password just typed, only in memory, until the person puts their own. */
  private temporary: string | null = null

  /** The browser's Web Locks: one tab syncs at a time (`takeTab`). null: every tab syncs. */
  private readonly locks: LockManager | null

  constructor(
    options: {
      db?: DeviceDatabase
      open?: (m: Handlers) => Channel
      /** Defaults to the browser's with the real WebSocket; tests that bring their channel pass it. */
      locks?: LockManager | null
    } = {},
  ) {
    this.db = options.db ?? new DeviceDatabase()
    this.store = new IndexedDbStore(this.db)
    this.open = options.open ?? openWebSocket
    this.locks = options.locks !== undefined ? options.locks : options.open ? null : tabLocks()
  }

  // ── For React (useSyncExternalStore) ─────────────────────────────────

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot = () => this.status

  private patch(partial: Partial<Snapshot>) {
    this.status = { ...this.status, ...partial }
    for (const o of this.listeners) o()
  }

  // ── Startup ──────────────────────────────────────────────────────────

  /** Opens what is saved and starts syncing. Calling it several times gives the same load. */
  load(): Promise<void> {
    this.loading ??= this.doLoad()
    return this.loading
  }

  private async doLoad() {
    // Only one tab of this browser syncs: the others wait until they are asked to take over. The
    // lock comes first, so a waiting tab never touches the session another tab is using.
    if (!(await this.takeTab(false))) {
      this.patch({ loaded: true, otherTab: true })
      return
    }
    const owned = this.tabLosses
    const [device, session, catalog, seen] = await Promise.all([
      this.db.readSetting<Device>(KEYS.device),
      this.db.readSetting<Session>(KEYS.session),
      this.db.readSetting<Catalog>(KEYS.catalog),
      this.db.readSetting<string[]>(KEYS.unappliedSeen),
    ])
    // Another tab took it over while reading: this one waits, without the session.
    if (owned !== this.tabLosses) {
      this.patch({ loaded: true })
      return
    }
    this.unappliedSeen = new Set(Array.isArray(seen) ? seen : [])
    this.patch({
      loaded: true,
      device: device ?? null,
      session: session ?? null,
      catalog: catalog ? completeCatalog(catalog) : null,
    })
    this.expireSessionIfDue()
    if (device) await this.connect(device)
  }

  /**
   * The lock of this browser's app (Web Locks): whoever holds it syncs. `steal`: «Usar aquí», the
   * other tab gives it up and waits. Without Web Locks (an old browser, the tests) every tab syncs,
   * as before.
   */
  private takeTab(steal: boolean): Promise<boolean> {
    const locks = this.locks
    if (!locks) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      locks
        .request(TAB_LOCK, steal ? { steal: true } : { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(false)
            return
          }
          resolve(true)
          // Held while this tab lives (closing it lets go).
          return new Promise<void>(() => {})
        })
        .catch(() => {
          // Another tab took it over: this one stops syncing and says so.
          this.tabLosses += 1
          this.connectionManager?.stop()
          this.connectionManager = null
          this.client = null
          this.channel = null
          // Its session is the other tab's now: this one forgets it in memory and writes nothing.
          this.patch({ otherTab: true, connection: 'disconnected', session: null })
          resolve(false)
        })
    })
  }

  /** Goes up every time this tab loses the lock: work started before it is dropped. */
  private tabLosses = 0

  /** «Usar aquí»: this tab takes over the sync from the other one. */
  async takeOverTab() {
    if (!(await this.takeTab(true))) return
    const owned = this.tabLosses
    const device = (await this.db.readSetting<Device>(KEYS.device)) ?? null
    const session = (await this.db.readSetting<Session>(KEYS.session)) ?? null
    const catalog = await this.db.readSetting<Catalog>(KEYS.catalog)
    const seen = await this.db.readSetting<string[]>(KEYS.unappliedSeen)
    // Another tab took it back while reading (two «Usar aquí» at once): this one stays waiting.
    if (owned !== this.tabLosses) return
    this.unappliedSeen = new Set(Array.isArray(seen) ? seen : [])
    // What the other tab did meanwhile is in the shared database: read it again.
    this.patch({
      otherTab: false,
      device,
      session,
      catalog: catalog ? completeCatalog(catalog) : this.status.catalog,
    })
    this.expireSessionIfDue()
    if (device) await this.connect(device)
  }

  /** Exchanges the pairing code for its own token and starts syncing. */
  async pair(code: string) {
    const r = await this.api<{
      device_id: string
      token: string
      name: string
      type: DeviceType
    }>('POST', '/api/pair', { body: { code: code.trim().toUpperCase() } })
    const device: Device = {
      deviceId: r.device_id,
      token: r.token,
      name: r.name,
      type: r.type,
    }
    await this.db.saveSetting(KEYS.device, device)
    this.patch({ device, hubError: null })
    await this.connect(device)
  }

  /**
   * From the register, an admin approves a kitchen screen with their own session (ADR-019: nobody
   * approves with a PIN any more).
   */
  async codeForOtherDevice(name: string, type: DeviceType) {
    return this.withSession<{ code: string; expires_at: string }>('/api/pairings', { name, type })
  }

  /**
   * Signs in with the PIN (waiters and supervisors) or with the email and password of the Faro
   * account (ADR-019; a username from before while the hub still accepts it) and fetches the
   * catalog. A browser without a device is not paired beforehand: on success, the hub registers it
   * and gives it its token (ADR-013). With a temporary password, the session asks for a new one.
   */
  async signIn(data: SignInData, route: '/api/sign-in' | '/api/screens/leave' = '/api/sign-in') {
    const device = this.status.device
    // Another tab may take over while the hub answers: then this one saves nothing (the shared
    // database holds the other tab's device and session) and starts no sync (Codex, closing).
    const owned = this.tabLosses
    const r = await this.api<{
      device: {
        device_id: string
        token: string
        name: string
        type: DeviceType
      } | null
      type: DeviceType
      session_id: string
      secret: string
      user: Session['user']
      permissions: string[]
      must_change_password?: boolean
      needs_confirmation?: boolean
    }>('POST', route, {
      body: typeof data === 'string' ? { pin: data } : data,
      token: device?.token,
    })
    const fresh: Device | null = r.device
      ? {
          deviceId: r.device.device_id,
          token: r.device.token,
          name: r.device.name,
          type: r.device.type,
        }
      : device && device.type !== r.type
        ? { ...device, type: r.type }
        : null
    // A register sees the cash and the audit a phone did not receive (closing of phase 1): one that
    // became a register, or a new register on data this browser synced as something else, pulls
    // everything again from 0 (what it has is not repeated), on a new connection with its type.
    // The new type and the cursor at 0 are saved together: closed in between, it would resume from
    // the phone's cursor as a register and never get what it skipped.
    const fromZero =
      fresh?.type === 'register' &&
      (r.device !== null || (device !== null && device.type !== 'register'))
    const session: Session = {
      sessionId: r.session_id,
      secret: r.secret,
      user: r.user,
      permissions: r.permissions,
      lastUsed: Date.now(),
      withPassword: typeof data !== 'string',
      withUsername: typeof data !== 'string' && 'user' in data,
      mustChangePassword: r.must_change_password === true,
      needsConfirmation: r.needs_confirmation === true,
    }
    if (owned !== this.tabLosses) return this.dropLateSignIn(r, device)
    if (fromZero) await this.stopSync()
    if (owned !== this.tabLosses) return this.dropLateSignIn(r, device)
    // The device and the session in one transaction (without the device, the session is useless).
    // Ownership is checked again inside it: taken over before it writes, it writes nothing.
    let wrote = false
    await this.db.changeSettings(fromZero ? [CURSOR] : [], (c) => {
      if (owned !== this.tabLosses) return {}
      wrote = true
      return {
        ...(fresh ? { [KEYS.device]: fresh } : {}),
        ...(fromZero
          ? { [CURSOR]: { ...((c[CURSOR] as object | undefined) ?? { instance: null }), until: 0 } }
          : {}),
        [KEYS.session]: session,
      }
    })
    if (!wrote) return this.dropLateSignIn(r, device)
    // Taken over after the write: the other tab's reads come after it (it took the lock later), so
    // it uses what was just saved and the session stays valid on the hub; this tab only does not
    // start syncing.
    if (owned !== this.tabLosses) throw otherTab()
    // The temporary password stays in memory only, so «Pon tu contraseña nueva» does not ask for it.
    this.temporary = session.mustChangePassword && typeof data !== 'string' ? data.password : null
    this.patch({
      ...(fresh ? { device: fresh, hubError: null } : {}),
      session,
      sessionClosedBy: null,
    })
    if (fresh && (r.device || fromZero)) await this.connect(fresh)
    // A freshly registered device may come from another hub (reinstalled, or a new one): its menu
    // wins even if its version is lower than the one saved here.
    await this.updateCatalog(r.device !== null).catch(() => {})
  }

  /**
   * A sign-in answered after another tab took over: nothing of it is kept, and the session it
   * opened on the hub is closed there (no tab has its secret). Then it says why.
   */
  private dropLateSignIn(
    r: { session_id: string; secret: string; device: { token: string } | null },
    device: Device | null,
  ): never {
    const token = r.device?.token ?? device?.token
    if (token)
      void this.api('POST', '/api/sessions/close', {
        body: { session_id: r.session_id, secret: r.secret },
        token,
      }).catch(() => {})
    throw otherTab()
  }

  /**
   * The hub no longer recognizes the token (the device was reinstalled or removed): the
   * credentials are forgotten to pair again. What is pending stays saved, but carries the old
   * `device_id`: the hub will reject it (`device_mismatch`). The screen warns about it first.
   */
  async forgetDevice() {
    this.connectionManager?.stop()
    this.connectionManager = null
    this.client = null
    await Promise.all([this.db.deleteSetting(KEYS.device), this.db.deleteSetting(KEYS.session)])
    this.patch({ device: null, session: null, hubError: null, connection: 'disconnected' })
  }

  /** Closes the session here (forgets the secret) and tells the hub if possible. */
  async exit(lookup: Snapshot['sessionClosedBy'] = null) {
    const session = this.status.session
    this.temporary = null
    // On screen first: an expired session must not allow creating anything while it is cleared.
    this.patch({ session: null, sessionClosedBy: lookup })
    // The close is kept and the session forgotten in one transaction (closing of phase 1): if the
    // hub does not hear it now (no connection, the tab closed meanwhile) it hears it later, and a
    // session signed out never comes back on the next start. What is kept only closes that
    // session: not the secret, which signs events.
    const pending =
      session && this.status.device
        ? { session_id: session.sessionId, proof: sessionCloseProof(session.secret) }
        : null
    await this.db.changeSettings([KEYS.closeLater], (c) => ({
      [KEYS.session]: undefined,
      ...(pending
        ? { [KEYS.closeLater]: withPending(pendingCloses(c[KEYS.closeLater]), pending) }
        : {}),
    }))
    if (pending) await this.closePending()
  }

  private closeRetry: ReturnType<typeof setTimeout> | null = null

  /**
   * Tells the hub the sessions closed here. What it does not hear (no connection) is tried again
   * on reconnecting and every `CLOSE_RETRY_MS`; any other answer (closed, expired) ends it.
   */
  private async closePending() {
    const device = this.status.device
    if (!device) return
    const saved = await this.db.readSetting<unknown[]>(KEYS.closeLater)
    if (saved === undefined) return
    // Entries of the version before keep the secret: they become its proof here, saved at once.
    let list: PendingClose[] = []
    await this.db.changeSettings([KEYS.closeLater], (c) => {
      list = pendingCloses(c[KEYS.closeLater])
      return { [KEYS.closeLater]: list.length > 0 ? list : undefined }
    })
    if (list.length === 0) return
    const left: string[] = []
    for (const pending of list) {
      await this.api('POST', '/api/sessions/close-later', {
        body: pending,
        token: device.token,
      }).catch((e: unknown) => {
        if (e instanceof ApiError && e.code === 'offline') left.push(pending.session_id)
      })
    }
    // Only what was told, read and written in one transaction: a sign-out (or another retry) that
    // added one meanwhile keeps it.
    const told = new Set(list.map((p) => p.session_id).filter((id) => !left.includes(id)))
    await this.db.changeSettings([KEYS.closeLater], (c) => {
      const keep = pendingCloses(c[KEYS.closeLater]).filter((p) => !told.has(p.session_id))
      return { [KEYS.closeLater]: keep.length > 0 ? keep : undefined }
    })
    if (left.length > 0 && !this.closeRetry)
      this.closeRetry = setTimeout(() => {
        this.closeRetry = null
        void this.closePending().catch(notifyFailure)
      }, CLOSE_RETRY_MS)
  }

  /** Fetches the menu from the hub. With `replace`, even if its version is lower than the saved. */
  async updateCatalog(replace = false) {
    const catalog = await this.api<Catalog | undefined>('GET', '/api/catalog', {
      token: this.currentDevice().token,
    })
    // An odd response does not replace the good menu that is already saved.
    if (typeof catalog?.version !== 'number' || !Array.isArray(catalog.tables))
      throw new ApiError(
        'invalid_response',
        'La caja respondió algo que no es la carta: intenta de nuevo',
      )
    // Two menu requests at once: the response that arrives late does not overwrite a newer one.
    if (!replace && catalog.version < (this.status.catalog?.version ?? -1)) return
    const completed = completeCatalog(catalog)
    await this.db.saveSetting(KEYS.catalog, completed)
    this.patch({ catalog: completed })
  }

  /** The whole catalog, archived items too, for the menu editor. */
  async catalogForEditing(): Promise<EditableCatalog> {
    const c = await this.api<Partial<EditableCatalog> & { version: number }>(
      'GET',
      '/api/catalog/editing',
      { token: this.currentDevice().token },
    )
    this.loaded(c.version)
    return completeEdit(c)
  }

  /**
   * Saves catalog changes (all or none) with the open session; the hub notifies the
   * devices and this one also fetches the new menu.
   */
  async editCatalog(changes: CatalogChange[]): Promise<number> {
    this.markUsed()
    const session = this.status.session
    if (!session) throw new Error('Sin sesión: escribe tu PIN')
    const base = this.takeBase()
    const { version } = await this.api<{ version: number }>('POST', '/api/catalog/changes', {
      body: { session_id: session.sessionId, secret: session.secret, changes, ...base },
      token: this.currentDevice().token,
    }).catch(async (e) => {
      this.giveBack(base, e)
      if (e instanceof ApiError && e.code === 'must_change_password') await this.passwordRequired()
      throw e
    })
    await this.updateCatalog().catch(notifyFailure)
    return version
  }

  // ── Photos (task 1.3c) ───────────────────────────────────────────────

  /** Uploads (or removes, with `null`) a product's photo; returns its path on the hub. */
  async uploadPhoto(productId: string, image: string | null): Promise<string | null> {
    const r = await this.withSession<{ photo: string | null }>('/api/catalog/photos', {
      product_id: productId,
      image,
    })
    await this.updateCatalog().catch(notifyFailure)
    return r.photo
  }

  // ── Staff and roles (task 1.3b) ──────────────────────────────────────

  /** Roles and people, archived ones too (requires `manage_users`). */
  async staff(): Promise<Staff> {
    const r = await this.withSession<Staff & { version?: number }>('/api/staff/read', {})
    this.loaded(r.version)
    return r
  }

  /** Creates a role or changes its name, its permissions or whether it is active. */
  async saveRole(role: {
    id?: string
    name: string
    permissions: string[]
    known?: readonly string[]
    active?: boolean
  }): Promise<string> {
    return (await this.edit<{ id: string }>('/api/staff/roles', { role })).id
  }

  /**
   * Creates or changes a person. Returns their PIN if new or regenerated: it is shown only once.
   */
  async saveStaffMember(person: {
    id?: string
    /** The id a new person gets, chosen when the form opens: saving twice gives one person. */
    new_id?: string
    name: string
    role_id: string
    active?: boolean
    access?:
      | { type: 'pin' }
      | { type: 'email'; email: string; password?: string }
      | { type: 'password'; user: string; password?: string }
    regenerate_pin?: boolean
  }): Promise<{ id: string; pin: string | null; repeated?: boolean }> {
    const r = await this.edit<{ id: string; pin: string | null; repeated?: boolean }>(
      '/api/staff/people',
      {
        person,
      },
    )
    // Each person's name comes in the menu: fetch it to see it on the floor.
    await this.updateCatalog().catch(notifyFailure)
    return r
  }

  /**
   * Blocks a person (task 1.11d): their sessions close now on every device, and they cannot sign
   * in with their PIN or email until unblocked. The reason is required.
   */
  async blockStaffMember(personId: string, reason: string): Promise<number> {
    const r = await this.withSession<{ closed_sessions: number }>('/api/staff/people/block', {
      person_id: personId,
      reason,
    })
    return r.closed_sessions
  }

  async unblockStaffMember(personId: string): Promise<void> {
    await this.withSession('/api/staff/people/unblock', { person_id: personId })
  }

  /**
   * «Restablecer contraseña» (ADR-019): a temporary password for someone who signs in with email.
   * `faro`: with internet it is their Faro password from now on; `this_pc`: without internet it
   * works only on this register PC until the connection is back.
   */
  async resetPassword(personId: string, password: string): Promise<'faro' | 'this_pc'> {
    const r = await this.withSession<{ scope?: unknown }>('/api/staff/people/password', {
      person_id: personId,
      password,
    })
    return r?.scope === 'this_pc' ? 'this_pc' : 'faro'
  }

  // ── My account (ADR-019) ─────────────────────────────────────────────

  /** Whether the temporary password just typed is at hand (it is not asked again). */
  get temporaryAtHand(): boolean {
    return this.temporary !== null && this.status.session?.mustChangePassword === true
  }

  /**
   * Changes one's own password: in the cloud (it needs internet), and from then on it is the one
   * that works here too. `current` may be left out right after signing in with a temporary one.
   */
  async changePassword(password: string, current?: string): Promise<void> {
    const now = current ?? this.temporary
    if (now === null) throw new ApiError('invalid_data', 'Escribe tu contraseña actual')
    if (now === password)
      throw new ApiError('invalid_data', 'Escoge una contraseña distinta de la actual.')
    // The answer may come after this person left and someone else signed in on this register:
    // it changes only the session that asked (Codex, 1.15).
    const asked = this.status.session?.sessionId ?? null
    const same = () => asked !== null && this.status.session?.sessionId === asked
    try {
      await this.withSession<void>('/api/account/password', { current: now, password })
    } catch (e) {
      // Their account went up and the email already had one in Faro: only their Faro password
      // links it (ADR-019). «Liga tu cuenta de Faro» asks for it, or lets them go on with the
      // temporary one; resending the temporary one here would never work.
      if (e instanceof ApiError && e.code === 'needs_confirmation' && same()) {
        this.temporary = null
        await this.updateSession(
          { needsConfirmation: true, mustChangePassword: true, passwordPostponed: false },
          asked,
        )
      }
      throw e
    }
    if (!same()) return
    this.temporary = null
    await this.passwordChanged(asked)
  }

  /**
   * «Pon tu contraseña nueva» without internet: the temporary one keeps working on this PC and it is
   * asked again when the internet comes back, or on the next sign-in (ADR-019). Someone whose
   * account is still to be confirmed goes on with the temporary one of this PC.
   */
  async postponePasswordChange(): Promise<void> {
    this.temporary = null
    const session = this.status.session
    await this.updateSession({
      mustChangePassword: false,
      passwordPostponed: session?.mustChangePassword === true && !session.needsConfirmation,
    })
  }

  /**
   * «Ligar mi cuenta»: the person whose email already had a Faro account writes its password; the
   * hub asks the cloud and, from then on, that password is the one that works here. If the Faro
   * password itself is temporary, it must be changed next (it is the one at hand).
   */
  async confirmAccount(password: string): Promise<void> {
    const asked = this.status.session?.sessionId ?? null
    const r = await this.withSession<{ must_change_password?: boolean }>('/api/account/confirm', {
      password,
    })
    // Someone else signed in meanwhile: the answer is not theirs.
    if (asked === null || this.status.session?.sessionId !== asked) return
    if (r?.must_change_password === true) {
      this.temporary = password
      await this.updateSession({ needsConfirmation: false, mustChangePassword: true }, asked)
      return
    }
    this.temporary = null
    await this.updateSession(
      { needsConfirmation: false, mustChangePassword: false, passwordPostponed: false },
      asked,
    )
  }

  private async passwordChanged(sessionId: string | null = null) {
    await this.updateSession(
      { mustChangePassword: false, needsConfirmation: false, passwordPostponed: false },
      sessionId,
    )
  }

  /**
   * Changes the open session's flags, saved first and then shown. `sessionId`: only if that session
   * is still the open one (an answer that arrives after a change of person changes nothing).
   */
  private async updateSession(changes: Partial<Session>, sessionId: string | null = null) {
    const session = this.status.session
    if (!session) return
    if (sessionId !== null && session.sessionId !== sessionId) return
    const updated = { ...session, ...changes }
    if ((Object.keys(changes) as (keyof Session)[]).every((k) => session[k] === updated[k])) return
    await this.db.saveSetting(KEYS.session, updated)
    if (this.status.session?.sessionId === session.sessionId) this.patch({ session: updated })
  }

  /**
   * The hub refuses everything but changing the temporary password while the register PC has
   * internet (owner decision of 18-dic-2026): the app goes back to «Pon tu contraseña nueva».
   */
  private async passwordRequired() {
    const session = this.status.session
    if (!session || session.needsConfirmation) return
    await this.updateSession({ mustChangePassword: true, passwordPostponed: false })
  }

  /** The cloud state changed: a postponed temporary password is asked again once there is internet. */
  private cloudChanged(cloud: CloudStatus | null) {
    const session = this.status.session
    if (!cloud || !session?.passwordPostponed || session.needsConfirmation) return
    // Internet by the cloud's last answer, as the hub judges it (it then requires the change).
    if (cloudReachable(cloud)) this.passwordRequired().catch(notifyFailure)
  }

  // ── Cloud (task 1.11) ────────────────────────────────────────────────

  /**
   * Asks the hub how the upload is going (the settings screen, on opening), and whether the cloud
   * has the location's copy for installing a new register PC (task 1.12).
   */
  async cloudStatus(): Promise<CloudStatus & { copy_uploaded?: boolean | null }> {
    const before = this.cloudNotices
    const raw = await this.withSession<CloudStatus & { copy_uploaded?: boolean | null }>(
      '/api/cloud/status',
      {},
    )
    const { copy_uploaded, ...cloud } = raw
    if (this.cloudNotices === before) {
      this.patch({ cloud })
      this.cloudChanged(cloud)
    }
    return { ...(this.status.cloud ?? cloud), copy_uploaded }
  }

  /** Connects this restaurant's register PC to the cloud with the code Faro gave. */
  async connectCloud(code: string): Promise<CloudStatus> {
    return this.askCloud('/api/cloud/register', { code })
  }

  /**
   * The answer over HTTP is kept only if no `cloud` notice arrived over the WebSocket meanwhile:
   * that one is newer and must not be overwritten by an older status.
   */
  private async askCloud(route: string, body: object): Promise<CloudStatus> {
    const before = this.cloudNotices
    const cloud = await this.withSession<CloudStatus>(route, body)
    if (this.cloudNotices === before) {
      this.patch({ cloud })
      this.cloudChanged(cloud)
    }
    return this.status.cloud ?? cloud
  }

  // ── Kitchen and printers (ADR-015) ───────────────────────────────────

  async kitchenConfig(): Promise<KitchenConfig> {
    const r = await this.withSession<KitchenConfig & { version?: number }>(
      '/api/kitchen/config',
      {},
    )
    this.loaded(r.version)
    return r
  }

  async savePrinter(printer: KitchenPrinter): Promise<string> {
    const { id } = await this.edit<{ id: string }>('/api/printers', { printer })
    return id
  }

  async testPrinter(printerId: string): Promise<void> {
    await this.withSession('/api/printers/test', { printer_id: printerId })
  }

  /** The printers installed in Windows on the register PC, to choose a USB one. */
  windowsPrinters(): Promise<WindowsPrinters> {
    return this.withSession('/api/printers/windows', {})
  }

  pendingPrints(): Promise<PendingJob[]> {
    return this.withSession('/api/printing/pending', {})
  }

  async discardJob(jobId: string): Promise<void> {
    await this.withSession('/api/printing/discard', { job_id: jobId })
  }

  async screenStations(deviceId: string, stationIds: string[]): Promise<void> {
    await this.withSession('/api/screens/stations', {
      device_id: deviceId,
      station_ids: stationIds,
    })
  }

  async coursesEnabled(enabled: boolean): Promise<void> {
    await this.edit('/api/kitchen/courses', { enabled })
  }

  async quickNotes(notes: string[]): Promise<void> {
    await this.edit('/api/kitchen/quick-notes', { notes })
  }

  async tableLock(enabled: boolean): Promise<void> {
    await this.edit('/api/floor/table-lock', { enabled })
  }

  async printerBeep(printerId: string, enabled: boolean): Promise<void> {
    await this.edit('/api/printers/beep', { printer_id: printerId, enabled })
  }

  async kitchenTimers(yellow: number, red: number): Promise<void> {
    await this.edit('/api/kitchen/timers', { yellow, red })
  }

  // ── Reports (task 1.9) ───────────────────────────────────────────────

  /** The report of a period; without dates, today's business day. */
  report(period: { from: string; until: string } | null = null): Promise<PeriodReport> {
    return this.withSession('/api/reports', period ?? {})
  }

  async reprintClose(shiftId: string): Promise<void> {
    await this.withSession('/api/reports/z-report', { shift_id: shiftId })
  }

  // ── Register and payments (task 1.6) ─────────────────────────────────

  async registerConfig(): Promise<RegisterConfig> {
    const r = await this.withSession<RegisterConfig & { version?: number }>(
      '/api/register/config',
      {},
    )
    this.loaded(r.version)
    return r
  }

  async savePaymentMethods(methods: PaymentMethod[]): Promise<void> {
    await this.edit('/api/register/payment-methods', { methods })
  }

  /** The order of the methods at checkout (keys of `checkoutOptions`, the card as `card`). */
  async saveCheckoutOrder(order: string[]): Promise<void> {
    await this.edit('/api/register/checkout-order', { order })
  }

  /** The tip pool, the held payments of the shift, today's failed sign-ins and earlier closes. */
  registerStatus(shiftId: string | null): Promise<RegisterStatus> {
    return this.withSession('/api/register/status', shiftId ? { shift_id: shiftId } : {})
  }

  /**
   * What the hub set aside of an order's money, from any register, and whether it already has money
   * of it that did not arrive here yet. `touch: false` when nobody tapped anything.
   */
  async orderMoney(orderId: string, options: { touch?: boolean } = {}): Promise<OrderMoney> {
    const r = await this.withSession<{
      stopped: boolean
      held?: OrderMoney['held']
      taken?: { recorded: string[]; voided: string[]; refunded: string[] }
    }>('/api/register/order-money', { order_id: orderId }, options)
    if (!r.taken) return { held: [], stopped: r.stopped, behind: false }
    const payments = (await this.sync?.order(orderId))?.payments ?? {}
    const refunds = new Set(Object.values(payments).flatMap((p) => p.refundIds))
    return {
      held: r.held ?? [],
      stopped: r.stopped,
      behind:
        r.taken.recorded.some((id) => !payments[id]) ||
        r.taken.voided.some((id) => !payments[id]?.voided) ||
        r.taken.refunded.some((id) => !refunds.has(id)),
    }
  }

  /**
   * Rescues a payment the hub held (in quarantine or rejected) at the close: «record» makes it
   * again as this cashier's event (it counts in the shift), «discard» leaves it out; both with a
   * reason, audited by the hub. An error carries the hub's words (why it did not take it).
   */
  async resolveHeldPayment(
    shiftId: string,
    eventId: string,
    action: 'record' | 'discard',
    reason: string,
    contentHash?: string,
    /** The check has a later payment for the same, and whoever records this one said they are two. */
    distinct = false,
  ): Promise<{
    status: 'recorded' | 'discarded'
    event_id: string | null
    conflict: string | null
  }> {
    const r = await this.withSession<{
      status: 'recorded' | 'discarded'
      event_id: string | null
      conflict: string | null
    }>('/api/register/held-payments/resolve', {
      shift_id: shiftId,
      event_id: eventId,
      action,
      reason,
      ...(contentHash ? { content_hash: contentHash } : {}),
      ...(distinct ? { distinct } : {}),
    })
    // It arrives over the WebSocket: until then the order here still owes that money, and it could
    // be charged again.
    if (r.event_id) await this.untilHere(r.event_id)
    return r
  }

  /** Waits (not forever) for an event the hub already has to arrive here. */
  private async untilHere(eventId: string, waitMs = 5_000): Promise<void> {
    const limit = Date.now() + waitMs
    while (this.client && Date.now() < limit) {
      if (await this.client.local(eventId)) return
      await new Promise((r) => setTimeout(r, 150))
    }
  }

  async saveCardTerminal(cardTerminal: CardTerminal): Promise<RegisterConfig['cardTerminals']> {
    const r = await this.edit<{ cardTerminals: RegisterConfig['cardTerminals'] }>(
      '/api/card-terminals',
      { cardTerminal },
    )
    return r.cardTerminals
  }

  async saveCustomMethod(method: CustomMethod): Promise<CustomMethod[]> {
    const r = await this.edit<{ custom_methods: CustomMethod[] }>('/api/register/custom-methods', {
      method,
    })
    return r.custom_methods
  }

  async varianceThreshold(pesos: number): Promise<void> {
    await this.edit('/api/register/threshold', { pesos })
  }

  async suggestedTip(points: number): Promise<void> {
    await this.edit('/api/register/tip', { points })
  }

  async preBillPrinter(printerId: string | null): Promise<void> {
    await this.edit('/api/register/pre-bill', { printer_id: printerId })
  }

  async preBillHeader(header: 'name' | 'logo', logo: PrintLogo | null): Promise<void> {
    await this.edit('/api/register/pre-bill-header', { header, logo })
  }

  /** Which printer the cash drawer is wired to; `null`: no drawer. */
  async cashDrawerPrinter(printerId: string | null): Promise<void> {
    await this.edit('/api/register/cash-drawer', { printer_id: printerId })
  }

  /** Opens the cash drawer now, to check it is wired right. */
  async testCashDrawer(): Promise<void> {
    await this.withSession('/api/register/cash-drawer/test', {})
  }

  /**
   * Opens this device's register with the cash base (`ShiftOpened`). The screen only allows it
   * online, like checkout, and waits for the hub: it rejects a second shift of the same register,
   * and the register is shown open only once the hub accepted it.
   */
  async openShift(base: number): Promise<string> {
    const device = this.currentDevice()
    const shiftId = newId()
    await this.recordConfirmed('ShiftOpened', shiftId, { register_id: device.deviceId, base })
    return shiftId
  }

  /**
   * This register goes on with another register's open shift (`ShiftRegisterChanged`, task 1.12):
   * the register PC was replaced or that device was withdrawn. The hub rejects it if the other
   * register is still in use.
   */
  async takeShift(shiftId: string, previousRegisterId: string): Promise<void> {
    const device = this.currentDevice()
    await this.recordConfirmed('ShiftRegisterChanged', shiftId, {
      register_id: device.deviceId,
      previous_register_id: previousRegisterId,
    })
  }

  /**
   * This device becomes the kitchen screen of those stations: the admin's session is
   * closed and the screen's remains, which does not expire from inactivity.
   */
  async convertToScreen(name: string, stationIds: string[]): Promise<void> {
    const r = await this.withSession<{
      session_id: string
      secret: string
      user: Session['user']
      permissions: string[]
    }>('/api/screens', { name, station_ids: stationIds })
    const device: Device = { ...this.currentDevice(), type: 'kds', name }
    await this.db.saveSetting(KEYS.device, device)
    const session: Session = {
      sessionId: r.session_id,
      secret: r.secret,
      user: r.user,
      permissions: r.permissions,
      lastUsed: Date.now(),
    }
    await this.db.saveSetting(KEYS.session, session)
    this.patch({ device, session, sessionClosedBy: null })
    await this.updateCatalog().catch(() => {})
  }

  /**
   * «Dejar de ser pantalla» from the kitchen tablet itself (closing of phase 1): whoever manages
   * the devices signs in with email and password, and the tablet becomes a register or a phone
   * again, with their session.
   */
  leaveScreen(email: string, password: string): Promise<void> {
    return this.signIn({ email, password }, '/api/screens/leave')
  }

  /** Removes a device (lost, stolen): it stops syncing and nobody can sign in on it. */
  async removeDevice(deviceId: string): Promise<void> {
    await this.withSession(`/api/devices/${encodeURIComponent(deviceId)}/revoke`, {})
  }

  // ── What the register PC put aside (closing of phase 1) ──────────────

  /** Conflicts, quarantine and what was rejected lately (`close_register_shift` or reports). */
  review(): Promise<Review> {
    return this.withSession('/api/review', {})
  }

  /** A conflict looked at: it leaves «Por revisar» (what it did stays as it was). */
  async markConflictReviewed(conflictId: string): Promise<void> {
    await this.withSession('/api/review/conflicts/reviewed', { conflict_id: conflictId })
  }

  /** An event in quarantine that moves no money, discarded (`manage_devices`). */
  async discardQuarantined(eventId: string): Promise<void> {
    await this.withSession('/api/review/quarantine/discard', { event_id: eventId })
  }

  /** Where the phones open the hub on the local network (`http://<ip>:<port>`), task 1.13. */
  async phoneAddresses(): Promise<string[]> {
    const r = await this.api<{ addresses?: unknown }>('GET', '/api/addresses')
    return Array.isArray(r.addresses) ? r.addresses.filter((a) => typeof a === 'string') : []
  }

  /** A call with the open session. If the hub says it is no longer valid, asks to sign in again. */
  /**
   * The catalog version the editor on screen loaded (task 1.11b): the next save sends it, and a
   * record someone else saved after it is a conflict («Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.»).
   * Used once: after a save the screen reloads and arms it again; a save without one is not
   * checked, so a screen never conflicts with its own previous save. A save that fails (no
   * internet, a refusal, a conflict) gives it back: the next attempt is still checked.
   */
  private editBase: number | null = null

  private loaded(version: number | undefined) {
    this.editBase = typeof version === 'number' ? version : null
  }

  private takeBase(): { base_version?: number } {
    const base = this.editBase
    this.editBase = null
    return base === null ? {} : { base_version: base }
  }

  /** Gives back a version taken by a save that failed, unless the screen loaded again since. */
  private giveBack(base: { base_version?: number }, error: unknown) {
    if (base.base_version !== undefined && this.editBase === null) this.editBase = base.base_version
    if (error instanceof ApiError && error.code === 'conflict')
      for (const listener of this.conflictListeners) listener()
  }

  private readonly conflictListeners = new Set<() => void>()

  /**
   * Someone else saved first (task 1.11b): the settings screen on view reads again, so what is
   * shown and the version it saves with are the new ones. Returns how to stop listening.
   */
  onConflict(listener: () => void): () => void {
    this.conflictListeners.add(listener)
    return () => this.conflictListeners.delete(listener)
  }

  /** A save from an editor: with the version it loaded (see `editBase`). */
  private async edit<T>(route: string, body: object): Promise<T> {
    const base = this.takeBase()
    try {
      return await this.withSession<T>(route, { ...body, ...base })
    } catch (e) {
      this.giveBack(base, e)
      throw e
    }
  }

  private async withSession<T>(
    route: string,
    body: object,
    { touch = true }: { touch?: boolean } = {},
  ): Promise<T> {
    // A read that runs by itself (the wait for a remote authorization) is not someone's tap.
    if (touch) this.markUsed()
    const session = this.status.session
    if (!session) throw new Error('Sin sesión: vuelve a entrar')
    try {
      return await this.api<T>('POST', route, {
        body: { session_id: session.sessionId, secret: session.secret, ...body },
        token: this.currentDevice().token,
      })
    } catch (e) {
      if (e instanceof ApiError && e.code === 'invalid_session') await this.exit()
      if (e instanceof ApiError && e.code === 'must_change_password') await this.passwordRequired()
      throw e
    }
  }

  /** Fetches the menu again; if it fails, the saved one stays (it is retried on reconnect). */
  private fetchCatalogIfSession() {
    if (this.status.session) this.updateCatalog().catch(notifyFailure)
  }

  /** If the idle time passed, the session is closed: the next tap asks for the PIN. */
  expireSessionIfDue(now = Date.now()) {
    const { session, catalog, device } = this.status
    // A kitchen screen always stays open: nobody signs in to it with dirty hands. A tab waiting
    // for another one does not close the session someone is using there.
    if (!session || device?.type === 'kds' || this.status.otherTab) return
    const minutes = catalog?.restaurant.sessionIdleMin ?? DEFAULT_MINUTES
    if (now - session.lastUsed >= minutes * 60_000) this.exit('inactivity').catch(notifyFailure)
  }

  /** Marks use (every tap that does something): postpones the inactivity close. */
  markUsed(now = Date.now()) {
    const { session } = this.status
    if (!session || this.status.otherTab) return
    this.expireSessionIfDue(now)
    // Every tap counts, but there is no need to write to IndexedDB with each one.
    if (!this.status.session || now - session.lastUsed < 15_000) return
    const refreshed = { ...session, lastUsed: now }
    this.status = { ...this.status, session: refreshed }
    this.db.saveSetting(KEYS.session, refreshed).catch(notifyFailure)
  }

  // ── Sync ─────────────────────────────────────────────────────────────

  /** Stops the client and waits for what it was saving: nothing of it writes after this. */
  private async stopSync() {
    this.connectionManager?.stop()
    this.connectionManager = null
    const client = this.client
    this.client = null
    this.channel = null
    // A page or an event half processed must not write its cursor after this one.
    client?.onDisconnect()
    await client?.ready()
  }

  private async connect(device: Device) {
    this.connectionManager?.stop()
    // Client and manager are assigned before the first `await`: another call arriving meanwhile
    // stops this manager instead of leaving a second orphan WebSocket.
    const client = new SyncClient({
      store: this.store,
      token: device.token,
      versionApp: VERSION_APP,
      send: (m) => this.channel?.send(m),
      onChange: () => void this.onDataChange().catch(notifyFailure),
      onHubError: (code, message) => {
        if (code === 'invalid_token' || code === 'outdated_app') connectionManager.stop()
        this.patch({ hubError: { code, message } })
      },
      onFailure: (error) => console.error('Sync:', error),
      // The hub confirmed one of ours without applying it: the notice shows at once.
      onUnapplied: (local) => void this.noticeUnapplied(local).catch(notifyFailure),
      onRejected: () => void this.freeUnusedTables().catch(notifyFailure),
    })
    const connectionManager = new ConnectionManager({
      open: this.open,
      onConnect: (channel) => {
        this.channel = channel
        void client.onConnect()
        // It may have changed while there was no connection.
        this.fetchCatalogIfSession()
        // Closed from the panel, or blocked, while this device was offline (task 1.11d).
        this.checkSessionIfAny()
        // And the other way around: what was closed here offline is closed in the hub now.
        void this.closePending().catch(notifyFailure)
        void this.freeUnusedTables().catch(notifyFailure)
      },
      onDisconnect: () => {
        this.channel = null
        client.onDisconnect()
      },
      onMessage: (m) => {
        if (m.type === 'catalog' && m.version !== this.status.catalog?.version) {
          this.fetchCatalogIfSession()
          // Staff and roles change the catalog's version: the permissions may have changed.
          this.checkSessionIfAny()
        }
        if (m.type === 'printers') this.patch({ printers: m.printers })
        if (m.type === 'sessions_closed') this.sessionsClosed(m.session_ids)
        if (m.type === 'remote_authorization') for (const l of this.remoteListeners) l(m.id)
        if (m.type === 'cloud') {
          this.cloudNotices += 1
          this.patch({ cloud: m.cloud })
          this.cloudChanged(m.cloud)
        }
        void client.receive(m)
      },
      onStateChange: (connection) => this.patch({ connection }),
    })
    this.client = client
    this.connectionManager = connectionManager
    await client.begin()
    if (this.connectionManager !== connectionManager) return
    await this.restoreUnappliedNotices(client)
    if (this.connectionManager !== connectionManager) return
    if (!this.status.simulatingOffline) connectionManager.begin()
    await this.onDataChange()
  }

  private async onDataChange() {
    const pendingList = (await this.client?.pendingList()) ?? 0
    // Only with notices on screen: a confirmation without the mark may have taken one back.
    if (this.status.unappliedNotices.length > 0)
      this.pruneUnappliedNotices((await this.client?.locals()) ?? [])
    this.patch({ pendingList, changes: this.status.changes + 1 })
  }

  // ── Unapplied events (task 1.7b) ─────────────────────────────────────

  /** The notice of an own event the hub did not apply, if it deserves one and is not shown yet. */
  private async noticeUnapplied(local: LocalEvent) {
    const { event } = local
    const shown = () => this.status.unappliedNotices.some((n) => n.eventId === event.id)
    if (!local.own || !event.unapplied || !needsNotice(event)) return
    if (this.unappliedSeen.has(event.id) || shown()) return
    const text = await this.unappliedTextOf(local)
    if (this.unappliedSeen.has(event.id) || shown()) return
    const notice = { eventId: event.id, text, userId: event.user_id }
    this.patch({ unappliedNotices: [...this.status.unappliedNotices, notice] })
  }

  /**
   * Notices whose event the hub no longer has as unapplied go away (a hub restored from a backup
   * judges again, and its confirmation comes without the mark): nothing is left to do about them.
   */
  private pruneUnappliedNotices(locals: readonly LocalEvent[]) {
    const notices = this.status.unappliedNotices
    if (notices.length === 0) return
    const byId = new Map(locals.map((l) => [l.event.id, l]))
    // Waiting for the hub again (resent after a restore) it keeps its notice until judged anew.
    const judgedApplied = (id: string) => {
      const l = byId.get(id)
      return !l || (l.status !== 'pending' && !(l.status === 'confirmed' && l.event.unapplied))
    }
    const kept = notices.filter((n) => !judgedApplied(n.eventId))
    if (kept.length !== notices.length) this.patch({ unappliedNotices: kept })
  }

  /**
   * On opening the app: the notices nobody acknowledged come back, from the own events the hub
   * confirmed as unapplied. Acknowledged ids whose event is no longer here are forgotten.
   */
  private async restoreUnappliedNotices(client: SyncClient) {
    const locals = await client.locals()
    const here = new Set(locals.map((l) => l.event.id))
    const kept = [...this.unappliedSeen].filter((id) => here.has(id))
    if (kept.length !== this.unappliedSeen.size) {
      this.unappliedSeen = new Set(kept)
      await this.db.saveSetting(KEYS.unappliedSeen, kept)
    }
    this.pruneUnappliedNotices(locals)
    for (const l of locals) if (l.status === 'confirmed') await this.noticeUnapplied(l)
  }

  private async unappliedTextOf(local: LocalEvent): Promise<string> {
    const { event } = local
    const order =
      event.aggregate_type === 'order'
        ? ((await this.client?.order(event.aggregate_id)) ?? null)
        : null
    return unappliedText(event, { catalog: this.status.catalog, order, conflict: local.conflict })
  }

  /** «Entendido»: the notice goes away and does not come back, not even on restart. */
  async acknowledgeUnapplied(eventId: string) {
    this.unappliedSeen.add(eventId)
    this.patch({
      unappliedNotices: this.status.unappliedNotices.filter((n) => n.eventId !== eventId),
    })
    await this.db.saveSetting(KEYS.unappliedSeen, [...this.unappliedSeen])
  }

  /** For the demo: cuts the connection to the hub as if the Wi-Fi dropped, and restores it. */
  simulateOffline(without: boolean) {
    this.patch({ simulatingOffline: without })
    if (without) this.connectionManager?.stop()
    else this.connectionManager?.begin()
  }

  changeVisibility(visible: boolean) {
    this.connectionManager?.changeVisibility(visible)
    if (visible) this.expireSessionIfDue()
  }

  /**
   * The hub time according to this device (ms): kitchen times are measured against the time the
   * hub received the ticket, and a tablet with its clock ahead must not see everything in amber.
   */
  hubNow(now = Date.now()): number {
    return this.client ? Date.parse(this.client.hubEstimatedTime(now)) : now
  }

  /** The sync client (to read local orders and events). */
  get sync(): SyncClient | null {
    return this.client
  }

  /**
   * Creates an order event with its full envelope, signs it with the session secret and
   * saves it (persist before showing). It is sent only when there is a connection.
   */
  async record<T extends OrderEventType>(
    type: T,
    orderId: string,
    data: Extract<NewEvent, { type: T }>['data'],
    options: EventOptions = {},
  ): Promise<NewEvent> {
    const event = await this.newEvent(type, orderId, data as never, options)
    // With a supervisor's PIN (ADR-008): the hub gives a single-use approval for this
    // exact event (its fingerprint), and the event carries it. It needs a connection: without one,
    // it fails here.
    if (options.authorizes) {
      const { authorization_id } = await this.withSession<{ authorization_id: string }>(
        '/api/authorizations',
        {
          pin: options.authorizes.pin,
          action: options.authorizes.permission,
          aggregate_id: orderId,
          event_id: event.id,
          fingerprint: authorizableFingerprint(event),
        },
      )
      event.authorization_id = authorization_id
    }
    return this.signAndSave(event)
  }

  /** The event with its full envelope, not signed yet. */
  private async newEvent<T extends OrderEventType>(
    type: T,
    orderId: string,
    data: Extract<NewEvent, { type: T }>['data'],
    options: EventOptions,
  ): Promise<NewEvent> {
    const now = Date.now()
    // Use first: if the session just expired, nothing is signed with it.
    this.markUsed(now)
    const client = this.client
    const { session, device } = this.status
    if (!client || !session || !device) throw new Error('Sin sesión: escribe tu PIN')
    return {
      id: newId(),
      type,
      schema_version: 1,
      aggregate_type: aggregateOf(type),
      aggregate_id: orderId,
      related: options.related ?? [],
      data,
      session_id: session.sessionId,
      user_id: session.user.id,
      device_id: device.deviceId,
      authorization_id: null,
      reason: options.reason ?? null,
      device_time: new Date(now).toISOString(),
      hub_estimated_time: client.hubEstimatedTime(now),
      base_sequence: await client.known(),
    } as NewEvent
  }

  /** Signs with the session that made the event and saves it (persist before showing). */
  private async signAndSave(event: NewEvent): Promise<NewEvent> {
    const [signed] = await this.signAndSaveAll([event])
    return signed as NewEvent
  }

  /** The same for several that only make sense together: all are saved at once or none is. */
  private async signAndSaveAll(events: readonly NewEvent[]): Promise<NewEvent[]> {
    const client = this.client
    const session = this.status.session
    if (!client || !session || events.some((e) => e.session_id !== session.sessionId))
      throw new Error('Tu sesión se cerró: vuelve a entrar y hazlo de nuevo')
    const signed = events.map(
      (event) => ({ ...event, signature: signEvent(event, session.secret) }) as NewEvent,
    )
    const r = await client.recordAll(signed)
    if (!r.ok) throw new Error(`Evento inválido: ${r.errors.join('; ')}`)
    // So the pending counter already counts it on return.
    await this.onDataChange()
    return signed
  }

  // ── Remote authorization (task 1.11d, ADR-020) ───────────────────────

  /**
   * Where a supervisor's PIN is asked, asks instead whoever has «Autorizar a distancia» on the
   * panel. The event is built now and kept as is: the approval is for exactly this. It needs the
   * hub, and the hub needs the cloud: otherwise it fails saying to ask for the PIN.
   */
  async requestRemoteAuthorization<T extends OrderEventType>(
    type: T,
    orderId: string,
    data: Extract<NewEvent, { type: T }>['data'],
    options: EventOptions = {},
  ): Promise<RemoteAuthorization> {
    const event = await this.newEvent(type, orderId, data as never, options)
    // The hub takes the action, the fingerprint and what the panel shows from the event and its
    // own order: the device does not describe it.
    const state = await this.withSession<RemoteState>('/api/authorizations/remote', { event })
    this.remoteEvents.set(state.id, event)
    return this.remoteOf(state)
  }

  /** How a request is going (the hub also says it over the WebSocket: `onRemoteAuthorization`). */
  async remoteAuthorization(id: string): Promise<RemoteAuthorization> {
    return this.remoteOf(
      await this.withSession<RemoteState>(
        '/api/authorizations/remote/state',
        { id },
        { touch: false },
      ),
    )
  }

  /** The waiter no longer waits: an answer after this does nothing. */
  async cancelRemoteAuthorization(id: string): Promise<RemoteAuthorization> {
    const state = await this.withSession<RemoteState>('/api/authorizations/remote/cancel', { id })
    if (state.status !== 'approved') this.remoteEvents.delete(id)
    return this.remoteOf(state)
  }

  /**
   * Approved: the event goes with the approval, signed and saved like any other, and this waits
   * for the hub's verdict (it is online: it just brought the answer). Only an accepted event is
   * «done»: one the hub rejects (the order changed meanwhile, so the approval no longer counts)
   * fails saying to ask again, instead of showing as voided or canceled.
   */
  async recordRemotelyAuthorized(
    id: string,
    authorizationId: string,
    waitMs = 10_000,
  ): Promise<NewEvent> {
    const event = this.remoteEvents.get(id)
    if (!event) throw new Error('Esa autorización ya no está en este equipo: pídela de nuevo')
    const saved = await this.signAndSave({ ...event, authorization_id: authorizationId })
    this.remoteEvents.delete(id)
    const limit = Date.now() + waitMs
    for (;;) {
      const local = (await this.client?.locals())?.find((l) => l.event.id === saved.id)
      if (local?.status === 'confirmed') {
        if (local.event.unapplied && needsNotice(local.event)) {
          await this.noticeUnapplied(local)
          throw new UnappliedError(await this.unappliedTextOf(local))
        }
        return saved
      }
      if (local?.status === 'rejected' || local?.status === 'quarantine')
        throw new RemoteRejectedError(local.status === 'rejected' ? local.reason : 'quarantine')
      if (Date.now() > limit)
        throw new NotConfirmedError(
          'La caja no confirmó a tiempo: quedó pendiente. Revisa el pedido en un momento antes de pedirla otra vez.',
        )
      await new Promise((r) => setTimeout(r, 150))
    }
  }

  /** Hears the hub's notice that a request changed. */
  onRemoteAuthorization(listener: (id: string) => void): () => void {
    this.remoteListeners.add(listener)
    return () => this.remoteListeners.delete(listener)
  }

  private remoteOf(s: RemoteState): RemoteAuthorization {
    // The countdown in this device's clock: the hub's expiry minus the known difference.
    const hubNow = this.client ? Date.parse(this.client.hubEstimatedTime(Date.now())) : Date.now()
    return {
      id: s.id,
      status: s.status,
      expiresAtMs: Date.now() + (Date.parse(s.expires_at) - hubNow),
      authorizationId: s.authorization_id,
      decidedBy: s.decided_by,
      reason: s.reason,
    }
  }

  /** Asks the hub whether the saved session is still open; closed, out with the notice. */
  private sessionChecks = 0

  private checkSessionIfAny() {
    const session = this.status.session
    const device = this.status.device
    if (!session || !device) return
    // Two checks in a row (two role changes): only the last one's answer counts.
    const asked = ++this.sessionChecks
    this.api<{ permissions?: unknown } | undefined>('POST', '/api/sessions/check', {
      body: { session_id: session.sessionId, secret: session.secret },
      token: device.token,
    })
      .then(async (r) => {
        // The role's permissions now (closing of phase 1): changed while this person works, the
        // buttons follow without signing in again. A hub from before this says nothing.
        const permissions = r?.permissions
        if (!Array.isArray(permissions) || !permissions.every((p) => typeof p === 'string')) return
        const now = this.status.session
        if (asked !== this.sessionChecks || now?.sessionId !== session.sessionId) return
        if (samePermissions(now.permissions, permissions)) return
        await this.updateSession(
          { permissions: permissions as Session['permissions'] },
          session.sessionId,
        )
      })
      .catch((e) => {
        if (e instanceof ApiError && e.code === 'invalid_session')
          this.sessionsClosed([session.sessionId])
      })
  }

  /** Sessions closed from the panel (or by a block): if this one is among them, out now. */
  private sessionsClosed(ids: readonly string[]) {
    const session = this.status.session
    if (!session || !ids.includes(session.sessionId)) return
    this.temporary = null
    this.remoteEvents.clear()
    this.patch({ session: null, sessionClosedBy: 'remote' })
    this.db.deleteSetting(KEYS.session).catch(notifyFailure)
  }

  /**
   * Like `record`, but waits for the hub to accept it: for money (charging, closing the table)
   * saving it here is not enough, because a payment the hub rejects disappears from the check. If
   * the hub rejects it, it fails with the reason in words; if it saves it without applying it (the
   * order was already closed, task 1.7b), it fails with `UnappliedError` and what to do; if it sets
   * it aside for review, with `SetAsideError`; if it does not answer in time, it fails saying it
   * stayed pending (do not charge again).
   */
  async recordConfirmed<T extends OrderEventType>(
    type: T,
    aggregateId: string,
    data: Extract<NewEvent, { type: T }>['data'],
    options: EventOptions = {},
    waitMs = 10_000,
  ): Promise<NewEvent> {
    const event = await this.record(type, aggregateId, data as never, options)
    return this.untilConfirmed(event, waitMs)
  }

  /**
   * Removes a discount and gives the one that replaces it. Both are saved at once and go out in
   * order, so whatever the hub takes to answer the order never ends up with both. Says how each one
   * went, with the errors of `recordConfirmed`; `later` keeps waiting (half an hour) for the
   * answers that did not come in time.
   */
  async replaceDiscount(
    orderId: string,
    removed: { discountId: string; reason: string },
    given: { data: Extract<NewEvent, { type: 'DiscountApplied' }>['data']; reason: string },
    waitMs = 10_000,
  ): Promise<{
    removed: PromiseSettledResult<NewEvent>
    given: PromiseSettledResult<NewEvent>
    later: () => Promise<{
      removed: PromiseSettledResult<NewEvent>
      given: PromiseSettledResult<NewEvent>
    }>
  }> {
    const events = await this.signAndSaveAll([
      await this.newEvent(
        'DiscountRemoved',
        orderId,
        { discount_id: removed.discountId },
        { reason: removed.reason },
      ),
      await this.newEvent('DiscountApplied', orderId, given.data, { reason: given.reason }),
    ])
    const answers = async (ms: number, everyMs?: number) => {
      const [first, second] = await Promise.allSettled(
        events.map((e) => this.untilConfirmed(e, ms, everyMs)),
      )
      return {
        removed: first as PromiseSettledResult<NewEvent>,
        given: second as PromiseSettledResult<NewEvent>,
      }
    }
    return { ...(await answers(waitMs)), later: () => answers(30 * 60_000, 2_000) }
  }

  /**
   * The hub took the original discount away and refused the new one (another device changed the order
   * in between, and the amounts were no longer those of its rule): it is given once more on the order
   * as it is now. Refused again, it comes back as a fixed value, for what it took off.
   */
  async giveDiscountAgain(
    orderId: string,
    d: OrderDiscount,
    mode?: RoundingMode,
    waitMs = 10_000,
  ): Promise<{ amount: number; fixed: boolean }> {
    const amount = discountAmount(d)
    const give = async (spec: DiscountSpec) => {
      const order = await this.sync?.order(orderId)
      if (!order) throw new Error('El pedido ya no está en este equipo')
      const r = discountData(withoutDiscount(order, d.id), spec, newId(), mode)
      if (!r.ok) throw new Error(r.reason)
      const reason = d.reason ?? 'Reaplicado sobre todo'
      await this.recordConfirmed('DiscountApplied', orderId, r.data, { reason }, waitMs)
      return r.data.amounts.reduce((a, m) => a + m.amount, 0)
    }
    if (d.rule === 'percent')
      try {
        return {
          amount: await give({ scope: 'order', rule: 'percent', points: d.value }),
          fixed: false,
        }
      } catch (e) {
        // No answer in time: it is saved and may still go in. Another one would leave it twice.
        if (e instanceof NotConfirmedError || e instanceof SetAsideError) throw e
      }
    return { amount: await give({ scope: 'order', rule: 'value', pesos: amount }), fixed: true }
  }

  /** One at a time: each pass looks at everything the hub refused. */
  private freeing: Promise<void> = Promise.resolve()

  /**
   * Moving products to a free table opens its order first. If the hub then refuses the move (at once,
   * or when the network is back), that order has nothing and would keep the table: it is canceled.
   */
  private freeUnusedTables(): Promise<void> {
    const pass = this.freeing.then(async () => {
      if (!this.status.session) return
      const locals = (await this.sync?.locals()) ?? []
      const opened = new Set(
        locals
          .filter((l) => l.own && l.event.type === 'OrderOpened')
          .map((l) => l.event.aggregate_id),
      )
      const targets = new Set(
        locals.flatMap((l) =>
          l.own && l.status === 'rejected' && l.event.type === 'ItemsMoved'
            ? [l.event.data.target_order_id]
            : [],
        ),
      )
      for (const id of targets) {
        if (!opened.has(id)) continue
        const order = await this.sync?.order(id)
        if (order?.status !== 'open' || Object.keys(order.items).length > 0) continue
        // Products still on their way there: it is not empty for long.
        if (locals.some((l) => l.status === 'pending' && ordersOf(l.event).includes(id))) continue
        await this.record('OrderCanceled', id, {}, { reason: 'No se pudieron mover los productos' })
      }
    })
    this.freeing = pass.catch(() => {})
    return pass
  }

  /**
   * Saves the event a remote authorization approved and waits for the hub's verdict, as
   * `recordConfirmed` does: money is shown as done only once the hub took it (the order may have
   * changed since the request, and then the hub refuses it).
   */
  async recordRemotelyAuthorizedConfirmed(
    id: string,
    authorizationId: string,
    waitMs = 10_000,
  ): Promise<NewEvent> {
    return this.untilConfirmed(await this.recordRemotelyAuthorized(id, authorizationId), waitMs)
  }

  private async untilConfirmed(event: NewEvent, waitMs: number, everyMs = 150): Promise<NewEvent> {
    const limit = Date.now() + waitMs
    for (;;) {
      const local = await this.client?.local(event.id)
      if (local?.status === 'confirmed') {
        if (local.event.unapplied && needsNotice(local.event)) {
          // The notice stays on screen even if the sync callback has not shown it yet.
          await this.noticeUnapplied(local)
          throw new UnappliedError(await this.unappliedTextOf(local))
        }
        return event
      }
      if (local?.status === 'rejected') throw new RejectedError(local.reason)
      if (local?.status === 'quarantine') throw new SetAsideError(isOrderMoney(event.type))
      if (Date.now() > limit)
        throw new NotConfirmedError(
          'La caja no confirmó a tiempo. Quedó pendiente: revisa la cuenta en un momento antes de cobrar otra vez.',
        )
      await new Promise((r) => setTimeout(r, everyMs))
    }
  }

  /** What goes over HTTP to the hub; with the simulated outage nothing goes out, as if offline. */
  private api<T>(...args: Parameters<typeof makeCall>): Promise<T> {
    if (this.status.simulatingOffline) return Promise.reject(new ApiError('offline', NO_HUB))
    return makeCall<T>(...args)
  }

  private currentDevice(): Device {
    if (!this.status.device)
      throw new Error('Este equipo todavía no ha entrado: escribe tu PIN o tu contraseña')
    return this.status.device
  }
}

/**
 * `recordConfirmed` fails with this when the hub did not answer in time: the event stays saved
 * here and goes out by itself when the hub answers.
 */
export class NotConfirmedError extends Error {
  override readonly name = 'NotConfirmedError'
}

/**
 * `recordConfirmed` fails with this when the hub set the event aside for review (quarantine): it is
 * not applied. A payment, a void or a refund may still be recorded later from that review, so it is
 * not to be done again; anything else can only be discarded there, and is done again.
 */
export class SetAsideError extends Error {
  override readonly name = 'SetAsideError'
  constructor(money: boolean) {
    super(
      money
        ? 'La caja lo apartó para revisar: no entró a la cuenta. No lo repitas: en la cuenta se registra o se descarta.'
        : 'La caja lo apartó para revisar y no lo aplicó. Sal, vuelve a entrar y hazlo otra vez.',
    )
  }
}

/** The hub said no for good (an answer that did not come, or could not be read, is not that). */
export const isRefusal = (e: unknown) =>
  e instanceof RejectedError || e instanceof UnappliedError || e instanceof SetAsideError

/** Why the hub rejected a money event, phrased for the register. */
/** `recordConfirmed` fails with this when the hub rejected the event: `reason` is its code. */
/** The hub did not take an event approved from the panel: a new authorization is needed. */
export class RemoteRejectedError extends Error {
  override readonly name = 'RemoteRejectedError'
  readonly reason: string | undefined
  constructor(reason: string | undefined) {
    super(
      reason === 'invalid_authorization' || reason === 'quarantine'
        ? 'La caja no lo aceptó: el pedido cambió mientras esperabas. Pide la autorización de nuevo.'
        : `${reasonInWords(reason)} Pide la autorización de nuevo si todavía hace falta.`,
    )
    this.reason = reason
  }
}

export class RejectedError extends Error {
  override readonly name = 'RejectedError'
  readonly reason: string | undefined
  constructor(reason: string | undefined) {
    super(reasonInWords(reason))
    this.reason = reason
  }
}

/** Why the hub did not take an event, in words (also for the review screen). */
export function reasonInWords(reason: string | undefined): string {
  const texts: Record<string, string> = {
    money_held:
      'Esa cuenta tiene un pago apartado para revisar: hay que registrarlo o descartarlo primero, en la caja.',
    no_shift: 'La caja no tiene turno abierto: ábrela en «Caja».',
    other_register_shift: 'Ese turno es de otra caja: cobra desde la caja donde se abrió.',
    shift_already_open: 'Esta caja ya tiene un turno abierto.',
    register_in_use:
      'Esa caja sigue funcionando: cobra y cierra el turno allá, o retírala primero en Personal y roles → Equipos.',
    rounding_mismatch: 'Cambió la regla del redondeo del efectivo: vuelve a abrir el cobro.',
    invalid_adjustment: 'La cuenta cambió mientras cobrabas: vuelve a abrir el cobro.',
    method_not_enabled: 'Ese medio de pago no está habilitado en «Caja y pagos».',
    unknown_card_terminal: 'Ese datáfono ya no está: elige otro.',
    payment_exceeds_balance: 'El pago supera lo que falta: alguien más ya cobró una parte.',
    pending_balance: 'Todavía queda saldo: alguien agregó algo mientras cobrabas.',
    no_permission: 'No tienes permiso para hacerlo.',
    register_only: 'Esto solo se hace desde un equipo de caja.',
    order_closed: 'El pedido ya estaba cerrado.',
    table_locked: 'Esa mesa es de otro mesero: pídele a caja que te la pase.',
    table_occupied: 'Esa mesa ya tiene otro pedido.',
    negative_balance:
      'En la mesa quedaría menos de lo que ya se pagó: cobra o anula el abono primero.',
    unknown_table: 'Esa mesa ya no está en el plano.',
    table_archived: 'Esa mesa ya no está en el plano.',
    // Joining two checks (owner, 10-nov-2026): what the reducer may still refuse at the hub.
    has_payments: 'Ese pedido ya tiene pagos: primero hay que anularlos en caja.',
    has_discounts: 'Tiene descuentos: primero hay que quitarlos en caja.',
    order_split: 'La cuenta está dividida: primero deshaz la división.',
    unsent_changes: 'Hubo otro cambio sin enviar en esa mesa: vuelve a intentarlo.',
    nothing_to_send: 'Otro equipo ya envió esos cambios a cocina.',
    mismatched_copy: 'El pedido cambió mientras tanto: vuelve a intentarlo.',
    total_exceeds: 'La cuenta pasaría del tope permitido.',
    cash_count_not_found: 'La caja no tiene ese conteo: vuelve a contar.',
    counted_mismatch: 'Lo contado no coincide con el conteo guardado: vuelve a contar.',
    expected_mismatch:
      'La caja registró algo que este equipo aún no tenía: espera un momento y vuelve a contar.',
    missing_justification:
      'Falta explicar por qué no cuadra la caja o qué pasó con los movimientos no aplicados.',
    cash_count_not_latest: 'La caja se cierra con el último conteo: vuelve a contar.',
    stale_cash_count: 'Hubo pagos o movimientos después del conteo: vuelve a contar.',
    movement_not_found: 'Ese movimiento no está en este turno: recarga la caja.',
    movement_already_voided: 'Ese movimiento ya estaba anulado.',
    movement_already_exists: 'Ese movimiento ya estaba registrado.',
    tip_pool_exceeded: 'Es más de lo que hay en el fondo de propinas.',
    tip_days_exceeded: 'Es más de lo que falta pagar de los días elegidos: elige más días.',
    discount_mismatch:
      'La cuenta cambió mientras se daba el descuento: ciérrala, ábrela y dalo otra vez.',
    other_methods_mismatch:
      'Los demás medios no coinciden con lo que registró la caja: recarga la app (puede estar desactualizada) y vuelve a contar.',
    // A copy settled at the register close or in «Para revisar», sent again by its device.
    payment_already_exists: 'Ese pago ya estaba registrado.',
    payment_already_voided: 'Ese pago ya estaba anulado.',
    refund_already_exists: 'Esa devolución ya estaba registrada.',
    recorded_at_close: 'Ya lo registraron en la caja al cerrarla: cuenta una sola vez.',
    discarded: 'Lo descartaron al revisarlo: no se aplicará.',
  }
  // `hasOwn`: a reason such as «constructor» is not one of these texts.
  return (
    (reason && Object.hasOwn(texts, reason) ? texts[reason] : undefined) ??
    `La caja no lo aceptó (${reason ?? 'sin motivo'}).`
  )
}
