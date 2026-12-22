import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../floor/api'
import { PanelError, type PanelRecord } from './api'
import {
  kitchenConfigOf,
  locationConfigOf,
  panelSources,
  registerConfigOf,
  staffOf,
} from './editing'

// The panel edits «Cocina e impresoras», «Caja y pagos» and «Personal y roles» with the register's
// editors (closing of phase 1): the cloud's records become the shapes the hub gives, and each save
// goes as the same operation of packages/core/src/records.

// Canonical ULIDs (the first character goes up to 7): the configuration checks them.
const ID = (c: string) => `0${c.repeat(25)}`
const record = (
  entity: string,
  id: string,
  content: Record<string, unknown>,
  location_id: string | null = null,
): PanelRecord => ({ entity, id, location_id, version: 1, content })

const LOCATION = ID('L')
const RECORDS: PanelRecord[] = [
  record('restaurants', ID('R'), {
    name: 'Prueba',
    // A location key here is ignored: each location has its own.
    config: JSON.stringify({
      quick_notes: ['sin hielo'],
      table_lock_by_waiter: true,
      suggested_tip: 1000,
      pre_bill_printer_id: ID('X'),
      unknown_key: 1,
    }),
  }),
  record(
    'locations',
    LOCATION,
    { config: JSON.stringify({ printer_beep_ids: [ID('P')], courses_enabled: true }) },
    LOCATION,
  ),
  record('locations', ID('M'), { config: JSON.stringify({ printer_beep_ids: [ID('Q')] }) }),
  record('stations', ID('S'), { name: 'Bar', position: 2, active: 1 }),
  record('stations', ID('T'), { name: 'Cocina', position: 1, active: 1 }),
  record('stations', ID('U'), { name: 'Vieja', position: 0, active: 0 }),
  record('printers', ID('P'), {
    name: 'Cocina',
    connection: 'network',
    address: '192.168.1.50',
    port: 9100,
    width: 80,
    code_page: 'pc850',
    fallback_id: null,
    station_ids: JSON.stringify([ID('T')]),
    active: 1,
  }),
  record('printers', ID('Q'), {
    name: 'Archivada',
    connection: 'usb',
    address: 'EPSON',
    port: null,
    width: 58,
    code_page: 'raro',
    station_ids: 'no es json',
    active: 0,
  }),
  record('card_terminals', ID('C'), { name: 'Bold 2', provider: 'bold', active: 0 }),
  record('card_terminals', ID('D'), { name: 'Bold 1', provider: 'nuevo', active: 1 }),
  record('roles', ID('A'), { name: 'Mesero', system: 0, active: 1, created_at: '2026-01-02' }),
  record('roles', ID('B'), {
    name: 'Administrador',
    system: 1,
    active: 1,
    created_at: '2026-01-03',
  }),
  record('roles', ID('H'), { name: 'Pantalla', system: 1, active: 1, hidden: 1 }),
  record('role_permissions', ID('1'), { role_id: ID('A'), permission: 'take_orders', active: 1 }),
  record('role_permissions', ID('2'), { role_id: ID('A'), permission: 'void_items', active: 0 }),
  record('role_permissions', ID('3'), { role_id: ID('A'), permission: 'charge', active: 1 }),
  record('users', ID('E'), { name: 'Ana', role_id: ID('A'), active: 1 }),
  record('users', ID('F'), { name: 'Beto', role_id: ID('A'), active: 0 }),
  record('users', ID('G'), { name: 'Caja', role_id: ID('B'), active: 1 }),
  record('users', ID('K'), { name: 'Pantalla bar', role_id: ID('H'), active: 1, screen: 1 }),
  record('user_credentials', ID('G'), {
    email: 'caja@ejemplo.co',
    username: null,
    account_link: 'pending',
  }),
  record('user_credentials', ID('E'), { username: 'ana' }),
]

describe('the location’s configuration from the cloud’s records', () => {
  it('takes the restaurant’s keys and the location’s own, with the defaults', () => {
    const c = locationConfigOf(RECORDS, LOCATION)
    expect(c.quick_notes).toEqual(['sin hielo'])
    expect(c.table_lock_by_waiter).toBe(true)
    expect(c.printer_beep_ids).toEqual([ID('P')])
    // The restaurant cannot set a location key, nor the location a restaurant key.
    expect(c.pre_bill_printer_id).toBeNull()
    expect(c.courses_enabled).toBe(false)
    expect(c).not.toHaveProperty('unknown_key')
  })

  it('without records or with damaged ones, the register’s defaults', () => {
    const empty = locationConfigOf([], LOCATION)
    expect(empty.printer_beep_ids).toEqual([])
    const damaged = locationConfigOf(
      [
        record('restaurants', ID('R'), { config: '[1,2]' }),
        record('locations', LOCATION, { config: '{' }),
      ],
      LOCATION,
    )
    expect(damaged).toEqual(empty)
  })
})

describe('«Cocina e impresoras» from the cloud', () => {
  it('active stations in order, printers active first, and nothing of the register PC', () => {
    const k = kitchenConfigOf(RECORDS, LOCATION)
    expect(k.stations).toEqual([
      { id: ID('T'), name: 'Cocina' },
      { id: ID('S'), name: 'Bar' },
    ])
    expect(k.printers.map((p) => [p.name, p.active])).toEqual([
      ['Cocina', true],
      ['Archivada', false],
    ])
    expect(k.printers[0]).toMatchObject({ port: 9100, width: 80, station_ids: [ID('T')] })
    // Unknown or damaged values take a safe one.
    expect(k.printers[1]).toMatchObject({
      connection: 'usb',
      port: null,
      width: 58,
      code_page: 'pc850',
      station_ids: [],
    })
    expect(k.statuses).toEqual([])
    expect(k.screens).toEqual([])
    expect(k.printer_beep_ids).toEqual([ID('P')])
    expect(k.quick_notes).toEqual(['sin hielo'])
  })
})

describe('«Caja y pagos» from the cloud', () => {
  it('the restaurant’s rules and the card terminals, archived last', () => {
    const r = registerConfigOf(RECORDS, LOCATION)
    expect(r.suggested_tip).toBe(1000)
    expect(r.cardTerminals).toEqual([
      { id: ID('D'), name: 'Bold 1', provider: 'other', active: true },
      { id: ID('C'), name: 'Bold 2', provider: 'bold', active: false },
    ])
  })
})

describe('«Personal y roles» from the cloud', () => {
  const s = staffOf(RECORDS)

  it('system roles first, without the hidden ones, with their active permissions', () => {
    expect(s.roles.map((r) => r.name)).toEqual(['Administrador', 'Mesero'])
    expect(s.roles[1]).toMatchObject({ permissions: ['charge', 'take_orders'], people: 1 })
  })

  it('people without the screens’ users, active first, with how they sign in', () => {
    expect(s.people.map((p) => p.name)).toEqual(['Ana', 'Caja', 'Beto'])
    expect(s.people[0]).toMatchObject({ user: 'ana', email: null, account: 'local' })
    expect(s.people[1]).toMatchObject({ email: 'caja@ejemplo.co', account: 'pending' })
    // Blocks and devices are each register PC's.
    expect(s.people.every((p) => p.blocked === null)).toBe(true)
    expect(s.devices).toEqual([])
  })

  it('never carries a PIN or a password verifier', () => {
    expect(JSON.stringify(s)).not.toMatch(/pin_hash|password_hash/)
  })
})

function fakeApi() {
  return {
    records: vi.fn(async () => ({ version: 7, location_id: LOCATION, records: RECORDS })),
    edit: vi.fn(
      async (
        _operation: string,
        _data: object,
        _after?: number,
      ): Promise<{ result: unknown; version: number; records: PanelRecord[] }> => ({
        result: {},
        version: 8,
        records: [],
      }),
    ),
    uploadPhoto: vi.fn(async () => ({ photo: 'x.webp' })),
  }
}

const afters = (api: ReturnType<typeof fakeApi>) =>
  api.edit.mock.calls.map((c) => (c.length === 3 ? c[2] : 'none'))

describe('the panel’s settings source', () => {
  it('each switch goes as the records operation, each one with the version it is at', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    expect(settings.local).toBe(false)
    await settings.kitchenConfig()
    await settings.printerBeep(ID('P'), false)
    await settings.quickNotes(['sin sal'])
    await settings.tableLock(false)
    expect(api.edit.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['settings.printer_beep', { printer_id: ID('P'), enabled: false }],
      ['settings.quick_notes', { notes: ['sin sal'] }],
      ['settings.table_lock', { enabled: false }],
    ])
    // The loaded one, then the one each save gave: a second save without reloading is checked too.
    expect(afters(api)).toEqual([7, 8, 8])
  })

  it('two configurations read together come from one version (one read)', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    await Promise.all([settings.kitchenConfig(), settings.registerConfig()])
    expect(api.records).toHaveBeenCalledTimes(1)
    await settings.registerConfig()
    expect(api.records).toHaveBeenCalledTimes(2)
  })

  it('a refused save keeps the version for the next attempt', async () => {
    const api = fakeApi()
    api.edit.mockRejectedValueOnce(new PanelError('invalid', 'Revisa el nombre', 400))
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    await settings.registerConfig()
    await expect(settings.suggestedTip(1000)).rejects.toThrow('Revisa el nombre')
    await settings.suggestedTip(1000)
    expect(afters(api)).toEqual([7, 7])
  })

  it('a conflict reaches the editor as «conflict» and tells the screens to read again', async () => {
    const api = fakeApi()
    api.edit.mockRejectedValueOnce(
      new PanelError(
        'conflict',
        'Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.',
        409,
      ),
    )
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    const reload = vi.fn()
    const stop = settings.onConflict(reload)
    await settings.staff()
    const attempt = settings.saveRole({ id: null, name: 'Bar', permissions: [] } as never)
    await expect(attempt).rejects.toBeInstanceOf(ApiError)
    await expect(attempt).rejects.toMatchObject({ code: 'conflict' })
    expect(reload).toHaveBeenCalledTimes(1)
    stop()
    api.edit.mockRejectedValueOnce(new PanelError('conflict', 'otra vez', 409))
    await expect(settings.quickNotes([])).rejects.toMatchObject({ code: 'conflict' })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('a new printer, role or person gives back its id (and the person’s PIN once)', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    api.edit.mockResolvedValueOnce({ result: { id: ID('N') }, version: 8, records: [] })
    expect(await settings.savePrinter({ name: 'Bar' } as never)).toBe(ID('N'))
    api.edit.mockResolvedValueOnce({ result: { id: ID('O') }, version: 9, records: [] })
    expect(await settings.saveRole({ name: 'Bar' } as never)).toBe(ID('O'))
    api.edit.mockResolvedValueOnce({
      result: { userId: ID('W'), pin: '0000', repeated: true },
      version: 10,
      records: [],
    })
    expect(await settings.saveStaffMember({ name: 'Wil' } as never)).toEqual({
      id: ID('W'),
      pin: '0000',
      repeated: true,
    })
    api.edit.mockResolvedValueOnce({ result: { userId: ID('W') }, version: 11, records: [] })
    expect(await settings.saveStaffMember({ name: 'Wil' } as never)).toEqual({
      id: ID('W'),
      pin: null,
    })
    expect(api.edit.mock.calls.map((c) => c[0])).toEqual([
      'settings.printer',
      'staff.role',
      'staff.person',
      'staff.person',
    ])
  })

  it('after a card terminal the next save is still checked; a list newer than it reloads', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    const reload = vi.fn()
    settings.onConflict(reload)
    await settings.registerConfig()
    // The fake cloud answers the save with 8 and the records with 7: someone else changed it.
    const list = await settings.saveCardTerminal({ name: 'Bold 3', provider: 'bold' } as never)
    expect(list.map((c) => c.name)).toEqual(['Bold 1', 'Bold 2'])
    expect(reload).toHaveBeenCalledTimes(1)
    await settings.varianceThreshold(5000)
    expect(afters(api)).toEqual([7, 8])
  })

  it('a custom method gives back the methods the cloud saved', async () => {
    const api = fakeApi()
    const { settings } = panelSources(api, { restaurantId: ID('R') })
    const methods = [{ id: ID('V'), name: 'Bono', active: true }]
    api.edit.mockResolvedValueOnce({ result: { custom_methods: methods }, version: 8, records: [] })
    expect(await settings.saveCustomMethod({ name: 'Bono' } as never)).toEqual(methods)
    expect(await settings.saveCustomMethod({ name: 'Bono' } as never)).toEqual([])
  })
})
