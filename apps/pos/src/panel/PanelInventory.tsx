import { newId, quantityText, type StockMovementData } from '@pos/core'
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { LockNotice } from '../floor/EditLock'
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
import { DataStatus, FirstAnswer } from './DataStatus'
import { IngredientSheet } from './InventoryIngredient'
import { RecipeSheet, type RecipeTargetView } from './InventoryRecipe'
import {
  averageText,
  type DishView,
  dayName,
  type IngredientView,
  type InventoryModel,
  inventoryOf,
  percentText,
  TOO_LARGE,
  type WarehouseView,
  warehouseValue,
} from './inventory'
import { type DataState, NO_NEWS_MS, timeOf } from './summary'
import { PanelSupport } from './support'
import { useDraft } from './useDraft'

// «Inventario» in the owner's panel (tasks 2.1 and 2.2, ADR-022): what the restaurant buys and
// what there is of it, what each dish takes, costs and leaves, and where it is kept. All of it
// lives in the cloud; the register PC does not know about it.

type Tab = 'ingredients' | 'recipes' | 'warehouses'

export type InventoryApi = Pick<PanelApi, 'inventory' | 'edit' | 'stockMovements' | 'moveStock'>

/**
 * The edits that put things back as they were; several, if the first one changed more things. They
 * are saved all together over what that one left, or none is.
 */
export type Undo = readonly { operation: string; data: object }[]

/** What the sheets do; each one returns why it was not saved, or null. */
export interface InventoryActions {
  /** With `undo`, the notice has «Deshacer». */
  edit: (operation: string, data: object, done: string, undo?: Undo) => Promise<string | null>
  move: (movement: StockMovementData, after: number | null, done: string) => Promise<string | null>
  /** Reads the inventory again: a form is opening over what there is. */
  refresh: () => void
  /** Why nothing can be saved now (no internet), or null. */
  lock: string | null
}

export const OFFLINE_INVENTORY =
  'Sin internet no se puede guardar. Lo que escribiste sigue aquí: guárdalo cuando vuelva la conexión.'

/** Next to a button that needs internet, while there is none. */
function NeedsInternet({ shown }: { shown: boolean }) {
  return shown ? <p className="text-sm text-muted">Disponible cuando vuelva el internet.</p> : null
}

/** While there is no internet, it tries to read again this often. */
export const RETRY_MS = 15_000

/** While some sales are being taken from the stock, it reads again this often, and so many times. */
export const SETTLING_MS = 4_000
export const SETTLING_READS = 15

interface Failure {
  message: string
  offline: boolean
}

/** From when what is on screen is, and whether it can be saved. */
export function readingState(
  readAt: string | null,
  failure: Failure | null,
  timeZone: string,
): DataState {
  const at = readAt ? timeOf(readAt, timeZone) : null
  const detail = at && `Lo que ves es de las ${at}${at.endsWith('.') ? '' : '.'}`
  if (!failure)
    return {
      kind: 'up_to_date',
      text: `Actualizado ${at ?? ''}`,
      detail: null,
      tone: 'neutral',
      icon: 'cloud',
      pending: null,
      figuresAt: null,
      announcement: 'Inventario al día',
    }
  const text = failure.offline
    ? 'Sin conexión a internet: por ahora no se puede guardar'
    : 'No se pudo actualizar'
  return {
    kind: failure.offline ? 'offline' : 'failed',
    text,
    detail,
    tone: 'warning',
    icon: failure.offline ? 'cloudOff' : 'warning',
    pending: null,
    figuresAt: at,
    announcement: text,
  }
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
  const [readAt, setReadAt] = useState<string | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  /** Just turned on or off from here: the focus goes to what replaced the button. */
  const [switched, setSwitched] = useState(false)
  const latest = useRef(0)
  const forbidden = useRef(onForbidden)
  forbidden.current = onForbidden

  const failed = useCallback((e: unknown, otherwise: string) => {
    if (e instanceof PanelError && e.kind === 'forbidden') forbidden.current?.()
    const message = e instanceof Error ? e.message : otherwise
    return { message, offline: e instanceof PanelError && e.kind === 'offline' }
  }, [])
  const load = useCallback(async () => {
    const mine = ++latest.current
    try {
      const fresh = await api.inventory()
      // An older answer that arrives last is ignored.
      if (mine !== latest.current) return
      setAnswer(fresh)
      setReadAt(new Date().toISOString())
      setFailure(null)
    } catch (e) {
      if (mine === latest.current) setFailure(failed(e, 'No se pudo leer el inventario.'))
    }
  }, [api, failed])
  useEffect(() => {
    void load()
  }, [load])
  // It reads when it opens and after each save, not every few seconds like the figures of the day;
  // without internet it does insist, so that saving comes back by itself. What someone else saved
  // meanwhile never joins an open sheet in silence (`useDraft`).
  const offline = failure?.offline === true
  useEffect(() => {
    if (!offline) return
    const again = setInterval(() => void load(), RETRY_MS)
    return () => clearInterval(again)
  }, [offline, load])
  // Reading it is what makes the cloud take what is pending: a moment later it is there.
  const settling =
    !offline &&
    answer !== null &&
    answer.enabled &&
    (answer.pending.orders > answer.pending.failing || answer.pending.missed)
  const reads = useRef(0)
  useEffect(() => {
    if (!settling) {
      reads.current = 0
      return
    }
    const again = setInterval(() => {
      if (reads.current++ < SETTLING_READS) void load()
    }, SETTLING_MS)
    return () => clearInterval(again)
  }, [settling, load])
  // What could not be taken is tried again at its time: then the notice goes away by itself.
  const [retryAt, answeredAt] = [answer?.pending.retry_at ?? null, answer?.server_now ?? '']
  useEffect(() => {
    if (offline || settling || retryAt === null) return
    const wait = Math.max(0, Date.parse(retryAt) - Date.parse(answeredAt)) + SETTLING_MS
    const again = setTimeout(() => void load(), wait)
    return () => clearTimeout(again)
  }, [offline, settling, retryAt, answeredAt, load])
  useEffect(() => {
    if (typeof window === 'undefined') return
    const down = () => setFailure({ message: 'Sin conexión a internet.', offline: true })
    const up = () => void load()
    window.addEventListener('offline', down)
    window.addEventListener('online', up)
    return () => {
      window.removeEventListener('offline', down)
      window.removeEventListener('online', up)
    }
  }, [load])

  const model = useMemo(() => answer && inventoryOf(answer), [answer])
  /** Sends it; `null` if it was saved, or why it was not. */
  const run = async (send: () => Promise<unknown>) => {
    try {
      await send()
    } catch (e) {
      const why = failed(e, 'No se pudo guardar.')
      // Someone saved first: what they saved comes in, to look at it before saving again.
      if (e instanceof PanelError && e.kind === 'conflict') await load()
      if (why.offline) setFailure(why)
      return why.message
    }
    await load()
    return null
  }
  /** Puts it back, unless someone saved after: everything it writes is checked against `from`. */
  const undoing = async (undo: Undo, from: number) => {
    let later = false
    const why = await run(async () => {
      const [only] = undo
      try {
        if (only && undo.length === 1) await api.edit(only.operation, only.data, from)
        else await api.edit('inventory.changes', { changes: undo }, from)
      } catch (e) {
        later = e instanceof PanelError && e.kind === 'conflict'
        throw e
      }
    })
    if (later) notify.error('No se deshizo: después hubo otro cambio')
    else if (why) notify.error(`No se deshizo. ${why}`)
    else notify('Deshiciste el cambio')
  }
  const actions: InventoryActions = {
    lock: offline ? OFFLINE_INVENTORY : null,
    refresh: () => void load(),
    edit: async (operation, data, done, undo) => {
      let version = 0
      const why = await run(async () => {
        version = (await api.edit(operation, data, answer?.version)).version
      })
      if (why) return why
      if (operation === 'inventory.activation') setSwitched(true)
      notify(done, undo && (() => void undoing(undo, version)))
      return null
    },
    move: async (movement, after, done) => {
      const counts = movement.type === 'initial' || movement.type === 'count'
      const why = await run(() => api.moveStock(movement, after, counts ? model?.stuck : undefined))
      if (!why) notify(done)
      return why
    },
  }

  if (!model)
    return failure ? (
      <div className="flex flex-wrap items-center gap-3" role="alert">
        <span className="text-alert-text">{failure.message}</span>
        <Button onClick={() => void load()}>Intentar de nuevo</Button>
      </div>
    ) : (
      <FirstAnswer
        polled={{ data: null, receivedAt: null, failed: false, error: null }}
        reading="Leyendo el inventario…"
        failure="No se pudo leer el inventario."
      />
    )
  return (
    <>
      <DataStatus
        state={readingState(readAt, failure, timeZone)}
        shown
        onRetry={() => void load()}
      />
      {answer && <RegisterNotice {...answer} timeZone={timeZone} />}
      {model.enabled && answer && <PendingNotice {...answer.pending} />}
      {model.enabled && answer && <EarlierNotice orders={answer.pending.before_activation} />}
      {model.enabled ? (
        <InventoryTabs
          model={model}
          actions={actions}
          api={api}
          timeZone={timeZone}
          focused={switched}
        />
      ) : (
        <Activation model={model} actions={actions} focused={switched} />
      )}
    </>
  )
}

/** The inventory starts off: what it does, before turning it on. */
export function Activation({
  model,
  actions,
  focused = false,
}: {
  model: InventoryModel
  actions: InventoryActions
  /** It was just turned off: the focus was on the button that did it. */
  focused?: boolean
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focused) title.current?.focus()
  }, [focused])
  const before = model.ingredients.length > 0
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-divider bg-surface p-5">
      <h2 ref={title} tabIndex={-1} className="text-lg font-semibold outline-none">
        El inventario está apagado
      </h2>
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
          ? 'Lo que ya habías registrado sigue guardado. Lo que vendas con el inventario apagado no se descuenta: al activarlo, cuenta lo que hay.'
          : 'Desde que lo actives, cada plato que se envía a cocina descuenta los insumos de su receta. Lo enviado antes no se descuenta.'}{' '}
        Si la caja está sin internet, lo que venda desde entonces se descuenta cuando vuelva.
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
        disabled={saving || actions.lock !== null}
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
      <NeedsInternet shown={actions.lock !== null} />
    </section>
  )
}

function InventoryTabs({
  model,
  actions,
  api,
  timeZone,
  focused,
}: {
  model: InventoryModel
  actions: InventoryActions
  api: InventoryApi
  timeZone: string
  /** It was just turned on: the focus goes to «Insumos», where one starts. */
  focused: boolean
}) {
  const [tab, setTab] = useState<Tab>('ingredients')
  const idTabs = useId()
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (focused) box.current?.querySelector<HTMLElement>('[role="tab"]')?.focus()
  }, [focused])
  return (
    <div ref={box}>
      <Tabs
        label="Qué ver del inventario"
        idBase={idTabs}
        selected={tab}
        onSelect={setTab}
        className="mb-4"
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

/** Says something to a screen reader once the typing stops, not with every key. */
export const SETTLED_MS = 1_000
export function Announce({ text }: { text: string }) {
  const [said, setSaid] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setSaid(text), SETTLED_MS)
    return () => clearTimeout(t)
  }, [text])
  return (
    <p role="status" className="sr-only">
      {said}
    </p>
  )
}

/** What someone else saved joined this sheet's draft: it is said before saving over it. */
export function ChangedNotice({ shown }: { shown: boolean }) {
  if (!shown) return null
  return (
    <p role="status" className="mb-4 rounded-lg bg-progress-soft p-3 text-progress-text">
      Otra persona guardó antes. Ya se ve lo que cambió; lo que escribiste sigue aquí. Revísalo y
      toca Guardar.
    </p>
  )
}

/** Taking something out of use and putting it back share the sheet's draft: so says its notice. */
export const usedNotice = (name: string, was: boolean, is: boolean) =>
  was === is ? `Guardaste ${name}` : is ? `Volviste a usar ${name}` : `Archivaste ${name}`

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

const listClass = 'rounded-xl border border-divider bg-surface'

function Empty({ children, onFirst }: { children: ReactNode; onFirst?: () => void }) {
  return (
    <li className="flex flex-col items-center gap-3 p-6 text-center text-muted">
      <span>{children}</span>
      {onFirst && (
        <Button variant="main" icon="more" onClick={onFirst}>
          Crear el primero
        </Button>
      )}
    </li>
  )
}

const ingredientsText = (n: number) => (n === 1 ? '1 insumo' : `${n} insumos`)

/** What being below zero means and what to do, the same everywhere it shows. */
export const NEGATIVE_TEXT =
  'Las ventas desde tu último conteo gastaron más de lo que tenías anotado. Cuenta lo que hay y escribe ese número. Si pasa seguido, revisa la receta del plato en la pestaña Recetas.'

/** What needs a look, above the list: each one opens its own. */
export function StockNotice({
  negative,
  uncounted,
  low,
  onSee,
}: {
  negative: number
  /** Sold without anyone having said how much there was. */
  uncounted: number
  low: number
  onSee: (filter: 'negative' | 'uncounted' | 'low') => void
}) {
  return (
    <>
      {negative > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-alert-soft p-3 text-alert-text">
          <p>
            <strong>{ingredientsText(negative)} en negativo.</strong> {NEGATIVE_TEXT}
          </p>
          <Button onClick={() => onSee('negative')}>Ver en negativo</Button>
        </div>
      )}
      {uncounted > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-progress-soft p-3 text-progress-text">
          <p>
            <strong>
              {uncounted === 1
                ? '1 insumo vendido sin contar.'
                : `${uncounted} insumos vendidos sin contar.`}
            </strong>{' '}
            Escribe lo que hay ahora; no le sumes lo vendido.
          </p>
          <Button onClick={() => onSee('uncounted')}>Ver sin contar</Button>
        </div>
      )}
      {low > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-progress-soft p-3 text-progress-text">
          <p>
            <strong>{ingredientsText(low)} bajo el mínimo.</strong>
          </p>
          <Button onClick={() => onSee('low')}>Ver bajo el mínimo</Button>
        </div>
      )}
    </>
  )
}

/** The sales not taken from the stock yet: they are safe, only what there is is behind. */
export function PendingNotice({
  orders,
  failing,
  missed,
}: Pick<InventoryAnswer['pending'], 'orders' | 'failing' | 'missed'>) {
  if (orders === 0 && !missed) return null
  const text = (n: number) => (n === 1 ? '1 pedido' : `${n} pedidos`)
  if (failing === 0)
    return (
      <p role="status" className="mb-3 rounded-lg bg-progress-soft p-3 text-progress-text">
        Descontando los insumos de {missed ? 'los últimos pedidos' : text(orders)}…
      </p>
    )
  return (
    <div className="mb-3 flex flex-col gap-2 rounded-lg bg-progress-soft p-3 text-progress-text">
      <p role="status">
        No se han podido descontar los insumos de {text(failing)}. Las ventas están completas; Faro
        lo intenta otra vez solo. Si sigue así mañana, avisa a Faro.
      </p>
      <PanelSupport className="" />
    </div>
  )
}

/** The register PC says nothing: what it sells meanwhile is not taken yet, and will be. */
export function RegisterNotice({
  enabled,
  local,
  server_now: now,
  timeZone,
}: Pick<InventoryAnswer, 'enabled' | 'local' | 'server_now'> & { timeZone: string }) {
  const seen = local.last_seen_at
  if (!seen || Date.parse(now) - Date.parse(seen) <= NO_NEWS_MS) return null
  const day = (at: string) => dayName(at, timeZone, new Date(now))
  const time = timeOf(seen, timeZone)
  const since = day(seen) === day(now) ? `las ${time}` : `el ${day(seen)}, ${time}`
  return (
    <div className="mb-3 flex flex-col gap-2 rounded-lg bg-progress-soft p-3 text-progress-text">
      <p role="status">
        Sin noticias de la caja desde {since}
        {since.endsWith('.') ? '' : '.'} Revisa que el PC de caja esté encendido y con internet. Si
        sigue igual, avisa a Faro.{' '}
        {enabled
          ? 'Lo que haya vendido desde entonces se descuenta solo cuando vuelva.'
          : 'Si activas el inventario ahora, lo que venda desde este momento se descuenta cuando vuelva.'}
      </p>
      <PanelSupport className="" />
    </div>
  )
}

/** Orders from before it was turned on that arrived after: they may be the clock's fault. */
export function EarlierNotice({ orders }: { orders: number }) {
  if (orders === 0) return null
  return (
    <p role="status" className="mb-3 rounded-lg bg-progress-soft p-3 text-progress-text">
      <strong>
        {orders === 1 ? '1 pedido no se descontó' : `${orders} pedidos no se descontaron`}.
      </strong>{' '}
      {orders === 1 ? 'Tiene' : 'Tienen'} una hora de antes de activar el inventario. Si la caja
      estuvo sin internet mientras lo activabas, no hay nada que arreglar: eso ya se había vendido.
      Si no, revisa la hora del PC de caja y cuenta otra vez los insumos de lo que se vendió desde
      que lo activaste. Este aviso se quita solo a los 7 días.
    </p>
  )
}

// ── Ingredients ────────────────────────────────────────────────────────────────────────────────

type IngredientFilter = 'all' | 'negative' | 'uncounted' | 'low' | 'no_cost' | 'archived'

/** Under its name in the list: what it costs, or that it was sold without counting it. */
function ingredientDetail(i: IngredientView): string {
  const sold = i.soldUncounted > 0 && `vendidos ${quantityText(i.soldUncounted, i.unit)}`
  if (sold && !i.counted) return `Sin contar · ${sold}`
  const cost = i.cost ? `Cuesta ${averageText(i.cost, i)}` : averageText(null, i)
  return sold ? `${cost} · Falta contar una bodega: ${sold}` : cost
}

export function Ingredients({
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
  const negative = active.filter((i) => i.negative)
  const uncounted = active.filter((i) => i.soldUncounted > 0)
  const low = active.filter((i) => i.low)
  const noCost = active.filter((i) => !i.cost)
  const archived = model.ingredients.filter((i) => !i.active)
  const shown = text.trim()
    ? search(model.ingredients, text, (i) => i.name)
    : { all: active, negative, uncounted, low, no_cost: noCost, archived }[filter]
  const opened = model.ingredients.find((i) => i.id === open) ?? null
  // The notice goes away with its button: the focus goes to the filter it chose.
  const box = useRef<HTMLElement>(null)
  const [seeing, setSeeing] = useState(false)
  useEffect(() => {
    if (!seeing) return
    box.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus()
    setSeeing(false)
  }, [seeing])
  return (
    <section ref={box} aria-label="Insumos">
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
            { key: 'negative', name: `En negativo (${negative.length})` },
            // Only while there is one: with everything counted it says nothing.
            ...(uncounted.length > 0 || filter === 'uncounted'
              ? [{ key: 'uncounted' as const, name: `Vendidos sin contar (${uncounted.length})` }]
              : []),
            { key: 'low', name: `Bajo el mínimo (${low.length})` },
            { key: 'no_cost', name: `Sin costo (${noCost.length})` },
            { key: 'archived', name: `Archivados (${archived.length})` },
          ]}
        />
      )}
      {filter === 'all' && !text.trim() && (
        <StockNotice
          negative={negative.length}
          uncounted={uncounted.length}
          low={low.length}
          onSee={(which) => {
            setFilter(which)
            setSeeing(true)
          }}
        />
      )}
      {filter === 'negative' && !text.trim() && negative.length > 0 && (
        <p className="mb-3 rounded-lg bg-alert-soft p-3 text-alert-text">{NEGATIVE_TEXT}</p>
      )}
      <ul className={listClass}>
        {shown.length === 0 &&
          (active.length === 0 && filter === 'all' && !text.trim() ? (
            <Empty onFirst={() => setOpen('new')}>
              Todavía no hay insumos. Empieza por los que más usas.
            </Empty>
          ) : (
            <Empty>
              {text.trim() ? 'No hay insumos con ese nombre.' : 'No hay insumos en esta lista.'}
            </Empty>
          ))}
        {shown.map((i) => (
          <Row
            key={i.id}
            title={i.name}
            detail={ingredientDetail(i)}
            trailing={
              i.counted
                ? quantityText(i.quantity, i.unit).replace(' ', '\u00a0')
                : i.soldUncounted > 0
                  ? undefined
                  : 'Sin contar'
            }
            mark={
              (i.negative || i.low) && (
                <Label tone={i.negative ? 'warning' : 'progress'} icon="warning">
                  {i.negative ? 'En negativo' : 'Bajo el mínimo'}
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

type RecipeFilter = 'dishes' | 'missing' | 'options' | 'sub_recipes' | 'archived'

/** What a dish costs and leaves, in one line. */
export function dishDetail(d: DishView): string {
  if (!d.cost) {
    if (d.target === 'modifier') return `${d.section} · Sin receta: no cambia insumos`
    // «Sin receta» already goes in its label.
    return d.sold ? pesos(d.price) : 'Una receta para todos los tamaños (opcional)'
  }
  const parts = [d.target === 'modifier' ? d.section : '', d.inherited ? 'Receta del producto' : '']
  if (d.cost.tooLarge) parts.push(TOO_LARGE)
  else if (d.cost.pesos === null) parts.push('Faltan costos de sus insumos')
  else {
    parts.push(`Cuesta ${pesos(d.cost.pesos)}`)
    if (d.margin) parts.push(`te deja ${pesos(d.margin.margin)}`)
  }
  return parts.filter(Boolean).join(' · ')
}

/** The label of a dish that needs a look: without recipe, without cost or selling at a loss. */
function dishMark(d: DishView) {
  if (d.archived) return null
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
  const [onMenu, options] = [model.dishes, model.options].map((l) => l.filter((d) => !d.archived))
  const missing = (onMenu ?? []).filter((d) => d.sold && !d.cost)
  // What left the menu with its recipe on: it still keeps its ingredients from being archived.
  const gone = [...model.dishes, ...model.options].filter((d) => d.archived)
  const goneSubs = model.subRecipes.filter((s) => !s.active)
  const searching = text.trim() !== ''
  const dishes =
    (searching
      ? search([...model.dishes, ...model.options], text, (d) => `${d.name} ${d.section}`)
      : { dishes: onMenu, missing, options, sub_recipes: [], archived: gone }[filter]) ?? []
  const subs = searching
    ? search(model.subRecipes, text, (s) => s.name)
    : filter === 'sub_recipes'
      ? model.subRecipes.filter((s) => s.active)
      : filter === 'archived'
        ? goneSubs
        : []
  const showsSubs = filter === 'sub_recipes' && !searching
  let section = ''
  return (
    <section aria-label="Recetas">
      <Finder label="Buscar un plato o una sub-receta" value={text} onChange={setText}>
        <Button
          variant="main"
          icon="more"
          onClick={() => setOpen({ kind: 'sub_recipe', id: null })}
        >
          Nueva sub-receta
        </Button>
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
            { key: 'archived', name: `Archivados (${gone.length + goneSubs.length})` },
          ]}
        />
      )}
      {showsSubs && (
        <p className="mb-3 text-muted">
          Lo que preparas aparte y usas en varios platos: salsa, masa, almíbar.
        </p>
      )}
      {!searching && filter === 'archived' && (
        <p className="mb-3 text-muted">
          Sub-recetas archivadas, y lo que ya no está en la carta pero conserva su receta. Quita la
          receta si quieres archivar sus insumos.
        </p>
      )}
      <ul className={listClass}>
        {dishes.length === 0 && subs.length === 0 && (
          <Empty onFirst={showsSubs ? () => setOpen({ kind: 'sub_recipe', id: null }) : undefined}>
            {searching
              ? 'No hay nada con ese nombre.'
              : {
                  dishes: 'No hay nada en la carta.',
                  missing: 'Todo lo que vendes tiene receta.',
                  sub_recipes: 'Todavía no hay sub-recetas.',
                  options: 'La carta no tiene opciones.',
                  archived: 'No hay nada archivado.',
                }[filter]}
          </Empty>
        )}
        {subs.map((s) => (
          <Row
            key={s.id}
            title={s.name}
            detail={`Sub-receta · rinde ${quantityText(s.recipe.yield, s.unit)}`}
            trailing={
              s.cost.tooLarge
                ? 'Demasiado grande'
                : s.cost.pesos === null
                  ? 'Faltan costos'
                  : pesos(s.cost.pesos)
            }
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
                className="border-b border-divider bg-surface-2 px-3 py-2 text-sm font-semibold first:rounded-t-xl"
              >
                {d.section}
              </li>
            ),
            <Row
              key={d.id}
              title={d.name}
              detail={dishDetail(d)}
              trailing={
                d.margin?.costPercent == null
                  ? undefined
                  : `${percentText(d.margin.costPercent)} en insumos`
              }
              mark={dishMark(d)}
              archived={d.archived}
              onTap={() => setOpen({ kind: 'dish', id: d.id })}
            />,
          ]
        })}
      </ul>
      {!searching && filter === 'dishes' && (
        <p className="mt-3 text-sm text-muted">
          «Te deja» es lo que queda del precio sin impuesto después de los insumos; no descuenta
          arriendo ni sueldos. El porcentaje es cuánto de ese precio se va en insumos.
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
  const [open, setOpen] = useState<string | 'new' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const active = model.warehouses.filter((w) => w.active)
  const first = active[0]
  const locked = actions.lock !== null
  // By its id, over what is saved now: if someone else changed it, the sheet knows (review of 2.1).
  const opened = model.warehouses.find((w) => w.id === open) ?? null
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
              onTap={() => setOpen(w.id)}
            />
          ))}
        </ul>
        <p className="mt-2 text-sm text-muted">
          El valor es lo que hay en la bodega por lo que te cuesta cada insumo.
        </p>
      </section>

      {error && (
        <p role="alert" className="text-alert-text">
          {error}
        </p>
      )}
      {active.length > 1 && (
        <section aria-labelledby="stations-title">
          <h2 id="stations-title" className="text-lg font-semibold">
            De qué bodega saca cada estación
          </h2>
          <p className="mb-3 text-muted">
            Cada plato gastará insumos de la bodega de la estación que lo prepara.
          </p>
          <NeedsInternet shown={locked} />
          <div className="grid gap-x-4 sm:grid-cols-2">
            {model.stations.map((s) => (
              <Field key={s.id} label={s.name}>
                <select
                  className={fieldClass}
                  value={s.warehouseId ?? ''}
                  disabled={locked}
                  onChange={async (e) => {
                    const change = (warehouse_id: string | null) => ({
                      operation: 'inventory.station_warehouse',
                      data: { station_id: s.id, warehouse_id },
                    })
                    const next = change(e.target.value || null)
                    setError(
                      await actions.edit(
                        next.operation,
                        next.data,
                        `Cambiaste la bodega de ${s.name}`,
                        [change(s.warehouseId)],
                      ),
                    )
                  }}
                >
                  <option value="">{first?.name} (la primera, si no eliges otra)</option>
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
        className="flex flex-col items-start gap-3 rounded-xl border border-divider bg-surface p-4"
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
              disabled={locked}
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
          <Button disabled={locked} onClick={() => setConfirming(true)}>
            Apagar el inventario
          </Button>
        )}
        <NeedsInternet shown={locked} />
      </section>
      {(open === 'new' || opened) && (
        <WarehouseSheet
          key={open}
          warehouse={opened}
          stations={model.stations.filter((s) => opened && s.warehouseId === opened.id)}
          only={active.length === 1}
          actions={actions}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  )
}

export function WarehouseSheet({
  warehouse,
  stations,
  only,
  actions,
  onClose,
}: {
  /** As it is saved now; null: a new one. */
  warehouse: WarehouseView | null
  /** The stations that take from it: archiving it sends them to the first one. */
  stations: readonly { id: string }[]
  /** The only one in use: it cannot be archived. */
  only: boolean
  actions: InventoryActions
  onClose: () => void
}) {
  const saved = useMemo(
    () => warehouse && { id: warehouse.id, name: warehouse.name, active: warehouse.active },
    [warehouse],
  )
  const [initial] = useState(() => saved ?? { id: newId(), name: '', active: true })
  const { draft: d, patch, noChanges, changed } = useDraft(initial, saved)
  const [error, setError] = useState<string | null>(null)
  const panel = usePanel(noChanges, onClose)
  const name = d.name.trim()
  return (
    <SidePanel
      opened
      title={warehouse?.name ?? 'Nueva bodega'}
      onClose={panel.close}
      locked={actions.lock && <LockNotice lock={actions.lock} />}
      lockFields={false}
      lockFooter={false}
      footer={
        <SaveFooter
          locked={actions.lock !== null}
          issues={name ? [] : ['Escribe el nombre de la bodega']}
          noChanges={noChanges}
          error={error}
          onSave={async () => {
            const undo: Undo | undefined =
              saved && saved.active !== d.active
                ? [
                    { operation: 'inventory.warehouse', data: saved },
                    // Archiving it took its stations to the first one.
                    ...(saved.active ? stations : []).map((s) => ({
                      operation: 'inventory.station_warehouse',
                      data: { station_id: s.id, warehouse_id: saved.id },
                    })),
                  ]
                : undefined
            const why = await actions.edit(
              'inventory.warehouse',
              { ...d, name },
              usedNotice(name, saved?.active ?? true, d.active),
              undo,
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
      <ChangedNotice shown={changed && !error} />
      <Field label="Nombre">
        <input
          className={fieldClass}
          value={d.name}
          maxLength={80}
          placeholder="Bodega de la barra"
          onChange={(e) => patch({ name: e.target.value })}
        />
      </Field>
      {warehouse && (!d.active || !only) && (
        <>
          <Button onClick={() => patch({ active: !d.active })}>
            {d.active ? 'Archivar esta bodega' : 'Volver a usarla'}
          </Button>
          <p className="mt-2 text-sm text-muted">
            {d.active
              ? 'Archivada no recibe movimientos y sus estaciones pasan a la primera bodega. Solo se puede si queda sin existencias.'
              : 'Al guardar, queda archivada. Su historial se conserva.'}
          </p>
        </>
      )}
      {warehouse && d.active && only && (
        <p className="text-sm text-muted">Es la única bodega: para archivarla, crea otra antes.</p>
      )}
    </SidePanel>
  )
}
