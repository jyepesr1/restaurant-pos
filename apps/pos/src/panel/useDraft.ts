import { useEffect, useRef, useState } from 'react'
import { rebase, same } from '../floor/drafts'

/**
 * The draft of a sheet over what is saved now. When that changes while the sheet is open (someone
 * saved first), what this person changed stays and the rest takes what is saved: saving again does
 * not undo the other person's work.
 */
export function useDraft<T>(initial: T, saved: T | null) {
  const [mine, setMine] = useState(initial)
  const [base, setBase] = useState(initial)
  const seen = useRef(base)
  useEffect(() => {
    if (!saved || same(seen.current, saved)) return
    const before = seen.current
    seen.current = saved
    setBase(saved)
    setMine((m) => rebase(before, m, saved))
  }, [saved])
  return {
    draft: mine,
    patch: (partial: Partial<T>) => setMine((m) => ({ ...m, ...partial })),
    noChanges: same(mine, base),
  }
}
