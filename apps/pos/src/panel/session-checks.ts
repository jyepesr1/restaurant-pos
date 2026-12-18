// Who the panel's session is, asked from several places at once (review 1.15, third pass): the
// other tabs' notices, the live connection's check and the explicit changes of this tab (signing
// in or out, another restaurant, a new password). The cookie is shared, so only the newest answer
// says who the tab is now: an older one that arrives last must not bring back a restaurant the
// cookie no longer has.

export interface SessionChecks {
  /** This tab changed the session itself: every check in flight is old now. */
  changed(): void
  /** A check starts (and makes the ones in flight old): whether it is still the newest. */
  start(): () => boolean
}

export function sessionChecks(): SessionChecks {
  let generation = 0
  return {
    changed() {
      generation += 1
    },
    start() {
      generation += 1
      const mine = generation
      return () => mine === generation
    },
  }
}

/**
 * Asks who the session is (`api.me()`) and applies the answer only if nothing newer came meanwhile
 * and whoever asked still wants it (`wanted`: a live connection that stopped does not). An old or
 * unwanted failure is no answer: it resolves with null, so a stale «session closed» signs nobody out.
 */
export function checkMe<T>(
  checks: SessionChecks,
  ask: () => Promise<T>,
  on: { me: (me: T) => void; failed?: (error: unknown) => void; wanted?: () => boolean },
): Promise<T | null> {
  const isCurrent = checks.start()
  const applies = () => isCurrent() && (on.wanted?.() ?? true)
  return ask().then(
    (me) => {
      if (applies()) on.me(me)
      return me
    },
    (error: unknown) => {
      if (!applies()) return null
      on.failed?.(error)
      throw error
    },
  )
}
