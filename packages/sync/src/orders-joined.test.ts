import { joinOrderNotes, newId, type OrderEvent } from '@pos/core'
import { describe, expect, it } from 'vitest'
import type { NetNode } from './testing/network'
import { item, NOW, setup } from './testing/setup'

// Joining two checks (`OrdersMerged`, owner 10-nov-2026) at the hub: tables of a merged group,
// repeated or concurrent joins, a stale device, restarting the hub, and the schema's refusals.
// Real events against the hub, without the client.

const WITH_REASON = new Set(['OrderCanceled', 'OrderReopened', 'ItemVoided'])

function hub() {
  const m = setup()
  const ana = m.network.device('ana')
  const beto = m.network.device('beto')
  const connection = (node: NetNode) => {
    const c = m.network.tokens.get(`token-${node.name}`)
    if (!c) throw new Error('no token')
    return c
  }
  /** `knows: false` sends `base_sequence: 0`: a device that was offline. */
  const submit = (
    who: NetNode,
    order: string,
    type: string,
    data: unknown,
    extras: Partial<Record<keyof OrderEvent, unknown>> & { knows?: boolean } = {},
  ) => {
    const { knows = true, ...rest } = extras
    return m.hub().receiveBatch(connection(who), [
      {
        id: newId(),
        type,
        schema_version: 1,
        aggregate_type: 'order',
        aggregate_id: order,
        related: [],
        data,
        session_id: null,
        user_id: who.userId,
        device_id: who.deviceId,
        authorization_id: null,
        reason: WITH_REASON.has(type) ? 'Prueba' : null,
        device_time: NOW,
        hub_estimated_time: NOW,
        base_sequence: knows ? m.store.maxSequence() : 0,
        ...rest,
      },
    ]).results[0]
  }
  const open = (who: NetNode, table: string | null) => {
    const order = newId()
    const result = submit(who, order, 'OrderOpened', {
      channel: 'dine_in',
      table_id: table,
      guests: 2,
    })
    return { order, result }
  }
  /** A dish added and sent to the kitchen. */
  const dish = (who: NetNode, order: string, price = 12_900) => {
    const it = item(price)
    submit(who, order, 'ItemAdded', it)
    submit(who, order, 'ItemsSent', {
      tickets: [{ ticket_id: newId(), station_id: newId(), item_ids: [it.item_id] }],
    })
    return it
  }
  /** The merge as the app builds it: a copy of each live item of `source`. */
  const mergeData = (target: string, source: string, orderNote?: string | null) => {
    const status = m.hub().order(source)
    const items = Object.values(status?.items ?? {})
      .filter((i) => i.status !== 'voided')
      .map((i) => ({
        item: {
          item_id: i.id,
          product_id: i.productId,
          variant_id: i.variantId,
          name: i.name,
          unit_price: i.unitPrice,
          tax_type: i.taxType,
          rate: i.rate,
          quantity: i.quantity,
          guest: i.guest,
          course: i.course,
          modifiers: i.modifiers.map((x) => ({
            modifier_id: x.modifierId,
            name: x.name,
            extra_price: x.extraPrice,
          })),
          notes: i.notes,
        },
        status: i.status,
        voided_quantity: i.voidedQuantity,
        added_by: i.addedBy,
      }))
    const note =
      orderNote === undefined
        ? joinOrderNotes(m.hub().order(target)?.notes ?? null, status?.notes ?? null, 'Mesa 5')
        : orderNote
    return { source_order_id: source, items, order_note: note }
  }
  const merge = (
    who: NetNode,
    target: string,
    source: string,
    extras: Partial<Record<keyof OrderEvent, unknown>> & { knows?: boolean } = {},
  ) =>
    submit(who, target, 'OrdersMerged', mergeData(target, source), {
      related: [source],
      ...extras,
    })
  return { m, ana, beto, submit, open, dish, merge, mergeData }
}

describe('joining a group of merged tables', () => {
  it('every table of the source becomes free; the target keeps its own group', () => {
    const { m, ana, beto, open, dish, merge, submit } = hub()
    const [t1, t2, t3, t4] = [newId(), newId(), newId(), newId()]
    const source = open(ana, t1).order
    submit(ana, source, 'TablesMerged', { table_ids: [t2] })
    dish(ana, source)
    const target = open(ana, t3).order
    submit(ana, target, 'TablesMerged', { table_ids: [t4] })
    expect(merge(ana, target, source)?.status).toBe('confirmed')

    expect(m.hub().hasOpenOrder(t1)).toBe(false)
    expect(m.hub().hasOpenOrder(t2)).toBe(false)
    expect(m.hub().hasOpenOrder(t3)).toBe(true)
    expect(m.hub().hasOpenOrder(t4)).toBe(true)
    expect(m.network.floor.hasOpenOrder(t2)).toBe(false)
    expect(m.hub().order(target)?.mergedTables).toEqual([t4])
    // Another device can open either freed table, and the target can move to one.
    expect(open(beto, t2).result).toMatchObject({ status: 'confirmed', conflict: null })
    expect(submit(ana, target, 'OrderMovedTable', { target_table_id: t1 })?.status).toBe(
      'confirmed',
    )
  })

  it('also after restarting the hub: the source stays canceled and its tables stay free', () => {
    const { m, ana, open, dish, merge, submit } = hub()
    const [t1, t2, t3] = [newId(), newId(), newId()]
    const source = open(ana, t1).order
    submit(ana, source, 'TablesMerged', { table_ids: [t2] })
    const it = dish(ana, source)
    const target = open(ana, t3).order
    expect(merge(ana, target, source)?.status).toBe('confirmed')
    m.network.crashHub()
    expect(m.hub().order(source)).toMatchObject({ status: 'canceled', mergedInto: target })
    expect(m.hub().order(target)?.items[it.item_id]?.status).toBe('sent')
    expect(m.hub().hasOpenOrder(t1)).toBe(false)
    expect(m.hub().hasOpenOrder(t2)).toBe(false)
    expect(m.network.floor.hasOpenOrder(t3)).toBe(true)
  })
})

describe('repeated, crossed and concurrent joins', () => {
  it('sending the same event again (same id) is idempotent: it is not applied twice', () => {
    const { m, ana, open, dish, mergeData, submit } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const target = open(ana, newId()).order
    const id = newId()
    const data = mergeData(target, source)
    const base_sequence = m.store.maxSequence()
    const send = () =>
      submit(ana, target, 'OrdersMerged', data, { related: [source], id, base_sequence })
    expect(send()?.status).toBe('confirmed')
    const count = m.store.maxSequence()
    expect(send()?.status).toBe('confirmed')
    expect(m.store.maxSequence()).toBe(count)
    expect(Object.keys(m.hub().order(target)?.items ?? {})).toHaveLength(1)
  })

  it('a new join of the same source (another event id) is rejected', () => {
    const { m, ana, open, dish, mergeData, merge, submit } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const target = open(ana, newId()).order
    const data = mergeData(target, source)
    expect(merge(ana, target, source)?.status).toBe('confirmed')
    expect(submit(ana, target, 'OrdersMerged', data, { related: [source] })).toMatchObject({
      status: 'rejected',
    })
    expect(Object.keys(m.hub().order(target)?.items ?? {})).toHaveLength(1)
  })

  it('an order cannot be joined into itself (the schema refuses it)', () => {
    const { m, ana, open, dish, mergeData, submit } = hub()
    const a = open(ana, newId()).order
    dish(ana, a)
    const before = m.store.maxSequence()
    const r = submit(ana, a, 'OrdersMerged', mergeData(a, a), { related: [a] })
    expect(r?.status).toBe('rejected')
    expect(m.hub().order(a)?.status).toBe('open')
    expect(m.store.maxSequence()).toBe(before)
  })

  it('two devices join the same source into two targets: only the first one wins', () => {
    const { m, ana, beto, open, dish, merge } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const x = open(ana, newId()).order
    const y = open(beto, newId()).order
    expect(merge(ana, x, source)?.status).toBe('confirmed')
    // The second one did not know about the first: still rejected, never a saved conflict.
    const second = merge(beto, y, source, { knows: false })
    expect(second).toMatchObject({ status: 'rejected' })
    expect(Object.keys(m.hub().order(y)?.items ?? {})).toHaveLength(0)
    expect(Object.keys(m.hub().order(x)?.items ?? {})).toHaveLength(1)
  })

  it('joining A into B while B is joined into A: only one of them goes through', () => {
    const { m, ana, beto, open, dish, merge } = hub()
    const a = open(ana, newId()).order
    const b = open(beto, newId()).order
    dish(ana, a)
    dish(beto, b)
    expect(merge(ana, a, b)?.status).toBe('confirmed')
    expect(merge(beto, b, a, { knows: false })?.status).toBe('rejected')
    expect(m.hub().order(a)?.status).toBe('open')
    expect(m.hub().order(b)).toMatchObject({ status: 'canceled', mergedInto: a })
    expect(Object.keys(m.hub().order(a)?.items ?? {})).toHaveLength(2)
  })

  it('a join into a canceled or closed target is rejected and the source stays open', () => {
    const { m, ana, open, dish, merge, submit } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const gone = open(ana, newId()).order
    submit(ana, gone, 'OrderCanceled', {})
    const closed = open(ana, newId()).order
    submit(ana, closed, 'OrderClosed', {})
    expect(merge(ana, gone, source)?.status).toBe('rejected')
    expect(merge(ana, closed, source)?.status).toBe('rejected')
    expect(m.hub().order(source)?.status).toBe('open')
  })
})

describe('a device that did not know the latest (offline for a while)', () => {
  it('the source changed meanwhile: rejected, not saved as a conflict, nothing changes', () => {
    const { m, ana, beto, open, dish, mergeData, submit } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const target = open(beto, newId()).order
    // Beto's phone copied the source, then Ana added a dish to it.
    const stale = mergeData(target, source)
    dish(ana, source, 5_000)
    const r = submit(beto, target, 'OrdersMerged', stale, { related: [source], knows: false })
    expect(r).toMatchObject({ status: 'rejected', reason: 'mismatched_copy' })
    expect(m.hub().order(source)?.status).toBe('open')
    expect(Object.keys(m.hub().order(target)?.items ?? {})).toHaveLength(0)
    expect(m.store.conflicts()).toHaveLength(0)
  })

  it('the source got a note meanwhile: the join without it is rejected', () => {
    const { m, ana, beto, open, dish, mergeData, submit } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const target = open(beto, newId()).order
    const stale = mergeData(target, source)
    submit(ana, source, 'OrderNoteChanged', { notes: 'alérgico al maní' })
    submit(ana, source, 'ChangesSent', { item_ids: [], order_note: true })
    const r = submit(beto, target, 'OrdersMerged', stale, { related: [source], knows: false })
    expect(r).toMatchObject({ status: 'rejected', reason: 'mismatched_copy' })
    expect(m.hub().order(target)?.notes).toBeNull()
  })

  it('the target note changed meanwhile: the join is rejected, not overwriting it', () => {
    const { m, ana, beto, open, dish, mergeData, submit } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const target = open(beto, newId()).order
    const stale = mergeData(target, source, 'Mesa 5: sin cebolla')
    submit(ana, target, 'OrderNoteChanged', { notes: 'cumpleaños' })
    const r = submit(beto, target, 'OrdersMerged', stale, { related: [source], knows: false })
    expect(r).toMatchObject({ status: 'rejected', reason: 'mismatched_copy' })
    expect(m.hub().order(target)?.notes).toBe('cumpleaños')
    expect(m.hub().order(source)?.status).toBe('open')
  })

  it('a join with a valid copy is accepted even if the device was behind on other orders', () => {
    const { m, ana, beto, open, dish, merge } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const target = open(beto, newId()).order
    open(ana, newId())
    expect(merge(beto, target, source, { knows: false })?.status).toBe('confirmed')
    expect(m.hub().order(source)?.status).toBe('canceled')
  })
})

describe('what the schema refuses before the hub reads it', () => {
  it('a joined note over 500 characters is rejected, 500 exactly is accepted', () => {
    const { m, ana, open, dish, mergeData, submit } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const target = open(ana, newId()).order
    const long = submit(ana, target, 'OrdersMerged', mergeData(target, source, 'a'.repeat(501)), {
      related: [source],
    })
    expect(long?.status).toBe('rejected')
    expect(m.hub().order(source)?.status).toBe('open')
    const exact = submit(ana, target, 'OrdersMerged', mergeData(target, source, 'a'.repeat(500)), {
      related: [source],
    })
    expect(exact?.status).toBe('confirmed')
    expect(m.hub().order(target)?.notes).toHaveLength(500)
  })

  it('a join that does not name the source in `related` is rejected', () => {
    const { m, ana, open, dish, mergeData, submit } = hub()
    const source = open(ana, newId()).order
    dish(ana, source)
    const target = open(ana, newId()).order
    expect(
      submit(ana, target, 'OrdersMerged', mergeData(target, source), { related: [] })?.status,
    ).toBe('rejected')
    expect(m.hub().order(source)?.status).toBe('open')
  })
})
