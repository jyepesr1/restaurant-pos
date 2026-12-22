import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ScrollRow } from './ScrollRow'
import { asksForFaro, SupportLink, supportUrl } from './support'
import { Tabs } from './Tabs'

// QA of the tabs' keyboard, the scrolling row and the support link.

const TABS = [
  { key: 'a', name: 'A' },
  { key: 'b', name: 'B' },
] as const
type Key = (typeof TABS)[number]['key']

function press(
  selected: string,
  event: Record<string, unknown>,
  tabs: readonly { key: string; name: string }[] = TABS,
) {
  const onSelect = vi.fn()
  const preventDefault = vi.fn()
  const focus = vi.fn()
  // The `tablist` goes inside the row that scrolls.
  const list = Tabs({ label: 'x', tabs, selected, onSelect, idBase: 'i' } as never).props.children
    .props.children
  list.props.onKeyDown({
    preventDefault,
    currentTarget: { querySelectorAll: () => tabs.map(() => ({ focus })) },
    ...event,
  })
  return { onSelect, preventDefault, focus }
}

describe('Tabs QA', () => {
  it('Alt+Left (the browser’s back) and Ctrl/Meta combinations are left to the browser', () => {
    for (const mods of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
      const r = press('b', { key: 'ArrowLeft', ...mods })
      expect([mods, r.preventDefault.mock.calls.length]).toEqual([mods, 0])
      expect(r.onSelect).not.toHaveBeenCalled()
    }
  })

  it('with one tab the arrows go round to itself without error', () => {
    const r = press('a', { key: 'ArrowRight' }, [{ key: 'a', name: 'A' }])
    expect(r.onSelect).toHaveBeenCalledWith('a')
  })

  it('a selected key that is not in the list, or an empty list, never throws nor selects', () => {
    expect(press('zzz', { key: 'ArrowRight' }).onSelect).not.toHaveBeenCalled()
    expect(press('a', { key: 'End' }, []).onSelect).not.toHaveBeenCalled()
    expect(press('a', { key: 'Home' }, []).preventDefault).not.toHaveBeenCalled()
  })

  it('only the selected tab is in the tab order and points to the panel', () => {
    const html = renderToStaticMarkup(
      Tabs<Key>({ label: 'x', tabs: TABS, selected: 'b', onSelect: () => {}, idBase: 'i' }),
    )
    expect(html.match(/tabindex="0"/g)).toHaveLength(1)
    expect(html.match(/aria-controls=/g)).toHaveLength(1)
    expect(html).toMatch(/id="i-tab-b"[^>]*aria-selected="true"/)
  })

  it('every tab is at least 48 px (min-h-12 and min-w-12)', () => {
    expect(
      renderToStaticMarkup(
        Tabs<Key>({ label: 'x', tabs: TABS, selected: 'a', onSelect: () => {}, idBase: 'i' }),
      ),
    ).toMatch(/min-h-12 min-w-12/)
  })
})

describe('ScrollRow QA', () => {
  it('renders with no ResizeObserver (old browser, server) and keeps its class and children', () => {
    const html = renderToStaticMarkup(
      <ScrollRow className="mt-2">
        <button type="button">1</button>
        <button type="button">2</button>
      </ScrollRow>,
    )
    expect(html).toContain('mt-2')
    expect(html).toContain('data-more-left="false"')
    expect(html).toContain('data-more-right="false"')
    expect(html.match(/<button/g)).toHaveLength(2)
  })
})

describe('support QA', () => {
  it.each([
    ['573001234567', true],
    ['+573001234567', false],
    ['57 300', false],
    ['0573001234567', false],
    ['javascript:alert(1)', false],
    ['573001234567/../x', false],
    ['12345678901234567', false],
    ['', false],
    [null, false],
    [undefined, false],
  ])('supportUrl(%j) links: %s', (n, linked) => {
    expect(supportUrl(n as string | null) !== null).toBe(linked)
  })

  it('the link carries only the number and a generic text, opens apart, and never leaks the opener', () => {
    const html = renderToStaticMarkup(<SupportLink whatsapp="573001234567" />)
    expect(html).toContain('href="https://wa.me/573001234567?text=')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('target="_blank"')
    expect(decodeURIComponent(html)).not.toMatch(/restaurante|mesa|@/i)
  })

  it('no link for a non-number, the text is still safe in markup', () => {
    expect(renderToStaticMarkup(<SupportLink whatsapp={'"><script>'} />)).toBe('')
  })

  it('asksForFaro finds the phrase in either form, not other text', () => {
    expect(asksForFaro('Algo falló. Avisa a Faro.')).toBe(true)
    expect(asksForFaro('Avísale a Faro')).toBe(true)
    expect(asksForFaro('avisa a faro')).toBe(true)
    expect(asksForFaro('Avisa al administrador')).toBe(false)
    expect(asksForFaro(null)).toBe(false)
    expect(asksForFaro('')).toBe(false)
  })
})
