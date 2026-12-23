import type {
  Alert,
  OrderState,
  Report,
  RoundingMode,
  ShiftReconciliation,
  StockMovementData,
} from '@pos/core'
import type { Catalog } from '@pos/sync'
import type { CheckoutRules } from '../floor/checks'
import type { PeriodReport, ReportClose } from '../floor/engine'
import type { Period } from '../floor/periods'

// Calls from the owner's panel to the cloud (docs/PANEL.md, task 1.11c). The session travels in an
// HttpOnly cookie that this code never sees: every call goes with `credentials: 'same-origin'`.

/** A restaurant the Faro account can open in the panel (ADR-019). */
export interface PanelRestaurant {
  id: string
  name: string
  slug: string | null
}

/** Who signed in and to which restaurant (`Me` in docs/PANEL.md). */
export interface Me {
  user: { id: string; name: string; permissions: string[] }
  /**
   * The Faro account it signed in with (ADR-019): its email and the restaurants it can open. Null
   * (or missing, from a cloud before ADR-019) with a username from before.
   */
  account?: { email: string; restaurants: PanelRestaurant[] } | null
  restaurant: {
    id: string
    name: string
    slug: string
    /** The restaurant's time zone (the cloud says America/Bogota while it does not know it). */
    time_zone: string
    /** The checkout rules of the menu: they name the restaurant's own payment methods. */
    payment_methods: CheckoutRules | null
  }
}

/**
 * The rules the reports use: the payment methods, with the time zone the cloud says. Without the
 * menu's rules there are none, and the screens use their defaults.
 */
export const rulesOf = (me: Me): CheckoutRules | null =>
  me.restaurant.payment_methods
    ? { ...me.restaurant.payment_methods, timeZone: me.restaurant.time_zone }
    : null

/** The day's dashboard (`GET /v1/panel/summary`). */
export interface Summary {
  server_now: string
  /** Today's business day (YYYY-MM-DD). */
  today: string
  /** Today up to now. */
  report: Report
  last_week: {
    /** The same weekday a week ago. */
    day: string
    /** That day up to the same time as now. */
    report_until_now: Report
    /** That whole day. */
    report_full: Report
  }
  /** Names by id. */
  users: Record<string, string>
  local: {
    /** When the hub last asked the cloud (every 30 s while it is up to date). */
    last_seen_at: string | null
    /** The time of the latest event the cloud received. */
    last_event_at: string | null
    /** Changes the hub has that the cloud has not received yet; null if it is not known. */
    pending: number | null
  }
  /** «Mesas abiertas»: what is open right now (task 1.11c-2). */
  open?: {
    /** Open orders that count (not one emptied by moving everything to another table). */
    orders: number
    /** Tables they occupy, merged ones too. */
    tables: number
    guests: number
    /** Net of those orders, without tips. */
    total: number
  }
  /** How many alerts today has (task 1.11c-2). */
  alerts?: number
  /** «Cajas abiertas» (task 1.11c-3): the registers open right now and the cash they should have. */
  registers?: {
    open: { opened_by: string; opened_at: string; expected_cash: number }[]
    expected_cash: number
  }
}

/** The floor plan the cloud sends (from the hub's catalog). */
export type FloorPlan = Pick<Catalog, 'zones' | 'tables' | 'elements' | 'stations'>

/** A kitchen card as the cloud sends it: its order travels in `orders`. */
export interface LiveTicket {
  key: string
  ticket_id: string
  order_id: string
  station_id: string
  number: number | null
  sent_at: string
  item_ids: string[]
  /** Everything still pending is ready to take to the table. */
  ready: boolean
}

/** The floor and the kitchen right now (`GET /v1/panel/floor`, task 1.11c-2). */
export interface LiveFloor {
  server_now: string
  today: string
  /** The latest receipt time among the events behind the answer. */
  as_of: string | null
  local: Summary['local']
  /** The version of the plan; it travels again only when it changes. */
  plan_version: string | null
  /** Null when the panel already has `plan_version` (or there is no catalog yet). */
  plan: FloorPlan | null
  /** Minutes since sending after which a ticket is late and very late. */
  timers: { yellow: number; red: number }
  /** The open orders. */
  orders: OrderState[]
  tickets: LiveTicket[]
  /** Names by id: waiters and whoever added each item. */
  users: Record<string, string>
}

/** A register open right now: who opened it, when, and how it goes (task 1.11c-2). */
export interface OpenRegister {
  shift_id: string
  /** The register device (the cloud does not know its name). */
  register_id: string
  opened_at: string
  opened_by: string
  /** As the hub computes it: base, charged by method, movements and the cash there should be. */
  reconciliation: ShiftReconciliation
}

/** The registers (`GET /v1/panel/register`, task 1.11c-2). */
export interface RegisterAnswer {
  server_now: string
  today: string
  as_of: string | null
  local: Summary['local']
  /** From how many pesos a variance needs a justification. */
  threshold: number
  open: OpenRegister[]
  /** Today's closes, as the reports list them. */
  closed: ReportClose[]
  users: Record<string, string>
}

/** The alerts of a day (`GET /v1/panel/alerts`, task 1.11c-2). */
export interface AlertsAnswer {
  server_now: string
  today: string
  /** The business day of the alerts. */
  day: string
  as_of: string | null
  local: Summary['local']
  threshold: number
  /** From the newest to the oldest. */
  alerts: Alert[]
  users: Record<string, string>
  /** Table names by id. */
  tables: Record<string, string>
}

/** A failed sign-in at the location's register PC, as the cloud keeps it (never what was typed). */
export interface PanelSignInFailure {
  at: string
  kind: 'pin' | 'password'
  /** Who it was for: the person's name when the register PC knew them, or what was typed as user. */
  label: string
  user_id: string | null
  device_name: string | null
  /** Whether it left them waiting a while before trying again. */
  locked: boolean
}

/** A day's failed sign-ins (`GET /v1/panel/sign-in-failures`), newest first, at most 50. */
export interface SignInFailuresAnswer {
  server_now: string
  today: string
  day: string
  failures: PanelSignInFailure[]
}

// ── Remote actions (task 1.11d, ADR-020) ──

export type CommandKind =
  | 'product_availability'
  | 'close_sessions'
  | 'block_user'
  | 'unblock_user'
  | 'authorization_decision'

/** How a command went: `sent` while the location has not answered. */
export type CommandStatus = 'sent' | 'not_delivered' | 'applied' | 'rejected' | 'expired'

export interface PanelCommand {
  id: string
  kind: CommandKind
  data: Record<string, unknown>
  requested_by: { user_id: string; name: string }
  created_at: string
  expires_at: string
  status: CommandStatus
  /** Why the location rejected it (a code). */
  reason: string | null
  /** What the location said, in words. */
  message: string | null
  finished_at: string | null
}

export type AuthorizationStatus = 'pending' | 'approved' | 'rejected' | 'canceled' | 'expired'

/** A waiter asking for a remote authorization. */
export interface PanelRequest {
  id: string
  /** The permission it needs: void_sent_item, cancel_order, apply_discount, comp, reassign_table. */
  action: string
  aggregate_id: string
  summary: {
    table: string | null
    order_number: number | null
    product: string | null
    quantity: number | null
    amount: number | null
    reason: string | null
    /** «Pasa a Luis» when passing a table. */
    detail?: string | null
  }
  requested_by: { user_id: string; name: string }
  device_name: string
  created_at: string
  expires_at: string
  status: AuthorizationStatus
  decided_by: { user_id: string; name: string } | null
  decided_at: string | null
  reason: string | null
}

/** `GET /v1/panel/actions`. */
export interface ActionsAnswer {
  server_now: string
  /** Whether the location's register PC is connected now: without it nothing can be applied. */
  hub: { connected: boolean }
  commands: PanelCommand[]
  requests: PanelRequest[]
}

/** `GET /v1/panel/menu`: the menu and what is sold out now, as `product:variant` (`product:`). */
export interface MenuAnswer {
  server_now: string
  categories: {
    id: string
    name: string
    products: {
      id: string
      name: string
      price: number
      variants: { id: string; name: string }[]
    }[]
  }[]
  sold_out: string[]
}

/** `GET /v1/panel/staff`. */
export interface StaffAnswer {
  server_now: string
  people: {
    id: string
    name: string
    role: string | null
    blocked: { at: string; by: string | null; by_name: string | null; reason: string } | null
  }[]
}

export type PanelErrorKind =
  | 'unauthorized'
  | 'rate_limited'
  | 'forbidden'
  | 'invalid'
  | 'offline'
  | 'server'
  /** The password is right but temporary: a new one goes with the sign-in (ADR-019). */
  | 'must_change'
  /** A remote action that cannot be applied now (the location offline, already decided…). */
  | 'conflict'

export class PanelError extends Error {
  readonly kind: PanelErrorKind
  readonly status: number
  /** How long to wait before trying again (429, or a failed sign-in that the cloud slows down). */
  readonly waitMs: number

  constructor(kind: PanelErrorKind, message: string, status = 0, waitMs = 0) {
    super(message)
    this.kind = kind
    this.status = status
    this.waitMs = waitMs
  }
}

export const OFFLINE = 'Sin conexión a internet. Revisa el internet de tu celular o computador.'
/** The same for any failure at sign-in: it does not tell which of the two was wrong. */
export const WRONG_CREDENTIALS = 'Revisa el correo y la contraseña'
/** The same with a username from before (restaurant, username and password). */
export const WRONG_LEGACY_CREDENTIALS = 'Revisa el restaurante, el usuario y la contraseña'
export const MUST_CHANGE = 'Tu contraseña es temporal: pon una nueva para entrar.'
/** «Cambiar contraseña» with a wrong current one: the session stays open. */
export const WRONG_CURRENT = 'La contraseña actual no es esa.'
export const WRONG_ORIGIN = 'No se pudo entrar desde esta dirección. Avisa a Faro.'
/** What there is changed since a count was typed: the count's own notice says how. */
export const COUNT_MOVED = 'Cambió lo que hay mientras contabas. Revisa y guarda otra vez.'
/** A count that would be saved without having said that some orders are still to be taken. */
export const COUNT_STUCK =
  'No se guardó: hay pedidos sin descontar. Lee el aviso y guarda otra vez.'
export const SESSION_CLOSED = 'Tu sesión se cerró. Entra de nuevo.'

const WAIT_MS = 10_000
/** A report the cloud is still adding up: each answer takes a few seconds (task 1.11c-3). */
const REPORT_WAIT_MS = 25_000
/** Between one «preparing» answer and the next question. */
export const PREPARING_GAP_MS = 300
/** At most this many «preparing» answers in a row (a whole year is about 6). */
export const MAX_PREPARING_ROUNDS = 40
/** And for at most this long: past it, the error with «Intentar de nuevo» (what is done stays saved). */
export const MAX_PREPARING_MS = 120_000
export const TAKING_LONG =
  'Este período está tardando más de lo normal. Intenta de nuevo en un momento.'

/** The wait of a 429: `wait_ms` in the body (as the hub says it) or `Retry-After` in seconds. */
export function waitOf(body: unknown, retryAfter: string | null): number {
  const fromBody = Number((body as { wait_ms?: unknown } | null)?.wait_ms)
  if (Number.isFinite(fromBody) && fromBody > 0) return fromBody
  const seconds = Number(retryAfter)
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0
}

/** «Espera 8 s» (rounded up: it never says 0 while there is still waiting). */
export const waitInWords = (ms: number) => `Espera ${Math.max(1, Math.ceil(ms / 1000))} s`

function errorOf(
  status: number,
  body: unknown,
  retryAfter: string | null,
  kind: 'sign-in' | 'legacy-sign-in' | 'check' | 'session' | 'password' | 'action',
) {
  const said = (body as { message?: unknown } | null)?.message
  const text = typeof said === 'string' && said ? said : null
  const code = (body as { error?: unknown } | null)?.error
  // «Cambiar contraseña»: a wrong current password is not a closed session.
  if (status === 401 && kind === 'password' && code === 'invalid_credentials')
    return new PanelError('invalid', WRONG_CURRENT, status)
  if (status === 401)
    // A failed sign-in may come with the wait before the next one (it grows with each failure).
    return kind === 'sign-in' || kind === 'legacy-sign-in'
      ? new PanelError(
          'unauthorized',
          kind === 'sign-in' ? WRONG_CREDENTIALS : WRONG_LEGACY_CREDENTIALS,
          status,
          waitOf(body, retryAfter),
        )
      : new PanelError('unauthorized', SESSION_CLOSED, status)
  if (status === 429) {
    const wait = waitOf(body, retryAfter)
    return new PanelError(
      'rate_limited',
      wait > 0
        ? `Demasiados intentos. ${waitInWords(wait)} y vuelve a intentar.`
        : 'Demasiados intentos. Espera un momento y vuelve a intentar.',
      status,
      wait,
    )
  }
  // A remote action (task 1.11d): the cloud's words say why (no permission for that, the location
  // without connection, a request already decided).
  if (kind === 'action' && status === 403 && code === 'no_permission' && text)
    return new PanelError('forbidden', text, status)
  if (status === 409 && code === 'stock_moved')
    return new PanelError('conflict', COUNT_MOVED, status)
  if (status === 409 && code === 'stock_stuck')
    return new PanelError('conflict', COUNT_STUCK, status)
  if (status === 409) return new PanelError('conflict', text ?? 'No se pudo aplicar ahora.', status)
  if (status === 403 && code === 'must_change_password')
    return new PanelError('must_change', MUST_CHANGE, status)
  if (status === 403)
    // A POST from an address that is not the panel's (docs/PANEL.md): not a matter of permissions.
    return code === 'invalid_origin'
      ? new PanelError('forbidden', WRONG_ORIGIN, status)
      : new PanelError(
          'forbidden',
          text && code !== 'no_permission' ? text : 'Tu rol no tiene permiso para ver esto.',
          status,
        )
  if (status === 400) return new PanelError('invalid', text ?? 'Revisa los datos.', status)
  // A photo too big, or the photos not available (task 1.11b): the cloud's words say which.
  if (kind === 'action' && (status === 413 || status === 503) && text)
    return new PanelError(status === 413 ? 'invalid' : 'server', text, status)
  return new PanelError(
    'server',
    `El servidor de Faro respondió con un error (${status}). Intenta de nuevo en un momento.`,
    status,
  )
}

/** Signing in with the Faro account (ADR-019): the restaurant is chosen after, not typed. */
export interface SignInData {
  email: string
  password: string
  /** The restaurant to open, among the account's (by default, the cloud's first). */
  restaurant_id?: string
  /** With a temporary password: the new one, set at the same time. */
  new_password?: string
}

/** Signing in with a username from before ADR-019, while the restaurant still has them. */
export interface LegacySignInData {
  /** The restaurant's slug. */
  restaurant: string
  username: string
  password: string
}

export interface PanelApi {
  signIn(data: SignInData): Promise<Me>
  /** With the restaurant, username and password of before (the transition, docs/PANEL.md). */
  signInWithUsername(data: LegacySignInData): Promise<Me>
  /**
   * «Mi cuenta → Cambiar contraseña» (only with a Faro account): the session is replaced by a new
   * one, and every other session of the account ends.
   */
  changePassword(current: string, password: string): Promise<Me>
  /** Opens another restaurant of the same account (a new session). */
  switchRestaurant(restaurantId: string): Promise<Me>
  signOut(): Promise<void>
  me(): Promise<Me>
  summary(): Promise<Summary>
  /**
   * Without dates, today's business day. A long period the cloud has not added up yet answers
   * «preparing» (202, task 1.11c-3): it asks again until it is ready, telling how far it got.
   */
  reports(
    period: Period | null,
    options?: { onProgress?: (p: { ready: number; total: number }) => void; stale?: () => boolean },
  ): Promise<PeriodReport>
  /** With the version of the plan already in hand, it does not come again. */
  floor(planVersion: string | null): Promise<LiveFloor>
  register(): Promise<RegisterAnswer>
  /** Without a day, today's. */
  alerts(day: string | null): Promise<AlertsAnswer>
  /** Only for whoever closes the register or reads the reports (403 otherwise). */
  signInFailures(): Promise<SignInFailuresAnswer>
  /** The remote actions of the location and the requests to authorize (task 1.11d). */
  actions(): Promise<ActionsAnswer>
  /** Sends a command to the location; fails with `conflict` if it has no connection. */
  command(kind: CommandKind, data: object): Promise<{ id: string; expires_at: string }>
  menu(): Promise<MenuAnswer>
  staff(): Promise<StaffAnswer>
  /** The restaurant's data, as the cloud keeps it (task 1.11b, ADR-021). */
  records(): Promise<RecordsAnswer>
  /**
   * Saves an edit; `after` is the version the screen loaded (a record saved since is a conflict:
   * «Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.»).
   */
  edit(operation: string, data: object, after?: number): Promise<EditAnswer>
  /** What the location has, what each dish takes and what it costs (task 2.1). */
  inventory(): Promise<InventoryAnswer>
  /** An ingredient's movements, newest first; `before`, the ones before that sequence. */
  /** With `id`, only the one a screen sent with it, wherever it is in the history. */
  stockMovements(
    ingredientId: string,
    before?: number,
    /** Only the one its form sent with this id. */
    id?: string,
    kind?: HistoryKind,
  ): Promise<MovementsAnswer>
  /** `after`: the stock's last movement on screen, or null if it had none. */
  /** `stuck`, in a count: how many orders that cannot be taken the screen said there were. */
  moveStock(
    movement: StockMovementData,
    after: number | null,
    stuck?: number,
  ): Promise<{ repeated: boolean }>
  /** Uploads a product's photo (a data URL); returns its file name. */
  uploadPhoto(image: string): Promise<{ photo: string }>
}

/** An exact fraction, as text: it can be larger than a JavaScript number holds. */
export interface FractionText {
  n: string
  d: string
}

/** What a warehouse has of an ingredient (docs/DINERO.md, «Inventario»). */
export interface StockBalance {
  warehouse_id: string
  ingredient_id: string
  /** Thousandths of the ingredient's unit. */
  quantity: number
  /** Hundredths of a peso. */
  value: number
  average: FractionText | null
  /** Its last movement, in the restaurant's count. */
  sequence: number
  /** The last movement that said what it costs. */
  cost_sequence: number | null
  /** The last movement that is not a sale's, or null: nobody has said yet what there is. */
  by_hand: number | null
}

/** `GET /v1/panel/inventory`: the records are the menu's and the inventory's. */
export interface InventoryAnswer {
  enabled: boolean
  version: number
  location_id: string
  rounding_mode: RoundingMode
  records: PanelRecord[]
  balances: StockBalance[]
  pending: {
    /** Orders whose ingredients are still to be taken. */
    orders: number
    /** How many of them could not be, and wait for their next try. */
    failing: number
    /** Those that failed so many times that counting does not wait for them, once it is told. */
    stuck: number
    /** When that is; null if none waits. */
    retry_at: string | null
    /** Orders that arrived with the inventory on, from before it was: they took nothing. */
    before_activation: number
    /** Some orders are still to be noted (the cloud could not): how many is not known yet. */
    missed: boolean
  }
  /** The cloud's time: the device's clock may be off. */
  server_now: string
  /** Since when there is no news of the register PC (as in «Hoy»). */
  local: Summary['local']
}

/** What part of an ingredient's history is read. */
export type HistoryKind = 'all' | 'by_hand' | 'sales' | 'returns'

export interface StockMovement {
  sequence: number
  /** The id its form gave it, or null: it did not come from the panel. */
  id: string | null
  warehouse_id: string
  type: string
  quantity: number
  value: number
  quantity_after: number
  value_after: number
  average: FractionText | null
  reason: string | null
  user: string | null
  at: string
  /** What an order's movement is of (task 2.3); null in the rest. */
  order: {
    dish: string
    units: number
    /** The table's name, or null: without a table, or one that left the floor plan. */
    table: string | null
    channel: string
    number: number | null
    /** The event that did it (`ItemVoided`…), or null if it is not known. */
    event: string | null
  } | null
  /** It fixes one recorded before something of the order arrived late. */
  correction: boolean
  /** Only among the sales: it stops being one, because it had been made and is waste. */
  to_waste: boolean
}

/** `GET /v1/panel/inventory/movements`. */
export interface MovementsAnswer {
  movements: StockMovement[]
  more: boolean
}

/** A record of the restaurant's data (`GET /v1/panel/records`). */
export interface PanelRecord {
  entity: string
  id: string
  location_id: string | null
  version: number
  content: Record<string, unknown>
}

export interface RecordsAnswer {
  version: number
  location_id: string
  records: PanelRecord[]
}

export interface EditAnswer {
  result: unknown
  version: number
  records: PanelRecord[]
}

/**
 * The panel's client. A 401 outside sign-in means the session died (it expired, it was closed or the
 * person lost the permission): `onUnauthorized` takes the panel back to «Entrar».
 */
export function panelApi({
  fetch: doFetch = (...a) => fetch(...a),
  onUnauthorized = () => {},
}: {
  fetch?: typeof fetch
  onUnauthorized?: () => void
} = {}): PanelApi {
  /** `kind` says what a 401 means: wrong credentials, no session yet, or a session that died. */
  async function call<T>(
    method: 'GET' | 'POST',
    path: string,
    {
      body,
      kind = 'session',
      empty = false,
      waitMs = WAIT_MS,
    }: {
      body?: object
      waitMs?: number
      kind?: 'sign-in' | 'legacy-sign-in' | 'check' | 'session' | 'password' | 'action'
      /** The answer is a 204 with no body (signing out). */
      empty?: boolean
    } = {},
  ): Promise<T> {
    let r: Response
    try {
      r = await doFetch(path, {
        method,
        credentials: 'same-origin',
        headers: body ? { 'content-type': 'application/json' } : {},
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(waitMs),
      })
    } catch {
      throw new PanelError('offline', OFFLINE)
    }
    if (r.status === 204 && empty) return undefined as T
    const data: unknown = await r.json().catch(() => null)
    if (!r.ok) {
      const error = errorOf(r.status, data, r.headers.get('retry-after'), kind)
      if (
        error.kind === 'unauthorized' &&
        (kind === 'session' || kind === 'password' || kind === 'action')
      )
        onUnauthorized()
      throw error
    }
    // A «good» answer that is not our JSON did not come from the cloud: a Wi-Fi captive portal
    // or a proxy answered instead. For the person, that is having no internet.
    if (data === null || typeof data !== 'object') throw new PanelError('offline', OFFLINE)
    return data as T
  }

  return {
    signIn: (data) => call<Me>('POST', '/v1/panel/sign-in', { body: data, kind: 'sign-in' }),
    signInWithUsername: (data) =>
      call<Me>('POST', '/v1/panel/sign-in', { body: data, kind: 'legacy-sign-in' }),
    changePassword: (current, password) =>
      call<Me>('POST', '/v1/panel/password', { body: { current, password }, kind: 'password' }),
    signOut: () => call<void>('POST', '/v1/panel/sign-out', { kind: 'check', empty: true }),
    switchRestaurant: (restaurantId) =>
      call<Me>('POST', '/v1/panel/restaurant', { body: { restaurant_id: restaurantId } }),
    me: () => call<Me>('GET', '/v1/panel/me', { kind: 'check' }),
    summary: () => call<Summary>('GET', '/v1/panel/summary'),
    floor: (version) =>
      call<LiveFloor>(
        'GET',
        version ? `/v1/panel/floor?${new URLSearchParams({ plan: version })}` : '/v1/panel/floor',
      ),
    register: () => call<RegisterAnswer>('GET', '/v1/panel/register'),
    alerts: (day) =>
      call<AlertsAnswer>(
        'GET',
        day ? `/v1/panel/alerts?${new URLSearchParams({ day })}` : '/v1/panel/alerts',
      ),
    signInFailures: () => call<SignInFailuresAnswer>('GET', '/v1/panel/sign-in-failures'),
    actions: () => call<ActionsAnswer>('GET', '/v1/panel/actions'),
    command: (kind, data) =>
      call<{ id: string; expires_at: string }>('POST', '/v1/panel/commands', {
        body: { kind, data },
        kind: 'action',
      }),
    menu: () => call<MenuAnswer>('GET', '/v1/panel/menu'),
    records: () => call<RecordsAnswer>('GET', '/v1/panel/records'),
    edit: (operation, data, after) =>
      call<EditAnswer>('POST', '/v1/panel/edits', {
        body: { operation, data, ...(after === undefined ? {} : { after }) },
        kind: 'action',
      }),
    inventory: () => call<InventoryAnswer>('GET', '/v1/panel/inventory'),
    stockMovements: (ingredientId, before, id, kind) =>
      call<MovementsAnswer>(
        'GET',
        `/v1/panel/inventory/movements?${new URLSearchParams({
          ingredient: ingredientId,
          ...(before === undefined ? {} : { before: String(before) }),
          ...(id === undefined ? {} : { id }),
          ...(kind === undefined || kind === 'all' ? {} : { kind }),
        })}`,
      ),
    moveStock: (movement, after, stuck) =>
      call<{ repeated: boolean }>('POST', '/v1/panel/inventory/movements', {
        body: { movement, after, stuck },
        kind: 'action',
      }),
    uploadPhoto: (image) =>
      call<{ photo: string }>('POST', '/v1/panel/photos', { body: { image }, kind: 'action' }),
    staff: () => call<StaffAnswer>('GET', '/v1/panel/staff'),
    reports: async (p, { onProgress, stale } = {}) => {
      const path = p
        ? `/v1/panel/reports?${new URLSearchParams({ from: p.from, until: p.until })}`
        : '/v1/panel/reports'
      const started = Date.now()
      for (let round = 0; round < MAX_PREPARING_ROUNDS; round++) {
        const left = MAX_PREPARING_MS - (Date.now() - started)
        if (left <= 0) break
        const answer = await call<PeriodReport | { preparing: { ready: number; total: number } }>(
          'GET',
          path,
          { waitMs: Math.min(REPORT_WAIT_MS, left) },
        )
        if (!('preparing' in answer)) return answer
        onProgress?.(answer.preparing)
        await new Promise((done) => setTimeout(done, PREPARING_GAP_MS))
        // The person asked for another period: this one stops here (its days stay saved).
        if (stale?.()) throw new PanelError('server', TAKING_LONG)
      }
      throw new PanelError('server', TAKING_LONG)
    },
  }
}
