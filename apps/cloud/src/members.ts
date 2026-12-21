import { isValidPassword, newId, normalizeEmail } from '@pos/core'
import { z } from 'zod'
import { charge, clearAttempts } from './accounts'
import { type AuthenticatedHub, inRestaurant } from './cloud'
import { DECOY_VERIFIER, passwordHash, passwordMatches, samePassword } from './password'
import { Verifier } from './snapshots'
import type { Sql } from './sql'

// The people's Faro accounts, as each register PC sees them (task 1.15, ADR-019). The cloud is the
// source of every password: the register PC keeps each person's verifier to work without internet,
// and downloads it when it changes (`GET /v1/hubs/members`, `x-faro-members`). From the PC:
// - a person created there goes up (`POST /v1/hubs/members`): an email without an account gets one
//   with the temporary password; an email that already had one is left to confirm, and only the
//   person, with their Faro password, confirms it (`/confirm`): an account is never linked by its
//   email alone, or a restaurant's admin could take the verifier of someone who works elsewhere;
// - a person changes their password (`/password`), and an admin gives a temporary one (`/reset`),
//   only if the account is in no other restaurant (otherwise only Faro restores it).

const Ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/)
const Email = z
  .string()
  .max(254)
  .transform((e, ctx) => {
    const n = normalizeEmail(e)
    if (!n) ctx.addIssue({ code: 'custom', message: 'email' })
    return n ?? ''
  })

export const NewMember = z.strictObject({
  user_id: Ulid,
  email: Email,
  name: z.string().trim().min(1).max(120),
  verifier: Verifier,
})
export const Confirmation = z.strictObject({
  user_id: Ulid,
  email: Email,
  password: z.string().min(1).max(200),
})
export const PasswordChange = z.strictObject({
  user_id: Ulid,
  email: Email,
  current_password: z.string().min(1).max(200),
  new_password: z.string().min(1).max(200),
})
export const Reset = z.strictObject({ user_id: Ulid, email: Email, verifier: Verifier })

/** What a register PC keeps of a person's account. */
export interface CloudMember {
  user_id: string
  email: string
  verifier: string
  password_changed_at: string
  must_change_password: boolean
}

export type MemberAnswer =
  | { ok: true; status: 'linked'; member: CloudMember }
  | { ok: true; status: 'needs_confirmation' }
  | {
      ok: false
      reason:
        | 'not_member'
        | 'invalid_credentials'
        | 'wait'
        | 'invalid_password'
        | 'other_restaurant'
        | 'taken'
      waitMs?: number
    }

const iso = (v: unknown) => new Date(v as string).toISOString()

/**
 * A membership whose verifier goes to the restaurant's register PC: confirmed, with a person, and
 * that person still in the restaurant with that email. Someone is gone only when the restaurant's
 * `members` snapshots prove it: every location with an active register PC that sent one sent it
 * after the confirmation (a snapshot from before it says nothing about who was confirmed later),
 * and none has them with that email. A revoked location does not count: its record is emptied and
 * it is never asked to be fresh (Codex, fourth review of 1.15). The hubs send their list again,
 * even unchanged, when the restaurant's accounts change (`x-faro-members`), so a confirmation
 * does not keep a stale location from proving anything for long. A restaurant that never had a
 * `members` snapshot record (its hubs are from before task 1.15) keeps them all; one whose last
 * hub was revoked keeps the record, emptied, and gives no one; a new hub gets no one before its
 * first snapshot. `ar` is the membership and `a` its account.
 *
 * Snapshots and `restaurant_members` are under row-level security: this only means something
 * inside `inRestaurant()` for `ar.restaurant_id` (outside it they look empty, as in Neon).
 */
export const ACTIVE_LINK = `ar.revoked_at IS NULL AND ar.confirmed_at IS NOT NULL AND ar.user_id IS NOT NULL
  AND (EXISTS (SELECT 1 FROM restaurant_members rm WHERE rm.restaurant_id = ar.restaurant_id
                 AND rm.user_id = ar.user_id AND rm.email = a.email)
       OR NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.restaurant_id = ar.restaurant_id
                        AND s.kind = 'members')
       OR EXISTS (SELECT 1 FROM snapshots s JOIN hubs live
                    ON live.restaurant_id = s.restaurant_id AND live.location_id = s.location_id
                    AND live.revoked_at IS NULL
                  WHERE s.restaurant_id = ar.restaurant_id AND s.kind = 'members'
                    AND s.uploaded_at <= ar.confirmed_at))`

/**
 * A membership that protects the account from a reset by another restaurant: an active one, or
 * one in a restaurant where a location with an active register PC has not sent its first list yet
 * (it may have the person: Codex, fourth review of 1.15). Wider than `ACTIVE_LINK` on purpose: not
 * knowing is enough to refuse a reset, never to hand out a verifier.
 */
export const PROTECTING_LINK = `(${ACTIVE_LINK})
  OR (ar.revoked_at IS NULL AND ar.confirmed_at IS NOT NULL AND ar.user_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM hubs live WHERE live.restaurant_id = ar.restaurant_id
                    AND live.revoked_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM snapshots s
                                    WHERE s.restaurant_id = live.restaurant_id
                                      AND s.location_id = live.location_id
                                      AND s.kind = 'members')))`

/**
 * Whether the account's membership in that restaurant still belongs to someone active there,
 * evaluated with that restaurant's row-level security context. Inside a transaction it continues
 * in it, which keeps that context until it ends: only queries on tables without row-level
 * security (accounts, memberships) may follow it.
 */
async function isProtectingLink(
  sql: Sql,
  restaurantId: string,
  accountId: string,
): Promise<boolean> {
  return inRestaurant(sql, restaurantId, async (tx) => {
    const [row] = await tx.query(
      `SELECT 1 FROM account_restaurants ar JOIN accounts a ON a.id = ar.account_id
       WHERE ar.account_id = $1 AND ar.restaurant_id = $2 AND (${PROTECTING_LINK})`,
      [accountId, restaurantId],
    )
    return row !== undefined
  })
}

/** FNV-1a (32 bits) of a text, in base 36: short and enough to notice a change. */
const fnv = (text: string) => {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(36)
}

/** The stamp of a list of members: how many, the last change, the last link and who they are. */
function stampOf(
  rows: readonly {
    user_id: string
    email: string
    password_changed_at: unknown
    confirmed_at: unknown
  }[],
): string {
  const last = (values: unknown[]) => {
    const times = values.filter((v) => v !== null && v !== undefined).map((v) => Date.parse(iso(v)))
    return times.length === 0 ? '-' : new Date(Math.max(...times)).toISOString()
  }
  const who = fnv(rows.map((r) => `${r.user_id}:${r.email}`).join(','))
  return `${rows.length}.${last(rows.map((r) => r.password_changed_at))}.${last(rows.map((r) => r.confirmed_at))}.${who}`
}

/** Inside a transaction: the account's new verifier, and its tickets die. */
async function setVerifier(
  tx: Sql,
  accountId: string,
  verifier: string,
  mustChange: boolean,
  now: string,
): Promise<AccountRow> {
  const [account] = await tx.query<AccountRow>(
    `UPDATE accounts SET password_hash = $2, must_change_password = $3, password_changed_at = $4
     WHERE id = $1 RETURNING id, email, password_hash, must_change_password, password_changed_at`,
    [accountId, verifier, mustChange, now],
  )
  await tx.query(
    'UPDATE account_tickets SET used_at = $2 WHERE account_id = $1 AND used_at IS NULL',
    [accountId, now],
  )
  return account as AccountRow
}

type AccountRow = {
  id: string
  email: string
  password_hash: string
  must_change_password: boolean
  password_changed_at: unknown
}

const memberOf = (userId: string, a: AccountRow): CloudMember => ({
  user_id: userId,
  email: a.email,
  verifier: a.password_hash,
  password_changed_at: iso(a.password_changed_at),
  must_change_password: a.must_change_password,
})

/**
 * Inside a transaction: a person given an email (at the register PC, or in an edit of the cloud,
 * task 1.11b). An email without an account gets one, with the temporary password's verifier and
 * the obligation to change it; one that had an account is left to confirm. Repeating it (the
 * answer was lost) gives the same.
 */
export async function uploadMember(
  tx: Sql,
  restaurantId: string,
  data: z.infer<typeof NewMember>,
  now: string,
): Promise<Extract<MemberAnswer, { ok: true }>> {
  const hub = { restaurantId }
  // One registration at a time per email: two PCs at once do not both create the account.
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`account:${data.email}`])
  const [existing] = await tx.query<AccountRow>(
    `SELECT id, email, password_hash, must_change_password, password_changed_at
     FROM accounts WHERE email = $1`,
    [data.email],
  )
  // Someone else of the restaurant already has that person id (another account): refused.
  const [other] = await tx.query<{ account_id: string }>(
    `SELECT account_id FROM account_restaurants
     WHERE restaurant_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [hub.restaurantId, data.user_id],
  )
  if (other && other.account_id !== existing?.id) {
    // The person changed email at the register: the old link is let go.
    await tx.query(
      `UPDATE account_restaurants SET revoked_at = $3
       WHERE restaurant_id = $1 AND account_id = $2`,
      [hub.restaurantId, other.account_id, now],
    )
  }
  if (!existing) {
    const id = newId()
    const [account] = await tx.query<AccountRow>(
      `INSERT INTO accounts (id, email, name, password_hash, must_change_password,
                       created_at, password_changed_at)
       VALUES ($1, $2, $3, $4, true, $5, $5)
       RETURNING id, email, password_hash, must_change_password, password_changed_at`,
      [id, data.email, data.name, data.verifier, now],
    )
    await tx.query(
      `INSERT INTO account_restaurants (account_id, restaurant_id, user_id, source, confirmed_at)
       VALUES ($1, $2, $3, 'hub', $4)`,
      [id, hub.restaurantId, data.user_id, now],
    )
    return { ok: true, status: 'linked', member: memberOf(data.user_id, account as AccountRow) }
  }
  const [link] = await tx.query<{
    user_id: string | null
    confirmed_at: unknown
    revoked_at: unknown
  }>(
    `SELECT user_id, confirmed_at, revoked_at FROM account_restaurants
     WHERE account_id = $1 AND restaurant_id = $2 FOR UPDATE`,
    [existing.id, hub.restaurantId],
  )
  if (link && !link.revoked_at && link.confirmed_at && link.user_id === data.user_id)
    return { ok: true, status: 'linked', member: memberOf(data.user_id, existing) }
  if (link)
    await tx.query(
      `UPDATE account_restaurants SET user_id = $3, confirmed_at = NULL, revoked_at = NULL
       WHERE account_id = $1 AND restaurant_id = $2`,
      [existing.id, hub.restaurantId, data.user_id],
    )
  else
    await tx.query(
      `INSERT INTO account_restaurants (account_id, restaurant_id, user_id, source)
       VALUES ($1, $2, $3, 'hub')`,
      [existing.id, hub.restaurantId, data.user_id],
    )
  return { ok: true, status: 'needs_confirmation' }
}

export class Members {
  private readonly sql: Sql
  private readonly clock: () => Date

  constructor(sql: Sql, clock: () => Date = () => new Date()) {
    this.sql = sql
    this.clock = clock
  }

  /**
   * The restaurant's confirmed accounts that still belong to someone active there, with their
   * verifier (one query: the list and its stamp come from the same rows).
   */
  private async activeMembers(restaurantId: string) {
    return inRestaurant(this.sql, restaurantId, (tx) =>
      tx.query<AccountRow & { user_id: string; confirmed_at: unknown }>(
        `SELECT ar.user_id, ar.confirmed_at, a.id, a.email, a.password_hash, a.must_change_password,
                a.password_changed_at
         FROM account_restaurants ar JOIN accounts a ON a.id = ar.account_id
         WHERE ar.restaurant_id = $1 AND ${ACTIVE_LINK}
         ORDER BY ar.user_id`,
        [restaurantId],
      ),
    )
  }

  /**
   * What changes when a password of the restaurant changes, an account is linked or someone stops
   * being in the restaurant: the hub compares it in every answer (`x-faro-members`) and downloads
   * the list when it is different.
   */
  async stamp(restaurantId: string): Promise<string> {
    return stampOf(await this.activeMembers(restaurantId))
  }

  /**
   * The restaurant's confirmed accounts, with their verifier, for its register PC. Someone archived
   * or moved to PIN (gone from every `members` snapshot of the restaurant) no longer gets theirs.
   */
  async list(hub: AuthenticatedHub): Promise<{ members: CloudMember[]; stamp: string }> {
    const rows = await this.activeMembers(hub.restaurantId)
    return { members: rows.map((r) => memberOf(r.user_id, r)), stamp: stampOf(rows) }
  }

  /**
   * A person created at the register PC. An email without an account gets one, with the temporary
   * password's verifier and the obligation to change it; one that had an account is left to
   * confirm. Repeating it (the answer was lost) gives the same.
   */
  async upload(hub: AuthenticatedHub, data: z.infer<typeof NewMember>): Promise<MemberAnswer> {
    const now = this.clock().toISOString()
    return this.sql.transaction((tx) => uploadMember(tx, hub.restaurantId, data, now))
  }

  /**
   * The person's first sign-in at that register PC with their Faro password: the cloud checks it
   * (with the wait per email and per hub) and links the account to that person in the restaurant.
   */
  async confirm(hub: AuthenticatedHub, data: z.infer<typeof Confirmation>): Promise<MemberAnswer> {
    const checked = await this.checkPassword(hub, data.email, data.password)
    if (!checked.ok) return checked
    const now = this.clock().toISOString()
    return this.sql.transaction(async (tx) => {
      // The same account row as a reset: one waits for the other. If the password changed since it
      // was checked (a reset in between), the one typed is no longer the account's.
      const [account] = await tx.query<AccountRow>(
        `SELECT id, email, password_hash, must_change_password, password_changed_at
         FROM accounts WHERE id = $1 FOR UPDATE`,
        [checked.account.id],
      )
      if (!account || account.password_hash !== checked.account.password_hash)
        return { ok: false, reason: 'invalid_credentials' } as const
      const [link] = await tx.query<{ user_id: string | null }>(
        `UPDATE account_restaurants SET confirmed_at = coalesce(confirmed_at, $4)
         WHERE account_id = $1 AND restaurant_id = $2 AND user_id = $3 AND revoked_at IS NULL
         RETURNING user_id`,
        [account.id, hub.restaurantId, data.user_id, now],
      )
      if (!link) return { ok: false, reason: 'not_member' } as const
      return { ok: true, status: 'linked', member: memberOf(data.user_id, account) } as const
    })
  }

  /** The person changes their password from the register PC: with the current one. */
  async changePassword(
    hub: AuthenticatedHub,
    data: z.infer<typeof PasswordChange>,
  ): Promise<MemberAnswer> {
    // The same one as now is no change (it would only clear «must change»).
    if (
      !isValidPassword(data.new_password) ||
      samePassword(data.new_password, data.current_password)
    )
      return { ok: false, reason: 'invalid_password' }
    if (!(await this.isLinked(hub, data.email, data.user_id)))
      return { ok: false, reason: 'not_member' }
    const checked = await this.checkPassword(hub, data.email, data.current_password)
    if (!checked.ok) return checked
    const account = await this.setPassword(
      checked.account.id,
      await passwordHash(data.new_password),
      false,
    )
    return { ok: true, status: 'linked', member: memberOf(data.user_id, account) }
  }

  /**
   * A temporary password an admin of the restaurant gives (or one set at the register without
   * internet that now becomes the Faro one). Only if the account is in no other restaurant: then
   * only Faro restores it (`admin reset-password`).
   */
  async reset(hub: AuthenticatedHub, data: z.infer<typeof Reset>): Promise<MemberAnswer> {
    const now = this.clock().toISOString()
    return this.sql.transaction(async (tx) => {
      const [row] = await tx.query<{ id: string }>(
        `SELECT a.id FROM accounts a JOIN account_restaurants ar ON ar.account_id = a.id
         WHERE a.email = $1 AND ar.restaurant_id = $2 AND ar.user_id = $3
           AND ar.revoked_at IS NULL AND ar.confirmed_at IS NOT NULL`,
        [data.email, hub.restaurantId, data.user_id],
      )
      if (!row) return { ok: false, reason: 'not_member' } as const
      // The account row locked: a confirmation in another restaurant waits, or is seen here.
      await tx.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [row.id])
      // Another restaurant counts if Faro gave the account access there (confirmed or not: it can
      // install there), or if the account is linked there to someone still active: each one is
      // judged with its own restaurant's context (its snapshots are only seen there).
      const others = await tx.query<{ restaurant_id: string; faro: boolean }>(
        `SELECT restaurant_id, source = 'faro' AS faro FROM account_restaurants
         WHERE account_id = $1 AND restaurant_id <> $2 AND revoked_at IS NULL
         ORDER BY restaurant_id`,
        [row.id, hub.restaurantId],
      )
      for (const other of others)
        if (other.faro || (await isProtectingLink(tx, other.restaurant_id, row.id)))
          return { ok: false, reason: 'other_restaurant' } as const
      const account = await setVerifier(tx, row.id, data.verifier, true, now)
      return { ok: true, status: 'linked', member: memberOf(data.user_id, account) } as const
    })
  }

  private async isLinked(hub: AuthenticatedHub, email: string, userId: string) {
    const [row] = await this.sql.query(
      `SELECT 1 FROM account_restaurants ar JOIN accounts a ON a.id = ar.account_id
       WHERE a.email = $1 AND ar.restaurant_id = $2 AND ar.user_id = $3
         AND ar.revoked_at IS NULL AND ar.confirmed_at IS NOT NULL`,
      [email, hub.restaurantId, userId],
    )
    return row !== undefined
  }

  /** Sets the verifier; the account's tickets die (its panel sessions die by the fingerprint). */
  private async setPassword(
    accountId: string,
    verifier: string,
    mustChange: boolean,
  ): Promise<AccountRow> {
    const now = this.clock().toISOString()
    return this.sql.transaction((tx) => setVerifier(tx, accountId, verifier, mustChange, now))
  }

  /**
   * The account's password, with the wait per email and per hub charged before the hash. A missing
   * account and a wrong password take the same time and give the same answer.
   */
  private async checkPassword(
    hub: AuthenticatedHub,
    email: string,
    password: string,
  ): Promise<
    | { ok: true; account: AccountRow }
    | { ok: false; reason: 'invalid_credentials' | 'wait'; waitMs: number }
  > {
    const keys = [`email:${email}`, `hub:${hub.id}`].sort()
    const now = this.clock()
    const attempt = await this.sql.transaction(async (tx) => {
      const charged = await charge(tx, keys, now)
      if (charged.blockedMs > 0) return { ...charged, account: null }
      const [account] = await tx.query<AccountRow>(
        `SELECT id, email, password_hash, must_change_password, password_changed_at
         FROM accounts WHERE email = $1`,
        [email],
      )
      return { ...charged, account: account ?? null }
    })
    if (attempt.blockedMs > 0) return { ok: false, reason: 'wait', waitMs: attempt.blockedMs }
    const matches = await passwordMatches(
      password,
      attempt.account?.password_hash ?? DECOY_VERIFIER,
    )
    if (!attempt.account || !matches)
      return { ok: false, reason: 'invalid_credentials', waitMs: attempt.waitMs }
    await clearAttempts(this.sql, keys, now)
    return { ok: true, account: attempt.account }
  }
}
