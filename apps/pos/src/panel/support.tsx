import { useEffect, useState } from 'react'
import { SupportLink } from '../ui/support'

// The panel asks the cloud for Faro's WhatsApp number (`GET /v1/support`, public: it is shown
// before signing in too). Only when a screen needs it: most visits never ask.

/** Faro's number, or null if it is not set or the cloud did not answer. */
export async function supportNumber(
  doFetch: typeof fetch = (...a) => fetch(...a),
): Promise<string | null> {
  try {
    const r = await doFetch('/v1/support', { signal: AbortSignal.timeout(10_000) })
    if (!r.ok) return null
    const data: unknown = await r.json()
    const whatsapp = (data as { whatsapp?: unknown } | null)?.whatsapp
    return typeof whatsapp === 'string' ? whatsapp : null
  } catch {
    return null
  }
}

/** «Escribir a Faro por WhatsApp», once the cloud says the number; nothing without one. */
export function PanelSupport({
  load = supportNumber,
  className = 'self-center',
}: {
  load?: () => Promise<string | null>
  className?: string
}) {
  const [whatsapp, setWhatsapp] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    load().then((n) => live && setWhatsapp(n))
    return () => {
      live = false
    }
  }, [load])
  return <SupportLink whatsapp={whatsapp} className={className} />
}
