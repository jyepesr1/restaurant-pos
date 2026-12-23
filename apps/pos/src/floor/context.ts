import type { ShiftReconciliation } from '@pos/core'
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  otherRegistersShifts,
  pendingMoneyOf,
  registerReconciliation,
  type SetAsideHere,
  setAsideHere,
  shiftOfRegister,
  type VisibleShift,
} from './checks'
import { Floor, type Snapshot } from './engine'
import { type JoinNotice, joinNotices } from './joins'
import {
  moreOrders,
  openOrders,
  soldOutIds,
  type TableMark,
  tableMarks,
  type VisibleOrder,
} from './projection'
import { type KitchenTicket, kitchenTickets } from './tickets'

// A single floor per tab: the app opens it at startup and every screen shares it.

export const floor = new Floor()

export function useFloor(): Snapshot {
  return useSyncExternalStore(floor.subscribe, floor.snapshot)
}

export interface LocalView {
  orders: VisibleOrder[]
  /** Sold-out products (or variants): `soldOutKey` keys. */
  soldOutIds: Set<string>
  /** Ids of the most ordered products. */
  moreOrders: string[]
  /** What was sent to the kitchen and is still to be delivered, oldest to newest (ADR-015). */
  tickets: KitchenTicket[]
  /** The open shift of this device's register, if any (task 1.6). */
  shift: VisibleShift | null
  /**
   * Without its own shift, the open shifts of other registers: one from the replaced register PC
   * can go on here (task 1.12).
   */
  otherShifts: VisibleShift[]
  /** That shift's reconciliation: what was charged per method, movements, counts and expected. */
  reconciliation: ShiftReconciliation | null
  /** That shift's money events this device still has to get confirmed by the hub (task 1.7b). */
  pendingMoney: number
  /** The money of this device the hub set aside for review: not in its order. */
  setAside: SetAsideHere[]
  /** Dirty and reserved tables, by table id. */
  tableMarks: Map<string, TableMark>
  /** Confirmed joins of tables, for the notice to the waiter whose table was joined. */
  joins: JoinNotice[]
}

/**
 * One reading for every screen that asks at the same time: the plan, «Pedidos en cocina» and the
 * ready alert share it instead of each rereading the events (closing of phase 1).
 */
let shared: { key: string; view: Promise<LocalView | null> } | null = null

function readView(changes: number, device: string | null): Promise<LocalView | null> {
  const key = `${changes}|${device ?? ''}`
  if (shared?.key === key) return shared.view
  const sync = floor.sync
  if (!sync) return Promise.resolve(null)
  const view = sync.locals().then((locals) => {
    const orders = openOrders(locals)
    const shift = device ? shiftOfRegister(locals, device) : null
    return {
      orders,
      soldOutIds: soldOutIds(locals),
      moreOrders: moreOrders(locals),
      tickets: kitchenTickets(locals, orders),
      shift,
      otherShifts: device && !shift ? otherRegistersShifts(locals, device) : [],
      reconciliation: shift ? registerReconciliation(locals, shift.id) : null,
      pendingMoney: shift ? pendingMoneyOf(locals, shift.id) : 0,
      setAside: setAsideHere(locals),
      tableMarks: tableMarks(locals),
      joins: joinNotices(locals),
    }
  })
  shared = { key, view }
  // A failed reading is not kept: the next change tries again.
  view.catch(() => {
    if (shared?.view === view) shared = null
  })
  return view
}

/** What comes out of the events saved here; it is reread every time something changes. */
export function useLocalView(): LocalView | null {
  const { changes, device: floorDevice } = useFloor()
  const device = floorDevice?.deviceId ?? null
  const [view, setView] = useState<LocalView | null>(null)
  useEffect(() => {
    let current = true
    readView(changes, device)
      .then((v) => {
        if (current && v) setView(v)
      })
      .catch((error) => console.error('Could not read the orders:', error))
    return () => {
      current = false
    }
  }, [changes, device])
  return view
}

/** The open orders according to what is saved here. */
export function useOrders(): VisibleOrder[] | null {
  return useLocalView()?.orders ?? null
}
