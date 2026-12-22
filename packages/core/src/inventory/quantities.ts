// Quantities of the inventory (docs/DINERO.md#inventario-existencias-costo-y-margen): integers, in
// thousandths of the base unit. 1 g is 1.000, 1 kg is 1.000.000.

/** The units a recipe measures in. What is bought by the kilo or the bottle has its own factor. */
export const BASE_UNITS = ['g', 'ml', 'unit'] as const
export type BaseUnit = (typeof BASE_UNITS)[number]

export const isBaseUnit = (value: unknown): value is BaseUnit =>
  typeof value === 'string' && (BASE_UNITS as readonly string[]).includes(value)

/** Thousandths in one unit. */
export const THOUSANDTHS = 1000

/** The most a warehouse holds of an ingredient, or a movement moves: a thousand tonnes. */
export const STOCK_LIMIT = 1_000_000_000_000
/** The most a stock is worth, in hundredths of a peso. */
export const STOCK_VALUE_LIMIT = 1_000_000_000_000_000
/** The most a purchase unit or a recipe's yield or line holds: ten tonnes. */
export const RECIPE_QUANTITY_LIMIT = 10_000_000_000

const UNIT_NAMES: Record<BaseUnit, [one: string, many: string]> = {
  g: ['g', 'g'],
  ml: ['ml', 'ml'],
  unit: ['unidad', 'unidades'],
}

/** How the unit reads after a quantity in thousandths: «g», «ml», «unidad» or «unidades». */
export const unitName = (unit: BaseUnit, quantity = 0): string =>
  UNIT_NAMES[unit][Math.abs(quantity) === THOUSANDTHS ? 0 : 1]

/** Thousandths as the person reads them: 1234500 → «1.234,5» (no trailing zeros). */
export function formatQuantity(quantity: number): string {
  const absolute = Math.abs(quantity)
  const whole = Math.trunc(absolute / THOUSANDTHS)
  const rest = absolute % THOUSANDTHS
  const grouped = String(whole).replace(/\B(?=(\d{3})+$)/g, '.')
  const decimals = rest === 0 ? '' : `,${String(rest).padStart(3, '0').replace(/0+$/, '')}`
  return `${quantity < 0 ? '−' : ''}${grouped}${decimals}`
}

/** With its unit: «1.234,5 g», «1 unidad». */
export const quantityText = (quantity: number, unit: BaseUnit): string =>
  `${formatQuantity(quantity)} ${unitName(unit, quantity)}`

/**
 * What the person typed, in thousandths, or null: «1.234,5», «1234,5», «0,25». The dot groups
 * thousands, as in the prices, and the comma separates up to three decimals; a dot that cannot be
 * grouping («0.5», «1.25») is read as the decimal separator of a keyboard without comma. By the
 * purchase unit, «1.250» is asked first (`ambiguousQuantity`).
 */
export function readQuantity(text: string): number | null {
  const clean = text.trim().replace(/^[-−]\s*/, '-')
  const m =
    /^(-?)(\d+|[1-9]\d{0,2}(?:\.\d{3})+)(?:,(\d{1,3}))?$/.exec(clean) ??
    /^(-?)(\d+)\.(\d{1,3})$/.exec(clean)
  if (!m) return null
  const whole = (m[2] as string).replace(/\./g, '')
  if (whole.length > 9) return null
  const value = Number(whole) * THOUSANDTHS + Number((m[3] ?? '').padEnd(3, '0'))
  return m[1] === '-' && value !== 0 ? -value : value
}

/**
 * The two ways to read «1.250» by the kilo or the bottle, in thousandths, or null if there is only
 * one. The dot groups thousands, as in the prices, but whoever buys «1.250» kilos nearly always
 * means 1,25: the screen asks instead of choosing. In grams, millilitres and units it does not:
 * there «1.250» is what the scale says.
 */
export function ambiguousQuantity(text: string): { thousands: number; decimal: number } | null {
  const m = /^[1-9]\d{0,2}\.\d{3}$/.exec(text.trim())
  if (!m) return null
  const digits = Number(m[0].replace('.', ''))
  return { thousands: digits * THOUSANDTHS, decimal: digits }
}
