import { newId, type OrderState, rebuild, validateNewEvent } from '@pos/core'
import { kitchenTickets } from '@pos/sync'
import { describe, expect, it } from 'vitest'
import { mergeData, tableLabel, whyNotJoin } from './order'
import { occupiesTable, openOrders } from './projection'
import { inOrder, itemData, local, opening, testCatalog } from './testing'

// Joining the check of another occupied table into this one (owner, 10-nov-2026): the event the
// screen builds must be accepted by the real reducer on both orders, the source's note must not
// be lost, its table becomes free, and what the screen refuses beforehand is said in words.

type Local = ReturnType<typeof local>

const T3 = newId()
const T5 = newId()
const T6 = newId()
const catalog = testCatalog({
  tables: [
    { id: T3, name: '3' },
    { id: T5, name: '5' },
    { id: T6, name: '6' },
  ] as never,
})

const send = (order: string, ids: string[]) =>
  local('ItemsSent', order, {
    tickets: [{ ticket_id: newId(), station_id: 'E-COCINA', item_ids: ids }],
  })
const note = (order: string, notes: string) => local('OrderNoteChanged', order, { notes })

const stateOf = (events: Local[], order: string): OrderState => {
  const s = rebuild(
    inOrder(events).map((l) => l.event),
    order,
  )
  if (!s) throw new Error('no state')
  return s
}

/** Table 3 (stays) and table 5 (joins), each with a dish in the kitchen and its own note. */
function twoTables(extra: (source: string) => Local[] = () => []) {
  const target = newId()
  const source = newId()
  const a = itemData({ name: 'Pizza' })
  const b = itemData({ name: 'Spritz', quantity: 2 })
  const events = [
    local('OrderOpened', target, { ...opening, table_id: T3 }),
    note(target, 'cumpleaños'),
    local('ItemAdded', target, a),
    send(target, [a.item_id]),
    local('OrderOpened', source, { ...opening, table_id: T5 }),
    note(source, 'alérgico al maní'),
    local('ItemAdded', source, b),
    send(source, [b.item_id]),
    ...extra(source),
  ]
  return { target, source, a, b, events }
}

/** The merge exactly as the screen records it, confirmed by the hub. */
function joined(s: ReturnType<typeof twoTables>) {
  const target = stateOf(s.events, s.target)
  const source = stateOf(s.events, s.source)
  const data = mergeData(target, source, tableLabel(catalog, source))
  const merge = local('OrdersMerged', s.target, data, 'confirmed', { related: [s.source] })
  return { data, merge, events: inOrder([...s.events, merge]) }
}

describe('joining two checks: what the screen records', () => {
  it('the reducer accepts it on both orders and the schema validates it', () => {
    const s = twoTables()
    const { data, events } = joined(s)
    const pending = local('OrdersMerged', s.target, data, 'pending', { related: [s.source] })
    expect(validateNewEvent(pending.event).ok).toBe(true)
    const target = rebuild(
      events.map((l) => l.event),
      s.target,
    )
    expect(Object.keys(target?.items ?? {}).sort()).toEqual([s.a.item_id, s.b.item_id].sort())
    expect(target?.items[s.b.item_id]).toMatchObject({ status: 'sent', quantity: 2 })
    expect(
      rebuild(
        events.map((l) => l.event),
        s.source,
      ),
    ).toMatchObject({ status: 'canceled', mergedInto: s.target })
  })

  it('both notes stay on the check: this one and, after it, the other with its table', () => {
    const { data, events } = joined(twoTables())
    expect(data.order_note).toBe('cumpleaños · Mesa 5: alérgico al maní')
    const target = openOrders(events).find((p) => p.status.tableId === T3)
    expect(target?.status.notes).toBe('cumpleaños · Mesa 5: alérgico al maní')
    // Nothing waits for «Enviar»: no paper goes out (owner, 10-nov-2026).
    expect(target?.status.unsentNote).toBe(false)
  })

  it('a partly voided line goes with what is left; a fully voided one goes as voided', () => {
    const half = itemData({ name: 'Agua', quantity: 3 })
    const gone = itemData({ name: 'Té' })
    const s = twoTables((o) => [
      local('ItemAdded', o, half),
      local('ItemAdded', o, gone),
      send(o, [half.item_id, gone.item_id]),
      local(
        'ItemVoided',
        o,
        { item_id: half.item_id, quantity: 1, already_prepared: false, ticket_id: null },
        'confirmed',
        { reason: 'Error del mesero' },
      ),
      local(
        'ItemVoided',
        o,
        { item_id: gone.item_id, quantity: 1, already_prepared: false, ticket_id: null },
        'confirmed',
        { reason: 'Error del mesero' },
      ),
    ])
    const { data, events } = joined(s)
    expect(data.items.find((m) => m.item.item_id === gone.item_id)?.status).toBe('voided')
    const target = openOrders(events).find((p) => p.status.id === s.target)
    expect(target?.status.items[half.item_id]).toMatchObject({ quantity: 3, voidedQuantity: 1 })
    // The sales keep its gross and its void (money audit, 10-nov-2026).
    expect(target?.status.items[gone.item_id]).toMatchObject({
      status: 'voided',
      voidedQuantity: 1,
    })
    // And the people of both tables add up.
    expect(data.source_guests).toBe(opening.guests)
    expect(target?.status.guests).toBe(opening.guests * 2)
  })

  it('the joined table becomes free and the check total is the sum of both', () => {
    const s = twoTables()
    const before = openOrders(inOrder(s.events))
    const sum = before.reduce((n, p) => n + p.total, 0)
    const after = openOrders(joined(s).events)
    const source = after.find((p) => p.status.id === s.source)
    expect(source === undefined || !occupiesTable(source.status)).toBe(true)
    expect(after.find((p) => p.status.id === s.target)?.total).toBe(sum)
  })

  it('the kitchen screen shows the joined dishes on this table, on their same ticket', () => {
    const s = twoTables()
    const cards = kitchenTickets(joined(s).events, openOrders(joined(s).events))
    const spritz = cards.find((c) => c.items.some((i) => i.id === s.b.item_id))
    expect(spritz?.order.status.tableId).toBe(T3)
    expect(cards).toHaveLength(2)
  })

  it('a group of merged tables is named with all of them', () => {
    const s = twoTables((o) => [local('TablesMerged', o, { table_ids: [T6] })])
    expect(tableLabel(catalog, stateOf(s.events, s.source))).toBe('Mesa 5 + 6')
    expect(joined(s).data.order_note).toBe('cumpleaños · Mesa 5 + 6: alérgico al maní')
  })
})

describe('whyNotJoin: what the screen refuses before confirming, in words', () => {
  const check = (extra: (source: string) => Local[]) => {
    const s = twoTables(extra)
    return whyNotJoin(stateOf(s.events, s.target), stateOf(s.events, s.source), 'Mesa 5')
  }

  it('nothing in the way: it can be joined', () => {
    expect(check(() => [])).toBeNull()
  })

  it('with payments on the other table', () => {
    expect(
      check((o) => [
        local('PaymentRecorded', o, {
          payment_id: newId(),
          check_id: null,
          register_shift_id: newId(),
          method: 'cash',
          amount: 1000,
          tip: 0,
          tendered: 1000,
          change: 0,
          rounding_adjustment: 0,
          rounding: null,
          cardTerminal: null,
          charge_reference: null,
        }),
      ]),
    ).toBe('La mesa 5 ya tiene pagos: cóbrala aparte en caja, o anula el pago allá')
  })

  it('with changes waiting for «Enviar» on the other table', () => {
    expect(check((o) => [note(o, 'sin gluten')])).toBe(
      'La mesa 5 tiene cambios sin enviar a cocina: ábrela y toca «Enviar» primero',
    )
  })

  it('with a discount on the other table', () => {
    const dish = itemData()
    expect(
      check((o) => [
        local('ItemAdded', o, dish),
        local(
          'DiscountApplied',
          o,
          {
            discount_id: newId(),
            scope: 'item',
            rule: 'value',
            value: 1000,
            unit_count: null,
            amounts: [{ item_id: dish.item_id, amount: 1000 }],
          },
          'confirmed',
          { reason: 'Cliente frecuente' },
        ),
      ]),
    ).toBe('La mesa 5 tiene descuentos: primero quítalos en caja')
  })

  it('when the two notes together pass what the hub takes', () => {
    const s = twoTables()
    const target = stateOf([...s.events, note(s.target, 'x'.repeat(480))], s.target)
    expect(whyNotJoin(target, stateOf(s.events, s.source), 'Mesa 5')).toBe(
      'Las dos notas juntas son muy largas: acorta la de esta mesa o la de la mesa 5',
    )
  })

  it('a split check, here or there', () => {
    const s = twoTables()
    const target = stateOf(s.events, s.target)
    const source = stateOf(s.events, s.source)
    const split = { ...target, checks: {} } as OrderState
    expect(whyNotJoin(split, source, 'Mesa 5')).toBe(
      'Esta cuenta está dividida: primero deshaz la división en la cuenta',
    )
    expect(whyNotJoin(target, { ...source, checks: {} } as OrderState, 'Mesa 5')).toBe(
      'La cuenta de la mesa 5 está dividida: primero deshaz la división en su cuenta',
    )
  })

  it('more lines than one join carries (200)', () => {
    const s = twoTables()
    const source = stateOf(s.events, s.source)
    const line = Object.values(source.items)[0]
    if (!line) throw new Error('no line')
    const items = Object.fromEntries(
      Array.from({ length: 201 }, (_, n) => [`i${n}`, { ...line, id: `i${n}` }]),
    )
    expect(whyNotJoin(stateOf(s.events, s.target), { ...source, items }, 'Mesa 5')).toBe(
      'La mesa 5 tiene demasiados productos para juntarla: pásalos con «Mover productos»',
    )
  })
})
