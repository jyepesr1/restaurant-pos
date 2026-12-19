import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readAccepted, readRevalidated, saveAccepted } from './snapshots'

// The file of snapshots the cloud accepted keeps, per hub id, which kinds were sent again unchanged
// and for what reason (`revalidate`): once per stamp, also across restarts.

const dir = () => {
  const d = mkdtempSync(join(tmpdir(), 'hub-snap-'))
  mkdirSync(d, { recursive: true })
  return d
}
const FILE = 'cloud-snapshots.json'
const file = (d: string) => {
  const names = ['cloud-snapshots.json', 'snapshots.json']
  for (const n of names) {
    try {
      return { name: n, text: readFileSync(join(d, n), 'utf8') }
    } catch {}
  }
  return null
}

describe('revalidated kinds on disk', () => {
  it('nothing saved: nothing revalidated', () => {
    expect(readRevalidated(dir(), 'hub-1')).toEqual({})
  })

  it('saved with a reason, it is read back for that hub; accepted prints stay too', () => {
    const d = dir()
    saveAccepted(d, 'hub-1', { members: 'p1' }, { members: 'stamp-1' })
    expect(readRevalidated(d, 'hub-1')).toEqual({ members: 'stamp-1' })
    expect(readAccepted(d, 'hub-1')).toEqual({ members: 'p1' })
  })

  it('saving the accepted prints alone keeps what was revalidated', () => {
    const d = dir()
    saveAccepted(d, 'hub-1', { members: 'p1' }, { members: 'stamp-1' })
    saveAccepted(d, 'hub-1', { members: 'p1', menu: 'p2' })
    expect(readRevalidated(d, 'hub-1')).toEqual({ members: 'stamp-1' })
    expect(readAccepted(d, 'hub-1')).toEqual({ members: 'p1', menu: 'p2' })
  })

  it('another hub id (a new registration) starts empty, on both', () => {
    const d = dir()
    saveAccepted(d, 'hub-1', { members: 'p1' }, { members: 'stamp-1' })
    expect(readRevalidated(d, 'hub-2')).toEqual({})
    expect(readAccepted(d, 'hub-2')).toEqual({})
  })

  it('a new reason replaces the old one for that kind only', () => {
    const d = dir()
    saveAccepted(d, 'hub-1', {}, { members: 'a', menu: 'm' })
    saveAccepted(d, 'hub-1', {}, { ...readRevalidated(d, 'hub-1'), members: 'b' })
    expect(readRevalidated(d, 'hub-1')).toEqual({ members: 'b', menu: 'm' })
  })

  it('no revalidated kinds: the field is not written (files from before stay the same)', () => {
    const d = dir()
    saveAccepted(d, 'hub-1', { members: 'p1' }, {})
    const saved = file(d)
    expect(saved).not.toBeNull()
    expect(JSON.parse(saved?.text ?? '{}')).toEqual({
      hub_id: 'hub-1',
      accepted: { members: 'p1' },
    })
  })

  it.each([
    ['not JSON', '{oops'],
    ['an array', '[]'],
    ['revalidated with a number', '{"hub_id":"hub-1","accepted":{},"revalidated":{"members":3}}'],
  ])('a corrupted file (%s) reads as empty instead of failing', (_n, text) => {
    const d = dir()
    saveAccepted(d, 'hub-1', {}, { members: 'x' })
    const saved = file(d)
    writeFileSync(join(d, saved?.name ?? FILE), text)
    expect(readRevalidated(d, 'hub-1')).toEqual({})
  })

  it('a file from before this change (no revalidated field) is read', () => {
    const d = dir()
    saveAccepted(d, 'hub-1', { members: 'p1' })
    const saved = file(d)
    writeFileSync(
      join(d, saved?.name ?? FILE),
      JSON.stringify({ hub_id: 'hub-1', accepted: { members: 'p1' } }),
    )
    expect(readRevalidated(d, 'hub-1')).toEqual({})
    expect(readAccepted(d, 'hub-1')).toEqual({ members: 'p1' })
  })
})
