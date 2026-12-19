import { DEFAULT_QUICK_NOTES, fullConfig, newId } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { setupAccess } from '../access/setup'
import { readSnapshots } from './snapshots'

// `forTheCloud` (closing of phase 1): quick notes and the printers' buzzer go up only when they
// differ from what a restaurant without them has, and what goes up reads back the same.

function uploaded(config: object) {
  const m = setupAccess()
  m.db
    .prepare('UPDATE restaurants SET config = ? WHERE id = ?')
    .run(JSON.stringify(config), m.restaurantId)
  return (readSnapshots(m.db, m.restaurantId).config as { config: Record<string, unknown> }).config
}

describe('quick notes in the config snapshot', () => {
  it('the defaults, even written out in the config, do not go up', () => {
    expect(uploaded({ quick_notes: [...DEFAULT_QUICK_NOTES] })).not.toHaveProperty('quick_notes')
  })

  it('the defaults in another order, or one fewer, go up as saved', () => {
    const reversed = [...DEFAULT_QUICK_NOTES].reverse()
    expect(uploaded({ quick_notes: reversed }).quick_notes).toEqual(reversed)
    const fewer = DEFAULT_QUICK_NOTES.slice(1)
    expect(uploaded({ quick_notes: fewer }).quick_notes).toEqual(fewer)
  })

  it('an empty list (the owner removed them all) goes up as empty, not as missing', () => {
    expect(uploaded({ quick_notes: [] })).toHaveProperty('quick_notes', [])
  })

  it('a default note plus one of their own goes up whole', () => {
    const notes = [...DEFAULT_QUICK_NOTES, 'Con limón']
    expect(uploaded({ quick_notes: notes }).quick_notes).toEqual(notes)
  })
})

describe('printer buzzer in the config snapshot', () => {
  it('turned on and off again leaves nothing to upload', () => {
    expect(uploaded({ printer_beep_ids: [] })).not.toHaveProperty('printer_beep_ids')
  })

  it('the order of the printers is kept', () => {
    const ids = [newId(), newId(), newId()]
    expect(uploaded({ printer_beep_ids: ids }).printer_beep_ids).toEqual(ids)
  })

  it('one setting does not drag the other', () => {
    const only = uploaded({ printer_beep_ids: [newId()] })
    expect(only).not.toHaveProperty('quick_notes')
    const notes = uploaded({ quick_notes: ['Sin sal'] })
    expect(notes).not.toHaveProperty('printer_beep_ids')
  })

  it('what goes up is still a valid config, and the cloud filling the rest gets the same values', () => {
    const id = newId()
    const sent = uploaded({ quick_notes: ['Sin sal'], printer_beep_ids: [id] })
    const back = fullConfig(sent)
    expect(back.quick_notes).toEqual(['Sin sal'])
    expect(back.printer_beep_ids).toEqual([id])
    // A cloud that has not seen these keys fills the defaults.
    const old = fullConfig(uploaded({}))
    expect(old.quick_notes).toEqual([...DEFAULT_QUICK_NOTES])
    expect(old.printer_beep_ids).toEqual([])
  })
})
