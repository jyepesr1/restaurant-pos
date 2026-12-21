import type { Catalog } from '@pos/sync'
import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { Button } from '../ui/Button'
import { Label, type Tone } from '../ui/Label'
import { navigate } from '../ui/route'
import { useNotify } from '../ui/toasts'
import { floor, useFloor } from './context'
import { FloorFrame } from './FloorFrame'
import {
  conflictText,
  pendingOf,
  quarantineText,
  type ReviewConflict,
  type Review as ReviewData,
  type ReviewEntry,
  type ReviewQuarantine,
  type ReviewText,
  rejectionText,
  settledLabel,
  settledOf,
  whoAndWhen,
} from './review-text'
import { Confirm } from './Staff'

// «Para revisar» (closing of phase 1): what the register PC saved with a warning (a conflict), put
// aside (quarantine) or did not take (rejected), with what to do. For whoever closes the register
// or reads the reports; discarding something put aside, for whoever manages the devices.

/** Who sees «Para revisar»: whoever closes the register or reads the reports (as the hub asks). */
export const REVIEW_PERMISSIONS: readonly string[] = ['close_register_shift', 'view_reports']

const message = (e: unknown) => (e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')

export function Review() {
  const notify = useNotify()
  const { catalog, session } = useFloor()
  const [review, setReview] = useState<ReviewData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(
    () =>
      floor
        .review()
        .then((r) => {
          setReview(r)
          setError(null)
        })
        .catch((e) => setError(message(e))),
    [],
  )
  useEffect(() => {
    void load()
  }, [load])

  const act = async (id: string, job: () => Promise<void>, done: string) => {
    setBusy(id)
    try {
      await job()
      notify(done)
    } catch (e) {
      notify(message(e))
    } finally {
      setBusy(null)
      await load()
    }
  }

  return (
    <FloorFrame title="Para revisar">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 p-4 md:p-6">
        {!review && !error && <p className="text-muted">Leyendo lo que apartó el PC de caja…</p>}
        {error && (
          <div className="flex flex-col items-start gap-2 rounded-xl bg-alert-soft p-3">
            <p role="alert" className="text-alert-text">
              {error}
            </p>
            <Button onClick={() => void load()}>Intentar de nuevo</Button>
          </div>
        )}
        {review && (
          <ReviewList
            review={review}
            catalog={catalog}
            busy={busy}
            closesRegister={session?.permissions.includes('close_register_shift') ?? false}
            onReviewed={(c) =>
              void act(c.id, () => floor.markConflictReviewed(c.id), 'Quedó como revisado')
            }
            onDiscard={(q) =>
              void act(
                q.event_id,
                () => floor.discardQuarantined(q.event_id),
                'Lo descartaste: no se aplicará',
              )
            }
          />
        )}
      </div>
    </FloorFrame>
  )
}

/** The three lists: what is waiting, what was not taken, and what was already looked at. */
export function ReviewList({
  review,
  catalog,
  busy = null,
  closesRegister = true,
  onReviewed,
  onDiscard,
}: {
  review: ReviewData
  catalog: Catalog | null
  /** «Ir a la caja» only for whoever can close it (with only the reports, the close is not theirs). */
  closesRegister?: boolean
  /** The entry whose action is being saved. */
  busy?: string | null
  onReviewed: (c: ReviewConflict) => void
  onDiscard: (q: ReviewQuarantine) => void
}) {
  const [showSettled, setShowSettled] = useState(false)
  const pending = pendingOf(review)
  const settled = settledOf(review)
  const waiting = pending.conflicts.length + pending.quarantined.length
  const done = settled.conflicts.length + settled.quarantined.length
  return (
    <>
      <p className="text-muted">
        Lo que el PC de caja recibió de los equipos y no tomó tal cual: lo guardó con un aviso, lo
        apartó o no lo aceptó. Nada de esto cambió una cuenta ni el dinero por su cuenta.
      </p>

      <section aria-labelledby="review-pending" className="flex flex-col gap-3">
        <h2 id="review-pending" className="text-xl font-bold tracking-tight">
          {waiting === 0 ? 'Por revisar' : `Por revisar (${waiting})`}
        </h2>
        {waiting === 0 && (
          <p className="rounded-2xl border border-dashed border-border p-4 text-muted">
            No hay nada por revisar.
          </p>
        )}
        <ul className="flex flex-col gap-3">
          {pending.conflicts.map((c) => (
            <Card
              key={c.id}
              entry={c}
              kind="conflict"
              text={conflictText(c, catalog)}
              actions={
                <>
                  <OrderLink entry={c} />
                  <Button
                    variant="main"
                    icon="check"
                    disabled={busy === c.id}
                    onClick={() => onReviewed(c)}
                  >
                    {busy === c.id ? 'Guardando…' : 'Marcar como revisado'}
                  </Button>
                </>
              }
            />
          ))}
          {pending.quarantined.map((q) => (
            <Card
              key={q.event_id}
              entry={q}
              kind="quarantine"
              text={quarantineText(q, catalog)}
              actions={
                q.money ? (
                  closesRegister ? (
                    <Button icon="bill" onClick={() => navigate('/register')}>
                      Ir a la caja
                    </Button>
                  ) : (
                    <p className="text-sm text-muted">Lo revisa quien cierra la caja.</p>
                  )
                ) : review.can_discard ? (
                  <Discard
                    what={quarantineText(q, catalog).what}
                    busy={busy === q.event_id}
                    onConfirm={() => onDiscard(q)}
                  />
                ) : (
                  <p className="text-sm text-muted">
                    Descartarlo lo hace quien administra los equipos.
                  </p>
                )
              }
            />
          ))}
        </ul>
      </section>

      {review.rejected.length > 0 && (
        <section aria-labelledby="review-rejected" className="flex flex-col gap-3">
          <h2 id="review-rejected" className="text-xl font-bold tracking-tight">
            No aceptado en los últimos 7 días
          </h2>
          <p className="text-sm text-muted">
            El equipo que lo mandó ya lo avisó en su pantalla. Queda aquí para consultarlo.
          </p>
          <ul className="flex flex-col gap-3">
            {review.rejected.map((r) => (
              <Card
                key={r.event_id}
                entry={r}
                kind="rejected"
                text={rejectionText(r, catalog)}
                settled={r.resolved ? settledLabel(r.resolved) : undefined}
              />
            ))}
          </ul>
        </section>
      )}

      {done > 0 && (
        <section aria-label="Ya revisado" className="flex flex-col gap-3">
          <Button
            variant="ghost"
            className="self-start"
            aria-expanded={showSettled}
            onClick={() => setShowSettled(!showSettled)}
          >
            {showSettled
              ? 'Ocultar lo ya revisado'
              : `Ver lo ya revisado en los últimos 7 días (${done})`}
          </Button>
          {showSettled && (
            <ul className="flex flex-col gap-3">
              {settled.conflicts.map((c) => (
                <Card
                  key={c.id}
                  entry={c}
                  kind="conflict"
                  text={conflictText(c, catalog)}
                  settled={`Revisado${c.reviewed?.by ? ` por ${c.reviewed.by}` : ''}`}
                />
              ))}
              {settled.quarantined.map((q) => (
                <Card
                  key={q.event_id}
                  entry={q}
                  kind="quarantine"
                  text={quarantineText(q, catalog)}
                  settled={q.resolved ? settledLabel(q.resolved) : 'Descartado'}
                />
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  )
}

const KIND: Record<'conflict' | 'quarantine' | 'rejected', { name: string; tone: Tone }> = {
  conflict: { name: 'Guardado con aviso', tone: 'progress' },
  quarantine: { name: 'Apartado', tone: 'warning' },
  rejected: { name: 'No aceptado', tone: 'neutral' },
}

function Card({
  entry,
  kind,
  text,
  actions,
  settled,
}: {
  entry: ReviewEntry
  kind: keyof typeof KIND
  text: ReviewText
  actions?: ReactNode
  /** «Revisado por Ana»: it is no longer waiting. */
  settled?: string
}) {
  const meta = whoAndWhen(entry)
  return (
    <li className="flex flex-col gap-2 rounded-2xl border border-divider bg-surface p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Label tone={KIND[kind].tone}>{KIND[kind].name}</Label>
        {settled && (
          <Label tone="free" icon="check">
            {settled}
          </Label>
        )}
      </div>
      <h3 className="text-lg font-semibold">{text.what}</h3>
      {meta && <p className="text-sm text-muted">{meta}</p>}
      <p>{text.why}</p>
      {text.todo && !settled && (
        <p>
          <span className="font-semibold">Qué hacer: </span>
          {text.todo}
        </p>
      )}
      {actions && !settled && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </li>
  )
}

/** To the order an entry is about, while it is open (to join it, charge it or fix it). */
function OrderLink({ entry }: { entry: ReviewEntry }) {
  const order = entry.order
  if (order?.status !== 'open') return null
  const target = order.tableId
    ? `/order?table=${order.tableId}&order=${order.id}`
    : `/order?order=${order.id}`
  return (
    <Button icon="table" onClick={() => navigate(target)}>
      {order.tableId ? 'Abrir la mesa' : 'Abrir el pedido'}
    </Button>
  )
}

/** Discarding asks first: it is work that will never be applied. */
function Discard({
  what,
  busy,
  onConfirm,
}: {
  what: string
  busy: boolean
  onConfirm: () => void
}) {
  const [asking, setAsking] = useState(false)
  if (asking)
    return (
      <div className="w-full">
        <Confirm
          question="¿Descartarlo? No se aplicará nunca. Hazlo después de rehacerlo a mano, si hacía falta."
          yes="Descartar"
          taken={busy}
          onConfirm={onConfirm}
          onCancel={() => setAsking(false)}
        />
      </div>
    )
  return (
    <Button
      variant="ghost"
      icon="close"
      aria-label={`Descartar: ${what}`}
      onClick={() => setAsking(true)}
    >
      Descartar
    </Button>
  )
}
