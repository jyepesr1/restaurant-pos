import { joinOrderNotes, newId, type OrderState, rebuild, validateNewEvent } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { mergeData, tableLabel, whyNotJoin } from './order'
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
  it('a table the plan no longer has gives «Pedido sin mesa», and a takeout order too', () => {
    const p = pair(0)
    const ghost = { ...stateOf(p.events, p.source), tableId: newId(), mergedTables: [] }
    expect(tableLabel(catalog, ghost)).toBe('Pedido sin mesa')
    expect(tableLabel(catalog, { ...ghost, tableId: null })).toBe('Pedido sin mesa')
  })

  it('merged tables that no longer exist are left out of the name', () => {
    const p = pair(0)
    const s = { ...stateOf(p.events, p.source), mergedTables: [newId(), T3] }
    expect(tableLabel(catalog, s)).toBe('Mesa 5 + 3')
  })
})
