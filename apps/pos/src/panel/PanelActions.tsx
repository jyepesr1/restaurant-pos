import { AUTHORIZABLE_ACTION_NAMES } from '@pos/core'
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'
import { Button } from '../ui/Button'
import { fieldClass } from '../ui/field'
import { pesos } from '../ui/format'
import { Icon, type IconName } from '../ui/icons'
import { Label, SOFT_TONES, type Tone } from '../ui/Label'
import { useNow } from '../ui/now'
import { search } from '../ui/search'
import {
  type ActionsAnswer,
  type CommandKind,
  type Me,
  type MenuAnswer,
  type PanelApi,
  type PanelCommand,
  PanelError,
  type PanelRequest,
  type StaffAnswer,
} from './api'
import { FirstAnswer } from './DataStatus'
import { FAST_GAP_MS, usePolling } from './poller'
import type { Polled } from './summary'

// Acting on the location from the panel (task 1.11d, ADR-020): authorizing what a waiter asks,
// marking a product sold out, and closing the sessions of or blocking a person. Every action goes
// to the register PC, which checks it with its own rules: here it says whether it was applied,
// rejected (with the PC's words) or expired. Without the PC connected nothing is tried.

/** Said before trying when the register PC is not on the channel. */
export const LOCATION_OFFLINE = 'El local no tiene conexión: no se puede aplicar ahora'

const EVERY_MS = 15_000
/** How long an action's result stays next to what it changed. */
const RESULT_SHOWN_MS = 10 * 60_000
/** How long a sold out applied at the location waits for the menu here to show it. */
const MENU_CATCH_UP_MS = 2 * 60_000

export interface Remote {
  polled: Polled<ActionsAnswer>
  /** Sends a command and reads the list again; fails with the cloud's words. */
  send(kind: CommandKind, data: object): Promise<void>
  /** Whether the person may do it (the cloud and the register PC check it again). */
  can(permission: string): boolean
  /** The person signed in (they cannot block or authorize themselves). */
  userId: string
}

const RemoteContext = createContext<Remote | null>(null)

/** The remote actions of the location, read every 15 s and on every live notice. */
export function RemoteProvider({
  api,
  me,
  children,
}: {
  api: Pick<PanelApi, 'actions' | 'command'>
  me: Me
  children: ReactNode
}) {
  const fetch = useCallback(() => api.actions(), [api])
  const polled = usePolling(fetch, EVERY_MS, { minGapMs: FAST_GAP_MS })
  const permissions = me.user.permissions
  const userId = me.user.id
  const retry = polled.retry
  const remote = useMemo<Remote>(
    () => ({
      polled,
      userId,
      can: (p) => permissions.includes(p),
      send: async (kind, data) => {
        try {
          await api.command(kind, data)
        } finally {
          retry?.()
        }
      },
    }),
    [api, polled, permissions, userId, retry],
  )
  return <RemoteContext.Provider value={remote}>{children}</RemoteContext.Provider>
}

export const useRemote = () => useContext(RemoteContext)

/** The message of a failed action, as the cloud said it. */
const messageOf = (e: unknown) =>
  e instanceof PanelError || e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.'

/** The location's clock now, from the last answer (the device's clock may be off). */
export function serverNow(polled: Polled<{ server_now: string }>, deviceNow: number): number {
  if (!polled.data || !polled.receivedAt) return deviceNow
  return Date.parse(polled.data.server_now) + (deviceNow - Date.parse(polled.receivedAt))
}

/** «4:05» left. */
export const left = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// ── How each action went ──

export interface Outcome {
  text: string
  tone: Tone
  icon: IconName
}

/** How a command went, in words (never color alone). */
export function outcomeOf(c: PanelCommand): Outcome {
  switch (c.status) {
    case 'sent':
      return { text: 'Enviado al local: esperando respuesta…', tone: 'progress', icon: 'clock' }
    case 'applied':
      return {
        text: c.message ? `Aplicado: ${c.message}` : 'Aplicado',
        tone: 'free',
        icon: 'check',
      }
    case 'rejected':
      return {
        text: `No se aplicó: ${c.message ?? c.reason ?? 'el local lo rechazó'}`,
        tone: 'warning',
        icon: 'warning',
      }
    case 'expired':
      return {
        text: 'Venció: el local no respondió a tiempo',
        tone: 'warning',
        icon: 'clock',
      }
    case 'not_delivered':
      return { text: LOCATION_OFFLINE, tone: 'warning', icon: 'cloudOff' }
  }
}

/** The newest recent command that matches (the list comes newest first). */
export function latestCommand(
  answer: ActionsAnswer | null,
  matches: (c: PanelCommand) => boolean,
  now: number,
): PanelCommand | null {
  return (
    answer?.commands.find(
      (c) => matches(c) && now - Date.parse(c.finished_at ?? c.created_at) < RESULT_SHOWN_MS,
    ) ?? null
  )
}

export function OutcomeLine({ command }: { command: PanelCommand | null }) {
  if (!command) return null
  const o = outcomeOf(command)
  return (
    <p
      role="status"
      className={`flex items-start gap-2 rounded-xl px-3 py-2 text-sm ${SOFT_TONES[o.tone]}`}
    >
      <Icon name={o.icon} className="mt-0.5 shrink-0" />
      <span>{o.text}</span>
    </p>
  )
}

/** The location is not on the channel: said before trying, and the buttons wait. */
export function LocationOffline({ answer }: { answer: ActionsAnswer | null }) {
  if (!answer || answer.hub.connected) return null
  return (
    <p
      role="status"
      className={`flex items-start gap-2 rounded-xl px-3 py-2 ${SOFT_TONES.warning}`}
    >
      <Icon name="cloudOff" className="mt-0.5 shrink-0" />
      <span>{`${LOCATION_OFFLINE}. Cuando el PC de caja vuelva a tener internet, inténtalo de nuevo.`}</span>
    </p>
  )
}

// ── Remote authorization requests: on every tab ──

const STATUS_WORDS: Record<PanelRequest['status'], string> = {
  pending: 'Esperando',
  approved: 'Autorizada',
  rejected: 'Rechazada',
  canceled: 'El mesero la canceló',
  expired: 'Venció sin respuesta',
}

/** What a request asks for, in one line: «Mesa 4 · #7 · 1 × Aperol · $32.000». */
export function requestLine(r: PanelRequest): string {
  const s = r.summary
  return [
    s.table,
    s.order_number !== null ? `#${s.order_number}` : null,
    s.product ? `${s.quantity !== null ? `${s.quantity} × ` : ''}${s.product}` : null,
    s.amount !== null ? pesos(s.amount) : null,
    s.detail ?? null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * The waiters' requests to whoever can authorize remotely, above every tab, with how many wait.
 * «Autorizar» and «Rechazar» go directly (owner, 18-dic-2026): no «¿Seguro?», no password.
 */
export function PendingRequests() {
  const remote = useRemote()
  const deviceNow = useNow(1000)
  if (!remote?.can('authorize_remotely')) return null
  return <RequestsView remote={remote} deviceNow={deviceNow} />
}

export function RequestsView({ remote, deviceNow }: { remote: Remote; deviceNow: number }) {
  const answer = remote.polled.data
  const now = serverNow(remote.polled, deviceNow)
  const pending = (answer?.requests ?? []).filter(
    (r) => r.status === 'pending' && Date.parse(r.expires_at) > now,
  )
  const recent = (answer?.requests ?? []).filter(
    (r) =>
      r.status !== 'pending' &&
      now - Date.parse(r.decided_at ?? r.expires_at) < 2 * 60_000 &&
      r.requested_by.user_id !== remote.userId,
  )
  if (pending.length === 0 && recent.length === 0) return null
  return (
    <section
      aria-labelledby="pending-requests"
      className="flex flex-col gap-3 rounded-2xl border-2 border-progress-strong bg-surface p-3 sm:p-4"
    >
      <h2 id="pending-requests" className="flex items-center gap-2 text-lg font-semibold">
        <Icon name="key" />
        {pending.length > 0
          ? `Autorizaciones pendientes (${pending.length})`
          : 'Autorizaciones de hace un momento'}
      </h2>
      <LocationOffline answer={answer} />
      <ul className="flex flex-col gap-3">
        {pending.map((r) => (
          <PendingRequest key={r.id} r={r} remote={remote} now={now} />
        ))}
        {recent.map((r) => (
          <li key={r.id} className="text-sm text-muted">
            {`${AUTHORIZABLE_ACTION_NAMES[r.action] ?? r.action} · ${requestLine(r)}: ${STATUS_WORDS[r.status]}${r.decided_by ? ` por ${r.decided_by.name}` : ''}`}
          </li>
        ))}
      </ul>
    </section>
  )
}

function PendingRequest({ r, remote, now }: { r: PanelRequest; remote: Remote; now: number }) {
  const [error, setError] = useState<string | null>(null)
  const [taken, setTaken] = useState(false)
  const answer = remote.polled.data
  const decision = latestCommand(
    answer,
    (c) => c.kind === 'authorization_decision' && c.data.request_id === r.id,
    now,
  )
  const inFlight = taken || decision?.status === 'sent'
  const own = r.requested_by.user_id === remote.userId
  const offline = answer !== null && !answer.hub.connected
  const decide = async (approve: boolean) => {
    setTaken(true)
    setError(null)
    try {
      await remote.send('authorization_decision', { request_id: r.id, approve, reason: null })
    } catch (e) {
      setError(messageOf(e))
    }
    setTaken(false)
  }
  const s = r.summary
  return (
    <li className="flex flex-col gap-2 rounded-xl bg-surface-2/60 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="font-semibold">{AUTHORIZABLE_ACTION_NAMES[r.action] ?? r.action}</span>
        <span className="figures text-sm text-muted">
          {`Vence en ${left(Date.parse(r.expires_at) - now)}`}
        </span>
      </div>
      <span>{requestLine(r)}</span>
      {s.reason && <span className="text-sm">{`Motivo: ${s.reason}`}</span>}
      <span className="text-sm text-muted">{`Lo pide ${r.requested_by.name} desde ${r.device_name}`}</span>
      {error && (
        <p role="alert" className="text-sm text-alert-text">
          {error}
        </p>
      )}
      {decision && decision.status !== 'applied' && <OutcomeLine command={decision} />}
      {own ? (
        <p className="text-sm text-muted">La pediste tú: la autoriza otra persona.</p>
      ) : (
        <div className="flex flex-wrap gap-4">
          <Button
            variant="main"
            icon="check"
            disabled={inFlight || offline}
            onClick={() => void decide(true)}
          >
            {inFlight ? 'Enviando…' : 'Autorizar'}
          </Button>
          <Button disabled={inFlight || offline} onClick={() => void decide(false)}>
            Rechazar
          </Button>
        </div>
      )}
    </li>
  )
}

// ── «Carta»: sold out from the panel ──

/**
 * The cloud said 403 (the role changed, or the person was blocked): what was read before is not
 * shown anymore, and the panel asks again who is signed in (its sections follow the new rights).
 */
export function Forbidden({ polled }: { polled: Polled<unknown> }) {
  return (
    <p role="alert" className="rounded-xl bg-alert-soft p-3 text-alert-text">
      {polled.error ?? 'Ya no tienes permiso para ver esto.'}
    </p>
  )
}

const isForbidden = (polled: Polled<unknown>) => polled.failed && polled.errorKind === 'forbidden'

/** Tells once per 403 (not on every render) that the session's rights must be read again. */
function useOnForbidden(polled: Polled<unknown>, onForbidden?: () => void) {
  const forbidden = isForbidden(polled)
  useEffect(() => {
    if (forbidden) onForbidden?.()
  }, [forbidden, onForbidden])
}

export function PanelMenu({
  api,
  onForbidden,
}: {
  api: Pick<PanelApi, 'menu'>
  /** A 403: the panel reads the session's permissions again. */
  onForbidden?: () => void
}) {
  const fetch = useCallback(() => api.menu(), [api])
  const polled = usePolling(fetch, EVERY_MS, { minGapMs: FAST_GAP_MS })
  useOnForbidden(polled, onForbidden)
  const remote = useRemote()
  const deviceNow = useNow(5000)
  if (!remote) return null
  return <MenuView polled={polled} remote={remote} deviceNow={deviceNow} />
}

const soldOutKey = (productId: string, variantId: string | null) =>
  `${productId}:${variantId ?? ''}`

export function MenuView({
  polled,
  remote,
  deviceNow,
  initialText = '',
}: {
  polled: Polled<MenuAnswer>
  remote: Remote
  deviceNow: number
  /** What is typed in the search (for the tests, which draw without typing). */
  initialText?: string
}) {
  const [text, setText] = useState(initialText)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [taken, setTaken] = useState<string | null>(null)
  const data = polled.data
  if (isForbidden(polled)) return <Forbidden polled={polled} />
  if (!data)
    return (
      <FirstAnswer
        polled={polled}
        reading="Leyendo la carta…"
        failure="No se pudo leer la carta."
      />
    )
  const answer = remote.polled.data
  const now = serverNow(remote.polled, deviceNow)
  const offline = answer !== null && !answer.hub.connected
  const allowed = remote.can('mark_product_sold_out')
  const soldOut = new Set(data.sold_out)
  const toggle = async (productId: string, variantId: string | null, nowSoldOut: boolean) => {
    const key = soldOutKey(productId, variantId)
    setTaken(key)
    setErrors((e) => ({ ...e, [key]: '' }))
    try {
      await remote.send('product_availability', {
        product_id: productId,
        variant_id: variantId,
        sold_out: !nowSoldOut,
      })
    } catch (e) {
      setErrors((x) => ({ ...x, [key]: messageOf(e) }))
    }
    setTaken(null)
  }
  const row = (
    productId: string,
    variantId: string | null,
    name: string,
    detail: string | null,
  ) => {
    const key = soldOutKey(productId, variantId)
    const isSoldOut = soldOut.has(key)
    const last = latestCommand(
      answer,
      (c) =>
        c.kind === 'product_availability' &&
        c.data.product_id === productId &&
        (c.data.variant_id ?? null) === variantId,
      now,
    )
    // Applied at the location, but the menu here does not show it yet (the sold-out event goes up
    // after the result): the button waits for the menu instead of offering the old state again.
    // Only for a short while: a later change made at the register is not hidden behind it.
    const catchingUp =
      last?.status === 'applied' &&
      last.kind === 'product_availability' &&
      Boolean(last.data.sold_out) !== isSoldOut &&
      now - Date.parse(last.finished_at ?? last.created_at) < MENU_CATCH_UP_MS
    const busy = taken === key || last?.status === 'sent' || catchingUp
    return (
      <li key={key} className="flex flex-col gap-2 border-b border-divider py-2 last:border-b-0">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 flex-col">
            <span className="font-semibold">{name}</span>
            {detail && <span className="text-sm text-muted">{detail}</span>}
          </span>
          <span className="flex items-center gap-2">
            {isSoldOut && (
              <Label tone="warning" icon="close">
                Agotado
              </Label>
            )}
            {allowed && (
              <Button
                variant="secondary"
                disabled={busy || offline}
                onClick={() => void toggle(productId, variantId, isSoldOut)}
              >
                {catchingUp
                  ? 'Actualizando…'
                  : busy
                    ? 'Enviando…'
                    : isSoldOut
                      ? 'Ya hay'
                      : 'Agotar'}
              </Button>
            )}
          </span>
        </div>
        {errors[key] && (
          <p role="alert" className="text-sm text-alert-text">
            {errors[key]}
          </p>
        )}
        {catchingUp ? (
          <p
            role="status"
            className={`flex items-start gap-2 rounded-xl px-3 py-2 text-sm ${SOFT_TONES.progress}`}
          >
            <Icon name="clock" className="mt-0.5 shrink-0" />
            <span>{`${outcomeOf(last).text}. Esperando que la carta se actualice…`}</span>
          </p>
        ) : (
          last && last.status !== 'applied' && <OutcomeLine command={last} />
        )}
      </li>
    )
  }
  const categories = data.categories
    .map((c) => ({
      ...c,
      // Tolerant, as everywhere in Faro: «apreol» finds «Aperol».
      products: search(c.products, text, (p) =>
        [p.name, ...p.variants.map((v) => v.name)].join(' '),
      ),
    }))
    .filter((c) => c.products.length > 0)
  return (
    <div className="flex flex-col gap-4">
      {!allowed && (
        <p className="rounded-xl bg-neutral-soft p-3 text-neutral-text">
          Tu rol no puede marcar productos agotados: aquí solo se ve qué está agotado.
        </p>
      )}
      <LocationOffline answer={answer} />
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Buscar</span>
        <input
          className={fieldClass}
          type="search"
          value={text}
          placeholder="Nombre del producto"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {categories.length === 0 && <p className="text-muted">No hay productos con ese nombre.</p>}
      {categories.map((c) => (
        <section
          key={c.id}
          aria-label={c.name}
          className="rounded-2xl border border-divider bg-surface p-3"
        >
          <h2 className="mb-1 text-lg font-semibold">{c.name}</h2>
          <ul className="flex flex-col">
            {c.products.flatMap((p) =>
              p.variants.length === 0
                ? [row(p.id, null, p.name, pesos(p.price))]
                : [
                    row(p.id, null, p.name, 'Todas sus presentaciones'),
                    ...p.variants.map((v) => row(p.id, v.id, `${p.name} · ${v.name}`, null)),
                  ],
            )}
          </ul>
        </section>
      ))}
    </div>
  )
}

// ── «Personal»: close sessions, block and unblock ──

export function PanelStaff({
  api,
  onForbidden,
}: {
  api: Pick<PanelApi, 'staff'>
  /** A 403: the panel reads the session's permissions again. */
  onForbidden?: () => void
}) {
  const fetch = useCallback(() => api.staff(), [api])
  const polled = usePolling(fetch, EVERY_MS, { minGapMs: FAST_GAP_MS })
  useOnForbidden(polled, onForbidden)
  const remote = useRemote()
  const deviceNow = useNow(5000)
  if (!remote) return null
  return <StaffView polled={polled} remote={remote} deviceNow={deviceNow} />
}

type Asking = { personId: string; what: 'close' | 'block' } | null

export function StaffView({
  polled,
  remote,
  deviceNow,
  initialAsking = null,
}: {
  polled: Polled<StaffAnswer>
  remote: Remote
  deviceNow: number
  /** The tests: a «¿Seguro?» already open. */
  initialAsking?: Asking
}) {
  const [asking, setAsking] = useState<Asking>(initialAsking)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<{ personId: string; text: string } | null>(null)
  const [taken, setTaken] = useState(false)
  const data = polled.data
  // Names, reasons and controls are not left on screen for someone who can no longer see them.
  if (isForbidden(polled)) return <Forbidden polled={polled} />
  if (!data)
    return (
      <FirstAnswer
        polled={polled}
        reading="Leyendo el personal…"
        failure="No se pudo leer el personal."
      />
    )
  const answer = remote.polled.data
  const now = serverNow(remote.polled, deviceNow)
  const offline = answer !== null && !answer.hub.connected
  const act = async (personId: string, kind: CommandKind, data: object) => {
    setTaken(true)
    setError(null)
    try {
      await remote.send(kind, data)
      setAsking(null)
      setReason('')
    } catch (e) {
      setError({ personId, text: messageOf(e) })
    }
    setTaken(false)
  }
  return (
    <div className="flex flex-col gap-4">
      <LocationOffline answer={answer} />
      <p className="text-muted">
        Cerrar sesiones saca a la persona de todos los equipos del local; puede volver a entrar.
        Bloquear además no la deja entrar, ni con PIN ni con correo, hasta desbloquearla. Para crear
        o archivar personas, usa Personal y roles en la caja.
      </p>
      <ul className="flex flex-col gap-2">
        {data.people.map((p) => {
          const isYou = p.id === remote.userId
          const last = latestCommand(
            answer,
            (c) =>
              (c.kind === 'close_sessions' ||
                c.kind === 'block_user' ||
                c.kind === 'unblock_user') &&
              c.data.user_id === p.id,
            now,
          )
          const busy = taken || last?.status === 'sent'
          const open = asking?.personId === p.id ? asking.what : null
          return (
            <li
              key={p.id}
              className="flex flex-col gap-2 rounded-2xl border border-divider bg-surface p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex min-w-0 flex-col">
                  <span className="font-semibold">
                    {p.name}
                    {isYou && <span className="font-normal text-muted"> · tú</span>}
                  </span>
                  <span className="text-sm text-muted">{p.role ?? 'Sin rol'}</span>
                </span>
                {p.blocked && (
                  <Label tone="warning" icon="key">
                    Bloqueada
                  </Label>
                )}
              </div>
              {p.blocked && (
                <p className="text-sm">
                  {`Motivo: ${p.blocked.reason}. La bloqueó ${p.blocked.by_name ?? 'alguien'} el ${new Date(p.blocked.at).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' })}.`}
                </p>
              )}
              {error?.personId === p.id && (
                <p role="alert" className="text-sm text-alert-text">
                  {error.text}
                </p>
              )}
              <OutcomeLine command={last} />
              {open === 'close' ? (
                <div
                  role="alertdialog"
                  className="flex flex-col gap-2 rounded-xl bg-alert-soft p-3"
                >
                  <p className="text-alert-text">
                    {`¿Seguro? Se cierran ya las sesiones de ${p.name} en todos los equipos del local.`}
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="danger"
                      className="flex-1"
                      disabled={busy || offline}
                      onClick={() => void act(p.id, 'close_sessions', { user_id: p.id })}
                    >
                      Sí, cerrar sesiones
                    </Button>
                    <Button className="flex-1" onClick={() => setAsking(null)}>
                      No
                    </Button>
                  </div>
                </div>
              ) : open === 'block' ? (
                <div
                  role="alertdialog"
                  className="flex flex-col gap-2 rounded-xl bg-alert-soft p-3"
                >
                  <label className="flex flex-col gap-1">
                    <span className="font-semibold text-alert-text">Motivo del bloqueo</span>
                    <input
                      className={fieldClass}
                      // biome-ignore lint/a11y/noAutofocus: opened by tapping «Bloquear», the reason is what comes next
                      autoFocus
                      value={reason}
                      maxLength={200}
                      placeholder="Por qué no puede entrar"
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                  <p className="text-alert-text">
                    {`¿Seguro? Se cierran ya sus sesiones y ${p.name} no podrá entrar, ni con PIN ni con correo, hasta que la desbloqueen.`}
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="danger"
                      className="flex-1"
                      disabled={busy || offline || reason.trim() === ''}
                      onClick={() =>
                        void act(p.id, 'block_user', { user_id: p.id, reason: reason.trim() })
                      }
                    >
                      {reason.trim() === '' ? 'Escribe el motivo' : 'Sí, bloquear'}
                    </Button>
                    <Button className="flex-1" onClick={() => setAsking(null)}>
                      No
                    </Button>
                  </div>
                </div>
              ) : (
                !isYou && (
                  <div className="flex flex-wrap gap-2">
                    {!p.blocked && (
                      <Button
                        disabled={busy || offline}
                        onClick={() => setAsking({ personId: p.id, what: 'close' })}
                      >
                        Cerrar sesiones
                      </Button>
                    )}
                    {p.blocked ? (
                      <Button
                        disabled={busy || offline}
                        onClick={() => void act(p.id, 'unblock_user', { user_id: p.id })}
                      >
                        Desbloquear
                      </Button>
                    ) : (
                      <Button
                        variant="danger"
                        disabled={busy || offline}
                        onClick={() => {
                          setReason('')
                          setAsking({ personId: p.id, what: 'block' })
                        }}
                      >
                        Bloquear
                      </Button>
                    )}
                  </div>
                )
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
