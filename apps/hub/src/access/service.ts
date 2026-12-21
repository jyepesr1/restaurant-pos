import { createHash } from 'node:crypto'
import {
  AUTHORIZABLE_PERMISSIONS,
  authorizableFingerprint,
  businessDay,
  CHECKOUT_PERMISSIONS,
  constantTimeEqual,
  EMAIL_PERMISSIONS,
  fullConfig,
  isPermission,
  type NewEvent,
  newId,
  normalizeEmail,
  ONLY_FROM_REGISTER,
  type OrderState,
  type Permission,
  permissionFor,
  SCREEN_PERMISSIONS,
  type Secrets,
  signEvent,
} from '@pos/core'
import { inTransaction, type Row, type SqliteDatabase, type SqlValue } from '@pos/db'
import type { AccessControl, AccessVerdict, Connection, DeviceType } from '@pos/sync'
import { Attempts } from './attempts'
import { KeyedQueue } from './keyed-queue'
import { type Author, insertVersioned, SYSTEM, updateVersioned } from './records'
import {
  generatePin,
  isValidPassword,
  isWellFormedPin,
  newPairingCode,
  newPinSalt,
  newSecret,
  normalizeUsername,
  PASSWORD_COST,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  passwordHash,
  passwordHashAsync,
  passwordMatches,
  passwordMatchesAsync,
  pinFromLegacyHash,
  pinVerifier,
  pinVerifierAsync,
  sameHash,
  secretHash,
  sessionSecretFor,
} from './secrets'

// Sign-in (with PIN, or with the email and password of a Faro account), sessions, supervisor
// approvals, revocation and the code pairing that remains for the kitchen screen (ADR-008, ADR-013
// and ADR-019, docs/SYNC.md#seguridad). All of this lives only in the hub.
//
// ADR-019: everyone but the waiters and the supervisor signs in with email and password, also
// without internet (this PC keeps each person's verifier). Whoever has an email has no PIN, and only
// a supervisor's PIN authorizes, and only `AUTHORIZABLE_PERMISSIONS`. While someone active from
// before ADR-019 has a username and no email, the register still takes username and password.

/** The QR pairing code expires after 5 minutes and works once. */
export const CODE_TTL_MS = 5 * 60_000
/** The authorized event must be created within 2 minutes of the approval. */
export const AUTHORIZATION_TTL_MS = 2 * 60_000
/** And reach the hub within this time at the latest (it may have sat in the offline queue). */
export const AUTHORIZED_DELIVERY_MS = 12 * 60 * 60_000
/** Margin for the device clock, already corrected with the offset it learned. */
const CLOCK_TOLERANCE_MS = 60_000

export type AccessCode =
  | 'wrong_pin'
  | 'invalid_credentials'
  | 'wait'
  | 'invalid_code'
  | 'invalid_session'
  | 'unpaired_device'
  | 'no_permission'
  | 'self_authorization'
  | 'already_authorized'
  | 'revoked_device'
  | 'invalid_data'
  /** A temporary password and the cloud answers: they can only change it. */
  | 'must_change_password'
  /** Blocked in this restaurant (task 1.11d): they do not sign in until unblocked. */
  | 'blocked'
  /** A remote authorization that is no longer waiting (decided, canceled or expired). */
  | 'not_pending'
  /** The register PC has no connection to the cloud: a remote authorization cannot be asked. */
  | 'offline'

/** The errors that are «not allowed» (403) and not «sign in again» (401). */
export const forbidden = (code: AccessCode) =>
  code === 'no_permission' || code === 'must_change_password' || code === 'blocked'

export interface AccessError {
  ok: false
  code: AccessCode
  message: string
  /** With `wait` and `wrong_pin`: how long to wait before trying again. */
  waitMs?: number
}

export interface SessionUser {
  id: string
  name: string
  role: string
}

export interface AccessOptions {
  db: SqliteDatabase
  restaurantId: string
  /** HMAC key for PINs and session secrets (`loadKey`). */
  key: Buffer
  clock?: () => string
  attempts?: Attempts
  /** A device was revoked: the floor cuts off what it receives (`FloorSync.revoke`). */
  onRevoke?: (deviceId: string, revokedAt: string) => void
  /**
   * Since when the key exists (`loadKey`). If it was lost and another was created, what is pending
   * from earlier sessions cannot be verified: it goes to quarantine instead of being lost.
   */
  keyFrom?: string
  /** Cost of the password hash (`PASSWORD_COST`); tests use less. */
  passwordCost?: number
}

/** The device the hub registered on sign-in from a browser without a token. */
export interface NewDevice {
  deviceId: string
  token: string
  name: string
  type: DeviceType
}

export type InputData =
  | { pin: string }
  | { email: string; password: string }
  /** Only while someone active from before ADR-019 still has a username and no email. */
  | { user: string; password: string }

/**
 * Who set a temporary password of this PC alone (`local_override_kind`): the staff screen without
 * internet (it goes up as the Faro one when there is), or `pnpm reset-admin` (it never goes up).
 */
export type LocalOverrideKind = 'staff' | 'recovery'

/** How a person's Faro account stands (`user_credentials.account_link`). */
export type AccountLink = 'local' | 'pending' | 'linked' | 'needs_confirmation'

export type SignInResult = {
  ok: true
  /** Only if the hub registered this browser now: the token is shown this one time. */
  device: NewDevice | null
  /** The device type after sign-in: with a password it becomes a register device. */
  type: DeviceType
  sessionId: string
  secret: string
  user: SessionUser
  permissions: Permission[]
  /** A temporary password (or one set only for this PC): the app asks for a new one. */
  mustChangePassword: boolean
  /**
   * The email already had a Faro account and the person came in with the temporary password of
   * this PC: only their Faro password links it (`/api/account/confirm`). Until then they are not
   * held to change it here.
   */
  needsConfirmation: boolean
}

const error = (code: AccessCode, message: string, waitMs?: number): AccessError => ({
  ok: false,
  code,
  message,
  ...(waitMs === undefined ? {} : { waitMs }),
})

const WRONG_PIN = 'PIN incorrecto'
const MUST_CHANGE = 'Cambia tu contraseña temporal para seguir'
const INVALID_CREDENTIALS = 'Correo o contraseña incorrectos'
/** Cap on the per-username wait: guessing someone's password locks nobody out longer than this. */
const MAX_USERNAME_WAIT_MS = 10_000
const PIN_WITHOUT_PERMISSION = 'PIN incorrecto o sin permiso para esto'
/** Said only after the PIN or the password matched: whoever typed them is that person. */
export const BLOCKED = 'Tu acceso está bloqueado en este restaurante. Habla con quien administra.'
/** The technical device the owner's panel acts from (task 1.11d), kept in `hub_settings`. */
const PANEL_DEVICE = 'panel_device_id'
export const PANEL_DEVICE_NAME = 'Panel en la nube'
const SESSION_WITHOUT_DEVICES = 'Solo un administrador puede aprobar equipos'

const wait = (ms: number) =>
  error('wait', `Demasiados intentos. Espera ${Math.ceil(ms / 1000)} s.`, ms)

const DEVICE_TYPES: readonly DeviceType[] = ['waiter', 'register', 'kds']
/** A waiter phone unused this long is retired when another device is registered. */
export const DEVICE_IDLE_DAYS = 30
/** Active devices from which the one unused the longest is retired to make room. */
export const DEVICE_CAP = 60
/** …if it has not been used for at least this long (never one in use during the shift). */
export const DEVICE_CAP_IDLE_HOURS = 12

interface Pairing {
  name: string
  type: DeviceType
  expiresAt: number
  approvedBy: string
}

/** An invalid value (name, username, password): its message can be shown on screen. */
export class DataError extends Error {}

export interface UserData {
  name: string
  roleId: string
  id?: string
  /**
   * With an email they sign in with their Faro account (ADR-019); `password` is then a temporary
   * one the person changes. Without email nor username, by PIN.
   */
  email?: string
  /** Only from before ADR-019 (and a hub created without the cloud): a username at the register. */
  user?: string
  password?: string
}

/** What the cloud says of a person's account: their password's verifier and since when. */
export interface CloudPassword {
  verifier: string
  changedAt: string
  mustChange: boolean
}

export class AccessService implements AccessControl {
  private readonly db: SqliteDatabase
  private readonly restaurantId: string
  /** This hub's restaurant. */
  get restaurant(): string {
    return this.restaurantId
  }
  private readonly key: Buffer
  private readonly clock: () => string
  private readonly attempts: Attempts
  private readonly onRevoke: AccessOptions['onRevoke']
  private readonly keyFrom: number
  private readonly passwordCost: number
  /** The restaurant's PIN salt (`restaurants.pin_salt`, task 1.12). */
  private readonly pinSalt: string
  /** Each PIN's verifier, once computed (the salt does not change while the service lives). */
  private readonly pinVerifiers = new Map<string, string>()
  /**
   * Something to compare against when the user does not exist or is archived, with the same cost as
   * a real password: so it takes the same time and does not reveal which users exist.
   */
  private dummyHash: string | null = null
  /**
   * scrypt results computed off the event loop just before the synchronous code that uses them
   * (`signInAsync`, `startSessionAsync`, `authorizeAsync`, `changeLocalPasswordAsync`): the
   * comparison of a typed password with a verifier, by `matchKey`, and the verifier of a new
   * password, by its SHA-256. Each request takes out what it put in.
   */
  private readonly warmMatches = new Map<string, boolean>()
  private readonly warmHashes = new Map<string, string[]>()
  /** Sign-ins of the same attempter or on the same account, one after another. */
  private readonly signInQueue = new KeyedQueue()
  /** Current pairing codes. In memory: they live 5 minutes. */
  private readonly pairings = new Map<string, Pairing>()

  /** Whether the cloud answers now (set by the cloud connection; without it, never). */
  private cloudOnline: () => boolean = () => false

  /**
   * How to know whether the cloud answers now: with it, whoever has a temporary password of their
   * Faro account can only change it (owner's decision of 18-dic-2026).
   */
  /** Who hears of sessions this service closes by itself (a temporary password forgotten). */
  private sessionsClosed: (sessionIds: string[]) => void = () => {}

  onSessionsClosed(listener: (sessionIds: string[]) => void) {
    this.sessionsClosed = listener
  }

  private deviceTypeChanged: (deviceId: string, type: DeviceType) => void = () => {}

  /**
   * A device changed type (it became a register or a kitchen screen): its open sockets receive
   * what the new type sees from then on (Codex, closing of phase 1).
   */
  onDeviceTypeChanged(listener: (deviceId: string, type: DeviceType) => void) {
    this.deviceTypeChanged = listener
  }

  /** After the transaction it runs in: tells the new type only if it was saved. */
  private typeChangedLater(deviceId: string) {
    queueMicrotask(() => {
      const row = this.db
        .prepare('SELECT type FROM devices WHERE restaurant_id = ? AND id = ?')
        .get(this.restaurantId, deviceId)
      if (row) this.deviceTypeChanged(deviceId, String(row.type) as DeviceType)
    })
  }

  setCloudOnline(online: () => boolean) {
    this.cloudOnline = online
  }

  /** Who hears each failed sign-in once it is recorded (the cloud's reporter takes it up). */
  private signInFailureListener: (() => void) | null = null

  onSignInFailure(listener: () => void) {
    this.signInFailureListener = listener
  }

  /**
   * Whether that person must put a new password before doing anything else: their Faro account
   * (linked) has a temporary one and the cloud answers, so they can change it now. Without internet
   * they keep working with it (ADR-019), and whoever must still confirm their account is not held.
   */
  passwordChangeRequired(userId: string): boolean {
    const f = this.db
      .prepare(
        `SELECT must_change_password, account_link FROM user_credentials
         WHERE restaurant_id = ? AND user_id = ? AND current = 1`,
      )
      .get(this.restaurantId, userId)
    return f?.must_change_password === 1 && f.account_link === 'linked' && this.cloudOnline()
  }

  constructor(o: AccessOptions) {
    this.db = o.db
    this.restaurantId = o.restaurantId
    this.key = o.key
    this.clock = o.clock ?? (() => new Date().toISOString())
    this.attempts = o.attempts ?? new Attempts(() => Date.parse(this.clock()))
    this.onRevoke = o.onRevoke
    this.keyFrom = o.keyFrom ? Date.parse(o.keyFrom) : 0
    this.passwordCost = o.passwordCost ?? PASSWORD_COST
    this.pinSalt = this.ensurePinSalt()
    this.upgradePins()
  }

  /** The restaurant's PIN salt; created the first time (a hub from before task 1.12 has none). */
  private ensurePinSalt(): string {
    const row = this.db
      .prepare('SELECT pin_salt FROM restaurants WHERE id = ?')
      .get(this.restaurantId)
    if (typeof row?.pin_salt === 'string' && row.pin_salt) return row.pin_salt
    const salt = newPinSalt()
    this.db
      .prepare('UPDATE restaurants SET pin_salt = ? WHERE id = ? AND pin_salt IS NULL')
      .run(salt, this.restaurantId)
    const saved = this.db
      .prepare('SELECT pin_salt FROM restaurants WHERE id = ?')
      .get(this.restaurantId)
    return typeof saved?.pin_salt === 'string' && saved.pin_salt ? saved.pin_salt : salt
  }

  /**
   * Converts the PINs still stored as the old HMAC (before task 1.12) into verifiers: with the hub
   * key each PIN is found among the 10 000 possible ones. A hash this key does not open (the key was
   * lost) stays as it was: that PIN already did not work.
   */
  private upgradePins() {
    const old = this.db
      .prepare(
        "SELECT user_id, pin_hash FROM user_credentials WHERE restaurant_id = ? AND pin_hash NOT LIKE 'scrypt$%'",
      )
      .all(this.restaurantId)
    if (old.length === 0) return
    const update = this.db.prepare(
      'UPDATE user_credentials SET pin_hash = ? WHERE restaurant_id = ? AND user_id = ?',
    )
    inTransaction(this.db, () => {
      for (const row of old) {
        const pin = pinFromLegacyHash(this.key, this.restaurantId, String(row.pin_hash))
        if (pin) update.run(this.pinOf(pin), this.restaurantId, String(row.user_id))
      }
    })
  }

  /** What is stored for a PIN in this restaurant (its verifier): for the tests. */
  pinFingerprint(pin: string): string {
    return this.pinOf(pin)
  }

  /** The credentials the shared editing rules create here (task 1.11b): PINs and passwords. */
  editSecrets(): Secrets {
    return {
      newPin: () => generatePin(),
      pinVerifier: (pin) => this.pinOf(pin),
      passwordHash: (password) => passwordHash(password, this.passwordCost),
    }
  }

  /**
   * How a PIN is stored and looked up: its verifier with the restaurant's salt. scrypt blocks the
   * hub for some tens of milliseconds, so each PIN's verifier is computed once per process (there
   * are only 10 000 PINs): the waiters' sign-ins at rush hour do not stall the sync or the printing.
   */
  private pinOf(pin: string): string {
    let verifier = this.pinVerifiers.get(pin)
    if (verifier === undefined) {
      verifier = pinVerifier(this.pinSalt, this.restaurantId, pin, this.passwordCost)
      this.pinVerifiers.set(pin, verifier)
    }
    return verifier
  }

  /** `pinOf` without blocking the hub: what it computes stays in the same cache. */
  private async pinOfAsync(pin: string): Promise<string> {
    let verifier = this.pinVerifiers.get(pin)
    if (verifier === undefined) {
      verifier = await pinVerifierAsync(this.pinSalt, this.restaurantId, pin, this.passwordCost)
      this.pinVerifiers.set(pin, verifier)
    }
    return verifier
  }

  /** Whether `typed` matches `saved`: what the request computed before, or now (blocking). */
  private matches(typed: string, saved: string): boolean {
    const warm = this.warmMatches.get(matchKey(typed, saved))
    return warm ?? passwordMatches(typed, saved)
  }

  /** A new password's verifier: the one the request computed before, or now (blocking). */
  private hashOf(password: string): string {
    const key = sha256(password)
    const warm = this.warmHashes.get(key)?.shift()
    if (warm !== undefined) return warm
    return passwordHash(password, this.passwordCost)
  }

  /**
   * Runs `job` (synchronous) after computing off the event loop the scrypt it will need, and then
   * takes out what was computed. `keys` serialize it with the other sign-ins that share a key.
   */
  private async warmed<T>(
    keys: readonly string[],
    warm: (w: {
      match: (typed: string, saved: string) => Promise<boolean>
      hash: (password: string) => Promise<void>
    }) => Promise<void>,
    job: () => T,
  ): Promise<T> {
    return this.signInQueue.run(keys, async () => {
      const matches: string[] = []
      const hashes: string[] = []
      try {
        await warm({
          match: async (typed, saved) => {
            const key = matchKey(typed, saved)
            const known = this.warmMatches.get(key)
            if (known !== undefined) return known
            const result = await passwordMatchesAsync(typed, saved)
            this.warmMatches.set(key, result)
            matches.push(key)
            return result
          },
          hash: async (password) => {
            const key = sha256(password)
            const hash = await passwordHashAsync(password, this.passwordCost)
            this.warmHashes.set(key, [...(this.warmHashes.get(key) ?? []), hash])
            hashes.push(key)
          },
        })
        return job()
      } finally {
        for (const k of matches) this.warmMatches.delete(k)
        for (const k of hashes) this.warmHashes.delete(k)
      }
    })
  }

  /** The padding verifier, computed off the event loop the first time. */
  private async paddingAsync(): Promise<string> {
    this.dummyHash ??= await passwordHashAsync('relleno', this.passwordCost)
    return this.dummyHash
  }

  /** What `withPin` will compute, off the event loop: nothing if the attempter must wait. */
  private async warmPin(who: string, pin: string) {
    if (this.attempts.waitMs(who) > 0 || !isWellFormedPin(pin)) return
    await this.pinOfAsync(pin)
  }

  /**
   * `signIn` without blocking the hub while scrypt runs (the request path): the PIN's verifier, or
   * the comparison of the password with this person's verifiers (or the padding one), are computed
   * first in libuv's thread pool, one attempt at a time per attempter and per account.
   */
  signInAsync(
    data: InputData,
    connection: Connection | null,
    source: string,
    options: { leaveScreen?: boolean } = {},
  ): Promise<SignInResult | AccessError> {
    const who = connection ? `device:${connection.deviceId}` : `ip:${source}`
    if ('pin' in data)
      return this.warmed(
        [who],
        () => this.warmPin(who, data.pin),
        () => this.signIn(data, this.current(connection), source, options),
      )
    const email = 'email' in data
    const address = email ? normalizeEmail(data.email) : normalizeUsername(data.user)
    const check = email ? `email:${address ?? 'invalid'}` : `user:${address ?? 'invalid'}`
    return this.warmed(
      [who, check],
      async (w) => {
        if (Math.max(this.attempts.waitMs(who), this.attempts.waitMs(check)) > 0) return
        const f = address
          ? this.db
              .prepare(
                `SELECT password_hash, ${email ? 'local_override' : 'NULL AS local_override'}
                 FROM user_credentials
                 WHERE restaurant_id = ? AND ${email ? 'email' : 'username'} = ? AND current = 1`,
              )
              .get(this.restaurantId, address)
          : undefined
        const typed = data.password.slice(0, PASSWORD_MAX_LENGTH)
        const saved = f ? String(f.password_hash) : await this.paddingAsync()
        // The same comparisons, in the same order, that `withEmail` and `withPassword` make.
        if (!(await w.match(typed, saved)) && f?.local_override != null)
          await w.match(typed, String(f.local_override))
      },
      () => this.signIn(data, this.current(connection), source, options),
    )
  }

  /** `startSession` without blocking the hub while the PIN's verifier is computed. */
  startSessionAsync(connection: Connection, pin: string) {
    const who = `device:${connection.deviceId}`
    return this.warmed(
      [who],
      () => this.warmPin(who, pin),
      () => this.startSession(this.current(connection), pin),
    )
  }

  /** `authorize` without blocking the hub while the supervisor's PIN verifier is computed. */
  authorizeAsync(connection: Connection, data: Parameters<AccessService['authorize']>[1]) {
    const who = `device:${connection.deviceId}`
    return this.warmed(
      [who],
      () => this.warmPin(who, data.pin),
      () => this.authorize(this.current(connection), data),
    )
  }

  /**
   * `changeLocalPassword` without blocking the hub while the two scrypt run. With `session` (the
   * route's), it is checked again right before the change: closed from the panel or with its device
   * retired while scrypt ran, nothing changes.
   */
  changeLocalPasswordAsync(
    userId: string,
    current: string,
    password: string,
    keepSession: string,
    session?: { connection: Connection; sessionId: string; secret: string },
  ) {
    return this.warmed(
      [`change:${userId}`],
      async (w) => {
        const f = this.db
          .prepare(
            `SELECT password_hash, local_override FROM user_credentials
             WHERE restaurant_id = ? AND user_id = ? AND current = 1`,
          )
          .get(this.restaurantId, userId)
        if (!f) return
        const typed = current.slice(0, PASSWORD_MAX_LENGTH)
        const ok =
          (await w.match(typed, String(f.password_hash))) ||
          (f.local_override != null && (await w.match(typed, String(f.local_override))))
        if (ok && isValidPassword(password)) await w.hash(password)
      },
      () => {
        if (session) {
          const still = this.sessionUser(this.current(session.connection), session)
          if (!still.ok) return still
          if (still.userId !== userId) return error('invalid_session', 'Esa sesión ya no es tuya')
        }
        return this.changeLocalPassword(userId, current, password, keepSession)
      },
    )
  }

  /**
   * Runs `job` (synchronous) with the verifiers of `passwords` computed first off the event loop:
   * setting a temporary password from the register (`setEmail`, `setLocalOverride`) then does not
   * block the hub. A password the job does not use is simply dropped.
   */
  prehashed<T>(passwords: readonly string[], job: () => T): Promise<T> {
    return this.warmed(
      [],
      async (w) => {
        for (const p of passwords) await w.hash(p)
      },
      job,
    )
  }

  /**
   * The credentials the shared editing rules create, with their scrypt computed first off the
   * event loop (the register's staff screen): a few free PINs with their verifiers, and the
   * verifier of each password in `data`. Whatever the rules ask beyond that is computed blocking,
   * as `editSecrets`.
   */
  async prepareEditSecrets(data: unknown): Promise<Secrets> {
    const pins: string[] = []
    for (let i = 0; i < 3; i++) {
      const pin = generatePin()
      await this.pinOfAsync(pin)
      pins.push(pin)
    }
    const hashes = new Map<string, string[]>()
    for (const password of passwordsIn(data)) {
      const hash = await passwordHashAsync(password, this.passwordCost)
      hashes.set(password, [...(hashes.get(password) ?? []), hash])
    }
    const fallback = this.editSecrets()
    return {
      newPin: () => pins.shift() ?? fallback.newPin(),
      pinVerifier: (pin) => this.pinOf(pin),
      passwordHash: (password) => hashes.get(password)?.shift() ?? fallback.passwordHash(password),
    }
  }

  /** How many stored PINs are still the old HMAC that this key could not convert. */
  unconvertedPins(): number {
    return this.db
      .prepare(
        "SELECT user_id FROM user_credentials WHERE restaurant_id = ? AND pin_hash NOT LIKE 'scrypt$%'",
      )
      .all(this.restaurantId).length
  }

  // ── Devices ──────────────────────────────────────────────────────────

  /** Token → device (the floor's `Authenticator`). `null` if it does not exist or was archived. */
  authenticate = (token: string): Connection | null => {
    const row = this.db
      .prepare(
        `SELECT d.id, d.type, d.revoked_at FROM device_credentials c
         JOIN devices d ON d.id = c.device_id
         WHERE c.restaurant_id = ? AND c.token_hash = ? AND d.active = 1`,
      )
      .get(this.restaurantId, secretHash(token))
    if (!row) return null
    return {
      deviceId: String(row.id),
      type: String(row.type) as DeviceType,
      revokedAt: row.revoked_at === null ? null : String(row.revoked_at),
    }
  }

  /**
   * The device as it is now (Codex, closing of phase 1): after waiting for scrypt it may have been
   * retired or changed type. A device gone from the base keeps what it was, retired.
   */
  private current<C extends Connection | null>(connection: C): C {
    if (!connection) return connection
    const row = this.db
      .prepare('SELECT type, revoked_at, active FROM devices WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, connection.deviceId)
    if (row?.active !== 1)
      return { ...connection, revokedAt: connection.revokedAt ?? this.clock() } as C
    return {
      ...connection,
      type: String(row.type) as DeviceType,
      revokedAt: row.revoked_at === null ? null : String(row.revoked_at),
    } as C
  }

  /**
   * An admin approves pairing a new device (the kitchen screen) from the register, with their open
   * session (ADR-019: the system administrator has no PIN). Returns the single-use code for the QR.
   */
  createPairing(
    data: { sessionId: string; secret: string; name: string; type: string },
    connection: Connection,
  ): { ok: true; code: string; expiresAt: string } | AccessError {
    const name = data.name.trim()
    if (name.length === 0 || name.length > 60)
      return error('invalid_data', 'El nombre del equipo debe tener entre 1 y 60 letras')
    if (!DEVICE_TYPES.includes(data.type as DeviceType))
      return error('invalid_data', 'Tipo de equipo desconocido')
    const admin = this.userWithPermission(connection, data, 'manage_devices')
    if (!admin.ok)
      return admin.code === 'no_permission'
        ? error('no_permission', SESSION_WITHOUT_DEVICES)
        : admin

    const now = Date.parse(this.clock())
    for (const [code, e] of this.pairings) if (e.expiresAt <= now) this.pairings.delete(code)
    const code = newPairingCode()
    const expiresAt = now + CODE_TTL_MS
    this.pairings.set(code, {
      name,
      type: data.type as DeviceType,
      expiresAt,
      approvedBy: admin.userId,
    })
    return { ok: true, code, expiresAt: new Date(expiresAt).toISOString() }
  }

  /**
   * The device exchanges the QR code for its own token. The token is shown only this time.
   * `source` (the IP) sets the wait: with 8 letters out of 31 possible, guessing a current code in
   * 5 minutes is impossible, but there is no reason to allow unlimited tries.
   */
  pair(
    code: string,
    source: string,
  ): { ok: true; deviceId: string; token: string; name: string; type: DeviceType } | AccessError {
    const who = `ip:${source}`
    const delay = this.attempts.waitMs(who)
    if (delay > 0) return wait(delay)
    const normalized = code.trim().toUpperCase()
    const e = this.pairings.get(normalized)
    const now = this.clock()
    if (!e || e.expiresAt <= Date.parse(now)) {
      if (e) this.pairings.delete(normalized)
      return error(
        'invalid_code',
        'Código vencido o inválido: pide uno nuevo en la caja',
        this.attempts.failure(who),
      )
    }
    this.pairings.delete(normalized)

    const { deviceId, token } = inTransaction(this.db, () =>
      this.registerDevice(e.name, e.type, e.approvedBy, now),
    )
    return { ok: true, deviceId, token, name: e.name, type: e.type }
  }

  /**
   * Removes a device (stolen, damaged, from someone who left). From now on it receives nothing from
   * the floor; whatever it had pending from before goes to quarantine.
   */
  revokeDevice(
    connection: Connection,
    data: { sessionId: string; secret: string; deviceId: string },
  ): { ok: true; revokedAt: string } | AccessError {
    const session = this.activeSession(connection, data.sessionId, data.secret)
    if (!session.ok) return session
    if (!this.hasPermission(session.userId, 'manage_devices'))
      return error('no_permission', 'Solo un administrador puede retirar equipos')
    if (data.deviceId === connection.deviceId)
      return error('invalid_data', 'No puedes retirar el equipo desde el que estás')

    const row = this.db
      .prepare('SELECT revoked_at FROM devices WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, data.deviceId)
    if (!row) return error('invalid_data', 'Ese equipo no existe')
    if (row.revoked_at !== null) return { ok: true, revokedAt: String(row.revoked_at) }

    const now = this.clock()
    inTransaction(this.db, () => {
      const max = this.db
        .prepare('SELECT coalesce(max(sequence), 0) AS m FROM events WHERE restaurant_id = ?')
        .get(this.restaurantId)
      updateVersioned(
        this.db,
        'devices',
        this.restaurantId,
        data.deviceId,
        { revoked_at: now, revocation_sequence: Number(max?.m ?? 0) },
        { userId: session.userId, deviceId: connection.deviceId },
        now,
      )
      this.closeSessions('device_id = ?', data.deviceId, now)
      // A removed screen takes its technical user with it: it no longer marks anything.
      const screen = this.screenUser(data.deviceId)
      if (screen)
        updateVersioned(
          this.db,
          'users',
          this.restaurantId,
          screen,
          { active: 0 },
          { userId: session.userId, deviceId: connection.deviceId },
          now,
        )
    })
    this.onRevoke?.(data.deviceId, now)
    return { ok: true, revokedAt: now }
  }

  /**
   * For actions that are not events (editing the catalog): the session must belong to this device,
   * be open and its user must have the permission. Returns who is acting.
   */
  userWithPermission(
    connection: Connection,
    data: { sessionId: string; secret: string },
    permission: Permission,
  ): { ok: true; userId: string } | AccessError {
    const session = this.activeSession(connection, data.sessionId, data.secret)
    if (!session.ok) return session
    if (!this.hasPermission(session.userId, permission))
      return error('no_permission', 'Tu rol no tiene permiso para esto')
    return { ok: true, userId: session.userId }
  }

  // ── Kitchen screen (ADR-015) ─────────────────────────────────────────

  /**
   * The admin turns the device they are on into a kitchen screen for those stations. Their
   * session is closed and the device keeps one for a technical user of its own for the screen,
   * which only marks ready and sold out and never signs in with PIN or password. Repeating it
   * changes the name and stations of the same screen.
   */
  convertToScreen(
    connection: Connection,
    data: { sessionId: string; secret: string; name: string; stationIds: string[] },
  ):
    | { ok: true; sessionId: string; secret: string; user: SessionUser; permissions: Permission[] }
    | AccessError {
    const session = this.activeSession(connection, data.sessionId, data.secret)
    if (!session.ok) return session
    if (!this.hasPermission(session.userId, 'manage_devices'))
      return error('no_permission', 'Solo un administrador puede convertir un equipo en pantalla')
    const name = data.name.trim().slice(0, 60)
    if (!name) return error('invalid_data', 'Ponle un nombre a la pantalla')
    const stations = [...new Set(data.stationIds)]
    if (stations.length === 0) return error('invalid_data', 'Elige al menos una estación')
    for (const id of stations) {
      const exists = this.db
        .prepare('SELECT 1 FROM stations WHERE restaurant_id = ? AND id = ? AND active = 1')
        .get(this.restaurantId, id)
      if (!exists) return error('invalid_data', 'Esa estación no existe')
    }

    const now = this.clock()
    const author = { userId: session.userId, deviceId: connection.deviceId }
    return inTransaction(this.db, () => {
      updateVersioned(
        this.db,
        'devices',
        this.restaurantId,
        connection.deviceId,
        { type: 'kds', name, station_ids: JSON.stringify(stations) },
        author,
        now,
      )
      this.typeChangedLater(connection.deviceId)
      const roleId = this.screenRole(author, now)
      let userId = this.screenUser(connection.deviceId)
      if (userId)
        updateVersioned(
          this.db,
          'users',
          this.restaurantId,
          userId,
          { name, active: 1 },
          author,
          now,
        )
      else
        userId = insertVersioned(
          this.db,
          'users',
          this.restaurantId,
          { name, role_id: roleId, screen: 1 },
          author,
          now,
        )
      const opened = this.openSession(connection.deviceId, userId, now)
      return {
        ok: true as const,
        ...opened,
        user: { id: userId, name, role: 'Pantalla de cocina' },
        permissions: this.permissionsOf(userId),
      }
    })
  }

  /** A screen's technical user: the one from any of its sessions. */
  screenUser(deviceId: string): string | null {
    const f = this.db
      .prepare(
        `SELECT u.id FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.restaurant_id = ? AND s.device_id = ? AND u.screen = 1
         ORDER BY s.start DESC LIMIT 1`,
      )
      .get(this.restaurantId, deviceId)
    return f ? String(f.id) : null
  }

  /** The hidden role for screens (created the first time), with `SCREEN_PERMISSIONS`. */
  private screenRole(author: Author, now: string): string {
    const f = this.db
      .prepare(
        'SELECT id FROM roles WHERE restaurant_id = ? AND hidden = 1 ORDER BY created_at LIMIT 1',
      )
      .get(this.restaurantId)
    if (f) return String(f.id)
    const roleId = insertVersioned(
      this.db,
      'roles',
      this.restaurantId,
      { name: 'Pantalla de cocina', system: 1, hidden: 1 },
      author,
      now,
    )
    for (const permission of SCREEN_PERMISSIONS)
      insertVersioned(
        this.db,
        'role_permissions',
        this.restaurantId,
        { role_id: roleId, permission },
        author,
        now,
      )
    return roleId
  }

  // ── Sign in (ADR-013) ────────────────────────────────────────────────

  /**
   * Sign in from any browser on the network, without pairing it first. Waiters and supervisors
   * sign in with PIN; everyone else with the email and password of their Faro account (ADR-019), or
   * with their username while they still have one from before. Without a token (`connection` null),
   * on success the hub registers the browser as a device and gives it its token; the attempt wait
   * then goes by IP (`source`). With a password the device becomes a register device: it can charge
   * from there if the role allows it.
   */
  signIn(
    data: InputData,
    connection: Connection | null,
    source: string,
    options: { leaveScreen?: boolean } = {},
  ): SignInResult | AccessError {
    if (options.leaveScreen && connection?.type !== 'kds')
      return error('invalid_data', 'Este equipo ya no es pantalla de cocina')
    if (connection?.revokedAt) return error('revoked_device', 'Este equipo fue retirado')
    const who = connection ? `device:${connection.deviceId}` : `ip:${source}`
    const r =
      'pin' in data
        ? this.withPin(who, data.pin, (u) => this.signsInWithPin(u.id), WRONG_PIN)
        : 'email' in data
          ? this.withEmail(who, data.email, data.password)
          : this.withPassword(who, data.user, data.password)
    if (!r.ok) return r
    if (this.isBlocked(r.user.id)) return error('blocked', BLOCKED)
    const mustChangePassword = 'mustChange' in r && r.mustChange === true
    const needsConfirmation =
      'email' in data && this.accountOf(r.user.id).link === 'needs_confirmation'

    // Only someone who can charge makes the device a register: payments and closes come from there.
    const permissions = this.permissionsOf(r.user.id)
    const charges = !('pin' in data) && permissions.some((p) => CHECKOUT_PERMISSIONS.has(p))
    // A kitchen screen stops being one from the tablet itself, with the password of whoever manages
    // the devices (closing of phase 1): it becomes a phone or a register again, without retiring it.
    const leavesScreen = options.leaveScreen === true
    if (leavesScreen && ('pin' in data || !permissions.includes('manage_devices')))
      return error(
        'no_permission',
        'Solo quien administra los equipos saca esta tablet de pantalla, con su correo y contraseña',
      )
    // A temporary password is changed first: nothing administrative is done with it (as with events).
    if (leavesScreen && this.passwordChangeRequired(r.user.id))
      return error(
        'must_change_password',
        'Primero cambia tu contraseña temporal desde la caja; después saca esta tablet de pantalla',
      )
    const now = this.clock()
    return inTransaction(this.db, () => {
      let device: NewDevice | null = null
      let deviceId: string
      let type: DeviceType
      if (connection) {
        deviceId = connection.deviceId
        type = connection.type
        if (leavesScreen) {
          type = charges ? 'register' : 'waiter'
          updateVersioned(
            this.db,
            'devices',
            this.restaurantId,
            deviceId,
            { type, station_ids: null },
            { userId: r.user.id, deviceId },
            now,
          )
          this.typeChangedLater(deviceId)
          // Its technical user goes with it, as when it is retired; converting again brings it back.
          const screen = this.screenUser(deviceId)
          if (screen)
            updateVersioned(
              this.db,
              'users',
              this.restaurantId,
              screen,
              { active: 0 },
              { userId: r.user.id, deviceId },
              now,
            )
        } else if (charges && type === 'waiter') {
          type = 'register'
          updateVersioned(
            this.db,
            'devices',
            this.restaurantId,
            deviceId,
            { type },
            { userId: r.user.id, deviceId },
            now,
          )
          this.typeChangedLater(deviceId)
        }
      } else {
        type = charges ? 'register' : 'waiter'
        const name = `Equipo de ${r.user.name}`.slice(0, 60)
        const fresh = this.registerDevice(name, type, r.user.id, now)
        deviceId = fresh.deviceId
        device = { ...fresh, name, type }
      }
      const session = this.openSession(deviceId, r.user.id, now, {
        localOverride: 'override' in r && r.override === true,
      })
      return {
        ok: true,
        device,
        type,
        ...session,
        user: r.user,
        permissions,
        mustChangePassword,
        needsConfirmation,
      }
    })
  }

  /**
   * Whether that person can sign in with just their PIN: they have neither email nor username and
   * their role has no permission that requires an email (`EMAIL_PERMISSIONS`).
   */
  signsInWithPin(userId: string): boolean {
    return (
      !this.hasPassword(userId) && !this.permissionsOf(userId).some((p) => EMAIL_PERMISSIONS.has(p))
    )
  }

  // ── Sessions ─────────────────────────────────────────────────────────

  /**
   * Opens a session with the PIN. Closes any session on that device: typing another PIN switches
   * user instantly. The secret is handed over only this time; the device signs the session's
   * events with it, and forgets it when closing the session.
   */
  startSession(
    connection: Connection,
    pin: string,
  ):
    | { ok: true; sessionId: string; secret: string; user: SessionUser; permissions: Permission[] }
    | AccessError {
    if (connection.revokedAt) return error('revoked_device', 'Este equipo fue retirado')
    // Someone with a username signs in with their password: their PIN only authorizes (ADR-013).
    const r = this.withPin(
      `device:${connection.deviceId}`,
      pin,
      (u) => this.signsInWithPin(u.id),
      WRONG_PIN,
    )
    if (!r.ok) return r
    if (this.isBlocked(r.user.id)) return error('blocked', BLOCKED)
    const session = inTransaction(this.db, () =>
      this.openSession(connection.deviceId, r.user.id, this.clock()),
    )
    return { ok: true, ...session, user: r.user, permissions: this.permissionsOf(r.user.id) }
  }

  /** Closes any session on the device and opens another (inside a transaction). */
  /**
   * `localOverride`: opened with a temporary password of this PC alone (`local_override`), not with
   * the Faro one. When that password is forgotten, refused or expires, the session closes.
   */
  private openSession(
    deviceId: string,
    userId: string,
    now: string,
    options: { localOverride?: boolean } = {},
  ) {
    const sessionId = newId()
    const secret = this.secretOf(sessionId)
    this.closeSessions('device_id = ?', deviceId, now)
    this.db
      .prepare(
        `INSERT INTO sessions (id, restaurant_id, user_id, device_id, secret_hash, start, last_used,
                               local_override)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        this.restaurantId,
        userId,
        deviceId,
        secretHash(secret),
        now,
        now,
        options.localOverride ? 1 : 0,
      )
    return { sessionId, secret }
  }

  /**
   * The temporary password of this PC alone no longer counts: the sessions opened with it close
   * (they never proved the Faro password). `keep`: the session where the person just proved it
   * (changing or confirming their password) stays, as an ordinary one.
   */
  private endOverrideSessions(userId: string, now: string, keep: string | null = null) {
    const closed = this.db
      .prepare(
        `SELECT id FROM sessions WHERE restaurant_id = ? AND user_id = ?
           AND local_override = 1 AND closed_at IS NULL AND id IS NOT ?`,
      )
      .all(this.restaurantId, userId, keep)
      .map((r) => String(r.id))
    this.db
      .prepare(
        `UPDATE sessions SET closed_at = ? WHERE restaurant_id = ? AND user_id = ?
           AND local_override = 1 AND closed_at IS NULL AND id IS NOT ?`,
      )
      .run(now, this.restaurantId, userId, keep)
    // Their devices leave them now, not on their next request (Codex, 1.15). After the
    // transaction this runs in: a rolled-back close tells no one.
    if (closed.length > 0) queueMicrotask(() => this.sessionsClosed(closed))
    if (keep !== null)
      this.db
        .prepare('UPDATE sessions SET local_override = 0 WHERE restaurant_id = ? AND id = ?')
        .run(this.restaurantId, keep)
  }

  closeSession(
    connection: Connection,
    data: { sessionId: string; secret: string },
  ): { ok: true } | AccessError {
    const session = this.activeSession(connection, data.sessionId, data.secret, {
      allowMustChange: true,
    })
    if (!session.ok) return session
    this.closeSessions('id = ?', data.sessionId, this.clock())
    return { ok: true }
  }

  /**
   * Closes a session of this device that it closed without connection (closing of phase 1). The
   * proof is the hash the hub keeps of the secret: it closes that session and nothing else. Already
   * closed (expired, closed from the panel): fine, nothing to do.
   */
  closeSessionLater(
    connection: Connection,
    data: { sessionId: string; proof: string },
  ): { ok: true } | AccessError {
    const row = this.db
      .prepare(
        'SELECT secret_hash, closed_at FROM sessions WHERE restaurant_id = ? AND id = ? AND device_id = ?',
      )
      .get(this.restaurantId, data.sessionId, connection.deviceId)
    if (!row || !sameHash(String(row.secret_hash), data.proof))
      return error('invalid_session', 'Esa sesión no es de este equipo')
    if (row.closed_at === null) this.closeSessions('id = ?', data.sessionId, this.clock())
    return { ok: true }
  }

  // ── Supervisor authorization ─────────────────────────────────────────

  /**
   * The supervisor types their PIN on the waiter's device, without closing the waiter's session.
   * The hub issues a single-use approval for the exact event being authorized: the device sends
   * its `fingerprint` (`authorizableFingerprint`) and the approval is only valid for that content,
   * from that session. ADR-019: only a PIN of someone who signs in with PIN (the supervisor), and
   * only for `AUTHORIZABLE_PERMISSIONS`; whoever has an email acts from their own session instead.
   */
  authorize(
    connection: Connection,
    data: {
      sessionId: string
      secret: string
      pin: string
      action: string
      aggregateId: string
      eventId: string
      fingerprint: string
    },
  ): { ok: true; authorizationId: string; supervisor: { id: string; name: string } } | AccessError {
    const session = this.activeSession(connection, data.sessionId, data.secret)
    if (!session.ok) return session
    const action = data.action
    if (!isPermission(action)) return error('invalid_data', 'Acción desconocida')
    if (!AUTHORIZABLE_PERMISSIONS.has(action))
      return error('invalid_data', 'Esa acción no se autoriza con PIN')
    if (!/^[0-9a-f]{64}$/.test(data.fingerprint))
      return error('invalid_data', 'Falta la huella del evento')

    // Typing one's own PIN does not authorize, and counts as one more attempt: otherwise,
    // alternating one's own PIN with other people's PINs would avoid the wait.
    const r = this.withPin(
      `device:${connection.deviceId}`,
      data.pin,
      (u) =>
        u.id !== session.userId && this.signsInWithPin(u.id) && this.hasPermission(u.id, action),
      PIN_WITHOUT_PERMISSION,
    )
    if (!r.ok) {
      const own = isWellFormedPin(data.pin) && this.userByPin(data.pin)?.id === session.userId
      return own
        ? error('self_authorization', 'Otra persona con el permiso debe escribir su PIN')
        : r
    }

    const already = this.db
      .prepare('SELECT 1 FROM authorizations WHERE restaurant_id = ? AND event_id = ?')
      .get(this.restaurantId, data.eventId)
    if (already) return error('already_authorized', 'Esa acción ya tiene una autorización')

    const authorizationId = newId()
    this.db
      .prepare(
        `INSERT INTO authorizations (id, restaurant_id, supervisor_id, action, aggregate_id, event_id,
           issued_at, content_hash, session_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        authorizationId,
        this.restaurantId,
        r.user.id,
        action,
        data.aggregateId,
        data.eventId,
        this.clock(),
        data.fingerprint,
        data.sessionId,
      )
    return { ok: true, authorizationId, supervisor: { id: r.user.id, name: r.user.name } }
  }

  // ── Event access control (AccessControl) ─────────────────────────────

  verify(connection: Connection, event: NewEvent, order: OrderState | null): AccessVerdict {
    const deny = (reason: string): AccessVerdict => ({ ok: false, reason })
    // Something the event did before an admin change (archiving the user, removing a permission)
    // is not lost: the manager reviews it.
    const review = (reason: string): AccessVerdict => ({ ok: false, reason, quarantine: true })

    if (!event.session_id) return deny('no_session')
    const session = this.db
      .prepare('SELECT * FROM sessions WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, event.session_id)
    if (!session) return review('unknown_session')
    if (session.device_id !== connection.deviceId) return deny('foreign_session')
    if (session.user_id !== event.user_id) return deny('user_mismatch')
    // The signature proves it was created by whoever had the session open, not someone else using
    // its `session_id`.
    const signature = signEvent(event, this.secretOf(event.session_id))
    if (!event.signature || !constantTimeEqual(event.signature, signature))
      return Date.parse(String(session.start)) < this.keyFrom
        ? review('password_changed')
        : deny('invalid_signature')

    // The session is judged at the event's time: what was done offline while it was open counts.
    const time = Date.parse(event.hub_estimated_time)
    if (time < Date.parse(String(session.start)) - CLOCK_TOLERANCE_MS) return deny('session_closed')
    if (
      session.closed_at !== null &&
      time > Date.parse(String(session.closed_at)) + CLOCK_TOLERANCE_MS
    )
      return deny('session_closed')
    const change = this.lastChangeOf(event.user_id)
    if (!this.isUserActive(event.user_id))
      return time < change ? review('user_archived') : deny('user_inactive')
    // Blocked (task 1.11d): what they did before the block (offline) is reviewed, not lost.
    const blockedAt = this.blockedAt(event.user_id)
    if (blockedAt !== null) return time < blockedAt ? review('user_blocked') : deny('user_blocked')
    // Unblocked since: a session the block closed still says so, and what was done in it before
    // the block (after it, `session_closed` above) is reviewed all the same.
    if (session.closed_by_block === 1) return review('user_blocked')

    // A temporary password and the cloud answers: they can only change it. What they did is kept
    // for review, not lost (it may have been done before the internet came back).
    if (this.passwordChangeRequired(event.user_id)) return review('must_change_password')

    const permission = permissionFor(event, order)
    if (!permission) return deny('hub_only')
    // The stored type, not the connection's: signing in with a password makes an already
    // connected phone a register device (ADR-013).
    if (ONLY_FROM_REGISTER.has(event.type) && this.typeOf(connection) !== 'register')
      return deny('register_only')
    if (this.hasPermission(event.user_id, permission))
      return { ok: true, authorizedById: null, authorizationId: null }

    if (!event.authorization_id)
      return time < change ? review('permissions_changed') : deny('no_permission')
    const a = this.db
      .prepare('SELECT * FROM authorizations WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, event.authorization_id)
    if (
      !a ||
      !(a.remote_request_id === null
        ? this.approvalIsValid(a, event, permission, time)
        : this.remoteApprovalIsValid(a, event, permission, time, order))
    )
      return deny('invalid_authorization')
    return { ok: true, authorizedById: String(a.supervisor_id), authorizationId: String(a.id) }
  }

  recordUse(event: NewEvent, verdict: Extract<AccessVerdict, { ok: true }>) {
    const now = this.clock()
    // What is received also counts as session use (never later than the hub's time).
    const time = new Date(
      Math.min(Date.parse(event.hub_estimated_time), Date.parse(now)),
    ).toISOString()
    this.db
      .prepare(
        'UPDATE sessions SET last_used = max(last_used, ?) WHERE restaurant_id = ? AND id = ?',
      )
      .run(time, this.restaurantId, event.session_id)
    if (verdict.authorizationId)
      this.db
        .prepare(
          'UPDATE authorizations SET used_at = ? WHERE restaurant_id = ? AND id = ? AND used_at IS NULL',
        )
        .run(now, this.restaurantId, verdict.authorizationId)
  }

  // ── Users ────────────────────────────────────────────────────────────

  /**
   * Creates a person. Without email nor username they get a new PIN, returned only this time (it
   * is not stored in clear); with an email (ADR-019), no PIN: `password` is their temporary one.
   */
  createUser(data: UserData, author: Author = SYSTEM): { userId: string; pin: string | null } {
    return inTransaction(this.db, () => this.insertUser(data, author))
  }

  /** Like `createUser`, inside a transaction the caller already opened. */
  insertUser(data: UserData, author: Author = SYSTEM): { userId: string; pin: string | null } {
    const name = data.name.trim()
    if (name.length === 0 || name.length > 60)
      throw new DataError('El nombre debe tener entre 1 y 60 letras')
    const role = this.db
      .prepare('SELECT 1 FROM roles WHERE restaurant_id = ? AND id = ? AND active = 1')
      .get(this.restaurantId, data.roleId)
    if (!role) throw new DataError('Ese rol no existe o está archivado')

    const now = this.clock()
    const userId = insertVersioned(
      this.db,
      'users',
      this.restaurantId,
      { name, role_id: data.roleId },
      author,
      now,
      data.id,
    )
    if (data.email !== undefined) {
      this.insertEmailCredential(userId, data.email, data.password ?? '', now)
      return { userId, pin: null }
    }
    if (data.user !== undefined && data.password !== undefined) {
      // A username from before ADR-019 (or a hub created without the cloud): no PIN.
      const user = this.validUsername(userId, data.user)
      this.requirePassword(data.password)
      this.db
        .prepare(
          `INSERT INTO user_credentials (user_id, restaurant_id, username, password_hash,
             password_changed_at) VALUES (?, ?, ?, ?, ?)`,
        )
        .run(userId, this.restaurantId, user, passwordHash(data.password, this.passwordCost), now)
      return { userId, pin: null }
    }
    const pin = this.freePin()
    this.db
      .prepare(
        `INSERT INTO user_credentials (user_id, restaurant_id, pin_hash, pin_generated_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(userId, this.restaurantId, this.pinOf(pin), now)
    return { userId, pin }
  }

  private insertEmailCredential(userId: string, email: string, password: string, now: string) {
    const address = this.validEmail(userId, email)
    this.requirePassword(password)
    this.db
      .prepare(
        `INSERT INTO user_credentials (user_id, restaurant_id, email, account_link, password_hash,
           password_changed_at, must_change_password) VALUES (?, ?, ?, 'pending', ?, ?, 1)`,
      )
      .run(userId, this.restaurantId, address, passwordHash(password, this.passwordCost), now)
  }

  /** The email as stored, if it is one and nobody else current in this restaurant has it. */
  private validEmail(userId: string, email: string): string {
    const address = normalizeEmail(email)
    if (!address) throw new DataError('Escribe un correo válido, como ana@turestaurante.co')
    const taken = this.db
      .prepare(
        `SELECT 1 FROM user_credentials WHERE restaurant_id = ? AND email = ?
           AND current = 1 AND user_id <> ?`,
      )
      .get(this.restaurantId, address, userId)
    if (taken) throw new DataError(`Ya hay alguien con el correo «${address}»`)
    return address
  }

  private validUsername(userId: string, user: string): string {
    const name = normalizeUsername(user)
    if (!name)
      throw new DataError(
        'El usuario lleva de 3 a 40 letras (sin tildes ni espacios), números, punto o guion',
      )
    const taken = this.db
      .prepare(
        `SELECT 1 FROM user_credentials WHERE restaurant_id = ? AND username = ?
           AND current = 1 AND user_id <> ?`,
      )
      .get(this.restaurantId, name, userId)
    if (taken) throw new DataError(`Ya hay alguien con el usuario «${name}»`)
    return name
  }

  private requirePassword(password: string) {
    if (!isValidPassword(password))
      throw new DataError(`La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`)
  }

  /**
   * Gives the person an email and a temporary password (ADR-019): from then on they sign in with
   * them, with no PIN and no username, and must change the password. Their account goes up to the
   * cloud (`pending`). Closes their sessions.
   */
  setEmail(userId: string, email: string, temporaryPassword: string) {
    inTransaction(this.db, () => this.assignEmail(userId, email, temporaryPassword))
  }

  /** Like `setEmail`, inside a transaction the caller already opened. */
  assignEmail(userId: string, email: string, temporaryPassword: string) {
    const address = this.validEmail(userId, email)
    this.requirePassword(temporaryPassword)
    const now = this.clock()
    const change = this.db
      .prepare(
        `UPDATE user_credentials SET email = ?, account_link = 'pending', username = NULL,
           pin_hash = NULL, pin_generated_at = NULL, password_hash = ?, password_changed_at = ?,
           must_change_password = 1, local_override = NULL, local_override_kind = NULL,
           cloud_password_at = NULL
         WHERE restaurant_id = ? AND user_id = ?`,
      )
      .run(address, this.hashOf(temporaryPassword), now, this.restaurantId, userId)
    if (Number(change.changes) === 0) {
      // Someone from before without a credential row (a technical user cannot get here).
      this.insertEmailCredential(userId, address, temporaryPassword, now)
    }
    this.closeSessions('user_id = ?', userId, now)
  }

  /**
   * Sets or changes the username and password of someone from before ADR-019 (from then on they
   * sign in with them and have no PIN). Closes their sessions: whoever knew the old password must
   * not stay signed in. Throws an error with an on-screen message if the username is invalid or
   * taken, or the password is too short.
   */
  assignPassword(userId: string, user: string, password: string) {
    inTransaction(this.db, () => this.setPassword(userId, user, password))
  }

  /** Like `assignPassword`, inside a transaction the caller already opened. */
  setPassword(userId: string, user: string, password: string) {
    const name = this.validUsername(userId, user)
    this.requirePassword(password)
    if (this.emailOf(userId) !== null)
      throw new DataError('Esta persona entra con su correo: cámbiale la contraseña desde Faro')
    const now = this.clock()
    const change = this.db
      .prepare(
        `UPDATE user_credentials SET username = ?, password_hash = ?, password_changed_at = ?,
           pin_hash = NULL, pin_generated_at = NULL WHERE restaurant_id = ? AND user_id = ?`,
      )
      .run(name, passwordHash(password, this.passwordCost), now, this.restaurantId, userId)
    if (Number(change.changes) === 0) throw new Error('Ese usuario no tiene credencial')
    this.closeSessions('user_id = ?', userId, now)
  }

  /**
   * Removes email, username and password: from then on they sign in with a new PIN, returned only
   * this time. Closes their sessions.
   */
  removePassword(userId: string): string {
    const now = this.clock()
    return inTransaction(this.db, () => {
      const pin = this.freePin()
      this.db
        .prepare(
          `UPDATE user_credentials SET pin_hash = ?, pin_generated_at = ?, username = NULL,
             email = NULL, account_link = 'local', password_hash = NULL, password_changed_at = ?,
             must_change_password = 0, local_override = NULL, local_override_kind = NULL,
             cloud_password_at = NULL
           WHERE restaurant_id = ? AND user_id = ?`,
        )
        .run(this.pinOf(pin), now, now, this.restaurantId, userId)
      this.closeSessions('user_id = ?', userId, now)
      return pin
    })
  }

  /** The username that person signs in with (from before ADR-019), or `null`. */
  userOf(userId: string): string | null {
    const f = this.db
      .prepare('SELECT username FROM user_credentials WHERE restaurant_id = ? AND user_id = ?')
      .get(this.restaurantId, userId)
    return f?.username == null ? null : String(f.username)
  }

  /** The email that person signs in with, or `null` (they sign in with PIN or username). */
  emailOf(userId: string): string | null {
    const f = this.db
      .prepare('SELECT email FROM user_credentials WHERE restaurant_id = ? AND user_id = ?')
      .get(this.restaurantId, userId)
    return f?.email == null ? null : String(f.email)
  }

  /** How that person's account stands, for the staff screen. */
  accountOf(userId: string): {
    link: AccountLink
    mustChange: boolean
    onlyThisPc: boolean
  } {
    const f = this.db
      .prepare(
        `SELECT account_link, must_change_password, local_override FROM user_credentials
         WHERE restaurant_id = ? AND user_id = ?`,
      )
      .get(this.restaurantId, userId)
    return {
      link: (f?.account_link ?? 'local') as AccountLink,
      mustChange: f?.must_change_password === 1,
      onlyThisPc: f?.local_override != null,
    }
  }

  /** Whether that person signs in with a password (email, or a username from before). */
  hasPassword(userId: string): boolean {
    return this.userOf(userId) !== null || this.emailOf(userId) !== null
  }

  /**
   * Whether the register still takes username and password (ADR-019): while someone active has a
   * username and no email. Once everyone has an email, it stops.
   */
  takesUsernames(): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM user_credentials c JOIN users u ON u.id = c.user_id AND u.active = 1
           WHERE c.restaurant_id = ? AND c.current = 1 AND c.username IS NOT NULL LIMIT 1`,
        )
        .get(this.restaurantId) !== undefined
    )
  }

  /**
   * A temporary password set without internet (ADR-019): it works only on this PC, until the cloud
   * is reachable again, and the person is asked to change it. Their other password keeps working.
   * Closes their sessions.
   */
  setLocalOverride(userId: string, temporaryPassword: string, kind: LocalOverrideKind = 'staff') {
    this.requirePassword(temporaryPassword)
    if (this.emailOf(userId) === null) throw new DataError('Esta persona no entra con correo')
    const now = this.clock()
    inTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE user_credentials SET local_override = ?, local_override_kind = ?
           WHERE restaurant_id = ? AND user_id = ?`,
        )
        .run(this.hashOf(temporaryPassword), kind, this.restaurantId, userId)
      this.closeSessions('user_id = ?', userId, now)
    })
  }

  /**
   * The cloud's password for that person's account (ADR-019): from then on it is the one that
   * works here, also without internet. Only a newer one replaces what this PC has; if the verifier
   * changed, their sessions are closed (whoever knew the old one must not stay signed in).
   * Returns whether something changed.
   */
  applyCloudPassword(userId: string, cloud: CloudPassword, options: { keepSession?: string } = {}) {
    const now = this.clock()
    return inTransaction(this.db, () => {
      const f = this.db
        .prepare(
          `SELECT email, password_hash, cloud_password_at, account_link, must_change_password
           FROM user_credentials WHERE restaurant_id = ? AND user_id = ?`,
        )
        .get(this.restaurantId, userId)
      if (!f || f.email === null) return false
      const known = f.cloud_password_at === null ? 0 : Date.parse(String(f.cloud_password_at))
      if (f.account_link === 'linked' && Date.parse(cloud.changedAt) < known) return false
      const changed = f.password_hash !== cloud.verifier
      if (
        !changed &&
        f.account_link === 'linked' &&
        (f.must_change_password === 1) === cloud.mustChange &&
        f.cloud_password_at === cloud.changedAt
      )
        return false
      this.db
        .prepare(
          `UPDATE user_credentials SET account_link = 'linked', password_hash = ?,
             password_changed_at = ?, cloud_password_at = ?, must_change_password = ?,
             local_override = NULL, local_override_kind = NULL
           WHERE restaurant_id = ? AND user_id = ?`,
        )
        .run(
          cloud.verifier,
          now,
          cloud.changedAt,
          cloud.mustChange ? 1 : 0,
          this.restaurantId,
          userId,
        )
      if (changed) {
        // Their devices hear it now (Codex, closing of phase 1): collected before the close, which
        // also takes the sessions of the temporary password `endOverrideSessions` would tell.
        const closed = this.db
          .prepare(
            `SELECT id FROM sessions WHERE restaurant_id = ? AND user_id = ?
               AND closed_at IS NULL AND id IS NOT ?`,
          )
          .all(this.restaurantId, userId, options.keepSession ?? null)
          .map((r) => String(r.id))
        this.db
          .prepare(
            `UPDATE sessions SET closed_at = ? WHERE restaurant_id = ? AND user_id = ?
               AND closed_at IS NULL AND id IS NOT ?`,
          )
          .run(now, this.restaurantId, userId, options.keepSession ?? null)
        if (closed.length > 0) queueMicrotask(() => this.sessionsClosed(closed))
      }
      // The password of this PC alone was forgotten above: whoever came in with it is out.
      this.endOverrideSessions(userId, now, options.keepSession ?? null)
      return true
    })
  }

  /**
   * Who has that open session on this device, for their own account's actions (changing or
   * confirming their password): also while they must change a temporary one.
   */
  sessionUser(
    connection: Connection,
    data: { sessionId: string; secret: string },
  ): { ok: true; userId: string } | AccessError {
    return this.activeSession(connection, data.sessionId, data.secret, { allowMustChange: true })
  }

  /**
   * Changes a password that lives only on this PC: a username from before ADR-019, or an account
   * that has not gone up to the cloud yet (this PC is not connected). The current one must match
   * (also the one set only for this PC). Closes their other sessions.
   */
  changeLocalPassword(
    userId: string,
    current: string,
    password: string,
    keepSession: string,
  ): { ok: true } | AccessError {
    const f = this.db
      .prepare(
        `SELECT username, email, account_link, password_hash, local_override FROM user_credentials
         WHERE restaurant_id = ? AND user_id = ? AND current = 1`,
      )
      .get(this.restaurantId, userId)
    if (!f || (f.username === null && f.account_link !== 'pending'))
      return error('invalid_data', 'Cambiar esta contraseña necesita internet')
    const typed = current.slice(0, PASSWORD_MAX_LENGTH)
    const matches =
      current.length <= PASSWORD_MAX_LENGTH &&
      (this.matches(typed, String(f.password_hash)) ||
        (f.local_override != null && this.matches(typed, String(f.local_override))))
    if (!matches) return error('invalid_credentials', 'La contraseña actual no es esa')
    if (!isValidPassword(password))
      return error(
        'invalid_data',
        `La contraseña debe tener al menos ${PASSWORD_MIN_LENGTH} caracteres`,
      )
    const now = this.clock()
    inTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE user_credentials SET password_hash = ?, password_changed_at = ?,
             must_change_password = 0, local_override = NULL, local_override_kind = NULL
           WHERE restaurant_id = ? AND user_id = ?`,
        )
        .run(this.hashOf(password), now, this.restaurantId, userId)
      this.db
        .prepare(
          `UPDATE sessions SET closed_at = ? WHERE restaurant_id = ? AND user_id = ?
             AND closed_at IS NULL AND id <> ?`,
        )
        .run(now, this.restaurantId, userId, keepSession)
      this.endOverrideSessions(userId, now, keepSession)
    })
    return { ok: true }
  }

  /** The email already had a Faro account: the person must sign in once with its password. */
  markNeedsConfirmation(userId: string) {
    this.db
      .prepare(
        `UPDATE user_credentials SET account_link = 'needs_confirmation'
         WHERE restaurant_id = ? AND user_id = ? AND account_link = 'pending'`,
      )
      .run(this.restaurantId, userId)
  }

  /**
   * Forgets the password set only for this PC (the cloud is reachable again, or refused it): the
   * sessions opened with it close, and the Faro password counts.
   */
  clearLocalOverride(userId: string) {
    const now = this.clock()
    inTransaction(this.db, () => {
      this.db
        .prepare(
          `UPDATE user_credentials SET local_override = NULL, local_override_kind = NULL
           WHERE restaurant_id = ? AND user_id = ?`,
        )
        .run(this.restaurantId, userId)
      this.endOverrideSessions(userId, now)
    })
  }

  /**
   * For someone who forgot their PIN, if it leaked, or after losing the hub key. Closes their
   * sessions: whoever knew the old PIN must not stay signed in. Only for whoever signs in with PIN.
   */
  regeneratePin(userId: string): string {
    const now = this.clock()
    return inTransaction(this.db, () => {
      if (this.hasPassword(userId))
        throw new DataError('Esta persona entra con correo: no tiene PIN')
      const pin = this.freePin()
      const change = this.db
        .prepare(
          `UPDATE user_credentials SET pin_hash = ?, pin_generated_at = ?
           WHERE restaurant_id = ? AND user_id = ?`,
        )
        .run(this.pinOf(pin), now, this.restaurantId, userId)
      if (Number(change.changes) === 0) throw new Error('Ese usuario no tiene credencial')
      this.closeSessions('user_id = ?', userId, now)
      return pin
    })
  }

  /** Archives the user: their PIN becomes free and their sessions are closed. */
  archiveUser(userId: string, author: Author = SYSTEM) {
    const now = this.clock()
    inTransaction(this.db, () => {
      updateVersioned(this.db, 'users', this.restaurantId, userId, { active: 0 }, author, now)
      this.closeSessions('user_id = ?', userId, now)
    })
  }

  /** What the person can do now: none while blocked (task 1.11d). */
  permissionsOf(userId: string): Permission[] {
    return this.isBlocked(userId) ? [] : this.configuredPermissionsOf(userId)
  }

  /**
   * The permissions of the person's role, blocked or not: what the staff rules check (someone
   * with a PIN whose role needs an email is wrong also while blocked, and stays so on unblocking).
   */
  configuredPermissionsOf(userId: string): Permission[] {
    return this.db
      .prepare(
        `SELECT rp.permission FROM users u
         JOIN roles r ON r.id = u.role_id AND r.active = 1
         JOIN role_permissions rp ON rp.role_id = r.id AND rp.active = 1
         WHERE u.restaurant_id = ? AND u.id = ? AND u.active = 1
         ORDER BY rp.permission`,
      )
      .all(this.restaurantId, userId)
      .map((f) => String(f.permission))
      .filter(isPermission)
  }

  // ── Internals ────────────────────────────────────────────────────────

  /**
   * Looks up the PIN's owner with the attempt wait of `who`. A PIN that does not exist and one
   * without permission give the same `message`: so nobody learns the PIN belongs to someone in the
   * restaurant. A success does not clear the failures: otherwise, alternating one's own PIN with
   * other people's would avoid the wait. Failures are forgotten on their own after a while
   * without errors.
   */
  private withPin(
    who: string,
    pin: string,
    isValid: (user: SessionUser) => boolean,
    message: string,
  ): { ok: true; user: SessionUser } | AccessError {
    const delay = this.attempts.waitMs(who)
    if (delay > 0) return wait(delay)
    const user = isWellFormedPin(pin) ? this.userByPin(pin) : undefined
    if (!user || !isValid(user)) {
      const ms = this.attempts.failure(who)
      // The PIN is never kept: only whose it was, if it is someone's.
      this.recordFailure('pin', who, user ? { id: user.id, label: user.name } : null, ms)
      return error('wrong_pin', message, ms)
    }
    return { ok: true, user }
  }

  /**
   * Leaves a failed sign-in recorded on this PC (`sign_in_failures`, migration 0008) so the register
   * can warn about it: the kind, whose it was if the hub knows (`target`), from which device, and
   * whether it now has to wait (`waitMs`). Never what was typed. A failure to record it does not
   * change the answer.
   */
  private recordFailure(
    kind: 'pin' | 'password',
    who: string,
    target: { id: string | null; label: string } | null,
    waitMs: number,
  ) {
    try {
      const now = this.clock()
      const location = this.db
        .prepare(
          'SELECT time_zone FROM locations WHERE restaurant_id = ? AND active = 1 ORDER BY created_at LIMIT 1',
        )
        .get(this.restaurantId)
      const config = fullConfig(
        JSON.parse(
          String(
            this.db.prepare('SELECT config FROM restaurants WHERE id = ?').get(this.restaurantId)
              ?.config ?? '{}',
          ),
        ),
      )
      const day = businessDay(
        now,
        String(location?.time_zone ?? 'America/Bogota'),
        config.business_day_start,
      )
      const deviceId = who.startsWith('device:') ? who.slice('device:'.length) : null
      const label = (
        target?.label ||
        (kind === 'pin' ? 'PIN que no es de nadie' : 'Usuario o correo desconocido')
      ).slice(0, 200)
      this.db
        .prepare(
          `INSERT INTO sign_in_failures
             (restaurant_id, id, at, business_day, kind, user_id, label, device_id, locked)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          this.restaurantId,
          newId(),
          now,
          day,
          kind,
          target?.id ?? null,
          label,
          deviceId,
          waitMs > 0 ? 1 : 0,
        )
      this.signInFailureListener?.()
    } catch {
      // The log is a help for the register: a sign-in never fails because of it.
    }
  }

  /**
   * The failed sign-ins of a business day on this PC, newest first (at most `limit`): for the
   * register's warning. With the person's and the device's name when the hub knows them.
   */
  signInFailures(day: string, limit = 50) {
    return this.db
      .prepare(
        `SELECT f.at, f.kind, f.label, f.locked, u.name AS user_name, d.name AS device_name
         FROM sign_in_failures f
         LEFT JOIN users u ON u.restaurant_id = f.restaurant_id AND u.id = f.user_id
         LEFT JOIN devices d ON d.restaurant_id = f.restaurant_id AND d.id = f.device_id
         WHERE f.restaurant_id = ? AND f.business_day = ?
         ORDER BY f.at DESC, f.id DESC LIMIT ?`,
      )
      .all(this.restaurantId, day, limit)
      .map((r) => ({
        at: String(r.at),
        kind: r.kind === 'pin' ? ('pin' as const) : ('password' as const),
        label: String(r.label),
        user_name: r.user_name === null ? null : String(r.user_name),
        device_name: r.device_name === null ? null : String(r.device_name),
        locked: r.locked === 1,
      }))
  }

  /**
   * Looks up whoever signs in with username and password. The wait goes by the attempter and also
   * by the username: trying an account's passwords from many IPs does not avoid the brake. A
   * username that does not exist and a wrong password give the same answer and take the same time.
   */
  private withPassword(
    who: string,
    user: string,
    password: string,
  ): { ok: true; user: SessionUser } | AccessError {
    const name = normalizeUsername(user)
    // What was typed is not kept in the attempt count: it could be the password in the wrong field.
    const check = `user:${name ?? 'invalid'}`
    const delay = Math.max(this.attempts.waitMs(who), this.attempts.waitMs(check))
    if (delay > 0) return wait(delay)
    const f = name
      ? this.db
          .prepare(
            `SELECT u.id, u.name, u.active, r.name AS role, c.password_hash
             FROM user_credentials c
             JOIN users u ON u.id = c.user_id
             JOIN roles r ON r.id = u.role_id
             WHERE c.restaurant_id = ? AND c.username = ? AND c.current = 1`,
          )
          .get(this.restaurantId, name)
      : undefined
    // It always compares, at the same cost: it does not reveal if the user exists or is active.
    const saved = f ? String(f.password_hash) : this.padding()
    // A password longer than allowed is never the right one (it is not truncated to compare it).
    const matches =
      this.matches(password.slice(0, PASSWORD_MAX_LENGTH), saved) &&
      password.length <= PASSWORD_MAX_LENGTH
    if (f?.active !== 1 || !matches) {
      const ms = Math.max(
        this.attempts.failure(who),
        this.attempts.failure(check, { count: false, cap: MAX_USERNAME_WAIT_MS }),
      )
      // What was typed is not kept (it could be the password in the wrong field): only the
      // account's person, if the username is someone's.
      this.recordFailure(
        'password',
        who,
        f ? { id: String(f.id), label: String(f.name) } : null,
        ms,
      )
      return error('invalid_credentials', INVALID_CREDENTIALS, ms)
    }
    return { ok: true, user: { id: String(f.id), name: String(f.name), role: String(f.role) } }
  }

  /**
   * Looks up whoever signs in with email and password (ADR-019), like `withPassword`: the wait goes
   * by the attempter and by the email, and a missing email and a wrong password give the same
   * answer in the same time. Besides their password, a temporary one set only for this PC
   * (`local_override`) also lets them in, and asks them to change it.
   */
  private withEmail(
    who: string,
    email: string,
    password: string,
  ): { ok: true; user: SessionUser; mustChange: boolean; override: boolean } | AccessError {
    const address = normalizeEmail(email)
    const check = `email:${address ?? 'invalid'}`
    const delay = Math.max(this.attempts.waitMs(who), this.attempts.waitMs(check))
    if (delay > 0) return wait(delay)
    const f = address
      ? this.db
          .prepare(
            `SELECT u.id, u.name, u.active, r.name AS role, c.password_hash, c.local_override,
               c.must_change_password
             FROM user_credentials c
             JOIN users u ON u.id = c.user_id
             JOIN roles r ON r.id = u.role_id
             WHERE c.restaurant_id = ? AND c.email = ? AND c.current = 1`,
          )
          .get(this.restaurantId, address)
      : undefined
    const typed = password.slice(0, PASSWORD_MAX_LENGTH)
    const fits = password.length <= PASSWORD_MAX_LENGTH
    const saved = f ? String(f.password_hash) : this.padding()
    let matches = this.matches(typed, saved) && fits
    let override = false
    if (!matches && f?.local_override != null) {
      override = this.matches(typed, String(f.local_override)) && fits
      matches = override
    }
    if (f?.active !== 1 || !matches) {
      const ms = Math.max(
        this.attempts.failure(who),
        this.attempts.failure(check, { count: false, cap: MAX_USERNAME_WAIT_MS }),
      )
      // The email typed (if it is one: a password in the wrong field is not), and its person.
      this.recordFailure(
        'password',
        who,
        f
          ? { id: String(f.id), label: address ?? String(f.name) }
          : address
            ? { id: null, label: address }
            : null,
        ms,
      )
      return error('invalid_credentials', INVALID_CREDENTIALS, ms)
    }
    return {
      ok: true,
      user: { id: String(f.id), name: String(f.name), role: String(f.role) },
      mustChange: override || f.must_change_password === 1,
      override,
    }
  }

  /** The person with that email here (active or not), for the cloud's confirmation. */
  userByEmail(email: string): { id: string; link: AccountLink } | null {
    const address = normalizeEmail(email)
    if (!address) return null
    const f = this.db
      .prepare(
        `SELECT c.user_id, c.account_link FROM user_credentials c JOIN users u ON u.id = c.user_id
         WHERE c.restaurant_id = ? AND c.email = ? AND c.current = 1 AND u.active = 1`,
      )
      .get(this.restaurantId, address)
    return f ? { id: String(f.user_id), link: String(f.account_link) as AccountLink } : null
  }

  private padding(): string {
    this.dummyHash ??= passwordHash('relleno', this.passwordCost)
    return this.dummyHash
  }

  private userByPin(pin: string): SessionUser | undefined {
    const f = this.db
      .prepare(
        `SELECT u.id, u.name, r.name AS role FROM user_credentials c
         JOIN users u ON u.id = c.user_id AND u.active = 1
         JOIN roles r ON r.id = u.role_id
         WHERE c.restaurant_id = ? AND c.pin_hash = ? AND c.current = 1`,
      )
      .get(this.restaurantId, this.pinOf(pin))
    return f ? { id: String(f.id), name: String(f.name), role: String(f.role) } : undefined
  }

  /** A session secret derives from the hub key: so it can verify signatures without storing it. */
  private secretOf(sessionId: string): string {
    return sessionSecretFor(this.key, this.restaurantId, sessionId)
  }

  private activeSession(
    connection: Connection,
    sessionId: string,
    secret: string,
    options: { allowMustChange?: boolean } = {},
  ): { ok: true; userId: string } | AccessError {
    if (connection.revokedAt) return error('revoked_device', 'Este equipo fue retirado')
    const s = this.db
      .prepare('SELECT * FROM sessions WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, sessionId)
    const isValid =
      s !== undefined &&
      s.device_id === connection.deviceId &&
      s.closed_at === null &&
      sameHash(String(s.secret_hash), secretHash(secret)) &&
      this.isUserActive(String(s.user_id)) &&
      !this.isBlocked(String(s.user_id))
    if (!isValid) return error('invalid_session', 'La sesión se cerró: vuelve a entrar')
    const userId = String(s.user_id)
    if (!options.allowMustChange && this.passwordChangeRequired(userId))
      return error('must_change_password', MUST_CHANGE)
    return { ok: true, userId }
  }

  private closeSessions(filter: string, value: SqlValue, now: string) {
    this.db
      .prepare(
        `UPDATE sessions SET closed_at = ? WHERE restaurant_id = ? AND ${filter} AND closed_at IS NULL`,
      )
      .run(now, this.restaurantId, value)
  }

  private approvalIsValid(a: Row, event: NewEvent, permission: Permission, time: number): boolean {
    const issued = Date.parse(String(a.issued_at))
    return (
      a.event_id === event.id &&
      a.aggregate_id === event.aggregate_id &&
      a.action === permission &&
      a.session_id === event.session_id &&
      a.content_hash === authorizableFingerprint(event) &&
      a.used_at === null &&
      a.supervisor_id !== event.user_id &&
      // The time is inside the fingerprint: the device set it when requesting the approval.
      time >= issued - CLOCK_TOLERANCE_MS &&
      time <= issued + AUTHORIZATION_TTL_MS &&
      Date.parse(this.clock()) <= issued + AUTHORIZED_DELIVERY_MS &&
      this.hasPermission(String(a.supervisor_id), permission)
    )
  }

  /**
   * An approval the owner's panel gave (task 1.11d, ADR-020): the same binding to the event's
   * content and session as a PIN's, but the event was built when the waiter asked (its time is
   * the request's), the answer may come up to 5 minutes later, and whoever decided needs
   * «Autorizar a distancia» instead of the action's own permission.
   */
  private remoteApprovalIsValid(
    a: Row,
    event: NewEvent,
    permission: Permission,
    time: number,
    order: OrderState | null,
  ): boolean {
    const r = this.db
      .prepare(
        `SELECT created_at, expires_at, status, order_sequence FROM remote_authorizations
         WHERE restaurant_id = ? AND id = ?`,
      )
      .get(this.restaurantId, String(a.remote_request_id))
    if (r?.status !== 'approved') return false
    const issued = Date.parse(String(a.issued_at))
    const created = Date.parse(String(r.created_at))
    const expires = Date.parse(String(r.expires_at))
    return (
      a.event_id === event.id &&
      a.aggregate_id === event.aggregate_id &&
      a.action === permission &&
      a.session_id === event.session_id &&
      a.content_hash === authorizableFingerprint(event) &&
      a.used_at === null &&
      a.supervisor_id !== event.user_id &&
      // The order as it was when asked: what the panel showed is what is applied.
      (order?.lastSequence ?? 0) === Number(r.order_sequence) &&
      time >= created - CLOCK_TOLERANCE_MS &&
      time <= expires &&
      issued <= expires &&
      Date.parse(this.clock()) <= issued + AUTHORIZED_DELIVERY_MS &&
      this.hasPermission(String(a.supervisor_id), 'authorize_remotely')
    )
  }

  /** Whether the person is blocked in this restaurant (task 1.11d). */
  isBlocked(userId: string): boolean {
    return this.blockedAt(userId) !== null
  }

  /** When the person was blocked (ms), or null. */
  private blockedAt(userId: string): number | null {
    const f = this.db
      .prepare('SELECT blocked_at FROM users WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, userId)
    return f?.blocked_at == null ? null : Date.parse(String(f.blocked_at))
  }

  /**
   * Whether the session the device keeps is still open (task 1.11d): a device that was offline
   * when it was closed from the panel, or its person blocked, learns it on reconnecting.
   */
  checkSession(
    connection: Connection,
    data: { sessionId: string; secret: string },
  ): { ok: true; userId: string } | AccessError {
    return this.activeSession(connection, data.sessionId, data.secret, { allowMustChange: true })
  }

  /** The open session of that device and its person, or why not (for routes that are not events). */
  actingUser(
    connection: Connection,
    data: { sessionId: string; secret: string },
  ): { ok: true; userId: string } | AccessError {
    return this.activeSession(connection, data.sessionId, data.secret)
  }

  /** Whether that person, active and not blocked, has the permission now. */
  can(userId: string, permission: Permission): boolean {
    return this.hasPermission(userId, permission)
  }

  // ── The owner's panel acting on the location (task 1.11d, ADR-020) ───

  /**
   * The technical device the panel's actions are recorded from («Panel en la nube»): created the
   * first time, and again if someone withdrew it. It has no token: nobody signs in from it.
   */
  panelDevice(now: string): Connection {
    const saved = this.db
      .prepare('SELECT value FROM hub_settings WHERE restaurant_id = ? AND name = ?')
      .get(this.restaurantId, PANEL_DEVICE)
    if (saved) {
      const d = this.db
        .prepare(
          'SELECT id FROM devices WHERE restaurant_id = ? AND id = ? AND active = 1 AND revoked_at IS NULL',
        )
        .get(this.restaurantId, String(saved.value))
      if (d) return { deviceId: String(d.id), type: 'waiter', revokedAt: null }
    }
    return inTransaction(this.db, () => {
      const deviceId = insertVersioned(
        this.db,
        'devices',
        this.restaurantId,
        {
          location_id: this.mainLocation(),
          name: PANEL_DEVICE_NAME,
          type: 'waiter',
          paired_at: now,
          revoked_at: null,
          revocation_sequence: null,
        },
        SYSTEM,
        now,
      )
      this.db
        .prepare(
          `INSERT INTO hub_settings (restaurant_id, name, value) VALUES (?, ?, ?)
           ON CONFLICT (restaurant_id, name) DO UPDATE SET value = excluded.value`,
        )
        .run(this.restaurantId, PANEL_DEVICE, deviceId)
      return { deviceId, type: 'waiter' as const, revokedAt: null }
    })
  }

  /**
   * A session of a person of the panel on the panel's device, to sign the event of their action:
   * the hub then checks it with the same rules as a device's. Closed by `closePanelSession`.
   */
  openPanelSession(
    userId: string,
    now: string,
  ): { connection: Connection; sessionId: string; secret: string } {
    const connection = this.panelDevice(now)
    const session = inTransaction(this.db, () => this.openSession(connection.deviceId, userId, now))
    return { connection, ...session }
  }

  closePanelSession(sessionId: string) {
    this.closeSessions('id = ?', sessionId, this.clock())
  }

  /** The name of a person (archived ones too), or null. */
  nameOf(userId: string): string | null {
    const f = this.db
      .prepare('SELECT name FROM users WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, userId)
    return f ? String(f.name) : null
  }

  /** Whether that person exists, is active, is not a kitchen screen and is not blocked. */
  canAct(userId: string): boolean {
    const f = this.db
      .prepare(
        'SELECT 1 FROM users WHERE restaurant_id = ? AND id = ? AND active = 1 AND screen = 0 AND blocked_at IS NULL',
      )
      .get(this.restaurantId, userId)
    return f !== undefined
  }

  private hasPermission(userId: string, permission: Permission): boolean {
    return this.permissionsOf(userId).includes(permission)
  }

  private isUserActive(userId: string): boolean {
    const f = this.db
      .prepare('SELECT active FROM users WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, userId)
    return f?.active === 1
  }

  /** Last change to the user, their role or the role's permissions (ms); 0 if it does not exist. */
  private lastChangeOf(userId: string): number {
    const f = this.db
      .prepare(
        `SELECT max(u.updated_at, r.updated_at,
           coalesce((SELECT max(updated_at) FROM role_permissions WHERE role_id = r.id), '')) AS m
         FROM users u JOIN roles r ON r.id = u.role_id
         WHERE u.restaurant_id = ? AND u.id = ?`,
      )
      .get(this.restaurantId, userId)
    return f?.m ? Date.parse(String(f.m)) : 0
  }

  /** Creates the device and its token (inside a transaction). The token is shown only this time. */
  private registerDevice(
    name: string,
    type: DeviceType,
    approvedBy: string,
    now: string,
  ): { deviceId: string; token: string } {
    this.retireIdleDevices(approvedBy, now)
    const token = newSecret()
    const deviceId = insertVersioned(
      this.db,
      'devices',
      this.restaurantId,
      {
        location_id: this.mainLocation(),
        name,
        type,
        paired_at: now,
        revoked_at: null,
        revocation_sequence: null,
      },
      { userId: approvedBy, deviceId: null },
      now,
    )
    this.db
      .prepare(
        `INSERT INTO device_credentials (device_id, restaurant_id, token_hash, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(deviceId, this.restaurantId, secretHash(token), now)
    return { deviceId, token }
  }

  /**
   * Cleanup of devices (closing of phase 1): each browser without saved data that signs in is a new
   * device, so they pile up. When one more is registered, the hub retires the waiter phones
   * unused for `DEVICE_IDLE_DAYS`, and, with `DEVICE_CAP` active ones, also the one unused the
   * longest if more than `DEVICE_CAP_IDLE_HOURS` passed. Registers and kitchen screens are only
   * retired by hand (a register may have its shift open). Past the cap with all in use, it still
   * registers the new one: nobody is left out during service. Recorded as done by whoever signed in.
   */
  private retireIdleDevices(actor: string, now: string) {
    const idle = this.db
      .prepare(
        `SELECT d.id, coalesce(
           (SELECT max(s.last_used) FROM sessions s WHERE s.device_id = d.id), d.paired_at, d.created_at
         ) AS used
         FROM devices d
         WHERE d.restaurant_id = ? AND d.revoked_at IS NULL AND d.type = 'waiter'
         ORDER BY used, d.id`,
      )
      .all(this.restaurantId)
      .map((f) => ({ id: String(f.id), used: Date.parse(String(f.used)) }))
    const active = this.db
      .prepare('SELECT count(*) AS n FROM devices WHERE restaurant_id = ? AND revoked_at IS NULL')
      .get(this.restaurantId)
    const at = Date.parse(now)
    const retired = idle
      .filter((d) => at - d.used >= DEVICE_IDLE_DAYS * 86_400_000)
      .map((d) => d.id)
    const oldest = idle.find((d) => !retired.includes(d.id))
    if (
      Number(active?.n ?? 0) - retired.length >= DEVICE_CAP &&
      oldest &&
      at - oldest.used >= DEVICE_CAP_IDLE_HOURS * 3_600_000
    )
      retired.push(oldest.id)
    if (retired.length === 0) return
    const max = this.db
      .prepare('SELECT coalesce(max(sequence), 0) AS m FROM events WHERE restaurant_id = ?')
      .get(this.restaurantId)
    for (const id of retired) {
      updateVersioned(
        this.db,
        'devices',
        this.restaurantId,
        id,
        { revoked_at: now, revocation_sequence: Number(max?.m ?? 0) },
        { userId: actor, deviceId: null },
        now,
      )
      this.closeSessions('device_id = ?', id, now)
    }
    // Its sockets close once the registration is saved: if it was undone, the phone was not retired.
    queueMicrotask(() => {
      const still = this.db.prepare(
        'SELECT revoked_at FROM devices WHERE restaurant_id = ? AND id = ?',
      )
      for (const id of retired)
        if (still.get(this.restaurantId, id)?.revoked_at === now) this.onRevoke?.(id, now)
    })
  }

  private typeOf(connection: Connection): DeviceType {
    const f = this.db
      .prepare('SELECT type FROM devices WHERE restaurant_id = ? AND id = ?')
      .get(this.restaurantId, connection.deviceId)
    return f ? (String(f.type) as DeviceType) : connection.type
  }

  private mainLocation(): string {
    const f = this.db
      .prepare(
        'SELECT id FROM locations WHERE restaurant_id = ? AND active = 1 ORDER BY created_at, id LIMIT 1',
      )
      .get(this.restaurantId)
    if (!f) throw new Error('El restaurante no tiene sede')
    return String(f.id)
  }

  /** A PIN that no active user has. */
  private freePin(): string {
    for (let i = 0; i < 500; i++) {
      const pin = generatePin()
      const taken = this.db
        .prepare(
          'SELECT 1 FROM user_credentials WHERE restaurant_id = ? AND pin_hash = ? AND current = 1',
        )
        .get(this.restaurantId, this.pinOf(pin))
      if (!taken) return pin
    }
    throw new DataError('No quedan PIN libres: archiva usuarios que ya no trabajen')
  }
}

/** The key of a precomputed comparison: the verifier and the SHA-256 of what was typed. */
const matchKey = (typed: string, saved: string) => `${saved}\u0000${sha256(typed)}`

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

/** Every password a staff operation carries (`password`, `temporary_password`), at any depth. */
function passwordsIn(data: unknown, depth = 0): string[] {
  if (depth > 8 || data === null || typeof data !== 'object') return []
  const found: string[] = []
  for (const [k, v] of Object.entries(data)) {
    if (typeof v === 'string' && /(^|_)password$/.test(k)) found.push(v)
    else if (typeof v === 'object') found.push(...passwordsIn(v, depth + 1))
  }
  return found
}
