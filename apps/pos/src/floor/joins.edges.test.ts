import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { joinNotices } from './joins'
import { inOrder, local, opening } from './testing'

// Edges of the notice to the waiter whose table was joined (closing of phase 1).

const merged = (
  target: string,
  source: string,
  status: 'confirmed' | 'pending' | 'rejected' = 'confirmed',
  by = newId(),
) =>
  local(
    'OrdersMerged',
    target,
    { source_order_id: source, items: [], source_guests: 2, order_note: null },
    status,
    { user_id: by, related: [source] },
  )

describe('joinNotices: what is not news', () => {
  it('a rejected join, and a join the hub saved without applying, give no notice', () => {
    const [s, t] = [newId(), newId()]
    const base = [local('OrderOpened', s, opening), local('OrderOpened', t, opening)]
    expect(joinNotices(inOrder([...base, merged(t, s, 'rejected')]))).toEqual([])
    const unapplied = merged(t, s)
    unapplied.event = { ...unapplied.event, unapplied: true } as never
    expect(joinNotices(inOrder([...base, unapplied]))).toEqual([])
  })

  it('no joins, no events: nothing', () => {
    expect(joinNotices([])).toEqual([])
    expect(joinNotices(inOrder([local('OrderOpened', newId(), opening)]))).toEqual([])
  })

  it('a join whose source order this device never saw is skipped, not a crash', () => {
    const t = newId()
    expect(joinNotices(inOrder([local('OrderOpened', t, opening), merged(t, newId())]))).toEqual([])
  })
})

describe('joinNotices: who, when and how many', () => {
  it('the waiter named is the source order waiter as it was right before the join', () => {
    const [ana, luis, marta] = [newId(), newId(), newId()]
    const [s, t] = [newId(), newId()]
    const notices = joinNotices(
      inOrder([
        local('OrderOpened', s, opening, 'confirmed', { user_id: luis }),
        local('OrderOpened', t, opening, 'confirmed', { user_id: ana }),
        merged(t, s, 'confirmed', marta),
      ]),
    )
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ byUserId: marta, sourceWaiterId: luis })
  })

  it('a table without a number (takeout) gives null tables, not a failure', () => {
    const [s, t] = [newId(), newId()]
    const [notice] = joinNotices(
      inOrder([
        local('OrderOpened', s, { ...opening, table_id: null }),
        local('OrderOpened', t, { ...opening, table_id: null }),
        merged(t, s),
      ]),
    )
    expect(notice).toMatchObject({ sourceTableId: null, targetTableId: null })
  })

  it('each confirmed join gives its own notice, once, with the event id to dismiss it', () => {
    const [a, b, t] = [newId(), newId(), newId()]
    const first = merged(t, a)
    const second = merged(t, b)
    const notices = joinNotices(
      inOrder([
        local('OrderOpened', a, opening),
        local('OrderOpened', b, opening),
        local('OrderOpened', t, opening),
        first,
        second,
      ]),
    )
    expect(notices.map((x) => x.eventId)).toEqual([first.event.id, second.event.id])
    expect(joinNotices(inOrder([...[]]))).toEqual([])
  })

  it('the table of the source is the one it had, even if it moved earlier', () => {
    const [s, t] = [newId(), newId()]
    const [five, nine] = [newId(), newId()]
    const [notice] = joinNotices(
      inOrder([
        local('OrderOpened', s, { ...opening, table_id: five }),
        local('OrderMovedTable', s, { target_table_id: nine }),
        local('OrderOpened', t, opening),
        merged(t, s),
      ]),
    )
    expect(notice?.sourceTableId).toBe(nine)
  })
})
