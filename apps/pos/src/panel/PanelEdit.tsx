import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Brand } from '../floor/Brand'
import { type Editing, EditingProvider, type FrameProps } from '../floor/editing'
import { FloorPlanEditor } from '../floor/FloorPlanEditor'
import { KitchenSettings } from '../floor/KitchenSettings'
import { Menu } from '../floor/Menu'
import { RegisterSettings } from '../floor/RegisterSettings'
import { Staff } from '../floor/Staff'
import { guardBack, guardLeave, leaveThen } from '../ui/route'
import { TabPanel, Tabs } from '../ui/Tabs'
import type { Me, PanelApi } from './api'
import { configOf, panelSources } from './editing'

// «Editar» in the owner's panel (task 1.11b, ADR-021): everything the cloud keeps (owner decision:
// the panel edits everything): the menu and its prices, the floor plan of the location, the kitchen
// and its printers, the register and payments with the card terminals, the staff and roles, and the
// brand. Saved in the cloud, which sends them to every register PC of the restaurant. They are the
// register's own editors, with the same rules (`packages/core/src/records`).

export type EditTab = 'menu' | 'floor_plan' | 'kitchen' | 'register' | 'staff' | 'brand'

const TABS: { tab: EditTab; name: string; needs: readonly string[] }[] = [
  { tab: 'menu', name: 'Carta y precios', needs: ['edit_catalog', 'edit_prices'] },
  { tab: 'floor_plan', name: 'Plano', needs: ['edit_catalog'] },
  { tab: 'kitchen', name: 'Cocina e impresoras', needs: ['manage_devices'] },
  { tab: 'register', name: 'Caja y pagos', needs: ['manage_devices'] },
  { tab: 'staff', name: 'Personal y roles', needs: ['manage_users'] },
  { tab: 'brand', name: 'Marca', needs: ['manage_users'] },
]

const LAST_TAB = 'faro.panel.edit-tab'

/** The tab of «Editar» last open in this browser tab (sessionStorage), if any. */
export function lastTab(): EditTab | null {
  try {
    const last = sessionStorage.getItem(LAST_TAB)
    return TABS.find((t) => t.tab === last)?.tab ?? null
  } catch {
    return null
  }
}

function rememberTab(tab: EditTab) {
  try {
    sessionStorage.setItem(LAST_TAB, tab)
  } catch {
    // Without storage (private mode) it opens on the first tab: nothing is lost.
  }
}

/** The tabs this person can open. */
export const editTabsFor = (permissions: readonly string[]) =>
  TABS.filter((t) => t.needs.some((p) => permissions.includes(p)))

/**
 * Inside the panel the editors go without the register's bar: the panel already has its own. An
 * editor that can lose changes (the floor plan) gives its `guardExit`: the panel's sections, the
 * tabs of «Editar» and the browser's back ask it before leaving (review of 1.11b).
 */
function EditorFrame({ guardExit, actions, children }: FrameProps) {
  const ask = useRef(guardExit)
  ask.current = guardExit
  const guarded = guardExit !== undefined
  useEffect(() => {
    if (!guarded) return
    const question = (proceed: () => void) => (ask.current ? ask.current(proceed) : proceed())
    const stopLeave = guardLeave(question)
    const stopBack = guardBack(question)
    return () => {
      stopLeave()
      stopBack()
    }
  }, [guarded])
  // On a phone the editors use the whole width (the panel's own margin and theirs were too much
  // for the floor plan on 320 px, review of 1.11b).
  return (
    <div className="-mx-4 md:mx-0">
      {actions && <div className="flex justify-end px-3 pt-3">{actions}</div>}
      {children}
    </div>
  )
}

export function PanelEdit({
  api,
  me,
  onBrandChanged,
}: {
  api: Pick<PanelApi, 'records' | 'edit' | 'uploadPhoto'>
  me: Me
  /** The brand changed: the panel reads who it is again (and paints the new one). */
  onBrandChanged?: () => void
}) {
  const permissions = me.user.permissions
  const tabs = editTabsFor(permissions)
  // It opens where it was left (review of 1.11b): adding a second table is Editar → shape → Guardar.
  const [chosen, setTab] = useState<EditTab | null>(lastTab)
  // Checked on every render, not only at the start: if the session loses a permission (the panel
  // reads it again), its editor leaves at once with what it had loaded.
  const tab = tabs.find((t) => t.tab === chosen)?.tab ?? tabs[0]?.tab ?? null
  useEffect(() => {
    if (tab) rememberTab(tab)
  }, [tab])
  const idTabs = useId()
  // The brand saved, not the one of the session: the cloud's record is what the PCs take.
  const [brand, setBrand] = useState(me.restaurant.brand ?? 'faro')
  useEffect(() => {
    let live = true
    api
      .records()
      .then((r) => {
        const saved = configOf(r.records).brand
        if (live && typeof saved === 'string') setBrand(saved)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [api])
  const sources = useMemo(
    () =>
      panelSources(api, {
        restaurantId: me.restaurant.id,
        onBrand: (b) => {
          setBrand(b)
          onBrandChanged?.()
        },
      }),
    [api, me.restaurant.id, onBrandChanged],
  )
  const editing = useMemo<Editing>(
    () => ({
      source: sources.source,
      settings: sources.settings,
      permissions,
      userId: me.user.id,
      lock: null,
      brand,
      Frame: EditorFrame,
    }),
    [sources, me.user.id, brand, permissions],
  )
  if (tabs.length === 0 || !tab)
    return <p className="p-6 text-muted">Tu rol no puede editar los datos del restaurante.</p>
  // The floor plan with unsaved changes asks first (its own «Tienes cambios sin guardar»).
  const choose = (next: EditTab) => next !== tab && leaveThen(() => setTab(next))
  const editor = <EditorOf tab={tab} />
  return (
    <EditingProvider value={editing}>
      {/* Another person or restaurant: nothing of what the editors loaded stays. */}
      <div key={`${me.restaurant.id}:${me.user.id}`} className="mx-auto max-w-7xl">
        <p className="px-3 pt-3 text-muted">
          Lo que guardes aquí llega a todos los PC de caja del restaurante en segundos; si alguno
          está sin internet, lo recibe al volver. La carta y el personal son los mismos en todas las
          sedes; el plano, las impresoras y los datáfonos son de esta sede.
        </p>
        {tabs.length > 1 && (
          <Tabs
            label="Qué editar"
            idBase={idTabs}
            selected={tab}
            onSelect={choose}
            className="flex flex-wrap gap-2 px-3 pt-3"
            tabs={tabs.map((t) => ({ key: t.tab, name: t.name }))}
          />
        )}
        {tabs.length > 1 ? (
          <TabPanel idBase={idTabs} selected={tab}>
            {editor}
          </TabPanel>
        ) : (
          editor
        )}
      </div>
    </EditingProvider>
  )
}

/** The register's editor of that tab. */
function EditorOf({ tab }: { tab: EditTab }) {
  return (
    <>
      {tab === 'menu' ? (
        <Menu />
      ) : tab === 'floor_plan' ? (
        <FloorPlanEditor />
      ) : tab === 'kitchen' ? (
        <KitchenSettings />
      ) : tab === 'register' ? (
        <RegisterSettings />
      ) : tab === 'staff' ? (
        <Staff />
      ) : (
        <Brand />
      )}
    </>
  )
}
