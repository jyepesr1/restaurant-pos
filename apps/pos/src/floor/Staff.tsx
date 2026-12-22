import { newId, PERMISSIONS } from '@pos/core'
import { type ReactNode, useCallback, useEffect, useId, useState } from 'react'
import { Button } from '../ui/Button'
import { Label } from '../ui/Label'
import { Group, Option } from '../ui/Options'
import { FORGOT_PASSWORD } from '../ui/password'
import { SidePanel } from '../ui/SidePanel'
import { TabPanel, Tabs } from '../ui/Tabs'
import { useNotify } from '../ui/toasts'
import { ApiError } from './api'
import { floor, useFloor } from './context'
import { Editable, LockNotice } from './EditLock'
import { useEditing } from './editing'
import type { Staff as StaffData } from './engine'
import {
  type AccountState,
  accountState,
  adminStaff,
  asksEmail,
  authorizes,
  draftOf,
  issuesOf,
  newEmail,
  PASSWORD_MIN_LENGTH,
  PERMISSION_GROUPS,
  roleName,
  roleSummary,
  type StaffDevice,
  type StaffMember,
  type StaffMemberDraft,
  type StaffRole,
  staffMemberData,
  temporaryPassword,
  withoutEmail,
} from './people'
import { fieldClass } from './SignIn'

// Staff and roles (task 1.3b, ADR-013, ADR-019): the admin adds each person, decides how they sign
// in (waiters and supervisors with a PIN, everyone else with the email of their Faro account), what
// each role can do and which devices keep their access. The hub checks everything; here we warn
// before anything that cannot be undone. The owner's panel shows the same screen (task 1.11b), with
// what the cloud keeps: people and roles; the devices, blocking someone and a new temporary password
// are done from the register PC (blocking also from the panel's «Más → Personal»).

type Tab = 'people' | 'roles' | 'devices'
const messageOf = (e: unknown) => (e instanceof Error ? e.message : 'No se pudo guardar')

const DEVICE_TYPE: Record<string, string> = {
  waiter: 'Celular',
  register: 'Caja',
  kds: 'Pantalla de cocina',
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('es-CO', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })

export function Staff() {
  const { device } = useFloor()
  const { settings, permissions, userId, lock, Frame } = useEditing()
  const notify = useNotify()
  const [data, setData] = useState<StaffData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('people')
  const [person, setPerson] = useState<StaffMember | 'new' | null>(null)
  // The id of the person being created, chosen when the form opens: a double tap of «Guardar», or
  // saving again after a lost answer, gives the same person and not two (1.3b).
  const [newPersonId, setNewPersonId] = useState(newId)
  const [role, setRole] = useState<StaffRole | 'new' | null>(null)
  const [newPin, setNewPin] = useState<{
    name: string
    pin: string
    authorizes: boolean
  } | null>(null)
  const [temporary, setTemporary] = useState<Temporary | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const idPin = useId()
  const idTabs = useId()
  const viewDevices = settings.local && permissions.includes('manage_devices')

  const read = useCallback(
    () =>
      settings
        .staff()
        .then((d) => {
          setData(d)
          setError(null)
        })
        .catch((e) => setError(messageOf(e))),
    [settings],
  )
  useEffect(() => {
    read()
  }, [read])
  /** Someone saved first (task 1.11b): what they saved comes in, to look at before saving. */
  const reloadOnConflict = async (e: unknown): Promise<never> => {
    if (e instanceof ApiError && e.code === 'conflict') await read()
    throw e
  }

  const roles = data?.roles ?? []
  const roleOf = (id: string) => {
    const r = roles.find((x) => x.id === id)
    return r ? roleName(r.name) : 'Sin rol'
  }
  const activePrinters = (data?.people ?? []).filter((p) => p.active)
  const archivedStaff = (data?.people ?? []).filter((p) => !p.active)
  const onlyOneManages = data !== null && adminStaff(data).length === 1
  const missingEmail = data ? withoutEmail(data) : []

  const saveStaffMember = async (
    b: StaffMemberDraft,
    original: StaffMember | null,
    extras: Parameters<typeof staffMemberData>[1] = {},
  ) => {
    const sent = {
      ...staffMemberData(b, extras, original),
      ...(original ? {} : { new_id: newPersonId }),
    }
    const r = await settings.saveStaffMember(sent).catch(reloadOnConflict)
    await read()
    const name = b.name.trim()
    if (r.repeated)
      notify(
        sent.access.type === 'pin'
          ? `Ya habías guardado a ${name}: si no viste su PIN, dale uno nuevo`
          : `Ya habías guardado a ${name}`,
      )
    else if (r.pin)
      setNewPin({ name, pin: r.pin, authorizes: authorizes(roles.find((x) => x.id === b.roleId)) })
    else if (sent.access.type === 'email' && 'password' in sent.access && sent.access.password)
      setTemporary({
        name,
        email: sent.access.email,
        password: sent.access.password,
        scope: 'new',
      })
    else notify(extras.active === false ? `Archivaste a ${name}` : `Guardaste a ${name}`)
  }

  return (
    <Frame title="Personal y roles" back="/">
      <div className="mx-auto flex max-w-2xl flex-col gap-4 p-4">
        <LockNotice lock={lock} />
        <Tabs
          label="Qué ver"
          idBase={idTabs}
          selected={tab}
          onSelect={setTab}
          className="flex flex-wrap gap-2"
          tabs={[
            { key: 'people', name: 'Personas' },
            { key: 'roles', name: 'Roles' },
            ...(viewDevices ? [{ key: 'devices' as const, name: 'Equipos' }] : []),
          ]}
        />
        <TabPanel idBase={idTabs} selected={tab} className="flex flex-col gap-4">
          {error && <ReadError message={error} onRetry={() => void read()} />}
          {!data && !error && <p className="text-muted">Cargando…</p>}
          {onlyOneManages && <OnlyOneManages />}
          {missingEmail.length > 0 && (
            <section
              aria-labelledby="title-missing-email"
              className="flex flex-col gap-1 rounded-xl bg-progress-soft p-3 text-progress-text"
            >
              <h2 id="title-missing-email" className="font-semibold">
                {missingEmail.length === 1
                  ? `Falta el correo de ${missingEmail[0]?.name}`
                  : `Falta el correo de ${missingEmail.length} personas: ${missingEmail.map((p) => p.name).join(', ')}`}
              </h2>
              <p>
                Ahora se entra con la cuenta de Faro: el mismo correo y la misma contraseña en la
                caja y en el panel. Mientras falte alguien, la caja acepta su usuario de antes;
                cuando todos tengan correo, deja de aceptarlo.
              </p>
            </section>
          )}

          {data && tab === 'people' && (
            <section aria-label="Personas" className="flex flex-col gap-2">
              <Button
                variant="main"
                icon="more"
                onClick={() => {
                  setNewPersonId(newId())
                  setPerson('new')
                }}
              >
                Persona nueva
              </Button>
              <ul className="flex flex-col gap-2">
                {activePrinters.map((p) => (
                  <StaffMemberRow
                    key={p.id}
                    person={p}
                    role={roleOf(p.roleId)}
                    isYou={p.id === userId}
                    noAccess={
                      p.email === null &&
                      p.user === null &&
                      asksEmail(roles.find((r) => r.id === p.roleId))
                    }
                    onTap={() => setPerson(p)}
                  />
                ))}
              </ul>
              {archivedStaff.length > 0 && (
                <>
                  <Button variant="ghost" onClick={() => setShowArchived(!showArchived)}>
                    {showArchived
                      ? 'Ocultar archivadas'
                      : `Ver archivadas (${archivedStaff.length})`}
                  </Button>
                  {showArchived && (
                    <ul className="flex flex-col gap-2">
                      {archivedStaff.map((p) => (
                        <StaffMemberRow
                          key={p.id}
                          person={p}
                          role={roleOf(p.roleId)}
                          isYou={false}
                          noAccess={false}
                          onTap={() => setPerson(p)}
                        />
                      ))}
                    </ul>
                  )}
                </>
              )}
            </section>
          )}

          {data && tab === 'roles' && (
            <section aria-label="Roles" className="flex flex-col gap-2">
              <Button variant="main" icon="more" onClick={() => setRole('new')}>
                Rol nuevo
              </Button>
              <ul className="flex flex-col gap-2">
                {roles.map((r) => (
                  <li key={r.id}>
                    <Row onTap={() => setRole(r)} off={!r.active}>
                      <span className="font-semibold">
                        {roleName(r.name)}
                        {r.system && <span className="font-normal text-muted"> · de fábrica</span>}
                        {!r.active && <span className="font-normal text-muted"> · archivado</span>}
                      </span>
                      <span className="text-sm text-muted">
                        {`${roleSummary(r)}${asksEmail(r) ? ' · entra con correo' : ''}`}
                      </span>
                    </Row>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {data && tab === 'devices' && (
            <Devices
              devices={data.devices}
              own={device?.deviceId ?? null}
              onRemoveDevice={async (e) => {
                await floor.removeDevice(e.id)
                await read()
                notify(`Retiraste ${e.name}: ya no sincroniza ni se puede entrar en él`)
              }}
            />
          )}
        </TabPanel>
      </div>

      {person && data && (
        <StaffMemberPanel
          person={person === 'new' ? null : person}
          data={data}
          isYou={person !== 'new' && person.id === userId}
          local={settings.local}
          onClose={() => setPerson(null)}
          onSave={async (b, extras) => {
            await saveStaffMember(b, person === 'new' ? null : person, extras)
            setPerson(null)
          }}
          onBlock={async (p, reason) => {
            if (reason === null) {
              await floor.unblockStaffMember(p.id)
              notify(`Desbloqueaste a ${p.name}: ya puede entrar`)
            } else {
              const closed = await floor.blockStaffMember(p.id, reason)
              notify(
                `Bloqueaste a ${p.name}${closed > 0 ? `: se cerraron ${closed === 1 ? 'su sesión' : `sus ${closed} sesiones`}` : ''}`,
              )
            }
            await read()
            setPerson(null)
          }}
          onReset={async (p) => {
            const password = temporaryPassword()
            const scope = await floor.resetPassword(p.id, password)
            await read()
            setPerson(null)
            setTemporary({ name: p.name, email: p.email ?? '', password, scope })
          }}
        />
      )}

      {role && data && (
        <RolePanel
          role={role === 'new' ? null : role}
          isTheirs={
            role !== 'new' && activePrinters.some((p) => p.id === userId && p.roleId === role.id)
          }
          onClose={() => setRole(null)}
          onSave={async (r) => {
            await settings.saveRole({ ...r, known: PERMISSIONS }).catch(reloadOnConflict)
            await read()
            notify(
              r.active === false ? `Archivaste el rol ${r.name}` : `Guardaste el rol ${r.name}`,
            )
            setRole(null)
          }}
        />
      )}

      {/* The PIN is shown only once: the panel only closes with «Ya lo anoté». */}
      <SidePanel
        opened={newPin !== null}
        title={newPin ? `PIN de ${newPin.name}` : 'PIN'}
        onClose={() => setNewPin(null)}
        onlyWithButton
        descriptionId={idPin}
        footer={
          <Button variant="main" large className="w-full" onClick={() => setNewPin(null)}>
            Ya lo anoté
          </Button>
        }
      >
        {newPin && (
          <div className="flex flex-col items-center gap-4 text-center">
            <p id={idPin} className="flex flex-col items-center gap-4">
              <span className="font-heading rounded-2xl bg-surface-2 px-6 py-4 text-5xl tracking-[0.3em]">
                {newPin.pin}
              </span>
              <span>
                {newPin.authorizes
                  ? `Con este PIN, ${newPin.name} entra desde su celular y, como supervisor, autoriza anulaciones, descuentos y cortesías en el celular de un mesero.`
                  : `Con este PIN, ${newPin.name} entra desde su celular.`}
              </span>
            </p>
            <p className="text-muted">
              Dáselo en persona. No se vuelve a mostrar: si se pierde, toca «Nuevo PIN».
            </p>
          </div>
        )}
      </SidePanel>

      <TemporaryPassword temporary={temporary} onClose={() => setTemporary(null)} />
    </Frame>
  )
}

/** A temporary password just given: for someone new, or with «Restablecer contraseña». */
interface Temporary {
  name: string
  email: string
  password: string
  /** `new`: a person just created; `faro`: their Faro password; `this_pc`: only on this PC. */
  scope: 'new' | 'faro' | 'this_pc'
}

/** Reading the staff failed: the reason and a way to try again (review 1.15, UX 5). */
export function ReadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-xl bg-alert-soft p-3">
      <p className="text-alert-text" role="alert">
        {message}
      </p>
      <Button onClick={onRetry}>Intentar de nuevo</Button>
    </div>
  )
}

/**
 * Only one person administers the staff: what happens if they forget the password, with the same
 * answer as every sign-in screen (review 1.15, UX 3). Creating someone else is only a suggestion
 * for now, while they can still come in.
 */
export function OnlyOneManages() {
  return (
    <div className="flex flex-col gap-1 rounded-xl bg-progress-soft p-3 text-progress-text">
      <p>
        Solo una persona puede administrar el personal. Si quieres que alguien más pueda hacerlo,
        dale a una persona de confianza un rol con «Personal y roles».
      </p>
      <p>{FORGOT_PASSWORD}</p>
    </div>
  )
}

/**
 * «Con su usuario «caja»»: only for someone who already has a username from before, until they get
 * their email (review 1.15, UX 17). Null for anyone else.
 */
export const usernameOption = (initial: Pick<StaffMemberDraft, 'signInMethod' | 'user'>) =>
  initial.signInMethod === 'username' && initial.user ? `Con su usuario «${initial.user}»` : null
export const USERNAME_DETAIL = 'Hasta que le pongas su correo'

/** The question before «Nuevo PIN»: the current PIN stops working (review 1.15, UX 6). */
export const newPinQuestion = (name: string) =>
  `Darle a ${name} un PIN nuevo. El PIN de ahora deja de servir y se cierran sus sesiones abiertas.`

/** The temporary password just given, with «Copiar» (review 1.15, UX 10). */
export function TemporaryDetails({ email, password }: { email: string; password: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(password)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <dl className="flex flex-col gap-3 rounded-2xl bg-surface-2 p-4">
      <div className="flex flex-col">
        <dt className="text-sm text-muted">Correo</dt>
        <dd className="break-all font-semibold">{email}</dd>
      </div>
      <div className="flex flex-col gap-2">
        <dt className="text-sm text-muted">Contraseña temporal</dt>
        <dd className="flex flex-wrap items-center gap-3">
          <span className="select-all font-mono text-2xl font-semibold tracking-wider">
            {password}
          </span>
          <Button icon={copied ? 'check' : undefined} onClick={() => void copy()}>
            {copied ? 'Copiada' : 'Copiar'}
          </Button>
        </dd>
      </div>
    </dl>
  )
}

/** The account's state: one of three labels and, behind «Ver por qué», the reason (UX 4). */
export function AccountStatus({ account }: { account: AccountState }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <Label tone={account.tone} icon={account.icon}>
        {account.label}
      </Label>
      <details className="text-sm">
        <summary className="inline-flex min-h-12 cursor-pointer items-center font-semibold text-action-text">
          Ver por qué
        </summary>
        <p className="text-muted">{account.detail}</p>
      </details>
    </div>
  )
}

/**
 * The temporary password of a new email. Enter does not save the whole person (review 1.15, UX 11):
 * it only closes the keyboard; saving is the «Guardar» button.
 */
export function TemporaryPasswordField({
  value,
  helpId,
  onChange,
  onAnother,
}: {
  value: string
  helpId: string
  onChange: (value: string) => void
  onAnother: () => void
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="font-semibold">Contraseña temporal</span>
      <span className="flex gap-2">
        <input
          className={`${fieldClass} font-mono`}
          value={value}
          maxLength={200}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="done"
          aria-describedby={helpId}
          onChange={(e) => onChange(e.target.value)}
        />
        <Button onClick={onAnother}>Otra</Button>
      </span>
      <span id={helpId} className="text-sm text-muted">
        {`Al menos ${PASSWORD_MIN_LENGTH} caracteres. Dásela en persona: la primera vez que entre pone una suya.`}
      </span>
    </label>
  )
}

/** In the panel: where blocking someone and a new temporary password are done. */
export const PANEL_STAFF_NOTE =
  'Para bloquear a alguien por un problema del momento, usa Más → Personal. Una contraseña temporal nueva para quien olvidó la suya se da desde la caja del local, en Personal y roles.'

/** The note of the role screen, in two sentences (review 1.15, UX 16). */
export const ROLE_NOTES = [
  'Los meseros y los supervisores entran con PIN: no pueden cobrar, manejar la caja, configurar el restaurante ni ver todos los reportes. Un rol con alguno de esos permisos entra con correo.',
  'Quien tiene un permiso de administración entra con correo. «Personal y roles» deja dar cualquier permiso: dáselo solo a alguien de toda confianza.',
] as const

const TEMPORARY_TEXT: Record<Temporary['scope'], (name: string) => string> = {
  new: (name) =>
    `${name} entra con su correo y esta contraseña temporal; la primera vez pone una suya. Si ya usa Faro en otro restaurante, entra con su contraseña de siempre.`,
  faro: (name) =>
    `Desde ahora ${name} entra con esta contraseña en la caja y en el panel. Al entrar pone una suya.`,
  this_pc: (name) =>
    `Este PC de caja no tiene internet: la contraseña sirve solo aquí hasta que vuelva la conexión. Después vale la contraseña de Faro de ${name}.`,
}

/** Shown only once, like a PIN: the panel only closes with «Ya la anoté». */
function TemporaryPassword({
  temporary,
  onClose,
}: {
  temporary: Temporary | null
  onClose: () => void
}) {
  const id = useId()
  return (
    <SidePanel
      opened={temporary !== null}
      title={temporary ? `Contraseña temporal de ${temporary.name}` : 'Contraseña temporal'}
      onClose={onClose}
      onlyWithButton
      descriptionId={id}
      footer={
        <Button variant="main" large className="w-full" onClick={onClose}>
          Ya la anoté
        </Button>
      }
    >
      {temporary && (
        <div className="flex flex-col gap-4">
          <div id={id} className="flex flex-col gap-4">
            <TemporaryDetails email={temporary.email} password={temporary.password} />
            <p>{TEMPORARY_TEXT[temporary.scope](temporary.name)}</p>
          </div>
          <p className="text-muted">Dásela en persona. No se vuelve a mostrar.</p>
        </div>
      )}
    </SidePanel>
  )
}

function Row({
  onTap,
  off = false,
  children,
}: {
  onTap: () => void
  off?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onTap}
      className={`flex min-h-14 w-full items-center justify-between gap-3 rounded-xl border border-border px-4 py-2 text-left hover:bg-surface-2 focus-visible:outline-3 focus-visible:outline-focus ${off ? 'border-dashed bg-surface-2' : 'bg-surface'}`}
    >
      <span className="flex flex-col">{children}</span>
      <span className="text-muted" aria-hidden="true">
        ›
      </span>
    </button>
  )
}

function StaffMemberRow({
  person: p,
  role,
  isYou,
  noAccess,
  onTap,
}: {
  person: StaffMember
  role: string
  isYou: boolean
  /** Signs in with a PIN but the role requires a password: cannot sign in today (an older database). */
  noAccess: boolean
  onTap: () => void
}) {
  const account = accountState(p)
  return (
    <li>
      <Row onTap={onTap}>
        <span className="font-semibold">
          {p.name}
          {isYou && <span className="font-normal text-muted"> · tú</span>}
        </span>
        <span className="text-sm text-muted">
          {[
            role,
            p.email ?? (p.user ? `usuario de antes: ${p.user}` : 'entra con PIN'),
            ...(p.active ? [] : ['archivada']),
          ].join(' · ')}
        </span>
        {p.active && p.blocked && (
          <span className="mt-1">
            <Label tone="warning" icon="key">
              {`Bloqueada: ${p.blocked.reason}`}
            </Label>
          </span>
        )}
        {p.active && !p.blocked && account && account.tone !== 'free' && (
          <span className="mt-1">
            <Label tone={account.tone} icon={account.icon}>
              {account.label}
            </Label>
          </span>
        )}
        {noAccess && (
          <span className="text-sm font-semibold text-alert-text">
            No puede entrar: su rol pide correo
          </span>
        )}
      </Row>
    </li>
  )
}

/** A question before something that cannot be undone, inside the panel. */
export function Confirm({
  question,
  yes,
  onConfirm,
  onCancel,
  taken,
}: {
  question: string
  yes: string
  onConfirm: () => void
  onCancel: () => void
  taken: boolean
}) {
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-alert-soft p-3" role="alertdialog">
      <p className="text-alert-text">{question}</p>
      <div className="flex gap-2">
        <Button variant="danger" className="flex-1" disabled={taken} onClick={onConfirm}>
          {yes}
        </Button>
        <Button className="flex-1" onClick={onCancel}>
          No
        </Button>
      </div>
    </div>
  )
}

/**
 * Where the phones open Faro: the hub runs as a Windows service with no window that shows it
 * (task 1.13), so it is here, next to the devices.
 */
function PhoneAddress() {
  // `false`: the hub did not answer. The app comes from the same hub, so the route always exists.
  const [addresses, setAddresses] = useState<string[] | false | null>(null)
  const [search, setSearch] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `search` asks the hub again.
  useEffect(() => {
    let current = true
    floor
      .phoneAddresses()
      .then((a) => current && setAddresses(a))
      .catch(() => current && setAddresses(false))
    return () => {
      current = false
    }
  }, [search])
  if (addresses === null) return null
  if (addresses === false)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-alert-text" role="alert">
          No pudimos leer la dirección para los celulares.
        </p>
        <Button variant="secondary" className="self-start" onClick={() => setSearch((n) => n + 1)}>
          Intentar de nuevo
        </Button>
      </div>
    )
  return <PhoneAddressCard addresses={addresses} />
}

export function PhoneAddressCard({ addresses }: { addresses: string[] }) {
  return (
    <section
      aria-labelledby="title-phone-address"
      className="flex flex-col gap-1 rounded-xl border border-border bg-surface px-4 py-3"
    >
      <h3 id="title-phone-address" className="font-semibold">
        Para conectar un celular
      </h3>
      {addresses.length === 0 ? (
        <span className="text-muted">
          El PC de caja no está en la red del local: revisa su cable o su Wi-Fi.
        </span>
      ) : (
        <>
          <span className="text-muted">Conéctalo al Wi-Fi del personal y abre:</span>
          {addresses.map((a) => (
            <span key={a} className="figures select-all text-2xl font-semibold">
              {a}
            </span>
          ))}
          {addresses.length > 1 && (
            <span className="text-sm text-muted">
              Usa la que empieza igual que la dirección de las impresoras.
            </span>
          )}
        </>
      )}
    </section>
  )
}

function Devices({
  devices,
  own,
  onRemoveDevice,
}: {
  devices: StaffDevice[]
  own: string | null
  onRemoveDevice: (e: StaffDevice) => Promise<void>
}) {
  const [removing, setRemoving] = useState<string | null>(null)
  const [taken, setTaken] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <section aria-label="Equipos" className="flex flex-col gap-2">
      <PhoneAddress />
      <p className="text-muted">
        Cada celular, tablet o computador queda aquí la primera vez que alguien entra en él. Si se
        pierde o se lo roban, retíralo: deja de recibir el salón y nadie puede entrar en él.
      </p>
      {error && (
        <p className="text-alert-text" role="alert">
          {error}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {devices.map((e) => (
          <li
            key={e.id}
            className={`flex flex-col gap-2 rounded-xl border border-border px-4 py-3 ${e.revokedAt ? 'border-dashed bg-surface-2' : 'bg-surface'}`}
          >
            <span className="font-semibold">
              {e.name}
              <span className="font-normal text-muted">{` · ${DEVICE_TYPE[e.type] ?? e.type}`}</span>
              {e.id === own && <span className="font-normal text-muted"> · este</span>}
            </span>
            <span className="text-sm text-muted">
              {e.revokedAt
                ? `Retirado el ${when(e.revokedAt)}`
                : e.lastUsed
                  ? `Último uso: ${e.lastPerson ?? 'alguien'}, ${when(e.lastUsed)}`
                  : 'Sin uso todavía'}
            </span>
            {!e.revokedAt &&
              e.id !== own &&
              (removing === e.id ? (
                <Confirm
                  question={`Retirar ${e.name}: deja de sincronizar y nadie puede entrar en él. Lo que no haya enviado lo revisa un administrador.`}
                  yes="Sí, retirar"
                  taken={taken}
                  onCancel={() => setRemoving(null)}
                  onConfirm={async () => {
                    setTaken(true)
                    try {
                      await onRemoveDevice(e)
                      setRemoving(null)
                      setError(null)
                    } catch (x) {
                      setError(messageOf(x))
                    }
                    setTaken(false)
                  }}
                />
              ) : (
                <Button variant="secondary" onClick={() => setRemoving(e.id)}>
                  Retirar
                </Button>
              ))}
          </li>
        ))}
        {devices.length === 0 && <li className="text-muted">Todavía no hay equipos.</li>}
      </ul>
    </section>
  )
}

function StaffMemberPanel({
  person,
  data,
  isYou,
  local,
  onClose,
  onSave,
  onReset,
  onBlock,
}: {
  person: StaffMember | null
  data: StaffData
  isYou: boolean
  /** On the register PC: blocking and a new temporary password are done there (and the panel). */
  local: boolean
  onClose: () => void
  onSave: (
    b: StaffMemberDraft,
    extras?: { active?: boolean; regeneratePin?: boolean },
  ) => Promise<void>
  /** «Restablecer contraseña»: a temporary password for someone who signs in with email. */
  onReset: (person: StaffMember) => Promise<void>
  /** Block (with the reason) or unblock (task 1.11d). */
  onBlock: (person: StaffMember, reason: string | null) => Promise<void>
}) {
  // Someone's archived role is shown too, marked: otherwise none would appear selected.
  const roleOptions = data.roles.filter((r) => r.active || r.id === person?.roleId)
  const waiter = data.roles.find((r) => r.active && r.system && r.name === 'Mesero')
  const [initial] = useState<StaffMemberDraft>(() =>
    draftOf(person, waiter?.id ?? roleOptions[0]?.id ?? ''),
  )
  const [b, setB] = useState<StaffMemberDraft>(initial)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [taken, setTaken] = useState(false)
  const [confirming, setConfirming] = useState<
    'archive' | 'exit' | 'lose' | 'reset' | 'pin' | 'block' | null
  >(null)
  const [blockReason, setBlockReason] = useState('')
  const helpId = useId()
  const patch = (partial: Partial<StaffMemberDraft>) => setB((x) => ({ ...x, ...partial }))
  const issues = issuesOf(b, person, data.people, data.roles)
  const selectedRole = data.roles.find((r) => r.id === b.roleId)
  const requiresEmail = asksEmail(selectedRole)
  const dirty = JSON.stringify(b) !== JSON.stringify(initial)
  const losesManage = isYou && !selectedRole?.permissions.includes('manage_users')
  const givesEmail = newEmail(b, person)
  const signsInWithPin = person !== null && person.email === null && person.user === null
  const account = person ? accountState(person) : null
  const changesSignInMethod =
    person !== null &&
    (b.roleId !== person.roleId || b.signInMethod !== initial.signInMethod || givesEmail)
  /** Email chosen: a temporary password is suggested, so nobody has to make one up. */
  const withEmail = (): Partial<StaffMemberDraft> => ({
    signInMethod: 'email',
    password: b.password || temporaryPassword(),
  })

  const act = async (job: () => Promise<void>) => {
    setTaken(true)
    try {
      await job()
    } catch (e) {
      setError(messageOf(e))
      setAttempt((i) => i + 1)
      setTaken(false)
      setConfirming(null)
    }
  }
  const save = () => {
    if (issues.length > 0) {
      setError(issues.join('. '))
      setAttempt((i) => i + 1)
      return
    }
    if (losesManage && confirming !== 'lose') {
      setConfirming('lose')
      return
    }
    void act(() => onSave(b, person && !person.active ? { active: true } : {}))
  }
  const close = () => (dirty && confirming !== 'exit' ? setConfirming('exit') : onClose())
  const { lock } = useEditing()
  const selectRole = (r: StaffRole) =>
    patch({
      roleId: r.id,
      ...(asksEmail(r) && b.signInMethod === 'pin' ? withEmail() : {}),
    })

  return (
    <SidePanel
      opened
      title={person ? person.name : 'Persona nueva'}
      onClose={close}
      locked={lock && <LockNotice lock={lock} />}
      // Offline, what this PC does by itself still works (block, a temporary password for this PC,
      // ADR-019 and ADR-020) and leaving without saving too; what is saved in the cloud waits.
      lockFields={false}
      lockFooter={false}
      footer={
        <div className="flex flex-col gap-2">
          <p key={attempt} className="min-h-6 text-alert-text" role="alert">
            {error ?? ''}
          </p>
          {confirming === 'exit' ? (
            <Confirm
              question="Hay cambios sin guardar. ¿Salir sin guardarlos?"
              yes="Salir sin guardar"
              taken={false}
              onConfirm={onClose}
              onCancel={() => setConfirming(null)}
            />
          ) : confirming === 'lose' ? (
            <Confirm
              question="Vas a perder el acceso a Personal y roles. Solo otra persona administradora te lo puede devolver."
              yes="Sí, guardar"
              taken={taken}
              onConfirm={save}
              onCancel={() => setConfirming(null)}
            />
          ) : confirming === 'archive' && person ? (
            <Confirm
              question={`Archivar a ${person.name}: no podrá entrar hasta que la actives de nuevo.`}
              yes="Sí, archivar"
              taken={taken}
              onConfirm={() => void act(() => onSave(b, { active: false }))}
              onCancel={() => setConfirming(null)}
            />
          ) : confirming === 'block' && person ? (
            <div className="flex flex-col gap-2 rounded-xl bg-alert-soft p-3" role="alertdialog">
              <label className="flex flex-col gap-1">
                <span className="font-semibold text-alert-text">Motivo del bloqueo</span>
                <input
                  className={fieldClass}
                  value={blockReason}
                  maxLength={200}
                  placeholder="Por qué no puede entrar"
                  // biome-ignore lint/a11y/noAutofocus: «Bloquear» was tapped precisely to write it
                  autoFocus
                  onChange={(e) => setBlockReason(e.target.value)}
                />
              </label>
              <p className="text-alert-text">
                {`¿Seguro? Se cierran ya sus sesiones en todos los equipos y no podrá entrar, ni con PIN ni con correo, hasta que la desbloquees.`}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="danger"
                  className="flex-1"
                  disabled={taken || blockReason.trim() === ''}
                  onClick={() => void act(() => onBlock(person, blockReason.trim()))}
                >
                  {blockReason.trim() === '' ? 'Escribe el motivo' : 'Sí, bloquear'}
                </Button>
                <Button className="flex-1" onClick={() => setConfirming(null)}>
                  No
                </Button>
              </div>
            </div>
          ) : confirming === 'pin' && person ? (
            <Confirm
              question={newPinQuestion(person.name)}
              yes="Sí, darle uno nuevo"
              taken={taken}
              onConfirm={() => void act(() => onSave(b, { regeneratePin: true }))}
              onCancel={() => setConfirming(null)}
            />
          ) : confirming === 'reset' && person ? (
            <Confirm
              question={`Darle a ${person.name} una contraseña temporal nueva. Con internet reemplaza su contraseña de Faro, también en el panel; sin internet sirve solo en este PC de caja.`}
              yes="Sí, darle una"
              taken={taken}
              onConfirm={() => void act(() => onReset(person))}
              onCancel={() => setConfirming(null)}
            />
          ) : (
            <>
              <Button variant="main" large disabled={taken || lock !== null} onClick={save}>
                {person && !person.active ? 'Volver a activar' : 'Guardar'}
              </Button>
              {person?.active && signsInWithPin && b.signInMethod === 'pin' && (
                <Button disabled={taken || lock !== null} onClick={() => setConfirming('pin')}>
                  Nuevo PIN
                </Button>
              )}
              {local && person?.active && person.email !== null && !isYou && !givesEmail && (
                <Button disabled={taken} icon="key" onClick={() => setConfirming('reset')}>
                  Restablecer contraseña
                </Button>
              )}
            </>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <Editable lock={lock} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1">
            <span className="font-semibold">Nombre</span>
            <input
              className={fieldClass}
              value={b.name}
              maxLength={60}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </label>

          <p className="-mb-2 font-semibold" aria-hidden="true">
            Rol
          </p>
          <Group label="Rol" single className="flex flex-wrap items-center gap-2">
            {roleOptions.map((r) => (
              <Option key={r.id} radio selected={b.roleId === r.id} onChoose={() => selectRole(r)}>
                {r.active ? roleName(r.name) : `${roleName(r.name)} (archivado)`}
              </Option>
            ))}
          </Group>

          <p className="-mb-2 font-semibold" aria-hidden="true">
            Cómo entra
          </p>
          <Group label="Cómo entra" single className="flex flex-col gap-2">
            {!requiresEmail && (
              <Option
                shape="card"
                radio
                selected={b.signInMethod === 'pin'}
                detail="Meseros y supervisores: desde su celular"
                onChoose={() => patch({ signInMethod: 'pin' })}
              >
                Con su PIN
              </Option>
            )}
            <Option
              shape="card"
              radio
              selected={b.signInMethod === 'email'}
              detail="Caja, administración del sistema y reportes: su cuenta de Faro, la misma en la caja y en el panel"
              onChoose={() => patch(withEmail())}
            >
              Con su correo
            </Option>
            {usernameOption(initial) && (
              <Option
                shape="card"
                radio
                selected={b.signInMethod === 'username'}
                detail={USERNAME_DETAIL}
                onChoose={() => patch({ signInMethod: 'username' })}
              >
                {usernameOption(initial)}
              </Option>
            )}
            {requiresEmail && (
              <p className="text-sm text-muted">
                {`El rol ${roleName(selectedRole?.name ?? '')} cobra, maneja la caja, configura o ve los reportes: se entra con correo y no tiene PIN.`}
              </p>
            )}
            {person?.email && b.signInMethod === 'pin' && (
              <p className="rounded-xl bg-alert-soft p-3 text-alert-text">
                Al guardar se quita su correo de esta caja: desde entonces entra solo con su PIN.
              </p>
            )}
          </Group>

          {b.signInMethod === 'email' && (
            <>
              <label className="flex flex-col gap-1">
                <span className="font-semibold">Correo</span>
                <input
                  className={fieldClass}
                  type="email"
                  inputMode="email"
                  value={b.email}
                  maxLength={254}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => patch({ email: e.target.value })}
                  onBlur={() => patch({ email: b.email.trim().toLowerCase() })}
                />
                <span className="text-sm text-muted">
                  El de su cuenta de Faro. La caja puede usar uno compartido, como
                  caja@turestaurante.co.
                </span>
              </label>
              {givesEmail ? (
                <TemporaryPasswordField
                  value={b.password}
                  helpId={helpId}
                  onChange={(password) => patch({ password })}
                  onAnother={() => patch({ password: temporaryPassword() })}
                />
              ) : (
                account && (
                  <div className="flex flex-col items-start gap-1">
                    <AccountStatus account={account} />
                    {isYou && (
                      <p className="text-sm text-muted">
                        Tu contraseña la cambias en Mi cuenta → Cambiar contraseña.
                      </p>
                    )}
                  </div>
                )
              )}
            </>
          )}
          {b.signInMethod === 'username' && account && (
            <p className="rounded-xl bg-progress-soft p-3 text-progress-text">{account.detail}</p>
          )}
          {changesSignInMethod && (
            <p className="text-sm text-muted">
              {isYou
                ? 'Al guardar tendrás que volver a entrar.'
                : 'Si está trabajando, al guardar tendrá que volver a entrar.'}
            </p>
          )}
        </Editable>
        {person?.active && person.blocked && (
          <div className="flex flex-col items-start gap-2 rounded-xl bg-alert-soft p-3 text-alert-text">
            <p className="font-semibold">{`Bloqueada: «${person.blocked.reason}»`}</p>
            <p className="text-sm">
              {`La bloqueó ${person.blocked.byName ?? 'alguien'} el ${new Date(person.blocked.at).toLocaleString('es-CO', { dateStyle: 'medium', timeStyle: 'short' })}. No puede entrar hasta que la desbloquees.`}
            </p>
            {local && !isYou && confirming === null && (
              // Undoing a block harms nobody: it goes direct (it is undone by blocking again).
              <Button disabled={taken} onClick={() => void act(() => onBlock(person, null))}>
                Desbloquear
              </Button>
            )}
          </div>
        )}
        {person?.active && !isYou && confirming === null && (
          <div className="mt-4 flex flex-wrap gap-2">
            {local && !person.blocked && (
              <Button
                variant="danger"
                onClick={() => {
                  setBlockReason('')
                  setConfirming('block')
                }}
              >
                Bloquear
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={lock !== null}
              onClick={() => setConfirming('archive')}
            >
              Archivar
            </Button>
          </div>
        )}
        {local && person?.active && !isYou && !person.blocked && confirming === null && (
          <p className="text-sm text-muted">
            Bloquear es para un problema del momento: cierra sus sesiones y no la deja entrar hasta
            desbloquearla. Archivar es para quien ya no trabaja aquí.
          </p>
        )}
        {!local && person?.active && !isYou && confirming === null && (
          <p className="text-sm text-muted">{PANEL_STAFF_NOTE}</p>
        )}
      </div>
    </SidePanel>
  )
}

function RolePanel({
  role,
  isTheirs,
  onClose,
  onSave,
}: {
  role: StaffRole | null
  /** Whether the editor has this role. */
  isTheirs: boolean
  onClose: () => void
  onSave: (r: {
    id?: string
    name: string
    permissions: string[]
    active?: boolean
  }) => Promise<void>
}) {
  // A built-in role is not renamed: the admin's name from before is shown as it is now called.
  const [name, setName] = useState(role ? (role.system ? roleName(role.name) : role.name) : '')
  const [permissions, setPermissions] = useState<Set<string>>(
    () => new Set(role?.permissions ?? []),
  )
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [taken, setTaken] = useState(false)
  const [confirming, setConfirming] = useState<'archive' | 'exit' | 'lose' | null>(null)
  const dirty =
    name !== (role ? (role.system ? roleName(role.name) : role.name) : '') ||
    [...permissions].sort().join() !== [...(role?.permissions ?? [])].sort().join()

  const toggle = (p: string) =>
    setPermissions((current) => {
      const fresh = new Set(current)
      if (fresh.has(p)) fresh.delete(p)
      else fresh.add(p)
      return fresh
    })
  const act = async (active?: boolean) => {
    setTaken(true)
    try {
      await onSave({
        ...(role ? { id: role.id } : {}),
        // The hub does not rename a built-in role: it gets back the name it has.
        name: role?.system ? role.name : name.trim(),
        permissions: [...permissions],
        ...(active === undefined ? {} : { active }),
      })
    } catch (e) {
      setError(messageOf(e))
      setAttempt((i) => i + 1)
      setTaken(false)
    }
  }
  const save = () => {
    if (!name.trim()) {
      setError('Escribe el nombre del rol')
      setAttempt((i) => i + 1)
      return
    }
    if (isTheirs && !permissions.has('manage_users') && confirming !== 'lose') {
      setConfirming('lose')
      return
    }
    void act(role && !role.active ? true : undefined)
  }
  const close = () => (dirty && confirming !== 'exit' ? setConfirming('exit') : onClose())
  const { lock } = useEditing()

  return (
    <SidePanel
      opened
      title={role ? `Rol ${roleName(role.name)}` : 'Rol nuevo'}
      onClose={close}
      locked={lock && <LockNotice lock={lock} />}
      footer={
        <div className="flex flex-col gap-2">
          <p key={attempt} className="min-h-6 text-alert-text" role="alert">
            {error ?? ''}
          </p>
          {confirming === 'exit' ? (
            <Confirm
              question="Hay cambios sin guardar. ¿Salir sin guardarlos?"
              yes="Salir sin guardar"
              taken={false}
              onConfirm={onClose}
              onCancel={() => setConfirming(null)}
            />
          ) : confirming === 'lose' ? (
            <Confirm
              question="Es tu rol: vas a perder el acceso a Personal y roles. Solo otra persona administradora te lo puede devolver."
              yes="Sí, guardar"
              taken={taken}
              onConfirm={save}
              onCancel={() => setConfirming(null)}
            />
          ) : confirming === 'archive' && role ? (
            <Confirm
              question={`Archivar el rol ${role.name}: ya no se podrá elegir para nadie.`}
              yes="Sí, archivar"
              taken={taken}
              onConfirm={() => void act(false)}
              onCancel={() => setConfirming(null)}
            />
          ) : (
            <Button variant="main" large disabled={taken} onClick={save}>
              {role && !role.active ? 'Volver a activar' : 'Guardar'}
            </Button>
          )}
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        <label className="flex flex-col gap-1">
          <span className="font-semibold">Nombre</span>
          <input
            className={fieldClass}
            value={name}
            maxLength={60}
            disabled={role?.system}
            onChange={(e) => setName(e.target.value)}
          />
          {role?.system && (
            <span className="text-sm text-muted">
              Es de fábrica: no se renombra ni se archiva, pero sus permisos sí se cambian.
            </span>
          )}
        </label>
        {role && role.people > 0 && (
          <p className="text-sm text-muted">
            {`Los cambios valen para ${role.people === 1 ? 'la persona' : `las ${role.people} personas`} con este rol. Si ya están trabajando, deben volver a entrar para ver los botones nuevos.`}
          </p>
        )}
        {ROLE_NOTES.map((note) => (
          <p key={note} className="text-sm text-muted">
            {note}
          </p>
        ))}
        {PERMISSION_GROUPS.map((g) => (
          <fieldset key={g.group} className="flex flex-col gap-1">
            <legend className="mb-1 font-semibold">{g.group}</legend>
            {g.note && <p className="mb-1 text-sm text-muted">{g.note}</p>}
            {g.permissions.map((p) => (
              <label key={p.permission} className="flex min-h-12 items-center gap-3">
                <input
                  type="checkbox"
                  className="size-6"
                  checked={permissions.has(p.permission)}
                  onChange={() => toggle(p.permission)}
                />
                <span>{p.name}</span>
              </label>
            ))}
          </fieldset>
        ))}
        {role && !role.system && role.active && confirming === null && (
          <Button variant="danger" className="mt-2" onClick={() => setConfirming('archive')}>
            Archivar el rol
          </Button>
        )}
      </div>
    </SidePanel>
  )
}
