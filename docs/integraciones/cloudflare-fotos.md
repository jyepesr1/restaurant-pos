# Cloudflare R2: fotos de productos en la nube (tarea 1.11c-3)

Fecha de consulta: 18-dic-2026. Todo viene de documentación oficial enlazada; lo que no está documentado se dice.

## Volumen de referencia (supuestos del encargo, no de Cloudflare)

100 fotos por restaurante, 100 a 300 KB cada una: 10 a 30 MB por restaurante. Para 100 restaurantes: 1 a 3 GB y 10 000 objetos.

## 1. R2 desde el Worker

### Binding y operaciones

[Referencia de la API de Workers](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/):

- `put(key, value, options?)`: guarda y devuelve un `R2Object`; si falla una precondición devuelve `null`. Acepta `ReadableStream` (de longitud conocida), `ArrayBuffer`, `ArrayBufferView`, `string`, `null` o `Blob`. Opciones: `httpMetadata` (por ejemplo tipo de contenido y `Cache-Control`), `customMetadata`, `onlyIf`, y un hash de integridad (`md5`, `sha1`, `sha256`, `sha384` o `sha512`; solo uno por llamada).
- `get(key, options?)`: devuelve `R2ObjectBody` (con `body` como `ReadableStream`), o `null` si no existe. Con `onlyIf` (`etagMatches`, `etagDoesNotMatch`...) y condición fallida devuelve el objeto sin cuerpo, lo que baja la latencia.
- `head(key)`, `delete(key | keys[])` (hasta 1 000 claves por llamada) y `list(options?)` (hasta 1 000 entradas por llamada).
- `httpEtag` (etag entre comillas) es lo que Cloudflare recomienda para el encabezado `ETag`; `writeHttpMetadata(headers)` copia los metadatos HTTP guardados a la respuesta.

### Límites

[Límites de R2](https://developers.cloudflare.com/r2/platform/limits/):

- Almacenamiento y objetos por bucket: ilimitados.
- Objeto: 5 TiB (4,995 TiB); subida en una sola petición: 5 GiB. Muy por encima de una foto de 300 KB.
- Clave: 1 024 bytes. Metadatos del objeto: 8 192 bytes.
- Escrituras a la misma clave: 1 por segundo; más rápido devuelve HTTP 429. Irrelevante salvo que se suba la misma foto en paralelo.
- Operaciones de administración de buckets: 50 por segundo por bucket (no aplica a leer o escribir objetos).
- Buckets por cuenta: 1 000 000 por defecto (100 000 incluidos). No hace falta un bucket por restaurante: un solo bucket con prefijo `restaurantId/...` en la clave.

### Plan gratuito y costo

[Precios de R2](https://developers.cloudflare.com/r2/pricing/), almacenamiento Standard:

| Concepto | Valor |
|---|---|
| Gratis al mes | 10 GB-mes de almacenamiento, 1 M de operaciones Clase A, 10 M de Clase B (solo Standard) |
| Almacenamiento | 0,0185 USD/GB-mes para suscripciones nuevas desde 1-ene-2027; las existentes pagan 0,015 USD hasta el 15-mar-2027 |
| Clase A (por ejemplo `PutObject`, `ListObjects`) | 4,50 USD por millón |
| Clase B (por ejemplo `GetObject`, `HeadObject`) | 0,36 USD por millón |
| Salida de datos (egress) | Sin cargo |

Estimación (mis supuestos): 1 a 3 GB entran en los 10 GB gratis; 10 000 `put` iniciales y unos cientos de miles de `get` al mes caben en las cuotas gratis. En estas escalas el costo de R2 es 0 USD; solo queda el mínimo de la cuenta Workers Paid, que ya existe. La página de precios no aclara si el plan gratuito de R2 requiere una cuenta aparte de Workers Paid: confirmar al crear el bucket.

## 2. Servir las fotos al panel con caché y sin listado público

### Privacidad

- Los buckets son privados por defecto; hay que activar explícitamente el acceso público, sea por dominio propio o por `r2.dev` ([buckets públicos](https://developers.cloudflare.com/r2/buckets/public-buckets/)).
- `r2.dev` es para pruebas y tiene límite de tasa; no usar en producción ([límites de R2](https://developers.cloudflare.com/r2/platform/limits/)).
- Los buckets públicos «no permiten listar el contenido en la raíz del dominio» ([buckets públicos](https://developers.cloudflare.com/r2/buckets/public-buckets/)).
- La página consultada no dice nada sobre bindings de Workers y su privacidad. Lo que sí dice: el bucket es privado salvo opt-in. Un binding solo lo puede usar el código del Worker, por lo que mantener el bucket privado y servir desde el Worker equivale a que nadie lista ni descarga fuera de nuestras rutas (inferencia, confirmar en pruebas).

### Patrón recomendado

1. Bucket privado. El Worker expone `GET /v1/photos/<restaurantId>/<photoId>` que usa `env.BUCKET.get(...)`. No hay ruta que llame `list` hacia el exterior, así que no se puede listar.
2. La ruta exige sesión (panel) o credencial del hub y comprueba que el `restaurantId` sea el del usuario. Las fotos no son secretas, pero con un ID de tipo ULID tampoco son adivinables. Si se decide dejarlas sin sesión, basta el ID imposible de adivinar; es una decisión de producto, no una exigencia técnica de Cloudflare.
3. Respuesta con `ETag` (`httpEtag`) y `Cache-Control` (por ejemplo `immutable` si la clave incluye el hash o la versión de la foto). Con la clave por contenido, una foto nueva es una clave nueva y nunca hay que invalidar.
4. Caché del Worker: la Cache API (`caches.default`) guarda por centro de datos, no replica, y solo funciona en dominios propios (el Worker en un dominio personalizado), no en el editor del panel de Cloudflare ([Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/)). La página no confirma si `workers.dev` la soporta: «Workers deployed to custom domains have access to functional cache operations». Validar que `faro-api` tenga dominio propio. Además el navegador cachea con `Cache-Control`; con `onlyIf`/`If-None-Match` se evita bajar el cuerpo.
5. Una respuesta que depende de la sesión no debe guardarse en caché compartida sin cuidado (la Cache API cuya clave es solo la URL ignoraría la sesión). Si la ruta exige sesión, usar solo caché del navegador (`private`), o validar la sesión antes de `cache.match`. Es una decisión a tomar al implementar.
6. Para el PC de caja nuevo: un endpoint de manifiesto en Postgres (lista de fotos por sede con su clave, tamaño y hash) y descarga de cada una por la ruta anterior. Así nunca se usa `list` de R2 (que es Clase A y de 1 000 entradas por llamada).

### URL firmadas

R2 documenta URL prefirmadas por la API compatible con S3 (no la consulté a fondo: no hace falta con el patrón del Worker). Se anota como alternativa si algún día se quiere que el navegador baje directo de R2.

## 3. Postgres (Neon) como `bytea`

[Planes de Neon](https://neon.com/docs/introduction/plans) (página con fecha 18-dic-2026):

- Almacenamiento: 0,35 USD/GB-mes en Launch y Scale, sin cuota incluida. 1 a 3 GB serían 0,35 a ~1,05 USD/mes; el plan Free incluye 1 GB por proyecto.
- Transferencia de salida: 500 GB por proyecto al mes incluidos y 0,09 USD/GB adicional, compartida entre Postgres, Object Storage y Functions (Free: 5 GB, y al excederlos se suspende el cómputo).
- Historial de restauración instantánea: 0,20 USD/GB-mes; instantáneas manuales: 0,09 USD/GB-mes; las fotos entrarían en ellas.
- Límites de tamaño de fila y de `bytea` de Postgres: no los consulté en esta investigación; el desempeño de enviar binarios por Hyperdrive con `pg` desde un Worker no está documentado en lo que leí.
- Neon también ofrece Object Storage (0,023 USD/GB-mes en Launch, sin cuota incluida; Free incluye 5 GB por proyecto) según la misma página de planes. No lo investigué: es otra opción que no está en Cloudflare, y mantendría el binario fuera de las tablas.

Observaciones:
- Costo absoluto pequeño con cualquiera. La diferencia no es el precio.
- `bytea` en la misma base que los eventos: cada lectura pasa por Hyperdrive y por el pool de conexiones del Worker; las copias y restauraciones de la base crecen con las fotos; el panel gasta conexiones para mostrar imágenes.
- Con R2 no hay cargo por salida y el Worker sirve el binario sin tocar la base.

## 4. Recomendación

**R2, un solo bucket privado, claves `restaurants/<restaurantId>/photos/<hash>.<ext>`**, servido por una ruta del Worker con `ETag` y `Cache-Control` largo (`immutable` por usar el hash en la clave). Postgres guarda solo el manifiesto (clave, hash, tamaño, producto). El PC de caja nuevo baja el manifiesto y luego cada foto por esa ruta.

Motivos: costo 0 USD a esta escala (cuotas gratuitas de R2), salida sin cargo, no recarga Postgres ni Hyperdrive, y el Worker ya tiene el patrón de binding. `bytea` solo si se quiere una sola base y se acepta el crecimiento de copias y el uso de conexiones; costaría unos centavos o 1 USD al mes, no es el problema.

### Por validar

- Que la cuenta pueda crear el bucket y que las cuotas gratuitas de R2 apliquen con Workers Paid (la página de precios no lo aclara).
- Que `faro-api` esté en un dominio propio, para que la Cache API funcione.
- Si el panel exigirá sesión para ver las fotos (decisión de producto).
- Que la subida desde el hub (limitada a ~300 KB) pase por el Worker sin problemas de tamaño: el límite de cuerpo de petición de Workers no lo consulté.
- Revisar con Cloudflare si el precio de 0,0185 USD/GB-mes desde enero de 2027 sigue vigente cuando se despliegue.

## Enlaces

- [API de R2 en Workers](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
- [Límites de R2](https://developers.cloudflare.com/r2/platform/limits/)
- [Precios de R2](https://developers.cloudflare.com/r2/pricing/)
- [Buckets públicos de R2](https://developers.cloudflare.com/r2/buckets/public-buckets/)
- [Cache API de Workers](https://developers.cloudflare.com/workers/runtime-apis/cache/)
- [Planes y precios de Neon](https://neon.com/docs/introduction/plans)
