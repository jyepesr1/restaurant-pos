import { newId } from '@pos/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KitchenConfig, RegisterConfig, Staff } from './engine'
import { hooks, mount, textOf, walk } from './hook-runtime'

// QA of the settings screens in the panel (`settings.local = false`): they must never reach the
// register PC's own actions (test print, drawer, blocking, temporary password, devices), and
// without internet (`lock`) everything that edits is off, the beep included.

vi.mock('react', async () => ({
  ...(await vi.importActual<object>('react')),
  ...hooks,
  useId: () => 'id',
}))
vi.mock('../ui/toasts', () => ({ useNotify: () => Object.assign(vi.fn(), { error: vi.fn() }) }))

const testPrinter = vi.fn()
const testCashDrawer = vi.fn()
const blockStaffMember = vi.fn()
const unblockStaffMember = vi.fn()
vi.mock('./context', () => ({
  floor: { testPrinter, testCashDrawer, blockStaffMember, unblockStaffMember },
  useFloor: () => ({ printers: [], catalog: null, session: null }),
}))

const kitchenConfig = vi.fn()
const registerConfig = vi.fn()
const staff = vi.fn()
const editing = {
  settings: {
    local: false,
    kitchenConfig,
    registerConfig,
    staff,
    onConflict: () => () => {},
  },
  lock: null as string | null,
  permissions: ['manage_users', 'manage_devices', 'edit_catalog', 'close_register_shift'],
  userId: newId(),
  Frame: ({ children, actions }: { children: unknown; actions?: unknown }) => [actions, children],
}
vi.mock('./editing', () => ({ useEditing: () => editing }))

const { KitchenSettings } = await import('./KitchenSettings')
const { RegisterSettings } = await import('./RegisterSettings')
const { StaffScreen } = await import('./Staff').then((m) => ({
  StaffScreen: (m as unknown as Record<string, () => unknown>).Staff,
}))

type El = { type: unknown; props: Record<string, unknown> }
const PRINTER = newId()
const USER = newId()
const ROLE = newId()

const KITCHEN = {
  stations: [{ id: newId(), name: 'Cocina' }],
  printers: [
    {
      id: PRINTER,
      name: 'Cocina',
      connection: 'network',
      address: '192.168.1.50',
      port: 9100,
      width: 80,
      code_page: 'pc850',
      fallback_id: null,
      station_ids: [],
      active: true,
    },
  ],
  statuses: [],
  screens: [],
  timers: { yellow: 10, red: 20 },
  courses_enabled: false,
  quick_notes: [],
  table_lock_by_waiter: false,
  printer_beep_ids: [],
  pre_bill_printer_id: PRINTER,
  pre_bill_header: '',
  print_logo: false,
  cash_drawer_printer_id: PRINTER,
} as unknown as KitchenConfig

const REGISTER = {
  payment_methods: ['cash'],
  custom_methods: [],
  suggested_tip: 1000,
  register_variance_threshold: 5000,
  checkout_order: 'pay_first',
  cardTerminals: [],
} as unknown as RegisterConfig

const STAFF: Staff = {
  roles: [{ id: ROLE, name: 'Mesero', system: false, active: true, permissions: [], people: 1 }],
  people: [
    {
      id: USER,
      name: 'Ana',
      roleId: ROLE,
      active: true,
      user: null,
      email: 'ana@ejemplo.co',
      account: 'linked',
      mustChangePassword: false,
      onlyThisPc: false,
      blocked: null,
    },
  ],
  devices: [],
} as unknown as Staff

const allText = (tree: unknown) => textOf(tree)
const labels = (tree: unknown) =>
  [...walk(tree)]
    .filter((e) => typeof e.props.onClick === 'function')
    .map(
      (e) => textOf(e.props.children).trim() || String(e.props.text ?? e.props['aria-label'] ?? ''),
    )

beforeEach(() => {
  vi.clearAllMocks()
  editing.lock = null
  kitchenConfig.mockResolvedValue(KITCHEN)
  registerConfig.mockResolvedValue(REGISTER)
  staff.mockResolvedValue(STAFF)
})

async function show(Component: () => unknown) {
  const m = mount(Component)
  await m.flush()
  return m
}

describe('in the panel the register PC’s own actions are not offered', () => {
  it('kitchen: no test print, and clicking nothing calls the register', async () => {
    const m = await show(KitchenSettings as () => unknown)
    expect(allText(m.tree)).not.toMatch(/Probar|Imprimir una prueba|Prueba de impresión/i)
    for (const e of walk(m.tree))
      if (typeof e.props.onClick === 'function' && /prueba|probar/i.test(textOf(e.props.children)))
        await m.act(() => (e.props.onClick as () => unknown)())
    expect(testPrinter).not.toHaveBeenCalled()
  })

  it('register: no drawer test', async () => {
    const m = await show(RegisterSettings as () => unknown)
    expect(allText(m.tree)).not.toMatch(/Abrir (el )?caj[oó]n|Probar (el )?caj[oó]n/i)
    expect(labels(m.tree).join('|')).not.toMatch(/caj[oó]n/i)
    expect(testCashDrawer).not.toHaveBeenCalled()
  })

  it('staff: no block, no temporary password, no devices', async () => {
    const m = await show(StaffScreen as () => unknown)
    const text = allText(m.tree)
    expect(text).not.toMatch(/Bloquear|contraseña temporal nueva|Equipos|Dispositivos/i)
    expect(blockStaffMember).not.toHaveBeenCalled()
  })
})

/** Every element with whether an `Editable` (a disabled fieldset) with a lock holds it; element props too. */
function* walkLocked(node: unknown, locked = false): Generator<{ e: El; locked: boolean }> {
  if (Array.isArray(node)) {
    for (const n of node) yield* walkLocked(n, locked)
  } else if (typeof node === 'object' && node !== null && 'props' in node && 'type' in node) {
    const e = node as El
    const here =
      locked ||
      (typeof e.props.lock === 'string' && e.props.lock !== '') ||
      (e.type === 'fieldset' && e.props.disabled === true)
    yield { e, locked: here }
    for (const [k, v] of Object.entries(e.props))
      if (typeof v === 'object' && v !== null && k !== 'lock') yield* walkLocked(v, here)
  }
}

describe('without internet (lock) everything that edits is off', () => {
  const LOCK = 'Sin internet: para editar hace falta conexión'
  const SAFE = /Intentar de nuevo|Cerrar|Volver|Cancelar|Editar|Persona nueva|Ya lo anoté|^$/
  /** Buttons that do something and are neither disabled nor under a locked group. */
  const loose = (tree: unknown) =>
    [...walkLocked(tree)]
      .filter(
        ({ e, locked }) =>
          !locked &&
          typeof e.props.onClick === 'function' &&
          e.props.disabled !== true &&
          !SAFE.test(textOf(e.props.children).trim()),
      )
      .map(
        ({ e }) => textOf(e.props.children).trim() || String(e.props.text ?? e.props.label ?? ''),
      )

  it('kitchen: nothing editable is left enabled, the beep included', async () => {
    editing.lock = LOCK
    const m = await show(KitchenSettings as () => unknown)
    expect(loose(m.tree)).toEqual([])
    const beep = [...walkLocked(m.tree)].find(({ e }) =>
      String(e.props.text ?? '').startsWith('Timbre'),
    )
    expect(beep).toBeDefined()
    expect(beep?.e.props.disabled === true || beep?.locked).toBe(true)
  })

  it('register: nothing editable is left enabled', async () => {
    editing.lock = LOCK
    const m = await show(RegisterSettings as () => unknown)
    expect(loose(m.tree)).toEqual([])
  })

  it('staff: nothing editable is left enabled', async () => {
    editing.lock = LOCK
    const m = await show(StaffScreen as () => unknown)
    expect(loose(m.tree)).toEqual([])
  })
})
