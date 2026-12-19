import { useCallback, useEffect, useState } from 'react'
import { Button } from '../ui/Button'
import { Icon } from '../ui/icons'
import { Label } from '../ui/Label'
import { Group, Option } from '../ui/Options'
import { navigate } from '../ui/route'
import { SidePanel } from '../ui/SidePanel'
import { useNotify } from '../ui/toasts'
import { floor, useFloor } from './context'
import { Editable, LockNotice } from './EditLock'
import { useEditing } from './editing'
import type { KitchenConfig, KitchenPrinter, WindowsPrinters } from './engine'
import { fieldClass } from './SignIn'
import { Confirm } from './Staff'

// «Cocina e impresoras» (ADR-015): how each station receives its tickets (printer, screen or
// both), the printers with their test page, the kitchen screens, turning this device into one,
// and the amber and red minutes. For whoever manages the devices. The owner's panel shows the same
// screen (task 1.11b) without what only the register PC has: printer states and tests, Windows'
// printers and the kitchen screens.

const CODE_PAGE_OPTIONS: { value: KitchenPrinter['code_page']; name: string; detail: string }[] = [
  {
    value: 'pc850',
    name: 'Con tildes (recomendada)',
    detail: 'La de casi todas: Jaltech, Epson, Xprinter',
  },
  {
    value: 'wpc1252',
    name: 'Con tildes de Windows',
    detail: 'Si con la recomendada salen símbolos raros',
  },
  { value: 'no_accents', name: 'Sin tildes', detail: 'Si ninguna imprime bien la ñ' },
]

const NEW_PRINTER: KitchenPrinter = {
  name: '',
  connection: 'network',
  address: '',
  port: 9100,
  width: 80,
  code_page: 'pc850',
  fallback_id: null,
  station_ids: [],
  active: true,
}

const message = (e: unknown) => (e instanceof Error ? e.message : 'Algo falló. Intenta de nuevo.')

export function KitchenSettings() {
  const notify = useNotify()
  const { printers: live } = useFloor()
  const { settings, lock, Frame } = useEditing()
  const [config, setConfig] = useState<KitchenConfig | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<KitchenPrinter | null>(null)
  // The printers' states are the register PC's: the panel does not know them.
  const statuses = settings.local ? live : []

  const load = useCallback(() => {
    settings
      .kitchenConfig()
      .then((c) => {
        setConfig(c)
        setError(null)
      })
      .catch((e) => setError(message(e)))
  }, [settings])
  useEffect(load, [load])
  // Someone saved first: what they saved comes in, to look at before saving again (task 1.11b).
  useEffect(() => settings.onConflict(load), [settings, load])

  if (error && !config)
    return (
      <Frame title="Cocina e impresoras">
        <div className="mx-auto flex max-w-3xl flex-col items-start gap-3 p-6">
          <p className="text-alert-text" role="alert">
            {error}
          </p>
          <Button onClick={load}>Intentar de nuevo</Button>
        </div>
      </Frame>
    )
  if (!config)
    return (
      <Frame title="Cocina e impresoras">
        <p className="p-6 text-muted">Leyendo la configuración de la caja…</p>
      </Frame>
    )

  const stateOf = (id: string) =>
    statuses.find((e) => e.id === id) ?? config.statuses.find((e) => e.id === id)
  const activePrinters = config.printers.filter((i) => i.active)
  const stationName = (id: string) => config.stations.find((e) => e.id === id)?.name ?? 'Estación'

  const attempt = async (id: string, name: string) => {
    try {
      await floor.testPrinter(id)
      notify(`Prueba enviada a ${name}: revisa que salga el papel`)
    } catch (e) {
      notify(message(e))
    }
  }

  return (
    <Frame
      title="Cocina e impresoras"
      actions={
        <Button
          variant="main"
          icon="more"
          disabled={lock !== null}
          onClick={() => setEditing({ ...NEW_PRINTER })}
        >
          Agregar impresora
        </Button>
      }
    >
      <div className="mx-auto flex max-w-4xl flex-col gap-8 p-4 md:p-6">
        {lock && (
          <div className="-mb-4">
            <LockNotice lock={lock} />
          </div>
        )}
        <section aria-labelledby="title-stations" className="flex flex-col gap-3">
          <h2 id="title-stations" className="text-xl font-bold tracking-tight">
            Cómo recibe cada estación
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {config.stations.map((e) => {
              const stationPrinters = activePrinters.filter((i) => i.station_ids.includes(e.id))
              const stationScreens = config.screens.filter((p) => p.station_ids.includes(e.id))
              const nothing = stationPrinters.length === 0 && stationScreens.length === 0
              // The panel does not see the kitchen screens: without a printer it only says so.
              const noPrinter = !settings.local && stationPrinters.length === 0
              return (
                <li
                  key={e.id}
                  className="flex flex-col gap-2 rounded-2xl border border-divider bg-surface p-4"
                >
                  <span className="text-lg font-semibold">{e.name}</span>
                  {stationPrinters.map((i) => (
                    <span key={i.id} className="flex items-center gap-2">
                      <Icon name="printer" className="size-5" />
                      {i.name}
                    </span>
                  ))}
                  {stationScreens.map((p) => (
                    <span key={p.device_id} className="flex items-center gap-2">
                      <Icon name="floorPlan" className="size-5" />
                      {p.name}
                    </span>
                  ))}
                  {noPrinter ? (
                    <Label tone="progress" icon="warning">
                      Sin impresora. Si tampoco tiene pantalla de cocina (se ve en la caja), no le
                      llega nada
                    </Label>
                  ) : (
                    nothing && (
                      <Label tone="progress" icon="warning">
                        No le llega nada: ponle una impresora o una pantalla
                      </Label>
                    )
                  )}
                </li>
              )
            })}
          </ul>
          <p className="text-sm text-muted">
            Sin pantalla, el mesero marca «Entregado» al llevar el plato y la caja ve lo pendiente
            en «Pedidos en cocina».
          </p>
        </section>

        <section aria-labelledby="title-printers" className="flex flex-col gap-3">
          <h2 id="title-printers" className="text-xl font-bold tracking-tight">
            Impresoras de comandas
          </h2>
          {config.printers.length === 0 && (
            <div className="rounded-2xl border border-dashed border-border p-6 text-center">
              <p className="text-muted">
                Todavía no hay impresoras. Agrega la de cocina y la de barra (por cable de red) y la
                de la caja (por cable de red o USB).
              </p>
              <Button
                variant="main"
                icon="more"
                className="mt-3"
                disabled={lock !== null}
                onClick={() => setEditing({ ...NEW_PRINTER })}
              >
                Agregar impresora
              </Button>
            </div>
          )}
          <ul className="flex flex-col gap-3">
            {config.printers.map((i) => {
              const status = stateOf(i.id)
              return (
                <li
                  key={i.id}
                  // Archived without fading the text (it would fall under AA contrast): a dashed border.
                  className={`flex flex-wrap items-center gap-3 rounded-2xl border p-4 ${i.active ? 'border-divider bg-surface' : 'border-dashed border-border bg-surface-2'}`}
                >
                  <Icon name="printer" className="size-6" />
                  <div className="flex min-w-48 flex-1 flex-col items-start gap-1">
                    <span className="text-lg font-semibold">{i.name}</span>
                    <span className="figures text-sm text-muted">
                      {i.connection === 'network'
                        ? `${i.address}:${i.port ?? 9100} · ${i.width} mm`
                        : `USB · ${i.address} · ${i.width} mm`}
                      {i.station_ids.length > 0 &&
                        ` · ${i.station_ids.map(stationName).join(', ')}`}
                    </span>
                    {!i.active ? (
                      <Label tone="neutral" icon="close">
                        Archivada
                      </Label>
                    ) : !settings.local ? null : status?.status === 'failed' ? (
                      <span className="text-sm font-semibold text-alert-text">
                        <Icon name="warning" className="mr-1 inline size-4" />
                        {status.error}
                        {status.pendingList > 0 && ` (${status.pendingList} esperando)`}
                      </span>
                    ) : (
                      // Green is «lista»; printing is in progress (amber), never the same color.
                      <Label
                        tone={status?.pendingList ? 'progress' : 'free'}
                        icon={status?.pendingList ? 'clock' : 'check'}
                      >
                        {status?.pendingList ? `Imprimiendo (${status.pendingList})` : 'Lista'}
                      </Label>
                    )}
                  </div>
                  {i.active && settings.local && (
                    <Button icon="printer" onClick={() => attempt(i.id, i.name)}>
                      Imprimir prueba
                    </Button>
                  )}
                  {i.active && config.printer_beep_ids !== undefined && (
                    <Switch
                      on={config.printer_beep_ids.includes(i.id)}
                      // Saved in the cloud like the other settings: offline it waits (task 1.11b).
                      disabled={lock !== null}
                      text={`Timbre al llegar una comanda: ${config.printer_beep_ids.includes(i.id) ? 'sí' : 'no'}`}
                      onToggle={async () => {
                        const on = !config.printer_beep_ids?.includes(i.id)
                        try {
                          await settings.printerBeep(i.id, on)
                          notify(
                            on ? `${i.name} suena al llegar una comanda` : `${i.name} ya no suena`,
                          )
                          load()
                        } catch (e) {
                          notify(message(e))
                        }
                      }}
                    />
                  )}
                  <Button variant="ghost" icon="pencil" onClick={() => setEditing({ ...i })}>
                    Editar
                  </Button>
                </li>
              )
            })}
          </ul>
        </section>

        {settings.local ? (
          <Screens config={config} onChange={load} />
        ) : (
          <p className="text-sm text-muted">
            Las pantallas de cocina se configuran desde la caja del local, en «Cocina e impresoras».
          </p>
        )}
        <Editable lock={lock} className="flex flex-col gap-8">
          <Timers config={config} onChange={load} />
          <Courses config={config} onChange={load} />
          {config.quick_notes !== undefined && (
            <QuickNotes notes={config.quick_notes} onChange={load} />
          )}
          {config.table_lock_by_waiter !== undefined && (
            <TableLock active={config.table_lock_by_waiter} onChange={load} />
          )}
        </Editable>
      </div>

      {editing && (
        <EditPrinter
          initial={editing}
          config={config}
          onClose={() => setEditing(null)}
          onSave={() => {
            setEditing(null)
            load()
          }}
        />
      )}
    </Frame>
  )
}

function Stations({
  config,
  selectedIds,
  onChange,
}: {
  config: KitchenConfig
  selectedIds: string[]
  onChange: (ids: string[]) => void
}) {
  return (
    <Group label="Estaciones" className="flex flex-wrap gap-2">
      {config.stations.map((e) => (
        <Option
          key={e.id}
          selected={selectedIds.includes(e.id)}
          onChoose={() =>
            onChange(
              selectedIds.includes(e.id)
                ? selectedIds.filter((x) => x !== e.id)
                : [...selectedIds, e.id],
            )
          }
        >
          {e.name}
        </Option>
      ))}
    </Group>
  )
}

function EditPrinter({
  initial,
  config,
  onClose,
  onSave,
}: {
  initial: KitchenPrinter
  config: KitchenConfig
  onClose: () => void
  onSave: () => void
}) {
  const notify = useNotify()
  const [b, setB] = useState(initial)
  const [error, setError] = useState<string | null>(null)
  const [taken, setTaken] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const patch = (partial: Partial<KitchenPrinter>) => setB((x) => ({ ...x, ...partial }))
  const others = config.printers.filter((i) => i.active && i.id !== b.id)
  const { settings, lock } = useEditing()

  const save = async (changes: Partial<KitchenPrinter> = {}) => {
    const data = { ...b, ...changes }
    if (!data.name.trim()) return setError('Ponle un nombre, por ejemplo «Cocina»')
    if (data.connection === 'network' && !data.address.trim())
      return setError('Escribe la IP de la impresora (sale en su hoja de configuración)')
    if (data.connection === 'usb' && !data.address.trim())
      return setError('Elige la impresora de Windows a la que está conectada por USB')
    setTaken(true)
    try {
      await settings.savePrinter({
        ...data,
        name: data.name.trim(),
        address: data.address.trim(),
        port: data.connection === 'usb' ? null : data.port,
      })
      notify(data.active ? `Guardaste ${data.name.trim()}` : `Archivaste ${data.name.trim()}`)
      onSave()
    } catch (e) {
      setError(message(e))
      setTaken(false)
    }
  }

  return (
    <SidePanel
      opened
      title={initial.id ? `Editar ${initial.name}` : 'Impresora nueva'}
      onClose={onClose}
      locked={lock && <LockNotice lock={lock} />}
      footer={
        <div className="flex flex-col gap-2">
          {error && (
            <p role="alert" className="text-alert-text">
              {error}
            </p>
          )}
          {archiving ? (
            <Confirm
              question={
                b.fallback_id
                  ? `¿Archivar ${b.name}? Lo que esté esperando sale por la de respaldo. No se borra: se puede volver a usar.`
                  : `¿Archivar ${b.name}? No tiene respaldo: lo que esté esperando no saldrá y la caja lo verá en «Pedidos en cocina» para descartarlo o reimprimirlo. No se borra: se puede volver a usar.`
              }
              yes="Archivar"
              taken={taken}
              onConfirm={() => save({ active: false })}
              onCancel={() => setArchiving(false)}
            />
          ) : (
            <div className="flex gap-2">
              <Button
                variant="main"
                large
                className="flex-1"
                disabled={taken}
                onClick={() => save()}
              >
                Guardar
              </Button>
              {initial.id && initial.active && (
                <Button variant="ghost" onClick={() => setArchiving(true)}>
                  Archivar
                </Button>
              )}
              {initial.id && !initial.active && (
                <Button disabled={taken} onClick={() => save({ active: true })}>
                  Volver a usar
                </Button>
              )}
            </div>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-5">
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Nombre</span>
          <input
            className={fieldClass}
            value={b.name}
            maxLength={60}
            placeholder="Cocina"
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>

        <div className="flex flex-col gap-2">
          <span className="font-semibold">Qué imprime</span>
          <Stations
            config={config}
            selectedIds={b.station_ids}
            onChange={(ids) => patch({ station_ids: ids })}
          />
          {b.station_ids.length === 0 && (
            <span className="text-sm text-muted">
              Sin cocina ni barra: solo imprime cuando otra impresora no responde.
            </span>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <span className="font-semibold">Conexión</span>
          <Group label="Conexión" className="flex flex-wrap gap-2">
            <Option
              selected={b.connection === 'network'}
              onChoose={() =>
                b.connection !== 'network' &&
                patch({
                  connection: 'network',
                  address: initial.connection === 'network' ? initial.address : '',
                  port: initial.port ?? 9100,
                })
              }
            >
              Cable de red
            </Option>
            <Option
              selected={b.connection === 'usb'}
              onChoose={() =>
                b.connection !== 'usb' &&
                patch({
                  connection: 'usb',
                  address: initial.connection === 'usb' ? initial.address : '',
                  port: null,
                })
              }
            >
              USB
            </Option>
          </Group>
          <span className="text-sm text-muted">
            {b.connection === 'network'
              ? 'Conectada con su cable de red al router del local.'
              : 'Conectada con su cable USB al PC de la caja y ya instalada en Windows.'}
          </span>
        </div>

        {b.connection === 'network' ? (
          <>
            <div className="flex gap-3">
              <label className="flex flex-1 flex-col gap-1">
                <span className="font-semibold">Dirección de red (IP)</span>
                <input
                  className={`${fieldClass} figures`}
                  value={b.address}
                  inputMode="decimal"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder="192.168.1.50"
                  onChange={(e) => patch({ address: e.target.value })}
                />
              </label>
              <label className="flex w-28 flex-col gap-1">
                <span className="font-semibold">Puerto</span>
                <input
                  className={`${fieldClass} figures`}
                  value={b.port ?? ''}
                  inputMode="numeric"
                  onChange={(e) => {
                    const n = Number(e.target.value.replace(/\D/g, ''))
                    patch({ port: n > 0 ? Math.min(n, 65535) : null })
                  }}
                />
              </label>
            </div>
            <p className="-mt-3 text-sm text-muted">
              La IP sale al imprimir la hoja de configuración: con la impresora apagada, mantén
              presionado el botón de avance de papel y préndela.
            </p>
          </>
        ) : (
          <WindowsPrinterChoice
            name={b.address}
            local={settings.local}
            onChange={(address) => patch({ address })}
          />
        )}

        <div className="flex flex-col gap-2">
          <span className="font-semibold">Ancho del papel</span>
          <Group label="Ancho del papel" className="flex flex-wrap gap-2">
            {([80, 58] as const).map((a) => (
              <Option key={a} selected={b.width === a} onChoose={() => patch({ width: a })}>
                {`${a} mm`}
              </Option>
            ))}
          </Group>
        </div>

        <div className="flex flex-col gap-2">
          <span className="font-semibold">Tildes y eñes</span>
          <Group label="Tabla de caracteres" className="flex flex-col gap-2">
            {CODE_PAGE_OPTIONS.map((p) => (
              <Option
                key={p.value}
                shape="card"
                detail={p.detail}
                selected={b.code_page === p.value}
                onChoose={() => patch({ code_page: p.value })}
              >
                {p.name}
              </Option>
            ))}
          </Group>
          <span className="text-sm text-muted">
            Guarda y toca «Imprimir prueba»: si la ñ y las tildes salen bien, queda así.
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <span className="font-semibold">Si no responde, imprimir en</span>
          <Group label="Impresora de respaldo" className="flex flex-wrap gap-2">
            <Option selected={b.fallback_id === null} onChoose={() => patch({ fallback_id: null })}>
              Ninguna
            </Option>
            {others.map((i) => (
              <Option
                key={i.id}
                selected={b.fallback_id === i.id}
                onChoose={() => patch({ fallback_id: i.id })}
              >
                {i.name}
              </Option>
            ))}
          </Group>
          <span className="text-sm text-muted">
            Tras 3 intentos fallidos, sus comandas salen por la de respaldo y todos ven la alerta.
          </span>
        </div>
      </div>
    </SidePanel>
  )
}

/**
 * The USB printer, by its name in Windows: chosen from the ones installed on the register PC with
 * one tap. If the hub is not on Windows (or Windows does not answer), the name is typed as it
 * appears there.
 */
function WindowsPrinterChoice({
  name,
  local,
  onChange,
}: {
  name: string
  /** On the register PC; from the panel Windows cannot be asked: the name is typed. */
  local: boolean
  onChange: (name: string) => void
}) {
  // `failed`: the hub did not answer (network, session); not the same as a hub without Windows.
  const [found, setFound] = useState<(WindowsPrinters & { failed?: boolean }) | null>(
    local ? null : { available: false, printers: [] },
  )
  const [search, setSearch] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `search` asks Windows again.
  useEffect(() => {
    if (!local) return
    let current = true
    setFound(null)
    floor
      .windowsPrinters()
      .then((r) => current && setFound(r))
      .catch(() => current && setFound({ available: false, printers: [], failed: true }))
    return () => {
      current = false
    }
  }, [search, local])
  const again = (
    <Button variant="secondary" className="self-start" onClick={() => setSearch((n) => n + 1)}>
      Buscar de nuevo
    </Button>
  )

  if (!found)
    return (
      <p className="text-muted" role="status">
        Buscando las impresoras instaladas en Windows…
      </p>
    )
  const listed = found.printers.some((p) => p.name === name)
  if (found.available && found.printers.length > 0)
    return (
      <div className="flex flex-col gap-2">
        <span className="font-semibold">Impresora en Windows</span>
        {name && !listed && (
          <Label tone="progress" icon="warning">
            {`Windows ya no muestra «${name}»: revisa que esté conectada o elige otra`}
          </Label>
        )}
        <Group label="Impresora en Windows" className="flex flex-col gap-2">
          {found.printers.map((p) => (
            <Option
              key={p.name}
              shape="card"
              selected={p.name === name}
              onChoose={() => onChange(p.name)}
              detail={[p.port, p.driver].filter(Boolean).join(' · ') || undefined}
            >
              {p.name}
            </Option>
          ))}
        </Group>
        <span className="text-sm text-muted">
          ¿No aparece? Instala en el PC de la caja el driver de la impresora (por ejemplo, el de
          Jaltech) y toca «Buscar de nuevo».
        </span>
        {again}
      </div>
    )
  return (
    <div className="flex flex-col gap-2">
      {found.failed && (
        <p className="text-alert-text" role="alert">
          No pudimos leer las impresoras de Windows. Toca «Buscar de nuevo» o escribe el nombre.
        </p>
      )}
      <label className="flex flex-col gap-1">
        <span className="font-semibold">Nombre de la impresora en Windows</span>
        <input
          className={fieldClass}
          value={name}
          maxLength={220}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="POS-80"
          onChange={(e) => onChange(e.target.value)}
        />
        <span className="text-sm text-muted">
          {found.available
            ? 'Windows no tiene impresoras instaladas: instala en el PC de la caja el driver de la impresora (por ejemplo, el de Jaltech) y toca «Buscar de nuevo».'
            : local
              ? 'Cópialo tal cual de Configuración → Impresoras y escáneres, en el PC de la caja.'
              : 'Cópialo tal cual de Configuración → Impresoras y escáneres, en el PC de la caja. Desde la caja se elige de la lista con un toque.'}
        </span>
      </label>
      {(found.available || found.failed) && again}
    </div>
  )
}

function Screens({ config, onChange }: { config: KitchenConfig; onChange: () => void }) {
  const notify = useNotify()
  const { device } = useFloor()
  const [name, setName] = useState('Pantalla cocina')
  const [stations, setStations] = useState<string[]>([])
  const [confirming, setConfirming] = useState(false)
  const [taken, setTaken] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const changeStations = async (deviceId: string, ids: string[]) => {
    if (ids.length === 0) return notify('Una pantalla muestra al menos una estación')
    try {
      await floor.screenStations(deviceId, ids)
      onChange()
    } catch (e) {
      notify(message(e))
    }
  }
  const convert = async () => {
    setTaken(true)
    try {
      await floor.convertToScreen(name.trim(), stations)
      navigate('/')
    } catch (e) {
      setError(message(e))
      setTaken(false)
      setConfirming(false)
    }
  }

  return (
    <section aria-labelledby="title-screens" className="flex flex-col gap-3">
      <h2 id="title-screens" className="text-xl font-bold tracking-tight">
        Pantallas de cocina
      </h2>
      <p className="text-muted">
        Opcionales. Una tablet (o un televisor táctil) en la cocina o la barra muestra las comandas
        y el cocinero toca «Listo». Un televisor sin pantalla táctil solo sirve para mirar.
      </p>
      {config.screens.length > 0 && (
        <ul className="flex flex-col gap-3">
          {config.screens.map((p) => (
            <li
              key={p.device_id}
              className="flex flex-col gap-2 rounded-2xl border border-divider bg-surface p-4"
            >
              <span className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-lg font-semibold">{p.name}</span>
                <span className="text-sm text-muted">
                  {p.last_used
                    ? `Última señal: ${new Intl.DateTimeFormat('es-CO', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(p.last_used))}`
                    : 'Sin señal todavía'}
                </span>
              </span>
              <span className="text-sm font-semibold">Qué estaciones muestra</span>
              <Stations
                config={config}
                selectedIds={p.station_ids}
                onChange={(ids) => changeStations(p.device_id, ids)}
              />
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-col gap-3 rounded-2xl border border-divider bg-surface-2/60 p-4">
        <span className="text-lg font-semibold">Usar este equipo como pantalla de cocina</span>
        <p className="text-sm text-muted">
          Hazlo desde la tablet de la cocina: entra con tu usuario en ella, ven aquí y conviértela.
          Ese equipo ya no servirá para tomar pedidos ni para la caja. Para deshacerlo, desde la
          caja ve a Personal y roles, Equipos, y toca «Retirar» en la pantalla; luego en la tablet
          toca «Entrar de nuevo».
          {device?.type === 'waiter' && ' Este es un celular de mesero.'}
        </p>
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Nombre de la pantalla</span>
          <input
            className={fieldClass}
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <span className="font-semibold">Qué estaciones muestra</span>
        <Stations config={config} selectedIds={stations} onChange={setStations} />
        {stations.length === 0 && (
          <span className="text-sm text-muted">Elige al menos una estación.</span>
        )}
        {error && (
          <p role="alert" className="text-alert-text">
            {error}
          </p>
        )}
        {confirming ? (
          <Confirm
            question="Este equipo quedará siempre en la pantalla de cocina, sin pedir PIN, y tu sesión se cierra aquí. Para deshacerlo: desde la caja, Personal y roles, Equipos, «Retirar». ¿Seguimos?"
            yes="Convertir"
            taken={taken}
            onConfirm={convert}
            onCancel={() => setConfirming(false)}
          />
        ) : (
          <Button
            variant="main"
            icon="check"
            disabled={stations.length === 0 || !name.trim()}
            onClick={() => {
              setError(null)
              setConfirming(true)
            }}
          >
            Convertir este equipo
          </Button>
        )}
      </div>
    </section>
  )
}

function Timers({ config, onChange }: { config: KitchenConfig; onChange: () => void }) {
  const notify = useNotify()
  const { settings } = useEditing()
  const [yellow, setYellow] = useState(String(config.timers.yellow))
  const [red, setRed] = useState(String(config.timers.red))
  const a = Number(yellow)
  const r = Number(red)
  const valid = Number.isInteger(a) && Number.isInteger(r) && a >= 1 && r > a && r <= 240
  const change = a !== config.timers.yellow || r !== config.timers.red
  const save = async () => {
    try {
      await settings.kitchenTimers(a, r)
      notify('Guardaste los tiempos de cocina')
      onChange()
    } catch (e) {
      notify(message(e))
    }
  }
  return (
    <section aria-labelledby="title-times" className="flex flex-col gap-3">
      <h2 id="title-times" className="text-xl font-bold tracking-tight">
        Cuándo se ve demorado
      </h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex w-36 flex-col gap-1">
          <span className="font-semibold">Demorada desde</span>
          <span className="flex items-center gap-2">
            <input
              className={`${fieldClass} figures`}
              inputMode="numeric"
              value={yellow}
              onChange={(e) => setYellow(e.target.value.replace(/\D/g, ''))}
            />
            min
          </span>
        </label>
        <label className="flex w-36 flex-col gap-1">
          <span className="font-semibold">Muy demorada desde</span>
          <span className="flex items-center gap-2">
            <input
              className={`${fieldClass} figures`}
              inputMode="numeric"
              value={red}
              onChange={(e) => setRed(e.target.value.replace(/\D/g, ''))}
            />
            min
          </span>
        </label>
        <Button variant="main" disabled={!valid || !change} onClick={save}>
          Guardar
        </Button>
      </div>
      {!valid && (
        <p className="text-sm text-alert-text">
          Escribe minutos enteros: «muy demorada» debe llegar después de «demorada», hasta 240.
        </p>
      )}
    </section>
  )
}

/**
 * Courses (starter, main, dessert; hold and fire): hardly used in Colombia and off by default.
 * Turning them on shows «Curso» during order entry.
 */
function Courses({ config, onChange }: { config: KitchenConfig; onChange: () => void }) {
  const notify = useNotify()
  const { settings } = useEditing()
  const active = config.courses_enabled ?? false
  const patch = async () => {
    try {
      await settings.coursesEnabled(!active)
      notify(active ? 'Apagaste los cursos' : 'Prendiste los cursos')
      onChange()
    } catch (e) {
      notify(message(e))
    }
  }
  return (
    <section aria-labelledby="title-courses" className="flex flex-col gap-3">
      <h2 id="title-courses" className="text-xl font-bold tracking-tight">
        Cursos
      </h2>
      <p className="text-muted">
        Entrada, fuerte y postre por separado, con «Retener» y «Marchar» para que el fuerte salga
        cuando lo pidan. Si no los usan, déjalos apagados: el pedido se toma más rápido.
      </p>
      <button
        type="button"
        role="switch"
        aria-checked={active}
        onClick={patch}
        className="inline-flex min-h-12 w-max items-center gap-3 rounded-xl border border-border bg-surface px-4 font-semibold focus-visible:outline-3 focus-visible:outline-focus"
      >
        <span
          aria-hidden="true"
          className={`relative h-7 w-12 rounded-full transition-colors ${active ? 'bg-action-strong' : 'bg-border'}`}
        >
          <span
            className={`absolute top-1 size-5 rounded-full bg-white transition-all ${active ? 'left-6' : 'left-1'}`}
          />
        </span>
        {`Usar cursos: ${active ? 'sí' : 'no'}`}
      </button>
    </section>
  )
}

/** An on/off switch with its text (the state is also said in words: color is never alone). */
function Switch({
  on,
  text,
  onToggle,
  disabled = false,
}: {
  on: boolean
  text: string
  onToggle: () => void
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={onToggle}
      className="inline-flex min-h-12 w-max items-center gap-3 rounded-xl border border-border bg-surface px-4 font-semibold focus-visible:outline-3 focus-visible:outline-focus disabled:opacity-50"
    >
      <span
        aria-hidden="true"
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${on ? 'bg-action-strong' : 'bg-border'}`}
      >
        <span
          className={`absolute top-1 size-5 rounded-full bg-white transition-all ${on ? 'left-6' : 'left-1'}`}
        />
      </span>
      {text}
    </button>
  )
}

/**
 * The quick notes (closing of phase 1): the buttons a waiter taps to add «Sin hielo» to a line.
 * In the order they show; up to 12 of up to 30 letters.
 */
function QuickNotes({ notes, onChange }: { notes: string[]; onChange: () => void }) {
  const notify = useNotify()
  const { settings } = useEditing()
  const [list, setList] = useState(notes)
  const [fresh, setFresh] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setList(notes), [notes])
  const changed = JSON.stringify(list) !== JSON.stringify(notes)
  const add = () => {
    const n = fresh.trim()
    if (!n) return
    if (list.some((x) => x.toLocaleLowerCase('es') === n.toLocaleLowerCase('es')))
      return setError(`«${n}» ya está`)
    if (list.length >= 12) return setError('Caben hasta 12 notas')
    setList([...list, n.slice(0, 30)])
    setFresh('')
    setError(null)
  }
  const save = async () => {
    try {
      await settings.quickNotes(list)
      notify('Guardaste las notas rápidas')
      onChange()
    } catch (e) {
      setError(message(e))
    }
  }
  return (
    <section aria-labelledby="title-quick-notes" className="flex flex-col gap-3">
      <h2 id="title-quick-notes" className="text-xl font-bold tracking-tight">
        Notas rápidas
      </h2>
      <p className="text-muted">
        Los botones que el mesero toca para agregar una nota a un producto, como «Sin hielo». Se
        puede seguir escribiendo cualquier otra.
      </p>
      <ul className="flex flex-wrap gap-2">
        {list.map((n) => (
          <li key={n}>
            <Button
              icon="close"
              aria-label={`Quitar la nota «${n}»`}
              onClick={() => setList(list.filter((x) => x !== n))}
            >
              {n}
            </Button>
          </li>
        ))}
      </ul>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Nota nueva</span>
          <input
            value={fresh}
            maxLength={30}
            placeholder="Sin azúcar"
            onChange={(e) => setFresh(e.target.value)}
            className={fieldClass}
          />
        </label>
        <Button type="submit" icon="more">
          Agregar
        </Button>
      </form>
      {error && (
        <p role="alert" className="text-alert-text">
          {error}
        </p>
      )}
      <Button variant="main" className="w-max" disabled={!changed} onClick={save}>
        Guardar notas
      </Button>
    </section>
  )
}

/**
 * The table lock by waiter (ADR-011): with it on, only the waiter who opened a table changes it;
 * the cashier and the supervisor pass it to another.
 */
function TableLock({ active, onChange }: { active: boolean; onChange: () => void }) {
  const notify = useNotify()
  const { settings } = useEditing()
  const toggle = async () => {
    try {
      await settings.tableLock(!active)
      notify(
        active ? 'Cualquier mesero puede atender cualquier mesa' : 'Cada mesa queda de su mesero',
      )
      onChange()
    } catch (e) {
      notify(message(e))
    }
  }
  return (
    <section aria-labelledby="title-table-lock" className="flex flex-col gap-3">
      <h2 id="title-table-lock" className="text-xl font-bold tracking-tight">
        Mesas por mesero
      </h2>
      <p className="text-muted">
        Con esto prendido, cada mesa es de quien la abrió: los demás meseros la ven pero no la
        cambian. Quien tiene «pasar una mesa a otro mesero» (caja, supervisor) sí.
      </p>
      <Switch
        on={active}
        text={`Cada mesa es de su mesero: ${active ? 'sí' : 'no'}`}
        onToggle={toggle}
      />
    </section>
  )
}
