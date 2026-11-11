/**
 * The order note after merging another order into this one (owner, 10-nov-2026): this one's note
 * and, after it, the other's with where it came from («Mesa 5: cumpleaños»). Nothing is lost, and
 * the very same note (ignoring capitals) is not repeated. The reducer checks this shape: the
 * target's note first, the source's at the end.
 */
export function joinOrderNotes(
  target: string | null,
  source: string | null,
  sourceLabel: string,
): string | null {
  const own = target?.trim() || null
  const other = source?.trim() || null
  if (!other) return own
  if (own?.toLowerCase() === other.toLowerCase()) return own
  const labeled = sourceLabel ? `${sourceLabel}: ${other}` : other
  return own ? `${own} · ${labeled}` : labeled
}
