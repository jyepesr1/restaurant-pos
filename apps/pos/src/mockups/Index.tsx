import { buttonClass } from '../ui/Button'
import type { ConnectionState } from '../ui/ConnectionIndicator'
import { Icon, type IconName } from '../ui/icons'
import { Group, Option } from '../ui/Options'
import { navigate } from '../ui/route'
import { Frame } from './Frame'
import { resetMockups, simulate, useSimulation } from './state'

// Index of the task 0.9 mockups (brief §5): to open them on the phone and the tablet.

const SCREENS: { route: string; title: string; audience: string; icon: IconName }[] = [
  {
    route: '/mockups/floor-plan',
    title: 'Plano de mesas',
    audience: 'Mesero y caja',
    icon: 'floorPlan',
  },
  {
    route: '/mockups/floor-plan-3d',
    title: 'Salón en 3D',
    audience: 'Mesero, caja y panel',
    icon: 'table',
  },
  { route: '/mockups/order?table=2', title: 'Toma de pedido', audience: 'Mesero', icon: 'pencil' },
  {
    route: '/mockups/kds',
    title: 'Cocina y barra (KDS)',
    audience: 'Cocina y barra',
    icon: 'fire',
  },
  {
    route: '/mockups/pre-bill?table=12',
    title: 'Precuenta y división',
    audience: 'Caja',
    icon: 'receipt',
  },
  { route: '/mockups/checkout?table=12', title: 'Cobro', audience: 'Caja', icon: 'bill' },
  {
    route: '/mockups/components',
    title: 'Design system',
    audience: 'Colores y componentes',
    icon: 'check',
  },
]

const CONNECTIONS: [ConnectionState, string][] = [
  ['online', 'En línea'],
  ['local_only', 'Solo red local'],
  ['offline', 'Sin conexión'],
]

export function Index() {
  const simulation = useSimulation()
  return (
    <Frame title="Bocetos del POS" back="/">
      <div className="mx-auto max-w-3xl p-4">
        <p className="mb-4 text-muted">
          Bocetos navegables con la carta real de La Spritzzería. Los datos son de ejemplo y no se
          guardan: recargar la página los reinicia.
        </p>
        <ul className="grid gap-3 sm:grid-cols-2">
          {SCREENS.map((p) => (
            <li key={p.route}>
              <a
                href={p.route}
                onClick={(e) => {
                  e.preventDefault()
                  navigate(p.route)
                }}
                className="flex min-h-20 items-center gap-4 rounded-xl border border-divider bg-surface p-4 hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus"
              >
                <span className="rounded-lg bg-action-soft p-3 text-action-text">
                  <Icon name={p.icon} width="1.5em" height="1.5em" />
                </span>
                <span>
                  <span className="block text-2xl font-semibold">{p.title}</span>
                  <span className="text-muted">{p.audience}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
        <section className="mt-8 rounded-xl border border-divider bg-surface p-4">
          <h2 className="mb-1 text-lg font-semibold">Simular</h2>
          <p className="mb-3 text-sm text-muted">
            Para ver en cada pantalla el indicador de conexión, los eventos por enviar y una
            impresora que no responde.
          </p>
          <Group label="Conexión" className="flex flex-wrap gap-2">
            {CONNECTIONS.map(([connection, text]) => (
              <Option
                key={connection}
                selected={simulation.connection === connection}
                onChoose={() =>
                  simulate({ connection, pendingList: connection === 'offline' ? 3 : 0 })
                }
              >
                {text}
              </Option>
            ))}
          </Group>
          <div className="mt-3 flex flex-wrap gap-2">
            <Option
              selected={simulation.failingPrinters > 0}
              onChoose={() => simulate({ failingPrinters: simulation.failingPrinters > 0 ? 0 : 1 })}
            >
              Impresora de barra caída
            </Option>
          </div>
        </section>
        <button type="button" className={`${buttonClass('secondary')} mt-6`} onClick={resetMockups}>
          Volver a los datos de ejemplo
        </button>
      </div>
    </Frame>
  )
}
