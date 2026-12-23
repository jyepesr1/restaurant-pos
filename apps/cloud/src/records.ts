import { Buffer } from 'node:buffer'
import { randomInt, scryptSync } from 'node:crypto'
import {
  EditConflict,
  EditError,
  FIRST_WAREHOUSE,
  INVENTORY_ENTITIES,
  inventoryOperationNamed,
  isPermission,
  LOCATION_ENTITIES,
  newId,
  operationNamed,
  type Permission,
  RECORD_ENTITIES,
  type RecordEntity,
  type RecordRow,
  RecordSet,
  type RecordWrite,
  type Secrets,
  type StockFacts,
  sameContent,
  withoutSecrets,
} from '@pos/core'
import { occupiesTable } from '@pos/sync'
import { inRestaurant } from './cloud'
import { liveOrders } from './live'
import { ACTIVE_LINK, uploadMember } from './members'
import { DECOY_VERIFIER } from './password'
import { hubsOfLocation } from './reports'
import type { Sql } from './sql'

// The restaurant's data, owned by the cloud (task 1.11b, ADR-021): the menu, the configuration,
// the staff and roles, and each location's floor plan, printers and card terminals. An edit (from
// the panel, or from the register through its hub) runs the shared rules of `@pos/core` over the
// records loaded from Postgres, under a lock per restaurant: one edit at a time, each change with
// the next number of the restaurant's counter and its history. With `after` (the last version the
// editor had), a record that changed since gives `EditConflict`: «Otra persona guardó antes. Revisa
// lo que cambió y toca Guardar de nuevo.» The hubs download what changed (`pull`) and serve it to their devices offline.

export interface StoredRecord {
  entity: RecordEntity
  id: string
  location_id: string | null
  version: number
  content: RecordRow
}

/** How a change got here (`record_changes.origin`). */
export type Origin = 'panel' | 'hub' | 'copy' | 'system'

/** The PIN cost the hubs use (`PASSWORD_COST` of the hub): a PIN verifier is compared as text. */
export const PIN_COST = 15

const scryptOptions = (cost: number) => ({
  N: 2 ** cost,
  r: 8,
  p: 1,
  maxmem: Math.max(32 * 1024 * 1024, 2 * 128 * 2 ** cost * 8),
})

/** Not all the same nor consecutive (as the hub's `isTrivialPin`). */
const trivialPin = (pin: string) => {
  const d = [...pin].map(Number)
  const steps = d.slice(1).map((x, i) => x - (d[i] as number))
  return steps.every((s) => s === 0) || steps.every((s) => s === 1) || steps.every((s) => s === -1)
}

/**
 * The credentials of the cloud's edits, in the hub's formats (`apps/hub/src/access/secrets.ts`): the
 * PIN verifier is scrypt of `restaurant:PIN` with the restaurant's salt, so the hub finds it as
 * its own. scrypt at cost 15 takes some tens of milliseconds of CPU, inside the Worker's limit
 * (docs/integraciones/neon-cloudflare.md): an edit computes a few at most.
 */
export function cloudSecrets(
  restaurantId: string,
  pinSalt: string,
  cost = PIN_COST,
  passwordCost = PIN_COST,
): Secrets {
  const verifiers = new Map<string, string>()
  return {
    newPin() {
      for (;;) {
        const pin = String(randomInt(10_000)).padStart(4, '0')
        if (!trivialPin(pin)) return pin
      }
    },
    pinVerifier(pin) {
      let v = verifiers.get(pin)
      if (v === undefined) {
        const key = scryptSync(
          `${restaurantId}:${pin}`,
          Buffer.from(pinSalt, 'base64url'),
          32,
          scryptOptions(cost),
        )
        v = ['scrypt', cost, 8, 1, pinSalt, key.toString('base64url')].join('$')
        verifiers.set(pin, v)
      }
      return v
    },
    passwordHash(password) {
      const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(16)))
      const key = scryptSync(password.normalize('NFC'), salt, 32, scryptOptions(passwordCost))
      return [
        'scrypt',
        passwordCost,
        8,
        1,
        salt.toString('base64url'),
        key.toString('base64url'),
      ].join('$')
    },
  }
}

const newPinSalt = () =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url')

/**
 * The records of the restaurant: all, or those of one location (with the restaurant's). By
 * default, only what the hubs also have: whoever wants the inventory asks for it.
 */
export async function readRecords(
  tx: Sql,
  restaurantId: string,
  locationId: string | null,
  entities: readonly RecordEntity[] = RECORD_ENTITIES,
): Promise<StoredRecord[]> {
  const rows = await tx.query<{
    entity: RecordEntity
    id: string
    location_id: string | null
    version: string
    content: RecordRow
  }>(
    `SELECT entity, id, location_id, version::text, content FROM records
     WHERE restaurant_id = $1 AND ($2::text IS NULL OR location_id IS NULL OR location_id = $2)
       AND entity = ANY($3::text[])
     ORDER BY records.version`,
    [restaurantId, locationId, entities],
  )
  return rows.map((r) => ({ ...r, version: Number(r.version) }))
}

/** The records as the editing rules see them: each row with its id and its version. */
/**
 * The records as a register PC takes them: a linked email's credential carries its Faro
 * account's verifier (the hub's database needs one, and it is what the members bring, ADR-019).
 * Inside the restaurant's transaction.
 */
export async function forHubs(
  tx: Sql,
  restaurantId: string,
  records: readonly StoredRecord[],
): Promise<StoredRecord[]> {
  const linked = records.filter(
    (r) =>
      r.entity === 'user_credentials' && r.content.email !== null && r.content.email !== undefined,
  )
  if (linked.length === 0) return [...records]
  const rows = await tx.query<{
    user_id: string
    email: string
    password_hash: string
    must_change_password: boolean
    at: unknown
  }>(
    // The same people the members list gives (ADR-019): someone archived or moved to PIN does not
    // get their account's verifier, even if the link was not revoked.
    `SELECT ar.user_id, a.email, a.password_hash, a.must_change_password,
            a.password_changed_at AS at
     FROM account_restaurants ar JOIN accounts a ON a.id = ar.account_id
     WHERE ar.restaurant_id = $1 AND ${ACTIVE_LINK} AND ar.user_id = ANY($2::text[])`,
    [restaurantId, linked.map((r) => r.id)],
  )
  const byUser = new Map(rows.map((r) => [r.user_id, r]))
  return records.map((r) => {
    if (r.entity !== 'user_credentials' || !r.content.email || r.content.password_hash) return r
    const account = byUser.get(r.id)
    if (!account || account.email !== r.content.email)
      // Someone no longer in the restaurant with that account (archived, the email went to someone
      // else): the PC's database needs a verifier with the email, and this one matches no password.
      return {
        ...r,
        content: {
          ...r.content,
          password_hash: DECOY_VERIFIER,
          password_changed_at: null,
          must_change_password: 0,
        },
      }
    const at = account.at instanceof Date ? account.at.toISOString() : String(account.at ?? '')
    return {
      ...r,
      content: {
        ...r.content,
        password_hash: account.password_hash,
        password_changed_at: at || null,
        // A temporary password still to change: the PC asks for it with the verifier itself.
        must_change_password: account.must_change_password ? 1 : 0,
      },
    }
  })
}

export function setOf(restaurantId: string, records: readonly StoredRecord[]): RecordSet {
  const set = new RecordSet()
  for (const r of records)
    set.load(r.entity, {
      ...r.content,
      id: r.id,
      ...(r.entity === 'user_credentials'
        ? { user_id: r.id }
        : { restaurant_id: restaurantId, version: r.version }),
    })
  return set
}

/** The restaurant's counter: the last version given. */
export async function counterOf(tx: Sql, restaurantId: string): Promise<number> {
  const [row] = await tx.query<{ version: string }>(
    'SELECT version::text FROM record_counters WHERE restaurant_id = $1',
    [restaurantId],
  )
  return Number(row?.version ?? 0)
}

/** Takes the restaurant's counter for this transaction: edits of one restaurant go one at a time. */
export async function lockCounter(tx: Sql, restaurantId: string): Promise<number> {
  await tx.query(
    'INSERT INTO record_counters (restaurant_id) VALUES ($1) ON CONFLICT (restaurant_id) DO NOTHING',
    [restaurantId],
  )
  const [row] = await tx.query<{ version: string }>(
    'SELECT version::text FROM record_counters WHERE restaurant_id = $1 FOR UPDATE',
    [restaurantId],
  )
  return Number(row?.version ?? 0)
}

/** A record to save, with what it had before (its history). */
export interface RecordChange {
  entity: RecordEntity
  id: string
  locationId: string | null
  content: RecordRow
  before: RecordRow | null
  userId: string | null
  origin: Origin
  hubId: string | null
  now: string
}

/** The id is a record of another location: whoever edits from here never saw it. */
const elsewhere = () => new EditError('Eso es de otra sede: cierra y vuelve a abrir esta pantalla')

/** Records per statement: a whole menu goes in a few trips to the database. */
export const SAVE_BATCH = 500

/**
 * Saves records with the next versions, in order, and their history. In batches: one trip per
 * record made a location's copy (hundreds of them) take longer than the register PC waits, and the
 * cut-off request undid everything. Returns the last version (the counter's if there is nothing).
 * A record never changes location: one that exists in another is refused, and nothing is saved.
 */
export async function saveRecords(
  tx: Sql,
  restaurantId: string,
  changes: readonly RecordChange[],
): Promise<number> {
  if (changes.length === 0) return counterOf(tx, restaurantId)
  const [counter] = await tx.query<{ version: string }>(
    `UPDATE record_counters SET version = version + $2::bigint WHERE restaurant_id = $1
     RETURNING version::text`,
    [restaurantId, changes.length],
  )
  const last = Number(counter?.version)
  const first = last - changes.length + 1
  for (let from = 0; from < changes.length; from += SAVE_BATCH) {
    const rows = changes.slice(from, from + SAVE_BATCH).map((r, i) => ({
      version: first + from + i,
      entity: r.entity,
      id: r.id,
      location_id: r.locationId,
      before: r.before,
      content: r.content,
      user_id: r.userId,
      origin: r.origin,
      hub_id: r.hubId,
      now: r.now,
    }))
    // One statement cannot update a row twice: of a repeated record, the last one stays.
    const latest = [...new Map(rows.map((r) => [`${r.entity}:${r.id}`, r])).values()]
    const saved = await tx.query(
      `INSERT INTO records (restaurant_id, entity, id, location_id, version, content, updated_at)
       SELECT $1, r.entity, r.id, r.location_id, r.version, r.content, r.now
       FROM jsonb_to_recordset($2::jsonb) AS r (entity text, id text, location_id text,
         version bigint, content jsonb, now timestamptz)
       ON CONFLICT (restaurant_id, entity, id) DO UPDATE
         SET version = EXCLUDED.version, content = EXCLUDED.content, updated_at = EXCLUDED.updated_at
         WHERE records.location_id IS NOT DISTINCT FROM EXCLUDED.location_id
       RETURNING id`,
      [restaurantId, JSON.stringify(latest)],
    )
    if (saved.length < latest.length) throw elsewhere()
    await tx.query(
      `INSERT INTO record_changes (restaurant_id, version, entity, id, location_id, before, after,
                                   user_id, origin, hub_id, done_at)
       SELECT $1, r.version, r.entity, r.id, r.location_id, r.before, r.content, r.user_id,
              r.origin, r.hub_id, r.now
       FROM jsonb_to_recordset($2::jsonb) AS r (version bigint, entity text, id text,
         location_id text, before jsonb, content jsonb, user_id text, origin text, hub_id text,
         now timestamptz)`,
      [restaurantId, JSON.stringify(rows)],
    )
  }
  return last
}

/** The permissions of a person of the restaurant, from its records (none if archived). */
export function permissionsIn(set: RecordSet, userId: string): Set<Permission> {
  const user = set.get('users', userId)
  if (user?.active !== 1) return new Set()
  const role = set.get('roles', String(user.role_id))
  if (role?.active !== 1) return new Set()
  return new Set(
    set
      .active('role_permissions')
      .filter((p) => p.role_id === role.id)
      .map((p) => String(p.permission))
      .filter(isPermission),
  )
}

/**
 * Whether a person may manage the inventory, from the restaurant's records. Their hub says the
 * rest of what they may do in the panel (`restaurant_members`), but one from before phase 2 does
 * not know this permission and never reports it.
 */
export async function managesInventory(
  tx: Sql,
  restaurantId: string,
  userId: string,
): Promise<boolean> {
  const rows = await tx.query(
    `SELECT 1 FROM records u
     JOIN records r ON r.restaurant_id = u.restaurant_id AND r.entity = 'roles'
       AND r.id = u.content->>'role_id' AND r.content->>'active' = '1'
     JOIN records p ON p.restaurant_id = u.restaurant_id AND p.entity = 'role_permissions'
       AND p.content->>'role_id' = r.id AND p.content->>'permission' = 'manage_inventory'
       AND p.content->>'active' = '1'
     WHERE u.restaurant_id = $1 AND u.entity = 'users' AND u.id = $2 AND u.content->>'active' = '1'`,
    [restaurantId, userId],
  )
  return rows.length > 0
}

/** The tables with an open order at the location (an occupied table is not archived). */
async function occupiedTables(tx: Sql, restaurantId: string, locationId: string) {
  const hubIds = await hubsOfLocation(tx, restaurantId, locationId)
  const live = await liveOrders(tx, { restaurantId, hubIds }, '2000-01-01')
  const tables = new Set<string>()
  // The hub's rule: an order emptied by a move, or with everything voided, frees its tables.
  for (const o of live.orders) {
    if (!occupiesTable(o.status)) continue
    if (o.status.tableId) tables.add(o.status.tableId)
    for (const t of o.status.mergedTables) tables.add(t)
  }
  return tables
}

/** Whether an edit archives a table: only then are the open orders read. */
const archivesTable = (name: string, data: unknown) =>
  name === 'catalog.changes' &&
  Array.isArray((data as { changes?: unknown } | null)?.changes) &&
  (data as { changes: { entity?: unknown; data?: { active?: unknown } }[] }).changes.some(
    (c) => c.entity === 'dining_tables' && (c.data?.active === 0 || c.data?.active === false),
  )

export type EditAnswer =
  | { ok: true; result: unknown; version: number; records: StoredRecord[] }
  | { ok: false; status: 400 | 403 | 404; code: string; message: string }
  | { ok: false; status: 409; code: 'conflict'; message: string; records: StoredRecord[] }

export interface EditRequest {
  restaurantId: string
  locationId: string
  operation: string
  data: unknown
  userId: string
  origin: 'panel' | 'hub'
  hubId: string | null
  /** The last version the editor had: a record changed after it is a conflict. */
  after?: number
  /**
   * Records a hub already has at a version newer than `after` (what its own saves brought back
   * before its download caught up): those versions are not a conflict for it.
   */
  known?: Readonly<Record<string, number>>
}

/** A new email's Faro account in an edit: linked, or left to confirm with its temporary verifier. */
type Link = { status: 'linked' | 'needs_confirmation'; verifier: string }

/** Everything an inventory edit reads: its own records, and the menu, the stations and the staff. */
const WITH_INVENTORY: readonly RecordEntity[] = [...RECORD_ENTITIES, ...INVENTORY_ENTITIES]

/**
 * Refuses to create a record with an id the restaurant already has: the edit only read its own
 * location's records, so another one's looks new to the rules.
 */
async function requireNewIds(tx: Sql, restaurantId: string, writes: readonly RecordWrite[]) {
  // A person's credentials have the person's id.
  const ids = writes.filter((w) => w.created && w.entity !== 'user_credentials').map((w) => w.id)
  if (ids.length === 0) return
  const taken = await tx.query(
    `SELECT 1 FROM records WHERE restaurant_id = $1 AND entity = ANY($2::text[]) AND id = ANY($3::text[])
     LIMIT 1`,
    [restaurantId, WITH_INVENTORY.filter((e) => e !== 'user_credentials'), ids],
  )
  if (taken.length > 0) throw elsewhere()
}

/**
 * Gives «Bodega principal» to every active location that has no warehouse, if the inventory is on:
 * when it is turned on, and when a new location's data arrives. Inside the caller's transaction,
 * which has the restaurant's lock. Returns how many it created.
 */
export async function ensureWarehouses(
  tx: Sql,
  restaurantId: string,
  now: string,
  by: { userId: string | null; origin: Origin } = { userId: null, origin: 'system' },
): Promise<number> {
  const rows = await tx.query<{ id: string }>(
    `SELECT l.id FROM records l
     WHERE l.restaurant_id = $1 AND l.entity = 'locations' AND l.content->>'active' = '1'
       AND EXISTS (SELECT 1 FROM records s WHERE s.restaurant_id = $1
         AND s.entity = 'inventory_settings' AND s.content->>'enabled' = '1')
       AND NOT EXISTS (SELECT 1 FROM records w WHERE w.restaurant_id = $1
         AND w.entity = 'warehouses' AND w.location_id = l.id AND w.content->>'active' = '1')
     ORDER BY l.id`,
    [restaurantId],
  )
  if (rows.length === 0) return 0
  await saveRecords(
    tx,
    restaurantId,
    rows.map((l) => ({
      entity: 'warehouses',
      id: newId(),
      locationId: l.id,
      content: {
        name: FIRST_WAREHOUSE,
        active: 1,
        created_at: now,
        updated_at: now,
        user_id: by.userId,
        device_id: null,
      },
      before: null,
      userId: by.userId,
      origin: by.origin,
      hubId: null,
      now,
    })),
  )
  return rows.length
}

/** The ingredients that an inventory edit, alone or among several, measures in another unit. */
function unitChanges(set: RecordSet, data: unknown): string[] {
  const { changes } = (data ?? {}) as { changes?: { data: unknown }[] }
  return (changes ? changes.map((c) => c.data) : [data]).flatMap((edited) => {
    const { id, unit } = (edited ?? {}) as { id?: unknown; unit?: unknown }
    const current = typeof id === 'string' && set.get('ingredients', id)
    return current && current.unit !== unit ? [String(id)] : []
  })
}

/** What the stock movements say, for the rules of the inventory's edits: one query for all. */
async function stockFacts(
  tx: Sql,
  restaurantId: string,
  /** The ingredients whose unit the edit changes: only for them is the recipes' history read. */
  unitChanges: readonly string[],
): Promise<StockFacts> {
  const rows = await tx.query<{ warehouse_id: string; ingredient_id: string; any: boolean }>(
    `SELECT warehouse_id, ingredient_id, quantity <> 0 AS any FROM stock_balances
     WHERE restaurant_id = $1`,
    [restaurantId],
  )
  const moved = new Set(rows.map((r) => r.ingredient_id))
  const left = new Set(rows.filter((r) => r.any).flatMap((r) => [r.warehouse_id, r.ingredient_id]))
  const used =
    unitChanges.length === 0
      ? []
      : await tx.query<{ id: string }>(
          `SELECT i.id FROM unnest($2::text[]) AS i (id)
           WHERE EXISTS (SELECT 1 FROM record_changes c WHERE c.restaurant_id = $1
             AND c.entity = 'recipes' AND strpos(c.after->>'items', i.id) > 0)`,
          [restaurantId, unitChanges],
        )
  const recipes = new Set(used.map((r) => r.id))
  return {
    hasMoved: (id) => moved.has(id),
    hasStock: (id) => left.has(id),
    wasInRecipe: (id) => recipes.has(id),
  }
}

const COMMON = ['created_at', 'updated_at', 'user_id', 'device_id'] as const

export class CloudRecords {
  private readonly sql: Sql
  private readonly clock: () => Date
  private readonly pinCost: number
  private readonly passwordCost: number

  constructor(
    sql: Sql,
    clock: () => Date = () => new Date(),
    options: { pinCost?: number; passwordCost?: number } = {},
  ) {
    this.sql = sql
    this.clock = clock
    this.pinCost = options.pinCost ?? PIN_COST
    this.passwordCost = options.passwordCost ?? PIN_COST
  }

  /**
   * Runs an edit and saves it, all or nothing. The person must be active in the restaurant and
   * their role must have the operation's permission (the same rules as at the register).
   */
  async edit(req: EditRequest): Promise<EditAnswer> {
    // The inventory is only edited from the panel: a hub neither has it nor forwards it.
    const inventory = req.origin === 'panel' ? inventoryOperationNamed(req.operation) : undefined
    const op = inventory ?? operationNamed(req.operation)
    if (!op) return { ok: false, status: 404, code: 'not_found', message: 'Esa edición no existe' }
    const parsed = op.schema.safeParse(req.data)
    if (!parsed.success)
      return {
        ok: false,
        status: 400,
        code: 'invalid_data',
        message: 'Datos con formato inesperado',
      }
    const now = this.clock().toISOString()
    try {
      return await inRestaurant(this.sql, req.restaurantId, async (tx) => {
        await lockCounter(tx, req.restaurantId)
        const stored = await readRecords(
          tx,
          req.restaurantId,
          req.locationId,
          inventory ? WITH_INVENTORY : RECORD_ENTITIES,
        )
        const byKey = new Map(stored.map((r) => [`${r.entity}:${r.id}`, r]))
        const set = setOf(req.restaurantId, stored)
        const needs = op.permission(parsed.data)
        const has = permissionsIn(set, req.userId)
        // Whoever edits the menu also changes its prices, as at the register.
        if (!has.has(needs) && !(needs === 'edit_prices' && has.has('edit_catalog')))
          return {
            ok: false,
            status: 403,
            code: 'no_permission',
            message: 'Tu rol no permite hacer este cambio',
          } as const
        if (!set.get('locations', req.locationId))
          return {
            ok: false,
            status: 404,
            code: 'not_found',
            message: 'Esa sede no existe',
          } as const
        const restaurant = set.get('restaurants', req.restaurantId)
        if (!restaurant)
          return {
            ok: false,
            status: 404,
            code: 'not_found',
            message: 'Este restaurante aún no tiene sus datos en la nube',
          } as const
        let pinSalt = typeof restaurant.pin_salt === 'string' ? restaurant.pin_salt : null
        const occupied = archivesTable(req.operation, parsed.data)
          ? await occupiedTables(tx, req.restaurantId, req.locationId)
          : new Set<string>()
        const secrets = cloudSecrets(
          req.restaurantId,
          pinSalt ?? '',
          this.pinCost,
          this.passwordCost,
        )
        const outcome = op.apply(set, parsed.data, {
          restaurantId: req.restaurantId,
          locationId: req.locationId,
          now,
          userId: req.userId,
          occupiedTable: (id) => occupied.has(id),
          ...(inventory
            ? { stock: await stockFacts(tx, req.restaurantId, unitChanges(set, parsed.data)) }
            : {}),
          secrets: {
            ...secrets,
            pinVerifier: (pin) => {
              // A restaurant whose hub never had a PIN salt gets one with its first PIN.
              if (pinSalt === null) {
                pinSalt = newPinSalt()
                set.update('restaurants', req.restaurantId, { pin_salt: pinSalt })
              }
              return cloudSecrets(req.restaurantId, pinSalt, this.pinCost).pinVerifier(pin)
            },
          },
        })
        const writes = set.writes()
        await requireNewIds(tx, req.restaurantId, writes)
        if (req.after !== undefined) {
          const stale = writes.filter((w) => {
            if (w.created) return false
            const key = `${w.entity}:${w.id}`
            const r = byKey.get(key)
            const seen = Math.max(req.after as number, req.known?.[key] ?? 0)
            return r !== undefined && r.version > seen
          })
          if (stale.length > 0)
            throw new ConflictWith(
              stale.map((w) => byKey.get(`${w.entity}:${w.id}`) as StoredRecord),
            )
        }
        // A new email: its Faro account, created or left to confirm (ADR-019), in this transaction.
        const links = new Map<string, Link>()
        for (const a of outcome.effects.accounts ?? []) {
          const answer = await uploadMember(
            tx,
            req.restaurantId,
            { user_id: a.userId, email: a.email, name: a.name, verifier: a.verifier },
            now,
          )
          links.set(a.userId, { status: answer.status, verifier: a.verifier })
        }
        const changes = writes.map((w): RecordChange => {
          const previous = byKey.get(`${w.entity}:${w.id}`)
          return {
            entity: w.entity,
            id: w.id,
            locationId: previous
              ? previous.location_id
              : LOCATION_ENTITIES.has(w.entity)
                ? req.locationId
                : null,
            content: contentAfter(w, previous, req, now, links),
            before: previous?.content ?? null,
            userId: req.userId,
            origin: req.origin,
            hubId: req.hubId,
            now,
          }
        })
        const version = await saveRecords(tx, req.restaurantId, changes)
        // Turned on, every location must have where to keep things: this one has its warehouse.
        const others =
          req.operation === 'inventory.activation'
            ? await ensureWarehouses(tx, req.restaurantId, now, req)
            : 0
        return {
          ok: true,
          result: outcome.result,
          version: version + others,
          records: changes.map((c, i) => ({
            entity: c.entity,
            id: c.id,
            location_id: c.locationId,
            version: version - changes.length + 1 + i,
            content: c.content,
          })),
        } as const
      })
    } catch (e) {
      if (e instanceof ConflictWith || e instanceof EditConflict)
        return {
          ok: false,
          status: 409,
          code: 'conflict',
          message: new EditConflict().message,
          records: e instanceof ConflictWith ? e.records : [],
        }
      if (e instanceof EditError)
        return { ok: false, status: 400, code: 'invalid_data', message: e.message }
      throw e
    }
  }

  /**
   * What a hub downloads: its location's records and the restaurant's, after `after`, in order.
   * `next` is where it goes on from (the counter, if nothing is left: the versions of other
   * locations, and those of the inventory, which no hub has, are skipped).
   */
  async pull(
    hub: { restaurantId: string; locationId: string },
    after: number,
    limit = 500,
  ): Promise<{ records: StoredRecord[]; next: number; more: boolean }> {
    return inRestaurant(
      this.sql,
      hub.restaurantId,
      async (tx) => {
        const rows = await tx.query<{
          entity: string
          id: string
          location_id: string | null
          version: string
          content: RecordRow
        }>(
          `SELECT entity, id, location_id, version::text, content FROM records
           WHERE restaurant_id = $1 AND (location_id IS NULL OR location_id = $2) AND version > $3
             AND entity = ANY($5::text[])
           ORDER BY records.version LIMIT $4`,
          [hub.restaurantId, hub.locationId, after, limit + 1, RECORD_ENTITIES],
        )
        const more = rows.length > limit
        const records = rows.slice(0, limit).map((r) => ({
          entity: r.entity as RecordEntity,
          id: r.id,
          location_id: r.location_id,
          version: Number(r.version),
          content: r.content,
        }))
        const counter = await counterOf(tx, hub.restaurantId)
        const forHub = await forHubs(tx, hub.restaurantId, records)
        const next = more
          ? (records.at(-1)?.version ?? after)
          : Math.max(after, counter, records.at(-1)?.version ?? 0)
        return { records: forHub, next, more }
      },
      { readOnly: true },
    )
  }

  /** What the panel edits: the location's records and the restaurant's, without secrets. */
  async forPanel(
    restaurantId: string,
    locationId: string,
  ): Promise<{ version: number; records: StoredRecord[] }> {
    return inRestaurant(
      this.sql,
      restaurantId,
      async (tx) => ({
        version: await counterOf(tx, restaurantId),
        records: (await readRecords(tx, restaurantId, locationId)).map(panelRecord),
      }),
      { readOnly: true },
    )
  }
}

/** A record as the panel may see it. */
export const panelRecord = (r: StoredRecord): StoredRecord => ({
  ...r,
  content: withoutSecrets(r.entity, r.content),
})

class ConflictWith extends Error {
  readonly records: StoredRecord[]
  constructor(records: StoredRecord[]) {
    super('conflict')
    this.records = records
  }
}

/** The record's content after a write of the rules, with who and when. */
function contentAfter(
  w: RecordWrite,
  previous: StoredRecord | undefined,
  req: EditRequest,
  now: string,
  links: ReadonlyMap<string, Link>,
): RecordRow {
  const base: RecordRow = { ...(previous?.content ?? {}) }
  for (const [k, v] of Object.entries(w.fields)) {
    if (k === 'id' || k === 'restaurant_id' || k === 'version') continue
    if (w.entity === 'user_credentials' && (k === 'user_id' || k === 'current')) continue
    base[k] = v
  }
  if (w.entity === 'user_credentials') {
    const link = links.get(w.id)
    if (link) base.account_link = link.status
    // A linked email's password is its account's (`accounts`), never the record's. One left to
    // confirm (the email already had an account elsewhere) keeps the temporary password's
    // verifier: with it the person signs in at the register until they confirm (ADR-019).
    if (base.email !== null && base.email !== undefined) {
      if (link?.status === 'needs_confirmation') {
        base.password_hash = link.verifier
        base.password_changed_at = now
      } else if (link || base.account_link === 'linked') {
        base.password_hash = null
        base.password_changed_at = null
      }
    }
    for (const f of [
      'must_change_password',
      'local_override',
      'local_override_kind',
      'cloud_password_at',
    ])
      delete base[f]
    return base
  }
  if (!previous) {
    base.created_at = now
    base.active = base.active ?? 1
  }
  base.updated_at = now
  base.user_id = req.userId
  base.device_id = null
  for (const f of COMMON) if (base[f] === undefined) base[f] = null
  return base
}

export { sameContent }
