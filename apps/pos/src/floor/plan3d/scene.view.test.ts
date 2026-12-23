import fc from 'fast-check'
import { type PerspectiveCamera, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'
import { type LabelRoom, labelRooms, nameWidth, overlap, type Rect, stacking } from './layout'
import { roomOf } from './room'
import {
  freeSummaries,
  grid,
  labelRect,
  type PlanTable,
  placeOf,
  planTable,
  stubBrowserForScene,
} from './testing'

// The real camera and framing of the 3D plan, with a stand-in for the graphics chip: where each
// table's button ends up, and whether buttons and labels stay apart (ADR-025).

vi.mock('three', async (original) => {
  class Renderer {
    shadowMap = {}
    getContext = () => ({
      getExtension: () => null,
      getParameter: () => 'Test GPU',
      isContextLost: () => false,
    })
    setPixelRatio() {}
    setSize() {}
    render() {}
    dispose() {}
    forceContextLoss() {}
  }
  class Environment {
    fromScene = () => ({ texture: { dispose() {} } })
    dispose() {}
  }
  return { ...(await original<object>()), WebGLRenderer: Renderer, PMREMGenerator: Environment }
})

stubBrowserForScene()
const { RoomScene } = await import('./scene')
const scene = new RoomScene({} as HTMLCanvasElement, { evenIfSlow: true })

const SCREENS = [
  { width: 328, height: 560 },
  { width: 343, height: 600 },
  { width: 788, height: 870 },
  { width: 1000, height: 660 },
]
const YAWS = [0, 1, 2, 3].map((q) => (q * Math.PI) / 2)

function seen(tables: PlanTable[], screen: (typeof SCREENS)[number], yaw: number) {
  const place = placeOf(tables)
  const view = scene.view(roomOf(place, 'z', freeSummaries(place), false), screen, yaw)
  const buttons = [...view.rects.values()]
  // The biggest label each table is allowed, centered on its button, as `TableTags` draws it.
  const rooms = labelRooms(
    new Map(
      tables.map((t) => {
        const rect = view.rects.get(t.id) as Rect
        return [t.id, { rect, first: nameWidth(t.name), wants: 4 }]
      }),
    ),
    view,
  )
  const labels = tables.map((t) =>
    labelRect(view.rects.get(t.id) as Rect, rooms.get(t.id) as LabelRoom),
  )
  return { view, buttons, labels }
}

const clashes = (rects: Rect[]) => {
  const out: string[] = []
  for (let i = 0; i < rects.length; i++)
    for (let j = i + 1; j < rects.length; j++)
      if (overlap(rects[i] as Rect, rects[j] as Rect)) out.push(`${i + 1}/${j + 1}`)
  return out
}

/** Every screen and every quarter turn where something is wrong. */
function problems(tables: PlanTable[], outside = false) {
  const out: string[] = []
  for (const screen of SCREENS)
    for (const [q, yaw] of YAWS.entries()) {
      const { view, buttons, labels } = seen(tables, screen, yaw)
      const at = `${screen.width}px turn ${q}`
      if (buttons.some((r) => r.width < 48 || r.height < 48)) out.push(`${at}: small target`)
      const b = clashes(buttons)
      if (b.length) out.push(`${at}: buttons ${b.slice(0, 3)} (${b.length})`)
      const l = clashes(labels)
      if (l.length) out.push(`${at}: labels ${l.slice(0, 3)} (${l.length})`)
      if (
        outside &&
        buttons.some(
          (r) =>
            r.left < -1 ||
            r.top < -1 ||
            r.left + r.width > view.width + 1 ||
            r.top + r.height > view.height + 1,
        )
      )
        out.push(`${at}: target outside the drawing`)
    }
  return out
}

describe('buttons and labels over the 3D drawing', () => {
  it.each([
    ['one table', grid(1, 1, 40)],
    ['60 tables', grid(60, 10, 40)],
    ['120 tables', grid(120, 12, 40)],
    ['120 tables in a long room', grid(120, 20, 60)],
    ['turned tables', grid(30, 6, 60).map((t, i) => ({ ...t, rotation: (i * 15) % 360 }))],
    ['turned long tables', grid(16, 4, 120, { shape: 'rectangular', width: 160, rotation: 45 })],
  ])('%s: nothing covers anything, at four sizes and four turns', (_, tables) => {
    expect(problems(tables)).toEqual([])
  })

  it('keeps every button inside the drawing from the four sides, without walls', () => {
    for (const tables of [grid(1, 1, 40), grid(25, 5, 40)])
      expect(problems(tables, true)).toEqual([])
  })

  it('gets closer with the first «Acercar», also when the plan was already widened to fit', () => {
    const place = placeOf(grid(60, 10, 40))
    const room = roomOf(place, 'z', freeSummaries(place), false)
    const phone = SCREENS[0] as (typeof SCREENS)[number]
    const fitted = scene.view(room, phone, 0, 1).width
    expect(scene.view(room, phone, 0, 1.5).width).toBeGreaterThan(fitted)
  })

  it('random rooms of separate tables keep targets and labels apart', () => {
    const cell = fc.record({
      shape: fc.constantFrom('square', 'round', 'rectangular', 'bar' as const),
      used: fc.boolean(),
      dx: fc.integer({ min: 0, max: 60 }),
      dy: fc.integer({ min: 0, max: 60 }),
      turn: fc.integer({ min: 0, max: 23 }),
    })
    fc.assert(
      fc.property(fc.array(cell, { minLength: 2, maxLength: 30 }), (cells) => {
        // One table per 200 cm cell, never wider than 140 cm: they cannot touch.
        const tables = cells.flatMap((c, i) =>
          c.used || i < 2
            ? [
                planTable(i + 1, {
                  shape: c.shape as PlanTable['shape'],
                  x: (i % 5) * 200 + c.dx / 2,
                  y: Math.floor(i / 5) * 200 + c.dy / 2,
                  width: c.shape === 'rectangular' ? 130 : c.shape === 'bar' ? 50 : 90,
                  height: c.shape === 'bar' ? 50 : 70,
                  rotation: c.shape === 'round' ? 0 : c.turn * 15,
                }),
              ]
            : [],
        )
        expect(problems(tables)).toEqual([])
      }),
      { numRuns: 60, seed: 225 },
    )
  })

  it('draws every state, shape and capacity without failing, merged tables included', () => {
    const shapes = ['square', 'round', 'rectangular', 'bar'] as const
    const tables = grid(36, 6, 60).map((t, i) => ({
      ...t,
      shape: shapes[i % 4] as PlanTable['shape'],
      capacity: [1, 2, 6, 7, 20, 100][i % 6] as number,
      name: i % 5 === 0 ? `Barra ${i}` : t.name,
    }))
    const place = placeOf(tables)
    const room = roomOf(place, 'z', freeSummaries(place), true)
    const statuses = [
      'free',
      'open',
      'dirty',
      'reserved',
      'taking',
      'in_kitchen',
      'ready',
      'served',
      'check',
    ] as const
    tables.forEach((t, i) => {
      Object.assign(room.looks[t.id] as object, { status: statuses[i % 9], guests: i % 8 })
    })
    const looks = { ...room, joins: [['t1', 't2'] as const] }
    scene.view(looks, SCREENS[2] as never, 0)
    expect(() => scene.draw(looks, 2)).not.toThrow()
  })

  it('draws a table with guests whose name is a negative number', () => {
    const place = placeOf([planTable(1, { name: '-4' })])
    const room = roomOf(place, 'z', freeSummaries(place), false)
    Object.assign(room.looks.t1 as object, { status: 'served', guests: 1 })
    scene.view(room, SCREENS[2] as never, 0)
    expect(() => scene.draw(room, 1)).not.toThrow()
  })

  it('keeps every button above the drawing and the room before the camera, however large', () => {
    // 100 m wide: the stacking order must stay over the canvas, the nearest table on top.
    const tables = [planTable(1), planTable(2, { x: 10_000, y: 4000 })]
    const { view } = seen(tables, SCREENS[3] as never, 0)
    const order = stacking(view.rects)
    expect([order.get('t1'), order.get('t2')]).toEqual([1, 2])
    const place = placeOf(tables)
    scene.draw(roomOf(place, 'z', freeSummaries(place), false), 1)
    const { camera } = scene as unknown as { camera: PerspectiveCamera }
    for (const t of tables) {
      const p = new Vector3(t.x / 100, 0.75, t.y / 100).project(camera)
      expect(Math.abs(p.z)).toBeLessThan(1)
    }
  })

  it('separates tables that are close on the plan and touch in perspective', () => {
    const tables = [
      planTable(1, { height: 160 }),
      planTable(2, { x: 90, height: 160 }),
      planTable(3, { x: 700, y: 200 }),
    ]
    expect(problems(tables, true)).toEqual([])
  })

  it('keeps the labels by the edge inside the drawing', () => {
    const tables = [planTable(1), planTable(2, { y: 390 }), planTable(3, { x: 600, y: 2500 })]
    for (const screen of SCREENS)
      for (const yaw of YAWS) {
        const { view, labels } = seen(tables, screen, yaw)
        for (const l of labels) {
          expect(l.top).toBeGreaterThanOrEqual(-0.01)
          expect(l.left).toBeGreaterThanOrEqual(-0.01)
          expect(l.top + l.height).toBeLessThanOrEqual(view.height + 0.01)
          expect(l.left + l.width).toBeLessThanOrEqual(view.width + 0.01)
        }
      }
  })

  it('reads long names whole and apart from their neighbors', () => {
    const tables = grid(20, 5, 40).map((t, i) => ({ ...t, name: `Terraza ${100 + i}` }))
    expect(problems(tables, true)).toEqual([])
  })
})
