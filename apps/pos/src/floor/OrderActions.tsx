import type { OrderItem } from '@pos/core'
import type { Catalog } from '@pos/sync'
import { useState } from 'react'
import { Button } from '../ui/Button'
import { pesos } from '../ui/format'
import { Icon, type IconName } from '../ui/icons'
import { Group, Option } from '../ui/Options'
import { PinPad } from '../ui/PinPad'
import { SidePanel } from '../ui/SidePanel'
import { ApiError } from './api'
import { VOID_REASONS } from './order'
import type { VisibleOrder } from './projection'
import { AskRemotely, type RemoteAsk } from './RemoteAuthorization'
import { fieldClass } from './SignIn'

// What is done with an order already taken (task 1.5): void what was sent, cancel the order,
// move products to another table, change tables, merge tables for a large group and join the
// check of another occupied table into this one. Whatever
// needs a permission the waiter lacks is authorized by the cashier with their PIN on the same
// phone (ADR-008).

/** «Mesa 5» → «la mesa 5»; «Para llevar #12» stays as is (it has no article of its own). */
export const theTable = (label: string) =>
  /^mesa\b/i.test(label.trim()) ? `la ${label.trim().toLowerCase()}` : label.trim()

const NO_CONNECTION =
  'Hace falta conexión con la caja: el PIN se comprueba allá. Revisa el Wi-Fi e intenta de nuevo.'

const NO_NETWORK_TABLES =
  'Sin conexión con la caja: para cambiar o unir mesas hay que ver qué mesas están libres de verdad. Revisa el Wi-Fi.'

const message = (e: unknown) => (e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')

/** What a PIN request holds: the last attempt's error and the wait the hub imposes (ADR-008). */
export interface PinState {
  error: string | null
  attempt: number
  waitMs: number
}

export const noError: PinState = { error: null, attempt: 0, waitMs: 0 }

/** The error of an attempt, with the wait the hub may impose after several wrong PINs. */
export const failure = (e: unknown, previous: PinState): PinState => ({
  error: message(e),
  attempt: previous.attempt + 1,
  waitMs: e instanceof ApiError ? e.waitMs : 0,
})

/**
 * The PIN of whoever authorizes, on the same sign-in keypad: on the fourth digit it is sent by
 * itself. The waiter hands the phone to the cashier; the PIN is not shown or remembered. If nobody
 * who authorizes is in the restaurant, it can be asked from the panel instead (task 1.11d): while
 * that wait lasts, the keypad is hidden.
 */
export function AuthorizeWithPin({
  ready,
  missing,
  online,
  status,
  taken,
  onPin,
  remote,
  onWaitingRemote,
}: {
  ready: boolean
  /** What is left to choose before the PIN. */
  missing: string
  online: boolean
  status: PinState
  taken: boolean
  onPin: (pin: string) => void
  remote?: RemoteAsk
  /** Told while a remote request waits: the panel freezes what it asks for. */
  onWaitingRemote?: (waiting: boolean) => void
}) {
  const [waitingRemote, setWaitingRemote] = useState(false)
  const layout = authorizeLayout(online, ready, waitingRemote)
  if (layout === 'offline')
    return <p className="rounded-lg bg-alert-soft p-3 text-alert-text">{NO_CONNECTION}</p>
  if (layout === 'missing') return <p className="text-muted">{missing}</p>
  return (
    <div className="flex flex-col gap-3">
      {layout === 'waiting_offline' && (
        <p role="alert" className="rounded-lg bg-alert-soft p-3 text-alert-text">
          Se perdió la conexión con la caja: la solicitud sigue en pie y se revisa al volver.
        </p>
      )}
      {!waitingRemote && (
        <div className="flex flex-col gap-2 rounded-xl border border-divider bg-surface-2/60 p-3">
          <p className="font-semibold">Pásale el celular al cajero o al administrador</p>
          <PinPad
            title={taken ? 'Comprobando el PIN…' : 'Que escriba su PIN para autorizar'}
            error={status.error}
            attempt={status.attempt}
            waitMs={status.waitMs}
            taken={taken}
            onComplete={onPin}
          />
        </div>
      )}
      {remote && !taken && (
        <div className="flex flex-col gap-2">
          {!waitingRemote && <p className="text-muted">¿No hay quién autorice en el local?</p>}
          <AskRemotely
            remote={remote}
            onWaiting={(w) => {
              setWaitingRemote(w)
              onWaitingRemote?.(w)
            }}
          />
        </div>
      )}
    </div>
  )
}

/**
 * What the authorization part shows. A remote request already waiting stays on screen through a
 * lost connection (its id and countdown with it): unmounting it would cancel it at the hub. Only
 * closing the panel or «Cancelar la solicitud» cancels it.
 */
export function authorizeLayout(
  online: boolean,
  ready: boolean,
  waitingRemote: boolean,
): 'offline' | 'missing' | 'waiting_offline' | 'ask' {
  if (waitingRemote) return online ? 'ask' : 'waiting_offline'
  if (!online) return 'offline'
  if (!ready) return 'missing'
  return 'ask'
}

/** The reason for a void: one from the list or a typed one. */
function SelectReason({
  reason,
  other,
  onChoose,
  onType,
}: {
  reason: string | null
  other: string
  onChoose: (m: string) => void
  onType: (t: string) => void
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="font-semibold">Motivo</span>
      <Group label="Motivo" className="flex flex-wrap gap-2">
        {VOID_REASONS.map((m) => (
          <Option key={m} selected={reason === m} onChoose={() => onChoose(m)}>
            {m}
          </Option>
        ))}
        <Option selected={reason === 'other'} onChoose={() => onChoose('other')}>
          Otro
        </Option>
      </Group>
      {reason === 'other' && (
        <input
          className={fieldClass}
          maxLength={200}
          value={other}
          placeholder="Escribe el motivo"
          // biome-ignore lint/a11y/noAutofocus: «Otro» was chosen precisely to type it
          autoFocus
          onChange={(e) => onType(e.target.value)}
        />
      )}
    </div>
  )
}

/** The chosen reason as text, or null if missing. */
export const finalReason = (reason: string | null, other: string) =>
  reason === 'other' ? other.trim() || null : reason

/**
 * Void what already went out to the kitchen: how many units (one by default), why and whether the
 * kitchen already made it (counts as waste). Without the permission, the cashier authorizes with
 * their PIN.
 */
export function VoidPanel({
  item,
  withPermission,
  online,
  onClose,
  onVoid,
  remote,
}: {
  item: OrderItem
  withPermission: boolean
  online: boolean
  onClose: () => void
  onVoid: (d: {
    quantity: number
    reason: string
    alreadyPrepared: boolean
    pin: string | null
  }) => Promise<void>
  /** To ask from the panel instead of the PIN (task 1.11d), with what is chosen here. */
  remote?: (d: { quantity: number; reason: string; alreadyPrepared: boolean }) => RemoteAsk
}) {
  const netQuantity = item.quantity - item.voidedQuantity
  const [quantity, setQuantity] = useState(1)
  const [reason, setReason] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const [alreadyPrepared, setAlreadyPrepared] = useState(
    item.status === 'ready' || item.status === 'served',
  )
  const [pin, setPin] = useState(noError)
  const [taken, setTaken] = useState(false)
  /** A remote request waiting: what it asks for cannot change meanwhile. */
  const [frozen, setFrozen] = useState(false)
  const m = finalReason(reason, other)

  const voidItem = async (key: string | null) => {
    if (!m) return
    setTaken(true)
    try {
      await onVoid({ quantity, reason: m, alreadyPrepared, pin: key })
    } catch (e) {
      setPin((p) => failure(e, p))
      setTaken(false)
    }
  }

  return (
    <SidePanel
      opened
      title={`Anular ${item.name}`}
      onClose={onClose}
      footer={
        withPermission ? (
          <div className="flex flex-col gap-2">
            {pin.error && (
              <p role="alert" className="text-alert-text">
                {pin.error}
              </p>
            )}
            <Button
              variant="danger"
              large
              className="w-full"
              disabled={taken || !m}
              onClick={() => voidItem(null)}
            >
              {m ? `Anular ${quantity} ${item.name}` : 'Elige el motivo'}
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-5">
        <fieldset disabled={frozen} className="m-0 flex min-w-0 flex-col gap-5 border-0 p-0">
          {netQuantity > 1 && (
            <div className="flex flex-col gap-2">
              <span className="font-semibold">Cuántas</span>
              <div className="flex items-center gap-3">
                <Button
                  icon="minus"
                  aria-label="Una menos"
                  disabled={quantity <= 1}
                  onClick={() => setQuantity((c) => Math.max(1, c - 1))}
                />
                <span className="figures w-10 text-center text-xl font-bold">{quantity}</span>
                <Button
                  icon="more"
                  aria-label="Una más"
                  disabled={quantity >= netQuantity}
                  onClick={() => setQuantity((c) => Math.min(netQuantity, c + 1))}
                />
                <span className="text-muted">{`de ${netQuantity}`}</span>
              </div>
            </div>
          )}
          <SelectReason reason={reason} other={other} onChoose={setReason} onType={setOther} />
          <div className="flex flex-col gap-2">
            <span className="font-semibold">¿Ya lo hizo la cocina?</span>
            <Group label="Ya lo hizo la cocina" className="flex flex-wrap gap-2">
              <Option selected={!alreadyPrepared} onChoose={() => setAlreadyPrepared(false)}>
                No, todavía no
              </Option>
              <Option selected={alreadyPrepared} onChoose={() => setAlreadyPrepared(true)}>
                Sí, ya se hizo
              </Option>
            </Group>
            <span className="text-sm text-muted">Lo que ya se hizo cuenta como pérdida.</span>
          </div>
        </fieldset>
        {!withPermission && (
          <AuthorizeWithPin
            ready={!!m}
            missing="Elige el motivo y después pásale el celular al cajero para su PIN."
            online={online}
            status={pin}
            taken={taken}
            onPin={(key) => voidItem(key)}
            remote={m && remote ? remote({ quantity, reason: m, alreadyPrepared }) : undefined}
            onWaitingRemote={setFrozen}
          />
        )}
        <p className="text-sm text-muted">
          Si la cocina todavía no lo había entregado, recibe una comanda «ANULAR».
        </p>
      </div>
    </SidePanel>
  )
}

/** The tables to choose from, by zone. `occupiedIds`: table → text of who has it. */
function SelectTable({
  catalog,
  occupiedIds,
  exclude,
  selectedIds,
  onlyFree,
  onChoose,
}: {
  catalog: Catalog
  occupiedIds: Map<string, string>
  exclude: string[]
  selectedIds: string[]
  onlyFree: boolean
  onChoose: (tableId: string) => void
}) {
  return (
    <div className="flex flex-col gap-3">
      {catalog.zones.map((z) => {
        const tables = catalog.tables.filter((m) => m.zoneId === z.id && !exclude.includes(m.id))
        if (tables.length === 0) return null
        return (
          <Group key={z.id} label={z.name} className="flex flex-col gap-2">
            <span className="text-sm font-semibold text-muted">{z.name}</span>
            <div className="flex flex-wrap gap-2">
              {tables.map((m) => {
                const takenPath = occupiedIds.get(m.id)
                const locked = onlyFree && takenPath !== undefined && !selectedIds.includes(m.id)
                return locked ? (
                  <span
                    key={m.id}
                    className="inline-flex min-h-12 items-center rounded-full border border-dashed border-line px-4 text-muted"
                  >
                    {`${m.name} · ${takenPath}`}
                  </span>
                ) : (
                  <Option
                    key={m.id}
                    selected={selectedIds.includes(m.id)}
                    onChoose={() => onChoose(m.id)}
                    label={`Mesa ${m.name}${takenPath ? `, ${takenPath}` : ', libre'}`}
                  >
                    {takenPath ? `${m.name} · ${takenPath}` : m.name}
                  </Option>
                )
              })}
            </div>
          </Group>
        )
      })}
    </div>
  )
}

/** Move the whole check to another free table (the group changed places). */
export function ChangeTablePanel({
  online,
  catalog,
  occupiedIds,
  current,
  onClose,
  onChange,
}: {
  online: boolean
  catalog: Catalog
  occupiedIds: Map<string, string>
  current: string[]
  onClose: () => void
  onChange: (tableId: string) => Promise<void>
}) {
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const name = catalog.tables.find((m) => m.id === selected)?.name
  return (
    <SidePanel
      opened
      title="Cambiar de mesa"
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {error && (
            <p role="alert" className="text-alert-text">
              {error}
            </p>
          )}
          <Button
            variant="main"
            large
            className="w-full"
            disabled={!selected || !online}
            onClick={() => selected && onChange(selected).catch((e) => setError(message(e)))}
          >
            {!online ? 'Sin conexión' : name ? `Pasar a la mesa ${name}` : 'Elige la mesa nueva'}
          </Button>
        </div>
      }
    >
      {!online && (
        <p className="mb-4 rounded-lg bg-alert-soft p-3 text-alert-text">{NO_NETWORK_TABLES}</p>
      )}
      <p className="mb-4 text-muted">
        Todo el pedido pasa a la mesa nueva. Si la cocina ya tiene algo, le llega «CAMBIO DE MESA».
      </p>
      <SelectTable
        catalog={catalog}
        occupiedIds={occupiedIds}
        exclude={current}
        selectedIds={selected ? [selected] : []}
        onlyFree
        onChoose={setSelected}
      />
    </SidePanel>
  )
}

/** Join free tables to this order's table for a large group, or release them. */
export function MergeTablesPanel({
  online,
  catalog,
  occupiedIds,
  tableId,
  merged,
  onClose,
  onSave,
}: {
  online: boolean
  catalog: Catalog
  occupiedIds: Map<string, string>
  tableId: string
  merged: string[]
  onClose: () => void
  onSave: (add: string[], remove: string[]) => Promise<void>
}) {
  const [selectedIds, setSelectedIds] = useState(merged)
  const [error, setError] = useState<string | null>(null)
  const add = selectedIds.filter((m) => !merged.includes(m))
  const remove = merged.filter((m) => !selectedIds.includes(m))
  const main = catalog.tables.find((m) => m.id === tableId)?.name
  return (
    <SidePanel
      opened
      title={`Unir mesas con la mesa ${main ?? ''}`}
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {error && (
            <p role="alert" className="text-alert-text">
              {error}
            </p>
          )}
          <Button
            variant="main"
            large
            className="w-full"
            disabled={(add.length === 0 && remove.length === 0) || !online}
            onClick={() => onSave(add, remove).catch((e) => setError(message(e)))}
          >
            Guardar
          </Button>
        </div>
      }
    >
      {!online && (
        <p className="mb-4 rounded-lg bg-alert-soft p-3 text-alert-text">{NO_NETWORK_TABLES}</p>
      )}
      <p className="mb-4 text-muted">
        Para un grupo grande: las mesas que elijas quedan ocupadas con este mismo pedido y en el
        plano se ven unidas. Toca una unida para soltarla.
      </p>
      <SelectTable
        catalog={catalog}
        occupiedIds={occupiedIds}
        exclude={[tableId]}
        selectedIds={selectedIds}
        onlyFree
        onChoose={(m) =>
          setSelectedIds((e) => (e.includes(m) ? e.filter((x) => x !== m) : [...e, m]))
        }
      />
    </SidePanel>
  )
}

/** Move products from this order to another table (someone changed tables with their things). */
/** What is moved of a line: all its units, or some of them (the line is split first). */
export interface MoveSelection {
  itemId: string
  units: number
}

export function MovePanel({
  order,
  catalog,
  occupiedIds,
  online,
  onClose,
  onMove,
}: {
  order: VisibleOrder
  catalog: Catalog
  occupiedIds: Map<string, string>
  online: boolean
  onClose: () => void
  onMove: (selection: MoveSelection[], tableId: string) => Promise<void>
}) {
  const items = Object.values(order.status.items)
    .filter((i) => i.status !== 'voided' && i.quantity > i.voidedQuantity)
    .sort((a, b) => a.position - b.position)
  const live = (i: (typeof items)[number]) => i.quantity - i.voidedQuantity
  // How many units of each chosen line go: all by default; with several, «−» leaves some here.
  const [units, setUnits] = useState<Map<string, number>>(new Map())
  const [table, setTable] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const people = [...new Set(items.map((i) => i.guest).filter((c) => c !== null))].sort(
    (a, b) => (a ?? 0) - (b ?? 0),
  )
  const name = catalog.tables.find((m) => m.id === table)?.name
  const selection = [...units].map(([itemId, n]) => ({ itemId, units: n }))
  const total = selection.reduce((s, x) => s + x.units, 0)
  const toggle = (i: (typeof items)[number]) =>
    setUnits((m) => {
      const next = new Map(m)
      if (next.has(i.id)) next.delete(i.id)
      else next.set(i.id, live(i))
      return next
    })
  const step = (i: (typeof items)[number], delta: number) =>
    setUnits((m) => {
      const next = new Map(m)
      const n = Math.max(1, Math.min(live(i), (next.get(i.id) ?? live(i)) + delta))
      next.set(i.id, n)
      return next
    })
  const move = () => {
    if (!online) return setError('Mover productos pide conexión con la caja. Revisa el Wi-Fi.')
    if (selection.length === 0 || !table) return
    onMove(selection, table).catch((e) => setError(message(e)))
  }
  return (
    <SidePanel
      opened
      title="Mover productos"
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {error && (
            <p role="alert" className="text-alert-text">
              {error}
            </p>
          )}
          <Button
            variant="main"
            large
            className="w-full"
            disabled={selection.length === 0 || !table}
            onClick={move}
          >
            {selection.length === 0
              ? 'Elige qué mover'
              : !name
                ? 'Elige la mesa'
                : `Mover ${total} a la mesa ${name}`}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-2">
          <span className="font-semibold">Qué se mueve</span>
          {people.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {people.map((c) => (
                <Button
                  key={c}
                  onClick={() =>
                    setUnits(
                      new Map(items.filter((i) => i.guest === c).map((i) => [i.id, live(i)])),
                    )
                  }
                >
                  {`Todo de P${c}`}
                </Button>
              ))}
            </div>
          )}
          <Group label="Productos" className="flex flex-col gap-2">
            {items.map((i) => {
              const chosen = units.get(i.id)
              return (
                <div key={i.id} className="flex flex-col gap-1">
                  <Option
                    shape="card"
                    selected={chosen !== undefined}
                    onChoose={() => toggle(i)}
                    detail={
                      [i.guest ? `P${i.guest}` : null, i.notes].filter(Boolean).join(' · ') ||
                      undefined
                    }
                  >
                    {`${live(i)} × ${i.name}`}
                  </Option>
                  {/* Of a line of several, how many go: the rest stays at this table. */}
                  {chosen !== undefined && live(i) > 1 && (
                    <div className="flex items-center gap-2 pl-2">
                      <Button
                        icon="minus"
                        aria-label={`Mover una ${i.name} menos`}
                        disabled={chosen <= 1}
                        onClick={() => step(i, -1)}
                      />
                      <span className="figures min-w-24 text-center font-semibold">
                        {`${chosen} de ${live(i)}`}
                      </span>
                      <Button
                        icon="more"
                        aria-label={`Mover una ${i.name} más`}
                        disabled={chosen >= live(i)}
                        onClick={() => step(i, 1)}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </Group>
        </div>
        <div className="flex flex-col gap-2">
          <span className="font-semibold">A qué mesa</span>
          <span className="text-sm text-muted">
            Si la mesa ya tiene pedido, se suman a ese; si está libre, se abre uno.
          </span>
          <SelectTable
            catalog={catalog}
            occupiedIds={occupiedIds}
            exclude={
              order.status.tableId ? [order.status.tableId, ...order.status.mergedTables] : []
            }
            selectedIds={table ? [table] : []}
            onlyFree={false}
            onChoose={setTable}
          />
        </div>
      </div>
    </SidePanel>
  )
}

/**
 * Cancel the whole order: reason and, without the permission, the PIN of whoever authorizes. One
 * without products only keeps its table: whoever takes orders frees it, with nobody's PIN.
 */
export function CancelPanel({
  table,
  withTable = true,
  empty = false,
  withPermission: mayCancel,
  online,
  inKitchen,
  withPayments,
  onClose,
  onCancel,
  remote,
}: {
  /** «Mesa 5», so the button says which order. */
  table: string
  withTable?: boolean
  /** The order has no products, not even voided ones. */
  empty?: boolean
  withPermission: boolean
  online: boolean
  inKitchen: number
  withPayments: boolean
  onClose: () => void
  onCancel: (d: { reason: string; pin: string | null; empty: boolean }) => Promise<void>
  /** To ask from the panel instead of the PIN (task 1.11d), with the chosen reason. */
  remote?: (d: { reason: string }) => RemoteAsk
}) {
  const [reason, setReason] = useState<string | null>(null)
  const [other, setOther] = useState('')
  const [pin, setPin] = useState(noError)
  const [taken, setTaken] = useState(false)
  const [frozen, setFrozen] = useState(false)
  const m = finalReason(reason, other)
  const withPermission = mayCancel || empty
  const frees = empty && withTable
  const cancel = async (key: string | null) => {
    if (!m) return
    setTaken(true)
    try {
      await onCancel({ reason: m, pin: key, empty })
    } catch (e) {
      setPin((p) => failure(e, p))
      setTaken(false)
    }
  }
  return (
    <SidePanel
      opened
      title={frees ? `Liberar ${theTable(table)}` : `Cancelar el pedido de ${theTable(table)}`}
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {withPermission && pin.error && (
            <p role="alert" className="text-alert-text">
              {pin.error}
            </p>
          )}
          <div className="flex gap-2">
            <Button large className="flex-1" onClick={onClose}>
              Volver
            </Button>
            {withPermission && (
              <Button
                variant="danger"
                large
                className="flex-1"
                disabled={taken || !m || withPayments}
                onClick={() => cancel(null)}
              >
                {!m ? 'Elige el motivo' : frees ? 'Sí, liberarla' : 'Sí, cancelarlo'}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        {withPayments ? (
          <p className="rounded-lg bg-alert-soft p-3 text-alert-text">
            Este pedido ya tiene pagos: primero hay que anularlos en caja.
          </p>
        ) : (
          <p className="rounded-lg bg-alert-soft p-3 text-alert-text">
            {frees
              ? 'No tiene productos: se cierra sin cobrar y la mesa queda libre.'
              : inKitchen > 0
                ? `Se quita todo el pedido y la cocina recibe «ANULAR» de lo que tenía (${inKitchen}). La mesa queda libre.`
                : 'Se quita todo el pedido y la mesa queda libre.'}
          </p>
        )}
        {!withPayments && (
          <fieldset disabled={frozen} className="m-0 min-w-0 border-0 p-0">
            <SelectReason reason={reason} other={other} onChoose={setReason} onType={setOther} />
          </fieldset>
        )}
        {!withPermission && !withPayments && (
          <AuthorizeWithPin
            ready={!!m}
            missing="Elige el motivo y después pásale el celular al cajero para su PIN."
            online={online}
            status={pin}
            taken={taken}
            onPin={(key) => cancel(key)}
            remote={m && remote ? remote({ reason: m }) : undefined}
            onWaitingRemote={setFrozen}
          />
        )}
      </div>
    </SidePanel>
  )
}

/** Another table's order that can be joined into this one, as the panel shows it. */
export interface JoinOption {
  orderId: string
  /** «Mesa 5», or «Mesa 5 + 6» for a group. */
  label: string
  waiter: string | null
  units: number
  total: number
  notes: string | null
  /** Changes there waiting for «Enviar»: joining sends them to the kitchen first. */
  changes: number
  /** Why it cannot be joined, in words (`whyNotJoin`); null if it can. */
  block: string | null
  /** It has discounts: the block leads to its check, where they are removed. */
  discounted?: boolean
  /** Zone of its table: the list is grouped by zone, like moving and changing tables. */
  zone: string | null
}

/**
 * Join the check of another occupied table into this one (owner, 10-nov-2026): its products and
 * its note pass here and its table becomes free. The join prints nothing; only changes that were
 * waiting there for «Enviar» go out first, as its «CAMBIO».
 */
export function JoinOrdersPanel({
  online,
  here,
  options,
  orderDiscount = false,
  onClose,
  onJoin,
  onSeeDiscounts,
}: {
  online: boolean
  /** «Mesa 3»: where the check stays. */
  here: string
  options: JoinOption[]
  /**
   * This check has a discount to the whole check: it stays fixed in pesos on what it had and does
   * not cover what arrives (DINERO.md#descuentos); it is said before joining.
   */
  orderDiscount?: boolean
  onClose: () => void
  onJoin: (orderId: string) => Promise<void>
  /** Go to the check of that order, to remove its discounts. */
  onSeeDiscounts?: (orderId: string) => void
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [taken, setTaken] = useState(false)
  const selected = options.find((o) => o.orderId === selectedId) ?? null
  const join = async () => {
    if (!selected) return
    setTaken(true)
    setError(null)
    try {
      await onJoin(selected.orderId)
    } catch (e) {
      setError(message(e))
      setTaken(false)
    }
  }
  const other = selected?.label.toLowerCase()
  /** What happens, said before confirming: what passes, whose it was and that it cannot be undone. */
  const consequence = (o: JoinOption) => {
    const from = o.label.toLowerCase()
    const what =
      o.units === 0
        ? `La ${from} todavía no tiene productos: queda libre.`
        : `${o.units === 1 ? 'El producto' : `Los ${o.units} productos`} de la ${from}${o.waiter ? ` (de ${o.waiter})` : ''} ${o.units === 1 ? 'pasa' : 'pasan'} a esta cuenta y la ${from} queda libre.`
    const first =
      o.changes > 0
        ? `${o.changes === 1 ? 'Primero sale a cocina, en papel, el cambio' : `Primero salen a cocina, en papel, los ${o.changes} cambios`} que la ${from} tenía sin enviar. `
        : ''
    const discount = orderDiscount
      ? ' El descuento de esta cuenta no cubre lo que llega: después de juntar, reaplícalo en la cuenta.'
      : ''
    return `${first}${what}${o.notes ? ' Su nota se suma a la de este pedido.' : ''}${discount} No se puede deshacer.`
  }
  return (
    <SidePanel
      opened
      title="Juntar con otra mesa"
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {error && (
            <p role="alert" className="text-alert-text">
              {error}
            </p>
          )}
          {selected && <p>{consequence(selected)}</p>}
          <div className="flex gap-2">
            <Button
              large
              className="flex-1"
              onClick={() => (selected && !taken ? setSelectedId(null) : onClose())}
            >
              Volver
            </Button>
            <Button
              variant="main"
              large
              className="flex-1"
              disabled={!selected || !online || taken}
              onClick={join}
            >
              {!online
                ? 'Sin conexión'
                : taken
                  ? 'Juntando…'
                  : selected
                    ? selected.changes > 0
                      ? `Enviar y juntar la ${other}`
                      : `Sí, juntar la ${other}`
                    : options.some((o) => !o.block)
                      ? 'Elige la mesa'
                      : 'No hay mesa para juntar'}
            </Button>
          </div>
        </div>
      }
    >
      {!online && (
        <p className="mb-4 rounded-lg bg-alert-soft p-3 text-alert-text">
          Sin conexión con la caja: para juntar cuentas hay que ver las dos como están de verdad.
          Revisa el Wi-Fi.
        </p>
      )}
      <p className="mb-4 text-muted">
        {`Lo que tiene la otra mesa pasa a esta cuenta, en la ${here.toLowerCase()}. Lo que ya está en cocina sigue igual: la pantalla de cocina lo muestra en esta mesa, sin papel.`}
      </p>
      {options.length === 0 ? (
        <p className="text-muted">No hay otra mesa ocupada.</p>
      ) : (
        <div className="flex flex-col gap-5">
          {[...new Set(options.map((o) => o.zone ?? ''))].map((zone) => (
            <Group
              key={zone || 'none'}
              label={zone ? `Mesas ocupadas de ${zone}` : 'Mesas ocupadas'}
              className="flex flex-col gap-2"
            >
              {zone && new Set(options.map((o) => o.zone ?? '')).size > 1 && (
                <h3 className="font-semibold text-muted">{zone}</h3>
              )}
              {options
                .filter((o) => (o.zone ?? '') === zone)
                .map((o) => (
                  <div key={o.orderId} className="flex flex-col gap-1">
                    {/* One that cannot be joined shows why without tapping it (dashed and dimmed). */}
                    <Option
                      shape="card"
                      selected={o.orderId === selectedId}
                      disabled={!!o.block || taken}
                      describedBy={o.block ? `join-block-${o.orderId}` : undefined}
                      onChoose={() => {
                        setError(null)
                        setSelectedId(o.orderId === selectedId ? null : o.orderId)
                      }}
                      detail={[
                        o.units === 0
                          ? 'Sin productos'
                          : `${o.units} ${o.units === 1 ? 'producto' : 'productos'} · ${pesos(o.total)}`,
                        o.notes && `Nota: ${o.notes}`,
                        o.changes > 0 &&
                          `${o.changes === 1 ? '1 cambio' : `${o.changes} cambios`} sin enviar (salen al juntar)`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    >
                      {o.waiter ? `${o.label} · ${o.waiter}` : o.label}
                    </Option>
                    {o.block && (
                      <p id={`join-block-${o.orderId}`} className="px-1 text-alert-text">
                        {o.block}
                      </p>
                    )}
                    {o.block && o.discounted && onSeeDiscounts && (
                      <Button
                        variant="ghost"
                        className="self-start"
                        onClick={() => onSeeDiscounts(o.orderId)}
                      >
                        {`Ver los descuentos de ${theTable(o.label)}`}
                      </Button>
                    )}
                  </div>
                ))}
            </Group>
          ))}
        </div>
      )}
    </SidePanel>
  )
}

/** What can be done with the whole order (with no order yet, only merging tables). */
export function OrderActionsPanel({
  withTable,
  withOrder,
  empty = false,
  canJoin = true,
  onClose,
  onChoose,
}: {
  withTable: boolean
  withOrder: boolean
  /** The order has no products. */
  empty?: boolean
  /** There is another occupied table: without one, «Juntar con otra mesa» does not show. */
  canJoin?: boolean
  onClose: () => void
  onChoose: (a: 'move' | 'table' | 'merge' | 'join' | 'waiter' | 'cancel') => void
}) {
  const frees = empty && withTable
  const options: {
    action: 'move' | 'table' | 'merge' | 'join' | 'waiter'
    icon: IconName
    text: string
    detail: string
  }[] = [
    ...(withTable && withOrder
      ? ([
          {
            action: 'table',
            icon: 'table',
            text: 'Cambiar de mesa',
            detail: 'Todo el pedido pasa a otra mesa libre',
          },
        ] as const)
      : []),
    ...(withTable
      ? ([
          {
            action: 'merge',
            icon: 'people',
            text: 'Unir mesas',
            detail: 'Un grupo grande ocupa varias mesas',
          },
        ] as const)
      : []),
    ...(withTable && withOrder && canJoin
      ? ([
          {
            action: 'join',
            icon: 'orders',
            text: 'Juntar con otra mesa',
            detail: 'Lo que tiene otra mesa ocupada pasa a esta cuenta',
          },
        ] as const)
      : []),
    ...(withOrder
      ? ([
          {
            action: 'move',
            icon: 'seat',
            text: 'Mover productos',
            detail: 'Pasar algunos a otra mesa',
          },
          {
            action: 'waiter',
            icon: 'person',
            text: 'Pasar a otro mesero',
            detail: 'Otro mesero atiende la mesa desde ahora',
          },
        ] as const)
      : []),
  ]
  const cssClass =
    'flex min-h-16 w-full items-center gap-3 rounded-lg border border-line bg-surface px-4 text-left focus-visible:outline-3 focus-visible:outline-focus'
  return (
    <SidePanel opened title="Mesa y pedido" onClose={onClose}>
      <ul className="flex flex-col gap-2">
        {options.map((o) => (
          <li key={o.action}>
            <button type="button" onClick={() => onChoose(o.action)} className={cssClass}>
              <Icon name={o.icon} className="size-6 shrink-0" />
              <span className="flex flex-col">
                <span className="font-semibold">{o.text}</span>
                <span className="text-sm text-muted">{o.detail}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {withOrder && (
        // Away from everything else: it is the only thing that cannot be undone.
        <div className="mt-8 border-t border-divider pt-4">
          <button
            type="button"
            onClick={() => onChoose('cancel')}
            className={`${cssClass} border-alert-strong/50 text-alert-text`}
          >
            <Icon name="erase" className="size-6 shrink-0" />
            <span className="flex flex-col">
              <span className="font-semibold">
                {frees ? 'Liberar la mesa' : 'Cancelar el pedido'}
              </span>
              <span className="text-sm">
                {frees
                  ? 'No tiene productos: queda libre, con motivo'
                  : 'Quita todo el pedido de la mesa, con motivo'}
              </span>
            </span>
          </button>
        </div>
      )}
    </SidePanel>
  )
}

/**
 * Pass the table to another waiter (`WaiterAssigned`): who serves it from now on. The supervisor
 * authorizes it with their PIN or from the panel; whoever has «Pasar una mesa a otro mesero» (the
 * cashier, from the register) does it with their own session.
 */
export function WaiterPanel({
  table,
  current,
  staff,
  withPermission,
  online,
  onClose,
  onAssign,
  remote,
}: {
  table: string
  /** Who serves it now (not offered). */
  current: string
  staff: readonly { id: string; name: string }[]
  withPermission: boolean
  online: boolean
  onClose: () => void
  onAssign: (d: { waiterId: string; pin: string | null }) => Promise<void>
  remote?: (d: { waiterId: string }) => RemoteAsk
}) {
  const [waiterId, setWaiterId] = useState<string | null>(null)
  const [pin, setPin] = useState(noError)
  const [taken, setTaken] = useState(false)
  const [frozen, setFrozen] = useState(false)
  const name = staff.find((p) => p.id === waiterId)?.name ?? null
  const currentName = staff.find((p) => p.id === current)?.name ?? null
  const assign = async (key: string | null) => {
    if (!waiterId) return
    setTaken(true)
    try {
      await onAssign({ waiterId, pin: key })
    } catch (e) {
      setPin((p) => failure(e, p))
      setTaken(false)
    }
  }
  const others = staff
    .filter((p) => p.id !== current)
    .sort((a, b) => a.name.localeCompare(b.name, 'es'))
  return (
    <SidePanel
      opened
      title={`Pasar ${theTable(table)} a otro mesero`}
      onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {withPermission && pin.error && (
            <p role="alert" className="text-alert-text">
              {pin.error}
            </p>
          )}
          <div className="flex gap-2">
            <Button large className="flex-1" onClick={onClose}>
              Volver
            </Button>
            {withPermission && (
              <Button
                variant="main"
                large
                className="flex-1"
                disabled={taken || !name || !online}
                onClick={() => assign(null)}
              >
                {name ? `Pasarla a ${name}` : 'Elige el mesero'}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-muted">
          {currentName
            ? `Hoy la atiende ${currentName}. Sus ventas pasan a quien la reciba desde ahora.`
            : 'Lo que se venda desde ahora queda a nombre de quien la reciba.'}
        </p>
        {!online && <p className="rounded-lg bg-alert-soft p-3 text-alert-text">{NO_CONNECTION}</p>}
        <fieldset disabled={frozen} className="m-0 min-w-0 border-0 p-0">
          <Group label="Mesero" single className="grid grid-cols-2 gap-2">
            {others.map((p) => (
              <Option
                key={p.id}
                radio
                shape="card"
                selected={waiterId === p.id}
                onChoose={() => setWaiterId(p.id)}
              >
                {p.name}
              </Option>
            ))}
          </Group>
          {others.length === 0 && <p className="text-muted">No hay otro mesero en el personal.</p>}
        </fieldset>
        {!withPermission && (
          <AuthorizeWithPin
            ready={!!waiterId}
            missing="Elige el mesero y después pásale el celular al supervisor para su PIN."
            online={online}
            status={pin}
            taken={taken}
            onPin={(key) => assign(key)}
            remote={waiterId && remote ? remote({ waiterId }) : undefined}
            onWaitingRemote={setFrozen}
          />
        )}
      </div>
    </SidePanel>
  )
}
