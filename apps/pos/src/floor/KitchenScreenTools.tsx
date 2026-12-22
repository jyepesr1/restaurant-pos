import { useState } from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { Icon } from '../ui/icons'
import { Group, Option } from '../ui/Options'
import { SidePanel } from '../ui/SidePanel'
import { search } from '../ui/search'
import { ThemeChoice } from '../ui/ThemeChoice'
import { useNotify } from '../ui/toasts'
import { floor, useFloor, useLocalView } from './context'
import { soldOutKey } from './projection'

// What the kitchen screen does besides «Listo» (closing of phase 1): mark what ran out (the
// permission was already there) and its settings, where the device's mode is chosen and the tablet
// stops being a screen with the password of whoever manages the devices.

const message = (e: unknown) => (e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')

/**
 * «Agotados» on the kitchen screen: the products of its stations, one tap to mark one sold out or
 * available again. It is seen at once on every device; the notice has «Deshacer».
 */
export function SoldOutPanel({
  stations,
  onClose,
}: {
  stations: readonly string[]
  onClose: () => void
}) {
  const { catalog } = useFloor()
  const view = useLocalView()
  const notify = useNotify()
  const [query, setQuery] = useState('')
  if (!catalog) return null
  const soldOutIds = view?.soldOutIds ?? new Set<string>()
  // The same station a ticket goes to (`ticketsByStation`): a category without one goes to the
  // first station, and that screen marks its products sold out too (review, closing of phase 1).
  const fallback = catalog.stations[0]?.id ?? null
  const categories = catalog.categories.filter((c) => {
    const station = c.stationId ?? fallback
    return station !== null && stations.includes(station) && c.products.length > 0
  })
  const all = categories.flatMap((c) => c.products)
  const found = query.trim() ? new Set(search(all, query, (p) => p.name).map((p) => p.id)) : null

  const toggle = async (
    productId: string,
    variantId: string | null,
    name: string,
    markSoldOut: boolean,
    undoable = true,
  ): Promise<void> => {
    try {
      await floor.record(markSoldOut ? 'ProductSoldOut' : 'ProductAvailable', productId, {
        product_id: productId,
        variant_id: variantId,
      })
      const text = markSoldOut ? `${name}: agotado` : `${name} vuelve a estar disponible`
      notify(
        text,
        undoable ? () => void toggle(productId, variantId, name, !markSoldOut, false) : undefined,
      )
    } catch (e) {
      notify.error(message(e))
    }
  }

  return (
    <SidePanel opened title="Agotados" onClose={onClose}>
      <p className="mb-3 text-muted">
        Toca lo que se acabó: los meseros lo ven tachado al instante. Tócalo otra vez cuando vuelva.
      </p>
      <label className="relative mb-4 block">
        <span className="sr-only">Buscar un producto</span>
        <Icon name="search" className="absolute top-1/2 left-3 -translate-y-1/2 text-muted" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar"
          autoComplete="off"
          className={`${fieldClass} w-full pl-11`}
        />
      </label>
      {categories.length === 0 && (
        <p className="text-muted">Las estaciones de esta pantalla todavía no tienen productos.</p>
      )}
      {categories.map((c) => {
        const products = c.products.filter((p) => !found || found.has(p.id))
        if (products.length === 0) return null
        return (
          <Group key={c.id} label={c.name} className="mb-5 flex flex-col gap-2">
            <p className="font-semibold">{c.name}</p>
            {products.map((p) => {
              const whole = soldOutIds.has(soldOutKey(p.id))
              return (
                <div key={p.id} className="flex flex-col gap-2">
                  <Option
                    shape="card"
                    selected={whole}
                    detail={whole ? 'Agotado' : 'Disponible'}
                    onChoose={() => toggle(p.id, null, p.name, !whole)}
                  >
                    {p.name}
                  </Option>
                  {!whole && p.variants.length > 1 && (
                    <div className="ml-4 flex flex-wrap gap-2">
                      {p.variants.map((v) => {
                        const off = soldOutIds.has(soldOutKey(p.id, v.id))
                        return (
                          <Option
                            key={v.id}
                            selected={off}
                            label={`${p.name} ${v.name}: ${off ? 'agotado' : 'disponible'}`}
                            onChoose={() => toggle(p.id, v.id, `${p.name} (${v.name})`, !off)}
                          >
                            {off ? `${v.name} · agotado` : v.name}
                          </Option>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </Group>
        )
      })}
    </SidePanel>
  )
}

/**
 * The kitchen screen's settings: the mode (light, dark or the device's) and «Dejar de ser
 * pantalla», with the email and password of whoever manages the devices. The tablet is not
 * retired: it becomes a register or a phone again with that person's session.
 */
export function ScreenSettingsPanel({ onClose }: { onClose: () => void }) {
  const notify = useNotify()
  const [leaving, setLeaving] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const leave = async () => {
    setBusy(true)
    setError(null)
    try {
      await floor.leaveScreen(email.trim(), password)
      notify('Este equipo ya no es pantalla de cocina')
      onClose()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <SidePanel opened title="Ajustes de la pantalla" onClose={onClose}>
      <div className="flex flex-col gap-6">
        <ThemeChoice />
        <section aria-labelledby="title-leave" className="flex flex-col gap-3">
          <h3 id="title-leave" className="text-lg font-semibold">
            Dejar de ser pantalla
          </h3>
          <p className="text-muted">
            Vuelve a ser un equipo para tomar pedidos o cobrar. Lo hace quien administra los
            equipos, con su correo y contraseña.
          </p>
          {leaving ? (
            <form
              className="flex flex-col gap-3"
              onSubmit={(e) => {
                e.preventDefault()
                void leave()
              }}
            >
              <label className="flex flex-col gap-1">
                <span className="font-semibold">Correo</span>
                <input
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={fieldClass}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-semibold">Contraseña</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={fieldClass}
                />
              </label>
              {error && (
                <p role="alert" className="text-alert-text">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="submit"
                  variant="danger"
                  icon="exit"
                  disabled={busy || !email.trim() || !password}
                >
                  Dejar de ser pantalla
                </Button>
                <Button variant="ghost" onClick={() => setLeaving(false)}>
                  Volver
                </Button>
              </div>
            </form>
          ) : (
            <Button icon="exit" className="w-max" onClick={() => setLeaving(true)}>
              Dejar de ser pantalla
            </Button>
          )}
        </section>
      </div>
    </SidePanel>
  )
}
