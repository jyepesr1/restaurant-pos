import { describe, expect, it } from 'vitest'
import { parseHubMessage } from './protocol'

// What the device takes from the hub (pending from 0.10): each type with its schema.

const event = {
  id: '01JC0000000000000000000001',
  type: 'OrderOpened',
  schema_version: 1,
  aggregate_type: 'order',
  aggregate_id: '01JC0000000000000000000002',
  related: [],
  data: { channel: 'dine_in', table_id: null, guests: 2 },
  session_id: null,
  user_id: '01JC0000000000000000000003',
  device_id: '01JC0000000000000000000004',
  authorization_id: null,
  reason: null,
  device_time: '2026-10-24T15:00:00.000Z',
  hub_estimated_time: '2026-10-24T15:00:00.000Z',
  base_sequence: 0,
  sequence: 1,
  received_at: '2026-10-24T15:00:00.000Z',
  business_day: '2026-10-24',
  assignments: { day_number: 1 },
  affects: [],
  authorized_by_id: null,
}

describe('parseHubMessage', () => {
  it('takes every message the hub sends today', () => {
    const good = [
      { type: 'welcome', hub_instance: 'i', max_sequence: 3, hub_time: '2026-10-24T15:00:00Z' },
      { type: 'error', code: 'invalid_token', message: 'Vuelve a entrar' },
      {
        type: 'result',
        batch_id: 'b',
        results: [
          {
            id: event.id,
            status: 'confirmed',
            acceptance: {
              sequence: 1,
              received_at: event.received_at,
              business_day: event.business_day,
              assignments: {},
              affects: [],
              authorized_by_id: null,
            },
            conflict: 'sold_out',
          },
          { id: 'x', status: 'rejected', reason: 'table_occupied' },
          { id: 'y', status: 'quarantine' },
        ],
      },
      { type: 'events', events: [event], until: 1, has_more: false },
      { type: 'new', event, previous_until: 0, until: 1 },
      { type: 'pong', stamp: 's' },
      { type: 'heartbeat' },
      { type: 'catalog', version: 7 },
      {
        type: 'printers',
        printers: [
          { id: 'p', name: 'Cocina', status: 'failed', error: 'sin papel', pendingList: 2 },
        ],
      },
      {
        type: 'cloud',
        cloud: { state: 'up_to_date', pending: 0, last_upload_at: null, reachable: true },
      },
      { type: 'sessions_closed', session_ids: ['s1'] },
      { type: 'remote_authorization', id: 'r', status: 'approved' },
    ]
    for (const m of good) expect(parseHubMessage(m), m.type).toEqual(m)
  })

  it('lets through fields it does not know (a newer hub)', () => {
    expect(parseHubMessage({ type: 'heartbeat', extra: 1 })).toEqual({
      type: 'heartbeat',
      extra: 1,
    })
    expect(
      parseHubMessage({
        type: 'new',
        event: { ...event, future: true },
        previous_until: 0,
        until: 1,
      }),
    ).not.toBeNull()
  })

  it('drops an unknown type, a field of the wrong kind, or what is not a message', () => {
    const bad: unknown[] = [
      null,
      'hola',
      42,
      [],
      {},
      { type: 'otro' },
      { type: 'catalog', version: '7' },
      { type: 'catalog', version: -1 },
      { type: 'new', event: { ...event, sequence: 0 }, previous_until: 0, until: 1 },
      { type: 'new', event: { ...event, data: null }, previous_until: 0, until: 1 },
      { type: 'events', events: [{ id: 'x' }], until: 1, has_more: false },
      { type: 'events', events: [event], until: 1 },
      { type: 'result', batch_id: 'b', results: [{ id: 'x', status: 'maybe' }] },
      { type: 'sessions_closed', session_ids: 's1' },
      {
        type: 'printers',
        printers: [{ id: 'p', name: 'x', status: 'on', error: null, pendingList: 0 }],
      },
      { type: 'cloud', cloud: { state: 'flying', pending: 0, last_upload_at: null } },
      { type: 'welcome', hub_instance: 'i', max_sequence: 1.5, hub_time: 'x' },
      // The hub's fields the device reads, with the wrong kind (Codex, closing of phase 1).
      { type: 'new', event: { ...event, affects: {} }, previous_until: 0, until: 1 },
      { type: 'new', event: { ...event, unapplied: 'yes' }, previous_until: 0, until: 1 },
      { type: 'new', event: { ...event, assignments: [] }, previous_until: 0, until: 1 },
      { type: 'events', events: [{ ...event, affects: 'x' }], until: 1, has_more: false },
    ]
    for (const m of bad) expect(parseHubMessage(m)).toBeNull()
  })
})
