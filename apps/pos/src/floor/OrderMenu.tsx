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
  return <Icon name={icon} className={`size-9 ${off ? 'text-alert-text' : 'text-muted'}`} />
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
          <span className="shrink-0 font-semibold text-muted">¿Cuántas personas?</span>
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
          <span className="shrink-0 font-semibold text-muted">Para</span>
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
          <span className="shrink-0 font-semibold text-muted">Curso</span>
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

/** The products to tap: photo or icon, price, what is already in the order and sold out. */
export function ProductGrid({
  list,
  searchQuery,
  disabled,
  quantityInOrder,
  soldOut,
  iconOfProduct,
  tapProduct,
}: {
  list: readonly CatalogProduct[]
  searchQuery: string
  /** Until the orders are read it is unknown whether the table already has one. */
  disabled: boolean
  quantityInOrder: (productId: string) => number
  soldOut: (p: CatalogProduct) => boolean
  iconOfProduct: ReadonlyMap<string, IconName>
  tapProduct: (p: CatalogProduct) => void
}) {
  return (
    <ul className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]">
      {list.slice(0, MAX_RESULTS).map((p) => {
        const quantity = quantityInOrder(p.id)
        const outOfStock = soldOut(p)
        return (
          <li key={p.id}>
            <button
              type="button"
              // Until the orders are read it is unknown whether the table already has one.
              disabled={disabled}
              aria-label={[
                p.name,
                outOfStock
                  ? 'agotado'
                  : p.variants.length > 0
                    ? `desde ${pesos(Math.min(...p.variants.map((v) => v.price)))}`
                    : pesos(p.price),
                ...(quantity > 0 ? [`${quantity} en el pedido`] : []),
              ].join(', ')}
              onClick={() => tapProduct(p)}
              className={`group flex h-full w-full flex-col overflow-hidden rounded-2xl border text-left transition active:scale-[0.98] focus-visible:outline-3 focus-visible:outline-focus ${
                outOfStock
                  ? 'border-dashed border-alert-strong bg-alert-soft text-alert-text'
                  : quantity > 0
                    ? 'border-action-strong bg-surface shadow-float'
                    : 'border-divider bg-surface hover:border-border hover:shadow-float'
              }`}
            >
              <span
                className={`relative flex w-full items-center justify-center ${
                  p.photo
                    ? 'aspect-video bg-surface-2 sm:aspect-[4/3]'
                    : 'h-14 bg-surface-2/70 sm:h-20'
                }`}
              >
                <PhotoOrIcon
                  photo={p.photo ?? null}
                  icon={iconOfProduct.get(p.id) ?? 'dish'}
                  off={outOfStock}
                />
                {quantity > 0 && (
                  <span className="figures absolute top-2 right-2 flex h-7 min-w-7 items-center justify-center rounded-full bg-action-strong px-2 text-sm font-bold text-white shadow-float">
                    {`×${quantity}`}
                  </span>
                )}
                {outOfStock && (
                  <span className="absolute top-2 left-2 rounded-full bg-alert-strong px-2.5 py-0.5 text-sm font-semibold text-white">
                    Agotado
                  </span>
                )}
              </span>
              <span className="flex flex-1 flex-col gap-2 p-3">
                <span
                  className={`line-clamp-2 font-semibold leading-snug ${outOfStock ? 'line-through' : ''}`}
                >
                  {p.name}
                </span>
                <span className="mt-auto flex items-center justify-between gap-2">
                  <span className="figures text-lg font-bold">
                    {p.variants.length > 0
                      ? `desde ${pesos(Math.min(...p.variants.map((v) => v.price)))}`
                      : pesos(p.price)}
                  </span>
                  {!outOfStock &&
                    (asksForOptions(p) ? (
                      <span className="text-sm whitespace-nowrap text-muted">opciones ›</span>
                    ) : (
                      <span
                        aria-hidden="true"
                        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-action-strong text-white transition group-hover:brightness-110"
                      >
                        <Icon name="more" className="size-5" />
                      </span>
                    ))}
                </span>
              </span>
            </button>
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
