import { useId, useMemo, useState } from 'react'
import {
  DOT,
  describeTable,
  type FloorPlace,
  kitchenLate,
  type ShownStatus,
  STATUSES,
  TableInList,
  ZoneFloorPlan,
} from '../floor/TablesView'
import { Group, Option } from '../ui/Options'
import { useRoute } from '../ui/route'
import { SidePanel } from '../ui/SidePanel'
import { TabPanel, Tabs } from '../ui/Tabs'
import { Frame } from './Frame'
import { Floor3D } from './floor3d/Floor3D'
import { IsoFloor } from './floor3d/IsoFloor'
import { exampleSummaries, ROOMS, type RoomKey } from './floor3d/rooms'

// Mockup of the dining room in 3D, next to the alternatives: the same tables and states seen in
// 3D, in isometric, on today's plan and as a list. The address keeps what is on view
// (`?room=drawn&view=iso`), to open the same thing on the phone.

type ViewKey = '3d' | 'iso' | 'plan' | 'list'
const VIEWS: Record<ViewKey, string> = {
  '3d': '3D',
  iso: 'Isométrico',
  plan: 'Plano de hoy',
  list: 'Lista',
}

export function FloorPlan3D() {
  const { params } = useRoute()
  const [roomKey, setRoomKey] = useState<RoomKey>(
    params.get('room') === 'provisional' ? 'provisional' : 'drawn',
  )
  const [view, setView] = useState<ViewKey>(() => {
    const asked = params.get('view') as ViewKey
    return asked in VIEWS ? asked : '3d'
  })
  const [zoneId, setZoneId] = useState<string | null>(params.get('zone'))
  const [open, setOpen] = useState<FloorPlace['tables'][number] | null>(null)
  const tabs = useId()

  const place: FloorPlace = ROOMS[roomKey]
  const summaries = useMemo(() => exampleSummaries(place), [place])
  const zone = place.zones.find((z) => z.id === zoneId) ?? place.zones[0]
  if (!zone) return null
  const tables = place.tables.filter((t) => t.zoneId === zone.id)
  const counts = (Object.keys(STATUSES) as ShownStatus[])
    .map((s) => ({ s, n: tables.filter((t) => summaries.get(t.id)?.status === s).length }))
    .filter((x) => x.n > 0)
  const late = tables.filter((t) => {
    const r = summaries.get(t.id)
    return r && kitchenLate(r)
  }).length

  const shared = { zoneId: zone.id, name: zone.name, onTap: setOpen }
  const today = <ZoneFloorPlan catalog={place} summaries={summaries} {...shared} />
  const openSummary = open && summaries.get(open.id)

  return (
    <Frame title="Salón en 3D">
      <div className="mx-auto flex max-w-6xl flex-col gap-3 p-3">
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Group label="Salón de ejemplo" single className="flex flex-wrap gap-2">
            <Option radio selected={roomKey === 'drawn'} onChoose={() => setRoomKey('drawn')}>
              Salón dibujado (inventado)
            </Option>
            <Option
              radio
              selected={roomKey === 'provisional'}
              onChoose={() => setRoomKey('provisional')}
            >
              Salón cargado hoy
            </Option>
          </Group>
          <Group label="Cómo se ve" single className="flex flex-wrap gap-2">
            {(Object.keys(VIEWS) as ViewKey[]).map((v) => (
              <Option key={v} radio selected={view === v} onChoose={() => setView(v)}>
                {VIEWS[v]}
              </Option>
            ))}
          </Group>
        </div>
        <Tabs
          label="Zonas"
          idBase={tabs}
          selected={zone.id}
          onSelect={setZoneId}
          tabs={place.zones.map((z) => ({
            key: z.id,
            name: place.zones.length > 1 ? `${z.name} · piso ${z.level}` : z.name,
          }))}
        />
        <TabPanel idBase={tabs} selected={zone.id}>
          <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Estados">
            {counts.map(({ s, n }) => (
              <li key={s} className="flex items-center gap-1.5">
                <span className={`size-2.5 rounded-full ${DOT[STATUSES[s].tone]}`} />
                {STATUSES[s].text} <span className="figures font-semibold">{n}</span>
              </li>
            ))}
            {late > 0 && (
              <li className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-full ring-2 ring-alert-strong" />
                Cocina demorada <span className="figures font-semibold">{late}</span>
              </li>
            )}
          </ul>
          {view === '3d' && (
            <Floor3D
              place={place}
              summaries={summaries}
              fallback={today}
              evenIfSlow={params.has('slow')}
              {...shared}
            />
          )}
          {view === 'iso' && <IsoFloor place={place} summaries={summaries} {...shared} />}
          {view === 'plan' && today}
          {view === 'list' && (
            <ul className="grid gap-2 md:grid-cols-2">
              {tables.map((t) => {
                const r = summaries.get(t.id)
                return (
                  r && (
                    <li key={t.id}>
                      <TableInList table={t} r={r} onTap={() => setOpen(t)} />
                    </li>
                  )
                )
              })}
            </ul>
          )}
        </TabPanel>
      </div>
      <SidePanel
        opened={open !== null}
        title={open ? `Mesa ${open.name}` : ''}
        onClose={() => setOpen(null)}
      >
        {open && openSummary && <p>{describeTable(open, openSummary)}.</p>}
        <p className="mt-3 text-muted">
          En Faro, al tocar la mesa se abre su pedido de una vez. Este boceto solo muestra lo que
          dice la mesa.
        </p>
      </SidePanel>
    </Frame>
  )
}
