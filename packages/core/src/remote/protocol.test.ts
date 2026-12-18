import { describe, expect, it } from 'vitest'
import { AUTHORIZABLE_PERMISSIONS, DEFAULT_ROLES, EMAIL_PERMISSIONS } from '../access/permissions'
import { newId } from '../id'
import {
  AuthorizationRequest,
  COMMAND_KINDS,
  COMMAND_PERMISSION,
  HubToCloud,
  RemoteCommand,
} from './protocol'

// The panel's commands to the hub (task 1.11d, ADR-020): each kind checks its own data, and the
// new permission «Autorizar a distancia» behaves as an email permission.

const command = (kind: string, data: unknown) => ({
  id: newId(),
  kind,
  data,
  by: { user_id: newId(), name: 'Ana' },
  issued_at: '2026-12-18T15:00:00.000Z',
  expires_at: '2026-12-18T15:02:00.000Z',
})

describe('remote commands', () => {
  it('checks the data of each kind', () => {
    const product = newId()
    expect(
      RemoteCommand.safeParse(
        command('product_availability', { product_id: product, variant_id: null, sold_out: true }),
      ).success,
    ).toBe(true)
    expect(
      RemoteCommand.safeParse(command('product_availability', { product_id: product })).success,
    ).toBe(false)
    expect(RemoteCommand.safeParse(command('block_user', { user_id: newId() })).success).toBe(false)
    expect(
      RemoteCommand.safeParse(command('block_user', { user_id: newId(), reason: '  ' })).success,
    ).toBe(false)
    expect(
      RemoteCommand.safeParse(
        command('authorization_decision', { request_id: newId(), approve: true, reason: null }),
      ).success,
    ).toBe(true)
    expect(RemoteCommand.safeParse(command('drop_tables', {})).success).toBe(false)
  })

  it('every kind names the permission the hub checks again', () => {
    for (const kind of COMMAND_KINDS) expect(COMMAND_PERMISSION[kind]).toBeTruthy()
    expect(COMMAND_PERMISSION.authorization_decision).toBe('authorize_remotely')
  })

  it('the hub only says hello or acknowledges', () => {
    expect(HubToCloud.safeParse({ type: 'hello' }).success).toBe(true)
    expect(HubToCloud.safeParse({ type: 'ack', id: newId() }).success).toBe(true)
    expect(HubToCloud.safeParse({ type: 'ack', id: 'x' }).success).toBe(false)
    expect(HubToCloud.safeParse({ type: 'result' }).success).toBe(false)
  })

  it('a request only names an authorizable action', () => {
    const base = {
      id: newId(),
      action: 'void_sent_item',
      aggregate_id: newId(),
      summary: {
        table: 'Mesa 4',
        order_number: 12,
        product: 'Spritz',
        quantity: 1,
        amount: 32000,
        reason: 'Error del mesero',
      },
      requested_by: { user_id: newId(), name: 'Luis' },
      device_name: 'Equipo de Luis',
      created_at: '2026-12-18T15:00:00.000Z',
      expires_at: '2026-12-18T15:05:00.000Z',
      status: 'pending',
      decided_by: null,
      decided_at: null,
      reason: null,
    }
    expect(AuthorizationRequest.safeParse(base).success).toBe(true)
    expect(AuthorizationRequest.safeParse({ ...base, action: 'void_payment' }).success).toBe(false)
  })
})

describe('«Autorizar a distancia»', () => {
  it('is an email permission, not authorizable with a PIN, and only the admin has it by default', () => {
    expect(EMAIL_PERMISSIONS.has('authorize_remotely')).toBe(true)
    expect(AUTHORIZABLE_PERMISSIONS.has('authorize_remotely')).toBe(false)
    expect(DEFAULT_ROLES.admin.permissions).toContain('authorize_remotely')
    for (const role of ['supervisor', 'cashier', 'reports', 'waiter'] as const)
      expect(DEFAULT_ROLES[role].permissions).not.toContain('authorize_remotely')
  })
})
