import { type NewEvent, newId, PERMISSIONS, signEvent } from '@pos/core'
import { applyMigrations } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import type { Connection } from '@pos/sync'
import { Attempts } from './attempts'
import { ensureAdmin, ensureRestaurant, ensureRoles } from './initial'
import { SYSTEM } from './records'
import { AccessService } from './service'
import { saveRole } from './staff'

// Setup for the access tests: a hub with an in-memory database, a manual clock and one user
// per role. Besides the built-in ones, a custom «Gerente» role (what was built-in before
// ADR-013) and «Cocina». The admin, the manager and the cashier sign in with email; the supervisor
// and the waiters with PIN (ADR-019). Tests only.

export const START = Date.parse('2026-10-24T20:00:00.000Z')

export type Session = { sessionId: string; secret: string; user: { id: string } }

/** The event with that session's signature (what the app does after each change to the event). */
export const signed = <E extends NewEvent>(session: Session, event: E): E => {
  const { signature: _old, ...unsigned } = event
  return { ...unsigned, signature: signEvent(unsigned as NewEvent, session.secret) } as E
}

export function setupAccess() {
  const db = openDatabase(':memory:')
  applyMigrations(db)
  let ms = START
  const clock = () => new Date(ms).toISOString()
  const alerts: string[] = []
  const revokedIds: string[] = []
  const attempts = new Attempts(
    () => ms,
    (n) => alerts.push(n),
  )
  const restaurantId = ensureRestaurant(db, clock())
  const roles = ensureRoles(db, restaurantId, clock())
  const access = new AccessService({
    db,
    restaurantId,
    key: Buffer.alloc(32, 7),
    clock,
    attempts,
    onRevoke: (id) => revokedIds.push(id),
    // Fast: this is not where we test how costly guessing a password is.
    passwordCost: 1,
  })
  const admin = ensureAdmin(db, access, roles.admin, false)
  const customRoles = {
    manager: saveRole(
      db,
      restaurantId,
      access,
      {
        name: 'Gerente',
        permissions: PERMISSIONS.filter(
          (p) => !['manage_users', 'manage_devices', 'view_own_reports'].includes(p),
        ),
      },
      SYSTEM,
      clock(),
    ),
    kitchen: saveRole(
      db,
      restaurantId,
      access,
      { name: 'Cocina', permissions: ['mark_preparation', 'mark_product_sold_out'] },
      SYSTEM,
      clock(),
    ),
  }
  const allRoles = { ...roles, ...customRoles }
  const adminId = String(
    db.prepare("SELECT id FROM users WHERE name = 'Administrador del sistema'").get()?.id,
  )
  // The system administrator signs in with the email of their Faro account (ADR-019).
  access.setEmail(adminId, 'admin@spritz.test', admin.password as string)
  const withEmail = (name: string, roleId: string, email: string, password: string) => ({
    ...access.createUser({ name, roleId, email, password }),
    pin: '',
    email,
    password,
  })
  const withPin = (name: string, roleId: string) => {
    const r = access.createUser({ name, roleId })
    return { userId: r.userId, pin: r.pin as string }
  }
  const people: Record<
    'admin' | 'manager' | 'cashier' | 'supervisor' | 'waiter' | 'waiter2',
    { userId: string; pin: string; email?: string; password?: string }
  > = {
    admin: {
      userId: adminId,
      pin: '',
      email: 'admin@spritz.test',
      password: admin.password as string,
    },
    // With register or admin permissions you sign in with email (ADR-019).
    manager: withEmail('Gloria', customRoles.manager, 'gloria@spritz.test', 'clave-de-gloria'),
    cashier: withEmail('Carlos', roles.cashier, 'carlos@spritz.test', 'clave-de-carlos'),
    // The supervisor signs in with PIN and is the only one who authorizes with it.
    supervisor: withPin('Sofía', roles.supervisor),
    waiter: withPin('Ana', roles.waiter),
    waiter2: withPin('Luis', roles.waiter),
  }

  let approver: { connection: Connection; sessionId: string; secret: string } | null = null

  /**
   * Pairs a device of that type and returns its connection. The admin approves it from the
   * register, with their session (ADR-019: no PIN); the first call signs them in there.
   */
  function adminRegister() {
    if (!approver) {
      const a = access.signIn(
        { email: people.admin.email as string, password: people.admin.password as string },
        null,
        '10.0.0.8',
      )
      if (!a.ok || !a.device) throw new Error(a.ok ? 'no device' : a.message)
      approver = {
        connection: access.authenticate(a.device.token) as Connection,
        sessionId: a.sessionId,
        secret: a.secret,
      }
    }
    return approver
  }

  function pair(type: 'waiter' | 'register' | 'kds' = 'waiter', name = `Equipo ${type}`) {
    const approver = adminRegister()
    const code = access.createPairing(
      { sessionId: approver.sessionId, secret: approver.secret, name, type },
      approver.connection,
    )
    if (!code.ok) throw new Error(code.message)
    const r = access.pair(code.code, '10.0.0.9')
    if (!r.ok) throw new Error(r.message)
    const connection = access.authenticate(r.token) as Connection
    return { token: r.token, connection }
  }

  /**
   * Opens a session on that device: with their PIN, or with email and password if they have them.
   * Signing in with a password turns the device into a register (ADR-013).
   */
  function signIn(connection: Connection, who: keyof typeof people) {
    const p = people[who]
    const r =
      p.email && p.password
        ? access.signIn({ email: p.email, password: p.password }, connection, '10.0.0.9')
        : access.startSession(connection, p.pin)
    if (!r.ok) throw new Error(r.message)
    return r
  }

  /** An event as the app would create it on that device, with that session, already signed. */
  function event(
    connection: Connection,
    session: Session,
    type: string,
    data: unknown,
    extras: Partial<NewEvent> = {},
  ) {
    return signed(session, {
      id: newId(),
      type,
      schema_version: 1,
      aggregate_type: 'order',
      aggregate_id: newId(),
      related: [],
      data,
      session_id: session.sessionId,
      user_id: session.user.id,
      device_id: connection.deviceId,
      authorization_id: null,
      reason: null,
      device_time: clock(),
      hub_estimated_time: clock(),
      base_sequence: 0,
      ...extras,
    } as NewEvent)
  }

  return {
    signed,
    db,
    access,
    roles: allRoles,
    restaurantId,
    people,
    alerts,
    revokedIds,
    clock,
    advance: (n: number) => {
      ms += n
    },
    pair,
    /** The admin's register (signed in with email): it approves the pairings. */
    adminRegister,
    signIn,
    event,
  }
}

export type AccessSetup = ReturnType<typeof setupAccess>
