import { newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { joinNotices } from './joins'
import { inOrder, local, opening } from './testing'

// The notice to the waiter whose table another one joined (closing of phase 1).

describe('joinNotices', () => {
  it('names who joined, the joined order waiter and both tables', () => {
    const [ana, luis] = [newId(), newId()]
    const [five, seven] = [newId(), newId()]
    const [source, target] = [newId(), newId()]
    const locals = inOrder([
      local('OrderOpened', source, { ...opening, table_id: five }, 'confirmed', { user_id: luis }),
      local('OrderOpened', target, { ...opening, table_id: seven }, 'confirmed', { user_id: ana }),
      local(
        'OrdersMerged',
        target,
        { source_order_id: source, items: [], source_guests: 2, order_note: null },
        'confirmed',
        { user_id: ana, related: [source] },
      ),
    ])
    expect(joinNotices(locals)).toEqual([
      expect.objectContaining({
        byUserId: ana,
        sourceWaiterId: luis,
        sourceTableId: five,
        targetOrderId: target,
        targetTableId: seven,
      }),
    ])
  })

  it('a join still pending on this device is not news yet', () => {
    const [source, target] = [newId(), newId()]
    const locals = inOrder([
      local('OrderOpened', source, opening),
      local('OrderOpened', target, opening),
      local(
        'OrdersMerged',
        target,
        { source_order_id: source, items: [], source_guests: 2, order_note: null },
        'pending',
        { related: [source] },
      ),
    ])
    expect(joinNotices(locals)).toEqual([])
  })
})
