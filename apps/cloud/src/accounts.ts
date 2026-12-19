import { newId } from '@pos/core'
import { z } from 'zod'
import { inRestaurant, lockLocation, newCredential, sha256 } from './cloud'
import { delayAfter, MAX_IP_WAIT_MS, MAX_USER_WAIT_MS } from './panel'
import {
  DECOY_VERIFIER,
  isValidPassword,
  passwordHash,
  passwordMatches,
  temporaryPassword,
} from './password'
import type { Sql } from './sql'

// Accounts with an email (task 1.12, ADR-018): whoever administers one or more restaurants signs in
// with an email unique in all of Faro. With it a new register PC is installed: the account chooses
// the restaurant and location, the cloud registers that location's hub (replacing the previous
// one) and gives it everything. The Faro admin creates the account and restores its password, with
// a temporary password the person changes on first sign-in (owner's decisions, 13-dec-2026).

/** How long a sign-in ticket lasts: enough to choose the location and download. */
export const TICKET_MS = 30 * 60_000
/** Failures are forgotten after this long without errors (as in the panel). */
const ATTEMPT_WINDOW_MS = 10 * 60_000
const ATTEMPT_RETENTION_MS = 24 * 60 * 60 * 1000

export const Email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)

const Ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)

export const Claim = z.strictObject({
  ticket: z.string().min(1).max(100),
  restaurant_id: Ulid,
  location_id: Ulid,
  /** The location does not exist yet: the hub creates it (only in a restaurant without data). */
  new_location: z.boolean().default(false),
  /** The person confirmed replacing the location's current register PC. */
  replace: z.boolean().default(false),
  hub_id: Ulid,
  name: z.string().trim().min(1).max(60),
  instance: z.string().min(1).max(100),
})
export type Claim = z.infer<typeof Claim>

/** A location the account can install, with its current register PC if it has one. */
export interface PlaceLocation {
  id: string
  name: string
  /** Its hub has uploaded the full copy: a new PC can start from it. */
  ready: boolean
  hub: { name: string; last_seen_at: string | null } | null
}
export interface Place {
  id: string
  name: string
  slug: string | null
  /** Empty: a restaurant with no data in the cloud starts from scratch. */
  locations: PlaceLocation[]
}

export interface Account {
  id: string
  email: string
  name: string
}

export type SignInResult =
  | {
      ok: true
      ticket: string
      account: Account
      must_change_password: boolean
      /** Empty while the password must be changed. */
      restaurants: Place[]
    }
  | { ok: false; reason: 'invalid_credentials' | 'wait'; waitMs: number }

export type ClaimResult =
  | {
      ok: true
      credential: string
      restaurant: { id: string; name: string; slug: string | null }
      location_id: string
      /** Where this hub's sequence goes on from: the events up to it are already in the cloud. */
      start_sequence: number
      new_restaurant: boolean
      /** For a restaurant without data: who is its first admin (with this account's password). */
      admin: {
        name: string
        email: string
        verifier: string
        /** The person the account is in the new restaurant (ADR-019): the hub creates it with it. */
        user_id: string
        password_changed_at: string
      } | null
    }
  | {
      ok: false
      reason:
        | 'invalid_ticket'
        | 'no_access'
        | 'not_empty'
        | 'no_copy'
        | 'hub_already_registered'
        | 'location_has_hub'
      hub?: { name: string; last_seen_at: string | null }
    }

const iso = (v: unknown) =>
  v === null || v === undefined ? null : new Date(v as string).toISOString()

export class Accounts {
  private readonly sql: Sql
  private readonly clock: () => Date

  constructor(sql: Sql, clock: () => Date = () => new Date()) {
    this.sql = sql
    this.clock = clock
  }

  // ── Faro administration ──

  /**
   * Creates the account (with a temporary password, shown once) or, if the email already has one,
   * only gives it the restaurant. Null if the restaurant does not exist.
   */
  async create(data: {
    email: string
    name: string
    restaurantId: string
  }): Promise<
    | { status: 'created'; temporaryPassword: string }
    | { status: 'linked' | 'already_linked' }
    | null
  > {
    const password = temporaryPassword()
    const verifier = await passwordHash(password)
    return this.sql.transaction(async (tx) => {
      const [restaurant] = await tx.query('SELECT 1 FROM restaurants WHERE id = $1', [
        data.restaurantId,
      ])
      if (!restaurant) return null
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO accounts (id, email, name, password_hash, must_change_password)
         VALUES ($1, $2, $3, $4, true) ON CONFLICT (email) DO NOTHING RETURNING id`,
        [newId(), data.email, data.name, verifier],
      )
      const [account] = inserted.length
        ? inserted
        : await tx.query<{ id: string }>('SELECT id FROM accounts WHERE email = $1', [data.email])
      if (!account) throw new Error('The account was neither created nor found')
      // How it stood: a membership revoked, or one the register PC gave (not Faro's), did not
      // administer the restaurant; giving it now is a new link, not «ya administraba».
      const [before] = await tx.query<{ revoked: boolean; source: string }>(
        `SELECT revoked_at IS NOT NULL AS revoked, source FROM account_restaurants
         WHERE account_id = $1 AND restaurant_id = $2 FOR UPDATE`,
        [account.id, data.restaurantId],
      )
      // Faro's own membership: whoever it is for administers the restaurant (installs its PCs).
      await tx.query(
        `INSERT INTO account_restaurants (account_id, restaurant_id, source, confirmed_at)
         VALUES ($1, $2, 'faro', now())
         ON CONFLICT (account_id, restaurant_id) DO UPDATE SET revoked_at = NULL, source = 'faro'`,
        [account.id, data.restaurantId],
      )
      if (inserted.length) return { status: 'created', temporaryPassword: password }
      return {
        status: before && !before.revoked && before.source === 'faro' ? 'already_linked' : 'linked',
      }
    })
  }

  /** A temporary password for whoever forgot theirs (shown once); null if the email has no account. */
  async resetPassword(email: string): Promise<{ temporaryPassword: string } | null> {
    const password = temporaryPassword()
    const verifier = await passwordHash(password)
    const rows = await this.sql.query(
      `UPDATE accounts SET password_hash = $2, must_change_password = true, password_changed_at = $3
       WHERE email = $1 RETURNING id`,
      [email, verifier, this.clock().toISOString()],
    )
    const id = (rows[0] as { id?: string } | undefined)?.id
    if (!id) return null
    // Whoever had signed in with the old password can no longer register a PC with that session.
    await this.sql.query(
      'UPDATE account_tickets SET used_at = $2 WHERE account_id = $1 AND used_at IS NULL',
      [id, this.clock().toISOString()],
    )
    return { temporaryPassword: password }
  }

  // ── Signing in ──

  /**
   * Checks the email and password. A missing account and a wrong password take the same time and
   * give the same answer. Each attempt is charged before the hash, per email and per IP.
   */
  async signIn(entry: {
    email: string
    password: string
    ip: string | null
  }): Promise<SignInResult> {
    const email = Email.safeParse(entry.email)
    if (!email.success) return { ok: false, reason: 'invalid_credentials', waitMs: 0 }
    const keys = [
      `email:${email.data}`,
      ...(entry.ip ? [`ip:${entry.ip.slice(0, 100)}`] : []),
    ].sort()
    const now = this.clock()
    const attempt = await this.sql.transaction(async (tx) => {
      const charged = await charge(tx, keys, now)
      if (charged.blockedMs > 0) return { ...charged, account: null }
      const [account] = await tx.query<{
        id: string
        email: string
        name: string
        password_hash: string
        must_change_password: boolean
      }>(
        'SELECT id, email, name, password_hash, must_change_password FROM accounts WHERE email = $1',
        [email.data],
      )
      return { ...charged, account: account ?? null }
    })
    if (attempt.blockedMs > 0) return { ok: false, reason: 'wait', waitMs: attempt.blockedMs }
    const account = attempt.account
    const matches = await passwordMatches(entry.password, account?.password_hash ?? DECOY_VERIFIER)
    if (!account || !matches)
      return { ok: false, reason: 'invalid_credentials', waitMs: attempt.waitMs }
    await this.sql.query(
      'UPDATE account_attempts SET failures = 0, blocked_until = $2 WHERE key = ANY($1::text[])',
      [keys, now.toISOString()],
    )
    return this.opened(account)
  }

  /** The new password, with a ticket from the sign-in. Gives a new ticket and the restaurants. */
  async changePassword(
    ticket: string,
    password: string,
  ): Promise<SignInResult | { ok: false; reason: 'invalid_ticket' | 'invalid_password' }> {
    if (!isValidPassword(password)) return { ok: false, reason: 'invalid_password' }
    const found = await this.ticketAccount(ticket, { allowMustChange: true })
    if (!found) return { ok: false, reason: 'invalid_ticket' }
    const verifier = await passwordHash(password)
    const now = this.clock().toISOString()
    const [account] = await this.sql.transaction(async (tx) => {
      // The old ticket is used up: the new one comes with the new password.
      await tx.query('UPDATE account_tickets SET used_at = $2 WHERE hash = $1', [
        await sha256(ticket),
        now,
      ])
      return tx.query<{
        id: string
        email: string
        name: string
        password_hash: string
        must_change_password: boolean
      }>(
        `UPDATE accounts SET password_hash = $2, must_change_password = false, password_changed_at = $3
         WHERE id = $1 RETURNING id, email, name, password_hash, must_change_password`,
        [found.id, verifier, now],
      )
    })
    if (!account) return { ok: false, reason: 'invalid_ticket' }
    return this.opened(account)
  }

  private async opened(account: {
    id: string
    email: string
    name: string
    must_change_password: boolean
  }): Promise<SignInResult> {
    const ticket = newCredential()
    const now = this.clock()
    await this.sql.query(
      `INSERT INTO account_tickets (hash, account_id, created_at, expires_at) VALUES ($1, $2, $3, $4)`,
      [
        await sha256(ticket),
        account.id,
        now.toISOString(),
        new Date(now.getTime() + TICKET_MS).toISOString(),
      ],
    )
    return {
      ok: true,
      ticket,
      account: { id: account.id, email: account.email, name: account.name },
      must_change_password: account.must_change_password,
      restaurants: account.must_change_password ? [] : await this.places(account.id),
    }
  }

  /** The account of a valid ticket (not expired, not used, password already changed). */
  async ticketAccount(
    ticket: string,
    options: { allowMustChange?: boolean } = {},
  ): Promise<(Account & { mustChange: boolean; usedBy: string | null }) | null> {
    if (!ticket || ticket.length > 100) return null
    const [row] = await this.sql.query<{
      id: string
      email: string
      name: string
      must_change_password: boolean
      used_at: unknown
      hub_id: string | null
    }>(
      `SELECT a.id, a.email, a.name, a.must_change_password, t.used_at, t.hub_id
       FROM account_tickets t JOIN accounts a ON a.id = t.account_id
       WHERE t.hash = $1 AND t.expires_at > $2`,
      [await sha256(ticket), this.clock().toISOString()],
    )
    if (!row) return null
    if (row.must_change_password && !options.allowMustChange) return null
    // A used ticket only serves to repeat the same registration (its answer was lost).
    if (row.used_at && !row.hub_id) return null
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      mustChange: row.must_change_password,
      usedBy: row.used_at ? row.hub_id : null,
    }
  }

  /**
   * The restaurants where the account can install a register PC (ADR-019): those Faro gave it, and
   * those where it is a confirmed member whose role can manage devices. A cashier cannot.
   */
  async places(accountId: string): Promise<Place[]> {
    const restaurants = await this.sql.query<{
      id: string
      name: string
      slug: string | null
      source: string
      user_id: string | null
      confirmed: boolean
      email: string
    }>(
      `SELECT r.id, r.name, r.slug, ar.source, ar.user_id, ar.confirmed_at IS NOT NULL AS confirmed,
              a.email
       FROM account_restaurants ar
       JOIN restaurants r ON r.id = ar.restaurant_id
       JOIN accounts a ON a.id = ar.account_id
       WHERE ar.account_id = $1 AND ar.revoked_at IS NULL ORDER BY r.name, r.id`,
      [accountId],
    )
    const out: Place[] = []
    for (const r of restaurants) {
      if (!(await this.canInstall(r))) continue
      out.push({ id: r.id, name: r.name, slug: r.slug, locations: await this.locationsOf(r.id) })
    }
    return out
  }

  /** Whether that membership can install: Faro's, or one whose person has «manage_devices». */
  private async canInstall(m: {
    id: string
    source: string
    user_id: string | null
    confirmed: boolean
    /** The account's email: the person in the snapshot must have that same one. */
    email: string
  }): Promise<boolean> {
    if (m.source === 'faro') return true
    if (!m.confirmed || !m.user_id) return false
    const userId = m.user_id
    return inRestaurant(this.sql, m.id, async (tx) => {
      const [row] = await tx.query(
        `SELECT 1 FROM restaurant_members
         WHERE restaurant_id = $1 AND user_id = $2 AND email = $3
           AND 'manage_devices' = ANY(permissions)
         LIMIT 1`,
        [m.id, userId, m.email],
      )
      return row !== undefined
    })
  }

  private locationsOf(restaurantId: string): Promise<PlaceLocation[]> {
    return inRestaurant(this.sql, restaurantId, async (tx) => {
      const copies = await tx.query<{ location_id: string; locations: unknown }>(
        `SELECT location_id, content #> '{tables,locations}' AS locations FROM location_copies
         WHERE restaurant_id = $1`,
        [restaurantId],
      )
      const hubs = await tx.query<{ location_id: string; name: string; last_seen_at: unknown }>(
        `SELECT location_id, name, last_seen_at FROM hubs
         WHERE restaurant_id = $1 AND revoked_at IS NULL
         ORDER BY coalesce(last_seen_at, created_at) DESC`,
        [restaurantId],
      )
      const hubOf = (id: string) => {
        const h = hubs.find((x) => x.location_id === id)
        return h ? { name: h.name, last_seen_at: iso(h.last_seen_at) } : null
      }
      const list: PlaceLocation[] = copies.map((c) => {
        const rows = Array.isArray(c.locations) ? (c.locations as Record<string, unknown>[]) : []
        const own = rows.find((l) => l.id === c.location_id)
        return {
          id: c.location_id,
          name: typeof own?.name === 'string' ? own.name : 'Sede',
          ready: true,
          hub: hubOf(c.location_id),
        }
      })
      // A location whose hub never uploaded its copy (a hub from before task 1.12).
      for (const h of hubs)
        if (!list.some((l) => l.id === h.location_id))
          list.push({ id: h.location_id, name: h.name, ready: false, hub: hubOf(h.location_id) })
      return list.sort((a, b) => a.name.localeCompare(b.name, 'es'))
    })
  }

  // ── Registering a register PC ──

  /**
   * Registers the location's hub for the account and returns its credential. If the location already
   * had a register PC, the new one replaces it (only after the person confirms: `replace`): the old
   * one is revoked and the new one goes on with its sequence. A restaurant without data gets its
   * first location from the new hub. Repeating the same registration (the answer was lost) gives a
   * new credential to the same hub.
   */
  async claim(data: Claim): Promise<ClaimResult> {
    const account = await this.ticketAccount(data.ticket)
    if (!account) return { ok: false, reason: 'invalid_ticket' }
    if (account.usedBy && account.usedBy !== data.hub_id)
      return { ok: false, reason: 'invalid_ticket' }
    const [link] = await this.sql.query<{
      source: string
      user_id: string | null
      confirmed: boolean
    }>(
      `SELECT source, user_id, confirmed_at IS NOT NULL AS confirmed FROM account_restaurants
       WHERE account_id = $1 AND restaurant_id = $2 AND revoked_at IS NULL`,
      [account.id, data.restaurant_id],
    )
    if (
      !link ||
      !(await this.canInstall({ id: data.restaurant_id, ...link, email: account.email }))
    )
      return { ok: false, reason: 'no_access' }
    const credential = newCredential()
    const credentialHash = await sha256(credential)
    const now = this.clock().toISOString()
    const ticketHash = await sha256(data.ticket)
    const [admin] = await this.sql.query<{ password_hash: string; password_changed_at: unknown }>(
      'SELECT password_hash, password_changed_at FROM accounts WHERE id = $1',
      [account.id],
    )
    try {
      return await inRestaurant(this.sql, data.restaurant_id, async (tx) => {
        // One registration at a time per restaurant: two PCs at once do not both replace the old one.
        await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [data.restaurant_id])
        const [restaurant] = await tx.query<{ id: string; name: string; slug: string | null }>(
          'SELECT id, name, slug FROM restaurants WHERE id = $1',
          [data.restaurant_id],
        )
        if (!restaurant) return { ok: false, reason: 'no_access' } as const
        // The ticket again, locked: two registrations with the same ticket do not both use it.
        const [ticket] = await tx.query<{ used_at: unknown; hub_id: string | null }>(
          'SELECT used_at, hub_id FROM account_tickets WHERE hash = $1 FOR UPDATE',
          [ticketHash],
        )
        const usedBy = ticket?.used_at ? ticket.hub_id : null
        if (!ticket || (usedBy !== null && usedBy !== data.hub_id))
          return { ok: false, reason: 'invalid_ticket' } as const
        const [existing] = await tx.query<{
          restaurant_id: string
          location_id: string
          account_id: string | null
          revoked_at: unknown
          start_sequence: string | number
        }>(
          'SELECT restaurant_id, location_id, account_id, revoked_at, start_sequence FROM hubs WHERE id = $1',
          [data.hub_id],
        )
        if (existing) {
          // Only the same registration again: same account, restaurant and location. Also with a new
          // ticket: the PC may have restarted after registering and lost the answer (and its ticket).
          if (
            existing.restaurant_id !== data.restaurant_id ||
            existing.location_id !== data.location_id ||
            existing.account_id !== account.id ||
            existing.revoked_at
          )
            return { ok: false, reason: 'hub_already_registered' } as const
          await tx.query('UPDATE hubs SET credential_hash = $2 WHERE id = $1', [
            data.hub_id,
            credentialHash,
          ])
          if (usedBy === null)
            await tx.query('UPDATE account_tickets SET used_at = $2, hub_id = $3 WHERE hash = $1', [
              ticketHash,
              now,
              data.hub_id,
            ])
          const empty = await this.isEmpty(tx, data.restaurant_id, data.hub_id)
          return this.claimed(
            tx,
            restaurant,
            data,
            credential,
            Number(existing.start_sequence),
            empty,
            account,
            admin,
          )
        }
        if (usedBy !== null) return { ok: false, reason: 'invalid_ticket' } as const
        const empty = await this.isEmpty(tx, data.restaurant_id, null)
        if (data.new_location && !empty) return { ok: false, reason: 'not_empty' } as const
        if (!data.new_location) {
          const [copy] = await tx.query(
            'SELECT 1 FROM location_copies WHERE restaurant_id = $1 AND location_id = $2',
            [data.restaurant_id, data.location_id],
          )
          if (!copy) return { ok: false, reason: 'no_copy' } as const
        }
        await lockLocation(tx, data.restaurant_id, data.location_id)
        const chain = await tx.query<{
          id: string
          name: string
          last_seen_at: unknown
          revoked_at: unknown
          contiguous: string | number
        }>(
          `SELECT id, name, last_seen_at, revoked_at, contiguous_sequence AS contiguous FROM hubs
           WHERE restaurant_id = $1 AND location_id = $2
           ORDER BY contiguous_sequence DESC, created_at DESC`,
          [data.restaurant_id, data.location_id],
        )
        const active = chain.filter((h) => !h.revoked_at)
        const current = active[0]
        if (current && !data.replace)
          return {
            ok: false,
            reason: 'location_has_hub',
            hub: { name: current.name, last_seen_at: iso(current.last_seen_at) },
          } as const
        // The new one goes on from the furthest the cloud has of the location, with no gaps.
        const predecessor = chain[0] ?? null
        const start = predecessor ? Number(predecessor.contiguous) : 0
        if (active.length > 0)
          await tx.query(
            'UPDATE hubs SET revoked_at = $2 WHERE id = ANY($1::text[]) AND revoked_at IS NULL',
            [active.map((h) => h.id), now],
          )
        await tx.query(
          `INSERT INTO hubs (id, restaurant_id, location_id, name, instance, credential_hash,
                             created_at, contiguous_sequence, start_sequence, predecessor_id, account_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10)`,
          [
            data.hub_id,
            data.restaurant_id,
            data.location_id,
            data.name,
            data.instance,
            credentialHash,
            now,
            start,
            predecessor?.id ?? null,
            account.id,
          ],
        )
        await tx.query('UPDATE account_tickets SET used_at = $2, hub_id = $3 WHERE hash = $1', [
          ticketHash,
          now,
          data.hub_id,
        ])
        return this.claimed(tx, restaurant, data, credential, start, empty, account, admin)
      })
    } catch (e) {
      // Another registration of the same hub id at the same moment hit the key.
      if ((e as { code?: string }).code === '23505')
        return { ok: false, reason: 'hub_already_registered' }
      throw e
    }
  }

  /** Whether the restaurant has no data in the cloud: no copy and no hub other than `except`. */
  private async isEmpty(tx: Sql, restaurantId: string, except: string | null) {
    const [copy] = await tx.query(
      'SELECT 1 FROM location_copies WHERE restaurant_id = $1 LIMIT 1',
      [restaurantId],
    )
    if (copy) return false
    const [hub] = await tx.query(
      'SELECT 1 FROM hubs WHERE restaurant_id = $1 AND id IS DISTINCT FROM $2 LIMIT 1',
      [restaurantId, except],
    )
    return !hub
  }

  private async claimed(
    tx: Sql,
    restaurant: { id: string; name: string; slug: string | null },
    data: Claim,
    credential: string,
    start: number,
    empty: boolean,
    account: Account,
    admin: { password_hash: string; password_changed_at: unknown } | undefined,
  ): Promise<ClaimResult> {
    let first: Extract<ClaimResult, { ok: true }>['admin'] = null
    if (empty && admin) {
      // The account is the new restaurant's first system administrator: the hub creates that
      // person with this id, already linked (it proved its password to install, ADR-019).
      const [link] = await tx.query<{ user_id: string | null }>(
        'SELECT user_id FROM account_restaurants WHERE account_id = $1 AND restaurant_id = $2',
        [account.id, restaurant.id],
      )
      let userId = link?.user_id ?? null
      if (!userId) {
        userId = newId()
        await tx.query(
          `UPDATE account_restaurants SET user_id = $3, confirmed_at = coalesce(confirmed_at, $4)
           WHERE account_id = $1 AND restaurant_id = $2`,
          [account.id, restaurant.id, userId, this.clock().toISOString()],
        )
      }
      first = {
        name: account.name,
        email: account.email,
        verifier: admin.password_hash,
        user_id: userId,
        password_changed_at: new Date(admin.password_changed_at as string).toISOString(),
      }
    }
    return {
      ok: true,
      credential,
      restaurant,
      location_id: data.location_id,
      start_sequence: start,
      new_restaurant: empty,
      admin: first,
    }
  }
}

/** A good sign-in clears the failures of its keys. */
export async function clearAttempts(sql: Sql, keys: string[], now: Date) {
  await sql.query(
    'UPDATE account_attempts SET failures = 0, blocked_until = $2 WHERE key = ANY($1::text[])',
    [keys, now.toISOString()],
  )
}

/**
 * Charges an attempt to each key, locking its row (as the panel's). If one is still waiting,
 * nothing is charged (`blockedMs`); otherwise, the wait this attempt leaves if it fails.
 */
export async function charge(tx: Sql, keys: string[], now: Date) {
  const nowIso = now.toISOString()
  await tx.query('DELETE FROM account_attempts WHERE last_failure_at < $1 AND blocked_until < $2', [
    new Date(now.getTime() - ATTEMPT_RETENTION_MS).toISOString(),
    nowIso,
  ])
  await tx.query(
    `INSERT INTO account_attempts (key, failures, last_failure_at, blocked_until)
     SELECT k, 0, $2, $2 FROM unnest($1::text[]) AS k ON CONFLICT (key) DO NOTHING`,
    [keys, nowIso],
  )
  const rows = await tx.query<{
    key: string
    failures: number
    last_failure_at: unknown
    blocked_until: unknown
  }>(
    `SELECT key, failures, last_failure_at, blocked_until FROM account_attempts
     WHERE key = ANY($1::text[]) ORDER BY key FOR UPDATE`,
    [keys],
  )
  const time = (v: unknown) => new Date(v as string).getTime()
  const blockedMs = Math.max(0, ...rows.map((r) => time(r.blocked_until) - now.getTime()))
  if (blockedMs > 0) return { blockedMs, waitMs: 0 }
  let waitMs = 0
  for (const r of rows) {
    const recent = r.failures > 0 && now.getTime() - time(r.last_failure_at) < ATTEMPT_WINDOW_MS
    const failures = recent ? r.failures + 1 : 1
    const delay = delayAfter(
      failures,
      r.key.startsWith('email:') ? MAX_USER_WAIT_MS : MAX_IP_WAIT_MS,
    )
    await tx.query(
      'UPDATE account_attempts SET failures = $2, last_failure_at = $3, blocked_until = $4 WHERE key = $1',
      [r.key, failures, nowIso, new Date(now.getTime() + delay).toISOString()],
    )
    waitMs = Math.max(waitMs, delay)
  }
  return { blockedMs: 0, waitMs }
}
