import { newId, pesosPerUnit, quantityText, type StockMovementData } from '@pos/core'
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Field, Row, SaveFooter, usePanel } from '../floor/editor-parts'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { pesos } from '../ui/format'
import { Label } from '../ui/Label'
import { Group, Option } from '../ui/Options'
import { ScrollRow } from '../ui/ScrollRow'
import { SidePanel } from '../ui/SidePanel'
import { search } from '../ui/search'
import { TabPanel, Tabs } from '../ui/Tabs'
import { useNotify } from '../ui/toasts'
import { type InventoryAnswer, type PanelApi, PanelError } from './api'
import { IngredientSheet } from './InventoryIngredient'
import { RecipeSheet, type RecipeTargetView } from './InventoryRecipe'
import {
  type DishView,
  type IngredientView,
  type InventoryModel,
  inventoryOf,
  percentText,
  type WarehouseView,
} from './inventory'

// «Inventario» in the owner's panel (tasks 2.1 and 2.2, ADR-022): what the restaurant buys and
// what there is of it, what each dish takes, costs and leaves, and where it is kept. All of it
// lives in the cloud; the register PC does not know about it.

type Tab = 'ingredients' | 'recipes' | 'warehouses'

export type InventoryApi = Pick<PanelApi, 'inventory' | 'edit' | 'stockMovements' | 'moveStock'>

/** What the sheets do; each one returns why it was not saved, or null. */
export interface InventoryActions {
  edit: (operation: string, data: object, done: string) => Promise<string | null>
  move: (movement: StockMovementData, after: number | null, done: string) => Promise<string | null>
}

export function PanelInventory({
  api,
  timeZone,
  onForbidden,
}: {
  api: InventoryApi
  timeZone: string
  /** A 403: the panel reads the session's permissions again. */
  onForbidden?: () => void
}) {
  const notify = useNotify()
  const [answer, setAnswer] = useState<InventoryAnswer | null>(null)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef(0)
  const forbidden = useRef(onForbidden)
  forbidden.current = onForbidden

  const failed = useCallback((e: unknown, otherwise: string) => {
    if (e instanceof PanelError && e.kind === 'forbidden') forbidden.current?.()
    return e instanceof Error ? e.message : otherwise
  }, [])
  const load = useCallback(async () => {
    const mine = ++latest.current
    try {
      const fresh = await api.inventory()
      // An older answer that arrives last is ignored.
      if (mine !== latest.current) return
      setAnswer(fresh)
      setError(null)
    } catch (e) {
      if (mine === latest.current) setError(failed(e, 'No se pudo leer el inventario.'))
    }
  }, [api, failed])
  useEffect(() => {
    void load()
  }, [load])

  const model = useMemo(() => answer && inventoryOf(answer), [answer])
  const run = async (send: () => Promise<unknown>, done: string) => {
    try {
      await send()
    } catch (e) {
      // Someone saved first: what they saved comes in, to look at it before saving again.
      if (e instanceof PanelError && e.kind === 'conflict') await load()
      return failed(e, 'No se pudo guardar.')
    }
    await load()
    notify(done)
    return null
  }
  const actions: InventoryActions = {
    edit: (operation, data, done) => run(() => api.edit(operation, data, answer?.version), done),
    move: (movement, after, done) => run(() => api.moveStock(movement, after), done),
  }

  const problem = error && (
    <div className="flex flex-wrap items-center gap-3" role="alert">
      <span className="text-alert-text">{error}</span>
      <Button onClick={() => void load()}>Intentar de nuevo</Button>
    </div>
  )
  if (!model) return problem || <p className="text-muted">Leyendo el inventario…</p>
  return (
    <>
      {problem}
      {model.enabled ? (
        <InventoryTabs model={model} actions={actions} api={api} timeZone={timeZone} />
      ) : (
        <Activation model={model} actions={actions} />
      )}
    </>
  )
}

/** The inventory starts off: what it does, before turning it on. */
export function Activation({
  model,
  actions,
}: {
  model: InventoryModel
  actions: InventoryActions
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const before = model.ingredients.length > 0
  return (
    <section className="flex flex-col gap-4 rounded-2xl border border-divider bg-surface p-5">
      <h2 className="text-lg font-semibold">El inventario está apagado</h2>
      <p>
        Con el inventario sabes cuánto tienes de cada insumo, cuánto cuesta cada plato y cuánto te
        deja.
      </p>
      <ol className="list-decimal space-y-1 pl-6">
        <li>Creas los insumos que compras: harina, queso, vino…</li>
        <li>Escribes cuánto hay de cada uno y cuánto cuesta.</li>
        <li>Armas la receta de cada plato.</li>
      </ol>
      <p className="text-muted">
        {before
          ? 'Lo que ya habías registrado sigue guardado.'
          : 'Por ahora las ventas no descuentan insumos: las existencias cambian con lo que registras.'}
      </p>
      {error && (
        <p role="alert" className="text-alert-text">
          {error}
        </p>
      )}
      <Button
        variant="main"
        large
        className="self-start"
        disabled={saving}
        onClick={async () => {
          setSaving(true)
          setError(
            await actions.edit(
              'inventory.activation',
              { enabled: true },
              'Activaste el inventario',
            ),
          )
          setSaving(false)
        }}
      >
        {saving ? 'Activando…' : 'Activar el inventario'}
      </Button>
    </section>
  )
}

function InventoryTabs({
  model,
  actions,
  api,
  timeZone,
}: {
  model: InventoryModel
  actions: InventoryActions
  api: InventoryApi
  timeZone: string
}) {
  const [tab, setTab] = useState<Tab>('ingredients')
  const idTabs = useId()
  return (
    <div>
      <Tabs
        label="Qué ver del inventario"
        idBase={idTabs}
        selected={tab}
        onSelect={setTab}
        className="mb-4 flex flex-wrap gap-2"
        tabs={[
          { key: 'ingredients', name: 'Insumos' },
          { key: 'recipes', name: 'Recetas' },
          { key: 'warehouses', name: 'Bodegas' },
        ]}
      />
      <TabPanel idBase={idTabs} selected={tab}>
        {tab === 'ingredients' ? (
          <Ingredients model={model} actions={actions} api={api} timeZone={timeZone} />
        ) : tab === 'recipes' ? (
          <Recipes model={model} actions={actions} />
        ) : (
          <Warehouses model={model} actions={actions} />
        )}
      </TabPanel>
    </div>
  )
}

/** The search box of a list, with its button to add. */
function Finder({
  label,
  value,
  onChange,
  children,
}: {
  label: string
  value: string
  onChange: (text: string) => void
  children?: ReactNode
}) {
  return (
    <div className="mb-3 flex flex-wrap gap-2">
      <label className="min-w-48 flex-1">
        <span className="sr-only">{label}</span>
        <input
          type="search"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={label}
          className={fieldClass}
        />
      </label>
      {children}
    </div>
  )
}

/** The filters of a list, in a row that scrolls on the phone. */
function Filters<T extends string>({
  label,
  options,
  selected,
  onSelect,
}: {
  label: string
  options: readonly { key: T; name: string }[]
  selected: T
  onSelect: (key: T) => void
}) {
  return (
    <ScrollRow className="-mx-3 mb-3">
      <Group label={label} className="flex w-max gap-2">
        {options.map((o) => (
          <Option key={o.key} selected={o.key === selected} onChoose={() => onSelect(o.key)}>
            {o.name}
          </Option>
        ))}
      </Group>
    </ScrollRow>
  )
}

const listClass = 'rounded-2xl border border-border bg-surface'

function Empty({ children }: { children: ReactNode }) {
  return <li className="p-6 text-center text-muted">{children}</li>
}

// ── Ingredients ────────────────────────────────────────────────────────────────────────────────

type IngredientFilter = 'all' | 'low' | 'no_cost' | 'archived'

/** «$ 3.200 por Kilo», or that nobody has said it. */
export const costText = (i: Pick<IngredientView, 'cost' | 'factor' | 'purchaseUnit'>) =>
  i.cost ? `${pesos(pesosPerUnit(i.cost, i.factor))} por ${i.purchaseUnit}` : 'Sin costo'

function Ingredients({
  model,
  actions,
  api,
  timeZone,
}: {
  model: InventoryModel
  actions: InventoryActions
  api: InventoryApi
  timeZone: string
}) {
  const [text, setText] = useState('')
  const [filter, setFilter] = useState<IngredientFilter>('all')
  const [open, setOpen] = useState<string | 'new' | null>(null)
  const active = model.ingredients.filter((i) => i.active)
  const low = active.filter((i) => i.low)
  const noCost = active.filter((i) => !i.cost)
  const archived = model.ingredients.filter((i) => !i.active)
  const shown = text.trim()
    ? search(model.ingredients, text, (i) => i.name)
    : { all: active, low, no_cost: noCost, archived }[filter]
  const opened = model.ingredients.find((i) => i.id === open) ?? null
  return (
    <section aria-label="Insumos">
      <Finder label="Buscar un insumo" value={text} onChange={setText}>
        <Button variant="main" icon="more" onClick={() => setOpen('new')}>
          Nuevo insumo
        </Button>
      </Finder>
      {!text.trim() && (
        <Filters
          label="Qué insumos ver"
          selected={filter}
          onSelect={setFilter}
          options={[
            { key: 'all', name: 'Todos' },
            { key: 'low', name: `Bajo el mínimo (${low.length})` },
            { key: 'no_cost', name: `Sin costo (${noCost.length})` },
            { key: 'archived', name: 'Archivados' },
          ]}
        />
      )}
      <ul className={listClass}>
        {shown.length === 0 && (
          <Empty>
            {active.length === 0 && filter === 'all' && !text.trim()
              ? 'Todavía no hay insumos. Empieza por los que más usas.'
              : 'No hay insumos aquí.'}
          </Empty>
        )}
        {shown.map((i) => (
          <Row
            key={i.id}
            title={i.name}
            detail={costText(i)}
            trailing={i.moved ? quantityText(i.quantity, i.unit) : 'Sin registrar'}
            mark={
              i.low && (
                <Label tone="warning" icon="warning">
                  Bajo el mínimo
                </Label>
              )
            }
            archived={!i.active}
            onTap={() => setOpen(i.id)}
          />
        ))}
      </ul>
      {(open === 'new' || opened) && (
        <IngredientSheet
          // The new one becomes itself once saved: its sheet opens on its stock.
          key={open}
          ingredient={opened}
          model={model}
          actions={actions}
          api={api}
          timeZone={timeZone}
          onCreated={setOpen}
          onClose={() => setOpen(null)}
        />
      )}
    </section>
  )
}

// ── Recipes ────────────────────────────────────────────────────────────────────────────────────

type RecipeFilter = 'dishes' | 'missing' | 'options' | 'sub_recipes'

/** What a dish costs and leaves, in one line. */
export function dishDetail(d: DishView): string {
  if (!d.cost) {
    if (d.target === 'modifier') return `${d.section} · Sin receta: no cambia insumos`
    // «Sin receta» already goes in its label.
    return d.sold ? pesos(d.price) : 'Una receta para todos los tamaños (opcional)'
  }
  const parts = [d.target === 'modifier' ? d.section : '', d.inherited ? 'Receta del producto' : '']
  if (d.cost.pesos === null) parts.push('Faltan costos de sus insumos')
  else {
    parts.push(`Cuesta ${pesos(d.cost.pesos)}`)
    if (d.margin) parts.push(`deja ${pesos(d.margin.margin)}`)
  }
  return parts.filter(Boolean).join(' · ')
}

/** The label of a dish that needs a look: without recipe, without cost or selling at a loss. */
function dishMark(d: DishView) {
  if (d.sold && !d.cost) return <Label tone="neutral">Sin receta</Label>
  if (d.margin && d.margin.margin < 0)
    return (
      <Label tone="warning" icon="warning">
        Da pérdida
      </Label>
    )
  return null
}

function Recipes({ model, actions }: { model: InventoryModel; actions: InventoryActions }) {
  const [text, setText] = useState('')
  const [filter, setFilter] = useState<RecipeFilter>('dishes')
  const [open, setOpen] = useState<RecipeTargetView | null>(null)
  const missing = model.dishes.filter((d) => d.sold && !d.cost)
  const searching = text.trim() !== ''
  const dishes = searching
    ? search([...model.dishes, ...model.options], text, (d) => `${d.name} ${d.section}`)
    : { dishes: model.dishes, missing, options: model.options, sub_recipes: [] }[filter]
  const subs = searching
    ? search(model.subRecipes, text, (s) => s.name)
    : filter === 'sub_recipes'
      ? model.subRecipes
      : []
  const showsSubs = filter === 'sub_recipes' && !searching
  let section = ''
  return (
    <section aria-label="Recetas">
      <Finder label="Buscar un plato o una sub-receta" value={text} onChange={setText}>
        {showsSubs && (
          <Button
            variant="main"
            icon="more"
            onClick={() => setOpen({ kind: 'sub_recipe', id: null })}
          >
            Nueva sub-receta
          </Button>
        )}
      </Finder>
      {!searching && (
        <Filters
          label="Qué recetas ver"
          selected={filter}
          onSelect={setFilter}
          options={[
            { key: 'dishes', name: 'Platos y bebidas' },
            { key: 'missing', name: `Sin receta (${missing.length})` },
            { key: 'sub_recipes', name: 'Sub-recetas' },
            { key: 'options', name: 'Opciones' },
          ]}
        />
      )}
      {showsSubs && (
        <p className="mb-3 text-muted">
          Lo que preparas aparte y usas en varios platos: salsa, masa, almíbar.
        </p>
      )}
      <ul className={listClass}>
        {dishes.length === 0 && subs.length === 0 && (
          <Empty>
            {searching
              ? 'No hay nada con ese nombre.'
              : filter === 'missing'
                ? 'Todo lo que vendes tiene receta.'
                : filter === 'sub_recipes'
                  ? 'Todavía no hay sub-recetas.'
                  : 'No hay nada en la carta.'}
          </Empty>
        )}
        {subs.map((s) => (
          <Row
            key={s.id}
            title={s.name}
            detail={`Sub-receta · rinde ${quantityText(s.recipe.yield, s.unit)}`}
            trailing={s.cost.pesos === null ? 'Faltan costos' : pesos(s.cost.pesos)}
            archived={!s.active}
            onTap={() => setOpen({ kind: 'sub_recipe', id: s.id })}
          />
        ))}
        {dishes.flatMap((d) => {
          // The category goes once, over its dishes.
          const starts = !searching && filter !== 'options' && d.section !== section
          section = d.section
          return [
            starts && (
              <li
                key={`${d.id}-section`}
                className="border-b border-border bg-surface-2 px-3 py-2 text-sm font-semibold first:rounded-t-2xl"
              >
                {d.section}
              </li>
            ),
            <Row
              key={d.id}
              title={d.name}
              detail={dishDetail(d)}
              trailing={
                d.margin?.costPercent == null ? undefined : percentText(d.margin.costPercent)
              }
              mark={dishMark(d)}
              archived={false}
              onTap={() => setOpen({ kind: 'dish', id: d.id })}
            />,
          ]
        })}
      </ul>
      {!searching && filter === 'dishes' && (
        <p className="mt-3 text-sm text-muted">
          El porcentaje es cuánto del precio sin impuesto se va en insumos.
        </p>
      )}
      {open && (
        <RecipeSheet
          key={open.id ?? 'new'}
          target={open}
          model={model}
          actions={actions}
          onClose={() => setOpen(null)}
        />
      )}
    </section>
  )
}

// ── Warehouses ─────────────────────────────────────────────────────────────────────────────────

function Warehouses({ model, actions }: { model: InventoryModel; actions: InventoryActions }) {
  const [open, setOpen] = useState<WarehouseView | 'new' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const active = model.warehouses.filter((w) => w.active)
  const first = active[0]
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="warehouses-title">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 id="warehouses-title" className="text-lg font-semibold">
            Bodegas de esta sede
          </h2>
          <Button variant="main" icon="more" onClick={() => setOpen('new')}>
            Nueva bodega
          </Button>
        </div>
        <ul className={listClass}>
          {model.warehouses.map((w) => (
            <Row
              key={w.id}
              title={w.name}
              detail={w.id === first?.id ? 'La usan las estaciones sin otra bodega' : undefined}
              trailing={w.active ? pesos(warehouseValue(model, w.id)) : undefined}
              archived={!w.active}
              onTap={() => setOpen(w)}
            />
          ))}
        </ul>
        <p className="mt-2 text-sm text-muted">
          El valor es lo que hay en la bodega a su costo promedio.
        </p>
      </section>

      {active.length > 1 && (
        <section aria-labelledby="stations-title">
          <h2 id="stations-title" className="text-lg font-semibold">
            De qué bodega saca cada estación
          </h2>
          <p className="mb-3 text-muted">
            Cada plato gastará insumos de la bodega de la estación que lo prepara.
          </p>
          {error && (
            <p role="alert" className="mb-3 text-alert-text">
              {error}
            </p>
          )}
          <div className="grid gap-x-4 sm:grid-cols-2">
            {model.stations.map((s) => (
              <Field key={s.id} label={s.name}>
                <select
                  className={fieldClass}
                  value={s.warehouseId ?? ''}
                  onChange={async (e) =>
                    setError(
                      await actions.edit(
                        'inventory.station_warehouse',
                        { station_id: s.id, warehouse_id: e.target.value || null },
                        `Guardaste la bodega de ${s.name}`,
                      ),
                    )
                  }
                >
                  <option value="">La primera ({first?.name})</option>
                  {active.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
        </section>
      )}

      <section
        aria-labelledby="off-title"
        className="flex flex-col items-start gap-3 rounded-2xl border border-divider bg-surface p-4"
      >
        <h2 id="off-title" className="text-lg font-semibold">
          Apagar el inventario
        </h2>
        <p className="text-muted">
          Dejas de ver y cambiar existencias y recetas. No se borra nada: al activarlo de nuevo
          sigue ahí.
        </p>
        {confirming ? (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setConfirming(false)}>No, dejarlo activo</Button>
            <Button
              variant="danger"
              onClick={async () =>
                setError(
                  await actions.edit(
                    'inventory.activation',
                    { enabled: false },
                    'Apagaste el inventario',
                  ),
                )
              }
            >
              Sí, apagarlo
            </Button>
          </div>
        ) : (
          <Button onClick={() => setConfirming(true)}>Apagar el inventario</Button>
        )}
        {error && active.length <= 1 && (
          <p role="alert" className="text-alert-text">
            {error}
          </p>
        )}
      </section>
      {open && (
        <WarehouseSheet
          warehouse={open === 'new' ? null : open}
          only={active.length === 1}
          actions={actions}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  )
}

/** Whole pesos of everything in a warehouse (its values are in hundredths). */
function warehouseValue(model: InventoryModel, id: string): number {
  const hundredths = model.ingredients.reduce(
    (n, i) => n + (i.stocks.find((s) => s.warehouseId === id)?.value ?? 0),
    0,
  )
  return pesosPerUnit({ n: BigInt(hundredths), d: 1n }, 1)
}

function WarehouseSheet({
  warehouse,
  only,
  actions,
  onClose,
}: {
  warehouse: WarehouseView | null
  /** The only one in use: it cannot be archived. */
  only: boolean
  actions: InventoryActions
  onClose: () => void
}) {
  const [id] = useState(() => warehouse?.id ?? newId())
  const [name, setName] = useState(warehouse?.name ?? '')
  const [active, setActive] = useState(warehouse?.active ?? true)
  const [error, setError] = useState<string | null>(null)
  const noChanges = name === (warehouse?.name ?? '') && active === (warehouse?.active ?? true)
  const panel = usePanel(noChanges, onClose)
  return (
    <SidePanel
      opened
      title={warehouse?.name ?? 'Nueva bodega'}
      onClose={panel.close}
      footer={
        <SaveFooter
          issues={name.trim() ? [] : ['Falta el nombre']}
          noChanges={noChanges}
          error={error}
          onSave={async () => {
            const why = await actions.edit(
              'inventory.warehouse',
              { id, name: name.trim(), active },
              `Guardaste ${name.trim()}`,
            )
            setError(why)
            if (!why) onClose()
          }}
          confirmingClose={panel.confirming}
          onContinue={panel.proceed}
          onDiscard={onClose}
        />
      }
    >
      <Field label="Nombre">
        <input
          className={fieldClass}
          value={name}
          maxLength={80}
          placeholder="Bodega de la barra"
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      {warehouse && (!active || !only) && (
        <Button onClick={() => setActive(!active)}>
          {active ? 'Archivar esta bodega' : 'Volver a usarla'}
        </Button>
      )}
      {warehouse && active && only && (
        <p className="text-sm text-muted">Es la única bodega: para archivarla, crea otra antes.</p>
      )}
    </SidePanel>
  )
}
