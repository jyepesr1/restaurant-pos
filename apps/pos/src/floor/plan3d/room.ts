import type { Tone } from '../../ui/Label'
import type { Box } from '../FloorPlanCanvas'
import { bounds } from '../floor-plan'
import {
  crossesBox,
  type FloorPlace,
  type ShownStatus,
  STATUSES,
  type TableSummary,
} from '../TablesView'

// What the 3D scene draws of a zone (ADR-025), taken from the catalog and the tables' summaries.
// Only what changes the drawing is here: the time and the total are in the labels, so a minute
// that passes does not draw the room again.

type Table = FloorPlace['tables'][number]

export interface TableLook {
  tone: Tone
  /** The kitchen's delay ring, by its tone. */
  ring: Tone | null
  status: ShownStatus
  /** The people sitting at this one: merged tables share the guests of their order. */
  guests: number | null
}

export interface RoomInput {
  tables: readonly Table[]
  elements: FloorPlace['elements']
  box: Box
  looks: Readonly<Record<string, TableLook>>
  /** Pairs of merged tables to join with a strip: the main one and the other. */
  joins: readonly (readonly [string, string])[]
  dark: boolean
}

const middle = (t: Table) => ({ x: t.x + t.width / 2, y: t.y + t.height / 2 })

export function roomOf(
  place: FloorPlace,
  zoneId: string,
  summaries: ReadonlyMap<string, TableSummary>,
  dark: boolean,
): RoomInput {
  const tables = place.tables.filter((t) => t.zoneId === zoneId)
  const elements = place.elements.filter((e) => e.zoneId === zoneId)
  const looks: Record<string, TableLook> = {}
  const joins: [string, string][] = []
  for (const t of tables) {
    const r = summaries.get(t.id)
    if (!r) continue
    const order = r.orders.find((o) => o.status.mergedTables.length > 0)?.status
    const group = order?.tableId ? [order.tableId, ...order.mergedTables] : [t.id]
    // Each table of the group seats its part, also when some are in another zone.
    let before = 0
    for (const id of group) {
      if (id === t.id) break
      before += place.tables.find((x) => x.id === id)?.capacity ?? 0
    }
    looks[t.id] = {
      tone: STATUSES[r.status].tone,
      ring:
        r.delay === 'on_time' || r.mergedIntoTable
          ? null
          : r.delay === 'very_late'
            ? 'warning'
            : 'progress',
      status: r.status,
      guests: r.guests === null ? null : Math.min(t.capacity, Math.max(0, r.guests - before)),
    }
    // A table merged with one of another zone has no strip: its label says which.
    // Nor if the strip would go through a table that is not theirs, as on the 2D plan.
    const main = tables.find((x) => x.id === group[0])
    if (!main || main.id === t.id) continue
    const crosses = tables.some(
      (x) =>
        x.id !== t.id &&
        x.id !== main.id &&
        crossesBox(middle(main), middle(t), {
          left: x.x,
          top: x.y,
          width: x.width,
          height: x.height,
        }),
    )
    if (!crosses) joins.push([main.id, t.id])
  }
  // Walls close the room by themselves; without them the floor goes a little past the tables.
  const margin = elements.some((e) => e.type === 'wall') ? 6 : 55
  return { tables, elements, box: bounds([...tables, ...elements], margin), looks, joins, dark }
}
