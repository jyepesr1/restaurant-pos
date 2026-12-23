import { beforeEach, describe, expect, it, vi } from 'vitest'
import { byText, hooks, mount, textOf, walk } from '../floor/hook-runtime'
import { type InventoryAnswer, PanelError } from './api'
import { INVENTORY_IDS as ID, inventoryAnswerOf } from './testing-inventory'

// «Inventario» (tasks 2.1 and 2.2): reading, saving with the version on screen and what happens
// when someone else saved first. Runs on the tiny hook runtime (no DOM).

const notify = Object.assign(vi.fn(), { error: vi.fn() })
const press = (tree: unknown, label: string) => {
  const run = byText(tree, label)?.props.onClick as (() => void) | undefined
  if (!run) throw new Error(`no button «${label}»`)
  run()
}
vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'inventory',
}))
vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))
vi.mock('../ui/toasts', () => ({ useNotify: () => notify }))

const { PanelInventory, Activation, OFFLINE_INVENTORY, WarehouseSheet } = await import(
  './PanelInventory'
)
const { DataStatus, FirstAnswer } = await import('./DataStatus')
const { useDraft } = await import('./useDraft')
type Actions = Parameters<typeof Activation>[0]['actions']
type Model = Parameters<typeof Activation>[0]['model']

beforeEach(() => notify.mockClear())

async function open(inventory: () => Promise<InventoryAnswer>, over: object = {}) {
  const api = {
    inventory: vi.fn(inventory),
    edit: vi.fn(async () => ({ result: {}, version: 41, records: [] })),
    moveStock: vi.fn(async () => ({ repeated: false })),
    stockMovements: vi.fn(async () => ({ movements: [], more: false })),
    ...over,
  }
  const onForbidden = vi.fn()
  const m = mount(() =>
    PanelInventory({ api: api as never, timeZone: 'America/Bogota', onForbidden }),
  )
  await m.flush()
  const props = () =>
    [...walk(m.tree)].find((e) => 'actions' in e.props)?.props as {
      actions: Actions
      model: Model
    }
  return { m, api, onForbidden, props }
}

describe('PanelInventory', () => {
  it('off, it only offers to turn it on', async () => {
    const e = await open(async () => inventoryAnswerOf({ enabled: false }))
    expect([...walk(e.m.tree)].some((x) => x.type === Activation)).toBe(true)
  })

  it('saves with the version on screen, reads again and says so', async () => {
    let version = 40
    const e = await open(async () => inventoryAnswerOf({ version: version++ }))
    expect(await e.props().actions.edit('inventory.warehouse', { id: 'x' }, 'Guardaste')).toBeNull()
    expect(e.api.edit).toHaveBeenLastCalledWith('inventory.warehouse', { id: 'x' }, 40)
    expect(notify).toHaveBeenCalledWith('Guardaste', undefined)
    await e.m.flush()
    await e.props().actions.edit('inventory.warehouse', { id: 'x' }, 'Guardaste')
    expect(e.api.edit).toHaveBeenLastCalledWith('inventory.warehouse', { id: 'x' }, 41)
  })

  it('someone saved first: it brings what they saved, and nothing says it was saved', async () => {
    const conflict = new PanelError(
      'conflict',
      'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
      409,
    )
    let version = 40
    const e = await open(async () => inventoryAnswerOf({ version: version++ }), {
      edit: vi.fn(async () => {
        throw conflict
      }),
      moveStock: vi.fn(async () => {
        throw conflict
      }),
    })
    expect(await e.props().actions.edit('inventory.recipe', {}, 'Guardaste')).toBe(conflict.message)
    await e.m.flush()
    expect(e.props().model.version).toBe(41)
    expect(await e.props().actions.move({} as never, 7, 'Ajuste')).toBe(conflict.message)
    await e.m.flush()
    expect(e.props().model.version).toBe(42)
    expect(notify).not.toHaveBeenCalled()
  })

  it('a count goes with the orders that could not be taken it was told about; an adjustment, no', async () => {
    let stuck = 0
    const e = await open(async () => {
      const answer = inventoryAnswerOf()
      return { ...answer, pending: { ...answer.pending, orders: stuck, failing: stuck, stuck } }
    })
    const save = async (type: string) => {
      await e.props().actions.move({ type } as never, 7, 'Conteo')
      await e.m.flush()
      return (e.api.moveStock.mock.lastCall as unknown[])[2]
    }
    expect(await save('count')).toBe(0)
    stuck = 2
    // What it says is what was on the screen, and the answer brings what there is now.
    expect(await save('count')).toBe(0)
    expect(e.props().model.stuck).toBe(2)
    expect([await save('count'), await save('initial')]).toEqual([2, 2])
    expect(await save('adjustment')).toBeUndefined()
  })

  it('a refusal stays on the sheet without reading again; without the permission, the panel learns it', async () => {
    const e = await open(async () => inventoryAnswerOf(), {
      edit: vi.fn(async () => {
        throw new PanelError('forbidden', 'Tu rol no puede administrar el inventario', 403)
      }),
    })
    expect(await e.props().actions.edit('inventory.recipe', {}, 'x')).toBe(
      'Tu rol no puede administrar el inventario',
    )
    expect(e.onForbidden).toHaveBeenCalledOnce()
    expect(e.api.inventory).toHaveBeenCalledOnce()
  })

  it('without internet it says why and tries again', async () => {
    let up = false
    const e = await open(async () => {
      if (!up) throw new PanelError('offline', 'Sin conexión a internet.')
      return inventoryAnswerOf()
    })
    expect(textOf(e.m.tree)).toContain('Sin conexión a internet.')
    up = true
    const again = byText(e.m.tree, 'Intentar de nuevo')?.props.onClick as () => void
    await e.m.act(() => again())
    await e.m.flush()
    expect(e.props().model.ingredients).toHaveLength(3)
  })

  it('losing internet, it says when what is shown was read and saves nothing until it is back', async () => {
    let up = true
    const e = await open(
      async () => {
        if (!up) throw new PanelError('offline', 'Sin conexión a internet.')
        return inventoryAnswerOf()
      },
      {
        edit: vi.fn(async () => {
          throw new PanelError('offline', 'Sin conexión a internet.')
        }),
      },
    )
    const state = () =>
      [...walk(e.m.tree)].find((x) => x.type === DataStatus)?.props.state as { text: string }
    expect(state().text).toMatch(/^Actualizado \d/)
    expect(e.props().actions.lock).toBeNull()
    up = false
    expect(await e.props().actions.edit('inventory.warehouse', {}, 'x')).toBe(
      'Sin conexión a internet.',
    )
    await e.m.flush()
    expect(e.props().actions.lock).toBe(OFFLINE_INVENTORY)
    expect(state()).toMatchObject({ kind: 'offline', detail: expect.stringMatching(/^Lo que ves/) })
    // What is on screen stays, and it comes back with the next read.
    expect(e.props().model.ingredients).toHaveLength(3)
    up = true
    const retry = [...walk(e.m.tree)].find((x) => x.type === DataStatus)?.props
      .onRetry as () => void
    await e.m.act(() => retry())
    await e.m.flush()
    expect(e.props().actions.lock).toBeNull()
  })

  it('«Deshacer» puts everything back at once, over the version that came of the change', async () => {
    let version = 40
    const edit = vi.fn(async () => ({ result: {}, version: ++version, records: [] }))
    const e = await open(async () => inventoryAnswerOf({ version }), { edit })
    const back = [
      { operation: 'inventory.warehouse', data: { active: true } },
      { operation: 'inventory.station_warehouse', data: { station_id: 's' } },
    ]
    await e.props().actions.edit('inventory.warehouse', { active: false }, 'Archivaste Barra', back)
    expect(edit).toHaveBeenLastCalledWith('inventory.warehouse', { active: false }, 40)
    const undo = notify.mock.lastCall?.[1] as () => void
    undo()
    await e.m.flush()
    expect(edit.mock.calls.slice(1)).toEqual([['inventory.changes', { changes: back }, 41]])
    expect(notify).toHaveBeenLastCalledWith('Deshiciste el cambio')
  })

  it('«Deshacer» does not undo what someone else did after', async () => {
    const edit = vi
      .fn()
      .mockResolvedValueOnce({ result: {}, version: 41, records: [] })
      .mockRejectedValueOnce(new PanelError('conflict', 'Otra persona guardó antes.', 409))
    const e = await open(async () => inventoryAnswerOf(), { edit })
    await e
      .props()
      .actions.edit('inventory.ingredient', {}, 'Archivaste Sal', [
        { operation: 'inventory.ingredient', data: {} },
      ])
    const undo = notify.mock.lastCall?.[1] as () => void
    undo()
    await e.m.flush()
    expect(notify.error).toHaveBeenLastCalledWith('No se deshizo: después hubo otro cambio')
  })

  it('turned on from here, the focus goes to the tabs; on arriving, it does not', async () => {
    let enabled = false
    const e = await open(async () => inventoryAnswerOf({ enabled }))
    const focused = () => (e.props() as unknown as { focused: boolean }).focused
    expect(focused()).toBe(false)
    enabled = true
    await e.props().actions.edit('inventory.activation', { enabled: true }, 'Activaste')
    await e.m.flush()
    expect([e.props().model.enabled, focused()]).toEqual([true, true])
  })

  it('an older answer that arrives last is ignored', async () => {
    const answers: ((a: InventoryAnswer) => void)[] = []
    const e = await open(() => new Promise((r) => answers.push(r)))
    answers[0]?.(inventoryAnswerOf({ version: 40 }))
    await e.m.flush()
    void e.props().actions.edit('inventory.warehouse', {}, 'uno')
    void e.props().actions.edit('inventory.warehouse', {}, 'dos')
    await e.m.flush()
    answers[2]?.(inventoryAnswerOf({ version: 42 }))
    await e.m.flush()
    answers[1]?.(inventoryAnswerOf({ version: 41 }))
    await e.m.flush()
    expect(e.props().model.version).toBe(42)
  })
})

describe('what the lists say', () => {
  type El = { type: (props: object) => unknown; props: { [k: string]: unknown } }
  /** The section of a tab, rendered. */
  async function section(tab: string, answer: InventoryAnswer, offline = false) {
    let up = true
    const e = await open(async () => {
      if (!up) throw new PanelError('offline', 'Sin conexión a internet.')
      return answer
    })
    if (offline) {
      up = false
      const status = [...walk(e.m.tree)].find((x) => x.type === DataStatus)
      if (!status) throw new Error('no status')
      await e.m.act(() => (status.props.onRetry as () => void)())
      await e.m.flush()
    }
    const inner = (tree: unknown) =>
      [...walk(tree)].find((x) => typeof x.type === 'function' && 'actions' in x.props) as
        | El
        | undefined
    const tabs = inner(e.m.tree)
    if (!tabs) throw new Error('no tabs')
    const t = mount(() => tabs.type(tabs.props))
    const bar = [...walk(t.tree)].find((x) => 'onSelect' in x.props)
    if (!bar) throw new Error('no bar')
    await t.act(() => (bar.props.onSelect as (k: string) => void)(tab))
    const list = inner(t.tree)
    if (!list) throw new Error('no section')
    return mount(() => list.type(list.props)).tree
  }
  const filters = (tree: unknown) =>
    [...walk(tree)].flatMap((e) =>
      'options' in e.props ? (e.props.options as { name: string }[]).map((o) => o.name) : [],
    )
  const archivedAnswer = () => {
    const a = inventoryAnswerOf()
    const off = new Set([ID.salt, ID.sauce, ID.pizza])
    return {
      ...a,
      records: a.records.map((r) =>
        off.has(r.id) ? { ...r, content: { ...r.content, active: 0 } } : r,
      ),
    }
  }

  it('how many are archived', async () => {
    expect(filters(await section('ingredients', archivedAnswer()))).toContain('Archivados (1)')
    // The sauce, and the pizza that left the menu with its recipe.
    expect(filters(await section('recipes', archivedAnswer()))).toContain('Archivados (2)')
  })

  it('why its buttons are off without internet, next to them', async () => {
    const needs = async (offline: boolean) => {
      const a = inventoryAnswerOf()
      const cellar = { ...(a.records[0] as (typeof a.records)[number]), id: ID.station }
      const tree = await section('warehouses', { ...a, records: [...a.records, cellar] }, offline)
      expect(textOf(tree)).not.toContain('costo promedio')
      return [...walk(tree)].flatMap((e) =>
        typeof e.type === 'function' && 'shown' in e.props ? [textOf((e as El).type(e.props))] : [],
      )
    }
    const text = 'Disponible cuando vuelva el internet.'
    // The stations' warehouses and turning it off.
    expect(await needs(true)).toEqual([text, text])
    expect(await needs(false)).toEqual(['', ''])
  })

  it('while it opens, it says if it is taking long', async () => {
    const e = await open(() => new Promise(() => {}))
    expect((e.m.tree as El).type).toBe(FirstAnswer)
    expect((e.m.tree as El).props).toMatchObject({ reading: 'Leyendo el inventario…' })
  })
})

describe('useDraft', () => {
  type Line = { id: string; quantity: string }
  type Draft = { id: string; yield: string; items: Line[] }
  const saved: Draft = {
    id: ID.pizzaRecipe,
    yield: '1',
    items: [{ id: ID.flour, quantity: '250' }],
  }

  it('keeps what this person changed over what another one saved', async () => {
    let now: Draft | null = saved
    let draft = null as ReturnType<typeof useDraft<Draft>> | null
    const m = mount(() => {
      draft = useDraft<Draft>(saved, now)
      return null
    })
    expect(draft?.noChanges).toBe(true)
    await m.act(() => draft?.patch({ items: [...saved.items, { id: ID.salt, quantity: '5' }] }))
    now = { ...saved, yield: '2', items: [{ id: ID.flour, quantity: '300' }] }
    await m.act(() => {})
    expect(draft?.draft).toEqual({
      id: ID.pizzaRecipe,
      yield: '2',
      items: [
        { id: ID.flour, quantity: '300' },
        { id: ID.salt, quantity: '5' },
      ],
    })
    expect(draft?.noChanges).toBe(false)
  })

  it('a line the other person took out goes; one changed here stays, and it is said', async () => {
    const both: Draft = { ...saved, items: [...saved.items, { id: ID.salt, quantity: '5' }] }
    const taken: Draft = { ...both, items: [] }
    const run = async (mine: Draft | null) => {
      let now = both
      let draft = null as ReturnType<typeof useDraft<Draft>> | null
      const m = mount(() => {
        draft = useDraft<Draft>(both, now)
        return null
      })
      if (mine) await m.act(() => draft?.patch(mine))
      now = taken
      await m.act(() => {})
      return draft
    }
    const untouched = await run(null)
    expect([untouched?.draft.items, untouched?.changed]).toEqual([[], false])
    const touched = await run({
      ...both,
      items: [{ id: ID.flour, quantity: '300' }, both.items[1] as Line],
    })
    expect(touched?.draft.items).toEqual([{ id: ID.flour, quantity: '300' }])
    expect([touched?.changed, touched?.noChanges]).toEqual([true, false])
  })

  it('what was saved from here is not somebody else’s change', async () => {
    let now = saved
    let draft = null as ReturnType<typeof useDraft<Draft>> | null
    const m = mount(() => {
      draft = useDraft<Draft>(saved, now)
      return null
    })
    await m.act(() => draft?.patch({ yield: '2' }))
    now = { ...saved, yield: '2' }
    await m.act(() => draft?.accept())
    expect([draft?.draft, draft?.noChanges, draft?.changed]).toEqual([now, true, false])
  })

  it('a new recipe joins the one another person just made for the same dish', async () => {
    const mine: Draft = { id: 'mine', yield: '1', items: [] }
    let now: Draft | null = null
    let draft = null as ReturnType<typeof useDraft<Draft>> | null
    const m = mount(() => {
      draft = useDraft<Draft>(mine, now)
      return null
    })
    await m.act(() => draft?.patch({ items: [{ id: ID.salt, quantity: '5' }] }))
    now = saved
    await m.act(() => {})
    // Its id is the saved one: saving again changes that recipe, it does not make a second one.
    expect(draft?.draft.id).toBe(ID.pizzaRecipe)
    expect(draft?.draft.items.map((x) => x.id)).toEqual([ID.salt, ID.flour])
  })
})

describe('a warehouse open while someone else changes it', () => {
  it('takes what they saved and says so over what was typed', async () => {
    let now = { id: ID.warehouse, name: 'Bodega', active: true }
    const edit = vi.fn(async () => null)
    const actions: Actions = { edit, move: vi.fn(), refresh: vi.fn(), lock: null }
    const m = mount(() =>
      WarehouseSheet({
        warehouse: now,
        stations: [{ id: 'grill' }],
        only: false,
        actions,
        onClose: () => {},
      }),
    )
    const save = () =>
      (
        m.tree as { props: { footer: { props: { onSave: () => Promise<void> } } } }
      ).props.footer.props.onSave()
    await m.act(() => press(m.tree, 'Archivar esta bodega'))
    now = { ...now, name: 'Bodega fría' }
    await m.act(() => {})
    const notice = [...walk(m.tree)].find((e) => 'shown' in e.props)
    expect(notice?.props.shown).toBe(true)
    await save()
    // Their name stays, and «Deshacer» gives its stations back.
    expect(edit).toHaveBeenCalledWith(
      'inventory.warehouse',
      { id: ID.warehouse, name: 'Bodega fría', active: false },
      'Archivaste Bodega fría',
      [
        { operation: 'inventory.warehouse', data: now },
        {
          operation: 'inventory.station_warehouse',
          data: { station_id: 'grill', warehouse_id: ID.warehouse },
        },
      ],
    )
  })
})
