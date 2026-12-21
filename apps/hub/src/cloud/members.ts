import type { SqliteDatabase } from '@pos/db'
import { passwordHashAsync } from '../access/secrets'
import type { AccessService, CloudPassword } from '../access/service'
import { REQUEST_TIMEOUT_MS } from './uploader'

// The people's Faro accounts between this register PC and the cloud (task 1.15, ADR-019). The
// cloud is the source of each password; this PC keeps each person's verifier so the register works
// without internet. Here:
// - the people created on this PC (`pending`) go up: an email without an account gets one with the
//   temporary password; an email that already had one waits until the person signs in once with
//   their Faro password (`needs_confirmation`): an account is never linked by its email alone;
// - the verifiers come down when they change (the cloud says so in the `x-faro-members` header of
//   every answer, and the whole list is read on startup), and that person's sessions are closed;
// - a person changes their password, and an admin gives a temporary one (with internet, the Faro
//   one; without it, only for this PC until the cloud is reachable again).

/** The header with which the cloud says the restaurant's passwords changed. */
export const MEMBERS_HEADER = 'x-faro-members'

export type ResetResult =
  | { ok: true; scope: 'faro' | 'this_pc' }
  | { ok: false; status: number; code: string; message: string }

export type ChangeResult =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string }

/** What the routes use (`/api/sign-in`, `/api/account/password`, `/api/staff/people/password`). */
export interface MembersCloud {
  /**
   * The password typed did not match what this PC has: if the person's account is linked or must be
   * confirmed and the cloud answers, asks the cloud (a password changed in the panel, or the first
   * sign-in with their Faro password). Returns whether this PC now has something new to compare.
   */
  refresh(email: string, password: string): Promise<boolean>
  changePassword(data: {
    userId: string
    current: string
    password: string
    sessionId: string
  }): Promise<ChangeResult>
  resetPassword(
    userId: string,
    temporaryPassword: string,
    allowed?: () => boolean,
  ): Promise<ResetResult>
  /** Links the account of someone who must confirm it, with their Faro password. */
  confirmAccount(data: {
    userId: string
    password: string
    sessionId: string
  }): Promise<
    | { ok: true; mustChange: boolean }
    | { ok: false; status: number; code: string; message: string; waitMs?: number }
  >
  /** Something changed in the staff: whatever is pending goes up soon. */
  check(): void
}

export interface MembersSyncOptions {
  url: string
  db: SqliteDatabase
  restaurantId: string
  access: AccessService
  /** null if this PC is not connected to the cloud (or was revoked). */
  credential: () => string | null
  fetch?: typeof fetch
  onFailure?: (error: unknown) => void
  /** Each request to the cloud: whether it got a good answer (the register's connectivity). */
  onAnswer?: (good: boolean) => void
  requestTimeoutMs?: number
  /** Cost of the verifiers this PC computes (tests use less). */
  passwordCost?: number
  /**
   * The restaurant's accounts changed (a new stamp downloaded, the first one included): this PC
   * sends its `members` snapshot again, even unchanged, so the cloud knows it is still current
   * after someone confirmed their account elsewhere (Codex, fourth review of 1.15).
   */
  onStampChanged?: (stamp: string) => void
}

/** A member as the cloud gives it. */
interface CloudMember {
  user_id: string
  email: string
  verifier: string
  password_changed_at: string
  must_change_password: boolean
}

const OFFLINE: ChangeResult = {
  ok: false,
  status: 503,
  code: 'offline',
  message: 'Cambiar la contraseña necesita internet. Vuelve a intentar cuando haya conexión.',
}

const fromCloud = (m: CloudMember): CloudPassword => ({
  verifier: m.verifier,
  changedAt: m.password_changed_at,
  mustChange: m.must_change_password,
})

const isMember = (m: unknown): m is CloudMember => {
  const x = m as Record<string, unknown> | null
  return (
    !!x &&
    typeof x.user_id === 'string' &&
    typeof x.email === 'string' &&
    typeof x.verifier === 'string' &&
    x.verifier.startsWith('scrypt$') &&
    typeof x.password_changed_at === 'string' &&
    !Number.isNaN(Date.parse(x.password_changed_at)) &&
    typeof x.must_change_password === 'boolean'
  )
}

/** Whoever asked lost their session or the permission while the password was being prepared. */
const NOT_ALLOWED: ResetResult = {
  ok: false,
  status: 403,
  code: 'no_permission',
  message: 'Tu sesión o tu permiso para cambiar contraseñas ya no está: vuelve a intentarlo',
}

export class MembersSync implements MembersCloud {
  private readonly o: MembersSyncOptions
  private readonly fetch: typeof fetch
  /** The last `x-faro-members` the list was read with; null: read it on the next chance. */
  private stamp: string | null = null
  /** The last stamp actually downloaded (`stamp` goes back to null to ask again). */
  private downloaded: string | null = null
  private running: Promise<void> | null = null
  private again = false
  private stopped = false

  constructor(options: MembersSyncOptions) {
    this.o = options
    this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  }

  /** The cloud's header on any answer to this hub: if it changed, the list is read again. */
  notice(headers: Headers) {
    const value = headers.get(MEMBERS_HEADER)
    if (value !== null && value !== this.stamp) {
      this.stamp = null
      this.check()
    }
  }

  check() {
    if (this.stopped) return
    if (this.running) {
      this.again = true
      return
    }
    this.running = this.loop()
  }

  /** Cut on stop: closing the hub does not wait for a request to the cloud to time out. */

  private closing = new AbortController()

  stop() {
    this.stopped = true
    this.closing.abort()
  }

  /** Resolves once the sync in progress (and the one queued after it) finishes. */
  async idle() {
    while (this.running) await this.running
  }

  private async loop() {
    try {
      await Promise.resolve()
      for (;;) {
        try {
          await this.sync()
        } catch (error) {
          this.o.onFailure?.(error)
        }
        if (!this.again || this.stopped) break
        this.again = false
      }
    } finally {
      this.running = null
    }
  }

  /** Uploads what is pending and, if the stamp is not known yet, reads the whole list. */
  async sync(): Promise<void> {
    const credential = this.o.credential()
    if (!credential) return
    for (const p of this.pending()) {
      const r = await this.call(credential, 'POST', '/v1/hubs/members', {
        user_id: p.userId,
        email: p.email,
        name: p.name,
        verifier: p.verifier,
      })
      if (r === null) return
      if (r.status === 200 || r.status === 201) {
        // A body that is not JSON (a captive portal) is no answer: the person stays pending.
        const data = r.data as { status?: string; member?: unknown } | null
        if (data?.status === 'linked' && isMember(data.member) && data.member.user_id === p.userId)
          this.o.access.applyCloudPassword(p.userId, fromCloud(data.member))
        else if (data?.status === 'needs_confirmation')
          this.o.access.markNeedsConfirmation(p.userId)
      }
    }
    // Temporary passwords set without internet: now they become the Faro one, if the account is
    // only in this restaurant; otherwise only Faro restores it and the one of this PC is forgotten.
    for (const o of this.overrides()) {
      const r = await this.call(credential, 'POST', '/v1/hubs/members/reset', {
        user_id: o.userId,
        email: o.email,
        verifier: o.override,
      })
      if (r === null) return
      const data = r.data as { member?: unknown } | null
      if (r.status === 200 && isMember(data?.member))
        this.o.access.applyCloudPassword(o.userId, fromCloud(data.member))
      else if (r.status === 409 || r.status === 404) this.o.access.clearLocalOverride(o.userId)
    }
    if (this.stamp === null) await this.download(credential)
  }

  /** The restaurant's linked accounts: their verifiers replace what this PC has, if newer. */
  private async download(credential: string) {
    const r = await this.call(credential, 'GET', '/v1/hubs/members')
    if (r === null || r.status !== 200) return
    const data = r.data as { members?: unknown; stamp?: unknown } | null
    if (!data || !Array.isArray(data.members)) return
    for (const m of data.members) {
      if (!isMember(m)) continue
      const local = this.o.db
        .prepare(
          `SELECT account_link FROM user_credentials
           WHERE restaurant_id = ? AND user_id = ? AND email = ?`,
        )
        .get(this.o.restaurantId, m.user_id, m.email)
      // Only the account the cloud confirmed for that same person and email.
      if (!local || local.account_link === 'local') continue
      this.o.access.applyCloudPassword(m.user_id, fromCloud(m))
    }
    // The cloud is reachable: the passwords set only for this PC no longer count.
    for (const o of this.overrides(true)) this.o.access.clearLocalOverride(o.userId)
    this.stamp = typeof data.stamp === 'string' ? data.stamp : ''
    if (this.stamp !== this.downloaded) {
      this.downloaded = this.stamp
      this.o.onStampChanged?.(this.stamp)
    }
  }

  async refresh(email: string, password: string): Promise<boolean> {
    const credential = this.o.credential()
    const person = this.o.access.userByEmail(email)
    if (!credential || !person || person.link === 'local' || person.link === 'pending') return false
    if (person.link === 'needs_confirmation')
      return this.confirm(credential, person.id, email, password)
    // Linked: maybe their password changed in the panel and the notice has not arrived yet.
    const before = this.stamp
    this.stamp = null
    try {
      await this.download(credential)
    } catch (error) {
      this.o.onFailure?.(error)
      return false
    }
    return this.stamp !== before
  }

  /** Their first sign-in with their Faro password: the cloud checks it and links the account. */
  private async confirm(
    credential: string,
    userId: string,
    email: string,
    password: string,
    keepSession?: string,
  ): Promise<boolean> {
    const r = await this.confirmCall(credential, userId, email, password, keepSession)
    return r !== null && r.status === 200
  }

  private async confirmCall(
    credential: string,
    userId: string,
    email: string,
    password: string,
    keepSession?: string,
  ): Promise<{ status: number; data: unknown; mustChange: boolean } | null> {
    const r = await this.call(credential, 'POST', '/v1/hubs/members/confirm', {
      user_id: userId,
      email: this.o.access.emailOf(userId) ?? email,
      password,
    })
    if (r === null) return null
    const data = r.data as { member?: unknown } | null
    if (r.status === 200 && isMember(data?.member) && data.member.user_id === userId) {
      this.o.access.applyCloudPassword(userId, fromCloud(data.member), { keepSession })
      return { ...r, mustChange: data.member.must_change_password }
    }
    // A 200 without a member it can use is not a confirmation.
    return { ...r, status: r.status === 200 ? 502 : r.status, mustChange: false }
  }

  /**
   * «Liga tu cuenta de Faro» (ADR-019): someone who must confirm their account and came in with the
   * temporary password of this PC types their Faro password. Their session stays open; from then on
   * the Faro password is the one that works here.
   */
  async confirmAccount(data: {
    userId: string
    password: string
    sessionId: string
  }): Promise<
    | { ok: true; mustChange: boolean }
    | { ok: false; status: number; code: string; message: string; waitMs?: number }
  > {
    const credential = this.o.credential()
    const email = this.o.access.emailOf(data.userId)
    if (!email)
      return {
        ok: false,
        status: 400,
        code: 'invalid_data',
        message: 'Esa persona no entra con correo',
      }
    const offline = {
      ok: false as const,
      status: 503,
      code: 'offline',
      message:
        'Ligar tu cuenta necesita internet. Sigue con la contraseña temporal y vuelve a intentar cuando haya conexión.',
    }
    if (!credential) return offline
    const r = await this.confirmCall(credential, data.userId, email, data.password, data.sessionId)
    if (r === null) return offline
    if (r.status === 200) return { ok: true, mustChange: r.mustChange }
    const answer = r.data as { wait_ms?: unknown } | null
    if (r.status === 429)
      return {
        ok: false,
        status: 429,
        code: 'wait',
        message: 'Demasiados intentos. Espera un momento y vuelve a intentar.',
        ...(typeof answer?.wait_ms === 'number' ? { waitMs: answer.wait_ms } : {}),
      }
    if (r.status === 401)
      return {
        ok: false,
        status: 401,
        code: 'invalid_credentials',
        message: 'Esa no es tu contraseña de Faro',
      }
    return {
      ok: false,
      status: 502,
      code: 'cloud_error',
      message: 'La nube no pudo ligar tu cuenta. Vuelve a intentar.',
    }
  }

  async changePassword(data: {
    userId: string
    current: string
    password: string
    sessionId: string
  }): Promise<ChangeResult> {
    const credential = this.o.credential()
    const email = this.o.access.emailOf(data.userId)
    if (!email)
      return {
        ok: false,
        status: 400,
        code: 'invalid_data',
        message: 'Tu contraseña la cambia quien administra el personal',
      }
    if (!credential) return OFFLINE
    // What is pending goes up first: an account created here, or a temporary one of this PC.
    await this.sync().catch((e) => this.o.onFailure?.(e))
    let link = this.o.access.accountOf(data.userId).link
    if (link === 'pending') return OFFLINE
    if (link === 'needs_confirmation') {
      // Their current password is their Faro one: with it the account is linked first.
      // The temporary password of this PC is not it: the app asks for the Faro one.
      if (!(await this.confirm(credential, data.userId, email, data.current, data.sessionId)))
        return {
          ok: false,
          status: 401,
          code: 'needs_confirmation',
          message: 'Escribe la contraseña que usas en Faro',
        }
      link = 'linked'
    }
    const r = await this.call(credential, 'POST', '/v1/hubs/members/password', {
      user_id: data.userId,
      email,
      current_password: data.current,
      new_password: data.password,
    })
    if (r === null) return OFFLINE
    const answer = r.data as { member?: unknown; message?: unknown; error?: unknown } | null
    if (r.status === 200 && isMember(answer?.member) && answer.member.user_id === data.userId) {
      this.o.access.applyCloudPassword(data.userId, fromCloud(answer.member), {
        keepSession: data.sessionId,
      })
      return { ok: true }
    }
    return {
      ok: false,
      status: r.status === 401 ? 401 : r.status === 400 ? 400 : 502,
      code: typeof answer?.error === 'string' ? answer.error : 'cloud_error',
      message:
        typeof answer?.message === 'string'
          ? answer.message
          : 'La nube no pudo cambiar la contraseña. Vuelve a intentar.',
    }
  }

  /**
   * `allowed`: whether whoever asked may still do it, checked right before each change (scrypt and
   * the cloud take time, and meanwhile their session or permission may be gone).
   */
  async resetPassword(
    userId: string,
    temporaryPassword: string,
    allowed: () => boolean = () => true,
  ): Promise<ResetResult> {
    const { access } = this.o
    const email = access.emailOf(userId)
    if (!email)
      return {
        ok: false,
        status: 400,
        code: 'invalid_data',
        message: 'Esa persona no entra con correo',
      }
    const link = access.accountOf(userId).link
    if (link === 'pending') {
      // It has not gone up yet: the same temporary password changes here and goes up with it.
      const done = await access.prehashed([temporaryPassword], () => {
        if (!allowed()) return false
        access.setEmail(userId, email, temporaryPassword)
        return true
      })
      if (!done) return NOT_ALLOWED
      this.check()
      return { ok: true, scope: 'faro' }
    }
    const credential = this.o.credential()
    const local = async (): Promise<ResetResult> => {
      const done = await access.prehashed([temporaryPassword], () => {
        if (!allowed()) return false
        access.setLocalOverride(userId, temporaryPassword)
        return true
      })
      return done ? { ok: true, scope: 'this_pc' } : NOT_ALLOWED
    }
    // An account not yet linked is someone else's until they prove it: only for this PC.
    if (!credential || link === 'needs_confirmation') return local()
    const verifier = await passwordHashAsync(temporaryPassword, this.o.passwordCost)
    // Once the cloud takes it, it is their Faro password: what happens here only follows.
    if (!allowed()) return NOT_ALLOWED
    const r = await this.call(credential, 'POST', '/v1/hubs/members/reset', {
      user_id: userId,
      email,
      verifier,
    })
    if (r === null) return local()
    const data = r.data as { member?: unknown; message?: unknown } | null
    if (r.status === 200 && isMember(data?.member) && data.member.user_id === userId) {
      access.applyCloudPassword(userId, fromCloud(data.member))
      return { ok: true, scope: 'faro' }
    }
    if (r.status === 409)
      return {
        ok: false,
        status: 409,
        code: 'other_restaurant',
        message:
          typeof data?.message === 'string'
            ? data.message
            : 'Esta persona también trabaja en otro restaurante: solo Faro le restablece la contraseña.',
      }
    return local()
  }

  /** The active people created here whose account has not gone up yet. */
  private pending() {
    return this.o.db
      .prepare(
        `SELECT c.user_id, c.email, c.password_hash, u.name FROM user_credentials c
         JOIN users u ON u.id = c.user_id AND u.active = 1
         WHERE c.restaurant_id = ? AND c.current = 1 AND c.account_link = 'pending'
         ORDER BY u.created_at, u.id`,
      )
      .all(this.o.restaurantId)
      .map((f) => ({
        userId: String(f.user_id),
        email: String(f.email),
        name: String(f.name),
        verifier: String(f.password_hash),
      }))
  }

  /**
   * Temporary passwords of this PC. To upload: only the staff's, of linked accounts (a recovery
   * of `reset-admin` never leaves this PC). `all`: every one, to forget them.
   */
  private overrides(all = false) {
    return this.o.db
      .prepare(
        `SELECT user_id, email, local_override FROM user_credentials
         WHERE restaurant_id = ? AND current = 1 AND local_override IS NOT NULL
           AND (? OR (account_link = 'linked' AND local_override_kind = 'staff'))`,
      )
      .all(this.o.restaurantId, all ? 1 : 0)
      .map((f) => ({
        userId: String(f.user_id),
        email: String(f.email),
        override: String(f.local_override),
      }))
  }

  /** The cloud's answer, or null if it did not answer (no internet). */
  private async call(
    credential: string,
    method: 'GET' | 'POST',
    route: string,
    body?: unknown,
  ): Promise<{ status: number; data: unknown } | null> {
    try {
      const r = await this.fetch(`${this.o.url}${route}`, {
        method,
        headers: {
          authorization: `Bearer ${credential}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([
          this.closing.signal,
          AbortSignal.timeout(this.o.requestTimeoutMs ?? REQUEST_TIMEOUT_MS),
        ]),
      })
      if (r.status >= 500) {
        this.o.onAnswer?.(false)
        return null
      }
      const data = await r.json().catch(() => null)
      // Only the cloud answers JSON: a captive portal's page is no answer.
      this.o.onAnswer?.(data !== null)
      return { status: r.status, data }
    } catch {
      this.o.onAnswer?.(false)
      return null
    }
  }
}
