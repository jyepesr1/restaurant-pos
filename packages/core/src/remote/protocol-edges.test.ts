import { describe, expect, it } from 'vitest'
import { AUTHORIZABLE_PERMISSIONS, PERMISSIONS } from '../access/permissions'
import { newId } from '../id'
import { ORDER_TOTAL_LIMIT } from '../money/arithmetic'
import {
  AUTHORIZABLE_ACTION_NAMES,
  AUTHORIZATION_STATUSES,
  AuthorizationRequest,
  AuthorizationSummary,
  CHANNEL_REPLACED,
  CHANNEL_REVOKED,
  COMMAND_DATA,
  COMMAND_KINDS,
  COMMAND_PERMISSION,
  COMMAND_TTL_MS,
  CommandResult,
  HubToCloud,
  REMOTE_AUTHORIZATION_TTL_MS,
  RemoteCommand,
} from './protocol'

// Edge cases of the remote-action protocol (task 1.11d, ADR-020): the owner's decisions as
// constants, strict shapes (an extra field is refused), reasons trimmed and bounded, money in whole
// pesos, and times that must be real UTC instants.

const base = (kind: string, data: unknown, over: Record<string, unknown> = {}) => ({
  id: newId(),
  kind,
  data,
  by: { user_id: newId(), name: 'Ana' },
  issued_at: '2026-12-18T15:00:00.000Z',
  expires_at: '2026-12-18T15:02:00.000Z',
  ...over,
})

describe('the owner’s decisions are in the constants', () => {
  it('a request waits 5 minutes, a command 2, and the close codes are distinct private codes', () => {
    expect(REMOTE_AUTHORIZATION_TTL_MS).toBe(5 * 60_000)
    expect(COMMAND_TTL_MS).toBe(2 * 60_000)
    expect(CHANNEL_REVOKED).not.toBe(CHANNEL_REPLACED)
    for (const code of [CHANNEL_REVOKED, CHANNEL_REPLACED]) {
      expect(code).toBeGreaterThanOrEqual(4000)
      expect(code).toBeLessThan(5000)
    }
  })

  it('every kind has its data schema and a real permission; the 5 authorizable actions have a name', () => {
    for (const kind of COMMAND_KINDS) {
      expect(COMMAND_DATA[kind]).toBeDefined()
      expect(PERMISSIONS).toContain(COMMAND_PERMISSION[kind])
    }
    expect([...AUTHORIZABLE_PERMISSIONS].sort()).toEqual(
      Object.keys(AUTHORIZABLE_ACTION_NAMES).sort(),
    )
    expect(AUTHORIZATION_STATUSES).toEqual([
      'pending',
      'approved',
      'rejected',
      'canceled',
      'expired',
    ])
  })

  it('only the decision of a request needs «authorize_remotely»; blocking is for who manages staff', () => {
    expect(COMMAND_PERMISSION.authorization_decision).toBe('authorize_remotely')
    expect(COMMAND_PERMISSION.block_user).toBe('manage_users')
    expect(COMMAND_PERMISSION.unblock_user).toBe('manage_users')
    expect(COMMAND_PERMISSION.close_sessions).toBe('manage_users')
    expect(COMMAND_PERMISSION.product_availability).toBe('mark_product_sold_out')
  })
})

describe('commands: strict shapes', () => {
  const user = newId()
  it('a reason is trimmed, 1 to 200 characters, and blank is refused', () => {
    const block = (reason: unknown) =>
      RemoteCommand.safeParse(base('block_user', { user_id: user, reason })).success
    expect(block('x')).toBe(true)
    expect(block('x'.repeat(200))).toBe(true)
    expect(block('x'.repeat(201))).toBe(false)
    expect(block('')).toBe(false)
    expect(block('   \n\t ')).toBe(false)
    expect(block(null)).toBe(false)
    expect(block(5)).toBe(false)
    expect(COMMAND_DATA.block_user.parse({ user_id: user, reason: '  se fue  ' }).reason).toBe(
      'se fue',
    )
    // 200 characters after trimming: the spaces around do not count.
    expect(block(` ${'x'.repeat(200)} `)).toBe(true)
  })

  it('a rejection reason may be null (approving) but not an empty string', () => {
    const d = (reason: unknown) =>
      COMMAND_DATA.authorization_decision.safeParse({ request_id: newId(), approve: false, reason })
        .success
    expect(d(null)).toBe(true)
    expect(d('No salió')).toBe(true)
    expect(d('')).toBe(false)
    expect(d(undefined)).toBe(false)
  })

  it('extra fields, wrong types and missing parts are refused at every level', () => {
    const id = newId()
    const bad: [string, unknown][] = [
      ['close_sessions', { user_id: id, extra: 1 }],
      ['close_sessions', { user_id: 'abc' }],
      ['close_sessions', { user_id: id.toLowerCase() }],
      ['close_sessions', null],
      ['unblock_user', {}],
      ['product_availability', { product_id: id, sold_out: true }],
      ['product_availability', { product_id: id, variant_id: undefined, sold_out: true }],
      ['product_availability', { product_id: id, variant_id: null, sold_out: 'si' }],
      ['authorization_decision', { request_id: id, approve: 1, reason: null }],
      ['format_disk', {}],
    ]
    for (const [kind, data] of bad)
      expect(
        RemoteCommand.safeParse(base(kind, data)).success,
        `${kind} ${JSON.stringify(data)}`,
      ).toBe(false)
    expect(
      RemoteCommand.safeParse({ ...base('close_sessions', { user_id: id }), extra: 1 }).success,
    ).toBe(false)
    expect(
      RemoteCommand.safeParse(base('close_sessions', { user_id: id }, { by: { user_id: id } }))
        .success,
    ).toBe(false)
    expect(
      RemoteCommand.safeParse(
        base('close_sessions', { user_id: id }, { by: { user_id: id, name: 'x'.repeat(121) } }),
      ).success,
    ).toBe(false)
  })

  it('times must be UTC instants: an offset, a date alone or free text are refused', () => {
    const id = newId()
    for (const bad of [
      '2026-12-18',
      '2026-12-18T15:00:00-05:00',
      'mañana',
      '',
      '2026-13-40T00:00:00Z',
    ])
      expect(
        RemoteCommand.safeParse(base('close_sessions', { user_id: id }, { expires_at: bad }))
          .success,
        bad,
      ).toBe(false)
  })
})

describe('results, hub messages and requests', () => {
  it('a result is applied or rejected; «received» and extra fields are not for the cloud', () => {
    const r = (o: Record<string, unknown>) =>
      CommandResult.safeParse({ id: newId(), status: 'applied', reason: null, message: null, ...o })
        .success
    expect(r({})).toBe(true)
    expect(r({ status: 'rejected', reason: 'x'.repeat(60) })).toBe(true)
    expect(r({ reason: 'x'.repeat(61) })).toBe(false)
    expect(r({ message: 'x'.repeat(301) })).toBe(false)
    expect(r({ status: 'received' })).toBe(false)
    expect(r({ extra: true })).toBe(false)
    expect(r({ id: 'x' })).toBe(false)
  })

  it('the hub only says hello or acknowledges a real id; nothing else gets in', () => {
    for (const bad of [
      { type: 'hello', extra: 1 },
      { type: 'ack' },
      { type: 'ack', id: 'x' },
      { type: 'result', id: newId() },
      { type: 'command' },
      {},
      null,
      'hello',
    ])
      expect(HubToCloud.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    expect(HubToCloud.safeParse({ type: 'ack', id: newId() }).success).toBe(true)
  })

  it('the summary is in whole pesos: no decimals, no negatives, no overflow', () => {
    const s = (amount: unknown) =>
      AuthorizationSummary.safeParse({
        table: null,
        order_number: null,
        product: null,
        quantity: null,
        amount,
        reason: null,
      }).success
    expect(s(0)).toBe(true)
    expect(s(32_000)).toBe(true)
    expect(s(32_000.5)).toBe(false)
    expect(s(-1)).toBe(false)
    // Up to an order's own cap: a large order's cancel can be asked remotely (Codex, 1.11d).
    expect(s(ORDER_TOTAL_LIMIT)).toBe(true)
    expect(s(ORDER_TOTAL_LIMIT + 1)).toBe(false)
    expect(s('32000')).toBe(false)
    expect(s(Number.NaN)).toBe(false)
  })

  it('a request: each authorizable action passes, everything else (even a real permission) does not', () => {
    const req = (action: string) =>
      AuthorizationRequest.safeParse({
        id: newId(),
        action,
        aggregate_id: newId(),
        summary: {
          table: null,
          order_number: null,
          product: null,
          quantity: null,
          amount: null,
          reason: null,
        },
        requested_by: { user_id: newId(), name: 'Luis' },
        device_name: 'Celular',
        created_at: '2026-12-18T15:00:00.000Z',
        expires_at: '2026-12-18T15:05:00.000Z',
        status: 'pending',
        decided_by: null,
        decided_at: null,
        reason: null,
      }).success
    for (const a of AUTHORIZABLE_PERMISSIONS) expect(req(a)).toBe(true)
    for (const a of PERMISSIONS) if (!AUTHORIZABLE_PERMISSIONS.has(a)) expect(req(a), a).toBe(false)
    expect(req('__proto__')).toBe(false)
    expect(req('')).toBe(false)
  })
})
