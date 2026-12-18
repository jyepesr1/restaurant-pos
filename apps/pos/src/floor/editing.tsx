import { createContext, type ReactNode, useContext } from 'react'
import { floor, useFloor } from './context'
import { useEditLock } from './EditLock'
import type { CatalogChange, EditableCatalog } from './engine'
import { FloorFrame } from './FloorFrame'

// Where the menu, floor plan and brand editors read and save (task 1.11b, ADR-021). On the register
// they go through its hub (which forwards to the cloud); in the owner's panel the same screens go
// straight to the cloud. One set of screens, two sources.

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

export interface Editing {
  source: EditingSource
  permissions: readonly string[]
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

export function useEditing(): Editing {
  const given = useContext(Given)
  const { session, catalog } = useFloor()
  const lock = useEditLock()
  return (
    given ?? {
      source: FLOOR_SOURCE,
      permissions: session?.permissions ?? [],
      lock,
      brand: catalog?.restaurant.brand ?? 'faro',
      Frame: FloorFrame,
    }
  )
}
