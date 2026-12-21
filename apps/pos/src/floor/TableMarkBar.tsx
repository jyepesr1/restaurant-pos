import { useEffect, useState } from 'react'
import { Button } from '../ui/Button'
import { Icon } from '../ui/icons'
import { type MarkType, noteClass } from './order-entry-helpers'
import type { TableMark } from './projection'

/**
 * A free table can be marked dirty (a group just left) or reserved, with who and when (closing of
 * phase 1). Opening an order on it takes the mark off: someone sat.
 */
export function TableMarkBar({
  tableId,
  mark,
  onMark,
}: {
  tableId: string
  mark: TableMark | null
  onMark: (type: MarkType, note: string | null) => void
}) {
  const [reserving, setReserving] = useState(false)
  const [note, setNote] = useState('')
  // A different table: the form starts again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the table changes
  useEffect(() => {
    setReserving(false)
    setNote('')
  }, [tableId])
  if (mark?.kind === 'dirty')
    return (
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border-2 border-neutral-strong bg-neutral-soft p-3 text-neutral-text">
        <Icon name="broom" className="size-5 shrink-0" />
        <span className="flex-1 font-semibold">Esta mesa está sucia</span>
        <Button variant="main" icon="check" onClick={() => onMark('TableCleaned', null)}>
          Ya está limpia
        </Button>
      </div>
    )
  if (mark?.kind === 'reserved')
    return (
      <div className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border-2 border-action-strong bg-action-soft p-3 text-action-text">
        <Icon name="calendar" className="size-5 shrink-0" />
        <span className="flex-1 font-semibold">
          {mark.note ? `Reservada: ${mark.note}` : 'Reservada'}
          <span className="block text-sm font-normal">
            Cuando lleguen, empieza el pedido: la reserva se quita sola.
          </span>
        </span>
        <Button onClick={() => onMark('TableReservationCanceled', null)}>Quitar reserva</Button>
      </div>
    )
  if (reserving)
    return (
      <form
        className="mb-3 flex flex-wrap items-end gap-2 rounded-xl border border-divider bg-surface p-3"
        onSubmit={(e) => {
          e.preventDefault()
          onMark('TableReserved', note.trim() || null)
          setReserving(false)
        }}
      >
        <label className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="font-semibold">Para quién y a qué hora (opcional)</span>
          <input
            value={note}
            maxLength={100}
            placeholder="Ana, 8 p. m., 6 personas"
            onChange={(e) => setNote(e.target.value)}
            className={noteClass}
          />
        </label>
        <Button variant="main" type="submit" icon="calendar">
          Reservar
        </Button>
        <Button variant="ghost" onClick={() => setReserving(false)}>
          Volver
        </Button>
      </form>
    )
  return (
    <div className="mb-3 flex flex-wrap gap-2">
      <Button variant="ghost" icon="broom" onClick={() => onMark('TableMarkedDirty', null)}>
        Marcar sucia
      </Button>
      <Button variant="ghost" icon="calendar" onClick={() => setReserving(true)}>
        Reservar
      </Button>
    </div>
  )
}
