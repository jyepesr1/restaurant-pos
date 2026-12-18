import {
  CATALOG_ENTITIES,
  contentOf,
  DEFAULT_ROLES,
  LOCATION_ENTITIES,
  newId,
  RECORD_ENTITIES,
  type RecordEntity,
  type RecordRow,
  sameContent,
  splitConfig,
} from '@pos/core'
import { z } from 'zod'
import { type AuthenticatedHub, inRestaurant } from './cloud'
import { CopyContent } from './copies'
import {
  counterOf,
  forHubs,
  lockCounter,
  readRecords,
  type StoredRecord,
  saveRecord,
} from './records'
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
async function lastOrigins(tx: Sql, restaurantId: string): Promise<Map<string, string>> {
  const rows = await tx.query<{ entity: string; id: string; origin: string }>(
    `SELECT DISTINCT ON (entity, id) entity, id, origin FROM record_changes
     WHERE restaurant_id = $1 ORDER BY entity, id, version DESC`,
    [restaurantId],
  )
  return new Map(rows.map((r) => [`${r.entity}:${r.id}`, r.origin]))
}

const time = (v: unknown) => (typeof v === 'string' ? Date.parse(v) : Number.NaN)

/**
 * Brings a location's copy into the restaurant's records, inside the caller's transaction (with
 * the restaurant's row-level security context, or as the owner in the migration). Returns how many
 * records changed.
 */
export async function importCopy(
  tx: Sql,
  restaurantId: string,
  locationId: string,
  copy: CopyContent,
  hubId: string | null,
  now: string,
): Promise<number> {
  await lockCounter(tx, restaurantId)
  const existing = new Map(
    (await readRecords(tx, restaurantId, null)).map((r) => [`${r.entity}:${r.id}`, r]),
  )
  const origins = await lastOrigins(tx, restaurantId)
  const restaurant = (copy.tables.restaurants ?? []).find((r) => r.id === restaurantId)
  const locationConfig = splitConfig(restaurant?.config).location
  let changed = 0

  const bring = async (
    entity: RecordEntity,
    id: string,
    content: RecordRow,
    recordLocation: string | null,
  ) => {
    const key = `${entity}:${id}`
    const current = existing.get(key)
    if (current && sameContent(current.content, content)) return
    if (current) {
      const fromCopy = (origins.get(key) ?? 'copy') === 'copy'
      const newer = time(content.updated_at) > time(current.content.updated_at)
      if (!fromCopy && !newer) return
    }
    const version = await saveRecord(tx, restaurantId, {
      entity,
      id,
      locationId: current?.location_id ?? recordLocation,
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
      location_id: current?.location_id ?? recordLocation,
      version,
      content,
    }
    existing.set(key, saved)
    origins.set(key, 'copy')
    changed++
  }

  for (const entity of TABLES) {
    for (const row of copy.tables[entity] ?? []) {
      const id = String(row.id)
      const content = contentOf(
        entity,
        row,
        entity === 'locations' && id === locationId ? locationConfig : undefined,
      )
      const recordLocation =
        entity === 'locations'
          ? id
          : entity === 'zones'
            ? String(row.location_id ?? locationId)
            : LOCATION_ENTITIES.has(entity)
              ? locationId
              : null
      await bring(entity, id, content, recordLocation)
    }
  }
  for (const c of copy.credentials) {
    const content = contentOf('user_credentials', c)
    // An account that had not gone up from that PC stays `pending`: its PC (or a new one of the
    // location) uploads it with the members (ADR-019).
    await bring('user_credentials', c.user_id, content, null)
  }
  return changed
}

/**
 * The factory Cashier (`system_key = 'cashier'`) gets the permissions a new installation gives it
 * (owner's decision): only those its role never had. One the restaurant removed by hand (its row
 * archived) stays removed.
 */
export async function grantCashierPermissions(
  tx: Sql,
  restaurantId: string,
  now: string,
): Promise<number> {
  const all = await readRecords(tx, restaurantId, null)
  const cashiers = all.filter((r) => r.entity === 'roles' && r.content.system_key === 'cashier')
  let added = 0
  for (const role of cashiers) {
    const had = new Set(
      all
        .filter((r) => r.entity === 'role_permissions' && r.content.role_id === role.id)
        .map((r) => String(r.content.permission)),
    )
    for (const permission of DEFAULT_ROLES.cashier.permissions) {
      if (had.has(permission)) continue
      await saveRecord(tx, restaurantId, {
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
      added++
    }
  }
  return added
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
    await importCopy(tx, c.restaurant_id, c.location_id, copy.data, c.hub_id, now)
    restaurants.add(c.restaurant_id)
  }
  for (const r of restaurants) await grantCashierPermissions(tx, r, now)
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
    const changed = await importCopy(
      tx,
      hub.restaurantId,
      hub.locationId,
      copy.data,
      hub.id,
      now.toISOString(),
    )
    return { changed, version: await counterOf(tx, hub.restaurantId) }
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
            // A temporary password the PC had not uploaded yet: it must still be changed.
            must_change_password: c.account_link === 'pending' ? 1 : 0,
            cloud_password_at: null,
          })
          continue
        }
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
