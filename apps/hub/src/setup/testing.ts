import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handle } from '@pos/cloud/api'
import { ADMIN, type World } from '@pos/cloud/testing'
import { type NewEvent, otherMethodsReconciliation } from '@pos/core'
import { applyMigrations, type SqliteDatabase } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import { type Connection, HubSync } from '@pos/sync'
import { SqliteStore } from '@pos/sync/sqlite'
import { Attempts } from '../access/attempts'
import { item, setupHub } from '../access/hub-setup'
import { AccessService } from '../access/service'
import { CloudConnection } from '../cloud/connection'
import { readSnapshots } from '../cloud/snapshots'
import { SetupCloud } from './install'
import { createSetupServer } from './server'

// Utilities for the tests of installing a register PC from the cloud (task 1.12): an internet that
// can be cut on a given request, a register PC with a rich history (open orders from days ago, a
// shift open since the day before yesterday, merged tables, moved items), and an empty PC serving
// the installation screen. Tests only.

export const URL_CLOUD = 'https://cloud.faro.test'
export const HOUR = 3_600_000
export const DAY = 24 * HOUR

export interface Call {
  /** 1-based, since the network was created or last reset. */
  n: number
  method: string
  route: string
}
/** `cut`: the request never reaches the cloud. `lost_answer`: the cloud does it, the answer is lost. */
export type Fault = 'cut' | 'lost_answer'

/** The internet between a PC and the real cloud API: it can be cut, and it keeps what was asked. */
export class Net {
  up = true
  calls: Call[] = []
  private readonly world: World
  private readonly rules: { match: (c: Call) => boolean; fault: Fault; left: number }[] = []

  constructor(world: World) {
    this.world = world
  }

  /** Cuts the nth next call (1-based). */
  failNth(n: number, fault: Fault = 'cut') {
    const from = this.calls.length
    this.rules.push({ match: (c) => c.n === from + n, fault, left: 1 })
  }

  /** Cuts the next `times` calls that match. */
  failWhen(match: (c: Call) => boolean, fault: Fault = 'cut', times = 1) {
    this.rules.push({ match, fault, left: times })
  }

  reset() {
    this.calls = []
    this.rules.length = 0
    this.up = true
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const call: Call = {
      n: this.calls.length + 1,
      method: init?.method ?? 'GET',
      route: `${url.pathname}${url.search}`,
    }
    this.calls.push(call)
    if (!this.up) throw new TypeError('fetch failed')
    const rule = this.rules.find((r) => r.left > 0 && r.match(call))
    if (rule) rule.left -= 1
    if (rule?.fault === 'cut') throw new TypeError('fetch failed')
    const response = await handle(new Request(url, init), {
      sql: this.world.sql,
      adminToken: ADMIN,
      clock: () => this.world.clock.now,
    })
    if (rule?.fault === 'lost_answer') throw new TypeError('fetch failed')
    return response
  }

  cloud(timeoutMs?: number) {
    return new SetupCloud({ url: URL_CLOUD, fetch: this.fetch, timeoutMs })
  }
}

export async function admin(world: World, route: string, body: unknown) {
  const r = await world.request('POST', route, body, ADMIN)
  return { status: r.status, body: (await r.json()) as Record<string, unknown> }
}

export const PASSWORD = 'clave-del-dueno-2026'

/** An account of the restaurant with its password already changed (ready to install). */
export async function ownerOf(world: World, restaurantId: string, email: string) {
  const created = await admin(world, '/v1/admin/accounts', {
    email,
    name: 'Dueño',
    restaurant_id: restaurantId,
  })
  if (created.body.temporary_password) {
    const first = await world.request('POST', '/v1/accounts/sign-in', {
      email,
      password: created.body.temporary_password,
    })
    const { ticket } = (await first.json()) as { ticket: string }
    const second = await world.request('POST', '/v1/accounts/password', {
      ticket,
      password: PASSWORD,
    })
    if (second.status !== 200) throw new Error('could not set the password')
  }
  return { email, password: PASSWORD }
}

/** A fresh sign-in straight on the API: the ticket of that account. */
export async function ticketOf(world: World, email: string, password = PASSWORD) {
  const r = await world.request('POST', '/v1/accounts/sign-in', { email, password })
  if (r.status !== 200) throw new Error(`sign-in ${r.status}`)
  return (await r.json()) as {
    ticket: string
    restaurants: { id: string; locations: { id: string }[] }[]
  }
}

const folders: string[] = []
export function cleanFolders() {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
}
export const folder = (prefix = 'hub-setup-') => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

/** An empty PC serving the installation screen, as the Windows service starts it. */
export function newPc(
  net: Net,
  options: {
    dbFile?: string
    dir?: string
    clock?: () => Date
    isLocal?: (ip: string) => boolean
  } = {},
) {
  const db = openDatabase(options.dbFile ?? ':memory:')
  applyMigrations(db)
  const dir = options.dir ?? folder()
  let installed = 0
  const app = createSetupServer({
    db,
    dataDir: dir,
    cloud: net.cloud(),
    instance: 'new-pc',
    clock: options.clock,
    probe: async () => false,
    isLocal: options.isLocal,
    onInstalled: () => {
      installed += 1
    },
  })
  const call = async (method: 'GET' | 'POST', route: string, body?: unknown, ip = '127.0.0.1') => {
    const r = await app.inject({
      method,
      url: route,
      payload: body as object | undefined,
      remoteAddress: ip,
    })
    return { status: r.statusCode, body: r.json() as Record<string, unknown> }
  }
  const post = (route: string, body: unknown = {}, ip = '127.0.0.1') =>
    call('POST', `/api/setup/${route}`, body, ip)
  const state = () => call('GET', '/api/setup')
  return { db, dir, app, post, state, call, installed: () => installed }
}
export type NewPc = ReturnType<typeof newPc>

export const count = (db: SqliteDatabase, table: string) =>
  Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n ?? 0)

/** Every table that an installation fills: all empty while nothing is installed. */
export const INSTALLED_TABLES = [
  'restaurants',
  'locations',
  'users',
  'roles',
  'role_permissions',
  'user_credentials',
  'products',
  'dining_tables',
  'events',
  'event_aggregates',
  'counters',
  'hub_settings',
] as const

export const nothingInstalled = (db: SqliteDatabase) =>
  Object.fromEntries(INSTALLED_TABLES.map((t) => [t, count(db, t)]))

// ── The register PC with a history ─────────────────────────────────────────────────────────────

type Session = Parameters<ReturnType<typeof setupHub>['event']>[1]

export interface RichOptions {
  /** Extra dishes on today's order: with more than a page of events to download. */
  extraItems?: number
  /** An order opened and closed ten days before everything else (the first sequences, not downloaded). */
  ancientOrder?: boolean
  /** A last event on a day long gone (not downloaded): the new hub still goes on after it. */
  lateOldEvent?: boolean
  /**
   * Ten days before everything else, a shift that charged $9.000 and $6.000 of tips on two days,
   * paid $4.000 of the first one out and closed: the tip pool the new PC must bring ($11.000).
   */
  ancientTips?: boolean
}

/**
 * The location's current register PC, connected to the cloud, with:
 *   - day 0 (the day before yesterday): a shift opened, table 1 merged with table 2 (order A), items
 *     moved from A to B (table 3), order C paid in full and closed, a partial payment on A;
 *   - day 1: order D still open;
 *   - day 2 (today, 10:00): order E, with its first ticket sent.
 * Its clock is the cloud's (`NOW`) when it finishes.
 */
export async function richOldPc(world: World, net: Net, options: RichOptions = {}) {
  const m = setupHub()
  const dir = folder('hub-old-')
  const store = new SqliteStore(m.db, m.restaurantId)
  const register = m.pair('register')
  let cashier = m.signIn(register.connection, 'cashier')
  const sent: NewEvent[] = []

  const sendMany = (
    batch: { type: string; order: string; data: unknown; extras?: object }[],
    who: { connection: Connection; session: Session } = {
      connection: register.connection,
      session: cashier,
    },
  ) => {
    const base = store.maxSequence()
    const events = batch.map((e) =>
      m.event(who.connection, who.session, e.type, e.data, {
        aggregate_id: e.order,
        base_sequence: base,
        ...(e.extras ?? {}),
      } as never),
    )
    const { results } = m.hub.receiveBatch(who.connection, events)
    results.forEach((r, i) => {
      if (r.status !== 'confirmed')
        throw new Error(`${batch[i]?.type} was not confirmed: ${JSON.stringify(r)}`)
    })
    sent.push(...events)
    return events
  }
  const send = (type: string, order: string, data: unknown, extras?: object) =>
    sendMany([{ type, order, data, extras }])[0] as NewEvent

  const ids = {
    shift: '',
    A: '',
    B: '',
    C: '',
    D: '',
    E: '',
    tables: [] as string[],
    register: register.connection.deviceId,
  }
  const newOrderId = () => m.event(register.connection, cashier, 'OrderOpened', {}).id
  const ulids = () =>
    Array.from({ length: 6 }, () => newOrderId()) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ]
  ;[ids.shift, ids.A, ids.B, ids.C, ids.D, ids.E] = ulids()
  const [t1, t2, t3, t4] = ulids()
  ids.tables = [t1, t2, t3, t4]
  const open = (order: string, table: string | null) =>
    send('OrderOpened', order, { channel: 'dine_in', table_id: table, guests: 2 })
  const station = ulids()[0] as string
  const dish = (order: string, price = 32_000, quantity = 1) => {
    const it = { ...item(), unit_price: price, quantity }
    send('ItemAdded', order, it)
    return it
  }
  const sendTicket = (order: string, items: { item_id: string }[]) =>
    send('ItemsSent', order, {
      tickets: [
        {
          ticket_id: newOrderId(),
          station_id: station,
          item_ids: items.map((i) => i.item_id),
        },
      ],
    })
  const copy = (i: ReturnType<typeof item>) => {
    const { catalog_version: _v, price_channel_id: _c, ...rest } = i
    return rest
  }
  const pay = (order: string, amount: number) =>
    send('PaymentRecorded', order, {
      payment_id: newOrderId(),
      check_id: null,
      register_shift_id: ids.shift,
      method: 'nequi',
      amount,
      tip: 0,
      tendered: null,
      change: null,
      rounding_adjustment: 0,
      rounding: null,
      cardTerminal: null,
      charge_reference: null,
    })

  let ancientOrder: string | null = null
  if (options.ancientOrder) {
    m.advance(-10 * DAY)
    cashier = m.signIn(register.connection, 'cashier')
    ancientOrder = newOrderId()
    open(ancientOrder, null)
    send('OrderClosed', ancientOrder, {})
    m.advance(10 * DAY)
    cashier = m.signIn(register.connection, 'cashier')
  }

  if (options.ancientTips) {
    m.advance(-10 * DAY)
    cashier = m.signIn(register.connection, 'cashier')
    const shift = newOrderId()
    send(
      'ShiftOpened',
      shift,
      { register_id: ids.register, base: 50_000 },
      { aggregate_type: 'register_shift' },
    )
    const tipped = (tip: number) => {
      const order = newOrderId()
      open(order, null)
      dish(order, 20_000)
      send('PaymentRecorded', order, {
        payment_id: newOrderId(),
        check_id: null,
        register_shift_id: shift,
        method: 'nequi',
        amount: 20_000,
        tip,
        tendered: null,
        change: null,
        rounding_adjustment: 0,
        rounding: null,
        cardTerminal: null,
        charge_reference: null,
      })
      send('OrderClosed', order, {})
    }
    tipped(9_000)
    const firstDay = String(store.eventsSince(0, 100_000).at(-1)?.business_day)
    m.advance(DAY)
    cashier = m.signIn(register.connection, 'cashier')
    tipped(6_000)
    send(
      'CashMovementRecorded',
      shift,
      {
        movement_id: newOrderId(),
        type: 'tip_payout',
        amount: 4_000,
        description: 'Pago de propinas',
        to_whom: 'Equipo',
        days: [firstDay],
      },
      { aggregate_type: 'register_shift' },
    )
    const cashCount = newOrderId()
    send(
      'CashCountRecorded',
      shift,
      {
        cash_count_id: cashCount,
        tally: [{ value: 1_000, quantity: 46 }],
        counted_cash: 46_000,
        others: [{ method: 'nequi', custom_method_id: null, reported: 55_000 }],
      },
      { aggregate_type: 'register_shift' },
    )
    const reconciliation = m.hub.reconciliation(shift)
    const tally = reconciliation?.cashCounts.find((c) => c.id === cashCount)
    if (!reconciliation || !tally) throw new Error('no count')
    send(
      'ShiftClosed',
      shift,
      {
        cash_count_id: cashCount,
        expected_cash: 46_000,
        counted_cash: 46_000,
        variance: 0,
        justification: null,
        other_methods: otherMethodsReconciliation(reconciliation, tally).map((o) => ({
          method: o.method,
          custom_method_id: o.customMethodId,
          expected: o.expected,
          reported: o.reported,
          variance: o.variance,
        })),
      },
      { aggregate_type: 'register_shift' },
    )
    m.advance(9 * DAY)
    cashier = m.signIn(register.connection, 'cashier')
  }

  // Day 0: the day before yesterday, 15:00 in Bogotá.
  send(
    'ShiftOpened',
    ids.shift,
    { register_id: ids.register, base: 100_000 },
    { aggregate_type: 'register_shift' },
  )
  open(ids.A, t1)
  send('TablesMerged', ids.A, { table_ids: [t2] })
  const a1 = dish(ids.A)
  const a2 = dish(ids.A, 18_000, 2)
  sendTicket(ids.A, [a1, a2])
  open(ids.B, t3)
  const b1 = dish(ids.B, 25_000)
  sendTicket(ids.B, [b1])
  send(
    'ItemsMoved',
    ids.A,
    {
      target_order_id: ids.B,
      items: [{ item: copy(a2), status: 'sent', voided_quantity: 0, added_by: cashier.user.id }],
    },
    { related: [ids.B] },
  )
  open(ids.C, t4)
  const c1 = dish(ids.C, 20_000)
  sendTicket(ids.C, [c1])
  pay(ids.C, 20_000)
  send('OrderClosed', ids.C, {})
  pay(ids.A, 10_000)

  // Day 1.
  m.advance(DAY)
  open(ids.D, null)
  const d1 = dish(ids.D, 15_000)
  sendTicket(ids.D, [d1])

  // Day 2: today, 10:00 in Bogotá (15:00 UTC).
  m.advance(DAY - 5 * HOUR)
  open(ids.E, null)
  const e1 = dish(ids.E, 12_000)
  sendTicket(ids.E, [e1])
  const extra = options.extraItems ?? 0
  for (let done = 0; done < extra; done += 50) {
    sendMany(
      Array.from({ length: Math.min(50, extra - done) }, () => ({
        type: 'ItemAdded',
        order: ids.E,
        data: { ...item(), unit_price: 1_000 },
      })),
    )
  }

  let lateOrder: string | null = null
  if (options.lateOldEvent) {
    // A device that was offline sends something from six days ago: it gets the last sequence but
    // belongs to a day nobody downloads (and its order is closed).
    // (Its session is from that day: signing in again, as at the start of a shift.)
    m.advance(-6 * DAY)
    cashier = m.signIn(register.connection, 'cashier')
    lateOrder = newOrderId()
    open(lateOrder, null)
    send('OrderClosed', lateOrder, {})
    m.advance(6 * DAY)
    cashier = m.signIn(register.connection, 'cashier')
  }

  const connection = new CloudConnection({
    db: m.db,
    restaurantId: m.restaurantId,
    dataDir: dir,
    instance: 'old-pc',
    url: URL_CLOUD,
    fetch: net.fetch,
    clock: () => world.clock.now,
    snapshots: () => readSnapshots(m.db, m.restaurantId),
    // Since 1.11b the location's data reaches the cloud this way (the copy merges into records).
    records: {},
  })
  await world.cloud.createRestaurant({ id: m.restaurantId, name: 'La Spritzzería' })
  const code = await world.cloud.createCode(m.restaurantId)
  if (!code) throw new Error('no code')
  const registered = await connection.register(code.code)
  if (!registered.ok) throw new Error(`register: ${registered.message}`)
  const settle = async () => {
    connection.uploader.wake()
    connection.checkSnapshots()
    await new Promise((r) => setTimeout(r, 0))
    await connection.idle()
  }
  await settle()
  return {
    m,
    dir,
    store,
    ids,
    sent,
    register,
    get cashier() {
      return cashier
    },
    connection,
    settle,
    send,
    sendMany,
    open,
    dish,
    sendTicket,
    lateOrder,
    ancientOrder,
  }
}
export type RichOldPc = Awaited<ReturnType<typeof richOldPc>>

/** The sync hub of a PC that was just installed, as the service starts it (with the old PC's clock). */
export function hubOn(db: SqliteDatabase, restaurantId: string, old: RichOldPc) {
  const access = new AccessService({
    db,
    restaurantId,
    key: Buffer.alloc(32, 9),
    clock: old.m.clock,
    attempts: new Attempts(
      () => Date.parse(old.m.clock()),
      () => {},
    ),
    passwordCost: 1,
  })
  const internalErrors: unknown[] = []
  const store = new SqliteStore(db, restaurantId)
  const hub = new HubSync(store, {
    restaurantId,
    timeZone: 'America/Bogota',
    businessDayStart: '06:00',
    instance: 'new-pc',
    clock: old.m.clock,
    access,
    onInternalError: (error) => internalErrors.push(error),
  })
  /** A register of the new PC with the cashier signed in (the same password as on the old one). */
  const register = () => {
    // The cashier signs in from a browser of the new PC: the hub registers it as a register.
    const session = access.signIn(
      { email: 'carlos@spritz.test', password: 'clave-de-carlos' },
      null,
      '10.0.0.9',
    )
    if (!session.ok || !session.device) throw new Error(session.ok ? 'no device' : session.message)
    const connection = access.authenticate(session.device.token) as Connection
    return { connection, session, token: session.device.token }
  }
  return { access, store, hub, register, internalErrors }
}

/** The ids of every event of the cloud's download, in order. */
export const eventIds = (db: SqliteDatabase, restaurantId: string) =>
  new SqliteStore(db, restaurantId).eventsSince(0, 100_000).map((e) => e.id)
