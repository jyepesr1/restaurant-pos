import { newId } from '@pos/core'
import { openOrders } from './projection'
import { inOrder, itemData, local, opening } from './testing'

/** An order with one dish, for the checkout tests. Tests only. */
export function orderState() {
  const id = newId()
  const [first] = openOrders(
    inOrder([
      local('OrderOpened', id, opening),
      local('ItemAdded', id, itemData({ unit_price: 20000 })),
    ]),
  )
  if (!first) throw new Error('No order')
  return first.status
}
