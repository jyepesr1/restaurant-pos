import { PRINTER_CODE_PAGES } from '@pos/core'
import { CODE_PAGES } from '@pos/printing'
import { describe, expect, it } from 'vitest'
import { catalogVersion } from '../records/local'
import { setupPrinting } from './printing-setup'

// The configuration edits run the shared rules (`@pos/core`, task 1.11b): with `base_version`
// (the catalog version the screen loaded), a record changed after it answers 409 «Otra persona guardó antes».

const printer = {
  name: 'Cocina',
  connection: 'network',
  address: '192.168.1.50',
  port: 9100,
  width: 80,
  code_page: 'pc850',
  fallback_id: null,
  station_ids: [],
  active: true,
}

describe('configuration edits with base_version', () => {
  it('the code pages of core and of the printing package are the same', () => {
    expect([...PRINTER_CODE_PAGES]).toEqual([...CODE_PAGES])
  })

  it('a printer changed after the screen loaded answers 409 and changes nothing', async () => {
    const t = setupPrinting()
    const admin = t.device('admin', 'register')
    const call = (url: string, extra: Record<string, unknown>) =>
      t.post(url, { ...admin.sessionBody, ...extra }, admin.token)
    const created = await call('/api/printers', { printer })
    expect(created.statusCode).toBe(200)
    const id = (created.json() as { id: string }).id
    const seen = catalogVersion(t.db, t.restaurantId)
    // Someone else renames it.
    expect(
      (await call('/api/printers', { printer: { ...printer, id, name: 'Barra' } })).statusCode,
    ).toBe(200)
    const stale = await call('/api/printers', {
      printer: { ...printer, id, name: 'Cocina 2' },
      base_version: seen,
    })
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toMatchObject({
      error: 'conflict',
      message: 'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
    })
    const name = t.db.prepare('SELECT name FROM printers WHERE id = ?').get(id)?.name
    expect(name).toBe('Barra')
    // With the current version it goes through.
    const fresh = await call('/api/printers', {
      printer: { ...printer, id, name: 'Cocina 2' },
      base_version: catalogVersion(t.db, t.restaurantId),
    })
    expect(fresh.statusCode).toBe(200)
  })

  it('a configuration key changed after the screen loaded answers 409', async () => {
    const t = setupPrinting()
    const admin = t.device('admin', 'register')
    const call = (url: string, extra: Record<string, unknown>) =>
      t.post(url, { ...admin.sessionBody, ...extra }, admin.token)
    const seen = catalogVersion(t.db, t.restaurantId)
    expect((await call('/api/register/tip', { points: 500 })).statusCode).toBe(204)
    const stale = await call('/api/register/tip', { points: 800, base_version: seen })
    expect(stale.statusCode).toBe(409)
    expect((await call('/api/register/tip', { points: 500, base_version: seen })).statusCode).toBe(
      204,
    )
  })
})
