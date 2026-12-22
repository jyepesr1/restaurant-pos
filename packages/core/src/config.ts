import { z } from 'zod'
import { PaymentMethod, Ulid } from './events/common'
import type { RoundingMode } from './money/arithmetic'
import type { CashRoundingMode } from './money/cash'

// Restaurant config (`restaurants.config`, docs/MODELO_DATOS.md#configuración-del-
// restaurante). Anything missing takes the pilot default. Tax matters are flagged to be
// validated with the accountant: none of it is hard-coded.

// The same modes the money code accepts: if one is added there, TypeScript requires it here.
const ROUNDING_MODES = ['half_up', 'half_even'] as const satisfies readonly RoundingMode[]
const CASH_MODES = [
  'nearest_half_down',
  'nearest_half_up',
  'down',
  'up',
] as const satisfies readonly CashRoundingMode[]

/**
 * The brands the app could show until version 0.15 (task 1.3c). No screen offers or applies them
 * any more (ADR-024: every restaurant sees Faro), but restaurants have one saved and register PCs
 * on 0.15 still send it: it is kept and accepted.
 */
export const BRANDS = ['faro', 'la-spritzzeria'] as const

const TimeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Hora en formato HH:MM')

/** Widest logo, in dots: what a 58 mm printer prints (an 80 mm one centers it). */
export const LOGO_MAX_WIDTH = 384
/** Tallest logo, in dots (about 3 cm): a header, not a poster. */
export const LOGO_MAX_HEIGHT = 240

/**
 * A logo for thermal printers: 1-bit raster as ESC/POS `GS v 0` takes it. Rows of `width / 8`
 * bytes, most significant bit first, 1 = black; `data` is that in base64.
 */
export const PrintLogo = z
  .object({
    width: z
      .int()
      .min(8)
      .max(LOGO_MAX_WIDTH)
      .refine((w) => w % 8 === 0, 'El ancho del logo va en múltiplos de 8'),
    height: z.int().min(1).max(LOGO_MAX_HEIGHT),
    data: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/),
  })
  .refine(
    (l) => l.data.length === 4 * Math.ceil(((l.width / 8) * l.height) / 3),
    'El logo no trae los puntos que dice su tamaño',
  )

export type PrintLogo = z.infer<typeof PrintLogo>

/** The quick notes a new restaurant starts with (closing of phase 1); each one edits its own. */
export const DEFAULT_QUICK_NOTES = [
  'Sin hielo',
  'Sin sal',
  'Sin cebolla',
  'Sin picante',
  'Término medio',
  'Bien asado',
  'Para llevar',
] as const

/**
 * The suggested tip's cap, in basis points: 10 % (Ley 1935 de 2018) — (validate) with the
 * accountant. The config, the editing rules, the hub's route and the screens all take it from here.
 */
export const MAX_SUGGESTED_TIP = 1000
/**
 * A percentage in basis points as it is written in Colombia, with a decimal comma and without
 * float arithmetic: 1000 → «10 %», 750 → «7,5 %», 825 → «8,25 %».
 */
export function percentText(points: number): string {
  if (!Number.isSafeInteger(points) || points < 0)
    throw new RangeError(`Porcentaje inválido: ${points}`)
  const whole = Math.trunc(points / 100)
  const cents = points % 100
  if (cents === 0) return `${whole} %`
  return `${whole},${String(cents).padStart(2, '0').replace(/0$/, '')} %`
}
/** The suggested tips the screens offer (basis points). */
export const SUGGESTED_TIP_OPTIONS = [0, 500, 800, MAX_SUGGESTED_TIP] as const
/** From what variance (pesos) the register close asks for a reason, unless the restaurant changes it. */
export const DEFAULT_VARIANCE_THRESHOLD = 1000
/** The highest threshold that can be set (pesos). */
export const MAX_VARIANCE_THRESHOLD = 1_000_000
/** The thresholds the screens offer (pesos). */
export const VARIANCE_THRESHOLD_OPTIONS = [0, DEFAULT_VARIANCE_THRESHOLD, 5000, 10_000] as const

export const RestaurantConfig = z.strictObject({
  business_day_start: TimeOfDay.default('06:00'),
  table_lock_by_waiter: z.boolean().default(false),
  /** Multiple in pesos for cash charges (ADR-004). Only the usual ones in Colombia. */
  cash_rounding: z
    .union([z.literal(1), z.literal(50), z.literal(100), z.literal(500), z.literal(1000)])
    .default(100),
  /**
   * Basis points: 1000 = 10 %. 10 % cap (Ley 1935 de 2018) — (validate) with the accountant.
   */
  suggested_tip: z.int().min(0).max(MAX_SUGGESTED_TIP).default(MAX_SUGGESTED_TIP),
  /** On the base before INC (owner's decision). (validate) legal cap with the accountant. */
  tip_base: z.literal('pre_tax').default('pre_tax'),
  /**
   * (validate) with the DIAN provider. Per document does not exist yet in `money/fiscal.ts`: only
   * per line is accepted until it does.
   */
  tax_granularity: z.literal('line').default('line'),
  sales_by_waiter: z.enum(['added_by', 'assigned_waiter']).default('added_by'),
  rounding_mode: z.enum(ROUNDING_MODES).default('half_up'),
  /** The ones that overcharge (`up`, `nearest_half_up`): (validate) consumer protection. */
  cash_rounding_mode: z.enum(CASH_MODES).default('nearest_half_down'),
  session_idle_min: z
    .int()
    .min(1)
    .max(24 * 60)
    .default(30),
  /**
   * No longer used (ADR-024): the brand a restaurant had chosen, kept as it was saved. A register
   * PC on 0.15 still reads it and shows it.
   */
  brand: z.enum(BRANDS).default('faro'),
  /**
   * Minutes after sending to the kitchen at which a ticket turns amber and red in «Pedidos en
   * cocina» and on the kitchen screen (ADR-015).
   */
  kitchen_yellow_min: z.int().min(1).max(240).default(10),
  kitchen_red_min: z.int().min(1).max(240).default(20),
  /**
   * Courses (starter, main, dessert; hold and fire). Barely used in Colombia: off by default,
   * turned on per restaurant (owner's decision of 25-oct-2026).
   */
  courses_enabled: z.boolean().default(false),
  /**
   * Payment methods the restaurant accepts (task 1.6). Cash is always there: the register
   * must be able to charge even if the card terminal fails.
   */
  payment_methods: z
    .array(PaymentMethod)
    .min(1)
    .refine((m) => m.includes('cash'), 'El efectivo siempre se recibe')
    .refine((m) => new Set(m).size === m.length, 'Hay medios repetidos')
    .refine((m) => !m.includes('other'), 'Los medios propios van en custom_methods')
    .default(['cash', 'card', 'nequi', 'daviplata', 'breb', 'transfer']),
  /**
   * Methods the restaurant creates, with their name (Sodexo, QR Bancolombia, Rappi). They show at
   * checkout after the ones above; an archived one no longer shows, but its payments still name it.
   */
  custom_methods: z
    .array(
      z.strictObject({
        id: Ulid,
        name: z.string().trim().min(1).max(30),
        active: z.boolean(),
      }),
    )
    .max(20)
    .refine((m) => new Set(m.map((x) => x.id)).size === m.length, 'Hay medios repetidos')
    .default([]),
  /**
   * The order of the methods at checkout (task «Caja y dinero»): the keys of the methods (`cash`,
   * `card`, `nequi`… and the id of a custom method). What is not listed goes after, in the order
   * above. Empty: cash, the card and the others as `payment_methods`, then the custom ones.
   */
  checkout_order: z.array(z.string().min(1).max(40)).max(40).default([]),
  /**
   * From what variance (over or short, in pesos) the register close asks for a reason
   * (task 1.7). Below it, it just closes.
   */
  register_variance_threshold: z
    .int()
    .min(0)
    .max(MAX_VARIANCE_THRESHOLD)
    .default(DEFAULT_VARIANCE_THRESHOLD),
  /** Where the printed pre-bill comes out; without a printer, the pre-bill is only on screen. */
  pre_bill_printer_id: Ulid.nullable().default(null),
  /** What goes at the top of the printed pre-bill: the restaurant's name or its logo. */
  pre_bill_header: z.enum(['name', 'logo']).default('name'),
  /** The logo for printing, already in black and white (the device converts it when uploaded). */
  print_logo: PrintLogo.nullable().default(null),
  /**
   * The printer the cash drawer is wired to (task 1.13): the hub opens it when cash goes in or
   * out. Without one, nothing opens on its own.
   */
  cash_drawer_printer_id: Ulid.nullable().default(null),
  /**
   * The notes a waiter adds to a line with one tap («sin hielo»), in the order they show (closing of
   * phase 1). The free text is still there.
   */
  quick_notes: z
    .array(z.string().trim().min(1).max(30))
    .max(12)
    .refine(
      (n) => new Set(n.map((x) => x.toLocaleLowerCase('es'))).size === n.length,
      'Hay notas repetidas',
    )
    .default([...DEFAULT_QUICK_NOTES]),
  /** The printers that sound their buzzer when a ticket arrives (closing of phase 1). */
  printer_beep_ids: z
    .array(Ulid)
    .max(50)
    .refine((ids) => new Set(ids).size === ids.length, 'Hay impresoras repetidas')
    .default([]),
})

export type RestaurantConfig = z.infer<typeof RestaurantConfig>

/** The config with everything missing filled in with the defaults. */
export const fullConfig = (partial: unknown = {}): RestaurantConfig =>
  RestaurantConfig.parse(partial)

/**
 * The config as far as it is valid (task 1.11b): a key this version does not know (one a newer
 * cloud wrote) is left out, and an invalid value takes its default, so a register PC keeps
 * charging with what it can read. `dropped`: the keys left out or reset, to report them.
 */
export function lenientConfig(partial: unknown): { config: RestaurantConfig; dropped: string[] } {
  const input =
    partial && typeof partial === 'object' && !Array.isArray(partial)
      ? (partial as Record<string, unknown>)
      : {}
  const known = new Set(Object.keys(RestaurantConfig.shape))
  const dropped = Object.keys(input).filter((k) => !known.has(k))
  const kept: Record<string, unknown> = Object.fromEntries(
    Object.entries(input).filter(([k]) => known.has(k)),
  )
  for (let i = 0; i <= known.size; i++) {
    const r = RestaurantConfig.safeParse(kept)
    if (r.success) return { config: r.data, dropped }
    const bad = new Set(r.error.issues.map((x) => String(x.path[0] ?? '')))
    for (const k of bad) {
      if (!(k in kept)) continue
      delete kept[k]
      dropped.push(k)
    }
    if (![...bad].some((k) => k !== '')) break
  }
  return { config: fullConfig({}), dropped: [...new Set([...dropped, ...Object.keys(kept)])] }
}
