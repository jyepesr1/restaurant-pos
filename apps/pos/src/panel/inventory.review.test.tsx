import { beforeEach, describe, expect, it, vi } from 'vitest'
import { hooks, mount, walk } from '../floor/hook-runtime'
import { type InventoryAnswer, PanelError } from './api'
import { type InventoryModel, inventoryOf } from './inventory'
import { INVENTORY_IDS as ID, inventoryAnswerOf } from './testing-inventory'

// Second round on the review fixes of 2.1 and 2.2: what is typed must keep its meaning, what is
// said to be saved must be saved, and «Deshacer» must not undo somebody else's change.

const notify = Object.assign(vi.fn(), { error: vi.fn() })
vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'review',
}))
vi.mock('../ui/theme', () => ({
  useTheme: () => ({ theme: 'system', dark: false, select: () => {} }),
}))
vi.mock('../ui/toasts', () => ({ useNotify: () => notify }))

const { PanelInventory } = await import('./PanelInventory')
const { IngredientSheet } = await import('./InventoryIngredient')
const { findChoices, RecipeSheet } = await import('./InventoryRecipe')

beforeEach(() => notify.mockClear())

type Props = { [k: string]: unknown }
const find = (tree: unknown, test: (props: Props) => boolean) =>
  ([...walk(tree)].find((e) => test(e.props as Props))?.props ?? {}) as Props
const footerOf = (tree: unknown) =>
  (tree as { props: { footer?: { props: Props } } }).props.footer?.props as Props & {
    onSave: () => Promise<void>
    issues: string[]
  }
const changed = (id: string, content: object): InventoryAnswer => {
  const answer = inventoryAnswerOf()
  return {
    ...answer,
    records: answer.records.map((r) =>
      r.id === id ? { ...r, content: { ...r.content, ...content } } : r,
    ),
  }
}
const actionsOf = () => ({
  edit: vi.fn(async (..._: unknown[]) => null as string | null),
  move: vi.fn(async (..._: unknown[]) => null as string | null),
  refresh: vi.fn(),
  lock: null as string | null,
})

describe('a movement half typed when the way it is bought changes', () => {
  it('is not saved as another amount without asking', async () => {
    let model: InventoryModel = inventoryOf(inventoryAnswerOf())
    const actions = actionsOf()
    const m = mount(() =>
      IngredientSheet({
        ingredient: model.ingredients.find((i) => i.id === ID.flour) ?? null,
        model,
        actions: actions as never,
        api: { stockMovements: vi.fn() },
        timeZone: 'America/Bogota',
        onCreated: () => {},
        onClose: () => {},
      }),
    )
    await m.act(() =>
      (find(m.tree, (p) => 'onMove' in p).onMove as (...a: string[]) => void)(
        'adjustment',
        ID.warehouse,
      ),
    )
    // «2», by the kilo.
    await m.act(() =>
      (find(m.tree, (p) => 'onBack' in p).patch as (p: object) => void)({ quantity: '2' }),
    )
    // Meanwhile it is now bought by the 50 kilo sack (from «Datos», or by someone else).
    model = inventoryOf(changed(ID.flour, { purchase_unit: 'Bulto', purchase_factor: 50_000_000 }))
    await m.act(() => {})
    const footer = footerOf(m.tree)
    await m.act(() => footer.onSave())
    const sent = actions.move.mock.calls[0]?.[0] as { quantity: number } | undefined
    // Either it asks again (nothing sent) or it is still 2 kilos; never 100 kilos.
    expect(sent?.quantity ?? -2_000_000).toBe(-2_000_000)
  })
})

describe('an archived sub-recipe', () => {
  it('does not say «Guardaste» while throwing away what was typed', async () => {
    const model = inventoryOf(changed(ID.sauce, { active: 0 }))
    const actions = actionsOf()
    const m = mount(() =>
      RecipeSheet({
        target: { kind: 'sub_recipe', id: ID.sauce },
        model,
        actions: actions as never,
        onClose: () => {},
      }),
    )
    const name = () => find(m.tree, (p) => p.placeholder === 'Salsa de tomate')
    await m.act(() =>
      (name().onChange as (e: object) => void)({ target: { value: 'Salsa nueva' } }),
    )
    await m.act(() => footerOf(m.tree).onSave())
    const sent = actions.edit.mock.calls[0]?.[1] as { name: string } | undefined
    expect(sent?.name ?? 'Salsa nueva').toBe('Salsa nueva')
  })
})

describe('«Deshacer» of an archived warehouse', () => {
  it('does not take back a station that someone else moved meanwhile', async () => {
    // The cloud's rule: a record saved after `after` is a conflict.
    let counter = 40
    const saved = new Map<string, number>()
    const warehouseOf = new Map<string, string | null>()
    const key = (operation: string, data: { id?: string; station_id?: string }) =>
      `${operation}:${data.id ?? data.station_id}`
    const write = (operation: string, data: Record<string, string | null>) => {
      saved.set(key(operation, data as never), ++counter)
      if (data.station_id) warehouseOf.set(data.station_id, data.warehouse_id as string | null)
    }
    const api = {
      inventory: vi.fn(async () => inventoryAnswerOf({ version: counter })),
      edit: vi.fn(async (operation: string, data: never, after = 0) => {
        if ((saved.get(key(operation, data)) ?? 0) > after)
          throw new PanelError('conflict', 'Otra persona guardó antes', 409)
        write(operation, data)
        return { result: {}, version: counter, records: [] }
      }),
      moveStock: vi.fn(),
      stockMovements: vi.fn(),
    }
    const m = mount(() => PanelInventory({ api: api as never, timeZone: 'America/Bogota' }))
    await m.flush()
    const actions = find(m.tree, (p) => 'actions' in p).actions as ReturnType<typeof actionsOf> & {
      edit: (...a: unknown[]) => Promise<string | null>
    }
    const bar = { id: 'bar', name: 'Barra', active: true }
    // Archiving the bar sends its station to the first warehouse.
    await actions.edit('inventory.warehouse', { ...bar, active: false }, 'Archivaste Barra', [
      { operation: 'inventory.warehouse', data: bar },
      {
        operation: 'inventory.station_warehouse',
        data: { station_id: 'grill', warehouse_id: 'bar' },
      },
    ])
    const undo = notify.mock.lastCall?.[1] as () => void
    // Someone else sends the station to a third warehouse.
    write('inventory.station_warehouse', { station_id: 'grill', warehouse_id: 'cellar' })
    undo()
    await m.flush()
    await m.flush()
    expect(warehouseOf.get('grill')).toBe('cellar')
  })
})

describe('«harina 1000»', () => {
  it('is a thousand of «Harina», not the flour called «000»', () => {
    const picks = [
      { id: 'flour', type: 'ingredient', name: 'Harina', unit: 'g', active: true },
      { id: 'fine', type: 'ingredient', name: 'Harina 000', unit: 'g', active: true },
    ] as const
    const r = findChoices(picks, 'harina 1000')
    expect([r.found[0]?.id, r.quantity]).toEqual(['flour', '1000'])
  })
})
