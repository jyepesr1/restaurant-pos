import { isValidPassword, newId, normalizeEmail } from '@pos/core'
import { z } from 'zod'
import { charge, clearAttempts } from './accounts'
import type { AuthenticatedHub } from './cloud'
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

export class Members {
  private readonly sql: Sql
  private readonly clock: () => Date

  constructor(sql: Sql, clock: () => Date = () => new Date()) {
    this.sql = sql
    this.clock = clock
  }

  /**
   * What changes when a password of the restaurant changes or an account is linked: the hub
   * compares it in every answer (`x-faro-members`) and downloads the list when it is different.
   */
  async stamp(restaurantId: string): Promise<string> {
    const [row] = await this.sql.query<{ n: string | number; p: unknown; c: unknown }>(
      `SELECT count(*) AS n, max(a.password_changed_at) AS p, max(ar.confirmed_at) AS c
       FROM account_restaurants ar JOIN accounts a ON a.id = ar.account_id
       WHERE ar.restaurant_id = $1 AND ar.revoked_at IS NULL AND ar.confirmed_at IS NOT NULL
         AND ar.user_id IS NOT NULL`,
      [restaurantId],
    )
    const at = (v: unknown) => (v === null || v === undefined ? '-' : iso(v))
    return `${Number(row?.n ?? 0)}.${at(row?.p)}.${at(row?.c)}`
  }

  /** The restaurant's confirmed accounts, with their verifier, for its register PC. */
  async list(hub: AuthenticatedHub): Promise<{ members: CloudMember[]; stamp: string }> {
    const rows = await this.sql.query<AccountRow & { user_id: string }>(
      `SELECT ar.user_id, a.id, a.email, a.password_hash, a.must_change_password,
              a.password_changed_at
       FROM account_restaurants ar JOIN accounts a ON a.id = ar.account_id
       WHERE ar.restaurant_id = $1 AND ar.revoked_at IS NULL AND ar.confirmed_at IS NOT NULL
         AND ar.user_id IS NOT NULL
       ORDER BY ar.user_id`,
      [hub.restaurantId],
    )
    return {
      members: rows.map((r) => memberOf(r.user_id, r)),
      stamp: await this.stamp(hub.restaurantId),
    }
  }

  /**
   * A person created at the register PC. An email without an account gets one, with the temporary
   * password's verifier and the obligation to change it; one that had an account is left to
   * confirm. Repeating it (the answer was lost) gives the same.
   */
  async upload(hub: AuthenticatedHub, data: z.infer<typeof NewMember>): Promise<MemberAnswer> {
    const now = this.clock().toISOString()
    return this.sql.transaction(async (tx) => {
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
    })
  }

  /**
   * The person's first sign-in at that register PC with their Faro password: the cloud checks it
   * (with the wait per email and per hub) and links the account to that person in the restaurant.
   */
  async confirm(hub: AuthenticatedHub, data: z.infer<typeof Confirmation>): Promise<MemberAnswer> {
    const checked = await this.checkPassword(hub, data.email, data.password)
    if (!checked.ok) return checked
    const now = this.clock().toISOString()
    const [link] = await this.sql.query<{ user_id: string | null }>(
      `UPDATE account_restaurants SET confirmed_at = coalesce(confirmed_at, $4)
       WHERE account_id = $1 AND restaurant_id = $2 AND user_id = $3 AND revoked_at IS NULL
       RETURNING user_id`,
      [checked.account.id, hub.restaurantId, data.user_id, now],
    )
    if (!link) return { ok: false, reason: 'not_member' }
    return { ok: true, status: 'linked', member: memberOf(data.user_id, checked.account) }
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
    const [row] = await this.sql.query<{ id: string; others: string | number }>(
      `SELECT a.id,
         (SELECT count(*) FROM account_restaurants o
          WHERE o.account_id = a.id AND o.restaurant_id <> $2 AND o.revoked_at IS NULL
            AND o.confirmed_at IS NOT NULL) AS others
       FROM accounts a JOIN account_restaurants ar ON ar.account_id = a.id
       WHERE a.email = $1 AND ar.restaurant_id = $2 AND ar.user_id = $3
         AND ar.revoked_at IS NULL AND ar.confirmed_at IS NOT NULL`,
      [data.email, hub.restaurantId, data.user_id],
    )
    if (!row) return { ok: false, reason: 'not_member' }
    if (Number(row.others) > 0) return { ok: false, reason: 'other_restaurant' }
    const account = await this.setPassword(row.id, data.verifier, true)
    return { ok: true, status: 'linked', member: memberOf(data.user_id, account) }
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
    return this.sql.transaction(async (tx) => {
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
    })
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
