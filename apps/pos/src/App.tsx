import { lazy, Suspense, useEffect, useState } from 'react'
import { Diagnostics } from './diagnostics/Diagnostics'
import { Operation } from './floor/Operation'
import { readSetup, Setup, type SetupState } from './setup/Setup'
import { useRoute } from './ui/route'

// The mockups (with the menu and their data) are only downloaded if opened, and an error in them
// does not bring down the rest of the app.
const Mockups = lazy(() => import('./mockups/Mockups'))

/**
 * A register PC still without its restaurant (task 1.12) shows the installation. Without an answer
 * (no hub, an older one) the app goes on as always: it must also open without a network.
 */
function useSetup(): SetupState | null | 'unknown' {
  const [state, setState] = useState<SetupState | null | 'unknown'>('unknown')
  useEffect(() => {
    // Short: a phone with a slow hub opens the app normally instead of waiting on a blank page.
    void readSetup(1_000).then(setState)
  }, [])
  return state
}

export function App() {
  const { route, params } = useRoute()
  const setup = useSetup()
  if (setup === 'unknown') return null
  if (setup && setup.state !== 'ready') return <Setup initial={setup} />
  if (route === '/diagnostics') return <Diagnostics />
  if (route === '/mockups' || route.startsWith('/mockups/'))
    return (
      <Suspense fallback={<p className="p-6 text-muted">Cargando…</p>}>
        <Mockups route={route} />
      </Suspense>
    )
  return <Operation route={route} params={params} />
}
