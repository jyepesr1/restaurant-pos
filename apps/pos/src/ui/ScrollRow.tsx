import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Icon } from './icons'

// A row that scrolls sideways (the menu's categories on a phone) and shows when there is more to
// the right or to the left (review of 1.11b): a fade and an arrow at that edge, which disappear at
// the end. Only a hint: the screen reader reads the whole row anyway.

export function ScrollRow({
  className = '',
  children,
}: {
  className?: string
  children: ReactNode
}) {
  const row = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState({ left: false, right: false })
  const measure = useCallback(() => {
    const el = row.current
    if (!el) return
    const left = el.scrollLeft > 1
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }))
  }, [])
  useEffect(() => {
    measure()
    const el = row.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    for (const child of el.children) watch.observe(child)
    return () => watch.disconnect()
  }, [measure])
  return (
    <div
      className={`relative ${className}`}
      data-more-left={more.left}
      data-more-right={more.right}
    >
      <div ref={row} onScroll={measure} className="overflow-x-auto px-3 pb-1">
        {children}
      </div>
      {more.left && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 flex w-10 items-center justify-start bg-linear-to-r from-background to-transparent pb-1 text-muted"
        >
          <Icon name="back" className="size-5" />
        </span>
      )}
      {more.right && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 flex w-10 items-center justify-end bg-linear-to-l from-background to-transparent pb-1 text-muted"
        >
          <Icon name="forward" className="size-5" />
        </span>
      )}
    </div>
  )
}
