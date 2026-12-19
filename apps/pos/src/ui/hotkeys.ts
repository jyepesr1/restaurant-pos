import { useEffect, useRef, useState } from 'react'

// Keyboard shortcuts for the register and Reportes (brief §5, rule 8; closing of phase 1). A key
// never beats what is being typed: letters and numbers do nothing inside a field, F keys do. They
// are announced only where there is a mouse and a keyboard.

/** Whether this device has a fine pointer (mouse): the register PC, not the phone. */
export function useWithKeyboard(): boolean {
  const [withKeyboard] = useState(
    () => typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches,
  )
  return withKeyboard
}

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement &&
  (t.closest('input, textarea, select, [contenteditable="true"]') ?? null) !== null

/**
 * Runs the action of each key (`F6`, `1`, `d`) while the screen is open. Without modifiers (Ctrl,
 * Alt, ⌘ are the browser's), and not while a dialog is open over the screen.
 */
export function useHotkeys(keys: Record<string, (() => void) | null | undefined>) {
  const current = useRef(keys)
  current.current = keys
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return
      const fKey = /^F\d{1,2}$/.test(e.key)
      if (!fKey && typing(e.target)) return
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
      const action = current.current[e.key.length === 1 ? e.key.toLowerCase() : e.key]
      if (!action) return
      e.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}
