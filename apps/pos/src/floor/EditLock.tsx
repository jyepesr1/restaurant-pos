import { type CloudStatus, cloudReachable } from '@pos/sync'
import type { ReactNode } from 'react'
import { Icon } from '../ui/icons'
import { useFloor } from './context'

// Task 1.11b (ADR-021): the cloud keeps the restaurant's data, so a register PC connected to it
// saves an edit only with internet. Without it the editors stay in sight, read-only, and say why;
// selling, sending orders and marking sold out go on, because those are events. The hub refuses
// the save anyway (503 `offline`): this only spares typing what cannot be saved.

export const OFFLINE_EDITING =
  'Sin internet no se puede editar. La caja sigue vendiendo con lo último que bajó de la nube; los cambios se pueden hacer cuando vuelva la conexión. Agotar productos sí funciona.'
export const REVOKED_EDITING =
  'Este PC de caja ya no está conectado a la nube, así que los cambios no se pueden guardar. Avisa al administrador.'

/** Why the editors are read-only now; `null` if they can save. */
export function editLock(connection: string, cloud: CloudStatus | null): string | null {
  // Without the hub, what it last said is stale; saving fails with its own message.
  if (connection !== 'connected' || !cloud || cloud.state === 'not_connected') return null
  if (cloud.state === 'revoked') return REVOKED_EDITING
  return cloudReachable(cloud) ? null : OFFLINE_EDITING
}

export function useEditLock(): string | null {
  const { connection, cloud } = useFloor()
  return editLock(connection, cloud)
}

/** The notice of a read-only editor; nothing when it can save. */
export function LockNotice({ lock }: { lock: string | null }) {
  if (!lock) return null
  return (
    <p
      role="status"
      className="mb-4 flex items-start gap-2 rounded-lg bg-neutral-soft p-3 text-neutral-text"
    >
      <Icon name="cloudOff" className="mt-0.5 shrink-0" />
      <span>{lock}</span>
    </p>
  )
}

/**
 * The editing part of a screen: with internet as it is; without it, every field and button inside
 * is disabled (a `fieldset` does it for all of them at once). Lists that open a panel stay outside,
 * so what is there can still be looked at.
 */
export function Editable({
  lock,
  children,
  className,
}: {
  lock: string | null
  children: ReactNode
  className?: string
}) {
  return (
    <fieldset disabled={lock !== null} className={`m-0 min-w-0 border-0 p-0 ${className ?? ''}`}>
      {children}
    </fieldset>
  )
}
