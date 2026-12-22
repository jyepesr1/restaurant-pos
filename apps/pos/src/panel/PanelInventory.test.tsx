import { beforeEach, describe, expect, it, vi } from 'vitest'
import { byText, hooks, mount, textOf, walk } from '../floor/hook-runtime'
import { type InventoryAnswer, PanelError } from './api'
import { INVENTORY_IDS as ID, inventoryAnswerOf } from './testing-inventory'

// «Inventario» (tasks 2.1 and 2.2): reading, saving with the version on screen and what happens
// when someone else saved first. Runs on the tiny hook runtime (no DOM).

const notify = vi.fn()
vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'inventory',
}))
vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))
vi.mock('../ui/toasts', () => ({ useNotify: () => notify }))

const { PanelInventory, Activation } = await import('./PanelInventory')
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
    expect(notify).toHaveBeenCalledWith('Guardaste')
    await e.m.flush()
    await e.props().actions.edit('inventory.warehouse', { id: 'x' }, 'Guardaste')
    expect(e.api.edit).toHaveBeenLastCalledWith('inventory.warehouse', { id: 'x' }, 41)
  })

  it('someone saved first: it brings what they saved, and nothing says it was saved', async () => {
    const conflict = new PanelError('conflict', 'Esto cambió, revisa antes de guardar', 409)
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
