import { newId } from '@pos/core'
import type { ApiEnv } from '../api'
import type { HistoryKind, InventoryView, MovementView, StockBalance } from '../inventory'
import type { StoredRecord } from '../records'
import { panelRequest } from './panel'
import { copyIds, copyOf, putCopy } from './records'
import { person, publish, signInAs } from './session'
import type { TestHub, World } from './world'

// The inventory from the panel, in the tests: a restaurant with its data in the cloud, its
// administrator signed in (their hub, from before phase 2, does not report `manage_inventory`) and
// what the screen asks for.

export const KG = 1_000_000

export async function inventoryWorld(
  m: World,
  o: { on?: boolean; hub?: TestHub; environment?: Partial<ApiEnv> } = {},
) {
  const hub = o.hub ?? (await m.newHub())
  const ids = copyIds(hub.restaurantId, hub.hub.locationId)
  await putCopy(m, hub, copyOf(ids))
  const ana = {
    ...person(['remote_access', 'manage_users', 'edit_catalog'], 'Ana Admin'),
    user_id: ids.admin,
  }
  await publish(m, hub, [ana])
  const cookie = await signInAs(m, hub, ana)
  const panel = panelOf(m, cookie, o.environment)
  if (o.on !== false) await panel.edit('inventory.activation', { enabled: true })
  return { hub, ids, cookie, ana, ...panel }
}

export function panelOf(m: World, cookie: string, environment: Partial<ApiEnv> = {}) {
  const send = (method: string, route: string, body?: unknown) =>
    panelRequest(m, method, route, { cookie, ...(body ? { body } : {}) }, environment)
  const read = async (): Promise<InventoryView> => {
    const r = await send('GET', '/v1/panel/inventory')
    if (r.status !== 200) throw new Error(`inventory refused: ${r.status} ${await r.text()}`)
    return r.json() as Promise<InventoryView>
  }
  const tryEdit = async (operation: string, data: unknown, after?: number) => {
    const r = await send('POST', '/v1/panel/edits', {
      operation,
      data,
      ...(after === undefined ? {} : { after }),
    })
    return {
      status: r.status,
      body: (await r.json()) as {
        result: { id: string }
        version: number
        records: StoredRecord[]
        error?: string
        message?: string
      },
    }
  }
  const edit = async (operation: string, data: unknown, after?: number) => {
    const r = await tryEdit(operation, data, after)
    if (r.status !== 200) throw new Error(`${operation} refused: ${JSON.stringify(r)}`)
    return r.body
  }
  /** `stuck`: how many orders that cannot be taken the screen told about. */
  const tryMove = async (movement: object, after: number | null = null, stuck?: number) => {
    const r = await send('POST', '/v1/panel/inventory/movements', { movement, after, stuck })
    return {
      status: r.status,
      body: (await r.json()) as {
        balance: StockBalance
        repeated: boolean
        error?: string
        message?: string
      },
    }
  }
  const move = async (movement: object, after: number | null = null, stuck?: number) => {
    const r = await tryMove(movement, after, stuck)
    if (r.status !== 200) throw new Error(`movement refused: ${JSON.stringify(r)}`)
    return r.body
  }
  const history = async (ingredient: string, before?: number, id?: string, kind?: HistoryKind) => {
    const r = await send(
      'GET',
      `/v1/panel/inventory/movements?ingredient=${ingredient}${before ? `&before=${before}` : ''}${id ? `&id=${id}` : ''}${kind ? `&kind=${kind}` : ''}`,
    )
    return (await r.json()) as { movements: MovementView[]; more: boolean }
  }
  return { send, read, tryEdit, edit, tryMove, move, history }
}

export const ingredientData = (name: string, extra: object = {}) => ({
  id: newId(),
  name,
  unit: 'g',
  purchase_unit: 'Kilo',
  purchase_factor: KG,
  minimum_stock: 0,
  active: true,
  ...extra,
})

export const recipeData = (
  product: string,
  ingredients: readonly string[],
  extra: object = {},
) => ({
  id: newId(),
  target: 'product',
  target_id: product,
  name: null,
  unit: null,
  yield: 1000,
  items: ingredients.map((id) => ({
    type: 'ingredient',
    id,
    unit: 'g',
    quantity: 250_000,
    waste: 0,
  })),
  active: true,
  ...extra,
})

export const initial = (
  warehouse: string,
  ingredient: string,
  quantity: number,
  pesos: number | null,
) => ({
  type: 'initial',
  id: newId(),
  warehouse_id: warehouse,
  ingredient_id: ingredient,
  unit: 'g',
  quantity,
  cost: pesos === null ? null : { pesos, factor: KG },
})
export const adjustment = (warehouse: string, ingredient: string, quantity: number) => ({
  type: 'adjustment',
  id: newId(),
  warehouse_id: warehouse,
  ingredient_id: ingredient,
  unit: 'g',
  quantity,
  reason: 'Conteo de prueba',
})
/** What someone counted, with what the screen said there was. */
export const counting = (
  warehouse: string,
  ingredient: string,
  quantity: number,
  seen: number,
) => ({
  type: 'count',
  id: newId(),
  warehouse_id: warehouse,
  ingredient_id: ingredient,
  unit: 'g',
  quantity,
  seen,
})
