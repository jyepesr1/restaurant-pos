import type { PaymentMethod, PrintLogo } from '@pos/core'
import { createContext, type ReactNode, useContext } from 'react'
import { floor, useFloor } from './context'
import { useEditLock } from './EditLock'
import type {
  CardTerminal,
  CatalogChange,
  CustomMethod,
  EditableCatalog,
  KitchenConfig,
  KitchenPrinter,
  RegisterConfig,
  Staff,
} from './engine'
import { FloorFrame } from './FloorFrame'

// Where the editors read and save (task 1.11b, ADR-021): the menu, the floor plan, the brand, the
// kitchen and printers, the register and payments, and the staff and roles. On the register they go
// through its hub (which forwards to the cloud); in the owner's panel the same screens go straight
// to the cloud. One set of screens, two sources.

export interface FrameProps {
  title: string
  back?: string
  /** Leaving the screen goes through here (e.g. to warn about unsaved changes). */
  guardExit?: (action: () => void) => void
  actions?: ReactNode
  children: ReactNode
}

export interface EditingSource {
  catalogForEditing(): Promise<EditableCatalog>
  /** Saves the changes, all or none; returns the new version. */
  editCatalog(changes: CatalogChange[]): Promise<number>
  /** Uploads (or removes, with `null`) a product's photo; returns where to show it. */
  uploadPhoto(productId: string, image: string | null): Promise<string | null>
  /** Where a saved photo (its file name) is shown. */
  photoSrc(name: string): string
  changeBrand(brand: string): Promise<void>
}

/** A person as «Personal y roles» saves them (`staff.person`). */
export interface StaffMemberSave {
  id?: string
  /** The id a new person gets, chosen when the form opens: saving twice gives one person. */
  new_id?: string
  name: string
  role_id: string
  active?: boolean
  access?:
    | { type: 'pin' }
    | { type: 'email'; email: string; password?: string }
    | { type: 'password'; user: string; password?: string }
  regenerate_pin?: boolean
}

/**
 * The settings editors' reads and saves: «Cocina e impresoras», «Caja y pagos» and «Personal y
 * roles». Each read arms the version the next save is checked against («Esto cambió, revisa antes
 * de guardar»), as with the menu.
 */
export interface SettingsSource {
  /**
   * On the register PC itself: what only it has is offered too (printer states and test pages, the
   * printers installed in Windows, kitchen screens, devices, blocking someone, a temporary password
   * and the cash drawer test). The panel edits only what the cloud keeps.
   */
  local: boolean
  kitchenConfig(): Promise<KitchenConfig>
  registerConfig(): Promise<RegisterConfig>
  savePrinter(printer: KitchenPrinter): Promise<string>
  printerBeep(printerId: string, enabled: boolean): Promise<void>
  quickNotes(notes: string[]): Promise<void>
  tableLock(enabled: boolean): Promise<void>
  coursesEnabled(enabled: boolean): Promise<void>
  kitchenTimers(yellow: number, red: number): Promise<void>
  savePaymentMethods(methods: PaymentMethod[]): Promise<void>
  saveCheckoutOrder(order: string[]): Promise<void>
  saveCardTerminal(cardTerminal: CardTerminal): Promise<RegisterConfig['cardTerminals']>
  saveCustomMethod(method: CustomMethod): Promise<CustomMethod[]>
  varianceThreshold(pesos: number): Promise<void>
  suggestedTip(points: number): Promise<void>
  preBillPrinter(printerId: string | null): Promise<void>
  preBillHeader(header: 'name' | 'logo', logo: PrintLogo | null): Promise<void>
  cashDrawerPrinter(printerId: string | null): Promise<void>
  staff(): Promise<Staff>
  saveRole(role: {
    id?: string
    name: string
    permissions: string[]
    /** The permissions this screen shows: the role keeps any other it has. */
    known?: readonly string[]
    active?: boolean
  }): Promise<string>
  saveStaffMember(
    person: StaffMemberSave,
  ): Promise<{ id: string; pin: string | null; repeated?: boolean }>
  /** Someone else saved first: the screen on view reads again. Returns how to stop listening. */
  onConflict(listener: () => void): () => void
}

export interface Editing {
  source: EditingSource
  settings: SettingsSource
  permissions: readonly string[]
  /** Who is editing (their user id), to warn before they take away their own access. */
  userId: string | null
  /** Why it cannot save now (no internet on a register PC of the cloud), or `null`. */
  lock: string | null
  brand: string
  Frame: (props: FrameProps) => ReactNode
}

const Given = createContext<Editing | null>(null)

/** The panel gives its own source; without one, the editors use the register's hub. */
export const EditingProvider = Given.Provider

const FLOOR_SOURCE: EditingSource = {
  catalogForEditing: () => floor.catalogForEditing(),
  editCatalog: (changes) => floor.editCatalog(changes),
  uploadPhoto: (productId, image) => floor.uploadPhoto(productId, image),
  photoSrc: (name) => `/photos/${name}`,
  changeBrand: (brand) => floor.changeBrand(brand),
}

export const FLOOR_SETTINGS: SettingsSource = {
  local: true,
  kitchenConfig: () => floor.kitchenConfig(),
  registerConfig: () => floor.registerConfig(),
  savePrinter: (p) => floor.savePrinter(p),
  printerBeep: (id, on) => floor.printerBeep(id, on),
  quickNotes: (notes) => floor.quickNotes(notes),
  tableLock: (on) => floor.tableLock(on),
  coursesEnabled: (on) => floor.coursesEnabled(on),
  kitchenTimers: (yellow, red) => floor.kitchenTimers(yellow, red),
  savePaymentMethods: (methods) => floor.savePaymentMethods(methods),
  saveCheckoutOrder: (order) => floor.saveCheckoutOrder(order),
  saveCardTerminal: (d) => floor.saveCardTerminal(d),
  saveCustomMethod: (m) => floor.saveCustomMethod(m),
  varianceThreshold: (v) => floor.varianceThreshold(v),
  suggestedTip: (points) => floor.suggestedTip(points),
  preBillPrinter: (id) => floor.preBillPrinter(id),
  preBillHeader: (header, logo) => floor.preBillHeader(header, logo),
  cashDrawerPrinter: (id) => floor.cashDrawerPrinter(id),
  staff: () => floor.staff(),
  saveRole: (role) => floor.saveRole(role),
  saveStaffMember: (person) => floor.saveStaffMember(person),
  onConflict: (listener) => floor.onConflict(listener),
}

export function useEditing(): Editing {
  const given = useContext(Given)
  const { session, catalog } = useFloor()
  const lock = useEditLock()
  return (
    given ?? {
      source: FLOOR_SOURCE,
      settings: FLOOR_SETTINGS,
      permissions: session?.permissions ?? [],
      userId: session?.user.id ?? null,
      lock,
      brand: catalog?.restaurant.brand ?? 'faro',
      Frame: FloorFrame,
    }
  )
}
