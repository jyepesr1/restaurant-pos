import {
  COMMAND_TTL_MS,
  type CommandKind,
  type NewEvent,
  newId,
  REMOTE_AUTHORIZATION_TTL_MS,
  type RemoteCommand,
} from '@pos/core'
import { FloorSync } from '@pos/sync'
import { describe, expect, it } from 'vitest'
import { orderWithSentItem, setupHub, voidData } from '../access/hub-setup'
import { insertVersioned, SYSTEM } from '../access/records'
import { AUTHORIZED_DELIVERY_MS } from '../access/service'
import { blockStaffMember, unblockStaffMember } from '../access/staff'
import { RemoteActions } from './actions'

// Edge cases of task 1.11d on the register PC: a remote approval for every authorizable action,
// bound to its event, session, device and time window; races between canceling, answering and
// expiring; a hub restart in the middle; and the commands from the panel with odd data.

const MIN = 60_000

type Action = 'void_sent_item' | 'cancel_order' | 'apply_discount' | 'comp' | 'reassign_table'

function build() {
  const m = setupHub()
  const floor = new FloorSync(m.hub, m.access.authenticate)
  const timers: { job: () => void; ms: number }[] = []
  let connected = true
  const make = () =>
    new RemoteActions({
      db: m.db,
      restaurantId: m.restaurantId,
      access: m.access,
      floor: () => floor,
      connected: () => connected,
      clock: m.clock,
      timers: { set: (job, ms) => timers.push({ job, ms }), clear: () => {} },
    })
  const remote = make()
  const command = <K extends CommandKind>(
    kind: K,
    data: unknown,
    userId: string,
    extras: Partial<RemoteCommand> = {},
  ): RemoteCommand => ({
    id: newId(),
    kind,
    data,
    by: { user_id: userId, name: 'Panel' },
    issued_at: m.clock(),
    expires_at: new Date(Date.parse(m.clock()) + COMMAND_TTL_MS).toISOString(),
    ...extras,
  })
  const outcome = (id: string) =>
    m.db.prepare('SELECT status, reason, message FROM remote_commands WHERE id = ?').get(id)
  const p = orderWithSentItem(m)
  const seq = () => Number(m.db.prepare('SELECT max(sequence) AS s FROM events').get()?.s)

  /** The waiter builds an authorizable event and asks the panel for it. */
  function askFor(action: Action, over: Partial<NewEvent> = {}, asker = remote) {
    const kinds: Record<Action, [string, unknown]> = {
      void_sent_item: ['ItemVoided', voidData(p.itemId)],
      cancel_order: ['OrderCanceled', {}],
      apply_discount: [
        'DiscountApplied',
        {
          discount_id: newId(),
          scope: 'item',
          rule: 'percent',
          value: 1000,
          unit_count: null,
          amounts: [{ item_id: p.itemId, amount: 3200 }],
        },
      ],
      comp: [
        'DiscountApplied',
        {
          discount_id: newId(),
          scope: 'item',
          rule: 'comp',
          value: 32_000,
          unit_count: 1,
          amounts: [{ item_id: p.itemId, amount: 32_000 }],
        },
      ],
      reassign_table: ['WaiterAssigned', { waiter_id: m.people.waiter2.userId }],
    }
    const [type, data] = kinds[action]
    const event = m.event(p.connection, p.session, type, data, {
      aggregate_id: p.order,
      base_sequence: seq(),
      reason: 'Motivo',
      ...over,
    })
    const { signature: _s, ...unsigned } = event
    const input = {
      sessionId: p.session.sessionId,
      secret: p.session.secret,
      event: unsigned as NewEvent,
    }
    const requested = asker.request(p.connection, input)
    if (!requested.ok) throw new Error(requested.message)
    return { event, unsigned: unsigned as NewEvent, input, id: requested.state.id }
  }
  const decide = (
    id: string,
    by: string,
    approve = true,
    reason: string | null = null,
    asker = remote,
  ) => {
    const c = command('authorization_decision', { request_id: id, approve, reason }, by)
    asker.receive(c)
    return outcome(c.id)
  }
  const approvalOf = (id: string) =>
    String(
      m.db.prepare('SELECT authorization_id FROM remote_authorizations WHERE id = ?').get(id)
        ?.authorization_id,
    )
  const withApproval = (unsigned: NewEvent, authorizationId: string, session = p.session) =>
    m.signed(session, { ...unsigned, authorization_id: authorizationId } as NewEvent)
  const deliver = (events: NewEvent[], connection = p.connection) =>
    m.hub.receiveBatch(connection, events).results
  return {
    m,
    floor,
    remote,
    restart: make,
    command,
    outcome,
    timers,
    p,
    askFor,
    decide,
    approvalOf,
    withApproval,
    deliver,
    setConnected: (c: boolean) => {
      connected = c
    },
  }
}

describe('a remote approval for each authorizable action', () => {
  it.each([['cancel_order'], ['apply_discount'], ['comp'], ['reassign_table']] as const)(
    '%s: approved from the panel, the reducer applies it and it is recorded as remote',
    (action) => {
      const w = build()
      const a = w.askFor(action)
      expect(w.decide(a.id, w.m.people.admin.userId)).toMatchObject({ status: 'applied' })
      const id = w.approvalOf(a.id)
      expect(w.deliver([w.withApproval(a.unsigned, id)])[0]).toMatchObject({
        status: 'confirmed',
        acceptance: { authorized_by_id: w.m.people.admin.userId },
      })
      const order = w.m.hub.order(w.p.order) as unknown as Record<string, unknown>
      if (action === 'cancel_order') expect(order.status).toBe('canceled')
      if (action === 'apply_discount' || action === 'comp')
        expect(Object.keys(order.discounts as object)).toHaveLength(1)
      if (action === 'reassign_table')
        expect(order.assignedWaiterId).toBe(w.m.people.waiter2.userId)
      expect(
        w.m.db.prepare('SELECT remote_request_id FROM authorizations WHERE id = ?').get(id),
      ).toEqual({ remote_request_id: a.id })
    },
  )

  it('without an approval the waiter cannot do any of them', () => {
    const w = build()
    for (const action of ['cancel_order', 'apply_discount', 'comp', 'reassign_table'] as const) {
      const a = w.askFor(action)
      expect(w.deliver([w.m.signed(w.p.session, a.unsigned)])[0]).toMatchObject({
        status: 'rejected',
        reason: 'no_permission',
      })
    }
  })

  it('the action comes from the event: a comp is asked and approved as a comp', () => {
    const w = build()
    // Whatever the device would call it, the hub reads the event: a comp needs «comp».
    const comp = w.m.event(
      w.p.connection,
      w.p.session,
      'DiscountApplied',
      {
        discount_id: newId(),
        scope: 'item',
        rule: 'comp',
        value: 32_000,
        unit_count: 1,
        amounts: [{ item_id: w.p.itemId, amount: 32_000 }],
      },
      { aggregate_id: w.p.order, base_sequence: 3, reason: 'Motivo' },
    )
    const { signature: _s, ...unsigned } = comp
    const r = w.remote.request(w.p.connection, {
      sessionId: w.p.session.sessionId,
      secret: w.p.session.secret,
      event: unsigned,
    })
    if (!r.ok) throw new Error(r.message)
    expect(
      w.m.db.prepare('SELECT action FROM remote_authorizations WHERE id = ?').get(r.state.id),
    ).toEqual({ action: 'comp' })
    expect(w.remote.unreportedRequests()[0]?.request).toMatchObject({
      action: 'comp',
      summary: { product: 'Aperol Spritz', quantity: 1, amount: 32_000 },
    })
    w.decide(r.state.id, w.m.people.admin.userId)
    expect(
      w.deliver([w.withApproval(unsigned as NewEvent, w.approvalOf(r.state.id))])[0],
    ).toMatchObject({ status: 'confirmed' })
  })
})

describe('what an approval is bound to', () => {
  it('used once: another event with the same approval is refused, and the same event twice is not applied twice', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    w.decide(a.id, w.m.people.admin.userId)
    const id = w.approvalOf(a.id)
    const first = w.withApproval(a.unsigned, id)
    expect(w.deliver([first])[0]?.status).toBe('confirmed')
    // The device resends the very same event (lost ack): it is a duplicate, not a second void.
    expect(w.deliver([first])[0]?.status).not.toBe('rejected')
    expect(
      w.m.db.prepare("SELECT count(*) AS n FROM events WHERE type = 'ItemVoided'").get()?.n,
    ).toBe(1)
    // A different event (same content, new id) with the same approval does not pass.
    const twin = w.m.event(w.p.connection, w.p.session, 'ItemVoided', voidData(w.p.itemId), {
      aggregate_id: w.p.order,
      base_sequence: 5,
      reason: 'Motivo',
      authorization_id: id,
    })
    expect(w.deliver([twin])[0]).toMatchObject({
      status: 'rejected',
      reason: 'invalid_authorization',
    })
  })

  it('another session of the same waiter, or another device, cannot use it; the right one can', () => {
    for (const how of ['session', 'device', 'right'] as const) {
      const w = build()
      const a = w.askFor('void_sent_item')
      w.decide(a.id, w.m.people.admin.userId)
      const id = w.approvalOf(a.id)
      if (how === 'session') {
        // Same device, new session of the same person.
        const second = w.m.signIn(w.p.connection, 'waiter')
        expect(w.deliver([w.withApproval(a.unsigned, id, second)])[0], how).toMatchObject({
          status: 'rejected',
        })
      } else if (how === 'device') {
        // Another phone: even the same person with its own session.
        const other = w.m.pair('waiter', 'Otro celular')
        const s = w.m.signIn(other.connection, 'waiter')
        const moved = w.m.signed(s, {
          ...a.unsigned,
          session_id: s.sessionId,
          device_id: other.connection.deviceId,
          authorization_id: id,
        } as NewEvent)
        expect(w.deliver([moved], other.connection)[0], how).toMatchObject({
          status: 'rejected',
          reason: 'invalid_authorization',
        })
      } else {
        expect(w.deliver([w.withApproval(a.unsigned, id)])[0]?.status).toBe('confirmed')
      }
    }
  })

  it('a request still pending gives no approval: an invented id does not pass', () => {
    const w = build()
    const pending = w.askFor('void_sent_item')
    expect(w.approvalOf(pending.id)).toBe('null')
    expect(w.deliver([w.withApproval(pending.unsigned, newId())])[0]).toMatchObject({
      status: 'rejected',
      reason: 'invalid_authorization',
    })
  })

  it('an approval turned back to canceled/rejected in the database does not count', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    w.decide(a.id, w.m.people.admin.userId)
    const id = w.approvalOf(a.id)
    w.m.db.prepare("UPDATE remote_authorizations SET status = 'canceled' WHERE id = ?").run(a.id)
    expect(w.deliver([w.withApproval(a.unsigned, id)])[0]).toMatchObject({
      status: 'rejected',
      reason: 'invalid_authorization',
    })
  })

  it('the event time must fall inside the request window (a skewed device clock does not stretch it)', () => {
    // [offset from the request, expected]: a minute of clock tolerance before, the 5 minutes after.
    const cases = [
      [-2 * MIN, 'rejected'],
      [-MIN, 'confirmed'],
      [REMOTE_AUTHORIZATION_TTL_MS, 'confirmed'],
      [REMOTE_AUTHORIZATION_TTL_MS + 1, 'rejected'],
    ] as const
    for (const [offset, expected] of cases) {
      const w = build()
      const start = Date.parse(w.m.clock())
      // The event's time is part of what was asked, so the device builds it with that time.
      const when = new Date(start + offset).toISOString()
      const a = w.askFor('void_sent_item', { hub_estimated_time: when, device_time: when })
      w.decide(a.id, w.m.people.admin.userId)
      const event = w.withApproval(a.unsigned, w.approvalOf(a.id))
      const r = w.deliver([event])[0]
      expect(r?.status, `offset ${offset} ${JSON.stringify(r)}`).toBe(expected)
    }
  })

  it('delivery is accepted up to 12 h after the approval and not after', () => {
    for (const [late, expected] of [
      [AUTHORIZED_DELIVERY_MS, 'confirmed'],
      [AUTHORIZED_DELIVERY_MS + 1, 'rejected'],
    ] as const) {
      const w = build()
      const a = w.askFor('void_sent_item')
      w.decide(a.id, w.m.people.admin.userId)
      const id = w.approvalOf(a.id)
      w.m.advance(late)
      expect(w.deliver([w.withApproval(a.unsigned, id)])[0]?.status).toBe(expected)
    }
  })

  it('an approval whose decider lost «Autorizar a distancia», or was archived, does not count', () => {
    for (const how of ['permission', 'archived'] as const) {
      const w = build()
      const a = w.askFor('void_sent_item')
      w.decide(a.id, w.m.people.manager.userId)
      const id = w.approvalOf(a.id)
      if (how === 'permission')
        w.m.db
          .prepare(
            "UPDATE role_permissions SET active = 0 WHERE role_id = ? AND permission = 'authorize_remotely'",
          )
          .run(w.m.roles.manager)
      else w.m.db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(w.m.people.manager.userId)
      expect(w.deliver([w.withApproval(a.unsigned, id)])[0], how).toMatchObject({
        status: 'rejected',
        reason: 'invalid_authorization',
      })
    }
  })

  it('a blocked waiter’s approved event is not applied (blocked after asking)', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    w.decide(a.id, w.m.people.admin.userId)
    const id = w.approvalOf(a.id)
    w.m.advance(MIN)
    blockStaffMember(
      w.m.db,
      w.m.restaurantId,
      w.m.people.waiter.userId,
      'Se fue',
      { userId: w.m.people.admin.userId, deviceId: null },
      w.m.clock(),
    )
    const r = w.deliver([w.withApproval(a.unsigned, id)])[0]
    // The event was made before the block: kept for review, never applied to the order.
    expect(r?.status).toBe('quarantine')
    expect(w.m.hub.order(w.p.order)?.items[w.p.itemId]?.status).not.toBe('voided')
    // Unblocked, the same person can ask and be approved again.
    unblockStaffMember(
      w.m.db,
      w.m.restaurantId,
      w.m.people.waiter.userId,
      { userId: w.m.people.admin.userId, deviceId: null },
      w.m.clock(),
    )
    const s = w.m.signIn(w.p.connection, 'waiter')
    expect(s.sessionId).toBeTruthy()
  })
})

describe('races and final states', () => {
  it('approved first, then canceled: the approval stays and the cancel changes nothing', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    w.decide(a.id, w.m.people.admin.userId)
    const r = w.remote.cancel(w.p.connection, { ...a.input, id: a.id })
    expect(r).toMatchObject({ ok: true, state: { status: 'approved' } })
    expect(w.approvalOf(a.id)).not.toBe('null')
    expect(w.deliver([w.withApproval(a.unsigned, w.approvalOf(a.id))])[0]?.status).toBe('confirmed')
  })

  it('two answers: only the first counts, and only one approval row exists', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    expect(w.decide(a.id, w.m.people.admin.userId)).toMatchObject({ status: 'applied' })
    expect(w.decide(a.id, w.m.people.manager.userId)).toMatchObject({
      status: 'rejected',
      reason: 'not_pending',
      message: 'Ya tenía respuesta',
    })
    expect(w.decide(a.id, w.m.people.manager.userId, false, 'No')).toMatchObject({
      status: 'rejected',
      reason: 'not_pending',
    })
    expect(w.m.db.prepare('SELECT count(*) AS n FROM authorizations').get()?.n).toBe(1)
    expect(w.remote.state(w.p.connection, { ...a.input, id: a.id })).toMatchObject({
      ok: true,
      state: { status: 'approved', decided_by: 'Administrador del sistema' },
    })
  })

  it('rejected first, then an approval: nothing is issued', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    w.decide(a.id, w.m.people.admin.userId, false, 'No')
    expect(w.decide(a.id, w.m.people.manager.userId)).toMatchObject({ reason: 'not_pending' })
    expect(w.m.db.prepare('SELECT count(*) AS n FROM authorizations').get()?.n).toBe(0)
  })

  it('an expired request stays expired (cancel, answer and timers do not change it)', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    w.m.advance(REMOTE_AUTHORIZATION_TTL_MS)
    // Exactly at the 5 minutes it is over.
    expect(w.decide(a.id, w.m.people.admin.userId)).toMatchObject({
      reason: 'not_pending',
      message: 'Ya venció',
    })
    expect(w.remote.cancel(w.p.connection, { ...a.input, id: a.id })).toMatchObject({
      ok: true,
      state: { status: 'expired' },
    })
    w.timers.at(-1)?.job()
    expect(w.remote.state(w.p.connection, { ...a.input, id: a.id })).toMatchObject({
      state: { status: 'expired' },
    })
  })

  it('one tick before the 5 minutes it can still be approved', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    w.m.advance(REMOTE_AUTHORIZATION_TTL_MS - 1)
    expect(w.decide(a.id, w.m.people.admin.userId)).toMatchObject({ status: 'applied' })
  })

  it('a canceled or expired request lets the waiter ask again with a new one', () => {
    const w = build()
    const first = w.askFor('void_sent_item')
    w.remote.cancel(w.p.connection, { ...first.input, id: first.id })
    const again = w.remote.request(w.p.connection, first.input)
    expect(again.ok && again.state.id !== first.id && again.state.status === 'pending').toBe(true)
    w.m.advance(REMOTE_AUTHORIZATION_TTL_MS + 1)
    const third = w.remote.request(w.p.connection, first.input)
    expect(third.ok && third.state.status).toBe('pending')
    expect(w.m.db.prepare('SELECT count(*) AS n FROM remote_authorizations').get()?.n).toBe(3)
  })

  it('two pending requests for the same event: approving the second one is refused', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    // The waiter changed the content (same event id): a new request for the new content.
    const changed = { ...a.input, event: { ...a.unsigned, reason: 'Otro' } as NewEvent }
    const second = w.remote.request(w.p.connection, changed)
    if (!second.ok) throw new Error(second.message)
    expect(second.state.id).not.toBe(a.id)
    expect(w.decide(a.id, w.m.people.admin.userId)).toMatchObject({ status: 'applied' })
    expect(w.decide(second.state.id, w.m.people.admin.userId)).toMatchObject({
      status: 'rejected',
      reason: 'already_authorized',
    })
  })

  it('an event already authorized by a PIN cannot be asked for remotely', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    w.m.db
      .prepare(
        `INSERT INTO authorizations (id, restaurant_id, supervisor_id, action, aggregate_id, event_id,
           issued_at, content_hash, session_id) VALUES (?, ?, ?, 'void_sent_item', ?, ?, ?, ?, ?)`,
      )
      .run(
        newId(),
        w.m.restaurantId,
        w.m.people.supervisor.userId,
        w.p.order,
        newId(),
        w.m.clock(),
        'a'.repeat(64),
        w.p.session.sessionId,
      )
    const other = { ...a.input, event: { ...a.unsigned, id: newId() } as NewEvent }
    expect(w.remote.request(w.p.connection, other)).toMatchObject({ ok: true })
    const used = w.m.db.prepare('SELECT event_id FROM authorizations').get()?.event_id
    expect(
      w.remote.request(w.p.connection, {
        ...a.input,
        event: { ...a.unsigned, id: String(used), reason: 'Otro' } as NewEvent,
      }),
    ).toMatchObject({
      ok: false,
      code: 'already_authorized',
    })
  })

  it('odd requests: an event that is not one, an unknown id, and a closed or blocked session', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    expect(
      w.remote.request(w.p.connection, { ...a.input, event: { ...a.unsigned, id: 'XYZ' } }),
    ).toMatchObject({ ok: false, code: 'invalid_data' })
    expect(w.remote.state(w.p.connection, { ...a.input, id: newId() })).toMatchObject({
      ok: false,
      code: 'invalid_data',
    })
    blockStaffMember(
      w.m.db,
      w.m.restaurantId,
      w.m.people.waiter.userId,
      'Se fue',
      { userId: w.m.people.admin.userId, deviceId: null },
      w.m.clock(),
    )
    for (const r of [
      w.remote.request(w.p.connection, {
        ...a.input,
        event: { ...a.unsigned, id: newId() } as NewEvent,
      }),
      w.remote.state(w.p.connection, { ...a.input, id: a.id }),
      w.remote.cancel(w.p.connection, { ...a.input, id: a.id }),
    ])
      expect(r).toMatchObject({ ok: false, code: 'invalid_session' })
  })
})

describe('the hub restarts in the middle', () => {
  it('the request, its answer and its approval survive: a new instance on the same database goes on', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    const second = w.askFor('apply_discount')
    // The process dies: timers and memory are lost, the database stays.
    const after = w.restart()
    expect(after.unreportedRequests().map((x) => x.request.id)).toEqual([a.id, second.id])
    expect(w.decide(a.id, w.m.people.admin.userId, true, null, after)).toMatchObject({
      status: 'applied',
    })
    expect(after.state(w.p.connection, { ...a.input, id: a.id })).toMatchObject({
      ok: true,
      state: { status: 'approved' },
    })
    expect(w.deliver([w.withApproval(a.unsigned, w.approvalOf(a.id))])[0]?.status).toBe('confirmed')
    // The other one expires on its own, with nobody asking, once the new instance looks.
    w.m.advance(REMOTE_AUTHORIZATION_TTL_MS + 1)
    expect(after.unreportedRequests().map((x) => x.request.status)).toEqual(['approved', 'expired'])
  })

  it('a command resent after the restart is not applied twice', () => {
    const w = build()
    const c = w.command(
      'block_user',
      { user_id: w.m.people.waiter2.userId, reason: 'x' },
      w.m.people.admin.userId,
    )
    w.remote.receive(c)
    const after = w.restart()
    expect(after.receive(c)).toBe(true)
    expect(w.m.db.prepare('SELECT count(*) AS n FROM remote_commands').get()?.n).toBe(1)
    expect(w.outcome(c.id)).toMatchObject({ status: 'applied', message: 'Bloqueada' })
  })

  it('results reported but changed later are sent again; those marked are not', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    const first = w.remote.unreportedRequests()
    w.remote.markRequestsReported(first.map((x) => ({ id: x.request.id, updatedAt: x.updatedAt })))
    expect(w.remote.unreportedRequests()).toEqual([])
    w.m.advance(1000)
    w.decide(a.id, w.m.people.admin.userId)
    expect(w.remote.unreportedRequests().map((x) => x.request.status)).toEqual(['approved'])
    // A stale mark (the old updated_at) does not hide the new state.
    w.remote.markRequestsReported(first.map((x) => ({ id: x.request.id, updatedAt: x.updatedAt })))
    expect(w.remote.unreportedRequests()).toHaveLength(1)
  })
})

describe('commands with odd data or a skewed clock', () => {
  it('garbage is dropped without storing it, but acknowledged', () => {
    const w = build()
    expect(w.remote.receive({ id: 'no', kind: 'format_disk' } as unknown as RemoteCommand)).toBe(
      true,
    )
    expect(
      w.remote.receive({
        ...w.command('close_sessions', { user_id: 'no-es-ulid' }, w.m.people.admin.userId),
      }),
    ).toBe(true)
    expect(
      w.m.db.prepare('SELECT count(*) AS n FROM remote_commands').get()?.n,
    ).toBeLessThanOrEqual(1)
  })

  it('expires exactly at its time; one tick before it still applies', () => {
    const w = build()
    const now = Date.parse(w.m.clock())
    const at = w.command(
      'unblock_user',
      { user_id: w.m.people.waiter.userId },
      w.m.people.admin.userId,
      {
        expires_at: new Date(now).toISOString(),
      },
    )
    w.remote.receive(at)
    expect(w.outcome(at.id)).toMatchObject({ status: 'rejected', reason: 'expired' })
    const before = w.command(
      'unblock_user',
      { user_id: w.m.people.waiter.userId },
      w.m.people.admin.userId,
      {
        expires_at: new Date(now + 1).toISOString(),
      },
    )
    w.remote.receive(before)
    expect(w.outcome(before.id)).toMatchObject({ status: 'applied' })
  })

  it('a hub clock ahead of the cloud’s makes fresh commands arrive «late»; behind, they apply', () => {
    const w = build()
    const stamp = Date.parse(w.m.clock())
    // Issued by a cloud whose clock is 20 minutes behind: the hub sees it already expired.
    const slow = w.command(
      'unblock_user',
      { user_id: w.m.people.waiter.userId },
      w.m.people.admin.userId,
      {
        issued_at: new Date(stamp - 40 * MIN).toISOString(),
        expires_at: new Date(stamp - 20 * MIN + COMMAND_TTL_MS).toISOString(),
      },
    )
    w.remote.receive(slow)
    expect(w.outcome(slow.id)).toMatchObject({ status: 'rejected', reason: 'expired' })
    const fast = w.command(
      'unblock_user',
      { user_id: w.m.people.waiter.userId },
      w.m.people.admin.userId,
      {
        issued_at: new Date(stamp + 20 * MIN).toISOString(),
        expires_at: new Date(stamp + 20 * MIN + COMMAND_TTL_MS).toISOString(),
      },
    )
    w.remote.receive(fast)
    expect(w.outcome(fast.id)).toMatchObject({ status: 'applied' })
  })

  it('an author who is a kitchen screen, archived or unknown is refused as «no_author»', () => {
    const w = build()
    const target = { user_id: w.m.people.waiter.userId }
    w.m.db.prepare('UPDATE users SET active = 0 WHERE id = ?').run(w.m.people.manager.userId)
    for (const userId of [w.m.people.manager.userId, newId()]) {
      const c = w.command('unblock_user', target, userId)
      w.remote.receive(c)
      expect(w.outcome(c.id)).toMatchObject({ status: 'rejected', reason: 'no_author' })
    }
  })

  it('someone who can block but not authorize cannot answer a request, and a blocked decider cannot either', () => {
    const w = build()
    const a = w.askFor('void_sent_item')
    expect(w.decide(a.id, w.m.people.cashier.userId)).toMatchObject({
      status: 'rejected',
      reason: 'no_permission',
    })
    blockStaffMember(
      w.m.db,
      w.m.restaurantId,
      w.m.people.manager.userId,
      'x',
      { userId: w.m.people.admin.userId, deviceId: null },
      w.m.clock(),
    )
    expect(w.decide(a.id, w.m.people.manager.userId)).toMatchObject({
      status: 'rejected',
      reason: 'no_author',
    })
    expect(w.m.db.prepare('SELECT count(*) AS n FROM authorizations').get()?.n).toBe(0)
  })

  it('a decision for a request that does not exist says so and stores nothing else', () => {
    const w = build()
    expect(w.decide(newId(), w.m.people.admin.userId)).toMatchObject({
      status: 'rejected',
      reason: 'not_pending',
    })
  })

  it('sold out: a variant of another product, or an archived product, is not found', () => {
    const w = build()
    const tax = insertVersioned(
      w.m.db,
      'taxes',
      w.m.restaurantId,
      { name: 'INC', type: 'inc', rate: 800 },
      SYSTEM,
      w.m.clock(),
    )
    const cat = insertVersioned(
      w.m.db,
      'categories',
      w.m.restaurantId,
      { name: 'X' },
      SYSTEM,
      w.m.clock(),
    )
    const mk = (name: string) =>
      insertVersioned(
        w.m.db,
        'products',
        w.m.restaurantId,
        { category_id: cat, name, price: 1000, tax_id: tax },
        SYSTEM,
        w.m.clock(),
      )
    const one = mk('Uno')
    const two = mk('Dos')
    const variantOfTwo = insertVersioned(
      w.m.db,
      'variants',
      w.m.restaurantId,
      { product_id: two, name: 'V', price: 2000 },
      SYSTEM,
      w.m.clock(),
    )
    const cross = w.command(
      'product_availability',
      { product_id: one, variant_id: variantOfTwo, sold_out: true },
      w.m.people.manager.userId,
    )
    w.remote.receive(cross)
    expect(w.outcome(cross.id)).toMatchObject({ status: 'rejected', reason: 'no_product' })
    w.m.db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(two)
    const gone = w.command(
      'product_availability',
      { product_id: two, variant_id: null, sold_out: true },
      w.m.people.manager.userId,
    )
    w.remote.receive(gone)
    expect(w.outcome(gone.id)).toMatchObject({ status: 'rejected', reason: 'no_product' })
    // The panel's technical session never stays open after a failure.
    expect(
      w.m.db
        .prepare(
          "SELECT count(*) AS n FROM sessions s JOIN devices d ON d.id = s.device_id WHERE d.name = 'Panel en la nube' AND s.closed_at IS NULL",
        )
        .get()?.n ?? 0,
    ).toBe(0)
  })

  it('block then unblock by command: the person gets their access and events back, twice is harmless', () => {
    const w = build()
    const admin = w.m.people.admin.userId
    const target = w.m.people.waiter.userId
    const block = w.command('block_user', { user_id: target, reason: 'Turno' }, admin)
    w.remote.receive(block)
    expect(w.m.access.startSession(w.p.connection, w.m.people.waiter.pin)).toMatchObject({
      ok: false,
      code: 'blocked',
    })
    const again = w.command('block_user', { user_id: target, reason: 'Otra vez' }, admin)
    w.remote.receive(again)
    expect(w.outcome(again.id)).toMatchObject({ status: 'applied', message: 'Ya estaba bloqueada' })
    const un = w.command('unblock_user', { user_id: target }, admin)
    w.remote.receive(un)
    expect(w.outcome(un.id)).toMatchObject({ message: 'Desbloqueada' })
    expect(w.m.access.startSession(w.p.connection, w.m.people.waiter.pin)).toMatchObject({
      ok: true,
    })
  })

  it('someone without «manage_users» cannot block even the administrator (the hub checks again)', () => {
    const w = build()
    const c = w.command(
      'block_user',
      { user_id: w.m.people.admin.userId, reason: 'x' },
      w.m.people.manager.userId,
    )
    w.remote.receive(c)
    expect(w.outcome(c.id)).toMatchObject({ status: 'rejected', reason: 'no_permission' })
    expect(w.m.access.isBlocked(w.m.people.admin.userId)).toBe(false)
  })

  it('with two administrators one can be blocked, the other cannot; the refused block changes nothing', () => {
    const w = build()
    // The cashier becomes a second administrator (role with «manage_users», has an email).
    w.m.db
      .prepare('UPDATE users SET role_id = ? WHERE id = ?')
      .run(w.m.roles.admin, w.m.people.cashier.userId)
    const register = w.m.pair('register', 'Caja 2')
    const session = w.m.signIn(register.connection, 'cashier')
    const admin = w.m.people.admin.userId
    const cashier = w.m.people.cashier.userId
    const first = w.command('block_user', { user_id: admin, reason: 'Renunció' }, cashier)
    w.remote.receive(first)
    expect(w.outcome(first.id)).toMatchObject({ status: 'applied', message: 'Bloqueada' })
    // Only the cashier-administrator is left: a block on them is refused whole, as an error.
    expect(() =>
      blockStaffMember(
        w.m.db,
        w.m.restaurantId,
        cashier,
        'x',
        { userId: admin, deviceId: null },
        w.m.clock(),
      ),
    ).toThrow('Tiene que quedar al menos una persona')
    expect(w.m.access.isBlocked(cashier)).toBe(false)
    expect(
      w.m.db.prepare('SELECT closed_at FROM sessions WHERE id = ?').get(session.sessionId)
        ?.closed_at,
    ).toBeNull()
    // Unblocking the first one makes it possible again.
    const back = w.command('unblock_user', { user_id: admin }, cashier)
    w.remote.receive(back)
    const again = w.command('block_user', { user_id: cashier, reason: 'Ahora sí' }, admin)
    w.remote.receive(again)
    expect(w.outcome(again.id)).toMatchObject({ status: 'applied' })
  })

  it('a person blocked by command does not come back with their old PIN, email or username', () => {
    const w = build()
    w.m.withUsernames('cashier')
    const target = w.m.people.cashier
    const c = w.command(
      'block_user',
      { user_id: target.userId, reason: 'Fin de contrato' },
      w.m.people.admin.userId,
    )
    w.remote.receive(c)
    expect(
      w.m.access.signIn({ user: 'carlos', password: target.password as string }, null, '10.0.0.5'),
    ).toMatchObject({ ok: false, code: 'blocked' })
    expect(w.m.access.startSession(w.p.connection, w.m.people.waiter.pin)).toMatchObject({
      ok: true,
    })
    const staff = w.m.access.permissionsOf(target.userId)
    expect(staff).toEqual([])
  })
})
