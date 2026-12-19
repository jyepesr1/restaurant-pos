import { DEFAULT_QUICK_NOTES } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { readCatalog } from '../catalog'
import { type Device, setupPrinting } from './printing-setup'

// Closing of phase 1: quick notes, the table lock by waiter and the printers' buzzer, set from
// «Cocina e impresoras» (manage_devices). The catalog carries the first two to the devices; the
// buzzer goes on the kitchen tickets of that printer.

type Json = Record<string, unknown>

function world() {
  const t = setupPrinting()
  const admin = t.device('admin', 'register')
  const waiter = t.device('waiter')
  const call = (url: string, extra: Json = {}, e: Device = admin) =>
    t.post(url, { ...e.sessionBody, ...extra }, e.token)
  const catalog = () => readCatalog(t.db, t.restaurantId)
  return { t, admin, waiter, call, catalog }
}

describe('quick notes', () => {
  it('a new restaurant has the default ones; they are changed in order', async () => {
    const { call, catalog } = world()
    expect(catalog().restaurant.quickNotes).toEqual([...DEFAULT_QUICK_NOTES])
    const r = await call('/api/kitchen/quick-notes', { notes: [' Sin hielo ', 'Con limón'] })
    expect(r.statusCode).toBe(204)
    expect(catalog().restaurant.quickNotes).toEqual(['Sin hielo', 'Con limón'])
    expect((await call('/api/kitchen/config')).json().quick_notes).toEqual([
      'Sin hielo',
      'Con limón',
    ])
  })

  it('refuses repeated, empty, too long or too many notes, and a waiter', async () => {
    const { call, waiter, catalog } = world()
    for (const notes of [['Sin hielo', 'sin hielo'], [''], ['x'.repeat(31)], Array(13).fill('a')]) {
      const r = await call('/api/kitchen/quick-notes', { notes })
      expect(r.statusCode, JSON.stringify(notes).slice(0, 30)).toBe(400)
    }
    const r = await call('/api/kitchen/quick-notes', { notes: ['Sin sal'] }, waiter)
    expect(r.statusCode).toBe(403)
    expect(catalog().restaurant.quickNotes).toEqual([...DEFAULT_QUICK_NOTES])
  })
})

describe('table lock by waiter', () => {
  it('is off by default and the catalog says when it is on', async () => {
    const { call, catalog, waiter } = world()
    expect(catalog().restaurant.tableLockByWaiter).toBe(false)
    expect((await call('/api/floor/table-lock', { enabled: true }, waiter)).statusCode).toBe(403)
    expect((await call('/api/floor/table-lock', { enabled: true })).statusCode).toBe(204)
    expect(catalog().restaurant.tableLockByWaiter).toBe(true)
    expect((await call('/api/kitchen/config')).json().table_lock_by_waiter).toBe(true)
  })
})

describe('the printer buzzer', () => {
  it('a printer with it on sounds it on each kitchen ticket; the others do not', async () => {
    const { t, call } = world()
    const kitchen = t.newPrinter('Cocina', [t.kitchen])
    const bar = t.newPrinter('Barra', [t.bar])
    expect(
      (await call('/api/printers/beep', { printer_id: kitchen.id, enabled: true })).statusCode,
    ).toBe(204)
    expect((await call('/api/kitchen/config')).json().printer_beep_ids).toEqual([kitchen.id])
    const ana = t.device('waiter')
    const { order, items } = t.orderWith(ana, [
      { name: 'Tagliata', station: t.kitchen },
      { name: 'Aperol Spritz', station: t.bar },
    ])
    t.send(ana, order, items)
    await t.queue.runOnce()
    expect(kitchen.paper.texts()[0]).toContain('[timbre]')
    expect(bar.paper.texts()[0]).not.toContain('[timbre]')
    // Off again: no buzzer.
    await call('/api/printers/beep', { printer_id: kitchen.id, enabled: false })
    const more = t.add(ana, order, { name: 'Risotto', station: t.kitchen })
    t.send(ana, order, [more])
    await t.queue.runOnce()
    expect(kitchen.paper.texts()).toHaveLength(2)
    expect(kitchen.paper.texts().at(-1)).not.toContain('[timbre]')
  })

  it('a printer that does not exist is refused', async () => {
    const { call } = world()
    const r = await call('/api/printers/beep', {
      printer_id: '01JB0000000000000000000000',
      enabled: true,
    })
    expect(r.statusCode).toBe(400)
  })
})
