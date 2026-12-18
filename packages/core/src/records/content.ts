import { canonicalJson } from '../canonical'
import {
  CREDENTIAL_FIELDS,
  LOCAL_FIELDS,
  LOCATION_CONFIG_KEYS,
  type RecordEntity,
  type RecordRow,
  SECRET_FIELDS,
} from './entities'

// How a hub row becomes a cloud record and back (task 1.11b, ADR-021). The record's content is the
// row without its id, its restaurant and its version (the store's), and without what is only the
// hub's (`LOCAL_FIELDS`). The configuration is split: the location's keys go in the location's
// record (`config`), the rest in the restaurant's.

/** The configuration JSON split into the restaurant's keys and the location's. */
export function splitConfig(text: unknown): {
  restaurant: Record<string, unknown>
  location: Record<string, unknown>
} {
  let all: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(String(text ?? '{}'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) all = parsed
  } catch {
    all = {}
  }
  const restaurant: Record<string, unknown> = {}
  const location: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(all)) {
    if ((LOCATION_CONFIG_KEYS as readonly string[]).includes(key)) location[key] = value
    else restaurant[key] = value
  }
  return { restaurant, location }
}

const WITHOUT = new Set(['id', 'restaurant_id', 'version'])

/**
 * A hub row as the cloud's record content. `locationConfig`: for the location's record, the
 * location keys of the hub's `restaurants.config` (the hub has no column for them).
 */
export function contentOf(
  entity: RecordEntity,
  row: Readonly<Record<string, unknown>>,
  locationConfig?: Record<string, unknown>,
): RecordRow {
  const local = new Set(LOCAL_FIELDS[entity] ?? [])
  if (entity === 'user_credentials') {
    const out: RecordRow = {}
    for (const f of CREDENTIAL_FIELDS) out[f] = (row[f] ?? null) as RecordRow[string]
    if (out.account_link === null || out.account_link === undefined)
      out.account_link = out.email === null ? 'local' : 'needs_confirmation'
    // A linked email's password is its Faro account's (ADR-019), not the record's; one still to
    // confirm keeps this PC's temporary password, the only way in until it is confirmed.
    if (out.email !== null && out.account_link === 'linked') {
      out.password_hash = null
      out.password_changed_at = null
    }
    return out
  }
  const out: RecordRow = {}
  for (const [k, v] of Object.entries(row)) {
    if (WITHOUT.has(k) || local.has(k)) continue
    out[k] = (v ?? null) as RecordRow[string]
  }
  if (entity === 'restaurants') out.config = canonicalJson(splitConfig(row.config).restaurant)
  if (entity === 'locations' && locationConfig !== undefined)
    out.config = canonicalJson(locationConfig)
  return out
}

/** Whether two contents are the same (the order of the keys does not matter). */
export const sameContent = (a: Readonly<RecordRow>, b: Readonly<RecordRow>) =>
  canonicalJson(normalized(a)) === canonicalJson(normalized(b))

/** A configuration's text compares by its meaning, not by the order of its keys. */
function normalized(row: Readonly<RecordRow>): Record<string, unknown> {
  if (typeof row.config !== 'string') return row
  try {
    return { ...row, config: JSON.parse(row.config) }
  } catch {
    return row
  }
}

/** The content the panel sees: without verifiers or the PIN salt. */
export function withoutSecrets(entity: RecordEntity, content: Readonly<RecordRow>): RecordRow {
  const secret = SECRET_FIELDS[entity]
  if (!secret) return { ...content }
  const out: RecordRow = { ...content }
  for (const f of secret) delete out[f]
  if (entity === 'user_credentials') out.has_pin = content.pin_hash ? 1 : 0
  return out
}
