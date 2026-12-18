import { type ApplicableEvent, type NewEvent, newId, type OrderEventType } from '@pos/core'
import type { Catalog, LocalEvent, LocalState } from '@pos/sync'

// Helpers for the floor tests: local events and a minimal catalog, with no network or database.

export const TIME = '2026-10-24T15:00:00.000Z'

let position = 0
let sequence = 0

/** A local event. With `status: 'confirmed'` it carries the hub fields and its sequence. */
export function local<T extends OrderEventType>(
  type: T,
  orderId: string,
  data: Extract<NewEvent, { type: T }>['data'],
  status: LocalState = 'confirmed',
  extras: Partial<NewEvent> = {},
): LocalEvent {
  const base = {
    id: newId(),
    type,
    schema_version: 1,
    aggregate_type: 'order',
    aggregate_id: orderId,
    related: [],
    data,
    session_id: null,
    user_id: newId(),
    device_id: newId(),
    authorization_id: null,
    reason: null,
    device_time: TIME,
    hub_estimated_time: TIME,
    base_sequence: 0,
    ...extras,
  }
  const accepted =
    status === 'confirmed'
      ? {
          sequence: ++sequence,
          received_at: TIME,
          business_day: '2026-10-24',
          assignments: type === 'OrderOpened' ? { day_number: 1 } : {},
          affects: [],
          authorized_by_id: null,
        }
      : {}
  return {
    event: { ...base, ...accepted } as ApplicableEvent,
    status,
    own: true,
    position: ++position,
  }
}

export const itemData = (fields: Record<string, unknown> = {}) => ({
  item_id: newId(),
  product_id: newId(),
  variant_id: null,
  name: 'Limonada',
  unit_price: 9_900,
  tax_type: 'inc' as const,
  rate: 800,
  quantity: 1,
  guest: null,
  course: null,
  modifiers: [],
  notes: null,
  catalog_version: 1,
  price_channel_id: null,
  ...fields,
})

export const opening = { channel: 'dine_in' as const, table_id: null, guests: 2 }

/** Minimal catalog: Cocina and Barra, one category for each and another with no station. */
export function testCatalog(fields: Partial<Catalog> = {}): Catalog {
  return {
    version: 4,
    restaurant: { name: 'Prueba', sessionIdleMin: 30 },
    zones: [],
    tables: [],
    elements: [],
    staff: [],
    stations: [
      { id: 'E-COCINA', name: 'Cocina' },
      { id: 'E-BARRA', name: 'Barra' },
    ],
    categories: [],
    ...fields,
  }
}

/**
 * Renumbers the sequence of the confirmed ones by their position: the tests build the
 * events in any order, but the hub numbers them in the order it accepts them.
 */
export function inOrder(locals: readonly LocalEvent[]): LocalEvent[] {
  let n = 0
  return locals.map((l) =>
    l.status === 'confirmed' ? { ...l, event: { ...l.event, sequence: ++n } } : l,
  )
}

/** What the scripted hub says of each event a device pushes. */
export type Verdict =
  | { status: 'confirmed' }
  | { status: 'rejected'; reason: string }
  | { status: 'quarantine' }

/**
 * A channel whose hub answers: «welcome» to the hello and a verdict (`verdict()`, confirmed by
 * default) to every event pushed. For the engine tests that wait for the hub's answer.
 */
export function answeringChannel(
  handlers: () => {
    onMessage(m: import('@pos/sync').HubMessage): void
  } | null,
  verdict: () => Verdict = () => ({ status: 'confirmed' }),
) {
  let next = 0
  return {
    send: (m: import('@pos/sync').DeviceMessage) => {
      const say = (msg: import('@pos/sync').HubMessage) =>
        setTimeout(() => handlers()?.onMessage(msg))
      if (m.type === 'hello')
        say({
          type: 'welcome',
          hub_instance: 'hub-de-prueba',
          max_sequence: 0,
          hub_time: new Date().toISOString(),
        })
      if (m.type === 'push')
        say({
          type: 'result',
          batch_id: m.batch_id,
          results: m.events.map((raw) => {
            const id = String((raw as { id: string }).id)
            const v = verdict()
            if (v.status !== 'confirmed') return { id, ...v }
            next += 1
            return {
              id,
              status: 'confirmed' as const,
              conflict: null,
              acceptance: {
                sequence: next,
                received_at: new Date().toISOString(),
                business_day: new Date().toISOString().slice(0, 10),
                assignments: {},
                affects: [],
                authorized_by_id: null,
              },
            }
          }),
        })
    },
    close: () => {},
  }
}
