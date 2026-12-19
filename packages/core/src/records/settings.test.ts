import { describe, expect, it } from 'vitest'
import { newId } from '../id'
import type { EditContext } from './operation'
import { EditError, RecordSet } from './record-set'
import {
  configOf,
  SETTINGS_OPERATIONS,
  updateConfig,
  validAddress,
  validWindowsName,
} from './settings'

// The configuration, printer and card terminal rules (task 1.11b): the same in the cloud and in a
// hub without it.

const R = newId()
const L = newId()
const KITCHEN = newId()
const BAR = newId()
const OLD = newId()

const secrets = {
  newPin: () => '1357',
  pinVerifier: (pin: string) => `v:${pin}`,
  passwordHash: (p: string) => `h:${p}`,
}

const ctx: EditContext = {
  restaurantId: R,
  locationId: L,
  now: '2026-12-18T12:00:00.000Z',
  userId: null,
  secrets,
}

function world(config: Record<string, unknown> = {}, withLocation = true) {
  const set = new RecordSet()
  set.load('restaurants', { id: R, config: JSON.stringify(config), version: 1, active: 1 })
  if (withLocation) set.load('locations', { id: L, config: '{}', version: 1, active: 1 })
  set.load('stations', { id: KITCHEN, name: 'Cocina', active: 1, version: 1 })
  set.load('stations', { id: BAR, name: 'Barra', active: 1, version: 1 })
  set.load('stations', { id: OLD, name: 'Vieja', active: 0, version: 1 })
  return set
}

const run = (set: RecordSet, name: string, data: unknown, c: EditContext = ctx) => {
  const op = SETTINGS_OPERATIONS[name]
  if (!op) throw new Error(name)
  return op.apply(set, op.schema.parse(data), c)
}
const refused = (job: () => unknown, message: string) => {
  expect(job).toThrow(EditError)
  expect(job).toThrow(message)
}

const printer = {
  name: 'Cocina',
  connection: 'network' as const,
  address: '192.168.1.50',
  port: 9100,
  width: 80,
  code_page: 'pc850',
  fallback_id: null,
  station_ids: [KITCHEN, KITCHEN, OLD],
  active: true,
}

describe('printer addresses', () => {
  it('accepts only private IPv4 on ports 9100 to 9109', () => {
    expect(validAddress('192.168.1.50', null, false)).toBeNull()
    expect(validAddress('10.0.0.1', 9109, false)).toBeNull()
    expect(validAddress('172.16.0.1', 9100, false)).toBeNull()
    expect(validAddress('172.32.0.1', 9100, false)).toMatch('no es de la red del local')
    expect(validAddress('8.8.8.8', 9100, false)).toMatch('no es de la red del local')
    expect(validAddress('010.0.0.1', 9100, false)).toMatch('Escribe la IP')
    expect(validAddress('192.168.1.256', 9100, false)).toMatch('Escribe la IP')
    expect(validAddress('impresora', 9100, false)).toMatch('Escribe la IP')
    expect(validAddress('192.168.1.5', 9110, false)).toMatch('puerto 9100')
    expect(validAddress('127.0.0.1', 9100, false)).toMatch('no es de la red del local')
    expect(validAddress('127.0.0.1', 4321, true)).toBeNull()
  })

  it('a USB printer is a local Windows name', () => {
    expect(validWindowsName('EPSON TM-T20')).toBeNull()
    expect(validWindowsName('a\u0007b')).toMatch('como aparece en Windows')
    expect(validWindowsName('x'.repeat(221))).toMatch('como aparece en Windows')
    expect(validWindowsName('\\\\otro\\caja')).toMatch('compartida por otro equipo')
    expect(validWindowsName('EPSON,XcvPort')).toMatch('compartida por otro equipo')
  })
})

describe('settings.printer', () => {
  it('creates a printer of the location, with its stations without repeats or archived ones', () => {
    const set = world()
    const { result } = run(set, 'settings.printer', printer)
    const id = (result as { id: string }).id
    const row = set.get('printers', id)
    expect(row).toMatchObject({ name: 'Cocina', port: 9100, active: 1 })
    expect(JSON.parse(String(row?.station_ids))).toEqual([KITCHEN])
    expect(set.writes()).toHaveLength(1)
  })

  it('a USB printer has no port; the test printer may be local', () => {
    const set = world()
    const usb = run(set, 'settings.printer', {
      ...printer,
      connection: 'usb',
      address: 'EPSON TM-T20',
      port: 9100,
    }).result as { id: string }
    expect(set.get('printers', usb.id)?.port).toBeNull()
    refused(
      () => run(set, 'settings.printer', { ...printer, address: '127.0.0.1', port: 4000 }),
      'no es de la red del local',
    )
    const local = run(
      set,
      'settings.printer',
      { ...printer, address: '127.0.0.1', port: 4000 },
      { ...ctx, allowLocalPrinters: true },
    ).result as { id: string }
    expect(set.get('printers', local.id)?.port).toBe(4000)
    refused(
      () => run(set, 'settings.printer', { ...printer, connection: 'usb', address: 'a,b' }),
      'compartida',
    )
    const defaultPort = run(set, 'settings.printer', { ...printer, port: null }).result as {
      id: string
    }
    expect(set.get('printers', defaultPort.id)?.port).toBe(9100)
  })

  it('refuses unknown stations, printers and fallbacks', () => {
    const set = world()
    refused(
      () => run(set, 'settings.printer', { ...printer, station_ids: [newId()] }),
      'Esa estación no existe',
    )
    refused(
      () => run(set, 'settings.printer', { ...printer, id: newId() }),
      'Esa impresora no existe',
    )
    refused(
      () => run(set, 'settings.printer', { ...printer, fallback_id: newId() }),
      'La impresora de respaldo no existe',
    )
    const { id } = run(set, 'settings.printer', printer).result as { id: string }
    refused(
      () => run(set, 'settings.printer', { ...printer, id, fallback_id: id }),
      'su propio respaldo',
    )
  })

  it('archiving a printer clears it as the fallback of the others', () => {
    const set = world()
    const a = run(set, 'settings.printer', printer).result as { id: string }
    const b = run(set, 'settings.printer', { ...printer, name: 'Barra', fallback_id: a.id })
      .result as { id: string }
    expect(set.get('printers', b.id)?.fallback_id).toBe(a.id)
    run(set, 'settings.printer', { ...printer, id: a.id, active: false })
    expect(set.get('printers', a.id)?.active).toBe(0)
    expect(set.get('printers', b.id)?.fallback_id).toBeNull()
    // An archived printer is not a fallback.
    refused(
      () => run(set, 'settings.printer', { ...printer, fallback_id: a.id }),
      'La impresora de respaldo no existe',
    )
  })
})

describe('settings.card_terminal', () => {
  it('creates, renames and archives; no two active ones with the same name', () => {
    const set = world()
    const bold = { name: 'Bold', provider: 'bold', active: true }
    const { id } = run(set, 'settings.card_terminal', bold).result as { id: string }
    refused(
      () => run(set, 'settings.card_terminal', { ...bold, name: 'BOLD' }),
      'Ya hay un datáfono con ese nombre',
    )
    // The same one keeps its name; an archived duplicate is allowed.
    run(set, 'settings.card_terminal', { ...bold, id, provider: 'redeban' })
    expect(set.get('card_terminals', id)?.provider).toBe('redeban')
    run(set, 'settings.card_terminal', { ...bold, active: false })
    refused(
      () => run(set, 'settings.card_terminal', { ...bold, name: 'Otro', id: newId() }),
      'Ese datáfono no existe',
    )
  })
})

describe('the configuration', () => {
  it('changes only what changes, and nothing if it is the same', () => {
    const set = world()
    expect(run(set, 'settings.courses', { enabled: true }).result).toEqual({ changed: true })
    expect(configOf(set, ctx).courses_enabled).toBe(true)
    expect(set.writes().map((w) => w.entity)).toEqual(['restaurants'])
    const again = world({ courses_enabled: true })
    expect(run(again, 'settings.courses', { enabled: true }).result).toEqual({ changed: false })
    expect(again.writes()).toEqual([])
  })

  it('the kitchen timers: red after yellow', () => {
    const set = world()
    run(set, 'settings.timers', { yellow: 10, red: 20 })
    expect(configOf(set, ctx)).toMatchObject({ kitchen_yellow_min: 10, kitchen_red_min: 20 })
    refused(() => run(set, 'settings.timers', { yellow: 20, red: 20 }), '«Muy demorada»')
  })

  it('the pre-bill and drawer printers are the location’s keys', () => {
    const set = world()
    const { id } = run(set, 'settings.printer', printer).result as { id: string }
    run(set, 'settings.pre_bill_printer', { printer_id: id })
    run(set, 'settings.cash_drawer_printer', { printer_id: id })
    expect(JSON.parse(String(set.get('locations', L)?.config))).toEqual({
      pre_bill_printer_id: id,
      cash_drawer_printer_id: id,
      printer_beep_ids: [],
    })
    expect(JSON.parse(String(set.get('restaurants', R)?.config))).not.toHaveProperty(
      'pre_bill_printer_id',
    )
    expect(configOf(set, ctx).pre_bill_printer_id).toBe(id)
    run(set, 'settings.pre_bill_printer', { printer_id: null })
    expect(configOf(set, ctx).pre_bill_printer_id).toBeNull()
    refused(
      () => run(set, 'settings.cash_drawer_printer', { printer_id: newId() }),
      'Esa impresora no existe o está archivada',
    )
  })

  it('a location key without the location record is refused', () => {
    const set = world({}, false)
    refused(() => updateConfig(set, ctx, { pre_bill_printer_id: OLD }), 'La sede no existe')
    const none = new RecordSet()
    refused(() => updateConfig(none, ctx, { suggested_tip: 5 }), 'El restaurante no existe')
  })

  it('a location key stored in the restaurant’s config is moved to the location', () => {
    const P = newId()
    const set = world({ pre_bill_printer_id: P, suggested_tip: 500 })
    // The restaurant's copy of a location key does not count.
    expect(configOf(set, ctx).pre_bill_printer_id).toBeNull()
    run(set, 'settings.tip', { points: 800 })
    expect(JSON.parse(String(set.get('restaurants', R)?.config))).not.toHaveProperty(
      'pre_bill_printer_id',
    )
  })

  it('the pre-bill header needs the logo', () => {
    const set = world()
    refused(
      () => run(set, 'settings.pre_bill_header', { header: 'logo', logo: null }),
      'Sube el logo',
    )
    run(set, 'settings.pre_bill_header', { header: 'name', logo: null })
    expect(configOf(set, ctx).pre_bill_header).toBe('name')
  })

  it('payment methods: always cash, never «other»', () => {
    const set = world()
    run(set, 'settings.payment_methods', { methods: ['cash', 'card', 'cash'] })
    expect(configOf(set, ctx).payment_methods).toEqual(['cash', 'card'])
    refused(
      () => run(set, 'settings.payment_methods', { methods: ['cash', 'other'] }),
      'Los medios propios se crean aparte',
    )
    refused(
      () => run(set, 'settings.payment_methods', { methods: ['card'] }),
      'El efectivo siempre se recibe',
    )
  })

  it('custom methods: create, rename, archive, no duplicates, at most 20', () => {
    const set = world()
    const first = run(set, 'settings.custom_method', { name: 'Sodexo', active: true }).result as {
      id: string
      changed: boolean
    }
    expect(first.changed).toBe(true)
    refused(
      () => run(set, 'settings.custom_method', { name: 'sodexo', active: true }),
      'Ya hay un medio con ese nombre',
    )
    refused(
      () => run(set, 'settings.custom_method', { id: newId(), name: 'X', active: true }),
      'Ese medio no existe',
    )
    const renamed = run(set, 'settings.custom_method', {
      id: first.id,
      name: 'Sodexo QR',
      active: false,
    }).result as { custom_methods: { name: string; active: boolean }[] }
    expect(renamed.custom_methods).toEqual([{ id: first.id, name: 'Sodexo QR', active: false }])
    for (let i = 1; i < 20; i++)
      run(set, 'settings.custom_method', { name: `Medio ${i}`, active: true })
    refused(
      () => run(set, 'settings.custom_method', { name: 'Uno más', active: true }),
      'Son máximo 20 medios propios',
    )
  })

  it('the checkout order: known methods only, without repeats («Caja y dinero»)', () => {
    const set = world()
    const { id } = run(set, 'settings.custom_method', { name: 'Sodexo', active: true }).result as {
      id: string
    }
    run(set, 'settings.checkout_order', { order: ['nequi', id, 'nequi', 'cash'] })
    expect(configOf(set, ctx).checkout_order).toEqual(['nequi', id, 'cash'])
    refused(
      () => run(set, 'settings.checkout_order', { order: ['other'] }),
      'Ese medio de pago no existe',
    )
    refused(
      () => run(set, 'settings.checkout_order', { order: [newId()] }),
      'Ese medio de pago no existe',
    )
  })

  it('quick notes, the table lock and the printer buzzer (closing of phase 1)', () => {
    const set = world()
    run(set, 'settings.quick_notes', { notes: ['Sin hielo', 'Doble'] })
    expect(configOf(set, ctx).quick_notes).toEqual(['Sin hielo', 'Doble'])
    refused(
      () => run(set, 'settings.quick_notes', { notes: ['Sin hielo', 'sin hielo'] }),
      'Cada nota lleva de 1 a 30 letras y no se repite',
    )
    run(set, 'settings.table_lock', { enabled: true })
    expect(configOf(set, ctx).table_lock_by_waiter).toBe(true)
    const { id } = run(set, 'settings.printer', printer).result as { id: string }
    run(set, 'settings.printer_beep', { printer_id: id, enabled: true })
    run(set, 'settings.printer_beep', { printer_id: id, enabled: true })
    expect(configOf(set, ctx).printer_beep_ids).toEqual([id])
    // The buzzer names a printer of the location: it is the location's key.
    expect(JSON.parse(String(set.get('locations', L)?.config)).printer_beep_ids).toEqual([id])
    expect(JSON.parse(String(set.get('restaurants', R)?.config))).not.toHaveProperty(
      'printer_beep_ids',
    )
    run(set, 'settings.printer_beep', { printer_id: id, enabled: false })
    expect(configOf(set, ctx).printer_beep_ids).toEqual([])
    refused(
      () => run(set, 'settings.printer_beep', { printer_id: newId(), enabled: true }),
      'Esa impresora ya no está',
    )
  })

  it('tip, threshold and brand', () => {
    const set = world()
    run(set, 'settings.tip', { points: 1000 })
    run(set, 'settings.threshold', { pesos: 50_000 })
    expect(run(set, 'settings.brand', { brand: 'la-spritzzeria' }).result).toEqual({
      changed: true,
    })
    expect(configOf(set, ctx)).toMatchObject({
      suggested_tip: 1000,
      register_variance_threshold: 50_000,
      brand: 'la-spritzzeria',
    })
    expect(SETTINGS_OPERATIONS['settings.brand']?.permission({ brand: 'faro' })).toBe(
      'manage_users',
    )
    for (const [name, op] of Object.entries(SETTINGS_OPERATIONS))
      if (name !== 'settings.brand') expect(op.permission({})).toBe('manage_devices')
    // The same brand changes nothing; an old config without a brand does get it written.
    expect(run(set, 'settings.brand', { brand: 'la-spritzzeria' }).result).toEqual({
      changed: false,
    })
    const old = world({})
    expect(run(old, 'settings.brand', { brand: 'faro' }).result).toEqual({ changed: true })
    expect(JSON.parse(String(old.get('restaurants', R)?.config)).brand).toBe('faro')
    refused(
      () => run(new RecordSet(), 'settings.brand', { brand: 'faro' }),
      'El restaurante no existe',
    )
    // A config that is not an object reads as empty.
    const odd = new RecordSet()
    odd.load('restaurants', { id: R, config: '[1]', active: 1 })
    expect(configOf(odd, ctx).suggested_tip).toBe(configOf(world(), ctx).suggested_tip)
  })
})
