import { useEffect, useState } from 'react'

// Minimal navigation without reloading the page (a full router is not needed yet).

const NAV_EVENT = 'pos-navigate'

const currentRoute = () => location.pathname.replace(/\/+$/, '') || '/'

/**
 * The browser's «atrás» (the phone's back gesture) on a screen with unsaved changes (closing of
 * phase 1): the screen registers a guard, and going back first stays where it is and asks it. If
 * the guard lets it go, it goes back for real.
 */
type Guard = { path: string; ask: (proceed: () => void) => void }
let guard: Guard | null = null
let passing = false

if (typeof window !== 'undefined')
  // Registered when the module loads, before any `useRoute`: it can stop the change in time.
  window.addEventListener('popstate', (e) => {
    if (!guard || passing) {
      passing = false
      return
    }
    const g = guard
    e.stopImmediatePropagation()
    // Back where it was (the address already changed): the screen stays as it is.
    history.pushState(null, '', g.path)
    g.ask(() => {
      if (guard === g) guard = null
      passing = true
      history.back()
    })
  })

/** Registers the guard while the screen is open; returns how to remove it. */
export function guardBack(ask: (proceed: () => void) => void): () => void {
  const g: Guard = { path: location.pathname + location.search, ask }
  guard = g
  return () => {
    if (guard === g) guard = null
  }
}

/**
 * Leaving a screen from the app's own navigation (the panel's sections and tabs): a screen with
 * unsaved changes registers what to ask first (the panel's floor plan, review of 1.11b), and the
 * navigation goes through `leaveThen`. One at a time: the screen on view.
 */
let leaveGuard: { ask: (proceed: () => void) => void } | null = null

/** Registers the question while the screen has something to lose; returns how to remove it. */
export function guardLeave(ask: (proceed: () => void) => void): () => void {
  const g = { ask }
  leaveGuard = g
  return () => {
    if (leaveGuard === g) leaveGuard = null
  }
}

/** Does `action` (going somewhere else) after the screen on view lets it, or at once. */
export function leaveThen(action: () => void) {
  if (leaveGuard) leaveGuard.ask(action)
  else action()
}

export function navigate(target: string) {
  if (target === location.pathname + location.search) return
  history.pushState(null, '', target)
  window.dispatchEvent(new Event(NAV_EVENT))
}

/** The path (no trailing `/`) and its parameters; it also changes if only the parameters change. */
export function useRoute(): { route: string; params: URLSearchParams } {
  const [current, setCurrent] = useState(() => ({
    route: currentRoute(),
    searchQuery: location.search,
  }))
  useEffect(() => {
    const update = () => setCurrent({ route: currentRoute(), searchQuery: location.search })
    window.addEventListener('popstate', update)
    window.addEventListener(NAV_EVENT, update)
    return () => {
      window.removeEventListener('popstate', update)
      window.removeEventListener(NAV_EVENT, update)
    }
  }, [])
  return { route: current.route, params: new URLSearchParams(current.searchQuery) }
}
