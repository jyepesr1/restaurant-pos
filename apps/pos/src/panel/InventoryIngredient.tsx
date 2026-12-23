import { type BaseUnit, pesosPerUnit, quantityText, readQuantity, THOUSANDTHS } from '@pos/core'
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { LockNotice } from '../floor/EditLock'
import { Field, SaveFooter, usePanel } from '../floor/editor-parts'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { pesos } from '../ui/format'
import { Label } from '../ui/Label'
import { Group, Option } from '../ui/Options'
import { SidePanel } from '../ui/SidePanel'
import { TabPanel, Tabs } from '../ui/Tabs'
import { COUNT_MOVED, type HistoryKind, type StockMovement } from './api'
import {
  averageText,
  bothUnits,
  COUNT_NAME,
  countNotice,
  countText,
  expire,
  formName,
  type IngredientView,
  type InventoryModel,
  ingredientData,
  ingredientDraft,
  isTyped,
  lostNotice,
  type MovementDraft,
  movedQuantity,
  movementData,
  movementDays,
  movementName,
  movementNote,
  newIngredient,
  newMovement,
  orderText,
  PURCHASE_UNITS,
  presentationOf,
  previewText,
  purchaseWord,
  quantityDoubt,
  stockIn,
  stuckNotice,
  typedQuantity,
  UNIT_WORDS,
} from './inventory'
import {
  Announce,
  ChangedNotice,
  type InventoryActions,
  type InventoryApi,
  NEGATIVE_TEXT,
  type Undo,
  usedNotice,
} from './PanelInventory'
import { timeOf } from './summary'
import { useDraft } from './useDraft'

// An ingredient's sheet (task 2.1): what there is of it, with its first stock, its adjustments and
// its history, and its data (how it is bought and measured).

type Tab = 'stock' | 'data' | 'history'

const UNITS: { unit: BaseUnit; name: string }[] = [
  { unit: 'g', name: 'Gramos' },
  { unit: 'ml', name: 'Mililitros' },
  { unit: 'unit', name: 'Unidades' },
]

export function IngredientSheet({
  ingredient,
  model,
  actions,
  api,
  timeZone,
  onCreated,
  onClose,
}: {
  /** Null: a new one. */
  ingredient: IngredientView | null
  model: InventoryModel
  actions: InventoryActions
  api: Pick<InventoryApi, 'stockMovements'>
  timeZone: string
  onCreated: (id: string) => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<Tab>(ingredient ? 'stock' : 'data')
  /** What of the history to open with: from «En negativo», its sales. */
  const [historyKind, setHistoryKind] = useState<HistoryKind>('all')
  const idTabs = useId()
  const saved = useMemo(() => ingredient && ingredientDraft(ingredient), [ingredient])
  const [initial] = useState(() => saved ?? newIngredient())
  const { draft, patch, noChanges, changed, accept } = useDraft(initial, saved)
  /** What is half typed of each kind and warehouse: «Volver» does not lose it. */
  const [drafts, setDrafts] = useState<Record<string, MovementDraft>>({})
  /** The one whose form is open. */
  const [open, setOpen] = useState<string | null>(null)
  const kept = open === null ? null : (drafts[open] ?? null)
  const keep = (m: MovementDraft) => setDrafts((all) => ({ ...all, [draftKey(m)]: m }))
  /** Closes its form; `typed`: with what is in it still to be saved. */
  const leave = (typed: boolean) => {
    if (open !== null && !typed)
      setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([key]) => key !== open)))
    setOpen(null)
  }
  const waiting = Object.values(drafts).filter(isTyped)
  // What was typed for another way to measure or buy it is out from the first render that knows.
  const movement = kept && ingredient ? expire(kept, ingredient) : kept
  useEffect(() => {
    if (movement && movement !== kept)
      setDrafts((all) => ({ ...all, [draftKey(movement)]: movement }))
  }, [movement, kept])
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  /** One of this sheet's whose answer was lost, found among the saved ones. */
  const [recorded, setRecorded] = useState<StockMovement | null>(null)
  const news = useNews(ingredient, movement, sending, api, (own) => {
    leave(false)
    setError(null)
    setRecorded(own)
  })
  const panel = usePanel(noChanges && waiting.length === 0, onClose)
  const ready = ingredientData(draft)
  const moving =
    movement && ingredient && tab === 'stock' ? movementData(movement, ingredient) : null

  const saveData = async () => {
    if (!ready.data) return
    const before = saved && saved.active !== draft.active ? ingredientData(saved).data : null
    const undo: Undo | undefined = before
      ? [{ operation: 'inventory.ingredient', data: before }]
      : undefined
    const why = await actions.edit(
      'inventory.ingredient',
      ready.data,
      usedNotice(draft.name.trim(), saved?.active ?? true, draft.active),
      undo,
    )
    setError(why)
    if (why) return
    if (!ingredient) onCreated(draft.id)
    else if (waiting.length > 0) {
      // A movement half typed in «Cuánto hay» is not lost: the sheet goes back to it.
      accept()
      setTab('stock')
    } else onClose()
  }
  const saveMovement = async () => {
    if (!moving?.data || !movement || !ingredient) return
    const stock = ingredient.stocks.find((s) => s.warehouseId === movement.warehouseId)
    setSending(true)
    const why = await actions.move(
      moving.data,
      stock?.sequence ?? null,
      `${movementName(movement.type)}: ${ingredient.name}`,
    )
    setSending(false)
    setError(why)
    if (!why) leave(false)
  }
  // A count over what changed: its own notice says it, with the figures, and it is only one.
  const toldAbove =
    error === COUNT_MOVED && movement !== null && ingredient !== null && news !== 'checking'
      ? news !== null || stockIn(ingredient, movement.warehouseId) !== movement.seenQuantity
      : false
  const footer = (
    <SaveFooter
      locked={actions.lock !== null}
      issues={moving ? [moving.issue ?? ''].filter(Boolean) : ready.issue ? [ready.issue] : []}
      noChanges={moving ? false : noChanges}
      // Until it is known whose movement came first, nobody is blamed for it.
      error={news === 'checking' || toldAbove ? null : error}
      onSave={moving ? saveMovement : saveData}
      confirmingClose={panel.confirming}
      onContinue={panel.proceed}
      onDiscard={onClose}
    />
  )
  const choose = (next: Tab, kind: HistoryKind = 'all') => {
    setError(null)
    setHistoryKind(kind)
    setTab(next)
  }
  return (
    <SidePanel
      opened
      title={ingredient?.name ?? 'Nuevo insumo'}
      onClose={panel.close}
      // «Cuánto hay» without a form and «Movimientos» have nothing to save.
      footer={tab === 'data' || moving || panel.confirming ? footer : undefined}
      locked={actions.lock && <LockNotice lock={actions.lock} />}
      lockFields={false}
      lockFooter={false}
    >
      <ChangedNotice shown={changed && tab === 'data' && !error} />
      {ingredient && (
        <Tabs
          label="Qué ver del insumo"
          idBase={idTabs}
          selected={tab}
          onSelect={(next) => choose(next)}
          className="mb-4"
          tabs={[
            { key: 'stock', name: 'Cuánto hay' },
            { key: 'data', name: 'Datos' },
            { key: 'history', name: 'Movimientos' },
          ]}
        />
      )}
      {!ingredient ? (
        <DataFields draft={draft} patch={patch} fixedUnit={false} fresh />
      ) : (
        <TabPanel idBase={idTabs} selected={tab}>
          {tab === 'data' ? (
            <DataFields draft={draft} patch={patch} fixedUnit={ingredient.moved} fresh={false} />
          ) : tab === 'history' ? (
            <History
              api={api}
              ingredient={ingredient}
              model={model}
              timeZone={timeZone}
              first={historyKind}
            />
          ) : movement ? (
            <MovementForm
              ingredient={ingredient}
              model={model}
              draft={movement}
              news={news}
              patch={(p) =>
                setDrafts((all) => {
                  const key = draftKey(movement)
                  const m = all[key]
                  return m ? { ...all, [key]: { ...m, ...p } } : all
                })
              }
              onBack={() => {
                setError(null)
                leave(isTyped(movement))
              }}
            />
          ) : (
            <>
              {recorded && (
                <p
                  role="status"
                  className="mb-4 rounded-lg bg-progress-soft p-3 text-progress-text"
                >
                  Lo que enviaste ya había quedado guardado: {movementName(recorded.type)},{' '}
                  {movedText(recorded, ingredient)}. No lo registres otra vez.
                </p>
              )}
              {waiting.map((d) => (
                <div
                  key={draftKey(d)}
                  className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-neutral-soft p-3 text-neutral-text"
                >
                  <p>
                    Dejaste sin guardar «{formName(d.type)}»
                    {model.warehouses.length > 1 &&
                      ` en ${model.warehouses.find((w) => w.id === d.warehouseId)?.name ?? 'una bodega'}`}
                    .
                  </p>
                  <Button
                    onClick={() => {
                      setOpen(draftKey(d))
                      actions.refresh()
                    }}
                  >
                    Seguir
                  </Button>
                </div>
              ))}
              <Stock
                ingredient={ingredient}
                model={model}
                onMove={(type, warehouseId) => {
                  setError(null)
                  setRecorded(null)
                  const fresh = newMovement(type, ingredient, warehouseId)
                  if (!waiting.some((d) => draftKey(d) === draftKey(fresh))) keep(fresh)
                  setOpen(draftKey(fresh))
                  // There may have been sales since it was read: the form says so if there were.
                  actions.refresh()
                }}
                onSales={() => choose('history', 'sales')}
              />
            </>
          )}
        </TabPanel>
      )}
    </SidePanel>
  )
}

const draftKey = (d: Pick<MovementDraft, 'type' | 'warehouseId'>) => `${d.type}:${d.warehouseId}`

/** What moved the stock while a form was open; `checking`: it is being looked up. */
type News = 'checking' | 'other' | 'unknown' | null

/**
 * Whether someone moved the stock since the form opened, and who. If its answer was lost, it may
 * have been this very form's: it is looked for by its id, however many came after, so that nobody
 * is told that someone else did it and records it twice.
 */
function useNews(
  ingredient: IngredientView | null,
  movement: MovementDraft | null,
  sending: boolean,
  api: Pick<InventoryApi, 'stockMovements'>,
  onOwn: (m: StockMovement) => void,
): News {
  const stock = ingredient?.stocks.find((s) => s.warehouseId === movement?.warehouseId)
  // The sales move it all the time: that is not someone fixing the same thing.
  const sequence = stock?.byHand ?? null
  // While it is being sent, what changes is this one being saved.
  const moved = !sending && movement !== null && ingredient !== null && sequence !== movement.seen
  const [found, setFound] = useState<{ sequence: number | null; news: News } | null>(null)
  const [ingredientId, id] = [ingredient?.id, movement?.id]
  const own = useRef(onOwn)
  own.current = onOwn
  useEffect(() => {
    if (!moved || !ingredientId) return
    let open = true
    api
      .stockMovements(ingredientId, undefined, id)
      .then(({ movements }) => {
        if (!open) return
        const mine = movements.find((m) => m.id === id)
        if (mine) own.current(mine)
        else setFound({ sequence, news: 'other' })
      })
      .catch(() => open && setFound({ sequence, news: 'unknown' }))
    return () => {
      open = false
    }
  }, [moved, sequence, ingredientId, id, api])
  if (!moved) return null
  return found?.sequence === sequence ? found.news : 'checking'
}

/** What a movement did: «−2.000 g», or the new cost. */
const movedText = (m: StockMovement, i: IngredientView) =>
  m.type === 'cost_adjustment'
    ? averageText(m.average && { n: BigInt(m.average.n), d: BigInt(m.average.d) }, i)
    : `${m.quantity > 0 ? '+' : ''}${quantityText(m.quantity, i.unit)}`

function Note({ children }: { children: ReactNode }) {
  return <p className="mb-4 rounded-lg bg-neutral-soft p-3 text-neutral-text">{children}</p>
}

// ── Data ───────────────────────────────────────────────────────────────────────────────────────

function DataFields({
  draft: d,
  patch,
  fixedUnit,
  fresh,
}: {
  draft: ReturnType<typeof newIngredient>
  patch: (p: Partial<ReturnType<typeof newIngredient>>) => void
  fixedUnit: boolean
  fresh: boolean
}) {
  const many = UNIT_WORDS[d.unit]
  const why = useId()
  return (
    <>
      {!d.active && (
        <Note>
          Archivado: no sale en las recetas ni recibe movimientos. Su historial se conserva.
        </Note>
      )}
      <Field label="Nombre">
        <input
          className={fieldClass}
          value={d.name}
          maxLength={80}
          placeholder="Harina de trigo"
          onChange={(e) => patch({ name: e.target.value })}
        />
      </Field>
      <div className="mb-4">
        <p className="mb-1 font-semibold">En las recetas se mide en</p>
        <Group label="En las recetas se mide en" single className="flex flex-wrap gap-2">
          {UNITS.map((u) => (
            <Option
              key={u.unit}
              radio
              selected={d.unit === u.unit}
              disabled={fixedUnit && d.unit !== u.unit}
              describedBy={fixedUnit && d.unit !== u.unit ? why : undefined}
              onChoose={() => {
                const usual = PURCHASE_UNITS[u.unit][0]
                if (d.unit !== u.unit && usual)
                  patch({
                    unit: u.unit,
                    purchaseUnit: usual.name,
                    factor: typedQuantity(usual.factor),
                  })
              }}
            >
              {u.name}
            </Option>
          ))}
        </Group>
        {fixedUnit && (
          <p id={why} className="mt-1 text-sm text-muted">
            Ya tiene movimientos: la unidad no se cambia. Si está mal, archívalo y crea otro.
          </p>
        )}
      </div>
      <div className="mb-4">
        <p className="mb-1 font-semibold">Se compra por</p>
        <Group label="Formas usuales de comprarlo" className="mb-2 flex flex-wrap gap-2">
          {PURCHASE_UNITS[d.unit].map((p) => (
            <Option
              key={p.name}
              selected={d.purchaseUnit === p.name && readQuantity(d.factor) === p.factor}
              onChoose={() => patch({ purchaseUnit: p.name, factor: typedQuantity(p.factor) })}
            >
              {p.name}
            </Option>
          ))}
        </Group>
        <div className="flex gap-2">
          <SmallField label="Nombre de la compra" className="flex-1">
            <input
              className={fieldClass}
              value={d.purchaseUnit}
              maxLength={40}
              placeholder="Bulto de 50 kilos"
              onChange={(e) => patch({ purchaseUnit: e.target.value })}
            />
          </SmallField>
          <SmallField
            label={`${d.unit === 'unit' ? 'Cuántas' : 'Cuántos'} ${many} trae`}
            className="w-40"
          >
            <QuantityInput value={d.factor} onChange={(factor) => patch({ factor })} />
          </SmallField>
        </div>
      </div>
      <Field label={`Avisar cuando queden menos de (${many}, opcional)`}>
        <QuantityInput
          value={d.minimum}
          placeholder="Sin aviso"
          onChange={(minimum) => patch({ minimum })}
        />
      </Field>
      {!fresh && (
        <>
          <Button onClick={() => patch({ active: !d.active })}>
            {d.active ? 'Archivar este insumo' : 'Volver a usarlo'}
          </Button>
          {d.active && (
            <p className="mt-2 text-sm text-muted">
              Archivado deja de salir en las recetas y no recibe movimientos; su historial se
              conserva. Solo se puede si queda sin existencias y fuera de todas las recetas.
            </p>
          )}
        </>
      )}
    </>
  )
}

/** A field with a small label, for two side by side. */
export function SmallField({
  label,
  className,
  children,
}: {
  label: string
  className: string
  children: ReactNode
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control comes in `children`
    <label className={`flex flex-col justify-end gap-1 ${className}`}>
      <span className="text-sm text-muted">{label}</span>
      {children}
    </label>
  )
}

/** A quantity with up to three decimals; the comma separates them. */
export function QuantityInput({
  value,
  onChange,
  label,
  placeholder,
  focused = false,
  describedBy,
  onEnter,
}: {
  value: string
  onChange: (text: string) => void
  /** Takes the focus when it appears: what was just added is typed next. */
  focused?: boolean
  /** Only if no visible label holds it. */
  label?: string
  placeholder?: string
  describedBy?: string
  /** What Enter («Siguiente» on the phone's keyboard) does instead of saving the sheet. */
  onEnter?: () => void
}) {
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (focused) field.current?.focus()
  }, [focused])
  return (
    <input
      ref={field}
      aria-label={label}
      aria-describedby={describedBy}
      inputMode="decimal"
      enterKeyHint={onEnter ? 'next' : undefined}
      value={value}
      placeholder={placeholder}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !onEnter) return
        e.preventDefault()
        e.stopPropagation()
        onEnter()
      }}
      className={`${fieldClass} figures text-right`}
    />
  )
}

// ── Stock ──────────────────────────────────────────────────────────────────────────────────────

export function Stock({
  ingredient: i,
  model,
  onMove,
  onSales,
}: {
  ingredient: IngredientView
  model: InventoryModel
  onMove: (type: MovementDraft['type'], warehouseId: string) => void
  /** Its movements, only what was sold. */
  onSales: () => void
}) {
  const nameOf = (id: string) => model.warehouses.find((w) => w.id === id)?.name ?? 'Bodega'
  return (
    <>
      {i.low && !i.negative && (
        <p className="mb-3">
          <Label tone="progress" icon="warning">
            Bajo el mínimo de {quantityText(i.minimum, i.unit)}
          </Label>
        </p>
      )}
      {!i.active && <Note>Archivado: vuelve a usarlo en «Datos» para registrar movimientos.</Note>}
      <ul className="flex flex-col gap-3">
        {i.stocks.map((s) => (
          <li key={s.warehouseId} className="rounded-xl border border-divider p-4">
            <h3 className="font-semibold">{nameOf(s.warehouseId)}</h3>
            {s.byHand === null ? (
              <>
                {s.quantity < 0 ? (
                  <div className="mb-3 rounded-lg bg-progress-soft p-3 text-progress-text">
                    <p>
                      Ya se vendieron {bothUnits(-s.quantity, i)}. Escribe lo que hay ahora; no le
                      sumes lo vendido.
                    </p>
                    <Button className="mt-2" onClick={onSales}>
                      Ver qué se vendió
                    </Button>
                  </div>
                ) : (
                  <p className="mb-3 text-muted">Todavía no has dicho cuánto hay.</p>
                )}
                <Button
                  variant="main"
                  disabled={!i.active}
                  onClick={() => onMove('initial', s.warehouseId)}
                >
                  {COUNT_NAME}
                </Button>
              </>
            ) : (
              <>
                <dl className="mb-3">
                  <dt className="text-sm text-muted">Cuánto hay</dt>
                  <dd className="figures text-xl font-semibold">{bothUnits(s.quantity, i)}</dd>
                  <dt className="mt-2 text-sm text-muted">Costo</dt>
                  <dd className="figures">
                    {averageText(s.average, i)}
                    {s.average && (
                      <span className="block text-sm text-muted">
                        {/* Until purchases exist (2.4) it is never their average. */}
                        Costo que escribiste.
                        {s.quantity > 0 &&
                          ` Todo lo que hay vale ${pesos(pesosPerUnit({ n: BigInt(s.value), d: 1n }, 1))}.`}
                      </span>
                    )}
                  </dd>
                </dl>
                {s.quantity < 0 && (
                  <div className="mb-3 rounded-lg bg-alert-soft p-3 text-alert-text">
                    <p>
                      <strong>En negativo.</strong> {NEGATIVE_TEXT}
                    </p>
                    <Button className="mt-2" onClick={onSales}>
                      Ver qué se vendió
                    </Button>
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="main"
                    disabled={!i.active}
                    onClick={() => onMove('count', s.warehouseId)}
                  >
                    {COUNT_NAME}
                  </Button>
                  <Button disabled={!i.active} onClick={() => onMove('adjustment', s.warehouseId)}>
                    Hay menos o hay más
                  </Button>
                  <Button
                    disabled={!i.active}
                    onClick={() => onMove('cost_adjustment', s.warehouseId)}
                  >
                    {s.average ? 'Corregir costo' : 'Escribir costo'}
                  </Button>
                </div>
                <p className="mt-2 text-sm text-muted">
                  Al contar escribes lo que ves y Faro calcula la diferencia. «Hay menos o hay más»
                  es para algo que se dañó o se gastó, con su motivo.
                </p>
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  )
}

const REASONS: Record<'adjustment' | 'cost_adjustment', readonly string[]> = {
  adjustment: ['Se dañó', 'Consumo interno', 'Error al registrar'],
  cost_adjustment: ['Error al registrar'],
}

export function MovementForm({
  ingredient: i,
  model,
  draft: d,
  news = null,
  patch,
  onBack,
}: {
  ingredient: IngredientView
  model: InventoryModel
  draft: MovementDraft
  /** The stock moved while this was being typed. */
  news?: News
  patch: (p: Partial<MovementDraft>) => void
  onBack: () => void
}) {
  const stock = i.stocks.find((s) => s.warehouseId === d.warehouseId)
  const warehouse = model.warehouses.find((w) => w.id === d.warehouseId)?.name ?? ''
  const lost = lostNotice(d, i)
  const quantity = movedQuantity(d, i.factor)
  const before = stock?.quantity ?? 0
  const counting = d.type === 'initial' || d.type === 'count'
  const after = counting
    ? quantity
    : quantity === null
      ? null
      : before + (d.takes ? -quantity : quantity)
  /** The sales moved it since the form opened (someone's movement is `news`). */
  const sold = before !== d.seenQuantity
  const by = news === 'other' || news === 'unknown' ? news : sold && !news ? 'sales' : null
  const notice = d.type === 'count' && by ? countNotice(after, d, i, by) : null
  const preview =
    after === null || notice
      ? null
      : d.type === 'count'
        ? countText(after, d, i)
        : `${d.type === 'initial' ? 'Son' : 'Queda en'} ${previewText(after, i)}`
  const doubt = d.type === 'cost_adjustment' ? null : quantityDoubt(d, i)
  const buys = purchaseWord(i.purchaseUnit)
  // On a phone the question would come out under the footer: it scrolls into sight.
  const question = useRef<HTMLDivElement>(null)
  const asks = doubt !== null
  useEffect(() => {
    if (asks) question.current?.scrollIntoView({ block: 'nearest' })
  }, [asks])
  const told = useRef<HTMLParagraphElement>(null)
  const moved = notice !== null
  useEffect(() => {
    if (moved) told.current?.scrollIntoView({ block: 'nearest' })
  }, [moved])
  return (
    <>
      <Button variant="ghost" icon="back" className="-ml-3 mb-2" onClick={onBack}>
        Volver
      </Button>
      <h3 className="text-lg font-semibold">{formName(d.type)}</h3>
      <p className="mb-4 text-muted">
        {warehouse}
        {d.type !== 'initial' && ` · hay ${bothUnits(before, i)}`}
      </p>
      {notice && (
        <>
          <p ref={told} className="mb-4 rounded-lg bg-progress-soft p-3 text-progress-text">
            {notice}
          </p>
          <Announce text={notice} />
        </>
      )}
      {!news && d.type === 'adjustment' && sold && (
        <p role="status" className="mb-4 rounded-lg bg-progress-soft p-3 text-progress-text">
          Las ventas cambiaron lo que hay: antes {bothUnits(d.seenQuantity, i)}, ahora{' '}
          {bothUnits(before, i)}. Revisa antes de guardar.
        </p>
      )}
      {news && !notice && (
        <p role="status" className="mb-4 rounded-lg bg-progress-soft p-3 text-progress-text">
          {news === 'checking'
            ? 'Cambió cuánto hay. Revisando quién lo registró…'
            : `${news === 'other' ? 'Otra persona registró un movimiento' : 'Cambió cuánto hay'} mientras escribías: ahora hay ${bothUnits(before, i)}. Revisa antes de guardar.`}
        </p>
      )}
      {counting && model.stuck > 0 && (
        <p role="status" className="mb-4 rounded-lg bg-progress-soft p-3 text-progress-text">
          {stuckNotice(model.stuck)}
        </p>
      )}
      {lost && (
        <p role="status" className="mb-4 rounded-lg bg-progress-soft p-3 text-progress-text">
          {lost}
        </p>
      )}
      {d.type === 'cost_adjustment' && (
        <Note>
          Es solo para corregir un costo mal escrito: cambia el valor de todo lo que ya hay. Si el
          proveedor subió el precio, déjalo como está: lo que tienes lo compraste al precio de
          antes. Faro todavía no registra compras.
        </Note>
      )}
      {d.type === 'adjustment' && (
        <p className="mb-4 text-muted">
          Para daños, consumo interno o corregir un error. Si contaste, usa «{COUNT_NAME}».
        </p>
      )}
      {d.type === 'initial' && before < 0 && (
        <p className="mb-4 rounded-lg bg-progress-soft p-3 text-progress-text">
          Ya se vendieron {bothUnits(-before, i)}. Escribe lo que hay ahora; no le sumes lo vendido.
        </p>
      )}
      {d.type === 'adjustment' && (
        <Group label="Qué pasó" single className="mb-4 grid grid-cols-2 gap-2">
          <Option radio shape="card" selected={d.takes} onChoose={() => patch({ takes: true })}>
            Hay menos
          </Option>
          <Option radio shape="card" selected={!d.takes} onChoose={() => patch({ takes: false })}>
            Hay más
          </Option>
        </Group>
      )}
      {d.type !== 'cost_adjustment' && (
        <div className="mb-4">
          {i.factor !== THOUSANDTHS && (
            <Group label="En qué lo escribes" single className="mb-2 flex flex-wrap gap-2">
              <Option radio selected={d.inPurchase} onChoose={() => patch({ inPurchase: true })}>
                {i.purchaseUnit}
              </Option>
              <Option radio selected={!d.inPurchase} onChoose={() => patch({ inPurchase: false })}>
                {UNITS.find((u) => u.unit === i.unit)?.name}
              </Option>
            </Group>
          )}
          <Field label={counting ? 'Cuánto contaste' : d.takes ? 'Cuánto menos' : 'Cuánto más'}>
            <QuantityInput
              focused={counting}
              value={d.quantity}
              onChange={(text) =>
                patch({ quantity: text, quantityAs: presentationOf(i), lostQuantity: null })
              }
            />
          </Field>
          {doubt && (
            <div
              ref={question}
              className="-mt-2 rounded-lg bg-progress-soft p-3 text-progress-text"
            >
              <p role="status" className="mb-2 font-semibold">
                ¿{doubt.map((x) => x.text).join(' o ')}?
              </p>
              <div className="flex flex-wrap gap-2">
                {doubt.map((x) => (
                  <Button key={x.typed} onClick={() => patch({ quantity: x.typed })}>
                    {x.text}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {!doubt && preview !== null && d.quantity.trim() !== '' && (
            <>
              <p className="figures -mt-2 font-semibold">{preview}</p>
              <Announce text={preview} />
            </>
          )}
          {counting && (
            <p className="mt-2 text-sm text-muted">
              Las ventas que la caja todavía no ha subido se restan cuando lleguen.
            </p>
          )}
        </div>
      )}
      {(d.type === 'initial' || d.type === 'cost_adjustment') && (
        <Field label={`Cuánto cuesta cada ${buys}${d.type === 'initial' ? ' (si lo sabes)' : ''}`}>
          <input
            inputMode="numeric"
            className={`${fieldClass} figures text-right`}
            value={d.cost}
            placeholder="$"
            onChange={(e) =>
              patch({ cost: e.target.value, costAs: presentationOf(i), lostCost: null })
            }
          />
        </Field>
      )}
      {(d.type === 'adjustment' || d.type === 'cost_adjustment') && (
        <div>
          <Field label="Motivo">
            <input
              className={fieldClass}
              value={d.reason}
              maxLength={200}
              onChange={(e) => patch({ reason: e.target.value })}
            />
          </Field>
          <Group label="Motivos frecuentes" className="-mt-2 mb-4 flex flex-wrap gap-2">
            {REASONS[d.type].map((r) => (
              <Option key={r} selected={d.reason === r} onChoose={() => patch({ reason: r })}>
                {r}
              </Option>
            ))}
          </Group>
        </div>
      )}
      <p className="text-sm text-muted">
        {counting
          ? 'Esto queda registrado con tu nombre y la hora. Para corregirlo, cuenta otra vez.'
          : d.type === 'cost_adjustment'
            ? 'Esto queda registrado con tu nombre y la hora. Para corregirlo, corrige el costo otra vez.'
            : 'Esto queda registrado. Para corregirlo, haz otro ajuste.'}
      </p>
    </>
  )
}

// ── History ────────────────────────────────────────────────────────────────────────────────────

const KINDS: readonly { kind: HistoryKind; name: string }[] = [
  { kind: 'all', name: 'Todos' },
  { kind: 'by_hand', name: 'Ajustes y conteos' },
  { kind: 'sales', name: 'Ventas' },
  { kind: 'returns', name: 'Devoluciones y mermas' },
]

export function History({
  api,
  ingredient: i,
  model,
  timeZone,
  first = 'all',
}: {
  api: Pick<InventoryApi, 'stockMovements'>
  ingredient: IngredientView
  model: InventoryModel
  timeZone: string
  /** What part of it to open with. */
  first?: HistoryKind
}) {
  const [kind, setKind] = useState(first)
  const [movements, setMovements] = useState<StockMovement[]>([])
  const [more, setMore] = useState(true)
  const [reading, setReading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  /** The last read asked for: an older answer, or another filter's, is ignored. */
  const latest = useRef(0)
  const id = i.id
  const read = useCallback(
    async (before?: number) => {
      const mine = ++latest.current
      setReading(true)
      setError(null)
      if (before === undefined) setMovements([])
      try {
        const page = await api.stockMovements(id, before, undefined, kind)
        if (mine !== latest.current) return
        setMovements((m) => (before === undefined ? page.movements : [...m, ...page.movements]))
        setMore(page.more)
      } catch (e) {
        if (mine !== latest.current) return
        setError(e instanceof Error ? e.message : 'No se pudieron leer los movimientos.')
      }
      setReading(false)
    },
    [api, id, kind],
  )
  useEffect(() => {
    void read()
  }, [read])
  const several = model.warehouses.length > 1
  return (
    <>
      <Group label="Qué movimientos ver" className="mb-3 flex flex-wrap gap-2">
        {KINDS.map((k) => (
          <Option key={k.kind} selected={k.kind === kind} onChoose={() => setKind(k.kind)}>
            {k.name}
          </Option>
        ))}
      </Group>
      {movementDays(movements, timeZone).map((day) => (
        <section key={day.movements[0]?.sequence} aria-label={day.name}>
          <h3 className="mt-4 border-b border-divider pb-1 text-sm font-semibold text-muted first-letter:uppercase">
            {day.name}
          </h3>
          <ul className="flex flex-col">
            {day.movements.map((m) => (
              <li key={m.sequence} className="border-b border-divider py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-semibold">{movementName(m.type)}</span>
                  <span className="figures shrink-0">{movedText(m, i)}</span>
                </div>
                {m.order && <p>{orderText(m.order)}</p>}
                {m.reason && <p>{m.order ? `Motivo: ${m.reason}` : m.reason}</p>}
                {movementNote(m) && <p className="text-sm text-muted">{movementNote(m)}</p>}
                <p className="text-sm text-muted">
                  {[
                    timeOf(m.at, timeZone),
                    m.user ?? 'Sistema',
                    // It is read without its waste: what was left in between was never so.
                    m.to_waste ? '' : `quedaron ${quantityText(m.quantity_after, i.unit)}`,
                    several ? model.warehouses.find((w) => w.id === m.warehouse_id)?.name : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {error ? (
        <div className="flex flex-col items-start gap-2 pt-3" role="alert">
          <span className="text-alert-text">{error}</span>
          <Button onClick={() => void read(movements.at(-1)?.sequence)}>Intentar de nuevo</Button>
        </div>
      ) : reading ? (
        <p role="status" className="pt-3 text-muted">
          Leyendo los movimientos…
        </p>
      ) : movements.length === 0 ? (
        <p role="status" className="text-muted">
          {kind === 'all'
            ? 'Todavía no tiene movimientos.'
            : 'No tiene movimientos de estos. Escoge «Todos» para ver los demás.'}
        </p>
      ) : (
        more && (
          <Button className="mt-3" onClick={() => void read(movements.at(-1)?.sequence)}>
            Ver más antiguos
          </Button>
        )
      )}
    </>
  )
}
