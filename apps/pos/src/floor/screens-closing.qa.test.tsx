import { newId } from '@pos/core'
import { describe, expect, it, vi } from 'vitest'
import type { EditableCatalog } from './engine'
import { byText, hooks, mount, textOf, walk } from './hook-runtime'
import type { CatalogProduct } from './order'

// QA of the closing-of-phase-1 screen pendings: archiving a zone asks about the right zone, and a
// product panel never keeps the last product's note or quantity.

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))
vi.mock('../ui/toasts', () => ({ useNotify: () => Object.assign(vi.fn(), { error: vi.fn() }) }))
vi.mock('./context', () => ({
  floor: {},
  useFloor: () => ({ printers: [], catalog: null, session: null }),
}))

const { ZoneProperties } = await import('./FloorPlanEditor')
const { ProductPanel } = await import('./OrderLinePanels')
const { zoneDraft } = await import('./floor-plan')

type El = { type: unknown; props: Record<string, unknown> }
const reg = { version: 1, active: true }

function world(tablesPerZone: number[]) {
  const zones = tablesPerZone.map((_, i) => ({
    id: newId(),
    ...reg,
    name: `Zona ${i + 1}`,
    position: i,
    level: 1,
  }))
  const tables = tablesPerZone.flatMap((n, z) =>
    Array.from({ length: n }, (_, i) => ({
      id: newId(),
      ...reg,
      zone_id: zones[z]?.id,
      name: `${z}-${i}`,
      shape: 'square' as const,
      capacity: 4,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      rotation: 0,
    })),
  )
  return { c: { version: 1, zones, tables, elements: [] } as unknown as EditableCatalog, zones }
}

const press = (e: El | undefined) => {
  if (!e) throw new Error('No button')
  return (e.props.onClick as () => void)()
}

const question = (tree: unknown) =>
  [...walk(tree)].find((e) => typeof e.props.question === 'string') as El | undefined

describe('ZoneProperties QA', () => {
  it('the question counts one table in the singular and none as zero', async () => {
    for (const [n, text] of [
      [1, /y su mesa\?/],
      [0, /y sus 0 mesas\?/],
    ] as const) {
      const { c, zones } = world([n])
      const m = mount(() =>
        ZoneProperties({ c, b: zoneDraft(c, zones[0]?.id as string), onChange: vi.fn() }),
      )
      await m.act(() => press(byText(m.tree, 'Archivar esta zona (y sus mesas)')))
      expect(String(question(m.tree)?.props.question)).toMatch(text)
    }
  })

  it('an archived zone is put back at once, without asking', async () => {
    const { c, zones } = world([2])
    const onChange = vi.fn()
    const b = { ...zoneDraft(c, zones[0]?.id as string), active: false }
    const m = mount(() => ZoneProperties({ c, b, onChange }))
    await m.act(() => press(byText(m.tree, 'Mejor no archivarla')))
    expect(question(m.tree)).toBeUndefined()
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ active: true }))
  })

  it('archived tables of the zone are not counted in the question', async () => {
    const { c, zones } = world([3])
    const draft = zoneDraft(c, zones[0]?.id as string)
    draft.tables[0] = { ...draft.tables[0], active: false } as never
    const m = mount(() => ZoneProperties({ c, b: draft, onChange: vi.fn() }))
    await m.act(() => press(byText(m.tree, 'Archivar esta zona (y sus mesas)')))
    expect(String(question(m.tree)?.props.question)).toMatch(/sus 2 mesas/)
  })

  it('changing to another zone while the question is open does not carry it over', async () => {
    const { c, zones } = world([2, 5])
    const onChange = vi.fn()
    let b = zoneDraft(c, zones[0]?.id as string)
    const m = mount(() => ZoneProperties({ c, b, onChange }))
    await m.act(() => press(byText(m.tree, 'Archivar esta zona (y sus mesas)')))
    expect(question(m.tree)).toBeDefined()
    b = zoneDraft(c, zones[1]?.id as string)
    await m.act(() => {})
    // The person never asked to archive «Zona 2»: it must not be one tap from archiving it.
    expect(question(m.tree)).toBeUndefined()
  })
})

const product = (id = newId()): CatalogProduct => ({
  id,
  name: 'Limonada',
  description: null,
  favorite: false,
  price: 9_000,
  tax: { type: 'inc', rate: 800 },
  variants: [],
  groups: [],
})

describe('ProductPanel QA', () => {
  const noteOf = (tree: unknown) =>
    [...walk(tree)].find((e) => e.props.title === 'Nota para cocina (opcional)') as El | undefined
  const setNote = (m: ReturnType<typeof mount>, v: string) =>
    m.act(() => {
      const note = noteOf(m.tree)
      if (!note) throw new Error('No note field')
      return (note.props.onChange as (v: string) => void)(v)
    })

  it('a note of only spaces closes at once', async () => {
    const onClose = vi.fn()
    const p = product()
    const m = mount(() =>
      ProductPanel({ product: p, soldOutIds: new Set(), onClose, onAdd: vi.fn() }),
    )
    await setNote(m, '   ')
    await m.act(() => ((m.tree as El).props.onClose as () => void)())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('the parent closing the panel (product null) and opening the same product again starts clean', async () => {
    const p = product()
    let shown: CatalogProduct | null = p
    const m = mount(() =>
      ProductPanel({ product: shown, soldOutIds: new Set(), onClose: vi.fn(), onAdd: vi.fn() }),
    )
    await setNote(m, 'sin hielo')
    shown = null
    await m.act(() => {})
    shown = p
    await m.act(() => {})
    expect(noteOf(m.tree)?.props.value).toBe('')
  })

  it('another product opens with its own empty note and without the question', async () => {
    const first = product()
    const second = product()
    let shown = first
    const m = mount(() =>
      ProductPanel({ product: shown, soldOutIds: new Set(), onClose: vi.fn(), onAdd: vi.fn() }),
    )
    await setNote(m, 'sin hielo')
    await m.act(() => ((m.tree as El).props.onClose as () => void)())
    expect(textOf((m.tree as El).props.footer)).toContain('Escribiste una nota')
    shown = second
    await m.act(() => {})
    expect(noteOf(m.tree)?.props.value).toBe('')
    expect(textOf((m.tree as El).props.footer)).not.toContain('Escribiste una nota')
  })

  it('«Salir sin agregar» discards the note: reopening the same product shows none', async () => {
    const p = product()
    let shown: CatalogProduct | null = p
    const onClose = vi.fn(() => {
      shown = null
    })
    const m = mount(() =>
      ProductPanel({ product: shown, soldOutIds: new Set(), onClose, onAdd: vi.fn() }),
    )
    await setNote(m, 'sin hielo')
    await m.act(() => ((m.tree as El).props.onClose as () => void)())
    await m.act(() => press(byText((m.tree as El).props.footer, 'Salir sin agregar')))
    expect(onClose).toHaveBeenCalledTimes(1)
    shown = p
    await m.act(() => {})
    expect(noteOf(m.tree)?.props.value).toBe('')
  })
})
