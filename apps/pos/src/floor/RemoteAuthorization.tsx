import { useEffect, useRef, useState } from 'react'
import { Button } from '../ui/Button'
import type { RemoteAuthorization } from './engine'

// «Pedir autorización a distancia» (task 1.11d, ADR-020): where the device asks for a
// supervisor's PIN and nobody who authorizes is in the restaurant, whoever has «Autorizar a
// distancia» answers from the panel. The device waits with a countdown and can cancel; approved,
// the action goes on by itself, the same as with a PIN.

/** What the floor offers to follow a request (`Floor` implements it). */
export interface RemoteFollower {
  remoteAuthorization(id: string): Promise<RemoteAuthorization>
  cancelRemoteAuthorization(id: string): Promise<RemoteAuthorization>
  onRemoteAuthorization(listener: (id: string) => void): () => void
}

/** What a panel needs to ask: build and send the request, and what to do once approved. */
export interface RemoteAsk {
  follower: RemoteFollower
  ask: () => Promise<RemoteAuthorization>
  onApproved: (r: RemoteAuthorization) => Promise<void>
}

/** How often the state is asked again besides the hub's notice (the notice may get lost). */
const POLL_MS = 3000

const message = (e: unknown) => (e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')

/** «4:05»: what is left, in minutes and seconds. */
export const countdown = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export type Phase =
  | { kind: 'idle' }
  | { kind: 'asking' }
  | { kind: 'waiting'; r: RemoteAuthorization }
  | { kind: 'approved'; r: RemoteAuthorization }
  | { kind: 'ended'; r: RemoteAuthorization }

/**
 * The request and its wait. `onWaiting` tells the panel to hide the PIN keypad while waiting (one
 * way at a time).
 */
export function AskRemotely({
  remote,
  onWaiting,
}: {
  remote: RemoteAsk
  onWaiting?: (waiting: boolean) => void
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const waiting = phase.kind === 'waiting' ? phase.r : null
  const remoteRef = useRef(remote)
  remoteRef.current = remote
  const onWaitingRef = useRef(onWaiting)
  onWaitingRef.current = onWaiting
  /** What to do once approved, as it was when asked (the panel's choices are frozen meanwhile). */
  const approvedRef = useRef<RemoteAsk['onApproved'] | null>(null)
  /** Closed while the request was still being created: it is canceled as soon as it exists. */
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const busy = phase.kind === 'asking' || phase.kind === 'waiting' || phase.kind === 'approved'
  useEffect(() => onWaitingRef.current?.(busy), [busy])

  // While waiting: the countdown, the hub's notice and, just in case, asking every few seconds.
  const waitingId = waiting?.id ?? null
  useEffect(() => {
    if (!waitingId) return
    let done = false
    const follower = remoteRef.current.follower
    const check = async () => {
      try {
        const r = await follower.remoteAuthorization(waitingId)
        if (done || r.status === 'pending') return
        done = true
        if (r.status !== 'approved') {
          setPhase({ kind: 'ended', r })
          return
        }
        setPhase({ kind: 'approved', r })
        try {
          await (approvedRef.current ?? remoteRef.current.onApproved)(r)
        } catch (e) {
          setError(message(e))
          setPhase({ kind: 'idle' })
        }
      } catch {
        // No connection for a moment: the next round asks again.
      }
    }
    const off = follower.onRemoteAuthorization((id) => {
      if (id === waitingId) void check()
    })
    const poll = setInterval(() => void check(), POLL_MS)
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      off()
      clearInterval(poll)
      clearInterval(tick)
      // Closed while still waiting (the panel was closed): the request is canceled.
      if (!done) follower.cancelRemoteAuthorization(waitingId).catch(() => {})
      done = true
    }
  }, [waitingId])

  const ask = async () => {
    setError(null)
    setPhase({ kind: 'asking' })
    approvedRef.current = remote.onApproved
    try {
      const r = await remote.ask()
      if (!mounted.current) {
        remote.follower.cancelRemoteAuthorization(r.id).catch(() => {})
        return
      }
      setNow(Date.now())
      setPhase({ kind: 'waiting', r })
    } catch (e) {
      setError(message(e))
      setPhase({ kind: 'idle' })
    }
  }

  const cancel = async () => {
    if (!waiting) return
    // The effect's cleanup cancels it at the hub.
    setPhase({ kind: 'idle' })
  }

  return (
    <RemoteView
      phase={phase}
      now={now}
      error={error}
      onAsk={() => void ask()}
      onCancel={() => void cancel()}
    />
  )
}

/** What the request looks like in each phase (without effects: it is what the tests draw). */
export function RemoteView({
  phase,
  now,
  error,
  onAsk,
  onCancel,
}: {
  phase: Phase
  now: number
  error: string | null
  onAsk: () => void
  onCancel: () => void
}) {
  if (phase.kind === 'waiting') {
    const left = phase.r.expiresAtMs - now
    return (
      <div className="flex flex-col gap-3 rounded-2xl border border-divider bg-surface-2/60 p-3">
        {/* Only the state is read aloud: the countdown changes every second. */}
        <p role="status" className="font-semibold">
          Esperando la autorización desde el panel…
        </p>
        <p className="text-muted">
          {left > 0
            ? `Le llegó a quien puede autorizar a distancia. Vence en ${countdown(left)}.`
            : 'Se acabó el tiempo: revisando…'}
        </p>
        <Button large className="w-full" onClick={onCancel}>
          Cancelar la solicitud
        </Button>
      </div>
    )
  }
  if (phase.kind === 'approved')
    return (
      <p role="status" className="rounded-xl bg-free-soft p-3 text-free-text">
        {`Autorizado por ${phase.r.decidedBy ?? 'el panel'}. Guardando…`}
      </p>
    )
  return (
    <div className="flex flex-col gap-2">
      {phase.kind === 'ended' && (
        <p role="alert" className="rounded-xl bg-alert-soft p-3 text-alert-text">
          {ended(phase.r)}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl bg-alert-soft p-3 text-alert-text">
          {error}
        </p>
      )}
      <Button
        large
        icon="cloud"
        className="w-full"
        disabled={phase.kind === 'asking'}
        onClick={onAsk}
      >
        {phase.kind === 'asking'
          ? 'Pidiendo…'
          : phase.kind === 'ended'
            ? 'Pedir otra vez a distancia'
            : 'Pedir autorización a distancia'}
      </Button>
    </div>
  )
}

/** Why the request did not go through, in words. */
function ended(r: RemoteAuthorization): string {
  if (r.status === 'rejected')
    return `No lo autorizó ${r.decidedBy ?? 'el panel'}${r.reason ? `: «${r.reason}»` : '.'}`
  if (r.status === 'expired') return 'Nadie respondió en 5 minutos: la solicitud venció.'
  return 'La solicitud se canceló.'
}
