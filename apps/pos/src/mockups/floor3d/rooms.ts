import type { FloorPlace, ShownStatus, TableSummary } from '../../floor/TablesView'

// The dining rooms of the 3D plan mockup: the same shapes as the catalog (centimeters, top-left
// corner, rotation around the center), so the mockup draws what any restaurant already has saved.
//
// - `provisional` is exactly what the hub's seed loads for La Spritzzería: 25 square tables on a
//   5 × 5 grid. Its real plan has not been drawn in the editor yet.
// - `drawn` is an INVENTED room with the same 25 tables, to see what a plan with walls, a bar, a
//   door, plants, several shapes and two floors gains. It is not the restaurant's real room.

type Table = FloorPlace['tables'][number]
type Element = FloorPlace['elements'][number]

const STAFF = [
  { id: 'w1', name: 'Mesero 1' },
  { id: 'w2', name: 'Mesero 2' },
  { id: 'w3', name: 'Mesero 3' },
]

const provisional: FloorPlace = {
  staff: STAFF,
  zones: [{ id: 'p-room', name: 'Salón', level: 1 }],
  tables: Array.from({ length: 25 }, (_, i) => ({
    id: `p-${i + 1}`,
    zoneId: 'p-room',
    name: String(i + 1),
    shape: 'square' as const,
    x: (i % 5) * 120,
    y: Math.floor(i / 5) * 120,
    width: 80,
    height: 80,
    rotation: 0,
    capacity: 4,
  })),
  elements: [],
}

const table = (
  zoneId: string,
  name: string,
  shape: Table['shape'],
  x: number,
  y: number,
  capacity: number,
  [width, height]: [number, number] = shape === 'rectangular'
    ? [160, 80]
    : shape === 'round'
      ? [100, 100]
      : shape === 'bar'
        ? [50, 50]
        : [80, 80],
  rotation = 0,
): Table => ({
  id: `d-${name}`,
  zoneId,
  name,
  shape,
  x,
  y,
  width,
  height,
  rotation,
  capacity,
})

let elementNumber = 0
const element = (
  zoneId: string,
  type: Element['type'],
  x: number,
  y: number,
  width: number,
  height: number,
  text: string | null = null,
  rotation = 0,
): Element => {
  elementNumber += 1
  return { id: `e-${elementNumber}`, zoneId, type, text, x, y, width, height, rotation }
}

const drawn: FloorPlace = {
  staff: STAFF,
  zones: [
    { id: 'd-room', name: 'Salón', level: 1 },
    { id: 'd-terrace', name: 'Terraza', level: 2 },
  ],
  tables: [
    table('d-room', '1', 'square', 60, 260, 4),
    table('d-room', '2', 'square', 240, 260, 4),
    table('d-room', '3', 'square', 420, 260, 4),
    table('d-room', '4', 'round', 610, 250, 5),
    table('d-room', '5', 'square', 60, 440, 4),
    table('d-room', '6', 'square', 240, 440, 4),
    table('d-room', '7', 'rectangular', 420, 440, 6),
    table('d-room', '8', 'square', 60, 620, 2),
    table('d-room', '9', 'square', 240, 620, 4),
    table('d-room', '10', 'square', 400, 630, 4, undefined, 45),
    table('d-room', '11', 'round', 590, 610, 4),
    table('d-room', '12', 'rectangular', 810, 440, 8, [200, 90]),
    table('d-room', '13', 'square', 790, 620, 4),
    table('d-room', '14', 'square', 940, 620, 4),
    table('d-room', '15', 'bar', 640, 90, 1),
    table('d-room', '16', 'bar', 720, 90, 1),
    table('d-room', '17', 'bar', 800, 90, 1),
    table('d-room', '18', 'bar', 880, 90, 1),
    table('d-terrace', '19', 'round', 50, 60, 4),
    table('d-terrace', '20', 'round', 240, 60, 4),
    table('d-terrace', '21', 'round', 430, 60, 4),
    table('d-terrace', '22', 'rectangular', 60, 270, 6),
    table('d-terrace', '23', 'rectangular', 340, 270, 6),
    table('d-terrace', '24', 'square', 60, 450, 4),
    table('d-terrace', '25', 'square', 240, 450, 4),
  ],
  elements: [
    element('d-room', 'wall', 0, 0, 1080, 15),
    element('d-room', 'wall', 0, 15, 15, 745),
    element('d-room', 'wall', 1065, 15, 15, 745),
    element('d-room', 'wall', 0, 760, 420, 15),
    element('d-room', 'wall', 540, 760, 540, 15),
    element('d-room', 'door', 425, 757, 110, 20),
    element('d-room', 'wall', 420, 15, 15, 130),
    element('d-room', 'bar', 600, 35, 370, 50),
    element('d-room', 'text', 130, 60, 180, 40, 'Cocina'),
    element('d-room', 'text', 470, 60, 100, 40, 'Barra'),
    element('d-room', 'plant', 25, 200, 45, 45),
    element('d-room', 'plant', 1010, 200, 50, 50),
    element('d-room', 'plant', 350, 700, 45, 45),
    element('d-room', 'plant', 1010, 705, 45, 45),
    element('d-terrace', 'wall', 0, 0, 600, 15),
    element('d-terrace', 'wall', 0, 15, 15, 545),
    element('d-terrace', 'plant', 560, 25, 50, 50),
    element('d-terrace', 'plant', 560, 500, 50, 50),
    element('d-terrace', 'plant', 390, 500, 50, 50),
    element('d-terrace', 'plant', 475, 500, 50, 50),
  ],
}

export const ROOMS = { provisional, drawn }
export type RoomKey = keyof typeof ROOMS

interface Example {
  status: ShownStatus
  minutes?: number
  total?: number
  guests?: number
  waiter?: string
  kitchenMinutes?: number
  delay?: TableSummary['delay']
  note?: string
  /** On the main table of a merged group, the names of the others. */
  merged?: string[]
}

/** One example of every state the plan must be able to say, by table name (example figures). */
const EXAMPLES: Record<string, Example> = {
  2: { status: 'taking', minutes: 3, total: 76_000, guests: 2, waiter: 'Mesero 1' },
  4: {
    status: 'in_kitchen',
    minutes: 18,
    total: 412_000,
    guests: 4,
    waiter: 'Mesero 2',
    kitchenMinutes: 9,
  },
  6: { status: 'served', minutes: 41, total: 238_500, guests: 3, waiter: 'Mesero 1' },
  7: {
    status: 'in_kitchen',
    minutes: 35,
    total: 187_900,
    guests: 4,
    waiter: 'Mesero 1',
    kitchenMinutes: 27,
    delay: 'very_late',
  },
  9: { status: 'ready', minutes: 22, total: 154_000, guests: 2, waiter: 'Mesero 3' },
  12: { status: 'check', minutes: 64, total: 523_400, guests: 4, waiter: 'Mesero 3' },
  13: {
    status: 'served',
    minutes: 52,
    total: 698_000,
    guests: 7,
    waiter: 'Mesero 2',
    merged: ['14'],
  },
  15: { status: 'reserved', note: 'Ana, 8:30' },
  17: { status: 'taking', minutes: 6, total: 38_000, guests: 1, waiter: 'Mesero 3' },
  19: { status: 'dirty' },
  21: {
    status: 'in_kitchen',
    minutes: 24,
    total: 265_000,
    guests: 4,
    waiter: 'Mesero 2',
    kitchenMinutes: 16,
    delay: 'late',
  },
  23: { status: 'served', minutes: 71, total: 341_200, guests: 5, waiter: 'Mesero 1' },
}

const EMPTY: TableSummary = {
  status: 'free',
  orders: [],
  total: 0,
  minutes: null,
  waiter: null,
  pendingConfirmation: false,
  mergedWith: null,
  mergedIntoTable: null,
  guests: null,
  delay: 'on_time',
  kitchenMinutes: null,
  reservationNote: null,
  otherZones: [],
}

/** What each table of the room says, in the same shape the real plan receives. */
export function exampleSummaries(place: FloorPlace): Map<string, TableSummary> {
  const idOf = (name: string) => place.tables.find((t) => t.name === name)?.id ?? name
  return new Map(
    place.tables.map((t) => {
      const main = Object.keys(EXAMPLES).find((n) => EXAMPLES[n]?.merged?.includes(t.name))
      const e = EXAMPLES[main ?? t.name]
      if (!e) return [t.id, EMPTY]
      const merged = e.merged ?? []
      // Only what the plan reads of an order: which tables it holds.
      const order = {
        status: { tableId: idOf(main ?? t.name), mergedTables: merged.map(idOf) },
      } as unknown as TableSummary['orders'][number]
      return [
        t.id,
        {
          ...EMPTY,
          status: e.status,
          orders: e.minutes === undefined ? [] : [order],
          minutes: e.minutes ?? null,
          total: e.total ?? 0,
          guests: e.guests ?? null,
          waiter: e.waiter ?? null,
          delay: e.delay ?? 'on_time',
          kitchenMinutes: e.kitchenMinutes ?? null,
          reservationNote: e.note ?? null,
          mergedWith: !main && merged.length > 0 ? merged.join(', ') : null,
          mergedIntoTable: main ?? null,
        },
      ]
    }),
  )
}
