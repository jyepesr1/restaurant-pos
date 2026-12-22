import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyMigrations, type SqliteDatabase } from '@pos/db'
import { openDatabase } from '@pos/db/node'
import { afterEach, describe, expect, it } from 'vitest'
import { readCatalog } from './catalog'
import { setupServer } from './catalog-fixtures'
import { buildCopy, importCopy } from './cloud/copy'
import { applyCloudRecords } from './cloud/records'
import { createAppServer } from './server'

// A hub updated from 0.15 (ADR-024): it has the brand saved and keeps receiving it (from the
// cloud's records and from a location's copy). It serves the menu without it, keeps the data, and
// neither the old route nor the old screen's address breaks.

const folders: string[] = []
afterEach(() => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true })
})

const configOf = (db: SqliteDatabase, restaurantId: string) =>
  JSON.parse(
    String(db.prepare('SELECT config FROM restaurants WHERE id = ?').get(restaurantId)?.config),
  ) as Record<string, unknown>

const store = (db: SqliteDatabase, restaurantId: string, config: object) =>
  db
    .prepare('UPDATE restaurants SET config = ? WHERE id = ?')
    .run(JSON.stringify(config), restaurantId)

describe('a brand saved in the hub database', () => {
  it('the menu is served without it, and an edit of another setting keeps it', async () => {
    const s = await setupServer()
    store(s.db, s.restaurantId, { brand: 'la-spritzzeria', session_idle_min: 9 })
    const r = await s.app.inject({
      method: 'GET',
      url: '/api/catalog',
      headers: { authorization: `Bearer ${s.register.token}` },
    })
    expect(r.statusCode).toBe(200)
    expect(r.json().restaurant).toMatchObject({ sessionIdleMin: 9 })
    expect(r.json().restaurant).not.toHaveProperty('brand')
    expect(configOf(s.db, s.restaurantId).brand).toBe('la-spritzzeria')
  })
})

describe('a configuration with a brand coming down from the cloud', () => {
  const comeDown = async (brand: string) => {
    const s = await setupServer()
    const row = s.db.prepare('SELECT * FROM restaurants WHERE id = ?').get(s.restaurantId)
    applyCloudRecords(s.db, s.restaurantId, [
      {
        entity: 'restaurants',
        id: s.restaurantId,
        version: 1,
        content: {
          ...row,
          version: Number(row?.version) + 1,
          config: JSON.stringify({ brand, session_idle_min: 11 }),
        },
      } as never,
    ])
    return s
  }

  it.each(['la-spritzzeria', 'faro'])('%s is stored as it came and the menu reads', async (b) => {
    const s = await comeDown(b)
    expect(configOf(s.db, s.restaurantId)).toMatchObject({ brand: b, session_idle_min: 11 })
    expect(readCatalog(s.db, s.restaurantId).restaurant.sessionIdleMin).toBe(11)
  })

  it('a value this version does not know takes the default and the rest applies', async () => {
    const s = await comeDown('a-brand-from-later')
    expect(configOf(s.db, s.restaurantId)).toMatchObject({ brand: 'faro', session_idle_min: 11 })
    expect(readCatalog(s.db, s.restaurantId).restaurant.sessionIdleMin).toBe(11)
  })
})

describe('a location copy with a brand', () => {
  it('a new PC saves it as it was and serves the menu without it', async () => {
    const old = await setupServer()
    store(old.db, old.restaurantId, { brand: 'la-spritzzeria' })
    const copy = buildCopy(old.db, old.restaurantId)
    const fresh = openDatabase(':memory:')
    applyMigrations(fresh)
    importCopy(fresh, {
      restaurantId: old.restaurantId,
      copy,
      events: [],
      startSequence: 0,
      historyFrom: '2026-12-21',
    })
    expect(configOf(fresh, old.restaurantId).brand).toBe('la-spritzzeria')
    expect(readCatalog(fresh, old.restaurantId).restaurant).not.toHaveProperty('brand')
  })
})

describe('the old brand screen and route', () => {
  async function served() {
    const appDir = mkdtempSync(join(tmpdir(), 'app-'))
    folders.push(appDir)
    writeFileSync(join(appDir, 'index.html'), '<!doctype html><title>Faro app</title>')
    // As in the built app: `public/brand/faro.svg` is a folder with the same name as the screen.
    mkdirSync(join(appDir, 'brand'))
    writeFileSync(join(appDir, 'brand', 'faro.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    const app = createAppServer({ appDir })
    await app.ready()
    return app
  }

  it.each(['/brand', '/brand/', '/brand?x=1'])('a bookmark to %s opens the app', async (url) => {
    const app = await served()
    const r = await app.inject({ method: 'GET', url })
    expect(r.statusCode).toBe(200)
    expect(r.body).toContain('Faro app')
  })

  it('the icon is still served, and the removed logo is a 404, not the page', async () => {
    const app = await served()
    expect((await app.inject({ url: '/brand/faro.svg' })).statusCode).toBe(200)
    expect((await app.inject({ url: '/brand/la-spritzzeria.svg' })).statusCode).toBe(404)
  })

  it('POST /api/restaurant/brand answers 404 and changes nothing', async () => {
    const s = await setupServer()
    const before = configOf(s.db, s.restaurantId)
    const r = await s.app.inject({
      method: 'POST',
      url: '/api/restaurant/brand',
      headers: { authorization: `Bearer ${s.register.token}` },
      payload: { ...s.sessionOf('admin'), brand: 'faro' },
    })
    expect(r.statusCode).toBe(404)
    expect(configOf(s.db, s.restaurantId)).toEqual(before)
  })
})
