import { useEffect, useRef, useState } from 'react'
import { rebase, same } from '../floor/drafts'

/**
 * The draft of a sheet over what is saved now. When that changes while the sheet is open (someone
 * saved first), what this person changed stays and the rest takes what is saved: saving again does
 * not undo the other person's work. `changed` says it happened over something already typed, so the
 * sheet can tell: it is never joined in silence. `join` (always the same function) is how both are
 * put together, if some fields must not be mixed.
 */
export function useDraft<T>(
  initial: T,
  saved: T | null,
  join: (base: T, mine: T, theirs: T) => T = rebase,
) {
  const [mine, setMine] = useState(initial)
  const [base, setBase] = useState(initial)
  const [changed, setChanged] = useState(false)
  const seen = useRef(base)
  const typed = useRef(mine)
  /** Just saved from here: what comes next is this draft, as the cloud writes it. */
  const mineSaved = useRef(false)
  typed.current = mine
  useEffect(() => {
    if (!saved || same(seen.current, saved)) return
    const before = seen.current
    seen.current = saved
    if (mineSaved.current) {
      mineSaved.current = false
      setBase(saved)
      setMine(saved)
      return
    }
    // What is saved now may be this very draft: nobody else changed anything.
    if (!same(typed.current, before) && !same(typed.current, saved)) setChanged(true)
    setBase(saved)
    setMine((m) => join(before, m, saved))
  }, [saved, join])
  return {
    draft: mine,
    patch: (partial: Partial<T> | ((now: T) => Partial<T>)) => {
      mineSaved.current = false
      setMine((m) => ({ ...m, ...(typeof partial === 'function' ? partial(m) : partial) }))
    },
    /** After saving it from here, if the sheet stays open. */
    accept: () => {
      mineSaved.current = true
      setBase(seen.current)
      setMine(seen.current)
      setChanged(false)
    },
    noChanges: same(mine, base),
    changed,
  }
}
