import { z } from 'zod'
import { canonicalJson } from '../canonical'
import {
  BRANDS,
  fullConfig,
  lenientConfig,
  MAX_SUGGESTED_TIP,
  MAX_VARIANCE_THRESHOLD,
  PrintLogo,
  RestaurantConfig,
} from '../config'
import { PaymentMethod } from '../events/common'
import { newId } from '../id'
import { LOCATION_CONFIG_KEYS, type RecordRow } from './entities'
import { type AnyOperation, type EditContext, type EditOutcome, operation } from './operation'
import { EditError, type RecordSet } from './record-set'

// The restaurant's configuration, its printers and its card terminals (tasks 1.3c, 1.6, 1.13;
// ADR-015), as edited from «Cocina e impresoras», «Caja y pagos» and, until 0.15, the brand screen. The same
// rules in the cloud and in a hub without the cloud (task 1.11b, ADR-021). The kitchen screens
// (the `devices` table) are the hub's alone and are not here.

/** The printer's code pages (`@pos/printing`'s `CODE_PAGES`: a hub test keeps them equal). */
export const PRINTER_CODE_PAGES = ['pc850', 'wpc1252', 'no_accents'] as const

/**
 * A network printer must be on the location's network: a private IPv4 written as is. That way a
 * printer address cannot be used to probe internet hosts or services on the PC. `locals` accepts
 * this same machine (127.0.0.1) and any port: only the hub's test printer.
 */
export function validAddress(address: string, port: number | null, locals: boolean): string | null {
  // No leading zeros: «010.0.0.1» is read as octal and would go to 8.0.0.1.
  const octet = '(0|[1-9]\\d{0,2})'
  const m = new RegExp(`^${octet}\\.${octet}\\.${octet}\\.${octet}$`).exec(address)
  const parts = m ? m.slice(1).map(Number) : null
  if (!parts || parts.some((n) => n > 255))
    return 'Escribe la IP de la impresora, por ejemplo 192.168.1.50'
  const [a, b] = parts as [number, number]
  const isPrivate = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
  const local = a === 127
  if (!isPrivate && !(locals && local))
    return 'Esa IP no es de la red del local: debe empezar por 192.168, 10 o 172.16 a 172.31'
  const p = port ?? 9100
  if (!locals && (p < 9100 || p > 9109))
    return 'Las impresoras de red usan el puerto 9100 (hasta 9109)'
  return null
}

/**
 * A USB printer goes by its name in Windows, written as it appears there. It only travels to
 * Windows in an environment variable, so it just has to be a name: no control characters.
 */
export function validWindowsName(name: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it rejects
  if (/[\u0000-\u001f\u007f]/.test(name) || name.length > 220)
    return 'Escribe el nombre de la impresora como aparece en Windows'
  // A local printer's name never has `\` or `,` (Windows forbids them). With them, OpenPrinter would
  // reach a printer shared by another PC (`\\host\name`: the hub, as SYSTEM, would sign in to it)
  // or a port monitor (`,XcvPort`).
  if (/[\\,]/.test(name))
    return 'Elige la impresora conectada por USB a este PC: no una compartida por otro equipo'
  return null
}

const Id = z.string().length(26)

export const PrinterData = z.strictObject({
  id: Id.optional(),
  name: z.string().trim().min(1).max(60),
  connection: z.enum(['network', 'usb']),
  address: z.string().trim().min(1).max(255),
  port: z.int().min(1).max(65535).nullable(),
  width: z.union([z.literal(58), z.literal(80)]),
  code_page: z.enum(PRINTER_CODE_PAGES),
  fallback_id: Id.nullable(),
  station_ids: z.array(Id).max(50),
  active: z.boolean(),
})

export const CardTerminalData = z.strictObject({
  id: Id.optional(),
  name: z.string().trim().min(1).max(60),
  provider: z.enum(['bold', 'redeban', 'credibanco', 'other']),
  active: z.boolean(),
})

export const CustomMethodData = z.strictObject({
  id: Id.optional(),
  name: z.string().trim().min(1).max(30),
  active: z.boolean(),
})

const parse = (text: unknown): Record<string, unknown> => {
  const value = JSON.parse(String(text ?? '{}'))
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

const isLocationKey = (key: string) => (LOCATION_CONFIG_KEYS as readonly string[]).includes(key)

const split = (config: Record<string, unknown>) => {
  const restaurant: Record<string, unknown> = {}
  const location: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(config))
    (isLocationKey(key) ? location : restaurant)[key] = value
  return { restaurant, location }
}

/**
 * The whole configuration of the edited location: the restaurant's keys and the location's (the
 * location's win: they name its printers).
 */
export function configOf(set: RecordSet, ctx: Pick<EditContext, 'restaurantId' | 'locationId'>) {
  const restaurant = parse(set.get('restaurants', ctx.restaurantId)?.config)
  const location = parse(set.get('locations', ctx.locationId)?.config)
  // What is stored and no longer valid (or a key this version does not know) is not a 500: it
  // takes its default, and the edit goes on.
  return lenientConfig({ ...split(restaurant).restaurant, ...split(location).location }).config
}

/**
 * Changes fields of the configuration. If nothing changes, nothing is written (and the devices
 * are not told). The restaurant's keys go to its record and the location's to the location's.
 * Returns whether something changed.
 */
export function updateConfig(
  set: RecordSet,
  ctx: Pick<EditContext, 'restaurantId' | 'locationId'>,
  changes: Partial<RestaurantConfig>,
): boolean {
  const before = configOf(set, ctx)
  const after = fullConfig({ ...before, ...changes })
  if (canonicalJson(before) === canonicalJson(after)) return false
  const parts = { before: split(before), after: split(after) }
  if (!set.get('restaurants', ctx.restaurantId)) throw new EditError('El restaurante no existe')
  if (canonicalJson(parts.before.restaurant) !== canonicalJson(parts.after.restaurant))
    set.update('restaurants', ctx.restaurantId, { config: canonicalJson(parts.after.restaurant) })
  if (canonicalJson(parts.before.location) !== canonicalJson(parts.after.location)) {
    if (!set.get('locations', ctx.locationId)) throw new EditError('La sede no existe')
    set.update('locations', ctx.locationId, { config: canonicalJson(parts.after.location) })
  }
  return true
}

const done = <R>(result: R): EditOutcome<R> => ({ result, effects: {} })

/** A configuration operation: its data, the change it makes, and whether it changed something. */
const configOperation = <D>(
  schema: z.ZodType<D>,
  changes: (data: D, set: RecordSet, ctx: EditContext) => Partial<RestaurantConfig>,
) =>
  operation({
    schema,
    permission: () => 'manage_devices',
    apply: (set, data, ctx) => done({ changed: updateConfig(set, ctx, changes(data, set, ctx)) }),
  })

const isActivePrinter = (set: RecordSet, id: string) => set.get('printers', id)?.active === 1

/** The printer's stations without repeats; an archived one is dropped, an unknown one refused. */
function stationsOf(set: RecordSet, ids: readonly string[]): string[] {
  if (ids.some((id) => !set.get('stations', id))) throw new EditError('Esa estación no existe')
  return [...new Set(ids)].filter((id) => set.get('stations', id)?.active === 1)
}

const printerOperation = operation({
  schema: PrinterData,
  permission: () => 'manage_devices',
  apply: (set, p, ctx) => {
    const issue =
      p.connection === 'network'
        ? validAddress(p.address, p.port, ctx.allowLocalPrinters ?? false)
        : validWindowsName(p.address)
    if (issue) throw new EditError(issue)
    const stationIds = stationsOf(set, p.station_ids)
    if (p.id && !set.get('printers', p.id)) throw new EditError('Esa impresora no existe')
    if (p.fallback_id) {
      if (p.fallback_id === p.id)
        throw new EditError('Una impresora no puede ser su propio respaldo')
      if (!isActivePrinter(set, p.fallback_id))
        throw new EditError('La impresora de respaldo no existe')
    }
    const fields: RecordRow = {
      name: p.name,
      connection: p.connection,
      address: p.address,
      port: p.connection === 'network' ? (p.port ?? 9100) : null,
      width: p.width,
      code_page: p.code_page,
      fallback_id: p.fallback_id,
      station_ids: JSON.stringify(stationIds),
      active: p.active ? 1 : 0,
    }
    if (!p.id) {
      const id = newId()
      set.insert('printers', id, fields)
      return done({ id })
    }
    set.update('printers', p.id, fields)
    // Archiving a printer does not leave another one pointing to it as fallback.
    if (!p.active)
      for (const other of set.all('printers'))
        if (other.fallback_id === p.id)
          set.update('printers', String(other.id), { fallback_id: null })
    return done({ id: p.id })
  },
})

const cardTerminalOperation = operation({
  schema: CardTerminalData,
  permission: () => 'manage_devices',
  apply: (set, d) => {
    const duplicate = set
      .active('card_terminals')
      .some((t) => t.id !== d.id && String(t.name).toLowerCase() === d.name.toLowerCase())
    if (d.active && duplicate) throw new EditError('Ya hay un datáfono con ese nombre')
    const fields: RecordRow = { name: d.name, provider: d.provider, active: d.active ? 1 : 0 }
    if (!d.id) {
      const id = newId()
      set.insert('card_terminals', id, fields)
      return done({ id })
    }
    if (!set.get('card_terminals', d.id)) throw new EditError('Ese datáfono no existe')
    set.update('card_terminals', d.id, fields)
    return done({ id: d.id })
  },
})

const customMethodOperation = operation({
  schema: CustomMethodData,
  permission: () => 'manage_devices',
  apply: (set, m, ctx) => {
    const current = configOf(set, ctx)
    if (m.id && !current.custom_methods.some((x) => x.id === m.id))
      throw new EditError('Ese medio no existe')
    const duplicate = current.custom_methods.some(
      (x) => x.active && x.id !== m.id && x.name.toLowerCase() === m.name.toLowerCase(),
    )
    if (m.active && duplicate) throw new EditError('Ya hay un medio con ese nombre')
    const id = m.id ?? newId()
    const methods = m.id
      ? current.custom_methods.map((x) =>
          x.id === id ? { id, name: m.name, active: m.active } : x,
        )
      : [...current.custom_methods, { id, name: m.name, active: m.active }]
    if (methods.length > 20) throw new EditError('Son máximo 20 medios propios')
    const changed = updateConfig(set, ctx, { custom_methods: methods })
    return done({ id, custom_methods: methods, changed })
  },
})

const printerChoice = z.strictObject({ printer_id: Id.nullable() })
const requireActivePrinter = (set: RecordSet, id: string | null) => {
  if (id && !isActivePrinter(set, id))
    throw new EditError('Esa impresora no existe o está archivada')
  return id
}

export const SETTINGS_OPERATIONS: Record<string, AnyOperation> = {
  /** Printer of the location: create or change (archiving clears it as others' fallback). */
  'settings.printer': printerOperation,
  'settings.card_terminal': cardTerminalOperation,
  'settings.custom_method': customMethodOperation,
  'settings.courses': configOperation(z.strictObject({ enabled: z.boolean() }), (d) => ({
    courses_enabled: d.enabled,
  })),
  'settings.timers': configOperation(
    z.strictObject({ yellow: z.int().min(1).max(240), red: z.int().min(1).max(240) }),
    (d) => {
      if (d.red <= d.yellow) throw new EditError('«Muy demorada» debe llegar después de «demorada»')
      return { kitchen_yellow_min: d.yellow, kitchen_red_min: d.red }
    },
  ),
  /** The notes a line takes with one tap («sin hielo»), in order (closing of phase 1). */
  'settings.quick_notes': configOperation(
    z.strictObject({ notes: z.array(z.string()).max(12) }),
    (d) => {
      const notes = RestaurantConfig.shape.quick_notes.safeParse(d.notes)
      if (!notes.success) throw new EditError('Cada nota lleva de 1 a 30 letras y no se repite')
      return { quick_notes: notes.data }
    },
  ),
  /** The table lock by waiter (ADR-011). */
  'settings.table_lock': configOperation(z.strictObject({ enabled: z.boolean() }), (d) => ({
    table_lock_by_waiter: d.enabled,
  })),
  /** Whether a printer of the location sounds its buzzer when a ticket arrives (phase 1). */
  'settings.printer_beep': configOperation(
    z.strictObject({ printer_id: Id, enabled: z.boolean() }),
    (d, set, ctx) => {
      if (!isActivePrinter(set, d.printer_id)) throw new EditError('Esa impresora ya no está')
      const others = configOf(set, ctx).printer_beep_ids.filter((x) => x !== d.printer_id)
      return { printer_beep_ids: d.enabled ? [...others, d.printer_id] : others }
    },
  ),
  'settings.pre_bill_printer': configOperation(printerChoice, (d, set) => ({
    pre_bill_printer_id: requireActivePrinter(set, d.printer_id),
  })),
  'settings.cash_drawer_printer': configOperation(printerChoice, (d, set) => ({
    cash_drawer_printer_id: requireActivePrinter(set, d.printer_id),
  })),
  'settings.pre_bill_header': configOperation(
    z.strictObject({ header: z.enum(['name', 'logo']), logo: PrintLogo.nullable() }),
    (d) => {
      if (d.header === 'logo' && !d.logo)
        throw new EditError('Sube el logo antes de elegirlo para la precuenta')
      return { pre_bill_header: d.header, print_logo: d.logo }
    },
  ),
  'settings.payment_methods': configOperation(
    z.strictObject({ methods: z.array(PaymentMethod).min(1).max(10) }),
    (d) => {
      const methods = [...new Set(d.methods)]
      if (methods.includes('other'))
        throw new EditError('Los medios propios se crean aparte, con su nombre')
      if (!methods.includes('cash')) throw new EditError('El efectivo siempre se recibe')
      return { payment_methods: methods }
    },
  ),
  /**
   * The order of the methods at checkout («Caja y dinero»): keys of the methods and ids of the
   * custom ones. Repeats are dropped; an unknown key is refused. What is not listed goes after.
   */
  'settings.checkout_order': configOperation(
    z.strictObject({ order: z.array(z.string().min(1).max(40)).max(40) }),
    (d, set, ctx) => {
      const current = configOf(set, ctx)
      const known = new Set<string>([
        ...PaymentMethod.options.filter((m) => m !== 'other'),
        ...current.custom_methods.map((m) => m.id),
      ])
      const order = [...new Set(d.order)]
      if (order.some((k) => !known.has(k))) throw new EditError('Ese medio de pago no existe')
      return { checkout_order: order }
    },
  ),
  // The suggested tip in basis points (1000 = 10 %). Capped at 10 % — (validate) with the
  // accountant (Ley 1935 de 2018).
  'settings.tip': configOperation(
    z.strictObject({ points: z.int().min(0).max(MAX_SUGGESTED_TIP) }),
    (d) => ({ suggested_tip: d.points }),
  ),
  'settings.threshold': configOperation(
    z.strictObject({ pesos: z.int().min(0).max(MAX_VARIANCE_THRESHOLD) }),
    (d) => ({ register_variance_threshold: d.pesos }),
  ),
  /**
   * The brand (task 1.3c). No screen offers it any more (ADR-024): it stays for the register PCs
   * on 0.15, which still send it through the cloud.
   */
  'settings.brand': operation({
    schema: z.strictObject({ brand: z.enum(BRANDS) }),
    permission: () => 'manage_users',
    apply: (set, d, ctx) => {
      // What is stored counts, not the default: an old hub without a brand does get it written.
      const stored = parse(set.get('restaurants', ctx.restaurantId)?.config)
      if (stored.brand === d.brand) return done({ changed: false })
      if (!updateConfig(set, ctx, { brand: d.brand })) {
        if (!set.get('restaurants', ctx.restaurantId))
          throw new EditError('El restaurante no existe')
        set.update('restaurants', ctx.restaurantId, {
          config: canonicalJson(split(configOf(set, ctx)).restaurant),
        })
      }
      return done({ changed: true })
    },
  }),
}
