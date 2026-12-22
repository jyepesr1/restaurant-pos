import { describe, expect, it } from 'vitest'
import { type Choice, findChoices } from './quick-line'

// «harina 250» in a recipe (docs/DINERO.md, «Cómo se lee lo que se escribe»): what is typed fast is
// what is saved, and what can be read in two ways is asked.

const of = (name: string, unit: Choice['unit'] = 'g', bought?: [string, number]): Choice => ({
  id: name,
  type: 'ingredient',
  name,
  unit,
  active: true,
  ...(bought ? { purchaseUnit: bought[0], factor: bought[1] } : {}),
})
const PICKS = [
  of('Harina', 'g', ['Kilo', 1_000_000]),
  of('Harina 000', 'g', ['Libra', 500_000]),
  of('Aceite', 'ml', ['Botella 750 ml', 750_000]),
  of('Huevo', 'unit', ['Cubeta de 30', 30_000]),
  of('Vino'),
  of('Vino 750 ml', 'unit'),
]
const read = (text: string, picks = PICKS, unavailable: { name: string; why: string }[] = []) => {
  const r = findChoices(picks, text, unavailable)
  return { ...r, found: r.found.map((f) => `${f.name}: ${f.shown}`) }
}

describe('the name and the quantity', () => {
  it('an exact name wins over one with a typo', () => {
    expect(read('harina 1000')).toEqual({
      found: ['Harina: 1.000 gramos', 'Harina 000: 1.000 gramos'],
      quantity: '1000',
      asks: null,
      problem: null,
    })
    expect(read('harina 000')).toMatchObject({ found: ['Harina 000: gramos'], quantity: '' })
    expect(read('harina 000 30')).toMatchObject({ found: ['Harina 000: 30 gramos'] })
  })

  it('if the text is a name and also a name with its quantity, it asks', () => {
    expect(read('vino 750')).toMatchObject({
      found: ['Vino 750 ml: unidades', 'Vino: 750 gramos', 'Vino 750 ml: 750 unidades'],
      asks: '¿«Vino 750 ml», o Vino con 750 gramos?',
    })
    const both = [of('Aceite'), of('Aceite 1000')]
    expect(read('aceite 1000', both).asks).toBe('¿«Aceite 1000», o Aceite con 1.000 gramos?')
    // The whole name, against the start of another one: the whole name.
    const cola = [of('Coca Cola 350'), of('Coca Cola Zero')]
    expect(read('coca cola 350', cola)).toMatchObject({
      found: ['Coca Cola 350: gramos'],
      asks: null,
    })
  })
})

describe('an exact name among others with the same words', () => {
  const picks = [
    of('Avena en harina', 'g', ['Kilo', 1_000_000]),
    of('Harina', 'g', ['Libra', 500_000]),
  ]

  it('goes first, and its doubts are asked', () => {
    expect(read('harina', picks).found[0]).toBe('Harina: gramos')
    expect(read('harina 250', picks)).toMatchObject({ quantity: '250', asks: null })
    expect(read('harina 250', picks).found[0]).toBe('Harina: 250 gramos')
    expect(read('harina 1.250', picks)).toEqual({
      found: [
        'Harina: 1.250 gramos',
        'Harina: 1,25 libras (625 gramos)',
        'Avena en harina: 1.250 gramos (1,25 kilos)',
      ],
      quantity: '1250',
      asks: '¿1.250 gramos o 1,25 libras?',
      problem: null,
    })
  })

  it('also after more matches than the list shows', () => {
    const many = Array.from({ length: 9 }, (_, i) => of(`Avena en harina ${'abcdefghi'[i]}`))
    expect(read('harina 250', [...many, of('Harina')]).found[0]).toBe('Harina: 250 gramos')
  })
})

describe('the written unit', () => {
  it.each([
    ['harina 250 g', '250'],
    ['harina 250gr', '250'],
    ['harina 2,5 gramos', '2,5'],
    ['harina 1 kg', '1000'],
    ['harina 0,5 kilos', '500'],
    ['harina 1.5 Kilo', '1500'],
    ['aceite 30 ml', '30'],
    ['aceite 1 l', '1000'],
    ['aceite 0,75 litros', '750'],
    ['huevo 2 unidades', '2'],
    ['huevo 1 unidad', '1'],
  ])('«%s» is %s of the recipe’s', (text, quantity) => {
    expect(read(text)).toMatchObject({ quantity, asks: null, problem: null })
  })

  it('reads the amount in words', () => {
    expect(read('huevo 1').found).toEqual(['Huevo: 1 unidad'])
    expect(read('aceite 250').found).toEqual(['Aceite: 250 mililitros'])
  })

  it.each([
    ['harina 1 litro', 'Harina se mide en gramos: escribe «harina 250».'],
    ['harina 2 tazas', 'Harina se mide en gramos: escribe «harina 250».'],
    ['huevo 100 g', 'Huevo se mide en unidades: escribe «huevo 2».'],
    ['harina 1,2,3', 'No se entiende cuánto lleva: escribe «harina 250».'],
    ['aceite 0', 'No se entiende cuánto lleva: escribe «aceite 250».'],
    ['250 g de harina', 'Escribe primero el insumo y después cuánto lleva: «harina 250».'],
    ['harina250', 'Escribe primero el insumo y después cuánto lleva: «harina 250».'],
  ])('«%s»: %s', (text, problem) => {
    expect(read(text)).toEqual({ found: [], quantity: '', asks: null, problem })
  })

  it('offers another one it suits, without choosing it', () => {
    const picks = [of('Leche'), of('Leche de coco', 'ml')]
    expect(read('leche 1 l', picks)).toMatchObject({
      found: ['Leche de coco: 1.000 mililitros'],
      problem: 'Leche se mide en gramos: escribe «leche 250».',
    })
  })
})

describe('«1.250»', () => {
  it('is asked if it is not the same read as it is bought', () => {
    expect(read('harina 000 1.250')).toMatchObject({
      found: ['Harina 000: 1.250 gramos', 'Harina 000: 1,25 libras (625 gramos)'],
      asks: '¿1.250 gramos o 1,25 libras?',
    })
    // 937,5 millilitres; and of eggs, one and a quarter trays.
    expect(read('aceite 1.250').asks).toBe('¿1.250 mililitros o 1,25 botellas de 750 ml?')
    expect(read('huevo 1.250').asks).toBe('¿1.250 unidades o 1,25 cubetas de 30?')
  })

  it('by the kilo both are the same amount: it only shows it', () => {
    expect(read('harina 1.250')).toMatchObject({
      quantity: '1250',
      asks: null,
      found: [
        'Harina: 1.250 gramos (1,25 kilos)',
        'Harina 000: 1.250 gramos',
        'Harina 000: 1,25 libras (625 gramos)',
      ],
    })
  })

  it('of kilos is asked too; with its small unit, or without the dot, there is no doubt', () => {
    expect(read('harina 1.250 kg')).toMatchObject({
      quantity: '1250',
      asks: '¿1,25 kilos o 1.250 kilos?',
    })
    for (const text of ['aceite 1.250 ml', 'aceite 1250', 'aceite 1,25'])
      expect(read(text).asks, text).toBeNull()
  })
})

describe('what exists is never said to be missing', () => {
  const inIt = [{ name: 'Harina', why: 'Harina ya está en la receta.' }]
  const rest = PICKS.filter((p) => p.name !== 'Harina')

  it('already in the recipe: it says so, and another name is not taken for it', () => {
    for (const text of ['harina 250', 'harina', 'harina 1,2,3'])
      expect(read(text, rest, inIt).problem, text).toBe('Harina ya está en la receta.')
    // «Harina 000» is only offered.
    expect(read('harina 250', rest, inIt).found).toEqual(['Harina 000: 250 gramos'])
    expect(read('harina 000 250', rest, inIt)).toMatchObject({ quantity: '250', problem: null })
    for (const text of ['harin 250', '250 harina'])
      expect(read(text, [of('Vino')], inIt).problem, text).toBe('Harina ya está en la receta.')
  })

  it('and what does not exist has nothing to say', () => {
    for (const text of ['trufa', 'trufa 20', '20'])
      expect(read(text)).toEqual({ found: [], quantity: '', asks: null, problem: null })
  })
})
