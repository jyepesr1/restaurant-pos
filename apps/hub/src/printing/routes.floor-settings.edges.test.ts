import { DEFAULT_QUICK_NOTES } from '@pos/core'
import { describe, expect, it } from 'vitest'
import { readCatalog } from '../catalog'
import { type Device, setupPrinting } from './printing-setup'

// Edges of the closing-of-phase-1 settings routes: bodies the app would never send, settings that
// must not step on each other, and what the buzzer does (and does not) touch.

type Json = Record<string, unknown>

function world() {
  const t = setupPrinting()
  const admin = t.device('admin', 'register')
  const waiter = t.device('waiter')
  const call = (url: string, extra: Json = {}, e: Device = admin) =>
    t.post(url, { ...e.sessionBody, ...extra }, e.token)
  const config = () =>
    JSON.parse(
      String(
        t.db.prepare('SELECT config FROM restaurants WHERE id = ?').get(t.restaurantId)?.config,
      ),
    ) as Json
  const version = () => readCatalog(t.db, t.restaurantId).version
  return { t, admin, waiter, call, config, version }
}

describe('quick notes: limits and bodies', () => {
  it('exactly 12 notes of exactly 30 letters pass; an empty list is a valid way to remove them all', async () => {
    const { call, config } = world()
    const twelve = Array.from({ length: 12 }, (_, i) => `${i}`.padStart(30, 'x'))
    expect((await call('/api/kitchen/quick-notes', { notes: twelve })).statusCode).toBe(204)
    expect(config().quick_notes).toEqual(twelve)
    expect((await call('/api/kitchen/quick-notes', { notes: [] })).statusCode).toBe(204)
    expect(config().quick_notes).toEqual([])
  })

  it('repeats are caught regardless of accents case: «Ñandú» and «ñandú»', async () => {
    const { call, config } = world()
    const r = await call('/api/kitchen/quick-notes', { notes: ['Ñandú', 'ñandú'] })
    expect(r.statusCode).toBe(400)
    expect(config().quick_notes).toBeUndefined()
  })

  it('a body without notes, with notes that are not text or without a session is refused', async () => {
    const { t, call, admin } = world()
    expect((await call('/api/kitchen/quick-notes', {})).statusCode).toBe(400)
    expect((await call('/api/kitchen/quick-notes', { notes: [1, 2] })).statusCode).toBe(400)
    expect((await call('/api/kitchen/quick-notes', { notes: 'Sin sal' })).statusCode).toBe(400)
    const noSession = await t.post('/api/kitchen/quick-notes', { notes: ['Sin sal'] }, admin.token)
    expect(noSession.statusCode).toBeGreaterThanOrEqual(400)
    expect(noSession.statusCode).toBeLessThan(500)
  })

  it('a refused change leaves the config and its version untouched', async () => {
    const { call, config, version } = world()
    const before = version()
    await call('/api/kitchen/quick-notes', { notes: ['a', 'a'] })
    expect(version()).toBe(before)
    expect(config().quick_notes).toBeUndefined()
    await call('/api/kitchen/quick-notes', { notes: ['Sin sal'] })
    expect(version()).toBeGreaterThan(before)
  })
})

describe('the three settings do not step on each other', () => {
  it('quick notes, table lock and buzzer keep each other and the older settings', async () => {
    const { t, call, config } = world()
    const printer = t.newPrinter('Cocina', [t.kitchen])
    await call('/api/kitchen/courses', { enabled: true })
    await call('/api/printers/beep', { printer_id: printer.id, enabled: true })
    await call('/api/floor/table-lock', { enabled: true })
    await call('/api/kitchen/quick-notes', { notes: ['Sin sal'] })
    expect(config()).toMatchObject({
      courses_enabled: true,
      printer_beep_ids: [printer.id],
      table_lock_by_waiter: true,
      quick_notes: ['Sin sal'],
    })
    await call('/api/floor/table-lock', { enabled: false })
    expect(config()).toMatchObject({ table_lock_by_waiter: false, quick_notes: ['Sin sal'] })
  })
})

describe('table lock route', () => {
  it('turns on and off, and refuses a body that is not a boolean', async () => {
    const { call, config, waiter } = world()
    for (const enabled of ['si', 1, null]) {
      const r = await call('/api/floor/table-lock', { enabled })
      expect(r.statusCode, String(enabled)).toBe(400)
    }
    expect((await call('/api/floor/table-lock', {})).statusCode).toBe(400)
    expect((await call('/api/floor/table-lock', { enabled: true })).statusCode).toBe(204)
    expect(config().table_lock_by_waiter).toBe(true)
    expect((await call('/api/floor/table-lock', { enabled: true }, waiter)).statusCode).toBe(403)
    expect(config().table_lock_by_waiter).toBe(true)
    expect((await call('/api/floor/table-lock', { enabled: false })).statusCode).toBe(204)
    expect(config().table_lock_by_waiter).toBe(false)
  })
})

describe('printer buzzer route', () => {
  it('turning it on twice does not repeat the printer; off removes only that one', async () => {
    const { t, call, config } = world()
    const kitchen = t.newPrinter('Cocina', [t.kitchen])
    const bar = t.newPrinter('Barra', [t.bar])
    for (const p of [kitchen, kitchen, bar])
      expect(
        (await call('/api/printers/beep', { printer_id: p.id, enabled: true })).statusCode,
      ).toBe(204)
    expect(config().printer_beep_ids).toEqual([kitchen.id, bar.id])
    await call('/api/printers/beep', { printer_id: kitchen.id, enabled: false })
    await call('/api/printers/beep', { printer_id: kitchen.id, enabled: false })
    expect(config().printer_beep_ids).toEqual([bar.id])
  })

  it('refuses a waiter, a body that is not a boolean, an id that is not an id and an archived printer', async () => {
    const { t, call, waiter, config } = world()
    const kitchen = t.newPrinter('Cocina', [t.kitchen])
    expect(
      (await call('/api/printers/beep', { printer_id: kitchen.id, enabled: true }, waiter))
        .statusCode,
    ).toBe(403)
    expect(
      (await call('/api/printers/beep', { printer_id: kitchen.id, enabled: 'yes' })).statusCode,
    ).toBe(400)
    expect(
      (await call('/api/printers/beep', { printer_id: 'cocina', enabled: true })).statusCode,
    ).toBe(400)
    t.db.prepare('UPDATE printers SET active = 0 WHERE id = ?').run(kitchen.id)
    expect(
      (await call('/api/printers/beep', { printer_id: kitchen.id, enabled: true })).statusCode,
    ).toBe(400)
    expect(config().printer_beep_ids).toBeUndefined()
  })

  it('the buzzer is only on kitchen tickets: the pre-bill on a printer with it on stays silent', async () => {
    const { t, call } = world()
    const printer = t.newPrinter('Caja', [t.kitchen])
    await call('/api/printers/beep', { printer_id: printer.id, enabled: true })
    t.db
      .prepare('UPDATE restaurants SET config = json_set(config, ?, ?) WHERE id = ?')
      .run('$.pre_bill_printer_id', printer.id, t.restaurantId)
    const ana = t.device('waiter')
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    expect(
      ana.submit(order, 'PreBillPrinted', { check_id: null, subtotal: 0, suggested_tip: 0 }).status,
    ).toBe('confirmed')
    await t.queue.runOnce()
    await t.queue.runOnce()
    const texts = printer.paper.texts()
    const comanda = texts.find((x) => x.includes('Tagliata') && !x.includes('PRECUENTA'))
    const preBill = texts.find((x) => x.includes('PRECUENTA'))
    expect(comanda, texts.join('\n---\n')).toContain('[timbre]')
    expect(preBill, texts.join('\n---\n')).toBeDefined()
    expect(preBill).not.toContain('[timbre]')
  })

  it('the config of a restaurant from before the buzzer (no printer_beep_ids) prints without it', async () => {
    const { t } = world()
    const printer = t.newPrinter('Cocina', [t.kitchen])
    const ana = t.device('waiter')
    const { order, items } = t.orderWith(ana, [{ name: 'Tagliata', station: t.kitchen }])
    t.send(ana, order, items)
    await t.queue.runOnce()
    expect(printer.paper.texts()[0]).toContain('Tagliata')
    expect(printer.paper.texts()[0]).not.toContain('[timbre]')
  })
})

describe('the defaults', () => {
  it('a restaurant that never touched quick notes serves the default ones in the kitchen config', async () => {
    const { call } = world()
    expect((await call('/api/kitchen/config')).json().quick_notes).toEqual([...DEFAULT_QUICK_NOTES])
    expect((await call('/api/kitchen/config')).json().printer_beep_ids).toEqual([])
  })
})
