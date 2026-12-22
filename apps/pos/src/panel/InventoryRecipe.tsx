import { type BaseUnit, unitName } from '@pos/core'
import { useMemo, useState } from 'react'
import { Field, SaveFooter, usePanel } from '../floor/editor-parts'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { pesos } from '../ui/format'
import { Group, Option } from '../ui/Options'
import { SidePanel } from '../ui/SidePanel'
import { search } from '../ui/search'
import { QuantityInput, SmallField } from './InventoryIngredient'
import {
  copiedFrom,
  type DishView,
  draftCost,
  type InventoryModel,
  marginOf,
  newRecipe,
  percentText,
  type RecipeLineDraft,
  recipeData,
  recipeDraft,
} from './inventory'
import type { InventoryActions } from './PanelInventory'
import { useDraft } from './useDraft'

// A recipe's sheet (task 2.2): what a dish, a size, an option or a sub-recipe takes, with what it
// costs and leaves while it is typed.

export type RecipeTargetView =
  | { kind: 'dish'; id: string }
  /** Null: a new one. */
  | { kind: 'sub_recipe'; id: string | null }

/** What a line can be: an ingredient or another sub-recipe. */
interface Pick {
  id: string
  type: 'ingredient' | 'sub_recipe'
  name: string
  unit: BaseUnit
  active: boolean
}

const picksOf = (model: InventoryModel): Pick[] => [
  ...model.ingredients.map((i) => ({ ...i, type: 'ingredient' as const })),
  ...model.subRecipes.map((s) => ({ ...s, type: 'sub_recipe' as const })),
]

export function RecipeSheet({
  target,
  model,
  actions,
  onClose,
}: {
  target: RecipeTargetView
  model: InventoryModel
  actions: InventoryActions
  onClose: () => void
}) {
  const dish =
    target.kind === 'dish'
      ? ([...model.dishes, ...model.options].find((d) => d.id === target.id) ?? null)
      : null
  const sub =
    target.kind === 'sub_recipe' ? (model.subRecipes.find((s) => s.id === target.id) ?? null) : null
  // If someone else made this dish's recipe meanwhile, `saved` brings it: the draft joins it.
  const saved = useMemo(
    () =>
      dish?.recipe ? recipeDraft(dish.recipe) : sub ? recipeDraft(sub.recipe, sub.active) : null,
    [dish, sub],
  )
  const [initial] = useState(
    () => saved ?? (dish ? newRecipe(dish.target, dish.id) : newRecipe('sub_recipe', null)),
  )
  const { draft: d, patch, noChanges } = useDraft(initial, saved)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  const panel = usePanel(noChanges, onClose)

  const picks = useMemo(() => picksOf(model), [model])
  const pickOf = (id: string) => picks.find((p) => p.id === id)
  const nameOf = (id: string) => pickOf(id)?.name ?? 'un insumo'
  const ready = recipeData(d, nameOf)
  const costed = draftCost(d, model.costs)
  const isSub = d.target === 'sub_recipe'
  const isOption = d.target === 'modifier'
  const title = dish?.name ?? sub?.name ?? 'Nueva sub-receta'
  const changeLine = (id: string, p: Partial<RecipeLineDraft>) =>
    patch({ items: d.items.map((x) => (x.id === id ? { ...x, ...p } : x)) })

  return (
    <SidePanel
      opened
      title={title}
      onClose={panel.close}
      footer={
        <SaveFooter
          issues={ready.issue && d.active ? [ready.issue] : []}
          noChanges={noChanges}
          error={error}
          onSave={async () => {
            // Taking a recipe away does not need its lines to be right.
            const data =
              ready.data ?? (saved ? { ...recipeData(saved, nameOf).data, active: false } : null)
            if (!data) return
            const why = await actions.edit(
              'inventory.recipe',
              data,
              d.active
                ? `Guardaste la receta de ${isSub ? d.name.trim() : title}`
                : 'Quitaste la receta',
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
      {!d.active && (
        <p className="mb-4 rounded-xl bg-neutral-soft p-3 text-neutral-text">
          {isSub
            ? 'Archivada: no se puede usar en recetas.'
            : 'Al guardar, queda sin receta. Lo que tenía se conserva en el historial.'}
        </p>
      )}
      <Intro dish={dish} />
      {dish?.inherited && d.items.length === 0 && (
        <Button
          className="mb-4"
          onClick={() => dish.inherited && patch(copiedFrom(dish.inherited))}
        >
          Empezar con la receta del producto
        </Button>
      )}
      {isSub && (
        <>
          <Field label="Nombre">
            <input
              className={fieldClass}
              value={d.name}
              maxLength={80}
              placeholder="Salsa de tomate"
              onChange={(e) => patch({ name: e.target.value })}
            />
          </Field>
          <div className="mb-4">
            <p className="mb-1 font-semibold">Se mide en</p>
            <Group label="Se mide en" single className="flex flex-wrap gap-2">
              {(['g', 'ml', 'unit'] as const).map((u) => (
                <Option key={u} radio selected={d.unit === u} onChoose={() => patch({ unit: u })}>
                  {{ g: 'Gramos', ml: 'Mililitros', unit: 'Unidades' }[u]}
                </Option>
              ))}
            </Group>
          </div>
        </>
      )}

      <h3 className="mb-1 font-semibold">{isOption ? 'Qué insumos cambia' : 'Qué lleva'}</h3>
      <ul className="mb-2 flex flex-col">
        {d.items.map((x, at) => (
          <Line
            key={x.id}
            line={x}
            pick={pickOf(x.id)}
            pesos={costed?.lines[at] ?? null}
            option={isOption}
            fresh={x.id === added}
            onChange={(p) => changeLine(x.id, p)}
            onRemove={() => patch({ items: d.items.filter((y) => y.id !== x.id) })}
          />
        ))}
      </ul>
      <AddLine
        picks={picks.filter(
          (p) => p.active && p.id !== d.id && !d.items.some((x) => x.id === p.id),
        )}
        empty={picks.length === 0}
        onAdd={(p) => {
          setAdded(p.id)
          patch({
            items: [...d.items, { id: p.id, type: p.type, quantity: '', takes: false, waste: '' }],
          })
        }}
      />
      {!isOption && (
        <Field
          label={
            isSub ? `Con eso salen (${unitName(d.unit)})` : 'Con eso salen (porciones que vendes)'
          }
        >
          <QuantityInput value={d.yield} onChange={(text) => patch({ yield: text })} />
        </Field>
      )}

      {d.items.length > 0 && (
        <Cost model={model} dish={dish} costed={costed} sub={isSub} nameOf={nameOf} />
      )}

      {saved && (
        <Button className="mt-4" onClick={() => patch({ active: !d.active })}>
          {d.active
            ? isSub
              ? 'Archivar esta sub-receta'
              : 'Quitar esta receta'
            : isSub
              ? 'Volver a usarla'
              : 'Dejar la receta'}
        </Button>
      )}
    </SidePanel>
  )
}

function Intro({ dish }: { dish: DishView | null }) {
  const text = !dish
    ? null
    : dish.target === 'modifier'
      ? 'Esta opción suma o quita insumos a una porción del plato que la lleve. Si no cambia nada, déjala sin receta.'
      : dish.inherited
        ? 'Hoy usa la receta del producto. Si le haces una propia, este tamaño usa la suya.'
        : !dish.sold
          ? 'Sirve para todos los tamaños que no tengan una receta propia.'
          : null
  return text && <p className="mb-4 text-muted">{text}</p>
}

function Line({
  line,
  pick,
  pesos: cost,
  option,
  fresh,
  onChange,
  onRemove,
}: {
  line: RecipeLineDraft
  pick: Pick | undefined
  pesos: number | null
  option: boolean
  /** Just added: its quantity takes the focus. */
  fresh: boolean
  onChange: (p: Partial<RecipeLineDraft>) => void
  onRemove: () => void
}) {
  const name = pick?.name ?? 'Insumo que ya no está'
  const unit = pick ? unitName(pick.unit) : ''
  return (
    <li className="border-b border-border py-3">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 font-semibold">
          {name}
          {line.type === 'sub_recipe' && (
            <span className="block text-sm font-normal text-muted">Sub-receta</span>
          )}
          {pick && !pick.active && (
            <span className="block text-sm font-normal text-alert-text">
              Archivado: quítalo de la receta
            </span>
          )}
        </span>
        {cost !== null && <span className="figures">{pesos(cost)}</span>}
        <Button variant="ghost" icon="close" aria-label={`Quitar ${name}`} onClick={onRemove} />
      </div>
      {option && (
        <Group label={`Qué hace con ${name}`} single className="mb-2 flex gap-2">
          <Option radio selected={!line.takes} onChoose={() => onChange({ takes: false })}>
            Agrega
          </Option>
          <Option radio selected={line.takes} onChoose={() => onChange({ takes: true })}>
            Quita
          </Option>
        </Group>
      )}
      <div className="flex gap-2">
        <SmallField label={`Cantidad (${unit})`} className="flex-1">
          <QuantityInput
            label={`Cantidad de ${name} en ${unit}`}
            value={line.quantity}
            focused={fresh}
            onChange={(quantity) => onChange({ quantity })}
          />
        </SmallField>
        <SmallField label={'Merma (%)'} className="w-32">
          <QuantityInput
            label={`Merma de ${name} en porcentaje`}
            value={line.waste}
            placeholder="0"
            onChange={(waste) => onChange({ waste })}
          />
        </SmallField>
      </div>
    </li>
  )
}

/** How many matches the search shows: the rest come up by typing more. */
const MATCHES = 8

function AddLine({
  picks,
  empty,
  onAdd,
}: {
  picks: readonly Pick[]
  /** There is nothing to pick from yet. */
  empty: boolean
  onAdd: (p: Pick) => void
}) {
  const [text, setText] = useState('')
  if (empty)
    return (
      <p className="mb-4 text-muted">
        Todavía no hay insumos: créalos primero en la pestaña Insumos.
      </p>
    )
  const found = text.trim() ? search(picks, text, (p) => p.name).slice(0, MATCHES) : []
  return (
    <div className="mb-4">
      <label>
        <span className="sr-only">Agregar un insumo</span>
        <input
          type="search"
          value={text}
          placeholder="Agregar un insumo o sub-receta"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter adds the first match; it never saves the recipe from here.
            if (e.key !== 'Enter') return
            e.preventDefault()
            e.stopPropagation()
            const first = found[0]
            if (!first) return
            onAdd(first)
            setText('')
          }}
          className={fieldClass}
        />
      </label>
      {text.trim() !== '' && (
        <ul className="mt-1 rounded-xl border border-border">
          {found.length === 0 && <li className="p-3 text-muted">No hay insumos con ese nombre.</li>}
          {found.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
                onClick={() => {
                  onAdd(p)
                  setText('')
                }}
              >
                <span className="flex-1 font-semibold">{p.name}</span>
                <span className="text-sm text-muted">
                  {p.type === 'sub_recipe' ? 'Sub-receta' : unitName(p.unit)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** What it costs and leaves, with the single rounding of docs/DINERO.md. */
function Cost({
  model,
  dish,
  costed,
  sub,
  nameOf,
}: {
  model: InventoryModel
  dish: DishView | null
  costed: ReturnType<typeof draftCost>
  sub: boolean
  nameOf: (id: string) => string
}) {
  if (!costed) return null
  const { cost } = costed
  const margin = dish?.sold ? marginOf(dish, cost, model.mode) : null
  const row = (name: string, value: string, strong = false) => (
    <div className={`flex justify-between gap-3 ${strong ? 'text-lg font-semibold' : ''}`}>
      <dt>{name}</dt>
      <dd className="figures">{value}</dd>
    </div>
  )
  return (
    <section
      aria-label="Costo"
      className="rounded-2xl border border-border bg-surface-2 p-4"
      aria-live="polite"
    >
      {cost.pesos === null ? (
        <p>
          Para saber cuánto cuesta, falta el costo de{' '}
          <strong>{cost.missing.map(nameOf).join(', ')}</strong>. Se escribe en Insumos.
        </p>
      ) : (
        <dl className="flex flex-col gap-1">
          {row(
            sub
              ? 'Toda la preparación cuesta'
              : dish?.target === 'modifier'
                ? 'Cambia el costo en'
                : 'La porción cuesta',
            pesos(cost.pesos),
            true,
          )}
          {dish?.target === 'modifier' && row('Se cobra', pesos(dish.price))}
          {dish && margin && (
            <>
              {row('Precio en la carta', pesos(dish.price))}
              {row('Precio sin impuesto', pesos(margin.netPrice))}
              {row('Te deja', pesos(margin.margin), true)}
              {margin.costPercent !== null &&
                row('Se va en insumos', percentText(margin.costPercent))}
            </>
          )}
        </dl>
      )}
    </section>
  )
}
