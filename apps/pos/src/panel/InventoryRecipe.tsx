import { type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react'
import { LockNotice } from '../floor/EditLock'
import { Field, SaveFooter, usePanel } from '../floor/editor-parts'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { pesos } from '../ui/format'
import { Group, Option } from '../ui/Options'
import { SidePanel } from '../ui/SidePanel'
import { useNotify } from '../ui/toasts'
import { QuantityInput, SmallField } from './InventoryIngredient'
import {
  copiedFrom,
  type DishView,
  draftCost,
  type InventoryModel,
  isPriced,
  knownOf,
  lineOutdated,
  listed,
  marginOf,
  newRecipe,
  percentText,
  type RecipeDraft,
  type RecipeLineDraft,
  rebaseRecipe,
  recipeData,
  recipeDraft,
  type TaxUnknown,
  TOO_LARGE,
  UNIT_WORDS,
} from './inventory'
import {
  Announce,
  ChangedNotice,
  type InventoryActions,
  type Undo,
  usedNotice,
} from './PanelInventory'
import { type Choice, findChoices, type Unavailable } from './quick-line'
import { useDraft } from './useDraft'

export { findChoices } from './quick-line'

// A recipe's sheet (task 2.2): what a dish, a size, an option or a sub-recipe takes, with what it
// costs and leaves while it is typed.

export type RecipeTargetView =
  | { kind: 'dish'; id: string }
  /** Null: a new one. */
  | { kind: 'sub_recipe'; id: string | null }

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
  const known = useMemo(() => knownOf(model), [model])
  const saved = useMemo(
    () =>
      dish?.recipe
        ? recipeDraft(dish.recipe, known)
        : sub
          ? recipeDraft(sub.recipe, known, sub.active)
          : null,
    [dish, sub, known],
  )
  const [initial] = useState(
    () => saved ?? (dish ? newRecipe(dish.target, dish.id) : newRecipe('sub_recipe', null)),
  )
  const { draft: d, patch, noChanges, changed } = useDraft(initial, saved, rebaseRecipe)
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
  const lived = useRef(new Set<string>())
  for (const x of saved?.items ?? []) lived.current.add(x.id)
  const outside = (id: string) =>
    saved !== null && lived.current.has(id) && !saved.items.some((x) => x.id === id)
  const panel = usePanel(noChanges && !(back && saved === null), onClose)
  // Archived in the cloud: until it is used again nothing of it is saved, so nothing is edited.
  const archived = saved !== null && !saved.active && !d.active
  // A line can only be put back while the sheet is open: its notice goes with it.
  const notices = useRef<((() => void) | undefined)[]>([])
  useEffect(
    () => () => {
      for (const dismiss of notices.current) dismiss?.()
    },
    [],
  )

  const picks = useMemo(() => picksOf(model), [model])
  const pickOf = (id: string) => picks.find((p) => p.id === id)
  const { nameOf } = known
  const ready = recipeData(d, known)
  const costed = draftCost(d, model.costs, known)
  const isSub = d.target === 'sub_recipe'
  const isOption = d.target === 'modifier'
  const title = dish?.name ?? sub?.name ?? 'Nueva sub-receta'
  const changeLine = (id: string, p: Partial<RecipeLineDraft>) =>
    patch((now) => ({ items: now.items.map((x) => (x.id === id ? { ...x, ...p } : x)) }))
  const removeLine = (line: RecipeLineDraft, at: number) => {
    patch((now) => ({ items: now.items.filter((x) => x.id !== line.id) }))
    notices.current.push(
      notify(`Quitaste ${nameOf(line.id)} (falta Guardar)`, () =>
        patch((now) =>
          now.items.some((x) => x.id === line.id)
            ? {}
            : { items: [...now.items.slice(0, at), line, ...now.items.slice(at)] },
        ),
      ),
    )
  }
  const save = async () => {
    // Taking a recipe away does not need its lines to be right.
    const before = saved ? recipeData(saved, known).data : null
    const data = d.active ? ready.data : before && { ...before, active: false }
    if (!data || archived) return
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
              : archived && !noChanges
                ? ['Está archivada: toca «Volver a usarla» para guardar lo que escribiste']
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
        <div className="mb-4 rounded-lg bg-progress-soft p-3 text-progress-text">
          <p role="status" className="mb-2">
            Otra persona quitó esta receta mientras la tenías abierta. Lo que ves incluye lo que
            escribiste.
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
      <ChangedNotice shown={changed && !error && !taken && !archived} />
      {!d.active && (
        <p role="status" className="mb-4 rounded-lg bg-neutral-soft p-3 text-neutral-text">
          {archived
            ? noChanges
              ? 'Archivada: no sale al armar recetas. Para cambiarla, toca «Volver a usarla».'
              : 'Se archivó mientras la tenías abierta. Lo que escribiste sigue aquí, sin guardar: para guardarlo, toca «Volver a usarla».'
            : isSub
              ? 'Al guardar, queda archivada: no sale al armar recetas. Lo que lleva se conserva; si cambiaste algo más, eso no se guarda.'
              : 'Al guardar, queda sin receta. Lo que tenía se conserva en el historial; si cambiaste algo más, eso no se guarda.'}
        </p>
      )}
      <Intro dish={dish} />
      {/* Out of use there is nothing to edit: what is typed here would not be saved. */}
      <fieldset disabled={!d.active} className="m-0 min-w-0 border-0 p-0">
        {dish?.inherited && d.items.length === 0 && (
          <Button
            className="mb-4"
            onClick={() => dish.inherited && patch(copiedFrom(dish.inherited, known))}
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
              outdated={lineOutdated(x, known)}
              onChange={(p) => changeLine(x.id, p)}
              onNext={() => finder.current?.focus()}
              onRemove={() => removeLine(x, at)}
            />
          ))}
        </ul>
        <AddLine
          field={finder}
          picks={picks.filter((p) => whyNot(p, d) === null)}
          unavailable={picks.flatMap((p) => {
            const why = whyNot(p, d)
            return why ? [{ name: p.name, why }] : []
          })}
          empty={picks.length === 0}
          onAdd={(p, quantity) => {
            // With its quantity already typed, the search keeps the focus for the next one.
            setAdded(quantity === '' ? p.id : null)
            patch((now) => ({
              items: [
                ...now.items,
                { id: p.id, type: p.type, unit: p.unit, quantity, takes: false, waste: '' },
              ],
            }))
          }}
        />
        {!isOption && (
          <Field
            label={
              isSub ? `Cuánto sale en total (${UNIT_WORDS[d.unit]})` : 'Cuántas porciones salen'
            }
          >
            <QuantityInput value={d.yield} onChange={(text) => patch({ yield: text })} />
          </Field>
        )}
      </fieldset>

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

/** Why something cannot be a new line, or null. */
function whyNot(p: Choice, d: Pick<RecipeDraft, 'id' | 'items'>): string | null {
  if (p.id === d.id) return 'Una receta no puede llevarse a sí misma.'
  if (d.items.some((x) => x.id === p.id))
    return `${p.name} ya está en la receta: cambia su cantidad arriba.`
  if (p.active) return null
  return p.type === 'sub_recipe'
    ? `${p.name} está archivada: para agregarla, ábrela y toca «Volver a usarla».`
    : `${p.name} está archivado: para agregarlo, ábrelo y toca «Volver a usarlo».`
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
  outdated = false,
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
  /** What it is measured in changed since its quantity was typed. */
  outdated?: boolean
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
    <li className="border-b border-divider py-3">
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
            // Empty, so that typing the same number again counts.
            value={outdated ? '' : line.quantity}
            focused={fresh}
            onEnter={onNext}
            onChange={(quantity) => onChange({ quantity, unit: pick?.unit ?? line.unit })}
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
      {outdated && (
        <p role="status" className="mt-1 text-sm text-progress-text">
          Ahora se mide en {unit}. Habías escrito {line.quantity} {UNIT_WORDS[line.unit]}: escribe
          de nuevo la cantidad.
        </p>
      )}
      {showsWaste && (
        <p id={help} className="mt-1 text-sm text-muted">
          Lo que se pierde al pelar, cortar o quemar.
        </p>
      )}
    </li>
  )
}

export function AddLine({
  field,
  picks,
  unavailable = [],
  empty,
  onAdd,
}: {
  field: RefObject<HTMLInputElement | null>
  picks: readonly Choice[]
  /** What exists and cannot be added: it says why, never that it is not there. */
  unavailable?: readonly Unavailable[]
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
  const { found, asks, problem } = findChoices(picks, text, unavailable)
  const add = (p: (typeof found)[number] | undefined) => {
    if (!p) return
    onAdd(p, p.quantity)
    setText('')
    if (p.quantity !== '') field.current?.focus()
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
            // Enter adds the first match, if there is only one way to read it; it never saves the
            // recipe from here.
            if (e.key !== 'Enter') return
            e.preventDefault()
            e.stopPropagation()
            if (!asks && !problem) add(found[0])
          }}
          className={fieldClass}
        />
      </label>
      <p id={help} className="mt-1 text-sm text-muted">
        Escribe el insumo y cuánto lleva, y toca Siguiente en el teclado (Enter) para seguir con el
        otro.
      </p>
      {text.trim() !== '' && (
        <>
          {(asks ?? problem) && (
            <p role="status" className="mt-1 rounded-lg bg-progress-soft p-3 text-progress-text">
              {asks ? `${asks} Toca la que es.` : problem}
            </p>
          )}
          <ul className="mt-1 rounded-lg border border-divider empty:hidden">
            {found.length === 0 && !problem && (
              <li className="p-3 text-muted">
                No hay insumos con ese nombre. Créalo en la pestaña Insumos.
              </li>
            )}
            {found.map((p) => (
              <li key={`${p.id}:${p.quantity}`}>
                <button
                  type="button"
                  className="flex min-h-12 w-full items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
                  onClick={() => add(p)}
                >
                  <span className="flex-1 font-semibold">{p.name}</span>
                  <span className="text-sm text-muted">{p.shown}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

const NO_TAX: Record<TaxUnknown, string> = {
  missing: 'a un plato que la ofrece le falta su impuesto. Revísalo en la carta.',
  not_offered: 'ningún plato de la carta la ofrece.',
  different: 'los platos que la ofrecen no tienen todos el mismo impuesto.',
}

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
  const { cost, waiting, wrongWaste } = costed
  const box = 'rounded-xl border border-divider bg-surface-2 p-4'
  const names = (ids: readonly string[]) => listed.format(ids.map(nameOf))
  // Never a total with something missing: it would look like the dish costs less.
  const why = !cost
    ? waiting.length > 0
      ? `Falta la cantidad de ${names(waiting)}.`
      : `Revisa la merma de ${names(wrongWaste)}: va de 0 a 99.`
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
            ? `No se sabe cuánto te deja: ${NO_TAX[dish?.taxUnknown ?? 'missing']}`
            : 'No se sabe cuánto te deja: el producto no tiene su impuesto. Revísalo en la carta.'}
        </p>
      )}
      <Announce
        text={`${costs} ${pesos(cost.pesos)}${margin ? `, te deja ${pesos(margin.margin)}` : ''}`}
      />
    </section>
  )
}
