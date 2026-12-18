import { newId } from '@pos/core'
import type { CopyContent } from '../copies'
import type { PhotoBucket } from '../photos'
import type { TestHub, World } from './world'

// A location's copy as a hub from before 1.11b uploads it (format 2), for the tests of the records
// (task 1.11b): the restaurant, its location, an admin role and a factory Cashier, a person, a tax,
// a station, a category with a product, a zone with a table and a printer.

export const T0 = '2026-10-01T12:00:00.000Z'

type Row = Record<string, string | number | null>

const common = (restaurantId: string, at = T0): Row => ({
  restaurant_id: restaurantId,
  created_at: at,
  updated_at: at,
  version: 1,
  user_id: null,
  device_id: null,
  active: 1,
})

export interface CopyIds {
  restaurantId: string
  locationId: string
  adminRole: string
  cashierRole: string
  admin: string
  tax: string
  station: string
  category: string
  product: string
  zone: string
  table: string
  printer: string
  /** The id of each role's permission row, the same in every copy built from these ids. */
  permissionIds: Map<string, string>
}

export function copyIds(restaurantId: string, locationId: string): CopyIds {
  return {
    restaurantId,
    locationId,
    adminRole: newId(),
    cashierRole: newId(),
    admin: newId(),
    tax: newId(),
    station: newId(),
    category: newId(),
    product: newId(),
    zone: newId(),
    table: newId(),
    printer: newId(),
    permissionIds: new Map(),
  }
}

const permissionId = (ids: CopyIds, role: string, permission: string) => {
  const key = `${role}:${permission}`
  let id = ids.permissionIds.get(key)
  if (!id) {
    id = newId()
    ids.permissionIds.set(key, id)
  }
  return id
}

/** The copy; `edit` changes rows before it is built (another price, another name…). */
export function copyOf(
  ids: CopyIds,
  options: {
    adminPermissions?: string[]
    cashierPermissions?: { permission: string; active: 0 | 1 }[]
    price?: number
    productName?: string
    productAt?: string
    config?: Record<string, unknown>
    pinSalt?: string | null
    extraProducts?: { id: string; name: string; at?: string }[]
  } = {},
): CopyContent {
  const c = (at?: string) => common(ids.restaurantId, at)
  const permissions = options.adminPermissions ?? [
    'manage_users',
    'edit_catalog',
    'edit_prices',
    'manage_devices',
    'remote_access',
  ]
  return {
    format: 2,
    catalog_version: 10,
    tables: {
      restaurants: [
        {
          ...c(),
          id: ids.restaurantId,
          restaurant_id: ids.restaurantId,
          name: 'Restaurante de prueba',
          nit: null,
          config: JSON.stringify({
            suggested_tip: 1000,
            pre_bill_printer_id: ids.printer,
            ...options.config,
          }),
          pin_salt: options.pinSalt === undefined ? 'c2FsdC1kZS1wcnVlYmEtMTIz' : options.pinSalt,
        },
      ],
      locations: [
        { ...c(), id: ids.locationId, name: 'Sede', address: null, time_zone: 'America/Bogota' },
      ],
      zones: [
        {
          ...c(),
          id: ids.zone,
          location_id: ids.locationId,
          name: 'Salón',
          level: 1,
          position: 0,
        },
      ],
      dining_tables: [
        {
          ...c(),
          id: ids.table,
          zone_id: ids.zone,
          name: 'Mesa 1',
          x: 0,
          y: 0,
          width: 1,
          height: 1,
          rotation: 0,
          shape: 'square',
          capacity: 4,
        },
      ],
      roles: [
        {
          ...c(),
          id: ids.adminRole,
          name: 'Administrador del sistema',
          system: 1,
          hidden: 0,
          system_key: 'admin',
        },
        {
          ...c(),
          id: ids.cashierRole,
          name: 'Cajero',
          system: 1,
          hidden: 0,
          system_key: 'cashier',
        },
      ],
      role_permissions: [
        ...permissions.map((permission) => ({
          ...c(),
          id: permissionId(ids, ids.adminRole, permission),
          role_id: ids.adminRole,
          permission,
        })),
        ...(options.cashierPermissions ?? [{ permission: 'take_order', active: 1 as const }]).map(
          (p) => ({
            ...c(),
            id: permissionId(ids, ids.cashierRole, p.permission),
            role_id: ids.cashierRole,
            permission: p.permission,
            active: p.active,
          }),
        ),
      ],
      users: [
        {
          ...c(),
          id: ids.admin,
          name: 'Ana Admin',
          role_id: ids.adminRole,
          screen: 0,
          blocked_at: null,
          blocked_by: null,
          blocked_reason: null,
        },
      ],
      taxes: [{ ...c(), id: ids.tax, name: 'INC 8 %', type: 'inc', rate: 800 }],
      stations: [{ ...c(), id: ids.station, name: 'Cocina', position: 0 }],
      categories: [
        {
          ...c(),
          id: ids.category,
          name: 'Platos',
          position: 0,
          station_id: ids.station,
          photo: null,
        },
      ],
      products: [
        {
          ...c(options.productAt),
          id: ids.product,
          category_id: ids.category,
          name: options.productName ?? 'Pizza',
          description: null,
          price: options.price ?? 30000,
          tax_id: ids.tax,
          favorite: 0,
          photo: null,
        },
        ...(options.extraProducts ?? []).map((p) => ({
          ...c(p.at),
          id: p.id,
          category_id: ids.category,
          name: p.name,
          description: null,
          price: 10000,
          tax_id: ids.tax,
          favorite: 0,
          photo: null,
        })),
      ],
      printers: [
        {
          ...c(),
          id: ids.printer,
          name: 'Cocina',
          connection: 'network',
          address: '192.168.1.50',
          port: 9100,
          width: 80,
          code_page: 'pc850',
          fallback_id: null,
          station_ids: JSON.stringify([ids.station]),
        },
      ],
      catalog_changes: [],
    },
    credentials: [
      {
        user_id: ids.admin,
        pin_hash: null,
        pin_generated_at: null,
        current: 1,
        username: null,
        password_hash: 'scrypt$4$8$1$c2FsdC1kZS1wcnVlYmEx$aGFzaC1kZS1wcnVlYmEtMTIzNDU2',
        password_changed_at: T0,
        email: 'ana@prueba.co',
        account_link: 'linked',
        must_change_password: 0,
        cloud_password_at: T0,
      },
    ],
  } as CopyContent
}

/** Uploads the copy as a hub from before 1.11b would (`PUT /v1/snapshots/copy`). */
export async function putCopy(m: World, h: TestHub, content: CopyContent, fingerprint = newId()) {
  const r = await m.request('PUT', '/v1/snapshots/copy', { fingerprint, content }, h.credential)
  if (r.status !== 204) throw new Error(`copy refused: ${r.status} ${await r.text()}`)
}

/** An R2 bucket in memory: what the Worker uses of it (`put` and `get`), never listed. */
export class MemoryBucket implements PhotoBucket {
  readonly objects = new Map<string, { bytes: Uint8Array; etag: string; type?: string }>()
  puts = 0

  async put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
    this.puts++
    const etag = `"${key.length}-${value.length}-${this.puts}"`
    this.objects.set(key, {
      bytes: new Uint8Array(value),
      etag,
      type: options?.httpMetadata?.contentType,
    })
    return { httpEtag: etag }
  }

  async get(key: string) {
    const o = this.objects.get(key)
    return o ? { body: o.bytes, httpEtag: o.etag, size: o.bytes.length } : null
  }
}
