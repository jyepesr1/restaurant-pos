import { DEFAULT_QUICK_NOTES, type OrderItem, pricePerUnit } from '@pos/core'
import { type ReactNode, useState } from 'react'
import { Button } from '../ui/Button'
import { pesos } from '../ui/format'
import { Icon } from '../ui/icons'
import { Group, Option } from '../ui/Options'
import { SidePanel } from '../ui/SidePanel'
import { useNotify } from '../ui/toasts'
import { useFloor } from './context'
import {
  type CatalogProduct,
  COURSES,
  type Course,
  courseName,
  missingSelection,
  selectedPrice,
} from './order'
import {
  guestLabel,
  guestName,
  MAX_PER_LINE,
  NOTE_MAX,
  noteClass,
  peopleFor,
  toggleQuickNote,
} from './order-entry-helpers'
import { soldOutKey } from './projection'
import { Confirm } from './Staff'

// The side panels of the order screen (OrderEntry.tsx): a product's options, an order line, the
// order's note and sold out by size.

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-4 flex flex-col gap-2">
      <p className="font-semibold">{title}</p>
      {children}
    </div>
  )
}

function Quantity({
  value,
  onChange,
  minimum = 1,
}: {
  value: number
  onChange: (n: number) => void
  minimum?: number
}) {
  return (
    <div className="flex items-center gap-2">
      <Button
        icon="minus"
        aria-label="Uno menos"
        disabled={value <= minimum}
        onClick={() => onChange(value - 1)}
      />
      <output className="figures w-10 text-center text-xl font-semibold">{value}</output>
      <Button
        icon="more"
        aria-label="Uno más"
        disabled={value >= MAX_PER_LINE}
        onClick={() => onChange(value + 1)}
      />
    </div>
  )
}

/**
 * Size, options, quantity and note of a product. If there is only one thing to choose, tapping it
 * adds it right away.
 */
export function ProductPanel({
  product,
  soldOutIds,
  onClose,
  onAdd,
}: {
  product: CatalogProduct | null
  soldOutIds: Set<string>
  onClose: () => void
  onAdd: (
    variantId: string | null,
    selectedIds: Record<string, string[]>,
    extras: { quantity: number; notes: string },
  ) => void
}) {
  const [variantId, setVariantId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Record<string, string[]>>({})
  const [quantity, setQuantity] = useState(1)
  const [notes, setNotes] = useState('')
  const [openFor, setOpenFor] = useState<string | null>(null)
  // Closing with a note written asks first (Phase 1 pending): it is lost otherwise.
  const [leaving, setLeaving] = useState(false)

  // When opening with another product, everything starts from scratch.
  if (product && openFor !== product.id) {
    setOpenFor(product.id)
    setVariantId(null)
    setSelectedIds({})
    setQuantity(1)
    setNotes('')
    setLeaving(false)
  }
  // Closed by the parent (without `onClose`): the same product opened again starts from scratch.
  if (!product) {
    if (openFor !== null) setOpenFor(null)
    return null
  }

  const [single, ...others] = product.groups
  const addsOnTap =
    (product.variants.length > 0 && !single) ||
    (product.variants.length === 0 &&
      others.length === 0 &&
      single?.minimum === 1 &&
      single.maximum === 1)
  const missingChoices = missingSelection(product, variantId, selectedIds)
  const price = selectedPrice(product, variantId, selectedIds)
  const soldOutVariant = (id: string) => soldOutIds.has(soldOutKey(product.id, id))

  const leave = () => {
    setOpenFor(null)
    setLeaving(false)
    onClose()
  }
  const close = () => (notes.trim() && !leaving ? setLeaving(true) : leave())
  const addWith = (v: string | null, e: Record<string, string[]>) => {
    setOpenFor(null)
    onAdd(v, e, { quantity, notes })
  }
  const tapOption = (groupId: string, maximum: number, optionId: string) => {
    const currentChecks = selectedIds[groupId] ?? []
    const nextSelection = currentChecks.includes(optionId)
      ? currentChecks.filter((o) => o !== optionId)
      : maximum === 1
        ? [optionId]
        : currentChecks.length < maximum
          ? [...currentChecks, optionId]
          : currentChecks
    const allRows = { ...selectedIds, [groupId]: nextSelection }
    if (addsOnTap) addWith(null, allRows)
    else setSelectedIds(allRows)
  }

  return (
    <SidePanel
      opened
      title={product.name}
      onClose={close}
      footer={
        leaving ? (
          <div className="flex flex-col gap-2 rounded-lg bg-progress-soft p-3" role="alertdialog">
            <p className="text-progress-text">
              Escribiste una nota y el producto no se agregó. ¿Salir sin agregarlo?
            </p>
            <div className="flex gap-2">
              <Button className="flex-1" onClick={leave}>
                Salir sin agregar
              </Button>
              {/* Focus goes to the safe option. */}
              <Button variant="main" className="flex-1" autoFocus onClick={() => setLeaving(false)}>
                Seguir aquí
              </Button>
            </div>
          </div>
        ) : (
          <Button
            variant="main"
            large
            className="w-full"
            disabled={missingChoices.length > 0}
            onClick={() => addWith(variantId, selectedIds)}
          >
            {missingChoices.length > 0
              ? `Elige ${missingChoices[0]}`
              : `Agregar ${quantity > 1 ? `${quantity} · ` : '· '}${pesos(price * quantity)}`}
          </Button>
        )
      }
    >
      {product.description && <p className="mb-4 text-muted">{product.description}</p>}
      {addsOnTap && (
        <p className="mb-3 text-muted">
          Toca una opción y queda agregada. Si quieres cantidad o nota, cámbialas antes.
        </p>
      )}
      {product.variants.length > 0 && (
        <Group label="Tamaño" className="mb-4 flex flex-col gap-2">
          <p className="font-semibold">Tamaño</p>
          {product.variants.map((v) =>
            soldOutVariant(v.id) ? (
              <p
                key={v.id}
                className="flex min-h-14 items-center rounded-lg border border-dashed border-alert-strong px-3 text-alert-text"
              >
                {`${v.name} · agotado`}
              </p>
            ) : (
              <Option
                key={v.id}
                shape="card"
                selected={v.id === variantId}
                detail={pesos(v.price)}
                onChoose={() => (addsOnTap ? addWith(v.id, selectedIds) : setVariantId(v.id))}
              >
                {v.name}
              </Option>
            ),
          )}
        </Group>
      )}
      {product.groups.map((g) => (
        <Group key={g.id} label={g.name} className="mb-4 flex flex-col gap-2">
          <p className="font-semibold">
            {g.name}
            {g.minimum > 0 && <span className="font-normal text-muted"> (obligatorio)</span>}
            {g.maximum > 1 && (
              <span className="font-normal text-muted">{` · hasta ${g.maximum}`}</span>
            )}
          </p>
          {g.options.map((o) => (
            <Option
              key={o.id}
              shape="card"
              selected={selectedIds[g.id]?.includes(o.id) ?? false}
              detail={o.extraPrice > 0 ? `+ ${pesos(o.extraPrice)}` : undefined}
              onChoose={() => tapOption(g.id, g.maximum, o.id)}
            >
              {o.name}
            </Option>
          ))}
        </Group>
      ))}
      <Section title="Cantidad">
        <Quantity value={quantity} onChange={setQuantity} />
      </Section>
      <NoteField
        title="Nota para cocina (opcional)"
        value={notes}
        placeholder="Sin cebolla, salsa aparte…"
        onChange={setNotes}
      />
    </SidePanel>
  )
}

/** An order line: quantity, who it is for, course and note if not sent yet; duplicate or remove. */
export function PanelItem({
  item,
  guests,
  dineIn,
  onClose,
  onChange,
  onIncrement,
  coursesEnabled,
  onVoid,
  onReturnToKitchen,
  onSentNoteChange,
  onDuplicate,
  onRemove,
}: {
  item: OrderItem
  guests: number
  dineIn: boolean
  coursesEnabled: boolean
  onClose: () => void
  onChange: (change: {
    guest?: number | null
    course?: Course | null
    notes?: string | null
  }) => void
  onIncrement: (delta: number) => void
  /** Already sent: void with a reason (and PIN if needed). */
  onVoid: () => void
  /**
   * Delivered by mistake, after the 5 s of «Deshacer»: back to the kitchen (`ItemReturnedToQueue`).
   * Only for whoever can mark it; null hides it.
   */
  onReturnToKitchen: (() => void) | null
  /** Already sent: change its note; it waits for «Enviar», which takes it out as «CAMBIO». */
  onSentNoteChange: (notes: string | null) => void
  onDuplicate: () => void
  onRemove: () => void
}) {
  const unsent = item.status === 'pending' || item.status === 'held'
  // Delivered or voided, the note no longer goes anywhere: it is not edited.
  const editable = unsent || (item.status !== 'served' && item.status !== 'voided')
  const [notes, setNotes] = useState(item.notes ?? '')
  const [confirmingExit, setConfirmingExit] = useState(false)
  const newNote = notes.trim() || null
  const dirty = editable && newNote !== item.notes
  /**
   * The note is saved with «Guardar», as the order note (owner, 10-nov-2026); picking a person or
   * a course, or duplicating, also keeps what was written. If it is for a single unit, it is
   * written that way in the note («1 sin hielo»): the owner prefers it to splitting the line.
   */
  const saveNote = () => {
    if (!dirty) return
    if (unsent) onChange({ notes: newNote })
    // Already in the kitchen: it waits for «Enviar», which takes it out as «CAMBIO».
    else onSentNoteChange(newNote)
  }
  const save = () => {
    saveNote()
    onClose()
  }
  // Closing with the X, Escape or outside asks first if something was written and not saved.
  // Escape (or the X) again while asking just closes the question.
  const close = () =>
    confirmingExit ? setConfirmingExit(false) : dirty ? setConfirmingExit(true) : onClose()
  // Who it is for and course are a single choice: tapping it closes the panel.
  const select = (change: { guest?: number | null; course?: Course | null }) => {
    saveNote()
    onChange(change)
    onClose()
  }
  return (
    <SidePanel
      opened
      title={item.name}
      onClose={close}
      footer={
        confirmingExit ? (
          <Confirm
            question="Hay cambios sin guardar. ¿Salir sin guardarlos?"
            yes="Salir sin guardar"
            taken={false}
            onConfirm={onClose}
            onCancel={() => setConfirmingExit(false)}
          />
        ) : (
          <div className="flex flex-col gap-2">
            {editable && (
              <Button variant="main" large className="w-full" onClick={save}>
                Guardar
              </Button>
            )}
            <div className="flex gap-2">
              <Button
                large
                className="flex-1"
                onClick={() => {
                  saveNote()
                  onDuplicate()
                }}
              >
                Duplicar
              </Button>
              {unsent && (
                <Button large className="flex-1" onClick={onRemove}>
                  Quitar
                </Button>
              )}
              {!unsent && item.status !== 'voided' && (
                <Button variant="danger" large className="flex-1" onClick={onVoid}>
                  Anular
                </Button>
              )}
            </div>
          </div>
        )
      }
    >
      {!unsent && item.status === 'served' && (
        <div className="flex flex-col gap-3">
          <p className="rounded-lg bg-neutral-soft p-3 text-neutral-text">
            Ya se entregó en la mesa. Si se marcó por error, vuelve a cocina; si hay que anularlo,
            toca «Anular».
          </p>
          {onReturnToKitchen && (
            <Button icon="undo" className="w-max" onClick={onReturnToKitchen}>
              Volver a cocina
            </Button>
          )}
        </div>
      )}
      {!unsent && item.status !== 'served' && (
        <div className="flex flex-col gap-4">
          <p className="rounded-lg bg-neutral-soft p-3 text-neutral-text">
            Ya salió a cocina. Al guardar un cambio en la nota, queda pendiente y sale como «CAMBIO»
            cuando toques «Enviar».
          </p>
          <NoteField title="Nota para cocina" value={notes} onChange={setNotes} />
        </div>
      )}
      {unsent && (
        <>
          <Section title="Cantidad">
            <Quantity value={item.quantity} onChange={(n) => onIncrement(n - item.quantity)} />
          </Section>
          {dineIn && guests > 0 && (
            <Group label="Para quién" className="mb-4 flex flex-wrap items-center gap-2">
              <p className="w-full font-semibold">Para quién</p>
              {peopleFor(guests).map((c) => (
                <Option
                  key={c ?? 'table'}
                  selected={item.guest === c}
                  onChoose={() => select({ guest: c })}
                  label={guestLabel(c)}
                >
                  {guestName(c)}
                </Option>
              ))}
            </Group>
          )}
          {coursesEnabled && (
            <Group label="Curso" className="mb-4 flex flex-wrap items-center gap-2">
              <p className="w-full font-semibold">Curso</p>
              {COURSES.map((c) => (
                <Option
                  key={c.course ?? 'ninguno'}
                  selected={item.course === c.course}
                  onChoose={() => select({ course: c.course })}
                >
                  {c.name}
                </Option>
              ))}
            </Group>
          )}
          <NoteField
            title="Nota para cocina"
            value={notes}
            placeholder={
              item.quantity - item.voidedQuantity > 1
                ? '1 sin hielo, salsa aparte…'
                : 'Sin hielo, salsa aparte…'
            }
            onChange={setNotes}
          />
        </>
      )}
    </SidePanel>
  )
}

/**
 * The note of a line, with the restaurant's quick notes as buttons («Sin hielo»): one tap adds it,
 * another takes it out (closing of phase 1). The free text is still there.
 */
function NoteField({
  title,
  value,
  placeholder,
  onChange,
}: {
  title: string
  value: string
  placeholder?: string
  onChange: (text: string) => void
}) {
  const { catalog } = useFloor()
  const notify = useNotify()
  const quick = catalog?.restaurant.quickNotes ?? [...DEFAULT_QUICK_NOTES]
  const parts = value.split(',').map((x) => x.trim().toLocaleLowerCase('es'))
  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1">
        <span className="font-semibold">{title}</span>
        <textarea
          rows={2}
          maxLength={NOTE_MAX}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={noteClass}
        />
      </label>
      {quick.length > 0 && (
        <Group label="Notas rápidas" className="flex flex-wrap gap-2">
          {quick.map((n) => (
            <Option
              key={n}
              selected={parts.includes(n.toLocaleLowerCase('es'))}
              onChoose={() => {
                const next = toggleQuickNote(value, n)
                if (next === null)
                  notify.error(
                    `«${n}» no cabe: la nota llega hasta ${NOTE_MAX} letras. Acórtala primero.`,
                  )
                else onChange(next)
              }}
            >
              {n}
            </Option>
          ))}
        </Group>
      )}
    </div>
  )
}

/** The note for the whole order: allergies, celebrations, «todo junto». It goes on every ticket. */
export function OrderNotePanel({
  note,
  onClose,
  onSave,
}: {
  note: string | null
  onClose: () => void
  onSave: (note: string | null) => void
}) {
  const [text, setText] = useState(note ?? '')
  const newNote = text.trim() || null
  return (
    <SidePanel
      opened
      title="Nota del pedido"
      onClose={onClose}
      footer={
        <Button variant="main" large className="w-full" onClick={() => onSave(newNote)}>
          {newNote === null && note !== null ? 'Quitar la nota' : 'Guardar'}
        </Button>
      }
    >
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Para cocina y barra, en cada comanda</span>
        <textarea
          rows={3}
          maxLength={300}
          value={text}
          placeholder="Alérgico al maní, cumpleaños, todo junto…"
          // biome-ignore lint/a11y/noAutofocus: the panel opens only to write the note
          autoFocus
          // Editing a note already written goes on from its end, not before it.
          onFocus={(e) => e.currentTarget.setSelectionRange(text.length, text.length)}
          onChange={(e) => setText(e.target.value)}
          className={noteClass}
        />
      </label>
      <p className="mt-2 text-sm text-muted">
        Sale en cada comanda que envíes. Si ya hay platos en cocina, la nota nueva queda pendiente y
        sale en papel, a cada estación que tenga algo pendiente, cuando toques «Enviar».
      </p>
    </SidePanel>
  )
}

/** «−» on a product with several unsent lines (sizes, options, people): which one loses a unit. */
export function TakeOnePanel({
  product,
  lines,
  onClose,
  onTake,
}: {
  product: CatalogProduct | null
  lines: readonly OrderItem[]
  onClose: () => void
  onTake: (itemId: string) => void
}) {
  if (!product) return null
  return (
    <SidePanel opened title={`¿Cuál quitas de ${product.name}?`} onClose={onClose}>
      <p role="status" className="mb-4 text-muted">
        {lines.length > 0
          ? 'Toca uno para quitar una unidad.'
          : 'Ya se enviaron o ya no están en el pedido: no queda nada por quitar aquí.'}
      </p>
      <ul className="flex flex-col gap-2">
        {lines.map((i) => (
          <li key={i.id}>
            <button
              type="button"
              onClick={() => onTake(i.id)}
              className="flex min-h-14 w-full items-center gap-3 rounded-lg border border-line bg-surface px-3 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
            >
              <Icon name="minus" className="size-5 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 break-words">
                <span className="font-medium">{`${i.quantity}x ${i.name}`}</span>
                <span className="block text-sm text-muted">
                  {[
                    i.guest === null ? 'Mesa' : guestName(i.guest),
                    ...i.modifiers.map((m) => m.name),
                    ...(i.course ? [courseName(i.course)] : []),
                    ...(i.status === 'held' ? ['en espera'] : []),
                    ...(i.notes ? [`«${i.notes}»`] : []),
                  ].join(' · ')}
                </span>
              </span>
              <span className="figures font-semibold">{pesos(pricePerUnit(i))}</span>
            </button>
          </li>
        ))}
      </ul>
    </SidePanel>
  )
}

/** Sold out for a product with sizes: the whole product or just one (the bottle, not the glass). */
export function SoldOutPanel({
  product,
  soldOutIds,
  onClose,
  onChange,
}: {
  product: CatalogProduct | null
  soldOutIds: Set<string>
  onClose: () => void
  onChange: (variantId: string | null, markSoldOut: boolean) => void
}) {
  if (!product) return null
  const everything = soldOutIds.has(soldOutKey(product.id))
  // With the whole product sold out, the sizes are not touched separately.
  const options = [
    { id: null, name: 'Todo el producto' },
    ...(everything ? [] : product.variants.map((v) => ({ id: v.id, name: v.name }))),
  ]
  return (
    <SidePanel opened title={`Agotar ${product.name}`} onClose={onClose}>
      <p className="mb-4 text-muted">
        Toca lo que se acabó; tócalo otra vez cuando vuelva a haber.
      </p>
      <Group label="Qué se acabó" className="flex flex-col gap-2">
        {options.map((o) => {
          const alreadySoldOut = soldOutIds.has(soldOutKey(product.id, o.id))
          return (
            <Option
              key={o.id ?? 'everything'}
              shape="card"
              selected={alreadySoldOut}
              detail={alreadySoldOut ? 'agotado' : 'disponible'}
              onChoose={() => onChange(o.id, !alreadySoldOut)}
            >
              {o.name}
            </Option>
          )
        })}
      </Group>
    </SidePanel>
  )
}
