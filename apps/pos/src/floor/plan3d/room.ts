import type { Tone } from '../../ui/Label'
import type { Box } from '../FloorPlanCanvas'
import { bounds } from '../floor-plan'
import { type FloorPlace, type ShownStatus, STATUSES, type TableSummary } from '../TablesView'

// What the 3D scene draws of a zone (ADR-025), taken from the catalog and the tables' summaries.
// Only what changes the drawing is here: the time and the total are in the labels, so a minute
// that passes does not draw the room again.

type Table = FloorPlace['tables'][number]

export interface TableLook {
  tone: Tone
  /** The kitchen's delay ring, by its tone. */
  ring: Tone | null
  status: ShownStatus
  guests: number | null
  /** The tables that share its order, the main one first: each one seats its part. */
  group: readonly string[]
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
    looks[t.id] = {
      tone: STATUSES[r.status].tone,
      ring:
        r.delay === 'on_time' || r.mergedIntoTable
          ? null
          : r.delay === 'very_late'
            ? 'warning'
            : 'progress',
      status: r.status,
      guests: r.guests,
      group,
    }
    // A table merged with one of another zone has no strip: its label says which.
    const main = group[0] as string
    if (main !== t.id && tables.some((x) => x.id === main)) joins.push([main, t.id])
  }
  // Walls close the room by themselves; without them the floor goes a little past the tables.
  const margin = elements.some((e) => e.type === 'wall') ? 6 : 55
  return { tables, elements, box: bounds([...tables, ...elements], margin), looks, joins, dark }
}
