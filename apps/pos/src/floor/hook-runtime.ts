// A tiny stand-in for React's hooks, for tests of components with state and effects where there is
// no DOM: `useState`, `useEffect`, `useRef`, `useCallback` and `useMemo` keep their values between
// renders, effects run after each render when their dependencies changed, and a state change
// renders again by itself. The result of a render is the element tree (nothing is mounted), which
// the test reads for text and calls `onClick` on. Tests only.

type Slot = { value?: unknown; deps?: readonly unknown[]; cleanup?: () => void }
type Effect = { slot: Slot; run: () => unknown }

let current: Runtime | null = null

class Runtime {
  slots: Slot[] = []
  index = 0
  effects: Effect[] = []
  dirty = false
  readonly component: () => unknown
  constructor(component: () => unknown) {
    this.component = component
  }

  render(): unknown {
    const previous = current
    current = this
    this.index = 0
    this.effects = []
    let tree: unknown
    try {
      tree = this.component()
    } finally {
      current = previous
    }
    for (const e of this.effects) {
      e.slot.cleanup?.()
      const cleanup = e.run()
      e.slot.cleanup = typeof cleanup === 'function' ? (cleanup as () => void) : undefined
    }
    return tree
  }
}

function slot(): { s: Slot; first: boolean } {
  if (!current) throw new Error('A hook was called outside a render')
  const first = current.slots.length <= current.index
  if (first) current.slots.push({})
  return { s: current.slots[current.index++] as Slot, first }
}

const changed = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
  !a || !b || a.length !== b.length || a.some((x, i) => !Object.is(x, b[i]))

export const hooks = {
  useState<T>(init: T | (() => T)) {
    const runtime = current as Runtime
    const { s, first } = slot()
    if (first) s.value = typeof init === 'function' ? (init as () => T)() : init
    const set = (next: T | ((previous: T) => T)) => {
      const value = typeof next === 'function' ? (next as (p: T) => T)(s.value as T) : next
      if (!Object.is(value, s.value)) {
        s.value = value
        runtime.dirty = true
      }
    }
    return [s.value as T, set] as const
  },
  useRef<T>(init: T) {
    const { s, first } = slot()
    if (first) s.value = { current: init }
    return s.value as { current: T }
  },
  useEffect(run: () => unknown, deps?: readonly unknown[]) {
    const { s } = slot()
    if (changed(s.deps, deps)) {
      s.deps = deps
      ;(current as Runtime).effects.push({ slot: s, run })
    }
  },
  useCallback<T>(fn: T, deps: readonly unknown[]): T {
    const { s } = slot()
    if (changed(s.deps, deps)) {
      s.deps = deps
      s.value = fn
    }
    return s.value as T
  },
  useMemo<T>(fn: () => T, deps: readonly unknown[]): T {
    const { s } = slot()
    if (changed(s.deps, deps)) {
      s.deps = deps
      s.value = fn()
    }
    return s.value as T
  },
}

/** Renders until nothing changes (state set inside effects included); returns the last tree. */
export function mount(component: () => unknown) {
  const runtime = new Runtime(component)
  let tree: unknown
  const settle = () => {
    for (let i = 0; i < 50; i++) {
      runtime.dirty = false
      tree = runtime.render()
      if (!runtime.dirty) return
    }
    throw new Error('The component keeps changing its state: it never settles')
  }
  settle()
  return {
    get tree() {
      return tree
    },
    /** Runs something (a click handler) and renders again. */
    async act(fn: () => unknown) {
      await fn()
      settle()
    },
    /** Lets promises finish (the catalog loading) and renders again. */
    async flush() {
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
      settle()
    },
    unmount() {
      for (const s of runtime.slots) s.cleanup?.()
    },
  }
}

type Element = { type: unknown; props: { children?: unknown; [k: string]: unknown } }
const isElement = (x: unknown): x is Element =>
  typeof x === 'object' && x !== null && 'props' in x && 'type' in x

/** Every element of a tree, depth first. Components are not called: only what was written. */
export function* walk(node: unknown): Generator<Element> {
  if (Array.isArray(node)) for (const n of node) yield* walk(n)
  else if (isElement(node)) {
    yield node
    yield* walk(node.props.children)
  }
}

/** The text of a tree, as a reader would see it. */
export function textOf(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return isElement(node) ? textOf(node.props.children) : ''
}

/** The element (a button) whose own text is exactly `label`. */
export function byText(tree: unknown, label: string): Element | undefined {
  return [...walk(tree)].find((e) => textOf(e.props.children).trim() === label)
}
