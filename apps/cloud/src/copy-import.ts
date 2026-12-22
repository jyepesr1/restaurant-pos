import {
  CATALOG_ENTITIES,
  contentOf,
  DEFAULT_ROLES,
  isMenuEntity,
  LOCATION_ENTITIES,
  type MenuProblem,
  menuRecordProblem,
  menuReferences,
  newId,
  type Permission,
  RECORD_ENTITIES,
  type RecordEntity,
  type RecordRow,
  type RoleKey,
  reviewMenu,
  sameContent,
  splitConfig,
} from '@pos/core'
import { z } from 'zod'
import { type AuthenticatedHub, inRestaurant } from './cloud'
import { CopyContent } from './copies'
import {
  counterOf,
  ensureWarehouses,
  forHubs,
  lockCounter,
  type RecordChange,
  readRecords,
  type StoredRecord,
  saveRecords,
  setOf,
} from './records'
import { readSnapshot } from './snapshots'
import type { Sql } from './sql'

// A location's copy becomes records (task 1.11b, ADR-021). Migration 8 does it once with every
// copy the cloud has; afterwards, only a hub from before 1.11b (which still edits on its own and
// uploads its copy) or a hub that seeds an empty cloud sends one. A copy never undoes what was
// edited in the cloud: a record is replaced only if the copy's is newer (`updated_at`) or the
// record came from a copy too. Two locations with different menus (one menu per restaurant, owner's
// decision of 18-dic-2026): the menu ends up as the union of both, and for a record that both have,
// the one changed last wins.

const TABLES = RECORD_ENTITIES.filter((e) => e !== 'user_credentials')

/** The last origin of each record (`copy`: nobody edited it in the cloud since). */
async function lastOrigins(
  tx: Sql,
  restaurantId: string,
): Promise<Map<string, { origin: string; hubId: string | null }>> {
  const rows = await tx.query<{
    entity: string
    id: string
    origin: string
    hub_id: string | null
  }>(
    `SELECT DISTINCT ON (entity, id) entity, id, origin, hub_id FROM record_changes
     WHERE restaurant_id = $1 ORDER BY entity, id, version DESC`,
    [restaurantId],
  )
  return new Map(rows.map((r) => [`${r.entity}:${r.id}`, { origin: r.origin, hubId: r.hub_id }]))
}

const time = (v: unknown) => (typeof v === 'string' ? Date.parse(v) : Number.NaN)

/** What bringing a copy did, for the log. */
export interface CopyImport {
  /** Records that changed. */
  changed: number
  /** Records left out: the editor would refuse them, or they are another location's (the cloud keeps its own). */
  skipped: string[]
  /**
   * A price or a tax rate that another location's copy had different (two locations merged into one
   * menu): the one changed last stays, and someone checks it.
   */
  collisions: string[]
}

/** The fields of the menu that move money: two locations' copies that differ here are reported. */
const MONEY_FIELDS: Partial<Record<RecordEntity, readonly string[]>> = {
  taxes: ['type', 'rate'],
  products: ['price'],
  variants: ['price'],
  modifiers: ['extra_price'],
}

/**
 * The copy's active menu records the editor would refuse, alone or because what they point to is
 * neither in the cloud nor among the copy's good records (an option of a skipped group goes with
 * it). Archived records pass: archiving never puts anything wrong on the menu.
 */
function refusedMenuRecords(
  rows: readonly { entity: RecordEntity; id: string; content: RecordRow }[],
  existing: ReadonlyMap<string, StoredRecord>,
): Map<string, string> {
  const refused = new Map<string, string>()
  const menu = rows.filter((r) => isMenuEntity(r.entity) && r.content.active === 1)
  for (const r of menu) {
    const problem = menuRecordProblem(
      r.entity as Parameters<typeof menuRecordProblem>[0],
      r.content,
    )
    if (problem) refused.set(`${r.entity}:${r.id}`, problem)
  }
  const incoming = new Set(rows.map((r) => `${r.entity}:${r.id}`))
  const isActiveMenu = new Set(menu.map((r) => `${r.entity}:${r.id}`))
  for (let again = true; again; ) {
    again = false
    // Every row that points to something: an active menu record needs its target in the cloud or
    // good in the copy; any other row (archived, a product's stations) is left out only when what
    // it points to was refused here and the cloud does not have it (its foreign key would fail).
    for (const r of rows) {
      const key = `${r.entity}:${r.id}`
      if (refused.has(key)) continue
      for (const ref of menuReferences(r.content)) {
        const target = `${ref.entity}:${ref.id}`
        if (existing.has(target)) continue
        if (
          isActiveMenu.has(key)
            ? incoming.has(target) && !refused.has(target)
            : !refused.has(target)
        )
          continue
        refused.set(key, `${ref.field} ${ref.id} is not in the cloud nor valid in the copy`)
        again = true
        break
      }
    }
  }
  return refused
}

/**
 * Brings a location's copy into the restaurant's records, inside the caller's transaction (with
 * the restaurant's row-level security context, or as the owner in the migration). With `validate`
 * (a copy a hub uploads), its menu records go through the editor's rules first and what they refuse
 * is left out; migration 8 brings everything, as each location had it, and reviews afterwards.
 */
export async function importCopy(
  tx: Sql,
  restaurantId: string,
  locationId: string,
  copy: CopyContent,
  hubId: string | null,
  now: string,
  options: { validate?: boolean } = {},
): Promise<CopyImport> {
  const counter = await lockCounter(tx, restaurantId)
  const existing = new Map(
    (await readRecords(tx, restaurantId, null)).map((r) => [`${r.entity}:${r.id}`, r]),
  )
  const origins = await lastOrigins(tx, restaurantId)
  const restaurant = (copy.tables.restaurants ?? []).find((r) => r.id === restaurantId)
  const locationConfig = splitConfig(restaurant?.config).location
  // Saved together at the end: one trip per record would outlast the register PC's wait.
  const changes: RecordChange[] = []
  const skipped: string[] = []
  const elsewhere = (entity: RecordEntity, id: string) =>
    skipped.push(`${entity} ${id}: it belongs to another location`)
  const collisions: string[] = []

  const bring = (
    entity: RecordEntity,
    id: string,
    content: RecordRow,
    recordLocation: string | null,
  ) => {
    const key = `${entity}:${id}`
    const current = existing.get(key)
    if (current && current.location_id !== recordLocation) {
      // A location's copy never writes what is another one's (task 2.1).
      elsewhere(entity, id)
      return
    }
    if (current && sameContent(current.content, content)) return
    if (current) {
      // What the same PC sent before is replaced by what it sends now. Against an edit (panel,
      // register) or another PC's copy, the one changed last wins; between copies without a time
      // to compare (or the same time), the one that arrived last (task 1.11b, ADR-021).
      const last = origins.get(key) ?? { origin: 'copy', hubId: null }
      const samePc = last.origin === 'copy' && hubId !== null && last.hubId === hubId
      // A PC with its clock ahead does not win forever: no change is later than now.
      const mine = Math.min(time(content.updated_at), Date.parse(now))
      const theirs = time(current.content.updated_at)
      let wins = true
      if (!samePc) {
        if (last.origin !== 'copy' && !(mine > theirs)) wins = false
        if (last.origin === 'copy' && mine < theirs) wins = false
      }
      // Two locations' copies with another price or rate for the same record (one menu per
      // restaurant): the union keeps the one changed last; the other is reported to check it.
      if (last.origin === 'copy' && !samePc && last.hubId !== null)
        for (const field of MONEY_FIELDS[entity] ?? [])
          if (current.content[field] !== content[field])
            collisions.push(
              `${entity} ${id} «${String(content.name ?? current.content.name ?? '')}»: ${field} ${String(current.content[field])} (another register PC's copy) and ${String(content[field])} (this copy); kept ${String(wins ? content[field] : current.content[field])}`,
            )
      if (!wins) return
    }
    changes.push({
      entity,
      id,
      locationId: recordLocation,
      content,
      before: current?.content ?? null,
      userId: null,
      origin: 'copy',
      hubId,
      now,
    })
    const saved: StoredRecord = {
      entity,
      id,
      location_id: recordLocation,
      version: counter + changes.length,
      content,
    }
    existing.set(key, saved)
    origins.set(key, { origin: 'copy', hubId })
  }

  const rows = TABLES.flatMap((entity) =>
    (copy.tables[entity] ?? []).map((row) => {
      const id = String(row.id)
      const content = contentOf(
        entity,
        row,
        entity === 'locations' && id === locationId ? locationConfig : undefined,
      )
      return { entity, id, content, locationId: LOCATION_ENTITIES.has(entity) ? locationId : null }
    }),
  )
  // The hub's credential says which location this is, not the copy: another one's record, even one
  // the cloud does not have yet, never comes in (its warehouse would be created too). A table or a
  // wall goes with its zone.
  const foreignZones = new Set(
    [...existing.values()]
      .filter((r) => r.entity === 'zones' && r.location_id !== locationId)
      .map((r) => r.id),
  )
  for (const r of rows)
    if (r.entity === 'zones' && (r.content.location_id ?? locationId) !== locationId)
      foreignZones.add(r.id)
  const isForeign = (r: (typeof rows)[number]) =>
    r.entity === 'locations'
      ? r.id !== locationId
      : r.entity === 'zones'
        ? foreignZones.has(r.id)
        : r.locationId !== null && foreignZones.has(String(r.content.zone_id))
  const refused = options.validate ? refusedMenuRecords(rows, existing) : new Map<string, string>()
  for (const r of rows) {
    if (isForeign(r)) {
      elsewhere(r.entity, r.id)
      continue
    }
    const problem = refused.get(`${r.entity}:${r.id}`)
    if (problem) {
      skipped.push(`${r.entity} ${r.id}: ${problem}`)
      continue
    }
    bring(r.entity, r.id, r.content, r.locationId)
  }
  for (const c of copy.credentials) {
    const content = contentOf('user_credentials', c)
    // An account that had not gone up from that PC stays `pending`: its PC (or a new one of the
    // location) uploads it with the members (ADR-019).
    bring('user_credentials', c.user_id, content, null)
  }
  await saveRecords(tx, restaurantId, changes)
  return { changed: changes.length, skipped, collisions }
}

/**
 * Reviews the restaurant's whole menu with the editor's rules (`reviewMenu` of @pos/core) and saves
 * the fixes that have one right answer, as the system (newer than the copies that caused them, so
 * an old copy does not bring the mistake back). Returns how many it fixed and what someone must fix
 * in the editor.
 */
export async function repairMenu(
  tx: Sql,
  restaurantId: string,
  now: string,
): Promise<{ fixed: number; problems: MenuProblem[] }> {
  await lockCounter(tx, restaurantId)
  const records = await readRecords(tx, restaurantId, null)
  const stored = new Map(records.map((r) => [`${r.entity}:${r.id}`, r]))
  const { fixes, problems } = reviewMenu(setOf(restaurantId, records))
  const changes: RecordChange[] = []
  for (const f of fixes) {
    const current = stored.get(`${f.entity}:${f.id}`)
    if (!current) continue
    changes.push({
      entity: f.entity,
      id: f.id,
      locationId: current.location_id,
      content: { ...current.content, ...f.fields, updated_at: now },
      before: current.content,
      userId: null,
      origin: 'system',
      hubId: null,
      now,
    })
  }
  await saveRecords(tx, restaurantId, changes)
  return { fixed: fixes.length, problems }
}

/**
 * `admin review-menu`: the same review on demand (before opening a second location, or after
 * merging two), as the restaurant. Returns what it fixed, what is left and the counter after.
 */
export async function reviewRestaurantMenu(
  sql: Sql,
  restaurantId: string,
  now: Date,
): Promise<{ fixed: number; problems: MenuProblem[]; version: number }> {
  return inRestaurant(sql, restaurantId, async (tx) => {
    const r = await repairMenu(tx, restaurantId, now.toISOString())
    return { ...r, version: await counterOf(tx, restaurantId) }
  })
}

/** What the import and the review found, in the Worker's (or the migration's) log. */
function logReview(
  where: string,
  restaurantId: string,
  found: { skipped?: string[]; collisions?: string[]; fixed?: number; problems?: MenuProblem[] },
) {
  const problems = (found.problems ?? []).map(
    (p) => `${p.entity} ${p.id} «${p.name ?? ''}»: ${p.problem}`,
  )
  const skipped = found.skipped ?? []
  const collisions = found.collisions ?? []
  if (skipped.length + collisions.length + problems.length + (found.fixed ?? 0) === 0) return
  console.warn(`${where}: the menu of restaurant ${restaurantId} needs a look`, {
    fixed: found.fixed ?? 0,
    skipped: skipped.slice(0, 50),
    collisions: collisions.slice(0, 50),
    problems: problems.slice(0, 50),
  })
}

/**
 * Gives a factory role (`system_key`) those permissions, only the ones its role never had: one the
 * restaurant removed by hand (its row archived) stays removed. Returns how many it gave.
 */
async function grantToFactoryRole(
  tx: Sql,
  restaurantId: string,
  key: RoleKey,
  permissions: readonly Permission[],
  now: string,
): Promise<number> {
  const all = await readRecords(tx, restaurantId, null, ['roles', 'role_permissions'])
  const changes: RecordChange[] = []
  for (const role of all) {
    if (role.entity !== 'roles' || role.content.system_key !== key) continue
    const had = new Set(
      all
        .filter((r) => r.entity === 'role_permissions' && r.content.role_id === role.id)
        .map((r) => String(r.content.permission)),
    )
    for (const permission of permissions) {
      if (had.has(permission)) continue
      changes.push({
        entity: 'role_permissions',
        id: newId(),
        locationId: null,
        content: {
          created_at: now,
          updated_at: now,
          user_id: null,
          device_id: null,
          active: 1,
          role_id: role.id,
          permission,
        },
        before: null,
        userId: null,
        origin: 'system',
        hubId: null,
        now,
      })
    }
  }
  await saveRecords(tx, restaurantId, changes)
  return changes.length
}

/** The factory Cashier gets the permissions a new installation gives it (owner's decision). */
export const grantCashierPermissions = (tx: Sql, restaurantId: string, now: string) =>
  grantToFactoryRole(tx, restaurantId, 'cashier', DEFAULT_ROLES.cashier.permissions, now)

/**
 * The system administrator gets «Administrar inventario» (ADR-022): their role was created by a
 * hub from before that permission.
 */
export const grantInventoryPermission = (tx: Sql, restaurantId: string, now: string) =>
  grantToFactoryRole(tx, restaurantId, 'admin', ['manage_inventory'], now)

/** Migration 13: every restaurant with its data in the cloud. */
export async function grantInventoryToAdmins(tx: Sql): Promise<void> {
  const rows = await tx.query<{ restaurant_id: string }>(
    'SELECT restaurant_id FROM record_counters ORDER BY restaurant_id',
  )
  const now = new Date().toISOString()
  for (const r of rows) await grantInventoryPermission(tx, r.restaurant_id, now)
}

/**
 * Migration 8's data: every copy the cloud has, oldest first, becomes records; then the factory
 * Cashier gets its permissions. As the owner, without row-level security.
 */
export async function importAllCopies(tx: Sql): Promise<void> {
  const copies = await tx.query<{
    restaurant_id: string
    location_id: string
    content: unknown
    hub_id: string
  }>(
    `SELECT restaurant_id, location_id, content, hub_id FROM location_copies
     ORDER BY uploaded_at, location_id`,
  )
  const now = new Date().toISOString()
  const restaurants = new Set<string>()
  for (const c of copies) {
    const copy = CopyContent.safeParse(c.content)
    if (!copy.success) {
      // A copy the cloud accepted always parses; if one does not, it is kept as it is.
      console.error('Migration 8: a copy could not be read', {
        restaurant: c.restaurant_id,
        location: c.location_id,
      })
      continue
    }
    const imported = await importCopy(tx, c.restaurant_id, c.location_id, copy.data, c.hub_id, now)
    logReview('Migration 8', c.restaurant_id, imported)
    restaurants.add(c.restaurant_id)
  }
  for (const r of restaurants) {
    await grantCashierPermissions(tx, r, now)
    // Two locations' menus merged into one: the same rules as the editor, once over the union.
    logReview('Migration 8', r, await repairMenu(tx, r, now))
  }
}

const CopyBody = z.object({ content: z.unknown() })

/**
 * `PUT /v1/snapshots/copy` (already saved as the location's copy): what it brings becomes records,
 * under the restaurant's row-level security. Returns how many changed and the counter after.
 */
export async function importHubCopy(
  sql: Sql,
  hub: AuthenticatedHub,
  body: unknown,
  now: Date,
): Promise<{ changed: number; version: number }> {
  const copy = CopyContent.safeParse(CopyBody.safeParse(body).data?.content)
  if (!copy.success) return { changed: 0, version: 0 }
  return inRestaurant(sql, hub.restaurantId, async (tx) => {
    const at = now.toISOString()
    // An old hub's copy did not go through the cloud's rules: what they refuse stays out.
    const imported = await importCopy(tx, hub.restaurantId, hub.locationId, copy.data, hub.id, at, {
      validate: true,
    })
    const review = imported.changed > 0 ? await repairMenu(tx, hub.restaurantId, at) : null
    // The roles of a hub from before phase 2 come without it.
    const granted = await grantInventoryPermission(tx, hub.restaurantId, at)
    // A location that arrives with the inventory already on.
    await ensureWarehouses(tx, hub.restaurantId, at)
    logReview('Copy from a hub', hub.restaurantId, { ...imported, ...review })
    return {
      changed: imported.changed + (review?.fixed ?? 0) + granted,
      version: await counterOf(tx, hub.restaurantId),
    }
  })
}

/**
 * The location's copy built from the records, for a new register PC (task 1.12 goes on working as
 * it was: it imports it as a copy and then downloads the records). `null` if the restaurant has no
 * records yet.
 */
export async function copyFromRecords(
  sql: Sql,
  hub: AuthenticatedHub,
): Promise<{ fingerprint: string; content: CopyContent; uploaded_at: string } | null> {
  return inRestaurant(
    sql,
    hub.restaurantId,
    async (tx) => {
      const version = await counterOf(tx, hub.restaurantId)
      if (version === 0) return null
      const records = await forHubs(
        tx,
        hub.restaurantId,
        await readRecords(tx, hub.restaurantId, hub.locationId),
      )
      const location = records.find((r) => r.entity === 'locations' && r.id === hub.locationId)
      const locationConfig = splitConfig(location?.content.config).location
      const tables: Record<string, Record<string, string | number | null>[]> = {}
      const activeUsers = new Set(
        records.filter((r) => r.entity === 'users' && r.content.active === 1).map((r) => r.id),
      )
      const credentials: Record<string, unknown>[] = []
      // The same option group linked twice to a product (two locations' copies merged, 1.11b): the
      // PC's database takes one link per pair, archived or not. The active one stays (the oldest
      // id if both are), and the other one does not go into the new PC's copy.
      const linkKept = new Map<string, StoredRecord>()
      for (const r of records)
        if (r.entity === 'product_modifier_groups') {
          const pair = `${r.content.product_id}:${r.content.group_id}`
          const kept = linkKept.get(pair)
          const better =
            !kept ||
            (r.content.active === 1 && kept.content.active !== 1) ||
            (r.content.active === kept.content.active && r.id < kept.id)
          if (better) linkKept.set(pair, r)
        }
      // Who is blocked is the location's (ADR-020) and not part of the records: it comes from what
      // its PC last reported, so a replacement PC keeps them blocked.
      const blocks = new Map(
        ((await readSnapshot(tx, hub.restaurantId, hub.locationId, 'people')) ?? [])
          .filter((p) => p.blocked)
          .map((p) => [p.id, p.blocked] as const),
      )
      for (const r of records) {
        if (r.entity === 'user_credentials') {
          const c = r.content
          credentials.push({
            user_id: r.id,
            pin_hash: (c.pin_hash ?? null) as string,
            pin_generated_at: (c.pin_generated_at ?? null) as string,
            current: activeUsers.has(r.id) ? 1 : 0,
            username: (c.username ?? null) as string | null,
            password_hash: (c.password_hash ?? null) as string | null,
            password_changed_at: (c.password_changed_at ?? null) as string | null,
            email: (c.email ?? null) as string | null,
            account_link: (c.account_link ?? 'local') as 'local' | 'pending',
            // A temporary password still to change: the account's, or one the PC had not uploaded.
            must_change_password:
              c.must_change_password === 1 || c.account_link === 'pending' ? 1 : 0,
            cloud_password_at: null,
          })
          continue
        }
        if (
          r.entity === 'product_modifier_groups' &&
          linkKept.get(`${r.content.product_id}:${r.content.group_id}`) !== r
        )
          continue
        const row: Record<string, string | number | null> = {
          id: r.id,
          restaurant_id: hub.restaurantId,
          version: r.version,
          ...(r.content as Record<string, string | number | null>),
        }
        if (r.entity === 'restaurants')
          row.config = JSON.stringify({
            ...splitConfig(r.content.config).restaurant,
            ...locationConfig,
          })
        if (r.entity === 'locations') delete row.config
        if (r.entity === 'users') {
          const block = blocks.get(r.id)
          row.blocked_at = block?.at ?? null
          row.blocked_by = block?.by ?? null
          row.blocked_reason = block?.reason ?? null
        }
        const rows = tables[r.entity] ?? []
        tables[r.entity] = rows
        rows.push(row)
        // The copied-price check of the new PC (docs/DINERO.md#precio-copiado) needs each menu
        // record's state: it starts its history with how each one is now, as migration 3 did.
        const history = tables.catalog_changes ?? []
        tables.catalog_changes = history
        if (CATALOG_ENTITIES.has(r.entity))
          history.push({
            restaurant_id: hub.restaurantId,
            version: r.version,
            entity: r.entity,
            record_id: r.id,
            before: null,
            after: JSON.stringify(row),
            user_id: (r.content.user_id ?? null) as string | null,
            device_id: null,
            done_at: String(r.content.updated_at ?? new Date().toISOString()),
          })
      }
      const content = {
        format: 2,
        catalog_version: version,
        // Before it, the price check takes the oldest state it knows (`history_since`).
        history_since: version + 1,
        tables,
        credentials,
      } as unknown as CopyContent
      return { fingerprint: `records-${version}`, content, uploaded_at: new Date().toISOString() }
    },
    { readOnly: true },
  )
}
