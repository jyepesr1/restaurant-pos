import { newId } from '@pos/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditableCatalog, KitchenConfig } from './engine'
import { byText, hooks, mount, textOf, walk } from './hook-runtime'
import type { CatalogProduct } from './order'

// Screen pendings of phase 1 (review of 1.11b): archiving a whole zone asks first, closing a
// product with a note written asks first, and the printer's beep switch waits for internet like
// the other settings. The components run on the tiny hook runtime (no DOM).

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))
vi.mock('../ui/toasts', () => ({ useNotify: () => Object.assign(vi.fn(), { error: vi.fn() }) }))
vi.mock('./context', () => ({
  floor: { testPrinter: vi.fn() },
  useFloor: () => ({ printers: [], catalog: null, session: null }),
}))

const kitchenConfig = vi.fn()
const editing = {
  settings: { local: false, kitchenConfig, onConflict: () => () => {} },
  lock: null as string | null,
  Frame: ({ children }: { children: unknown }) => children,
}
vi.mock('./editing', () => ({ useEditing: () => editing }))

const { ZoneProperties } = await import('./FloorPlanEditor')
const { ProductPanel } = await import('./OrderLinePanels')
const { KitchenSettings } = await import('./KitchenSettings')
const { zoneDraft } = await import('./floor-plan')

type Element = { type: unknown; props: Record<string, unknown> }

/** A function prop of an element that must be there (a missing one is a failed test). */
function handler<T extends (...args: never[]) => unknown>(e: Element | undefined, name: string): T {
  const fn = e?.props[name]
  if (typeof fn !== 'function') throw new Error(`No ${name}`)
  return fn as T
}

function clickText(m: ReturnType<typeof mount>, label: string, tree: unknown = m.tree) {
  const button = byText(tree, label)
  if (!button) throw new Error(`No button says «${label}»`)
  return m.act(() => (button.props.onClick as () => unknown)())
}

describe('archiving a whole zone', () => {
  const zone = newId()
  const reg = { version: 1, active: true }
  const table = (name: string) => ({
    id: newId(),
    ...reg,
    zone_id: zone,
    name,
    shape: 'square' as const,
    capacity: 4,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
  })
  const c = {
    version: 1,
    zones: [{ id: zone, ...reg, name: 'Terraza', position: 0, level: 1 }],
    tables: [table('1'), table('2')],
    elements: [],
  } as unknown as EditableCatalog

  function open() {
    const onChange = vi.fn()
    let b = zoneDraft(c, zone)
    onChange.mockImplementation((next) => {
      b = next
    })
    const m = mount(() => ZoneProperties({ c, b, onChange }))
    return { m, onChange, draft: () => b }
  }

  it('asks first, naming the zone and how many tables go with it', async () => {
    const { m, onChange } = open()
    await clickText(m, 'Archivar esta zona (y sus mesas)')
    expect(onChange).not.toHaveBeenCalled()
    const question = [...walk(m.tree)].find((e) => typeof e.props.question === 'string') as
      | Element
      | undefined
    expect(question?.props.question).toMatch(/^¿Archivar Terraza y sus 2 mesas\?/)
    await m.act(() => handler<() => void>(question, 'onConfirm')())
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ active: false }))
  })

  it('«No» leaves the zone as it was', async () => {
    const { m, onChange } = open()
    await clickText(m, 'Archivar esta zona (y sus mesas)')
    const question = [...walk(m.tree)].find((e) => typeof e.props.question === 'string')
    await m.act(() => handler<() => void>(question, 'onCancel')())
    expect(onChange).not.toHaveBeenCalled()
    expect(byText(m.tree, 'Archivar esta zona (y sus mesas)')).toBeDefined()
  })
})

const product = (fields: Partial<CatalogProduct> = {}): CatalogProduct => ({
  id: newId(),
  name: 'Limonada',
  description: null,
  favorite: false,
  price: 9_000,
  tax: { type: 'inc', rate: 800 },
  variants: [],
  groups: [],
  ...fields,
})

describe('closing a product with a note written', () => {
  function open() {
    const onClose = vi.fn()
    const onAdd = vi.fn()
    const p = product()
    const m = mount(() => ProductPanel({ product: p, soldOutIds: new Set(), onClose, onAdd }))
    const panel = () => m.tree as Element
    const note = () =>
      [...walk(panel().props.children)].find((e) => e.props.title === 'Nota para cocina (opcional)')
    return { m, onClose, onAdd, panel, note }
  }

  it('without a note it closes at once', async () => {
    const { m, onClose, panel } = open()
    await m.act(() => (panel().props.onClose as () => void)())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('with a note it asks; «Seguir aquí» keeps it, «Salir sin agregar» closes', async () => {
    const { m, onClose, panel, note } = open()
    await m.act(() => handler<(v: string) => void>(note(), 'onChange')('sin hielo'))
    await m.act(() => (panel().props.onClose as () => void)())
    expect(onClose).not.toHaveBeenCalled()
    expect(textOf(panel().props.footer)).toContain('Escribiste una nota')
    await clickText(m, 'Seguir aquí', panel().props.footer)
    expect(note()?.props.value).toBe('sin hielo')
    expect(textOf(panel().props.footer)).toContain('Agregar')
    await m.act(() => (panel().props.onClose as () => void)())
    await clickText(m, 'Salir sin agregar', panel().props.footer)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

const PRINTER = newId()
const CONFIG: KitchenConfig = {
  stations: [],
  printers: [
    {
      id: PRINTER,
      name: 'Cocina',
      connection: 'network',
      address: '192.168.1.50',
      port: 9100,
      width: 80,
      code_page: 'pc850',
      fallback_id: null,
      station_ids: [],
      active: true,
    },
  ],
  statuses: [],
  screens: [],
  timers: { yellow: 10, red: 20 },
  courses_enabled: false,
  quick_notes: [],
  table_lock_by_waiter: false,
  printer_beep_ids: [],
  pre_bill_printer_id: null,
  pre_bill_header: '',
  print_logo: false,
  cash_drawer_printer_id: null,
} as unknown as KitchenConfig

describe('the printer’s beep switch', () => {
  beforeEach(() => kitchenConfig.mockReset().mockResolvedValue(CONFIG))

  async function beep(lock: string | null) {
    editing.lock = lock
    const m = mount(KitchenSettings as () => unknown)
    await m.flush()
    return [...walk(m.tree)].find((e) => String(e.props.text ?? '').startsWith('Timbre')) as
      | Element
      | undefined
  }

  it('is off-limits without internet, like the other settings', async () => {
    expect((await beep('Sin internet: para editar hace falta conexión'))?.props.disabled).toBe(true)
  })

  it('works with internet', async () => {
    expect((await beep(null))?.props.disabled).toBe(false)
  })
})
