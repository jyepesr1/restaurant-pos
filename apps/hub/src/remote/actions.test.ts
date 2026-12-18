import {
  AuthorizationRequest,
  COMMAND_TTL_MS,
  type CommandKind,
  type NewEvent,
  newId,
  REMOTE_AUTHORIZATION_TTL_MS,
  type RemoteCommand,
} from '@pos/core'
import { FloorSync, type HubMessage } from '@pos/sync'
import { describe, expect, it } from 'vitest'
import { item, OPEN_ORDER, orderWithSentItem, setupHub, voidData } from '../access/hub-setup'
import { insertVersioned, SYSTEM } from '../access/records'
import { BLOCKED } from '../access/service'
import {
  blockStaffMember,
  readStaff,
  StaffError,
  saveRole,
  unblockStaffMember,
} from '../access/staff'
import { readSnapshots } from '../cloud/snapshots'
import { RemoteActions } from './actions'

// The owner's panel acting on the location, on the register PC (task 1.11d, ADR-020): the hub
// checks each command with its own rules and permissions and records who, from which device and
// when; blocking keeps a person out with a PIN and with their email; and a remote authorization
// becomes the same approval a PIN gives, which the order's reducer accepts.

function world(options: { connected?: boolean } = {}) {
  const m = setupHub()
  const floor = new FloorSync(m.hub, m.access.authenticate)
  const messages: HubMessage[] = []
  // A connected device that hears everything the floor says.
  const listener = m.pair('register', 'Caja que escucha')
  const conn = floor.connect((msg) => messages.push(msg))
  conn.receive({
    type: 'hello',
    token: listener.token,
    hub_instance: null,
    until: 0,
    version_app: 't',
  })
  let connected = options.connected ?? true
  let reports = 0
  let staffChanges = 0
  const timers: { job: () => void; ms: number }[] = []
  const remote = new RemoteActions({
    db: m.db,
    restaurantId: m.restaurantId,
    access: m.access,
    floor: () => floor,
    connected: () => connected,
    onReport: () => {
      reports += 1
    },
    onStaffChange: () => {
      staffChanges += 1
    },
    clock: m.clock,
    timers: { set: (job, ms) => timers.push({ job, ms }), clear: () => {} },
  })
  const command = <K extends CommandKind>(
    kind: K,
    data: unknown,
    by: { userId: string },
    extras: Partial<RemoteCommand> = {},
  ): RemoteCommand => ({
    id: newId(),
    kind,
    data,
    by: { user_id: by.userId, name: 'Panel' },
    issued_at: m.clock(),
    expires_at: new Date(Date.parse(m.clock()) + COMMAND_TTL_MS).toISOString(),
    ...extras,
  })
  const outcome = (id: string) =>
    m.db.prepare('SELECT status, reason, message FROM remote_commands WHERE id = ?').get(id)
  return {
    m,
    floor,
    messages,
    remote,
    command,
    outcome,
    timers,
    reports: () => reports,
    staffChanges: () => staffChanges,
    setConnected: (c: boolean) => {
      connected = c
    },
  }
}

function product(m: ReturnType<typeof setupHub>) {
  const tax = insertVersioned(
    m.db,
    'taxes',
    m.restaurantId,
    { name: 'INC', type: 'inc', rate: 800 },
    SYSTEM,
    m.clock(),
  )
  const category = insertVersioned(
    m.db,
    'categories',
    m.restaurantId,
    { name: 'Spritz' },
    SYSTEM,
    m.clock(),
  )
  const productId = insertVersioned(
    m.db,
    'products',
    m.restaurantId,
    { category_id: category, name: 'Aperol', price: 32_000, tax_id: tax },
    SYSTEM,
    m.clock(),
  )
  const variantId = insertVersioned(
    m.db,
    'variants',
    m.restaurantId,
    { product_id: productId, name: 'Jarra', price: 90_000 },
    SYSTEM,
    m.clock(),
  )
  return { productId, variantId }
}

describe('blocking a person', () => {
  it('closes their sessions now, tells the devices, and keeps them out with a PIN and with their email', () => {
    const w = world()
    const { m } = w
    const phone = m.pair('waiter')
    const s = m.signIn(phone.connection, 'waiter')
    const register = m.pair('register', 'Caja 2')
    const c = m.signIn(register.connection, 'cashier')
    const admin = m.people.admin.userId
    const author = { userId: admin, deviceId: register.connection.deviceId }

    const waiter = blockStaffMember(
      m.db,
      m.restaurantId,
      m.people.waiter.userId,
      ' Llegó tomado ',
      author,
      m.clock(),
    )
    expect(waiter).toEqual({ sessionIds: [s.sessionId], changed: true })
    blockStaffMember(
      m.db,
      m.restaurantId,
      m.people.cashier.userId,
      'Faltante de caja',
      author,
      m.clock(),
    )

    // Their open sessions no longer work.
    expect(m.access.userWithPermission(phone.connection, s, 'take_order')).toMatchObject({
      ok: false,
      code: 'invalid_session',
    })
    expect(m.access.userWithPermission(register.connection, c, 'take_order')).toMatchObject({
      ok: false,
    })
    // PIN and email: refused only after the credentials matched, with words that say why.
    expect(m.access.startSession(phone.connection, m.people.waiter.pin)).toMatchObject({
      ok: false,
      code: 'blocked',
      message: BLOCKED,
    })
    expect(
      m.access.signIn(
        { email: 'carlos@spritz.test', password: 'clave-de-carlos' },
        null,
        '10.0.0.5',
      ),
    ).toMatchObject({ ok: false, code: 'blocked' })
    // A wrong password still says only that.
    expect(
      m.access.signIn({ email: 'carlos@spritz.test', password: 'otra-clave' }, null, '10.0.0.5'),
    ).toMatchObject({ ok: false, code: 'invalid_credentials' })

    // Who blocked, when and why, on the staff screen.
    const staff = readStaff(m.db, m.restaurantId, m.access)
    expect(staff.people.find((p) => p.id === m.people.waiter.userId)?.blocked).toEqual({
      at: m.clock(),
      by: admin,
      byName: 'Administrador del sistema',
      reason: 'Llegó tomado',
    })

    // Unblocked: they come back in, with the same PIN and the same password.
    unblockStaffMember(m.db, m.restaurantId, m.people.waiter.userId, author, m.clock())
    unblockStaffMember(m.db, m.restaurantId, m.people.cashier.userId, author, m.clock())
    expect(m.access.startSession(phone.connection, m.people.waiter.pin)).toMatchObject({ ok: true })
    expect(
      m.access.signIn(
        { email: 'carlos@spritz.test', password: 'clave-de-carlos' },
        null,
        '10.0.0.5',
      ),
    ).toMatchObject({ ok: true })
    expect(readStaff(m.db, m.restaurantId, m.access).people.every((p) => p.blocked === null)).toBe(
      true,
    )
  })

  it('needs a reason, is not for oneself, and leaves someone who manages the staff', () => {
    const { m } = world()
    const admin = { userId: m.people.admin.userId, deviceId: null }
    const block =
      (id: string, reason: string, by = admin) =>
      () =>
        blockStaffMember(m.db, m.restaurantId, id, reason, by, m.clock())
    expect(block(m.people.waiter.userId, '   ')).toThrow(StaffError)
    expect(block(m.people.waiter.userId, 'x'.repeat(201))).toThrow(StaffError)
    expect(block(m.people.admin.userId, 'prueba')).toThrow('No puedes bloquearte a ti mismo')
    // The manager (Gerente) cannot manage staff: blocking the only admin is refused.
    expect(
      block(m.people.admin.userId, 'prueba', { userId: m.people.manager.userId, deviceId: null }),
    ).toThrow('Tiene que quedar al menos una persona')
    expect(block(newId(), 'prueba')).toThrow('Esa persona no existe')
  })

  it('a blocked person with a PIN still counts for the staff rules: their role cannot get an email-only permission', () => {
    const { m } = world()
    const admin = { userId: m.people.admin.userId, deviceId: null }
    const waiter = m.people.waiter.userId
    blockStaffMember(m.db, m.restaurantId, waiter, 'Se fue', admin, m.clock())
    // Effective: nothing while blocked. Configured: what their role has.
    expect(m.access.permissionsOf(waiter)).toEqual([])
    expect(m.access.configuredPermissionsOf(waiter)).toContain('take_order')
    const role = m.db.prepare('SELECT role_id FROM users WHERE id = ?').get(waiter)
    const roleId = String(role?.role_id)
    // Only the blocked waiter has that role (the other waiters are archived).
    m.db.prepare('UPDATE users SET active = 0 WHERE role_id = ? AND id <> ?').run(roleId, waiter)
    const current = m.db.prepare('SELECT name FROM roles WHERE id = ?').get(roleId) as {
      name: string
    }
    expect(() =>
      saveRole(
        m.db,
        m.restaurantId,
        m.access,
        {
          id: roleId,
          name: current.name,
          permissions: [...m.access.configuredPermissionsOf(waiter), 'record_payment'],
        },
        admin,
        m.clock(),
      ),
    ).toThrow('entra con PIN y su rol permite')
  })

  it('a blocked supervisor’s PIN no longer authorizes', () => {
    const { m } = world()
    const p = orderWithSentItem(m)
    blockStaffMember(
      m.db,
      m.restaurantId,
      m.people.supervisor.userId,
      'De vacaciones',
      { userId: m.people.admin.userId, deviceId: null },
      m.clock(),
    )
    const r = m.access.authorize(p.connection, {
      ...p.session,
      pin: m.people.supervisor.pin,
      action: 'void_sent_item',
      aggregateId: p.order,
      eventId: newId(),
      fingerprint: 'a'.repeat(64),
    })
    expect(r).toMatchObject({ ok: false, code: 'wrong_pin' })
  })

  it('events after the block are refused; those made before it (offline) go to review', () => {
    const { m } = world()
    const p = orderWithSentItem(m)
    const before = m.event(
      p.connection,
      p.session,
      'OrderNoteChanged',
      { notes: 'antes' },
      { aggregate_id: p.order, base_sequence: 3 },
    )
    m.advance(60_000)
    blockStaffMember(
      m.db,
      m.restaurantId,
      m.people.waiter.userId,
      'Se fue',
      { userId: m.people.admin.userId, deviceId: null },
      m.clock(),
    )
    m.advance(60_000)
    const after = m.event(
      p.connection,
      p.session,
      'OrderNoteChanged',
      { notes: 'después' },
      { aggregate_id: p.order, base_sequence: 3 },
    )
    const [r1, r2] = m.hub.receiveBatch(p.connection, [before, after]).results
    expect(r1?.status).toBe('quarantine')
    expect(r2).toMatchObject({ status: 'rejected', reason: 'user_blocked' })
    expect(m.db.prepare('SELECT reason FROM quarantined_events LIMIT 1').get()?.reason).toBe(
      'user_blocked',
    )
  })

  it('unblocked before the late events arrive: those from before the block still go to review', () => {
    const { m } = world()
    const p = orderWithSentItem(m)
    const before = m.event(
      p.connection,
      p.session,
      'OrderNoteChanged',
      { notes: 'antes' },
      { aggregate_id: p.order, base_sequence: 3 },
    )
    m.advance(60_000)
    const admin = { userId: m.people.admin.userId, deviceId: null }
    blockStaffMember(m.db, m.restaurantId, m.people.waiter.userId, 'Se fue', admin, m.clock())
    m.advance(10 * 60_000)
    const after = m.event(
      p.connection,
      p.session,
      'OrderNoteChanged',
      { notes: 'después' },
      { aggregate_id: p.order, base_sequence: 3 },
    )
    unblockStaffMember(m.db, m.restaurantId, m.people.waiter.userId, admin, m.clock())
    const [r1, r2] = m.hub.receiveBatch(p.connection, [before, after]).results
    expect(r1?.status).toBe('quarantine')
    expect(r2?.status).toBe('rejected')
    expect(m.db.prepare('SELECT reason FROM quarantined_events LIMIT 1').get()?.reason).toBe(
      'user_blocked',
    )
    // A new session after unblocking works as always.
    const fresh = m.signIn(p.connection, 'waiter')
    const now = m.event(
      p.connection,
      fresh,
      'OrderNoteChanged',
      { notes: 'de vuelta' },
      { aggregate_id: p.order, base_sequence: 3 },
    )
    expect(m.hub.receiveBatch(p.connection, [now]).results[0]?.status).toBe('confirmed')
  })

  it('the cloud sees it: blocked in people, no permissions in members, out of remote_users', () => {
    const { m } = world()
    blockStaffMember(
      m.db,
      m.restaurantId,
      m.people.cashier.userId,
      'Faltante',
      { userId: m.people.admin.userId, deviceId: null },
      m.clock(),
    )
    const snap = readSnapshots(m.db, m.restaurantId) as unknown as {
      people: { id: string }[]
      members: { user_id: string; permissions: string[] }[]
    }
    expect(snap.people.find((p) => p.id === m.people.cashier.userId)).toMatchObject({
      blocked: { at: m.clock(), by: m.people.admin.userId, reason: 'Faltante' },
    })
    expect(snap.people.find((p) => p.id === m.people.waiter.userId)).not.toHaveProperty('blocked')
    expect(snap.members.find((x) => x.user_id === m.people.cashier.userId)?.permissions).toEqual([])
    expect(
      snap.members.find((x) => x.user_id === m.people.admin.userId)?.permissions.length,
    ).toBeGreaterThan(0)
  })
})

describe('commands from the panel', () => {
  it('sold out and available again: an event checked as a device’s, seen by every device', () => {
    const w = world()
    const { m } = w
    const { productId, variantId } = product(m)
    const c = w.command(
      'product_availability',
      { product_id: productId, variant_id: variantId, sold_out: true },
      { userId: m.people.manager.userId },
    )
    expect(w.remote.receive(c)).toBe(true)
    expect(w.outcome(c.id)).toMatchObject({ status: 'applied', message: 'Agotado' })
    const event = m.db
      .prepare("SELECT * FROM events WHERE type = 'ProductSoldOut'")
      .get() as Record<string, string>
    expect(event).toMatchObject({ aggregate_id: productId, user_id: m.people.manager.userId })
    // Recorded from the panel's own device, and the panel's session is closed after.
    const device = m.db
      .prepare('SELECT name, type FROM devices WHERE id = ?')
      .get(String(event.device_id))
    expect(device).toEqual({ name: 'Panel en la nube', type: 'waiter' })
    expect(
      m.db.prepare('SELECT closed_at FROM sessions WHERE id = ?').get(String(event.session_id))
        ?.closed_at,
    ).not.toBeNull()
    expect(w.messages.some((x) => x.type === 'new' && x.event.type === 'ProductSoldOut')).toBe(true)

    const back = w.command(
      'product_availability',
      { product_id: productId, variant_id: variantId, sold_out: false },
      { userId: m.people.manager.userId },
    )
    w.remote.receive(back)
    expect(w.outcome(back.id)).toMatchObject({ status: 'applied', message: 'Disponible otra vez' })
    expect(w.remote.unreportedResults().map((r) => r.id)).toEqual([c.id, back.id])
  })

  it('sold out stopped between its event and its result: resent, or recovered, it is one event and applied', () => {
    const w = world()
    const { m } = w
    const { productId } = product(m)
    const sold = (sold_out: boolean) =>
      w.command(
        'product_availability',
        { product_id: productId, variant_id: null, sold_out },
        { userId: m.people.manager.userId },
      )
    const c = sold(true)
    expect(w.remote.receive(c)).toBe(true)
    // As if the PC stopped after the floor's transaction: the result is not stored.
    const halfway = (id: string) =>
      m.db
        .prepare(
          `UPDATE remote_commands SET status = 'received', reason = NULL, message = NULL,
             finished_at = NULL WHERE id = ?`,
        )
        .run(id)
    halfway(c.id)
    expect(w.remote.receive(c)).toBe(true)
    expect(w.outcome(c.id)).toMatchObject({ status: 'applied', message: 'Agotado' })
    const count = () =>
      Number(
        m.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'ProductSoldOut'").get()?.n,
      )
    expect(count()).toBe(1)
    expect(m.db.prepare('SELECT id FROM events WHERE id = ?').get(c.id)).toBeDefined()
    // Even resent after its time, it is applied (it was), not expired.
    halfway(c.id)
    m.advance(COMMAND_TTL_MS + 1)
    expect(w.remote.receive(c)).toBe(true)
    expect(w.outcome(c.id)).toMatchObject({ status: 'applied' })
    // Not resent: at start it is recovered as applied, not interrupted.
    const back = sold(false)
    w.remote.receive(back)
    halfway(back.id)
    m.advance(COMMAND_TTL_MS + 1)
    w.remote.recover()
    expect(w.outcome(back.id)).toMatchObject({ status: 'applied', message: 'Disponible otra vez' })
    expect(count()).toBe(1)
  })

  it('the hub checks the permission again, and the author must be active and not blocked', () => {
    const w = world()
    const { m } = w
    const { productId } = product(m)
    const data = { product_id: productId, variant_id: null, sold_out: true }
    const waiter = w.command('product_availability', data, { userId: m.people.waiter.userId })
    w.remote.receive(waiter)
    expect(w.outcome(waiter.id)).toMatchObject({ status: 'rejected', reason: 'no_permission' })
    blockStaffMember(
      m.db,
      m.restaurantId,
      m.people.manager.userId,
      'x',
      { userId: m.people.admin.userId, deviceId: null },
      m.clock(),
    )
    const blocked = w.command('product_availability', data, { userId: m.people.manager.userId })
    w.remote.receive(blocked)
    expect(w.outcome(blocked.id)).toMatchObject({ status: 'rejected', reason: 'no_author' })
    const ghost = w.command(
      'product_availability',
      { ...data, product_id: newId() },
      { userId: m.people.admin.userId },
    )
    w.remote.receive(ghost)
    expect(w.outcome(ghost.id)).toMatchObject({ status: 'rejected', reason: 'no_product' })
    expect(
      m.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'ProductSoldOut'").get()?.n,
    ).toBe(0)
  })

  it('a command that arrives late is not applied; one that arrives twice is applied once', () => {
    const w = world()
    const { m } = w
    const target = m.people.waiter.userId
    const late = w.command(
      'close_sessions',
      { user_id: target },
      { userId: m.people.admin.userId },
      {
        expires_at: new Date(Date.parse(m.clock()) - 1).toISOString(),
      },
    )
    w.remote.receive(late)
    expect(w.outcome(late.id)).toMatchObject({ status: 'rejected', reason: 'expired' })
    const block = w.command(
      'block_user',
      { user_id: target, reason: 'Se fue' },
      { userId: m.people.admin.userId },
    )
    expect(w.remote.receive(block)).toBe(true)
    expect(w.remote.receive(block)).toBe(true)
    expect(w.outcome(block.id)).toMatchObject({ status: 'applied', message: 'Bloqueada' })
    expect(w.staffChanges()).toBe(1)
    expect(m.db.prepare('SELECT count(*) AS n FROM remote_commands').get()?.n).toBe(2)
  })

  it('close sessions: every device of that person leaves now', () => {
    const w = world()
    const { m } = w
    const a = m.pair('waiter')
    const b = m.pair('waiter', 'Otro')
    m.signIn(a.connection, 'waiter')
    m.signIn(b.connection, 'waiter')
    const c = w.command(
      'close_sessions',
      { user_id: m.people.waiter.userId },
      { userId: m.people.admin.userId },
    )
    w.remote.receive(c)
    expect(w.outcome(c.id)).toMatchObject({ status: 'applied', message: 'Se cerraron 2 sesiones' })
    const told = w.messages.filter((x) => x.type === 'sessions_closed')
    expect(told).toHaveLength(1)
    expect(
      m.db
        .prepare('SELECT count(*) AS n FROM sessions WHERE user_id = ? AND closed_at IS NULL')
        .get(m.people.waiter.userId)?.n,
    ).toBe(0)
    // Not oneself, nor someone who does not exist.
    const self = w.command(
      'close_sessions',
      { user_id: m.people.admin.userId },
      { userId: m.people.admin.userId },
    )
    w.remote.receive(self)
    expect(w.outcome(self.id)).toMatchObject({ status: 'rejected', reason: 'invalid' })
    const ghost = w.command(
      'close_sessions',
      { user_id: newId() },
      { userId: m.people.admin.userId },
    )
    w.remote.receive(ghost)
    expect(w.outcome(ghost.id)).toMatchObject({ status: 'rejected', reason: 'no_user' })
  })

  it('a command left halfway is finished when resent, or ends as interrupted once its time is over', () => {
    const w = world()
    const { m } = w
    const halfway = (c: RemoteCommand) =>
      m.db
        .prepare(
          `INSERT INTO remote_commands (id, restaurant_id, kind, data, requested_by,
             requested_by_name, issued_at, expires_at, received_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          c.id,
          m.restaurantId,
          c.kind,
          JSON.stringify(c.data),
          c.by.user_id,
          c.by.name,
          c.issued_at,
          c.expires_at,
          m.clock(),
        )
    const resent = w.command(
      'unblock_user',
      { user_id: m.people.waiter.userId },
      { userId: m.people.admin.userId },
    )
    halfway(resent)
    expect(w.remote.receive(resent)).toBe(true)
    expect(w.outcome(resent.id)).toMatchObject({ status: 'applied' })
    const lost = w.command(
      'unblock_user',
      { user_id: m.people.waiter.userId },
      { userId: m.people.admin.userId },
    )
    halfway(lost)
    w.remote.recover()
    expect(w.outcome(lost.id)).toMatchObject({ status: 'received' })
    m.advance(COMMAND_TTL_MS + 1)
    w.remote.recover()
    expect(w.outcome(lost.id)).toMatchObject({ status: 'rejected', reason: 'interrupted' })
    expect(w.remote.unreportedResults().map((r) => r.id)).toContain(lost.id)
  })

  it('a command without the panel’s access is refused even with the action’s permission', () => {
    const w = world()
    const { m } = w
    const supervisorRole = m.db
      .prepare('SELECT role_id FROM users WHERE id = ?')
      .get(m.people.supervisor.userId)?.role_id
    insertVersioned(
      m.db,
      'role_permissions',
      m.restaurantId,
      { role_id: String(supervisorRole), permission: 'manage_users' },
      SYSTEM,
      m.clock(),
    )
    const c = w.command(
      'close_sessions',
      { user_id: m.people.waiter.userId },
      { userId: m.people.supervisor.userId },
    )
    w.remote.receive(c)
    expect(w.outcome(c.id)).toMatchObject({ status: 'rejected', reason: 'no_permission' })
  })

  it('results are reported once: marked when the cloud has them', () => {
    const w = world()
    const c = w.command(
      'unblock_user',
      { user_id: w.m.people.waiter.userId },
      { userId: w.m.people.admin.userId },
    )
    w.remote.receive(c)
    expect(w.reports()).toBe(1)
    expect(w.remote.unreportedResults()).toEqual([
      { id: c.id, status: 'applied', reason: null, message: 'No estaba bloqueada' },
    ])
    w.remote.markResultsReported([c.id])
    expect(w.remote.unreportedResults()).toEqual([])
  })
})

describe('remote authorization', () => {
  // What the hub takes from its own order (the device does not describe it).
  const SUMMARY = {
    table: null,
    product: 'Aperol Spritz',
    quantity: 1,
    amount: 32_000,
    reason: 'Error del mesero',
  }

  function asked(options: { connected?: boolean } = {}) {
    const w = world(options)
    const { m } = w
    const p = orderWithSentItem(m)
    const base = Number(m.db.prepare('SELECT max(sequence) AS s FROM events').get()?.s)
    const event = m.event(p.connection, p.session, 'ItemVoided', voidData(p.itemId), {
      aggregate_id: p.order,
      base_sequence: base,
      reason: 'Error del mesero',
    })
    const { signature: _s, ...unsigned } = event
    const input = {
      sessionId: p.session.sessionId,
      secret: p.session.secret,
      event: unsigned as NewEvent,
    }
    const decide = (by: string, approve = true, reason: string | null = null) => {
      const c = w.command(
        'authorization_decision',
        { request_id: requestId(), approve, reason },
        { userId: by },
      )
      w.remote.receive(c)
      return w.outcome(c.id)
    }
    let id = ''
    const requestId = () => id
    const ask = () => {
      const r = w.remote.request(p.connection, input)
      if (r.ok) id = r.state.id
      return r
    }
    /** The device puts the approval in its event and signs it again (as with a PIN). */
    const withApproval = (authorizationId: string) =>
      m.signed(p.session, { ...unsigned, authorization_id: authorizationId } as NewEvent)
    return { ...w, p, input, ask, decide, withApproval, requestId }
  }

  it('approved from the panel: the same approval a PIN gives, and the reducer applies the void', () => {
    const a = asked()
    const r = a.ask()
    expect(r).toMatchObject({ ok: true, state: { status: 'pending', authorization_id: null } })
    expect(a.reports()).toBe(1)
    const [up] = a.remote.unreportedRequests()
    expect(up?.request).toMatchObject({
      action: 'void_sent_item',
      summary: SUMMARY,
      requested_by: { user_id: a.m.people.waiter.userId, name: 'Ana' },
      status: 'pending',
    })
    // 4 minutes later someone with «Autorizar a distancia» approves it.
    a.m.advance(4 * 60_000)
    expect(a.decide(a.m.people.admin.userId)).toMatchObject({
      status: 'applied',
      message: 'Autorizada',
    })
    const state = a.remote.state(a.p.connection, { ...a.input, id: a.requestId() })
    expect(state).toMatchObject({
      ok: true,
      state: { status: 'approved', decided_by: 'Administrador del sistema' },
    })
    const authorizationId = (state as { state: { authorization_id: string } }).state
      .authorization_id
    // Only the device that asked hears it (the listening register is another one).
    expect(a.messages.some((x) => x.type === 'remote_authorization')).toBe(false)
    const result = a.m.hub.receiveBatch(a.p.connection, [a.withApproval(authorizationId)])
      .results[0]
    expect(result).toMatchObject({
      status: 'confirmed',
      acceptance: { authorized_by_id: a.m.people.admin.userId },
    })
    expect(a.m.hub.order(a.p.order)?.items[a.p.itemId]?.status).toBe('voided')
    // The record says it came from the panel and who decided.
    expect(
      a.m.db
        .prepare(
          'SELECT supervisor_id, remote_request_id, used_at FROM authorizations WHERE id = ?',
        )
        .get(authorizationId),
    ).toMatchObject({
      supervisor_id: a.m.people.admin.userId,
      remote_request_id: a.requestId(),
    })
    // Used once: the same approval does not serve again.
    expect(
      a.m.db.prepare('SELECT used_at FROM authorizations WHERE id = ?').get(authorizationId)
        ?.used_at,
    ).not.toBeNull()
  })

  it('only someone with the permission, not blocked, and not whoever asked', () => {
    const a = asked()
    a.ask()
    expect(a.decide(a.m.people.supervisor.userId)).toMatchObject({
      status: 'rejected',
      reason: 'no_permission',
    })
    expect(a.decide(a.m.people.waiter.userId)).toMatchObject({
      status: 'rejected',
      reason: 'no_permission',
    })
    // A role given «Autorizar a distancia» by the restaurant: the waiter asked, so not them.
    insertVersioned(
      a.m.db,
      'role_permissions',
      a.m.restaurantId,
      { role_id: a.m.roles.waiter, permission: 'authorize_remotely' },
      SYSTEM,
      a.m.clock(),
    )
    // Without the panel's access the hub still says no (the cloud's copy may be late).
    expect(a.decide(a.m.people.waiter2.userId)).toMatchObject({
      status: 'rejected',
      reason: 'no_permission',
    })
    insertVersioned(
      a.m.db,
      'role_permissions',
      a.m.restaurantId,
      { role_id: a.m.roles.waiter, permission: 'remote_access' },
      SYSTEM,
      a.m.clock(),
    )
    expect(a.decide(a.m.people.waiter.userId)).toMatchObject({ status: 'rejected', reason: 'self' })
    expect(a.decide(a.m.people.waiter2.userId)).toMatchObject({ status: 'applied' })
  })

  it('an approval whose decider was blocked before the event arrived does not count', () => {
    const a = asked()
    a.ask()
    expect(a.decide(a.m.people.manager.userId)).toMatchObject({ status: 'applied' })
    const state = a.remote.state(a.p.connection, { ...a.input, id: a.requestId() })
    const authorizationId = (state as { state: { authorization_id: string } }).state
      .authorization_id
    blockStaffMember(
      a.m.db,
      a.m.restaurantId,
      a.m.people.manager.userId,
      'prueba',
      { userId: a.m.people.admin.userId, deviceId: null },
      a.m.clock(),
    )
    expect(
      a.m.hub.receiveBatch(a.p.connection, [a.withApproval(authorizationId)]).results[0],
    ).toMatchObject({
      status: 'rejected',
      reason: 'invalid_authorization',
    })
  })

  it('the approval is for the order as it was when asked: a change in between voids it', () => {
    const a = asked()
    a.ask()
    expect(a.decide(a.m.people.admin.userId)).toMatchObject({ status: 'applied' })
    const state = a.remote.state(a.p.connection, { ...a.input, id: a.requestId() })
    const authorizationId = (state as { state: { authorization_id: string } }).state
      .authorization_id
    // Someone adds to the order meanwhile: what the panel approved is not what would apply.
    const base = Number(a.m.db.prepare('SELECT max(sequence) AS s FROM events').get()?.s)
    const added = a.m.hub.receiveBatch(a.p.connection, [
      a.m.event(a.p.connection, a.p.session, 'ItemAdded', item(), {
        aggregate_id: a.p.order,
        base_sequence: base,
      }),
    ]).results[0]
    expect(added?.status).toBe('confirmed')
    expect(
      a.m.hub.receiveBatch(a.p.connection, [a.withApproval(authorizationId)]).results[0],
    ).toMatchObject({ status: 'rejected', reason: 'invalid_authorization' })
  })

  it('the panel sees what the hub has: canceling shows the order’s net', () => {
    const w = world()
    const p = orderWithSentItem(w.m)
    const base = Number(w.m.db.prepare('SELECT max(sequence) AS s FROM events').get()?.s)
    const { signature: _s, ...event } = w.m.event(
      p.connection,
      p.session,
      'OrderCanceled',
      {},
      {
        aggregate_id: p.order,
        base_sequence: base,
        reason: 'Se fueron',
      },
    )
    const r = w.remote.request(p.connection, {
      sessionId: p.session.sessionId,
      secret: p.session.secret,
      event,
    })
    expect(r.ok).toBe(true)
    expect(w.remote.unreportedRequests()[0]?.request).toMatchObject({
      action: 'cancel_order',
      summary: { product: null, quantity: null, amount: 32_000, reason: 'Se fueron' },
    })
  })

  it('a large order can be canceled remotely: its amount reaches the panel (up to an order’s cap)', () => {
    const w = world()
    const { m } = w
    const { connection } = m.pair('waiter')
    const session = m.signIn(connection, 'waiter')
    const order = newId()
    const big = { ...item(), unit_price: 100_000_000, quantity: 20 }
    const opened = m.hub.receiveBatch(connection, [
      m.event(connection, session, 'OrderOpened', OPEN_ORDER, { aggregate_id: order }),
      m.event(connection, session, 'ItemAdded', big, { aggregate_id: order, base_sequence: 1 }),
    ])
    expect(opened.results.map((r) => r.status)).toEqual(['confirmed', 'confirmed'])
    const { signature: _s, ...event } = m.event(
      connection,
      session,
      'OrderCanceled',
      {},
      { aggregate_id: order, base_sequence: 2, reason: 'Se fueron' },
    )
    const r = w.remote.request(connection, {
      sessionId: session.sessionId,
      secret: session.secret,
      event,
    })
    expect(r.ok).toBe(true)
    const [read] = w.remote.unreportedRequests()
    expect(read?.request.summary.amount).toBe(2_000_000_000)
    expect(AuthorizationRequest.safeParse(read?.request).success).toBe(true)
  })

  it('a stored request that no longer passes does not stop the queues: it goes as it is, for the reporter to set aside', () => {
    const a = asked()
    expect(a.ask().ok).toBe(true)
    const good = a.requestId()
    // A row from an older version: its summary does not pass, or is not even JSON.
    const row = a.m.db
      .prepare('SELECT * FROM remote_authorizations WHERE id = ?')
      .get(good) as Record<string, string | number | null>
    const bad = newId()
    const copy = { ...row, id: bad, event_id: newId(), summary: JSON.stringify({ amount: -5 }) }
    const columns = Object.keys(copy)
    a.m.db
      .prepare(
        `INSERT INTO remote_authorizations (${columns.join(', ')})
         VALUES (${columns.map(() => '?').join(', ')})`,
      )
      .run(...Object.values(copy))
    const read = a.remote.unreportedRequests()
    expect(read.map((x) => x.request.id).sort()).toEqual([good, bad].sort())
    const valid = read.filter((x) => AuthorizationRequest.safeParse(x.request).success)
    expect(valid.map((x) => x.request.id)).toEqual([good])
    a.m.db.prepare('UPDATE remote_authorizations SET summary = ? WHERE id = ?').run('{no json', bad)
    expect(() => a.remote.unreportedRequests()).not.toThrow()
    // And results are read as before.
    expect(() => a.remote.unreportedResults()).not.toThrow()
  })

  it('rejected: the device hears it with the reason', () => {
    const a = asked()
    a.ask()
    expect(a.decide(a.m.people.admin.userId, false, 'Ese plato sí salió')).toMatchObject({
      status: 'applied',
      message: 'Rechazada',
    })
    expect(a.remote.state(a.p.connection, { ...a.input, id: a.requestId() })).toMatchObject({
      ok: true,
      state: { status: 'rejected', reason: 'Ese plato sí salió', authorization_id: null },
    })
  })

  it('expires at 5 minutes: then no answer applies, and the device and the cloud hear it', () => {
    const a = asked()
    a.ask()
    expect(a.timers.at(-1)?.ms).toBeGreaterThan(REMOTE_AUTHORIZATION_TTL_MS)
    a.m.advance(REMOTE_AUTHORIZATION_TTL_MS)
    a.timers.at(-1)?.job()
    expect(a.decide(a.m.people.admin.userId)).toMatchObject({
      status: 'rejected',
      reason: 'not_pending',
      message: 'Ya venció',
    })
    expect(a.remote.unreportedRequests()[0]?.request.status).toBe('expired')
  })

  it('the waiter cancels it before the answer; an answer after that does nothing', () => {
    const a = asked()
    a.ask()
    expect(a.remote.cancel(a.p.connection, { ...a.input, id: a.requestId() })).toMatchObject({
      ok: true,
      state: { status: 'canceled' },
    })
    expect(a.decide(a.m.people.admin.userId)).toMatchObject({
      status: 'rejected',
      reason: 'not_pending',
      message: 'El mesero ya la canceló',
    })
    expect(a.m.db.prepare('SELECT count(*) AS n FROM authorizations').get()?.n).toBe(0)
  })

  it('without the cloud’s channel it is not asked (the device asks for the PIN)', () => {
    const a = asked({ connected: false })
    expect(a.ask()).toMatchObject({ ok: false, code: 'offline' })
    expect(a.m.db.prepare('SELECT count(*) AS n FROM remote_authorizations').get()?.n).toBe(0)
  })

  it('only the 5 authorizable actions, of an event of this session, from an open session', () => {
    const a = asked()
    const note = { ...a.input.event, type: 'OrderNoteChanged', data: { notes: 'x' } }
    expect(a.remote.request(a.p.connection, { ...a.input, event: note })).toMatchObject({
      ok: false,
      code: 'invalid_data',
    })
    expect(
      a.remote.request(a.p.connection, { ...a.input, event: { ...a.input.event, data: {} } }),
    ).toMatchObject({ ok: false, code: 'invalid_data' })
    // Signed already, or someone else's.
    expect(
      a.remote.request(a.p.connection, {
        ...a.input,
        event: { ...a.input.event, signature: 'x'.repeat(64) },
      }),
    ).toMatchObject({ ok: false, code: 'invalid_data' })
    expect(
      a.remote.request(a.p.connection, {
        ...a.input,
        event: { ...a.input.event, user_id: a.m.people.admin.userId },
      }),
    ).toMatchObject({ ok: false, code: 'invalid_data' })
    // An order the hub does not have.
    expect(
      a.remote.request(a.p.connection, {
        ...a.input,
        event: { ...a.input.event, aggregate_id: newId() },
      }),
    ).toMatchObject({ ok: false, code: 'invalid_data' })
    expect(a.remote.request(a.p.connection, { ...a.input, secret: 'otro' })).toMatchObject({
      ok: false,
      code: 'invalid_session',
    })
    // Asking again for the same event gives the same request.
    const first = a.ask()
    const again = a.ask()
    expect(first.ok && again.ok && first.state.id === again.state.id).toBe(true)
  })

  it('removing a discount or taking extras off a sent item is not asked remotely: the panel could not show it as it is', () => {
    const w = world()
    const { m } = w
    const extra = { modifier_id: newId(), name: 'Doble', extra_price: 5_000 }
    const p = orderWithSentItem(m, [extra])
    const base = Number(m.db.prepare('SELECT max(sequence) AS s FROM events').get()?.s)
    const ask = (type: string, data: unknown) => {
      const { signature: _s, ...event } = m.event(p.connection, p.session, type as never, data, {
        aggregate_id: p.order,
        base_sequence: base,
        reason: 'Se equivocó',
      })
      return w.remote.request(p.connection, {
        sessionId: p.session.sessionId,
        secret: p.session.secret,
        event: event as NewEvent,
      })
    }
    expect(ask('DiscountRemoved', { discount_id: newId() })).toMatchObject({
      ok: false,
      code: 'invalid_data',
      message: 'Esa acción no se autoriza a distancia: pide el PIN',
    })
    expect(
      ask('ItemModifiedAfterSend', { item_id: p.itemId, ticket_id: p.ticketId, modifiers: [] }),
    ).toMatchObject({ ok: false, code: 'invalid_data' })
    expect(w.remote.unreportedRequests()).toEqual([])
  })

  it('another device’s session cannot read or cancel it', () => {
    const a = asked()
    a.ask()
    const other = a.m.pair('waiter', 'Otro')
    const s = a.m.signIn(other.connection, 'waiter2')
    expect(
      a.remote.state(other.connection, {
        sessionId: s.sessionId,
        secret: s.secret,
        id: a.requestId(),
      }),
    ).toMatchObject({ ok: false, code: 'invalid_data' })
    expect(
      a.remote.cancel(other.connection, {
        sessionId: s.sessionId,
        secret: s.secret,
        id: a.requestId(),
      }),
    ).toMatchObject({ ok: false })
  })

  it('an approved event changed after the approval is refused (bound to its content)', () => {
    const a = asked()
    a.ask()
    a.decide(a.m.people.admin.userId)
    const state = a.remote.state(a.p.connection, { ...a.input, id: a.requestId() })
    const authorizationId = (state as { state: { authorization_id: string } }).state
      .authorization_id
    const changed = a.m.signed(a.p.session, {
      ...a.withApproval(authorizationId),
      reason: 'Otro motivo',
    } as NewEvent)
    expect(a.m.hub.receiveBatch(a.p.connection, [changed]).results[0]).toMatchObject({
      status: 'rejected',
      reason: 'invalid_authorization',
    })
  })

  it('a request is re-sent to the cloud when it changes during an upload', () => {
    const a = asked()
    a.ask()
    const before = a.remote.unreportedRequests()
    a.m.advance(1000)
    a.remote.cancel(a.p.connection, { ...a.input, id: a.requestId() })
    a.remote.markRequestsReported(before.map((x) => ({ id: x.request.id, updatedAt: x.updatedAt })))
    expect(a.remote.unreportedRequests().map((x) => x.request.status)).toEqual(['canceled'])
  })
})
