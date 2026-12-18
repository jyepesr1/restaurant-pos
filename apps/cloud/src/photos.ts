import { inRestaurant } from './cloud'
import type { Sql } from './sql'

// Product photos in R2 (task 1.11b, docs/integraciones/cloudflare-fotos.md). One private bucket;
// each photo under `restaurants/<restaurantId>/photos/<name>`, where the name is the fingerprint of
// its content (the same as the hub's `savePhoto`), so a new photo is a new name and whoever has
// one keeps it forever. The bucket is never listed: what exists is the `photos` table. Seeing a
// photo asks for a session of that restaurant (the panel's) or its hub's credential: the menu is
// not published, and the names, although unguessable, are not treated as passwords.

/** What the Worker uses of the R2 binding (`env.PHOTOS`); in the tests, a bucket in memory. */
export interface PhotoBucket {
  put(
    key: string,
    value: Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<{ httpEtag: string } | null>
  get(key: string): Promise<{
    body: ReadableStream | Uint8Array
    httpEtag: string
    size: number
  } | null>
}

/** Size limit of a photo (the app shrinks them to about 100 KB). */
export const MAX_PHOTO_BYTES = 1024 * 1024

export const PHOTO_NAME = /^[a-f0-9]{24}\.(webp|jpg|png)$/

const MIME = { webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png' } as const
type Extension = keyof typeof MIME

/** What the first bytes say the file is (not what it claims to be). */
function extensionOf(b: Uint8Array): Extension | null {
  const text = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to))
  if (b.length >= 12 && text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (png.every((x, i) => b[i] === x)) return 'png'
  return null
}

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((x) => x.toString(16).padStart(2, '0')).join('')

/** The photo's name: the first 24 hex digits of its SHA-256, and its type. */
export async function photoNameOf(bytes: Uint8Array): Promise<string | { invalid: string }> {
  if (bytes.length === 0) return { invalid: 'La foto está vacía' }
  if (bytes.length > MAX_PHOTO_BYTES) return { invalid: 'La foto pesa más de 1 MB' }
  const extension = extensionOf(bytes)
  if (!extension) return { invalid: 'El archivo no es una imagen WebP, JPEG o PNG' }
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return `${hex(digest).slice(0, 24)}.${extension}`
}

/** A `data:image/…;base64,…` (what the panel sends) as bytes. */
export function bytesOfDataUrl(image: unknown): Uint8Array | null {
  if (typeof image !== 'string') return null
  const parts = /^data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+/=]+)$/.exec(image)
  if (!parts) return null
  try {
    const raw = atob(parts[2] as string)
    return Uint8Array.from(raw, (c) => c.charCodeAt(0))
  } catch {
    return null
  }
}

const keyOf = (restaurantId: string, name: string) => `restaurants/${restaurantId}/photos/${name}`

export class Photos {
  private readonly sql: Sql
  private readonly bucket: PhotoBucket | undefined
  private readonly clock: () => Date

  constructor(sql: Sql, bucket: PhotoBucket | undefined, clock: () => Date = () => new Date()) {
    this.sql = sql
    this.bucket = bucket
    this.clock = clock
  }

  get available(): boolean {
    return this.bucket !== undefined
  }

  /**
   * Saves a photo of the restaurant (from its hub or from the panel). With `expectedName` (the hub
   * says the name it has), the content must give that name. Saving it again changes nothing.
   */
  async save(
    restaurantId: string,
    bytes: Uint8Array,
    by: { hubId?: string | null; userId?: string | null },
    expectedName?: string,
  ): Promise<{ ok: true; name: string } | { ok: false; status: 400 | 503; message: string }> {
    if (!this.bucket)
      return { ok: false, status: 503, message: 'Las fotos no están disponibles en la nube' }
    const name = await photoNameOf(bytes)
    if (typeof name !== 'string') return { ok: false, status: 400, message: name.invalid }
    if (expectedName !== undefined && expectedName !== name)
      return { ok: false, status: 400, message: 'La foto no corresponde a su nombre' }
    const known = await this.etag(restaurantId, name)
    if (known) return { ok: true, name }
    const extension = name.split('.').pop() as Extension
    const stored = await this.bucket.put(keyOf(restaurantId, name), bytes, {
      httpMetadata: { contentType: MIME[extension] },
    })
    if (!stored) return { ok: false, status: 503, message: 'No se pudo guardar la foto' }
    await inRestaurant(this.sql, restaurantId, (tx) =>
      tx.query(
        `INSERT INTO photos (restaurant_id, name, bytes, etag, uploaded_at, hub_id, user_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (restaurant_id, name) DO NOTHING`,
        [
          restaurantId,
          name,
          bytes.length,
          stored.httpEtag,
          this.clock().toISOString(),
          by.hubId ?? null,
          by.userId ?? null,
        ],
      ),
    )
    return { ok: true, name }
  }

  /** The photo's ETag, if the restaurant has it (the manifest, not the bucket). */
  async etag(restaurantId: string, name: string): Promise<string | null> {
    if (!PHOTO_NAME.test(name)) return null
    const [row] = await inRestaurant(
      this.sql,
      restaurantId,
      (tx) =>
        tx.query<{ etag: string }>(
          'SELECT etag FROM photos WHERE restaurant_id = $1 AND name = $2',
          [restaurantId, name],
        ),
      { readOnly: true },
    )
    return row?.etag ?? null
  }

  /** The names of the restaurant's photos (for a hub that checks which it is missing). */
  async names(restaurantId: string): Promise<string[]> {
    const rows = await inRestaurant(
      this.sql,
      restaurantId,
      (tx) =>
        tx.query<{ name: string }>(
          'SELECT name FROM photos WHERE restaurant_id = $1 ORDER BY name',
          [restaurantId],
        ),
      { readOnly: true },
    )
    return rows.map((r) => r.name)
  }

  /**
   * The photo as an HTTP answer: with its ETag, cached a year by whoever saw it (it never changes:
   * a new photo is a new name) and never by a shared cache. `If-None-Match` equal: 304.
   */
  async serve(restaurantId: string, name: string, ifNoneMatch: string | null): Promise<Response> {
    const etag = this.bucket ? await this.etag(restaurantId, name) : null
    const headers = {
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    }
    if (!etag || !this.bucket)
      return new Response(JSON.stringify({ error: 'not_found', message: 'Esa foto no existe' }), {
        status: 404,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      })
    if (ifNoneMatch?.split(',').some((t) => t.trim() === etag))
      return new Response(null, { status: 304, headers: { ...headers, etag } })
    const object = await this.bucket.get(keyOf(restaurantId, name))
    if (!object)
      return new Response(JSON.stringify({ error: 'not_found', message: 'Esa foto no existe' }), {
        status: 404,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      })
    const extension = name.split('.').pop() as Extension
    return new Response(object.body as ConstructorParameters<typeof Response>[0], {
      status: 200,
      headers: { ...headers, etag: object.httpEtag, 'content-type': MIME[extension] },
    })
  }
}
