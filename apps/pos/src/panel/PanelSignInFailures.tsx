import { useCallback } from 'react'
import type { PanelApi, PanelSignInFailure, SignInFailuresAnswer } from './api'
import { usePolling } from './poller'
import { EVERY_MS, type Polled, timeOf } from './summary'

// «Intentos fallidos de entrar» in the owner's panel (cierre de pendientes de la Fase 1): the
// failed PIN and password sign-ins of today at the location's register PC, as the register warns
// about them. Only for whoever closes the register or reads the reports; never what was typed.

/** Whether this person sees them (the same rule as the register and the cloud's route). */
export const seesSignInFailures = (permissions: readonly string[]) =>
  permissions.includes('close_register_shift') || permissions.includes('view_reports')

export function PanelSignInFailures({
  api,
  timeZone,
}: {
  api: Pick<PanelApi, 'signInFailures'>
  timeZone: string
}) {
  const fetchFailures = useCallback(() => api.signInFailures(), [api])
  const polled = usePolling(fetchFailures, EVERY_MS)
  return <SignInFailuresView polled={polled} timeZone={timeZone} />
}

/** One line: «9:41 p. m. · con PIN · Luis · en Celular 2 · quedó en espera». */
export function failureLine(f: PanelSignInFailure, timeZone: string): string {
  const who =
    f.kind === 'pin' && f.user_id === null ? 'no se sabe quién' : f.label || 'no se sabe quién'
  return [
    timeOf(f.at, timeZone),
    f.kind === 'pin' ? 'con PIN' : 'con contraseña',
    who,
    f.device_name ? `en ${f.device_name}` : null,
    f.locked ? 'quedó en espera un rato' : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

export function SignInFailuresView({
  polled,
  timeZone,
}: {
  polled: Polled<SignInFailuresAnswer>
  timeZone: string
}) {
  const data = polled.data
  // Not read yet, or it could not be read: the rest of «Caja» says how the connection is.
  if (!data) return null
  const list = data.failures
  return (
    <section aria-labelledby="title-sign-in-failures" className="flex flex-col gap-3">
      <h2 id="title-sign-in-failures" className="text-lg font-semibold">
        {`Intentos fallidos de entrar hoy (${list.length === 50 ? '50 o más' : list.length})`}
      </h2>
      {list.length === 0 ? (
        <p className="rounded-2xl border border-divider bg-surface p-4 text-muted">
          Nadie se ha equivocado de PIN ni de contraseña hoy.
        </p>
      ) : (
        <ul className="flex flex-col gap-1 rounded-2xl bg-alert-soft p-4 text-alert-text">
          {list.map((f, i) => (
            // Two can share the second and the person: the place in the list tells them apart.
            // biome-ignore lint/suspicious/noArrayIndexKey: the list is read whole every time.
            <li key={`${f.at}-${i}`}>{failureLine(f, timeZone)}</li>
          ))}
        </ul>
      )}
    </section>
  )
}
