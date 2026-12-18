import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { openOrders } from './projection'
import { inOrder, itemData, local, opening } from './testing'
import { kitchenTickets } from './tickets'

// The kitchen screen shows a line as it went out until the change is sent (closing of phase 1).

const STATION = newId()
const sendOf = (
  p: string,
  ids: string[],
  status: 'confirmed' | 'pending' | 'rejected' = 'confirmed',
) =>
  local(
    'ItemsSent',
    p,
    { tickets: [{ ticket_id: newId(), station_id: STATION, item_ids: ids }] },
    status,
  )

function sentLine(extra: Record<string, unknown> = {}) {
  const p = newId()
  const add = local('ItemAdded', p, itemData({ name: 'Limonada', notes: 'con hielo', ...extra }))
  const id = (add.event.data as { item_id: string }).item_id
  return { p, id, base: [local('OrderOpened', p, opening), add, sendOf(p, [id])] }
}
const card = (events: ReturnType<typeof inOrder>) => {
  const [first] = kitchenTickets(events, openOrders(events))
  return first?.items[0]
}
const change = (p: string, id: string, data: Record<string, unknown>) =>
  local('ItemModifiedAfterSend', p, { item_id: id, ticket_id: newId(), ...data } as never)
const send = (p: string, id: string, status: 'confirmed' | 'pending' | 'rejected' = 'confirmed') =>
  local('ChangesSent', p, { item_ids: [id], order_note: false }, status)

describe('the card shows the line as it went out', () => {
  it('two changes and one «Enviar»: the card shows the last one; a third waiting does not show', () => {
    const { p, id, base } = sentLine()
    const one = change(p, id, { notes: 'sin hielo' })
    const two = change(p, id, { notes: 'sin hielo ni azúcar' })
    expect(card(inOrder([...base, one]))?.notes).toBe('con hielo')
    expect(card(inOrder([...base, one, two, send(p, id)]))?.notes).toBe('sin hielo ni azúcar')
    const three = change(p, id, { notes: 'con limón' })
    expect(card(inOrder([...base, one, two, send(p, id), three]))?.notes).toBe(
      'sin hielo ni azúcar',
    )
  })

  it('clearing the note is also a change: the card keeps the old one until sent, then shows none', () => {
    const { p, id, base } = sentLine()
    const clear = change(p, id, { notes: null })
    expect(card(inOrder([...base, clear]))?.notes).toBe('con hielo')
    expect(card(inOrder([...base, clear, send(p, id)]))?.notes).toBeNull()
  })

  it('changing only the options leaves the note alone, and the old options show until sent', () => {
    const { p, id, base } = sentLine({
      modifiers: [{ modifier_id: newId(), name: 'Con menta', extra_price: 0 }],
    })
    const swap = change(p, id, {
      modifiers: [{ modifier_id: newId(), name: 'Con jengibre', extra_price: 0 }],
    })
    expect(card(inOrder([...base, swap]))?.modifiers.map((m) => m.name)).toEqual(['Con menta'])
    const sent = card(inOrder([...base, swap, send(p, id)]))
    expect(sent?.modifiers.map((m) => m.name)).toEqual(['Con jengibre'])
    expect(sent?.notes).toBe('con hielo')
  })

  it('an «Enviar» this device has pending counts; a rejected one does not', () => {
    const { p, id, base } = sentLine()
    const one = change(p, id, { notes: 'sin hielo' })
    expect(card(inOrder([...base, one, send(p, id, 'pending')]))?.notes).toBe('sin hielo')
    expect(card(inOrder([...base, one, send(p, id, 'rejected')]))?.notes).toBe('con hielo')
  })

  it('a change for a line that never went out is not a card (nothing in the kitchen)', () => {
    const p = newId()
    const add = local('ItemAdded', p, itemData())
    const events = inOrder([local('OrderOpened', p, opening), add])
    expect(kitchenTickets(events, openOrders(events))).toEqual([])
  })
})

describe('a line split before the change', () => {
  it('the two lines show on the same card, each with its notes as it went out', () => {
    const { p, id, base } = sentLine({ quantity: 3 })
    const unit = newId()
    const split = local('ItemSplit', p, { item_id: id, new_item_id: unit, quantity: 1 })
    const events = inOrder([...base, split])
    const items = kitchenTickets(events, openOrders(events))[0]?.items ?? []
    expect(items.map((i) => i.quantity).sort()).toEqual([1, 2])
    expect(items.every((i) => i.notes === 'con hielo')).toBe(true)
  })
})
