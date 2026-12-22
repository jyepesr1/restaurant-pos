import { useState } from 'react'
import { pesos } from '../ui/format'
import { Icon, type IconName } from '../ui/icons'
import { Group, Option } from '../ui/Options'
import { asksForOptions, type CatalogProduct, COURSES, type Course } from './order'
import {
  guestLabel,
  guestName,
  MANY_GUEST_COUNTS,
  MAX_RESULTS,
  peopleFor,
  QUICK_GUEST_COUNTS,
} from './order-entry-helpers'

// The menu side of the order screen (OrderEntry.tsx): who and which course what gets added goes
// to, and the product cards.

/** The product photo; if it has none, or it does not load (the hub does not respond), its icon. */
function PhotoOrIcon({ photo, icon, off }: { photo: string | null; icon: IconName; off: boolean }) {
  const [broken, setBroken] = useState(false)
  if (photo && !broken)
    return (
      <img
        src={photo}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
        className={`size-full object-cover ${off ? 'opacity-40 grayscale' : ''}`}
      />
    )
  return (
    <Icon name={icon} className={`size-6 sm:size-9 ${off ? 'text-alert-text' : 'text-muted'}`} />
  )
}

/** Who it is for and which course what gets added goes in: it applies to what comes next. */
export function SelectFor({
  guests,
  askGuestCount,
  guest,
  course,
  coursesEnabled,
  onChooseGuest,
  onChooseCourse,
  onGuestCount,
}: {
  guests: number
  askGuestCount: boolean
  guest: number | null
  course: Course | null
  coursesEnabled: boolean
  onChooseGuest: (c: number | null) => void
  onChooseCourse: (c: Course | null) => void
  onGuestCount: (n: number) => void
}) {
  // On the phone each row is a single line that scrolls; on wide screens everything fits.
  const row = '-mx-3 flex items-center gap-2 overflow-x-auto px-3 pb-1 md:flex-wrap'
  const [manyGuests, setManyGuests] = useState(false)
  return (
    <div className="mt-3 flex flex-col gap-2">
      {askGuestCount && (
        <Group label="Cuántas personas hay en la mesa" className={row}>
          <span className="shrink-0 text-sm font-medium text-muted">¿Cuántas personas?</span>
          {(manyGuests ? MANY_GUEST_COUNTS : QUICK_GUEST_COUNTS).map((n) => (
            <Option key={n} selected={false} onChoose={() => onGuestCount(n)}>
              {String(n)}
            </Option>
          ))}
          {/* A long table: 7 to 20 with one more tap (closing of phase 1); beyond, with + above. */}
          <Option selected={manyGuests} onChoose={() => setManyGuests(!manyGuests)}>
            {manyGuests ? 'Menos' : 'Más de 6'}
          </Option>
        </Group>
      )}
      {guests > 0 && (
        <Group label="Para quién es lo que agregues" className={row}>
          <span className="shrink-0 text-sm font-medium text-muted">Para</span>
          {peopleFor(guests).map((c) => (
            <Option
              key={c ?? 'table'}
              selected={guest === c}
              onChoose={() => onChooseGuest(c)}
              label={guestLabel(c)}
            >
              {guestName(c)}
            </Option>
          ))}
        </Group>
      )}
      {coursesEnabled && (
        <Group label="En qué curso va lo que agregues" className={row}>
          <span className="shrink-0 text-sm font-medium text-muted">Curso</span>
          {COURSES.map((c) => (
            <Option
              key={c.course ?? 'ninguno'}
              selected={course === c.course}
              onChoose={() => onChooseCourse(c.course)}
            >
              {c.name}
            </Option>
          ))}
        </Group>
      )}
    </div>
  )
}

/** One more or one fewer: the visible square is small, the finger's target is 48 px. */
function StepButton({
  icon,
  label,
  main = false,
  disabled = false,
  onClick,
}: {
  icon: 'more' | 'minus'
  label: string
  main?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="group/step flex size-12 shrink-0 items-center justify-center rounded-lg focus-visible:outline-3 focus-visible:outline-focus"
    >
      <span
        aria-hidden="true"
        className={`flex size-9 items-center justify-center rounded-lg transition group-active/step:scale-95 ${
          main
            ? 'bg-action-strong text-white group-hover/step:brightness-110'
            : 'bg-surface-2 text-foreground group-hover/step:bg-divider'
        }`}
      >
        <Icon name={icon} className="size-4.5" />
      </span>
    </button>
  )
}

/**
 * The products to tap: photo or icon, price, what is already in the order and sold out. The whole
 * product adds one (as «+»); «−» takes back one not sent yet. On the phone they are rows, with the
 * «+» under the thumb; from the tablet on, cards.
 */
export function ProductGrid({
  list,
  searchQuery,
  disabled,
  marking,
  quantityInOrder,
  soldOut,
  iconOfProduct,
  tapProduct,
  takeOne,
}: {
  list: readonly CatalogProduct[]
  searchQuery: string
  /** Until the orders are read it is unknown whether the table already has one. */
  disabled: boolean
  /** Marking sold-out items: a tap marks, so there is nothing to add or take back. */
  marking: boolean
  quantityInOrder: (productId: string) => number
  soldOut: (p: CatalogProduct) => boolean
  iconOfProduct: ReadonlyMap<string, IconName>
  tapProduct: (p: CatalogProduct) => void
  /** One fewer of that product, not sent yet. */
  takeOne: (p: CatalogProduct) => void
}) {
  return (
    <ul className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] sm:gap-3 lg:grid-cols-[repeat(auto-fill,minmax(11.5rem,1fr))] lg:gap-4">
      {list.slice(0, MAX_RESULTS).map((p) => {
        const quantity = quantityInOrder(p.id)
        const outOfStock = soldOut(p)
        const price =
          p.variants.length > 0
            ? `desde ${pesos(Math.min(...p.variants.map((v) => v.price)))}`
            : pesos(p.price)
        return (
          <li
            key={p.id}
            className={`flex items-center rounded-xl border transition-colors sm:flex-col ${
              outOfStock
                ? 'border-dashed border-alert-strong bg-alert-soft text-alert-text'
                : quantity > 0
                  ? 'border-action-strong bg-surface'
                  : 'border-divider bg-surface hover:border-line'
            }`}
          >
            <button
              type="button"
              disabled={disabled}
              aria-label={[
                p.name,
                outOfStock ? 'agotado' : price,
                ...(quantity > 0 ? [`${quantity} en el pedido`] : []),
              ].join(', ')}
              onClick={() => tapProduct(p)}
              className="flex min-h-16 min-w-0 flex-1 items-center gap-3 rounded-xl p-2.5 text-left transition active:scale-[0.98] focus-visible:outline-3 focus-visible:outline-focus sm:w-full sm:flex-col sm:px-3 sm:pt-5 sm:pb-2 sm:text-center"
            >
              <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full bg-surface-2 sm:size-20">
                <PhotoOrIcon
                  photo={p.photo ?? null}
                  icon={iconOfProduct.get(p.id) ?? 'dish'}
                  off={outOfStock}
                />
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:w-full sm:gap-1">
                <span
                  className={`line-clamp-2 leading-snug font-medium ${outOfStock ? 'line-through' : ''}`}
                >
                  {p.name}
                </span>
                <span className="mt-auto flex flex-wrap items-baseline gap-x-2 sm:justify-center">
                  <span className="figures font-bold sm:text-lg">{price}</span>
                  {!outOfStock && asksForOptions(p) && (
                    <span className="text-sm text-muted">con opciones</span>
                  )}
                </span>
              </span>
              {outOfStock && (
                <span className="flex h-12 items-center">
                  <span className="rounded-full bg-alert-strong px-2.5 py-0.5 text-sm font-semibold text-white">
                    Agotado
                  </span>
                </span>
              )}
              {/* Without the − and + the units already in the order still count in its total. */}
              {(outOfStock || marking) && quantity > 0 && (
                <span aria-hidden="true" className="figures font-semibold">{`×${quantity}`}</span>
              )}
            </button>
            {!outOfStock && !marking && (
              <span className="flex items-center pr-1 sm:pr-0 sm:pb-2">
                <span className={quantity === 0 ? 'max-sm:hidden' : ''}>
                  <StepButton
                    icon="minus"
                    label={`Uno menos de ${p.name}`}
                    disabled={disabled || quantity === 0}
                    onClick={() => takeOne(p)}
                  />
                </span>
                <span
                  aria-hidden="true"
                  className={`figures min-w-6 text-center font-semibold ${quantity === 0 ? 'text-muted max-sm:hidden' : ''}`}
                >
                  {quantity}
                </span>
                <StepButton
                  icon="more"
                  label={`Agregar ${p.name}`}
                  main={quantity > 0}
                  disabled={disabled}
                  onClick={() => tapProduct(p)}
                />
              </span>
            )}
          </li>
        )
      })}
      {list.length === 0 && (
        <li className="col-span-full p-6 text-center text-muted">
          {searchQuery.trim() ? `No hay nada con «${searchQuery}».` : 'No hay productos aquí.'}
        </li>
      )}
      {list.length > MAX_RESULTS && (
        <li className="col-span-full p-3 text-center text-muted">
          {`Hay ${list.length - MAX_RESULTS} más: escribe un poco más.`}
        </li>
      )}
    </ul>
  )
}
