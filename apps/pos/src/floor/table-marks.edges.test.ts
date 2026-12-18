import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { tableMarks } from './projection'
import { inOrder, local, opening } from './testing'

// Dirty and reserved tables (closing of phase 1): what the last event decides, what clears a mark
// and what is ignored (rejected events, the device clock).

const tableEvent = (
  type: 'TableMarkedDirty' | 'TableCleaned' | 'TableReserved' | 'TableReservationCanceled',
  table: string,
  status: 'confirmed' | 'pending' | 'rejected' = 'confirmed',
  note: string | null = null,
  extras: Record<string, unknown> = {},
) =>
  local(
    type as never,
    table,
    (type === 'TableReserved' ? { table_id: table, note } : { table_id: table }) as never,
    status,
    { aggregate_type: 'table', ...extras } as never,
  )

describe('tableMarks: the last event decides', () => {
  const t = newId()
  it('dirty after a reservation replaces it, and a reservation after dirty replaces that', () => {
    expect(
      tableMarks(
        inOrder([
          tableEvent('TableReserved', t, 'confirmed', 'Ana'),
          tableEvent('TableMarkedDirty', t),
        ]),
      ).get(t),
    ).toEqual({ kind: 'dirty' })
    expect(
      tableMarks(
        inOrder([
          tableEvent('TableMarkedDirty', t),
          tableEvent('TableReserved', t, 'confirmed', 'Ana'),
        ]),
      ).get(t),
    ).toEqual({ kind: 'reserved', note: 'Ana' })
  })

  it('canceling a reservation does not clean a dirty table, and cleaning does not cancel a reservation', () => {
    expect(
      tableMarks(
        inOrder([tableEvent('TableMarkedDirty', t), tableEvent('TableReservationCanceled', t)]),
      ).get(t),
    ).toEqual({ kind: 'dirty' })
    expect(
      tableMarks(
        inOrder([tableEvent('TableReserved', t, 'confirmed', null), tableEvent('TableCleaned', t)]),
      ).get(t),
    ).toEqual({ kind: 'reserved', note: null })
  })

  it('marking twice, cleaning twice and cleaning what was never dirty are harmless', () => {
    expect(
      tableMarks(
        inOrder([tableEvent('TableMarkedDirty', t), tableEvent('TableMarkedDirty', t)]),
      ).get(t),
    ).toEqual({ kind: 'dirty' })
    expect(
      tableMarks(inOrder([tableEvent('TableCleaned', t), tableEvent('TableCleaned', t)])).size,
    ).toBe(0)
    expect(tableMarks([]).size).toBe(0)
  })

  it('a new reservation note replaces the old one', () => {
    const marks = tableMarks(
      inOrder([
        tableEvent('TableReserved', t, 'confirmed', 'Ana, 8 p. m.'),
        tableEvent('TableReserved', t, 'confirmed', 'Luis, 9 p. m.'),
      ]),
    )
    expect(marks.get(t)).toEqual({ kind: 'reserved', note: 'Luis, 9 p. m.' })
  })

  it('each table has its own mark', () => {
    const [a, b] = [newId(), newId()]
    const marks = tableMarks(
      inOrder([
        tableEvent('TableMarkedDirty', a),
        tableEvent('TableReserved', b, 'confirmed', 'Ana'),
        tableEvent('TableCleaned', a),
      ]),
    )
    expect([...marks.keys()]).toEqual([b])
  })
})

describe('tableMarks: what clears a mark', () => {
  const t = newId()
  it('opening an order, moving an order onto it and merging tables take the mark off', () => {
    const dirty = tableEvent('TableMarkedDirty', t)
    const open = local('OrderOpened', newId(), { ...opening, table_id: t })
    expect(tableMarks(inOrder([dirty, open])).has(t)).toBe(false)
    const moved = local('OrderMovedTable', newId(), { target_table_id: t })
    expect(tableMarks(inOrder([dirty, moved])).has(t)).toBe(false)
    const other = newId()
    const merged = local('TablesMerged', newId(), { table_ids: [t, other] })
    const both = tableMarks(
      inOrder([dirty, tableEvent('TableReserved', other, 'confirmed', 'Ana'), merged]),
    )
    expect(both.size).toBe(0)
  })

  it('an order opened without a table (takeout) takes nothing off', () => {
    const open = local('OrderOpened', newId(), { ...opening, table_id: null })
    expect(tableMarks(inOrder([tableEvent('TableMarkedDirty', t), open])).get(t)).toEqual({
      kind: 'dirty',
    })
  })

  it('a table marked again after an order sat on it is marked', () => {
    const open = local('OrderOpened', newId(), { ...opening, table_id: t })
    expect(tableMarks(inOrder([open, tableEvent('TableMarkedDirty', t)])).get(t)).toEqual({
      kind: 'dirty',
    })
  })
})

describe('tableMarks: what is ignored or reordered', () => {
  const t = newId()
  it('a rejected event changes nothing', () => {
    expect(tableMarks(inOrder([tableEvent('TableMarkedDirty', t, 'rejected')])).size).toBe(0)
    expect(
      tableMarks(
        inOrder([tableEvent('TableMarkedDirty', t), tableEvent('TableCleaned', t, 'rejected')]),
      ).get(t),
    ).toEqual({ kind: 'dirty' })
  })

  it('confirmed events go by the hub sequence, not by the order of the list', () => {
    const marked = tableEvent('TableMarkedDirty', t)
    const cleaned = tableEvent('TableCleaned', t)
    const [m, c] = inOrder([marked, cleaned])
    expect(tableMarks([c as never, m as never]).has(t)).toBe(false)
    expect(tableMarks([m as never, c as never]).has(t)).toBe(false)
  })

  it('a device clock days off does not change which event is last', () => {
    const future = '2030-01-01T00:00:00.000Z'
    const past = '1999-01-01T00:00:00.000Z'
    const marked = tableEvent('TableMarkedDirty', t, 'confirmed', null, {
      device_time: future,
      hub_estimated_time: future,
    })
    const cleaned = tableEvent('TableCleaned', t, 'confirmed', null, {
      device_time: past,
      hub_estimated_time: past,
    })
    expect(tableMarks(inOrder([marked, cleaned])).has(t)).toBe(false)
  })

  it('pending events (this device offline) keep their own order, after the confirmed ones', () => {
    const confirmedDirty = tableEvent('TableMarkedDirty', t)
    const pendingClean = tableEvent('TableCleaned', t, 'pending')
    const pendingDirty = tableEvent('TableMarkedDirty', t, 'pending')
    const marks = tableMarks(inOrder([confirmedDirty, pendingClean, pendingDirty]))
    expect(marks.get(t)).toEqual({ kind: 'dirty' })
    expect(tableMarks(inOrder([confirmedDirty, pendingClean])).has(t)).toBe(false)
  })
})
