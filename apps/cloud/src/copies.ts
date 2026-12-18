import { normalizeEmail } from '@pos/core'
import { z } from 'zod'
import { type AuthenticatedHub, inRestaurant, isValidText } from './cloud'
import { Verifier } from './snapshots'
import type { Sql } from './sql'

// The full copy of a location's data (task 1.12, ADR-018): every row of the hub's catalog and
// configuration tables, its staff and roles, and the PINs and passwords only as scrypt verifiers.
// The hub uploads it when it changes (`PUT /v1/snapshots/copy`); a new register PC of the location
// downloads it (`GET /v1/hubs/copy`) and starts from it. The cloud keeps the last one per location.

/** A copy weighs at most the API's body limit (a large menu with its history fits). */
export const MAX_COPY_BYTES = 4 * 1024 * 1024

/**
 * The hub tables that travel, in the order a new hub inserts them (each one after those it
 * references). The devices do not travel: their credentials are the old PC's, so each device signs
 * in again on the new one.
 */
export const COPY_TABLES = [
  'restaurants',
  'locations',
  'zones',
  'dining_tables',
  'floor_plan_elements',
  'roles',
  'role_permissions',
  'users',
  'taxes',
  'stations',
  'categories',
  'products',
  'variants',
  'modifier_groups',
  'product_modifier_groups',
  'modifiers',
  'product_stations',
  'printers',
  'card_terminals',
  'catalog_changes',
] as const
export type CopyTable = (typeof COPY_TABLES)[number]

/** A SQLite row: column → text, number or null (the hub's tables are STRICT). */
const Row = z.record(
  z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/),
  z.union([z.string().max(200_000), z.number(), z.null()]),
)

const Credential = z.strictObject({
  user_id: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/),
  /** The PIN's verifier: scrypt with the restaurant's PIN salt (the same for all its people). */
  pin_hash: Verifier,
  pin_generated_at: z.string().max(40),
  current: z.union([z.literal(0), z.literal(1)]),
  username: z
    .string()
    .regex(/^[a-z0-9._-]{3,40}$/)
    .nullable(),
  password_hash: Verifier.nullable(),
  password_changed_at: z.string().max(40).nullable(),
})

/**
 * Format 2 (ADR-019): the email of the person's Faro account and how it stands with the cloud, and a
 * PIN only for whoever signs in with one. A temporary password of one PC alone never travels.
 */
const CredentialV2 = Credential.extend({
  pin_hash: Verifier.nullable(),
  pin_generated_at: z.string().max(40).nullable(),
  email: z
    .string()
    .max(254)
    .refine((e) => normalizeEmail(e) === e)
    .nullable(),
  account_link: z.enum(['local', 'pending', 'linked', 'needs_confirmation']),
  must_change_password: z.union([z.literal(0), z.literal(1)]),
  cloud_password_at: z.string().max(40).nullable(),
})

const Common = {
  /** The hub's catalog counter when it built the copy: the new hub goes on from it. */
  catalog_version: z.int().min(0),
  /** Only in the copy the cloud builds from its records (task 1.11b): where its history starts. */
  history_since: z.int().min(0).optional(),
  tables: z.partialRecord(z.enum(COPY_TABLES), z.array(Row).max(50_000)),
}

/** Format 1 is the one before ADR-019: a cloud keeps it until that location's hub updates. */
export const CopyContent = z.discriminatedUnion('format', [
  z.strictObject({
    format: z.literal(1),
    ...Common,
    credentials: z.array(Credential).max(10_000),
  }),
  z.strictObject({
    format: z.literal(2),
    ...Common,
    credentials: z.array(CredentialV2).max(10_000),
  }),
])
export type CopyContent = z.infer<typeof CopyContent>

const Body = z.strictObject({ fingerprint: z.string().min(1).max(128), content: z.unknown() })

/** Why a copy is refused, in the hub's log; never its content (it carries verifiers). */
function problem(content: CopyContent, restaurantId: string): string | null {
  for (const [table, rows] of Object.entries(content.tables)) {
    for (const row of rows ?? []) {
      // Every row is this restaurant's: a hub cannot write another one's data.
      if (row.restaurant_id !== restaurantId) return `una fila de ${table} es de otro restaurante`
      if (table === 'restaurants' && row.id !== restaurantId)
        return 'el restaurante no es el de este PC de caja'
    }
  }
  const users = new Set((content.tables.users ?? []).map((u) => u.id))
  if (content.credentials.some((c) => !users.has(c.user_id)))
    return 'hay credenciales de personas que no están en la copia'
  if (!(content.tables.restaurants ?? []).some((r) => r.id === restaurantId))
    return 'falta el restaurante'
  return null
}

/**
 * Saves a location's copy from its hub. The same fingerprint as the stored one does nothing. A hub
 * revoked after it authenticated saves nothing (checked again with its row locked).
 */
export async function saveCopy(
  sql: Sql,
  hub: AuthenticatedHub,
  body: unknown,
  now: Date,
): Promise<'saved' | 'unchanged' | 'revoked' | { invalid: string }> {
  const parsedBody = Body.safeParse(body)
  if (!parsedBody.success || !isValidText(parsedBody.data))
    return { invalid: 'Copia con formato inesperado' }
  const content = CopyContent.safeParse(parsedBody.data.content)
  if (!content.success) return { invalid: 'Copia con formato inesperado' }
  const issue = problem(content.data, hub.restaurantId)
  if (issue) return { invalid: `Copia rechazada: ${issue}` }
  const { fingerprint } = parsedBody.data
  return inRestaurant(sql, hub.restaurantId, async (tx) => {
    const [active] = await tx.query(
      'SELECT 1 FROM hubs WHERE id = $1 AND revoked_at IS NULL FOR SHARE',
      [hub.id],
    )
    if (!active) return 'revoked'
    const [current] = await tx.query<{ fingerprint: string }>(
      `SELECT fingerprint FROM location_copies
       WHERE restaurant_id = $1 AND location_id = $2 FOR UPDATE`,
      [hub.restaurantId, hub.locationId],
    )
    if (current?.fingerprint === fingerprint) return 'unchanged'
    await tx.query(
      `INSERT INTO location_copies (restaurant_id, location_id, fingerprint, content, hub_id, uploaded_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6)
       ON CONFLICT (restaurant_id, location_id) DO UPDATE
       SET fingerprint = EXCLUDED.fingerprint, content = EXCLUDED.content,
           hub_id = EXCLUDED.hub_id, uploaded_at = EXCLUDED.uploaded_at`,
      [
        hub.restaurantId,
        hub.locationId,
        fingerprint,
        JSON.stringify(content.data),
        hub.id,
        now.toISOString(),
      ],
    )
    return 'saved'
  })
}

/** The location's copy, or null if its hub never uploaded one. */
export async function readCopy(
  sql: Sql,
  hub: AuthenticatedHub,
): Promise<{ fingerprint: string; content: unknown; uploaded_at: string } | null> {
  return inRestaurant(sql, hub.restaurantId, async (tx) => {
    const [row] = await tx.query<{ fingerprint: string; content: unknown; uploaded_at: unknown }>(
      `SELECT fingerprint, content, uploaded_at FROM location_copies
       WHERE restaurant_id = $1 AND location_id = $2`,
      [hub.restaurantId, hub.locationId],
    )
    if (!row) return null
    return {
      fingerprint: row.fingerprint,
      content: row.content,
      uploaded_at: new Date(row.uploaded_at as string).toISOString(),
    }
  })
}
