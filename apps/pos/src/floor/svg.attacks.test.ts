import { describe, expect, it } from 'vitest'
import { InvalidSvg, sanitizeSvg } from './svg'

// Trying to get around the SVG sanitizer (closing of phase 1): case, entities, namespaces, quoting,
// nesting and comments. Whatever goes through must not run or load anything.

/** What must never be in the output, however it got there. */
function assertHarmless(out: string, label: string) {
  const decoded = out
    .replace(/&#x([\da-f]+);?/gi, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/&(colon|tab|newline|lpar|rpar|sol);/gi, (_, n: string) => {
      const map: Record<string, string> = {
        colon: ':',
        tab: '\t',
        newline: '\n',
        lpar: '(',
        rpar: ')',
        sol: '/',
      }
      return map[n.toLowerCase()] ?? ''
    })
  for (const text of [out, decoded]) {
    const flat = [...text.toLowerCase()].filter((c) => c.charCodeAt(0) > 0x20).join('')
    expect(flat, `${label}: script`).not.toMatch(
      /<script|<foreignobject|<iframe|<style|<object|<embed/,
    )
    expect(flat, `${label}: scheme`).not.toMatch(/javascript:|vbscript:|data:text|expression\(/)
    expect(text.toLowerCase(), `${label}: handler`).not.toMatch(/\son[a-z]+\s*=/)
    expect(flat, `${label}: remote`).not.toMatch(/https?:|\/\/[a-z]/)
    expect(flat, `${label}: external url()`).not.toMatch(/url\((?!["']?#)/)
    expect(flat, `${label}: import`).not.toContain('@import')
    expect(flat, `${label}: doctype`).not.toMatch(/<!doctype|<!entity|<!\[cdata/)
  }
}

const wrap = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${inner}</svg>`
/** An unreadable file is a safe outcome too: it is refused and nothing is saved. */
const refusedOrClean = (inner: string) => {
  try {
    return clean(inner)
  } catch (e) {
    expect(e).toBeInstanceOf(InvalidSvg)
    return ''
  }
}
const clean = (inner: string) => {
  const out = sanitizeSvg(wrap(inner))
  // The only «http» allowed is the SVG namespace the sanitizer adds itself.
  return out.replace('xmlns="http://www.w3.org/2000/svg"', 'xmlns="NS"')
}

describe('case and spelling', () => {
  it.each([
    ['upper case tags', '<SCRIPT>alert(1)</SCRIPT><Rect/>'],
    ['mixed case tags', '<ScRiPt>alert(1)</sCrIpT>'],
    ['upper case handler', '<rect ONCLICK="alert(1)" OnLoad="x()" width="1" height="1"/>'],
    ['upper case href', '<use HREF="http://evil/x.svg#a"/>'],
    ['upper case xlink:href', '<use XLINK:HREF="javascript:alert(1)"/>'],
    [
      'javascript with spaces and tabs',
      '<use href="java\tscript:alert(1)"/><use href=" jav&#x09;ascript:alert(1)"/>',
    ],
    [
      'javascript with entities',
      '<use href="&#106;avascript:alert(1)"/><use href="&#x6A;avascript&colon;alert(1)"/>',
    ],
    ['unquoted handler', '<rect onclick=alert(1) width=1 height=1 />'],
    ['single-quoted handler', "<rect onclick='alert(1)' width='1' height='1'/>"],
    ['handler glued to a quoted value', '<rect fill="red"onclick="alert(1)"/>'],
    [
      'foreignObject with html',
      '<foreignObject><body onload="alert(1)"><script>1</script></body></foreignObject>',
    ],
    ['upper case foreignObject', '<FOREIGNOBJECT><iframe src="//evil"></iframe></FOREIGNOBJECT>'],
  ])('%s', (label, inner) => {
    assertHarmless(refusedOrClean(inner), label)
  })
})

describe('links', () => {
  it('xlink:href and href pointing outside are dropped; the ones inside the file stay', () => {
    const out = clean(
      '<use xlink:href="//evil/x.svg#a"/><use href="http://evil/x.svg#a"/><use xlink:href="#ok"/><use href="#ok2"/>',
    )
    assertHarmless(out, 'links')
    expect(out).toContain('xlink:href="#ok"')
    expect(out).toContain('href="#ok2"')
  })

  it('a data: URI in an href is not an «inside the file» link', () => {
    const out = clean('<use href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="/>')
    assertHarmless(out, 'data href')
    expect(out).toBe(clean('<use/>'))
  })

  it('an href that only looks like it starts with # (after a space or a control character)', () => {
    const out = clean('<use href=" http://evil/x.svg"/><use href="\u0001#a"/>')
    expect(out).not.toContain('evil')
  })
})

describe('style and url()', () => {
  it('a style with an external url is dropped; one that points inside the file stays', () => {
    const out = clean(
      '<rect style="fill:url(http://evil/a)"/><rect style="fill:url(#g)"/><rect style="fill: URL( \'https://evil\' )"/>',
    )
    assertHarmless(out, 'style url')
    expect(out).toContain('style="fill:url(#g)"')
  })

  it('url() hidden with quotes, spaces and upper case is still caught', () => {
    for (const style of [
      'fill:url("http://evil")',
      "fill:url('//evil')",
      'fill:URL(//evil)',
      'background:url( http://evil )',
    ])
      assertHarmless(
        clean(`<rect style=${style.includes('"') ? `'${style}'` : `"${style}"`}/>`),
        style,
      )
  })

  it('a url() in a presentation attribute (fill, stroke, clip-path, mask) is held to the same rule', () => {
    const out = clean(
      '<rect fill="url(http://evil/a)" stroke="url(//evil)" clip-path="url(https://evil#c)" mask="url(#m)"/>',
    )
    assertHarmless(out, 'attributes')
    expect(out).toContain('mask="url(#m)"')
  })

  it('CSS escapes that spell url( or javascript: do not get through', () => {
    // `\75rl(` is `url(` once the browser reads the CSS escape.
    for (const style of [
      'fill:\\75rl(http://evil)',
      'fill:\\000075rl(//evil)',
      'x:ex\\70ression(alert(1))',
    ])
      expect(clean(`<rect style="${style}"/>`), style).not.toMatch(/\\0*75|\\70/)
  })

  it('HTML entities that spell url( inside a style do not get through', () => {
    // The browser decodes `&#117;rl(` to `url(` in an attribute value.
    for (const style of ['fill:&#117;rl(http://evil)', 'fill:u&#x72;l(//evil)'])
      assertHarmless(clean(`<rect style="${style}"/>`), style)
  })

  it('a <style> element is dropped with everything in it, however it is written', () => {
    for (const inner of [
      '<style>rect{fill:url(http://evil)}</style>',
      '<STYLE type="text/css">@import "http://evil";</STYLE>',
      '<style><![CDATA[rect{fill:red}]]></style>',
      '<g><style>*{x:y}</style><rect/></g>',
    ])
      assertHarmless(clean(inner), inner)
  })
})

describe('structure', () => {
  it('nested <svg> elements keep only safe attributes and are not given a second size', () => {
    const out = clean(
      '<svg onload="alert(1)" width="5" height="5"><svg href="http://evil"><rect/></svg></svg>',
    )
    assertHarmless(out, 'nested svg')
    expect(out.match(/<svg/g)?.length).toBe(3)
    expect(out.match(/xmlns=/g)?.length).toBe(1)
  })

  it('comments inside tags and between tag names are removed before reading', () => {
    for (const inner of [
      '<rect <!-- --> onclick="alert(1)"/>',
      '<scr<!-- -->ipt>alert(1)</script>',
      '<rect on<!-- -->click="alert(1)"/>',
      '<!--><script>alert(1)</script>-->',
      '<rect fill="red"/><!-- <script>alert(1)</script> -->',
    ]) {
      let out = ''
      try {
        out = clean(inner)
      } catch (e) {
        expect(e).toBeInstanceOf(InvalidSvg)
        continue
      }
      assertHarmless(out, inner)
    }
  })

  it('CDATA, processing instructions and the XML declaration are dropped', () => {
    const out = clean(
      '<?xml-stylesheet href="http://evil/x.css"?><![CDATA[<script>alert(1)</script>]]><rect/>',
    )
    assertHarmless(out, 'cdata')
  })

  it('text inside <text> cannot close the tag or open another', () => {
    const out = clean('<text>a &lt;/text&gt;&lt;script&gt;alert(1)&lt;/script&gt; b</text>')
    assertHarmless(out, 'escaped text')
    expect(out.match(/<text>/g)?.length).toBe(1)
  })

  it('a stray > in text is escaped, a < makes the file unreadable', () => {
    expect(clean('<text>1 > 0</text>')).toContain('1 &gt; 0')
    expect(() => sanitizeSvg(wrap('<text>1 < 0</text>'))).toThrow(InvalidSvg)
  })

  it('an attribute value with a quote or angle brackets cannot break out of its attribute', () => {
    const out = clean('<rect id=\'a"onclick="alert(1)\' width="1" height="1"/>')
    assertHarmless(out, 'quote break')
    expect(out).toContain('id="a&quot;onclick=&quot;alert(1)"')
    const angle = clean('<rect id="a><script>alert(1)</script>"/>')
    assertHarmless(angle, 'angle in value')
  })

  it('elements outside the list are dropped but their drawing children are kept', () => {
    const out = clean(
      '<a href="http://evil"><image href="http://evil/x.png"/><rect id="kept"/></a><animate attributeName="href" values="javascript:alert(1)"/><set attributeName="onclick" to="alert(1)"/>',
    )
    assertHarmless(out, 'unknown elements')
    expect(out).toContain('id="kept"')
    expect(out).not.toMatch(/<(a|image|animate|set)[\s/>]/)
  })

  it('namespaced elements that mimic dangerous ones are dropped', () => {
    const out = clean(
      '<svg:script xmlns:svg="http://www.w3.org/2000/svg">alert(1)</svg:script><html:iframe src="//evil"/>',
    )
    assertHarmless(out, 'namespaced')
  })

  it('an empty file, only whitespace, a binary blob and a giant file fail cleanly', () => {
    for (const bad of ['', '   \n', '\u0000\u0001\u0002', '<', '<svg', '<svg></svg', '<svg/'])
      expect(() => sanitizeSvg(bad), JSON.stringify(bad)).toThrow(InvalidSvg)
    const big = `<svg width="1" height="1">${'<g>'.repeat(5_000)}${'</g>'.repeat(5_000)}</svg>`
    expect(sanitizeSvg(big)).toContain('<g>')
  })

  it('a file made of many attributes does not stall (no catastrophic backtracking)', () => {
    const attrs = Array.from({ length: 3_000 }, (_, i) => `a${i}="v"`).join(' ')
    const started = performance.now()
    sanitizeSvg(`<svg width="1" height="1"><rect ${attrs}/></svg>`)
    expect(performance.now() - started).toBeLessThan(2_000)
    const quotes = `<svg width="1" height="1"><rect id="${'"'.repeat(2_000)}"/></svg>`
    const t2 = performance.now()
    try {
      sanitizeSvg(quotes)
    } catch {
      // Unreadable is fine; hanging is not.
    }
    expect(performance.now() - t2).toBeLessThan(2_000)
  })

  it('a billion-laughs DOCTYPE with nested entities does not expand and leaves no reference behind', () => {
    const out = sanitizeSvg(
      '<!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;">]><svg width="1" height="1"><text>&c;</text></svg>',
    )
    expect(out).not.toContain('ENTITY')
    expect(out.length).toBeLessThan(500)
  })
})
