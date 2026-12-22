import { ambiguousQuantity, type BaseUnit, readQuantity, roundSigned, THOUSANDTHS } from '@pos/core'
import { normalize, search } from '../ui/search'
import { purchaseText, quantityWords, typedQuantity, UNIT_WORDS } from './inventory'

// A recipe's line typed in one go: «harina 250», «aceite 0,5 litros» (docs/DINERO.md, «Cómo se lee
// lo que se escribe»). What can be read in two ways is asked, never guessed, and an ingredient that
// exists is never said not to.

/** What a line can be: an ingredient or another sub-recipe. */
export interface Choice {
  id: string
  type: 'ingredient' | 'sub_recipe'
  name: string
  unit: BaseUnit
  active: boolean
  /** How it is bought; a sub-recipe is not. */
  factor?: number
  purchaseUnit?: string
}

/** One that exists and cannot be added, and why. */
export interface Unavailable {
  name: string
  why: string
}

/** One way to read what was typed. */
export interface Found extends Choice {
  /** As the line's field takes it; empty: it was not typed. */
  quantity: string
  /** What the list says of the quantity: «250 gramos». */
  shown: string
}

export interface Reading {
  found: Found[]
  /** Of the first one. */
  quantity: string
  /** It can be read in more than one way: the question, and Enter adds nothing. */
  asks: string | null
  /** Why it cannot be added as it was typed. */
  problem: string | null
}

/** How many matches the search shows: the rest come up by typing more. */
const MATCHES = 8

/** The units as people write them, with how many of the recipe's units each one is. */
const WRITTEN = new Map<string, { unit: BaseUnit; times: number; name: string }>(
  (
    [
      ['g', 1, 'Gramo', 'g gr grs gramo gramos'],
      ['g', THOUSANDTHS, 'Kilo', 'kg kgs kilo kilos kilogramo kilogramos'],
      ['ml', 1, 'Mililitro', 'ml mililitro mililitros'],
      ['ml', THOUSANDTHS, 'Litro', 'l lt lts litro litros'],
      ['unit', 1, 'Unidad', 'u un und unds unidad unidades'],
    ] as const
  ).flatMap(([unit, times, name, words]) =>
    words.split(' ').map((w) => [w, { unit, times, name }] as const),
  ),
)

const exactly = (words: string) => (p: { name: string }) => normalize(p.name) === normalize(words)
/** Every word starts one of the name's: no typo was forgiven to find it. */
const plainly = (words: string) => (p: { name: string }) => {
  const own = normalize(p.name).split(' ')
  return normalize(words)
    .split(' ')
    .every((w) => own.some((o) => o.startsWith(w)))
}

const example = (words: string, unit: BaseUnit) =>
  `«${words.trim().toLowerCase()} ${unit === 'unit' ? 2 : 250}»`

/** The amounts «1.250» can be of something, each one as the list says it. */
function amounts(
  p: Choice,
  digits: string,
  read: number,
  written: { times: number; name: string } | undefined,
): { quantity: string; shown: string; name: string }[] {
  const of = (base: number, bought?: string) => ({
    quantity: typedQuantity(base),
    shown: bought ? `${bought} (${quantityWords(base, p.unit)})` : quantityWords(base, p.unit),
    name: bought ?? quantityWords(base, p.unit),
  })
  const both = ambiguousQuantity(digits)
  if (written) {
    if (!both || written.times === 1) return [of(read * written.times)]
    return [both.decimal, both.thousands].map((q) =>
      of(q * written.times, purchaseText(q, written.name)),
    )
  }
  if (!both || !p.factor || p.factor === THOUSANDTHS || !p.purchaseUnit) return [of(read)]
  // Half up, as the stock's movements: what is typed has three decimals at most.
  const bought = Number(roundSigned(BigInt(both.decimal) * BigInt(p.factor), BigInt(THOUSANDTHS)))
  const text = purchaseText(both.decimal, p.purchaseUnit)
  // By the kilo or the litre both are the same amount: there is nothing to ask.
  if (bought === read) return [{ ...of(read), shown: `${quantityWords(read, p.unit)} (${text})` }]
  return [of(read), of(bought, text)]
}

/**
 * «harina 250»: the ingredient and how much of it, in one go. An exact name wins, whether it is the
 * whole text («Harina 000») or what comes before the quantity («harina 1000» is a thousand of
 * «Harina», not a typo of «Harina 000»); if both readings hold, it asks.
 */
export function findChoices(
  picks: readonly Choice[],
  text: string,
  unavailable: readonly Unavailable[] = [],
): Reading {
  const typed = text.trim()
  const answer = (found: Found[], asks: string | null, problem: string | null): Reading => ({
    found: found.slice(0, MATCHES),
    quantity: found[0]?.quantity ?? '',
    asks,
    problem,
  })
  if (!typed) return answer([], null, null)
  // An exact name goes first: the search ranks it like any other that has the same words.
  const find = <T extends { name: string }>(among: readonly T[], words: string) => {
    const all = normalize(words) ? search(among, words, (p) => p.name) : []
    const exact = exactly(words)
    return [...all.filter(exact), ...all.filter((p) => !exact(p))]
  }
  const asName = (list: readonly Choice[]) =>
    list.map(
      (p): Found => ({
        ...p,
        quantity: '',
        shown: p.type === 'sub_recipe' ? 'Sub-receta' : UNIT_WORDS[p.unit],
      }),
    )

  const m = /^(.*\S)\s+(\d[\d.,]*)\s*(?:(\p{L}+)\.?)?$/u.exec(typed)
  const words = m?.[1] ?? typed
  const read = m ? readQuantity(m[2] as string) : null
  const written = m?.[3] ? WRITTEN.get(normalize(m[3])) : undefined
  const readable = read !== null && read > 0 && (!m?.[3] || written !== undefined)
  const byName = m ? find(picks, words) : []
  const measured = byName.flatMap((p) =>
    readable && (!written || written.unit === p.unit)
      ? amounts(p, m?.[2] as string, read, written).map((a) => ({ p, a }))
      : [],
  )
  const withQuantity = measured.map(
    ({ p, a }): Found => ({ ...p, quantity: a.quantity, shown: a.shown }),
  )
  const whole = find(picks, typed)

  // One that is there with exactly that name, and cannot be added: another one is not a guess.
  const here = unavailable.find(exactly(typed)) ?? (m && unavailable.find(exactly(words)))
  const named = withQuantity.some(exactly(words))
  const wholeName = whole.some(exactly(typed))
  if (here && !named && !wholeName)
    return answer(withQuantity.length > 0 ? withQuantity : asName(whole), null, here.why)

  if (withQuantity.length > 0) {
    if (wholeName && !named) return answer(asName(whole.filter(exactly(typed))), null, null)
    // The unit does not suit the one named: the others that it suits are only offered.
    const wrong = byName.find(exactly(words))
    if (wrong && !named) return answer(withQuantity, null, wrongUnit(wrong, words))
    const names = asName(whole.filter(plainly(typed)))
    const [name, first] = [names[0], withQuantity[0]]
    if (name && first)
      return answer(
        [...names, ...withQuantity],
        `¿«${name.name}», o ${first.name} con ${first.shown}?`,
        null,
      )
    const ways = measured.filter(({ p }) => p.id === first?.id).map(({ a }) => a.name)
    return answer(withQuantity, ways.length > 1 ? `¿${ways.join(' o ')}?` : null, null)
  }
  if (whole.length > 0) return answer(asName(whole), null, null)

  // Nothing to add as it is: what is wrong, unless there is really nothing with that name.
  const close = byName[0]
  if (close)
    return answer(
      [],
      null,
      readable || (m?.[3] && !written)
        ? wrongUnit(close, words)
        : `No se entiende cuánto lleva: escribe ${example(words, close.unit)}.`,
    )
  const taken = find(unavailable, words)[0]
  if (taken) return answer([], null, taken.why)
  // The quantity first, or stuck to the name: «250 harina», «harina250».
  const rest = typed
    .replace(/(\p{L})(?=\d)/gu, '$1 ')
    .split(/\s+/)
    .filter((w) => !/\d/.test(w) && normalize(w) !== 'de' && !WRITTEN.has(normalize(w)))
    .join(' ')
  const known = /\d/.test(typed) ? find(picks, rest)[0] : undefined
  if (known)
    return answer(
      [],
      null,
      `Escribe primero el insumo y después cuánto lleva: ${example(rest, known.unit)}.`,
    )
  const listed = /\d/.test(typed) ? find(unavailable, rest)[0] : undefined
  return answer([], null, listed?.why ?? null)
}

const wrongUnit = (p: Choice, words: string) =>
  `${p.name} se mide en ${UNIT_WORDS[p.unit]}: escribe ${example(words, p.unit)}.`
