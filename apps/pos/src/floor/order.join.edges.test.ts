import { joinOrderNotes, newId, type OrderState, rebuild, validateNewEvent } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { joinChecks, mergeData, tableLabel, whyNotJoin } from './order'
import { inOrder, itemData, local, opening, testCatalog } from './testing'

// Limits of joining two checks (owner, 10-nov-2026): 200 lines and 500 characters, exactly at the
// edge, the label of a table without name, and a source with nothing in it.

type Local = ReturnType<typeof local>

const T3 = newId()
const T5 = newId()
const catalog = testCatalog({
  tables: [
    { id: T3, name: '3' },
    { id: T5, name: '5' },
  ] as never,
})

const stateOf = (events: Local[], order: string): OrderState => {
  const s = rebuild(
    inOrder(events).map((l) => l.event),
    order,
  )
  if (!s) throw new Error('no state')
  return s
}

/** A target on table 3 and a source on table 5 with `lines` dishes and the given notes. */
function pair(lines: number, targetNote: string | null = null, sourceNote: string | null = null) {
  const target = newId()
  const source = newId()
  const events: Local[] = [
    local('OrderOpened', target, { ...opening, table_id: T3 }),
    ...(targetNote ? [local('OrderNoteChanged', target, { notes: targetNote })] : []),
    local('OrderOpened', source, { ...opening, table_id: T5 }),
    ...(sourceNote ? [local('OrderNoteChanged', source, { notes: sourceNote })] : []),
    ...Array.from({ length: lines }, () =>
      local('ItemAdded', source, itemData({ unit_price: 100 })),
    ),
  ]
  return { target, source, events }
}

describe('lines of the source', () => {
  it('200 lines can be joined and the event is valid; 201 are told in words', () => {
    const p = pair(200)
    const t = stateOf(p.events, p.target)
    const s = stateOf(p.events, p.source)
    expect(whyNotJoin(t, s, 'Mesa 5')).toBeNull()
    const data = mergeData(t, s, 'Mesa 5')
    expect(data.items).toHaveLength(200)
    const merge = local('OrdersMerged', p.target, data, 'pending', { related: [p.source] })
    expect(validateNewEvent(merge.event).ok).toBe(true)

    const over = pair(201)
    expect(
      whyNotJoin(stateOf(over.events, over.target), stateOf(over.events, over.source), 'Mesa 5'),
    ).toMatch(/demasiados productos/)
  })

  it('a fully voided line does not count toward the 200 and is not sent', () => {
    const p = pair(200)
    const extra = itemData({ unit_price: 100 })
    const events = [
      ...p.events,
      local('ItemAdded', p.source, extra),
      local('ItemRemoved', p.source, { item_id: extra.item_id }),
    ]
    const s = stateOf(events, p.source)
    expect(whyNotJoin(stateOf(events, p.target), s, 'Mesa 5')).toBeNull()
    expect(mergeData(stateOf(events, p.target), s, 'Mesa 5').items).toHaveLength(200)
  })

  it('a source with no dishes and no note joins with an empty list and no new note', () => {
    const p = pair(0)
    const t = stateOf(p.events, p.target)
    const s = stateOf(p.events, p.source)
    expect(whyNotJoin(t, s, 'Mesa 5')).toBeNull()
    expect(mergeData(t, s, 'Mesa 5')).toMatchObject({ items: [], order_note: null })
  })
})

describe('the joined note, at its limit', () => {
  it('a joined note of exactly 500 characters can be joined; 501 is told in words', () => {
    const sourceNote = 'y'.repeat(40)
    const fixed = joinOrderNotes('', sourceNote, 'Mesa 5')?.length ?? 0
    // « · » between the notes adds three characters.
    const own = 'x'.repeat(500 - fixed - 3)
    const ok = pair(1, own, sourceNote)
    const t = stateOf(ok.events, ok.target)
    const s = stateOf(ok.events, ok.source)
    expect(joinOrderNotes(t.notes, s.notes, 'Mesa 5')).toHaveLength(500)
    expect(whyNotJoin(t, s, 'Mesa 5')).toBeNull()
    const merge = local('OrdersMerged', ok.target, mergeData(t, s, 'Mesa 5'), 'pending', {
      related: [ok.source],
    })
    expect(validateNewEvent(merge.event).ok).toBe(true)

    const over = pair(1, `${own}x`, sourceNote)
    expect(
      whyNotJoin(stateOf(over.events, over.target), stateOf(over.events, over.source), 'Mesa 5'),
    ).toMatch(/notas juntas son muy largas/)
  })

  it('the same note on both tables is not repeated, so it never makes it too long', () => {
    const note = 'z'.repeat(450)
    const p = pair(1, note, note.toUpperCase())
    const t = stateOf(p.events, p.target)
    const s = stateOf(p.events, p.source)
    expect(whyNotJoin(t, s, 'Mesa 5')).toBeNull()
    expect(mergeData(t, s, 'Mesa 5').order_note).toBe(note)
  })
})

describe('naming the tables', () => {
  it('a table the plan no longer has gives «Mesa sin nombre»; a takeout order, «Pedido sin mesa»', () => {
    const p = pair(0)
    const ghost = { ...stateOf(p.events, p.source), tableId: newId(), mergedTables: [] }
    expect(tableLabel(catalog, ghost)).toBe('Mesa sin nombre')
    expect(tableLabel(catalog, { ...ghost, tableId: null })).toBe('Pedido sin mesa')
  })

  it('merged tables that no longer exist are left out of the name', () => {
    const p = pair(0)
    const s = { ...stateOf(p.events, p.source), mergedTables: [newId(), T3] }
    expect(tableLabel(catalog, s)).toBe('Mesa 5 + 3')
  })
})

// «Enviar y juntar» (`joinChecks`) with a stand-in for the engine: each confirmed event is added
// to the list and the orders are rebuilt from it, so what the second step reads is what the first
// one left. No hub, no clock.

type Call = { type: string; aggregate: string; data: unknown }

function fakeFloor(
  events: Local[],
  options: {
    rejects?: string
    hideSource?: boolean
    /** Fails this step as the engine does for a saved-unapplied event. */
    unapplied?: string
    /** Events that appear (another phone) right after this step is confirmed. */
    after?: Record<string, Local[]>
  } = {},
) {
  const list = [...events]
  const calls: Call[] = []
  const floor = {
    sync: {
      order: async (id: string) =>
        options.hideSource && calls.length > 0 && id === calls[0]?.aggregate
          ? null
          : (rebuild(
              inOrder(list).map((l) => l.event),
              id,
            ) ?? null),
    },
    recordConfirmed: async (type: string, aggregate: string, data: unknown) => {
      calls.push({ type, aggregate, data })
      if (options.rejects === type) throw new Error(`rejected ${type}`)
      if (options.unapplied === type) {
        const e = new Error('Esos cambios ya se enviaron')
        e.name = 'UnappliedError'
        throw e
      }
      list.push(local(type as never, aggregate, data as never, 'confirmed'))
      list.push(...(options.after?.[type] ?? []))
      return {} as never
    },
  }
  return { floor: floor as never as Parameters<typeof joinChecks>[0], calls }
}

/** Table 5 (source) with a dish in the kitchen and the given waiting changes. */
function withChanges(waiting: 'item' | 'note' | 'both' | 'none' | 'unsent-dish-and-item') {
  const s = twoSentTables()
  const events = [...s.events]
  if (waiting === 'item' || waiting === 'both' || waiting === 'unsent-dish-and-item')
    events.push(
      local('ItemModifiedAfterSend', s.source, {
        item_id: s.b.item_id,
        ticket_id: newId(),
        notes: 'sin hielo',
      }),
    )
  if (waiting === 'note' || waiting === 'both')
    events.push(local('OrderNoteChanged', s.source, { notes: 'alérgico al maní' }))
  if (waiting === 'unsent-dish-and-item') {
    s.neverSent = itemData({ name: 'Tiramisú' })
    events.push(local('ItemAdded', s.source, s.neverSent))
  }
  return { ...s, events }
}

function twoSentTables() {
  const target = newId()
  const source = newId()
  const a = itemData({ name: 'Pizza' })
  const b = itemData({ name: 'Spritz' })
  const sendOf = (order: string, id: string) =>
    local('ItemsSent', order, {
      tickets: [{ ticket_id: newId(), station_id: 'E-COCINA', item_ids: [id] }],
    })
  const events: Local[] = [
    local('OrderOpened', target, { ...opening, table_id: T3 }),
    local('ItemAdded', target, a),
    sendOf(target, a.item_id),
    local('OrderOpened', source, { ...opening, table_id: T5 }),
    local('ItemAdded', source, b),
    sendOf(source, b.item_id),
  ]
  return { target, source, a, b, events, neverSent: null as ReturnType<typeof itemData> | null }
}

describe('joinChecks: the steps it records', () => {
  it('nothing waiting: only the join, and it returns the name of the table', async () => {
    const s = withChanges('none')
    const { floor, calls } = fakeFloor(s.events)
    expect(await joinChecks(floor, catalog, s.target, s.source)).toBe('Mesa 5')
    expect(calls.map((c) => c.type)).toEqual(['OrdersMerged'])
  })

  it('only the note of the order waiting: «Enviar» goes with no dishes and the note flag', async () => {
    const s = withChanges('note')
    const { floor, calls } = fakeFloor(s.events)
    await joinChecks(floor, catalog, s.target, s.source)
    expect(calls.map((c) => c.type)).toEqual(['ChangesSent', 'OrdersMerged'])
    expect(calls[0]).toMatchObject({
      aggregate: s.source,
      data: { item_ids: [], order_note: true },
    })
    // The join, built after it, carries the note and is accepted by the reducer.
    expect(JSON.stringify(calls[1]?.data)).toContain('alérgico al maní')
  })

  it('a dish and the note waiting: one «Enviar» with both, before the join, on the other table', async () => {
    const s = withChanges('both')
    const { floor, calls } = fakeFloor(s.events)
    await joinChecks(floor, catalog, s.target, s.source)
    expect(calls[0]).toMatchObject({
      type: 'ChangesSent',
      aggregate: s.source,
      data: { item_ids: [s.b.item_id], order_note: true },
    })
    expect(calls[1]).toMatchObject({ type: 'OrdersMerged', aggregate: s.target })
  })

  it('a dish never sent is not in «Enviar»: it only travels with the join, as pending', async () => {
    const s = withChanges('unsent-dish-and-item')
    const { floor, calls } = fakeFloor(s.events)
    await joinChecks(floor, catalog, s.target, s.source)
    expect(calls[0]).toMatchObject({ type: 'ChangesSent', data: { item_ids: [s.b.item_id] } })
    const merged = calls[1]?.data as { items: { item: { item_id: string }; status: string }[] }
    const never = merged.items.find((m) => m.item.item_id === s.neverSent?.item_id)
    expect(never?.status).toBe('pending')
    expect(merged.items).toHaveLength(2)
  })

  it('a never-sent dish and nothing else: no «Enviar», it is not a change', async () => {
    const s = twoSentTables()
    const dessert = itemData({ name: 'Tiramisú' })
    const events = [...s.events, local('ItemAdded', s.source, dessert)]
    const { floor, calls } = fakeFloor(events)
    expect(whyNotJoin(stateOf(events, s.target), stateOf(events, s.source), 'Mesa 5')).toBeNull()
    await joinChecks(floor, catalog, s.target, s.source)
    expect(calls.map((c) => c.type)).toEqual(['OrdersMerged'])
  })

  it('if «Enviar» is rejected, the join is never recorded', async () => {
    const s = withChanges('item')
    const { floor, calls } = fakeFloor(s.events, { rejects: 'ChangesSent' })
    await expect(joinChecks(floor, catalog, s.target, s.source)).rejects.toThrow('rejected')
    expect(calls.map((c) => c.type)).toEqual(['ChangesSent'])
  })

  it('if the join is rejected after «Enviar», the error says the changes already went out and why it did not join', async () => {
    const s = withChanges('item')
    const { floor, calls } = fakeFloor(s.events, { rejects: 'OrdersMerged' })
    await expect(joinChecks(floor, catalog, s.target, s.source)).rejects.toThrow(
      'Los cambios de la mesa 5 ya salieron a cocina, pero no se pudo juntar: rejected OrdersMerged',
    )
    expect(calls.map((c) => c.type)).toEqual(['ChangesSent', 'OrdersMerged'])
  })

  it('a blocked source (it has payments) fails in words before recording anything', async () => {
    const s = withChanges('item')
    const events = [
      ...s.events,
      local('PaymentRecorded', s.source, {
        payment_id: newId(),
        check_id: null,
        register_shift_id: newId(),
        method: 'cash',
        amount: 100,
        tip: 0,
        tendered: 100,
        change: 0,
        rounding_adjustment: 0,
        rounding: null,
        cardTerminal: null,
        charge_reference: null,
      } as never),
    ]
    const { floor, calls } = fakeFloor(events)
    await expect(joinChecks(floor, catalog, s.target, s.source)).rejects.toThrow(/pagos/)
    expect(calls).toEqual([])
  })

  it('an order that is not on the phone any more fails in words before recording anything', async () => {
    const s = withChanges('item')
    const { floor, calls } = fakeFloor(s.events)
    await expect(joinChecks(floor, catalog, s.target, newId())).rejects.toThrow(/cambió/)
    expect(calls).toEqual([])
  })

  it('the source vanishes after «Enviar» (read again before the join): it stops with the same words', async () => {
    const s = withChanges('item')
    const { floor, calls } = fakeFloor(s.events, { hideSource: true })
    await expect(joinChecks(floor, catalog, s.target, s.source)).rejects.toThrow(/cambió/)
    expect(calls.map((c) => c.type)).toEqual(['ChangesSent'])
  })
})

describe('joinChecks: what changes while «Enviar» waits', () => {
  const payment = (order: string) =>
    local('PaymentRecorded', order, {
      payment_id: newId(),
      check_id: null,
      register_shift_id: newId(),
      method: 'cash',
      amount: 100,
      tip: 0,
      tendered: 100,
      change: 0,
      rounding_adjustment: 0,
      rounding: null,
      cardTerminal: null,
      charge_reference: null,
    } as never)

  it('a payment on the other table that shows up after «Enviar» stops the join with the block text', async () => {
    const s = withChanges('item')
    const { floor, calls } = fakeFloor(s.events, { after: { ChangesSent: [payment(s.source)] } })
    await expect(joinChecks(floor, catalog, s.target, s.source)).rejects.toThrow(
      'La mesa 5 ya tiene pagos',
    )
    expect(calls.map((c) => c.type)).toEqual(['ChangesSent'])
  })

  it('this table (the target) canceled meanwhile, after «Enviar»: it stops in words and the join is not recorded', async () => {
    const s = withChanges('item')
    const { floor, calls } = fakeFloor(s.events, {
      after: {
        ChangesSent: [local('OrderCanceled', s.target, {}, 'confirmed', { reason: 'Se fueron' })],
      },
    })
    await expect(joinChecks(floor, catalog, s.target, s.source)).rejects.toThrow(
      'Esta cuenta ya está cerrada',
    )
    expect(calls.map((c) => c.type)).toEqual(['ChangesSent'])
  })

  it('a new change waiting again after «Enviar» is not checked on the phone: the hub decides, and the join is recorded', async () => {
    const s = withChanges('item')
    const { floor, calls } = fakeFloor(s.events, {
      after: { ChangesSent: [local('OrderNoteChanged', s.source, { notes: 'sin gluten' })] },
    })
    await joinChecks(floor, catalog, s.target, s.source).catch(() => {})
    expect(calls.map((c) => c.type)).toEqual(['ChangesSent', 'OrdersMerged'])
  })

  it('«Enviar» saved unapplied (another phone sent first): it goes on with the join, with no error', async () => {
    const s = withChanges('item')
    const { floor, calls } = fakeFloor(s.events, { unapplied: 'ChangesSent' })
    expect(await joinChecks(floor, catalog, s.target, s.source)).toBe('Mesa 5')
    expect(calls.map((c) => c.type)).toEqual(['ChangesSent', 'OrdersMerged'])
  })

  it('«Enviar» timing out is not the same as unapplied: it stops and the join is not recorded', async () => {
    const s = withChanges('item')
    const { floor, calls } = fakeFloor(s.events, { rejects: 'ChangesSent' })
    await expect(joinChecks(floor, catalog, s.target, s.source)).rejects.toThrow(
      'rejected ChangesSent',
    )
    expect(calls.map((c) => c.type)).toEqual(['ChangesSent'])
  })

  it('with nothing waiting a rejected join keeps the plain error (no «ya salieron a cocina»)', async () => {
    const s = withChanges('none')
    const { floor } = fakeFloor(s.events, { rejects: 'OrdersMerged' })
    await expect(joinChecks(floor, catalog, s.target, s.source)).rejects.toThrow(
      /^rejected OrdersMerged$/,
    )
  })
})
