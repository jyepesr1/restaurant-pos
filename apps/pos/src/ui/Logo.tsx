// The Faro logo: the lighthouse in its teal square, with its light beam. It is drawn here (not an
// image) to take the theme colors. Every restaurant sees Faro's (ADR-024); its name is its own.

export function FaroMark({ className = 'size-9' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className={className}>
      <rect width="48" height="48" rx="12" className="fill-action-strong" />
      <path d="M27 17 44 10v17l-17-5z" fill="#fff" fillOpacity=".34" />
      <path d="M20 16h8l2.5 23h-13z" fill="#fff" />
      <rect x="19.5" y="10" width="9" height="5" rx="1.5" fill="#fff" />
      <path d="M18.2 27.5h11.6M17.6 33.2h12.8" strokeWidth="2.2" className="stroke-action-strong" />
    </svg>
  )
}

/** Faro's logo with a name: the restaurant's («con Faro» below) or, without one, Faro's own. */
export function Logo({
  name,
  markOnly = false,
}: {
  name?: string
  /** Just the drawing, without name (the tablet's narrow sidebar). */
  markOnly?: boolean
}) {
  return (
    <span className="flex items-center gap-2.5">
      <FaroMark className="size-9 shrink-0" />
      <span className={`flex min-w-0 flex-col leading-tight ${markOnly ? 'sr-only' : ''}`}>
        <span className="truncate text-lg font-semibold">{name ?? 'Faro'}</span>
        {name && <span className="text-sm text-muted">con Faro</span>}
      </span>
    </span>
  )
}
