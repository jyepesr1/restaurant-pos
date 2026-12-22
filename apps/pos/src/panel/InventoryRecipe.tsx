import { type BaseUnit, readQuantity, unitName } from '@pos/core'
import { type RefObject, useId, useMemo, useRef, useState } from 'react'
import { LockNotice } from '../floor/EditLock'
import { Field, SaveFooter, usePanel } from '../floor/editor-parts'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { pesos } from '../ui/format'
import { Group, Option } from '../ui/Options'
import { SidePanel } from '../ui/SidePanel'
import { search } from '../ui/search'
import { useNotify } from '../ui/toasts'
import { QuantityInput, SmallField } from './InventoryIngredient'
import {
  copiedFrom,
  type DishView,
  draftCost,
  type InventoryModel,
  isPriced,
  marginOf,
  newRecipe,
  percentText,
  type RecipeLineDraft,
  recipeData,
  recipeDraft,
  TOO_LARGE,
  typedQuantity,
  UNIT_WORDS,
} from './inventory'
import {
  Announce,
  ChangedNotice,
  type InventoryActions,
  type Undo,
  usedNotice,
} from './PanelInventory'
import { useDraft } from './useDraft'

// A recipe's sheet (task 2.2): what a dish, a size, an option or a sub-recipe takes, with what it
// costs and leaves while it is typed.

export type RecipeTargetView =
  | { kind: 'dish'; id: string }
  /** Null: a new one. */
  | { kind: 'sub_recipe'; id: string | null }

/** What a line can be: an ingredient or another sub-recipe. */
export interface Choice {
  id: string
  type: 'ingredient' | 'sub_recipe'
  name: string
  unit: BaseUnit
  active: boolean
}

const picksOf = (model: InventoryModel): Choice[] => [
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
  const { draft: d, patch, noChanges, changed } = useDraft(initial, saved)
  const [error, setError] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  const notify = useNotify()
  const finder = useRef<HTMLInputElement>(null)
  // The recipe that was here when the sheet opened, or that came later: if someone takes it away
  // meanwhile, saving would put it back without anybody seeing it. It asks first.
  const had = useRef(saved)
  const [back, setBack] = useState(false)
  if (saved) had.current = saved
  const taken = had.current !== null && saved === null && !back
  // The lines that were saved some time while the sheet was open: one that is not any more, and is
  // still here because this person changed it, was taken out by someone else.
  const known = useRef(new Set<string>())
  for (const x of saved?.items ?? []) known.current.add(x.id)
  const outside = (id: string) =>
    saved !== null && known.current.has(id) && !saved.items.some((x) => x.id === id)
  const panel = usePanel(noChanges && !(back && saved === null), onClose)

  const picks = useMemo(() => picksOf(model), [model])
  const pickOf = (id: string) => picks.find((p) => p.id === id)
  const nameOf = (id: string) => pickOf(id)?.name ?? 'un insumo'
  const ready = recipeData(d, nameOf)
  const costed = draftCost(d, model.costs)
  const isSub = d.target === 'sub_recipe'
  const isOption = d.target === 'modifier'
  const title = dish?.name ?? sub?.name ?? 'Nueva sub-receta'
  const changeLine = (id: string, p: Partial<RecipeLineDraft>) =>
    patch((now) => ({ items: now.items.map((x) => (x.id === id ? { ...x, ...p } : x)) }))
  const removeLine = (line: RecipeLineDraft, at: number) => {
    patch((now) => ({ items: now.items.filter((x) => x.id !== line.id) }))
    notify(`Quitaste ${nameOf(line.id)} de la receta`, () =>
      patch((now) =>
        now.items.some((x) => x.id === line.id)
          ? {}
          : { items: [...now.items.slice(0, at), line, ...now.items.slice(at)] },
      ),
    )
  }
  const save = async () => {
    // Taking a recipe away does not need its lines to be right.
    const before = saved ? recipeData(saved, nameOf).data : null
    const data = d.active ? ready.data : before && { ...before, active: false }
    if (!data) return
    const name = isSub ? d.name.trim() || title : `la receta de ${title}`
    const undo: Undo | undefined =
      before && before.active !== data.active
        ? [{ operation: 'inventory.recipe', data: before }]
        : undefined
    const why = await actions.edit(
      'inventory.recipe',
      data,
      isSub
        ? usedNotice(name, saved?.active ?? true, d.active)
        : d.active
          ? `Guardaste ${name}`
          : `Quitaste ${name}`,
      undo,
    )
    setError(why)
    if (!why) onClose()
  }

  return (
    <SidePanel
      opened
      title={title}
      onClose={panel.close}
      locked={actions.lock && <LockNotice lock={actions.lock} />}
      lockFields={false}
      lockFooter={false}
      footer={
        <SaveFooter
          locked={actions.lock !== null}
          issues={
            taken
              ? ['Otra persona quitó esta receta: decide arriba si la vuelves a poner']
              : ready.issue && d.active
                ? [ready.issue]
                : []
          }
          noChanges={noChanges && !(back && saved === null)}
          error={taken ? null : error}
          onSave={save}
          confirmingClose={panel.confirming}
          onContinue={panel.proceed}
          onDiscard={onClose}
        />
      }
    >
      {taken && (
        <div className="mb-4 rounded-xl bg-progress-soft p-3 text-progress-text">
          <p role="status" className="mb-2">
            Otra persona quitó esta receta mientras la tenías abierta. Lo que ves es lo que había y
            lo que escribiste.
          </p>
          <Button
            onClick={() => {
              setError(null)
              setBack(true)
            }}
          >
            Volver a poner la receta
          </Button>
        </div>
      )}
      <ChangedNotice shown={changed && !error && !taken} />
      {!d.active && (
        <p className="mb-4 rounded-xl bg-neutral-soft p-3 text-neutral-text">
          {isSub
            ? 'Archivada: no sale al armar recetas. Lo que lleva se conserva.'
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
            outside={outside(x.id)}
            onChange={(p) => changeLine(x.id, p)}
            onNext={() => finder.current?.focus()}
            onRemove={() => removeLine(x, at)}
          />
        ))}
      </ul>
      <AddLine
        field={finder}
        picks={picks.filter(
          (p) => p.active && p.id !== d.id && !d.items.some((x) => x.id === p.id),
        )}
        empty={picks.length === 0}
        onAdd={(p, quantity) => {
          // With its quantity already typed, the search keeps the focus for the next one.
          setAdded(quantity === '' ? p.id : null)
          patch((now) => ({
            items: [...now.items, { id: p.id, type: p.type, quantity, takes: false, waste: '' }],
          }))
        }}
      />
      {!isOption && (
        <Field
          label={isSub ? `Cuánto sale en total (${UNIT_WORDS[d.unit]})` : 'Cuántas porciones salen'}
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
              : 'Volver a poner la receta'}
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

export function Line({
  line,
  pick,
  pesos: cost,
  option,
  fresh,
  outside = false,
  onChange,
  onNext,
  onRemove,
}: {
  line: RecipeLineDraft
  pick: Choice | undefined
  pesos: number | null
  option: boolean
  /** Just added: its quantity takes the focus. */
  fresh: boolean
  /** Someone else took it out of the saved recipe; here it stays because it was changed. */
  outside?: boolean
  onChange: (p: Partial<RecipeLineDraft>) => void
  /** Its quantity is ready: back to the search, for the next one. */
  onNext: () => void
  onRemove: () => void
}) {
  const name = pick?.name ?? 'Insumo que ya no está'
  const unit = pick ? UNIT_WORDS[pick.unit] : ''
  // Few ingredients lose anything: the field is behind a button until it is needed.
  const [waste, setWaste] = useState(false)
  const showsWaste = waste || line.waste.trim() !== ''
  const help = useId()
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
          {outside && (
            <span className="block text-sm font-normal text-progress-text">
              Otra persona lo quitó. Si ya no va, quítalo también.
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
      <div className="flex items-end gap-2">
        <SmallField label={`Cuánto lleva (${unit})`} className="flex-1">
          <QuantityInput
            label={`Cuánto lleva de ${name}, en ${unit}`}
            value={line.quantity}
            focused={fresh}
            onEnter={onNext}
            onChange={(quantity) => onChange({ quantity })}
          />
        </SmallField>
        {showsWaste ? (
          <SmallField label="Merma (%)" className="w-32">
            <QuantityInput
              label={`Merma de ${name}, en porcentaje`}
              describedBy={help}
              value={line.waste}
              focused={waste}
              placeholder="0"
              onEnter={onNext}
              onChange={(text) => {
                setWaste(true)
                onChange({ waste: text })
              }}
            />
          </SmallField>
        ) : (
          <Button
            variant="ghost"
            aria-label={`Agregar merma de ${name}`}
            onClick={() => setWaste(true)}
          >
            + merma
          </Button>
        )}
      </div>
      {showsWaste && (
        <p id={help} className="mt-1 text-sm text-muted">
          Lo que se pierde al pelar, cortar o quemar.
        </p>
      )}
    </li>
  )
}

/** How many matches the search shows: the rest come up by typing more. */
const MATCHES = 8

const TYPED_UNITS: Record<string, BaseUnit> = { g: 'g', gr: 'g', ml: 'ml', u: 'unit' }

/**
 * «harina 250»: the ingredient and how much of it, in one go. A name that ends in a number («Harina
 * 000») is looked for whole first. `quantity` is empty if there is none.
 */
export function findChoices(
  picks: readonly Choice[],
  text: string,
): { found: Choice[]; quantity: string } {
  const find = (among: readonly Choice[], words: string) =>
    search(among, words, (p) => p.name).slice(0, MATCHES)
  if (!text.trim()) return { found: [], quantity: '' }
  const whole = find(picks, text)
  const m = /^(.*\S)\s+(\d[\d.,]*)\s*(g|gr|ml|u)?$/i.exec(text.trim())
  const read = m ? readQuantity(m[2] as string) : null
  if (whole.length > 0 || !m || !read) return { found: whole, quantity: '' }
  const unit = m[3] && TYPED_UNITS[m[3].toLowerCase()]
  return {
    found: find(unit ? picks.filter((p) => p.unit === unit) : picks, m[1] as string),
    quantity: typedQuantity(read),
  }
}

export function AddLine({
  field,
  picks,
  empty,
  onAdd,
}: {
  field: RefObject<HTMLInputElement | null>
  picks: readonly Choice[]
  /** There is nothing to pick from yet. */
  empty: boolean
  /** With the quantity, if it was typed too. */
  onAdd: (p: Choice, quantity: string) => void
}) {
  const [text, setText] = useState('')
  const help = useId()
  if (empty)
    return (
      <p className="mb-4 text-muted">
        Todavía no hay insumos: créalos primero en la pestaña Insumos.
      </p>
    )
  const { found, quantity } = findChoices(picks, text)
  const add = (p: Choice | undefined) => {
    if (!p) return
    onAdd(p, quantity)
    setText('')
    if (quantity !== '') field.current?.focus()
  }
  return (
    <div className="mb-4">
      <label>
        <span className="sr-only">Agregar un insumo o sub-receta</span>
        <input
          ref={field}
          type="search"
          value={text}
          placeholder="Agregar: harina 250"
          aria-describedby={help}
          enterKeyHint="next"
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter adds the first match; it never saves the recipe from here.
            if (e.key !== 'Enter') return
            e.preventDefault()
            e.stopPropagation()
            add(found[0])
          }}
          className={fieldClass}
        />
      </label>
      <p id={help} className="mt-1 text-sm text-muted">
        Escribe el insumo y cuánto lleva, y toca Enter para seguir con el otro.
      </p>
      {text.trim() !== '' && (
        <ul className="mt-1 rounded-xl border border-border">
          {found.length === 0 && (
            <li className="p-3 text-muted">
              No hay insumos con ese nombre. Créalo en la pestaña Insumos.
            </li>
          )}
          {found.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
                onClick={() => add(p)}
              >
                <span className="flex-1 font-semibold">{p.name}</span>
                <span className="text-sm text-muted">
                  {quantity !== ''
                    ? `${quantity} ${unitName(p.unit)}`
                    : p.type === 'sub_recipe'
                      ? 'Sub-receta'
                      : unitName(p.unit)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const listed = new Intl.ListFormat('es-CO', { type: 'conjunction' })

/** What it costs and leaves, with the single rounding of docs/DINERO.md. */
export function Cost({
  model,
  dish,
  costed,
  sub,
  nameOf,
}: {
  model: Pick<InventoryModel, 'mode'>
  dish: DishView | null
  costed: ReturnType<typeof draftCost>
  sub: boolean
  nameOf: (id: string) => string
}) {
  if (!costed) return null
  const { cost, waiting } = costed
  const box = 'rounded-2xl border border-border bg-surface-2 p-4'
  const names = (ids: readonly string[]) => listed.format(ids.map(nameOf))
  // Never a total with something missing: it would look like the dish costs less.
  const why = !cost
    ? `Falta la cantidad de ${names(waiting)}.`
    : cost.tooLarge
      ? `${TOO_LARGE}.`
      : cost.pesos === null
        ? `Falta el costo de ${names(cost.missing)}. Se escribe en Insumos.`
        : null
  if (!cost || cost.pesos === null || why)
    return (
      <section aria-label="Costo" className={box}>
        <p>{why}</p>
        <Announce text={why ?? ''} />
      </section>
    )
  const priced = dish !== null && isPriced(dish)
  const isOption = dish?.target === 'modifier'
  const margin = dish && priced ? marginOf(dish, cost, model.mode) : null
  const row = (name: string, value: string, strong = false) => (
    <div className={`flex justify-between gap-3 ${strong ? 'text-lg font-semibold' : ''}`}>
      <dt>{name}</dt>
      <dd className="figures">{value}</dd>
    </div>
  )
  const costs = sub
    ? 'Toda la preparación cuesta'
    : isOption
      ? 'Cambia el costo en'
      : 'La porción cuesta'
  return (
    <section aria-label="Costo" className={box}>
      <dl className="flex flex-col gap-1">
        {row(costs, pesos(cost.pesos), true)}
        {dish && priced && row(isOption ? 'Se cobra' : 'Precio en la carta', pesos(dish.price))}
        {margin && (
          <>
            {row('Precio sin impuesto', pesos(margin.netPrice))}
            {row('Te deja', pesos(margin.margin), true)}
            {margin.costPercent !== null &&
              row('Se va en insumos', percentText(margin.costPercent))}
          </>
        )}
      </dl>
      {margin && (
        <p className="mt-2 text-sm text-muted">
          Lo que queda del precio después de los insumos, sin descontar arriendo ni sueldos.
          {!isOption && ' No incluye las opciones.'}
        </p>
      )}
      {priced && !margin && (
        <p className="mt-2 text-sm text-muted">
          {isOption
            ? 'No se sabe cuánto te deja: los platos que la ofrecen no tienen todos el mismo impuesto.'
            : 'No se sabe cuánto te deja: el producto no tiene su impuesto. Revísalo en la carta.'}
        </p>
      )}
      <Announce
        text={`${costs} ${pesos(cost.pesos)}${margin ? `, te deja ${pesos(margin.margin)}` : ''}`}
      />
    </section>
  )
}
