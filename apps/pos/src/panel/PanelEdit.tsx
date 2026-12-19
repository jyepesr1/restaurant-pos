import {
  lenientConfig,
  percentText,
  SUGGESTED_TIP_OPTIONS,
  VARIANCE_THRESHOLD_OPTIONS,
} from '@pos/core'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Brand } from '../floor/Brand'
import { type Editing, EditingProvider, type FrameProps } from '../floor/editing'
import { FloorPlanEditor } from '../floor/FloorPlanEditor'
import { Menu } from '../floor/Menu'
import { Button } from '../ui/Button'
import { pesos } from '../ui/format'
import { Group, Option } from '../ui/Options'
import { useNotify } from '../ui/toasts'
import type { Me, PanelApi } from './api'
import { PanelError } from './api'
import { configOf, panelSource } from './editing'

// «Editar» in the owner's panel (task 1.11b, ADR-021): the menu and its prices, the floor plan of
// the location, the brand and the register's rules, saved in the cloud, which sends them to every
// register PC of the restaurant. The menu and the floor plan are the register's own editors.

type Tab = 'menu' | 'floor_plan' | 'register' | 'brand'

const TABS: { tab: Tab; name: string; needs: readonly string[] }[] = [
  { tab: 'menu', name: 'Carta y precios', needs: ['edit_catalog', 'edit_prices'] },
  { tab: 'floor_plan', name: 'Plano', needs: ['edit_catalog'] },
  { tab: 'register', name: 'Propina y cierre', needs: ['manage_devices'] },
  { tab: 'brand', name: 'Marca', needs: ['manage_users'] },
]

/** The tabs this person can open. */
export const editTabsFor = (permissions: readonly string[]) =>
  TABS.filter((t) => t.needs.some((p) => permissions.includes(p)))

/** Inside the panel the editors go without the register's bar: the panel already has its own. */
function EditorFrame({ actions, children }: FrameProps) {
  return (
    <div>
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
  const [tab, setTab] = useState<Tab | null>(tabs[0]?.tab ?? null)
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
  const editing = useMemo<Editing>(
    () => ({
      source: panelSource(api, {
        restaurantId: me.restaurant.id,
        onBrand: (b) => {
          setBrand(b)
          onBrandChanged?.()
        },
      }),
      permissions,
      lock: null,
      brand,
      Frame: EditorFrame,
    }),
    [api, me.restaurant.id, brand, permissions, onBrandChanged],
  )
  if (tabs.length === 0 || !tab)
    return <p className="p-6 text-muted">Tu rol no puede editar los datos del restaurante.</p>
  return (
    <EditingProvider value={editing}>
      <div className="mx-auto max-w-7xl">
        <p className="px-3 pt-3 text-muted">
          Lo que guardes aquí llega a todos los PC de caja del restaurante en segundos; si alguno
          está sin internet, lo recibe al volver. La carta es una sola para todas las sedes; el
          plano es de esta sede.
        </p>
        {tabs.length > 1 && (
          <Group label="Qué editar" className="flex flex-wrap gap-2 px-3 pt-3">
            {tabs.map((t) => (
              <Option key={t.tab} selected={tab === t.tab} onChoose={() => setTab(t.tab)}>
                {t.name}
              </Option>
            ))}
          </Group>
        )}
        {tab === 'menu' ? (
          <Menu />
        ) : tab === 'floor_plan' ? (
          <FloorPlanEditor />
        ) : tab === 'brand' ? (
          <Brand />
        ) : (
          <RegisterRules api={api} />
        )}
      </div>
    </EditingProvider>
  )
}

/** The suggested tip and from what difference a register close must be explained. */
function RegisterRules({ api }: { api: Pick<PanelApi, 'records' | 'edit'> }) {
  const notify = useNotify()
  const [config, setConfig] = useState<Record<string, unknown> | null>(null)
  const [version, setVersion] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const load = useCallback(
    () =>
      api
        .records()
        .then((r) => {
          setConfig(configOf(r.records))
          setVersion(r.version)
        })
        .catch((e) => setError(e instanceof Error ? e.message : 'No se pudo traer la caja')),
    [api],
  )
  useEffect(() => {
    void load()
  }, [load])
  const save = async (operation: string, data: object, done: string) => {
    setSaving(true)
    setError(null)
    try {
      // With the version it loaded: if someone saved first, it is a conflict (task 1.11b).
      await (version === null ? api.edit(operation, data) : api.edit(operation, data, version))
      notify(done)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar')
      // What the other person saved comes in, to look at before choosing again.
      if (e instanceof PanelError && e.kind === 'conflict') await load()
    }
    setSaving(false)
  }
  if (!config)
    return (
      <div className="flex flex-col items-start gap-3 p-6">
        <p className={error ? 'text-alert-text' : 'text-muted'} role={error ? 'alert' : undefined}>
          {error ?? 'Leyendo la caja…'}
        </p>
        {error && <Button onClick={() => void load()}>Intentar de nuevo</Button>}
      </div>
    )
  // The defaults are the register's (`fullConfig`): what the register PC uses without a value.
  // Read without failing: a key this version does not know does not take the screen down.
  const { suggested_tip: tip, register_variance_threshold: threshold } =
    lenientConfig(config).config
  return (
    <div className="flex max-w-3xl flex-col gap-8 p-3 md:p-5">
      {error && (
        <p role="alert" className="rounded-xl bg-alert-soft p-3 text-alert-text">
          {error}
        </p>
      )}
      <fieldset disabled={saving} className="m-0 flex min-w-0 flex-col gap-8 border-0 p-0">
        <section aria-labelledby="panel-tip" className="flex flex-col gap-3">
          <h2 id="panel-tip" className="text-xl font-bold tracking-tight">
            Propina sugerida
          </h2>
          <p className="text-muted">
            La que sale en la precuenta y aparece marcada al cobrar, sobre la base sin impuestos. Es
            voluntaria: el cajero la quita o la cambia en cada cobro.
          </p>
          <Group label="Propina sugerida" className="flex flex-wrap gap-2">
            {SUGGESTED_TIP_OPTIONS.map((p) => (
              <Option
                key={p}
                selected={tip === p}
                onChoose={() =>
                  void save(
                    'settings.tip',
                    { points: p },
                    p === 0 ? 'Sin propina sugerida' : `Propina sugerida: ${percentText(p)}`,
                  )
                }
              >
                {p === 0 ? 'Sin propina' : percentText(p)}
              </Option>
            ))}
          </Group>
        </section>
        <section aria-labelledby="panel-threshold" className="flex flex-col gap-3">
          <h2 id="panel-threshold" className="text-xl font-bold tracking-tight">
            Cierre de caja
          </h2>
          <p className="text-muted">
            Desde qué diferencia (sobrante o faltante) el cajero debe explicar por qué no cuadra.
          </p>
          <Group label="Justificar desde" className="flex flex-wrap gap-2">
            {VARIANCE_THRESHOLD_OPTIONS.map((v) => (
              <Option
                key={v}
                selected={threshold === v}
                onChoose={() =>
                  void save(
                    'settings.threshold',
                    { pesos: v },
                    v === 0 ? 'Toda diferencia se justifica' : `Se justifica desde ${pesos(v)}`,
                  )
                }
              >
                {v === 0 ? 'Cualquier diferencia' : `Desde ${pesos(v)}`}
              </Option>
            ))}
          </Group>
        </section>
      </fieldset>
    </div>
  )
}
