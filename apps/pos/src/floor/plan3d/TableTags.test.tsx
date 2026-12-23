import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { describeTable, type TableSummary } from '../TablesView'
import { TableTags } from './TableTags'
import { freeSummaries, grid, placeOf, summaryWith } from './testing'

// What the label of a table says in the 3D plan, in every state (ADR-025).

const place = placeOf(grid(2, 2, 40))
const tables = place.tables

function render(extra: Partial<TableSummary>, { height = 120, gap = 400 } = {}) {
  const summaries = freeSummaries(place).set('t1', summaryWith(place, 't1', extra))
  const rect = { left: 500, top: 500, width: 100, height, depth: 10 }
  const rects = new Map([
    ['t1', rect],
    ['t2', { ...rect, left: 500 + gap }],
  ])
  const html = renderToStaticMarkup(
    <TableTags
      tables={[tables[0] as never]}
      summaries={summaries}
      drawing={{ width: 2000, height: 2000 }}
      rects={rects}
      onTap={() => {}}
    />,
  )
  return {
    html,
    label: /aria-label="([^"]*)"/.exec(html)?.[1],
    text: html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
    r: summaries.get('t1') as TableSummary,
  }
}

const busy: Partial<TableSummary> = {
  status: 'in_kitchen',
  minutes: 18,
  total: 412_000,
  guests: 4,
  waiter: 'Mesero 1',
  orders: [{ status: { tableId: 't1', mergedTables: [] } } as never],
}

describe('the labels of the 3D plan', () => {
  it.each<[string, Partial<TableSummary>]>([
    ['free', {}],
    ['open', { status: 'open', waiter: 'Mesero 1', minutes: 2, guests: 2 }],
    ['dirty', { status: 'dirty' }],
    ['reserved', { status: 'reserved', reservationNote: 'Ana, 8:30' }],
    ['taking', { ...busy, status: 'taking' }],
    ['in kitchen', busy],
    ['late without minutes (panel)', { ...busy, delay: 'late' }],
    ['very late with minutes', { ...busy, delay: 'very_late', kitchenMinutes: 30 }],
    ['ready', { ...busy, status: 'ready' }],
    ['served', { ...busy, status: 'served' }],
    ['check', { ...busy, status: 'check' }],
    ['merged main', { ...busy, mergedWith: '2' }],
    ['merged into', { status: 'served', mergedIntoTable: '2' }],
    ['other zone', { ...busy, mergedWith: '9 (Terraza)', otherZones: ['Terraza'] }],
    ['unconfirmed', { ...busy, pendingConfirmation: true }],
  ])('%s: the screen reader hears the as on the 2D plan', (_, extra) => {
    const { label, r } = render(extra)
    // The same sentence the 2D plan's button says (`TableOnFloorPlan`).
    expect(label).toBe(`${describeTable(tables[0] as never, r)}, 4 puestos`)
  })

  it('shows time, people, total and waiter when there is room', () => {
    expect(render(busy).text).toMatch(/^1 18 min ?4 \$ ?412\.000 Mesero 1$/)
  })

  it('a table without products says so where the total goes', () => {
    const { text, html } = render({ status: 'open', minutes: 2, waiter: 'Mesero 1' })
    expect(text).toContain('Sin productos')
    expect(text).not.toContain('$')
    expect(html).toContain('border-dashed')
  })

  it('cuts from the end as the room shrinks, keeping the time and then the total', () => {
    // A table under 90 px tall gets three lines: the waiter is the one left out.
    const late: Partial<TableSummary> = { ...busy, delay: 'late' }
    expect(render(late).text).toContain('Mesero')
    const three = render(late, { height: 60 }).text
    expect(three).toContain('412.000')
    expect(three).toContain('Demorada')
    expect(three).not.toContain('Mesero')
    expect(render(busy, { gap: 40 }).text).toBe('1')
  })

  it('keeps the time where only the name’s width is left, as on a phone', () => {
    expect(render(busy, { gap: 64 }).text).toBe('1 18 min')
    expect(render({ ...busy, minutes: 65.4 }, { gap: 64 }).text).toBe('1 1:05 h')
    expect(render({ status: 'served', mergedIntoTable: '2' }, { gap: 64 }).text).toBe('1 + 2')
  })

  it('leaves the total out before the delay', () => {
    // 27 px of room between the two labels: time and delay.
    const late: Partial<TableSummary> = { ...busy, delay: 'late' }
    const summaries = freeSummaries(place)
    for (const id of ['t1', 't2']) summaries.set(id, summaryWith(place, id, late))
    const rect = { left: 500, top: 500, width: 100, height: 60, depth: 10 }
    const html = renderToStaticMarkup(
      <TableTags
        tables={tables}
        summaries={summaries}
        drawing={{ width: 2000, height: 2000 }}
        rects={
          new Map([
            ['t1', rect],
            ['t2', { ...rect, top: 574 }],
          ])
        }
        onTap={() => {}}
      />,
    )
    expect(html.match(/Demorada<\/span>/g)).toHaveLength(2)
    expect(html).not.toContain('412.000</span>')
  })

  it('names the partner of another zone first', () => {
    expect(render({ ...busy, mergedWith: '9 (Terraza)', otherZones: ['Terraza'] }).text).toMatch(
      /^1 con Terraza /,
    )
  })

  it('a merged table only says which one it is with', () => {
    expect(render({ status: 'served', mergedIntoTable: '2', total: 9 }).text).toBe('1 con la 2')
  })

  it('marks a delay with a ring and the warning, in the panel too', () => {
    const late = render({ ...busy, delay: 'very_late' })
    expect(late.html).toContain('ring-alert-strong')
    expect(late.text).toContain('Muy demorada')
    expect(render({ ...busy, delay: 'late', kitchenMinutes: 12 }).html).toContain(
      'ring-progress-strong',
    )
  })

  it('a free table says only its number; a dirty or reserved one, its state', () => {
    expect(render({}).text).toBe('1')
    expect(render({ status: 'dirty' }).text).toBe('1 Sucia')
    expect(render({ status: 'reserved', reservationNote: 'Ana, 8:30' }).text).toBe('1 Ana, 8:30')
  })
})
