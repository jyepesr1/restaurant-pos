import { newId } from '@pos/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EditableCatalog } from './engine'
import { byText, hooks, mount, textOf } from './hook-runtime'

// The draft of the zone being edited, kept in localStorage (closing of phase 1): saved while there
// are changes, offered back after a reload, dropped when saved or discarded. The editor runs on a
// tiny hook runtime (no DOM), reading the element tree it returns.

vi.mock('react', async () => ({ ...(await vi.importActual<object>('react')), ...hooks }))

const notify = Object.assign(vi.fn(), { error: vi.fn() })
vi.mock('../ui/toasts', () => ({ useNotify: () => notify }))
vi.mock('./FloorFrame', () => ({ FloorFrame: ({ children }: { children: unknown }) => children }))

const catalogForEditing = vi.fn()
const editCatalog = vi.fn()
vi.mock('./context', () => ({ floor: { catalogForEditing, editCatalog } }))
// The editor reads and saves through its source (task 1.11b): here, the register's hub, online.
// The same object on every render, as the real one (a new source would load the plan again).
const editing = {
  source: { catalogForEditing, editCatalog },
  permissions: [],
  lock: null,
  Frame: ({ children }: { children: unknown }) => children,
}
vi.mock('./editing', () => ({ useEditing: () => editing }))

const { FloorPlanEditor } = await import('./FloorPlanEditor')

const KEY = 'pos-floor-plan-draft'

/** Taps the button with that text, as a person would; a missing button is a failed test. */
function clickText(m: ReturnType<typeof mount>, label: string) {
  const button = byText(m.tree, label)
  if (!button) throw new Error(`No button says «${label}»`)
  return m.act(() => (button.props.onClick as () => unknown)())
}
const reg = { version: 1, active: true }

function plan() {
  const zone = newId()
  const tableId = newId()
  const c: EditableCatalog = {
    version: 4,
    zones: [{ id: zone, ...reg, name: 'Salón', position: 0, level: 1 }],
    tables: [
      {
        id: tableId,
        ...reg,
        zone_id: zone,
        name: '1',
        shape: 'square',
        capacity: 4,
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        rotation: 0,
      },
    ],
    elements: [],
    taxes: [],
    stations: [],
    categories: [],
    products: [],
    variants: [],
    groups: [],
    links: [],
    modifiers: [],
  }
  return { c, zone, tableId }
}

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  notify.mockReset()
  catalogForEditing.mockReset()
  editCatalog.mockReset()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  })
  vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} })
})

async function open(c: EditableCatalog) {
  catalogForEditing.mockResolvedValue(c)
  const m = mount(FloorPlanEditor as () => unknown)
  await m.flush()
  return m
}

const saved = () => {
  const raw = storage.get(KEY)
  return raw
    ? (JSON.parse(raw) as {
        draft: { name: string; fresh?: boolean; tables: unknown[] }
        savedAt: number
      })
    : null
}

/** The «Mesa 1» draft with its name changed, as the editor would have it after typing. */
const draftOf = (zone: string, name: string, savedAt = Date.parse('2026-11-12T20:30:00Z')) => ({
  draft: {
    id: zone,
    fresh: false,
    name,
    level: 1,
    position: 0,
    active: true,
    tables: [],
    elements: [],
  },
  initialName: '',
  savedAt,
})

describe('the saved draft', () => {
  it('without a draft, nothing is offered and nothing is written just for opening', async () => {
    const { c } = plan()
    const m = await open(c)
    expect(textOf(m.tree)).not.toContain('borrador')
    expect(storage.size).toBe(0)
  })

  it('a draft from before a reload is offered with its zone name and the time', async () => {
    const { c, zone } = plan()
    storage.set(KEY, JSON.stringify(draftOf(zone, 'Salón principal')))
    const m = await open(c)
    const text = textOf(m.tree)
    expect(text).toContain('Hay un borrador sin guardar de Salón principal')
    expect(byText(m.tree, 'Recuperarlo')).toBeDefined()
    expect(byText(m.tree, 'Descartarlo')).toBeDefined()
  })

  it('recovering loads it into the editor, says so, and stops offering it', async () => {
    const { c, zone } = plan()
    storage.set(KEY, JSON.stringify(draftOf(zone, 'Salón principal')))
    const m = await open(c)
    await clickText(m, 'Recuperarlo')
    expect(notify).toHaveBeenCalledWith('Recuperaste el borrador de Salón principal')
    expect(textOf(m.tree)).not.toContain('Hay un borrador')
    // The recovered one differs from the saved zone: it counts as a change and is kept again.
    expect(saved()?.draft.name).toBe('Salón principal')
  })

  it('discarding removes it from storage and from the screen', async () => {
    const { c, zone } = plan()
    storage.set(KEY, JSON.stringify(draftOf(zone, 'Salón principal')))
    const m = await open(c)
    await clickText(m, 'Descartarlo')
    expect(storage.has(KEY)).toBe(false)
    expect(textOf(m.tree)).not.toContain('Hay un borrador')
  })

  it('a draft of a zone that no longer exists is discarded with a notice, not loaded', async () => {
    const { c } = plan()
    storage.set(KEY, JSON.stringify(draftOf(newId(), 'Terraza vieja')))
    const m = await open(c)
    await clickText(m, 'Recuperarlo')
    expect(notify.error).toHaveBeenCalledWith('Esa zona ya no existe: el borrador se descartó')
    expect(textOf(m.tree)).not.toContain('Hay un borrador')
  })

  it('a new zone draft (never saved) is recovered even though its id is not in the plan', async () => {
    const { c } = plan()
    const fresh = draftOf(newId(), 'Terraza')
    fresh.draft.fresh = true
    storage.set(KEY, JSON.stringify(fresh))
    const m = await open(c)
    await clickText(m, 'Recuperarlo')
    expect(notify).toHaveBeenCalledWith('Recuperaste el borrador de Terraza')
  })

  it('a nameless draft of a new zone says «una zona nueva»', async () => {
    const { c } = plan()
    const fresh = draftOf(newId(), '  ')
    fresh.draft.fresh = true
    storage.set(KEY, JSON.stringify(fresh))
    const m = await open(c)
    expect(textOf(m.tree)).toContain('un borrador sin guardar de una zona nueva')
  })
})

describe('what the editor does with a damaged or odd draft', () => {
  it.each([
    ['not JSON', '{oops'],
    ['an empty string', ''],
    ['null', 'null'],
    ['no tables', JSON.stringify({ draft: { name: 'x' }, savedAt: 1 })],
    ['tables that are not a list', JSON.stringify({ draft: { tables: 5 }, savedAt: 1 })],
    ['no time', JSON.stringify({ draft: { tables: [] } })],
    ['a time that is text', JSON.stringify({ draft: { tables: [] }, savedAt: 'ayer' })],
    ['a number', '42'],
  ])('%s: ignored, the editor opens normally', async (_name, raw) => {
    const { c } = plan()
    storage.set(KEY, raw)
    const m = await open(c)
    expect(textOf(m.tree)).not.toContain('borrador')
    expect(byText(m.tree, 'Sin cambios')).toBeDefined()
  })

  it('storage that throws (private mode) leaves the editor working with no draft', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    })
    const { c } = plan()
    const m = await open(c)
    expect(textOf(m.tree)).not.toContain('borrador')
  })
})

describe('keeping the draft while editing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-12T20:30:00Z') })
  })

  it('an unchanged zone writes nothing', async () => {
    const { c } = plan()
    const m = await open(c)
    expect(storage.has(KEY)).toBe(false)
    m.unmount()
  })

  it('the first change writes the draft with the time; discarding the changes removes it', async () => {
    const { c } = plan()
    const m = await open(c)
    await clickText(m, 'Redonda')
    expect(saved()?.draft.tables).toHaveLength(2)
    expect(saved()?.savedAt).toBe(Date.parse('2026-11-12T20:30:00Z'))
    // «Descartar» asks first (there are changes); confirming goes back to the saved zone.
    await clickText(m, 'Descartar')
    expect(storage.has(KEY)).toBe(true)
    await clickText(m, 'Descartar los cambios')
    expect(storage.has(KEY)).toBe(false)
  })

  it('saving removes the draft, once the hub took the changes', async () => {
    const { c } = plan()
    editCatalog.mockResolvedValue(undefined)
    const m = await open(c)
    await clickText(m, 'Redonda')
    expect(storage.has(KEY)).toBe(true)
    await clickText(m, 'Guardar')
    await m.flush()
    expect(editCatalog).toHaveBeenCalledTimes(1)
    expect(storage.has(KEY)).toBe(false)
    expect(notify).toHaveBeenCalledWith('Guardaste Salón')
  })

  it('if the hub does not take the changes (register off), the draft stays for later', async () => {
    const { c } = plan()
    editCatalog.mockRejectedValue(new Error('No hay conexión con la caja.'))
    const m = await open(c)
    await clickText(m, 'Redonda')
    await clickText(m, 'Guardar')
    await m.flush()
    expect(storage.has(KEY)).toBe(true)
    expect(textOf(m.tree)).toContain('No hay conexión con la caja.')
  })

  it('leaving the zone with changes asks; «Seguir editando» keeps the draft, «Descartar los cambios» drops it', async () => {
    const { c } = plan()
    const m = await open(c)
    await clickText(m, 'Redonda')
    await clickText(m, 'Nueva zona')
    expect(textOf(m.tree)).toContain('Tienes cambios sin guardar en esta zona.')
    await clickText(m, 'Seguir editando')
    expect(storage.has(KEY)).toBe(true)
    await clickText(m, 'Nueva zona')
    await clickText(m, 'Descartar los cambios')
    expect(saved()?.draft.fresh).not.toBe(false)
    expect(textOf(m.tree)).not.toContain('Tienes cambios sin guardar')
  })

  it('editing while the notice is up: the new changes replace the old draft and the notice goes', async () => {
    const { c, zone } = plan()
    storage.set(KEY, JSON.stringify(draftOf(zone, 'Viejo')))
    const m = await open(c)
    expect(textOf(m.tree)).toContain('Hay un borrador')
    await clickText(m, 'Redonda')
    expect(textOf(m.tree)).not.toContain('Hay un borrador')
    expect(saved()?.draft.name).toBe('Salón')
    expect(saved()?.draft.tables).toHaveLength(2)
  })

  it('two tabs: a draft written by another tab is read at open time, not live', async () => {
    const { c } = plan()
    const m = await open(c)
    storage.set(KEY, JSON.stringify(draftOf(newId(), 'De otra pestaña')))
    await m.flush()
    expect(textOf(m.tree)).not.toContain('Hay un borrador')
  })
})

describe('the overlap warning in the editor', () => {
  const overlapping = (zone: string, tableA: string) => {
    const d = draftOf(zone, 'Salón')
    const table = (id: string, name: string, x: number) => ({
      id,
      fresh: false,
      name,
      shape: 'square',
      capacity: 4,
      active: true,
      x,
      y: 0,
      width: 100,
      height: 100,
      rotation: 0,
    })
    d.draft.tables = [table(tableA, '1', 0), table(newId(), '2', 30)] as never
    return d
  }

  it('shows when two tables are on top of each other, and says which', async () => {
    const { c, zone, tableId } = plan()
    storage.set(KEY, JSON.stringify(overlapping(zone, tableId)))
    const m = await open(c)
    await clickText(m, 'Recuperarlo')
    expect(textOf(m.tree)).toContain('La mesa 1 y la 2 quedan una encima de otra')
  })

  it('does not show on a plan that is fine', async () => {
    const { c } = plan()
    const m = await open(c)
    expect(textOf(m.tree)).not.toContain('quedan una encima de otra')
  })
})
