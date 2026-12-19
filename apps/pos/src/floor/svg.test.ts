import { describe, expect, it } from 'vitest'
import { InvalidSvg, isSvg, sanitizeSvg } from './svg'

// SVG logos (closing of phase 1): only drawing elements and attributes from a fixed list go
// through; scripts, handlers, outside links and DOCTYPE do not.

describe('sanitizeSvg', () => {
  it('keeps the drawing and gives it a size from its viewBox', () => {
    const out = sanitizeSvg(
      '<?xml version="1.0"?><svg viewBox="0 0 120 40"><g fill="#000"><path d="M0 0h10v10z"/><circle cx="5" cy="5" r="2"></circle></g></svg>',
    )
    expect(out).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40" width="120" height="40"><g fill="#000"><path d="M0 0h10v10z"/><circle cx="5" cy="5" r="2"></circle></g></svg>',
    )
  })

  it('drops scripts, handlers, foreignObject, style blocks and links outside the file', () => {
    const out = sanitizeSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" onload="alert(1)">
        <script>alert(1)</script>
        <style>@import url(http://x/y.css)</style>
        <foreignObject><iframe src="http://x"></iframe></foreignObject>
        <a href="javascript:alert(1)"><rect width="5" height="5" onclick="x()" fill="url(http://x/#a)"/></a>
        <use href="http://x/a.svg#b"/><use href="#mine"/>
        <image href="data:image/png;base64,AAAA"/>
        <rect style="fill: url(#g)" width="1" height="1"/>
      </svg>`,
    )
    for (const bad of [
      'script',
      'alert',
      'onload',
      'onclick',
      'foreignObject',
      'iframe',
      'http://x',
      'javascript',
      '<a',
      '<image',
      '@import',
    ])
      expect(out).not.toContain(bad)
    expect(out).toContain('<use href="#mine"/>')
    expect(out).toContain('style="fill: url(#g)"')
    expect(out).toContain('<rect width="5" height="5"/>')
  })

  it('drops the DOCTYPE with its entities (the «billion laughs»)', () => {
    const out = sanitizeSvg(
      '<!DOCTYPE svg [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><svg width="1" height="1"><text>hola</text></svg>',
    )
    expect(out).not.toContain('ENTITY')
    expect(out).toContain('<text>hola</text>')
  })

  it('refuses what is not an SVG or cannot be read', () => {
    for (const bad of ['<html><body/></html>', 'texto', '<svg><g></svg>', '<svg><g>a<b</g></svg>'])
      expect(() => sanitizeSvg(bad), bad).toThrow(InvalidSvg)
  })

  it('without size nor viewBox it is 600 × 600; a size in % is not used', () => {
    expect(sanitizeSvg('<svg><rect/></svg>')).toContain('width="600" height="600"')
    expect(sanitizeSvg('<svg width="100%" viewBox="0 0 50 20"><rect/></svg>')).toContain(
      'width="50" height="20"',
    )
  })

  it('knows an SVG by its type or its name', () => {
    expect(isSvg({ type: 'image/svg+xml', name: 'logo' })).toBe(true)
    expect(isSvg({ type: '', name: 'Logo.SVG' })).toBe(true)
    expect(isSvg({ type: 'image/png', name: 'logo.png' })).toBe(false)
  })
})
