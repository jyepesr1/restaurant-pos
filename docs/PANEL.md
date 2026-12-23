# Panel del dueño en la nube (tarea 1.11c, [ADR-017](DECISIONES.md#adr-017--panel-del-dueño-en-la-nube-en-vivo-y-con-acciones-a-distancia))

Contrato entre el hub, la nube y el panel. Los nombres de rutas, campos y tablas van en inglés (ADR-010).

La tarea se hace en tres partes:

| Parte | Qué trae |
|---|---|
| **1.11c-1** | Entrar al panel; tablero del día y todos los reportes. El panel consulta cada 15 s |
| **1.11c-2** | En vivo con Durable Object: salón, cocina, caja, alertas y «sin noticias del local» |
| **1.11c-3** | Cualquier período (resúmenes por día operativo), marca de demora en el Salón, «Cajas abiertas» en Hoy; las fotos de los productos van con la 1.11b |

## Quién entra

- **Desde la tarea 1.15 ([ADR-019](DECISIONES.md#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros)):** se entra con el **correo y la contraseña de la cuenta de Faro**, la misma de la caja y de la instalación. La cuenta abre el panel en cada restaurante donde es miembro confirmado y su persona allí tiene `remote_access` en la sede donde se abre la sesión (instantánea `members` → `restaurant_members`). Con varios restaurantes se elige (`restaurant_id`) y se cambia después. Reportes trae `remote_access` por defecto. Una contraseña temporal se cambia antes de entrar. La cuenta y su persona deben tener el **mismo correo** en la instantánea: si el administrador le cambió el correo en la caja, la cuenta vieja deja de entrar aunque la instantánea llegue antes que la cuenta nueva. Si se revoca el último PC de caja de una sede, sus personas dejan de entrar por esa sede y sus sesiones abiertas allí mueren, hasta que el PC nuevo suba su instantánea. **Mi cuenta → Cambiar contraseña** (`POST /v1/panel/password`, solo con la cuenta) cambia la contraseña en todas partes. Lo de abajo (usuario y contraseña de la caja, `remote_users`) sigue mientras dure la transición: el hub ya solo sube ahí a quien todavía tiene un usuario de antes, y la pantalla de entrada lo ofrece como opción secundaria, «Entrar con restaurante y usuario (de antes)».
- **Usuarios (antes de la 1.15):** los mismos del local, con su usuario y contraseña de la caja. Entra quien tenga el permiso nuevo `remote_access`, «Entrar desde fuera del local», que solo se da a quien entra con contraseña:
  - en restaurantes nuevos, el rol Administrador lo trae por defecto;
  - en un hub existente se agrega una sola vez a los roles que hoy son el Administrador;
  - si después el administrador lo quita, no vuelve a aparecer.
- **Lo que ve cada uno** depende de sus permisos de siempre:
  - el tablero, los reportes, la caja y las alertas piden `view_reports`;
  - el salón y la cocina (1.11c-2) piden solo `remote_access`.
- **Cómo se identifica el restaurante:**
  - cada restaurante tiene un `slug` en la nube (`la-spritzzeria`);
  - con un usuario de antes, la pantalla de entrada pide restaurante, usuario y contraseña (opción secundaria desde la 1.15);
  - el panel recuerda el restaurante en el celular;
  - la dirección `/r/<slug>` lo deja escrito.

## Hub → nube

Todo va con la credencial del hub (`authorization: Bearer <credential>`), como `POST /v1/events`.

### Instantáneas: `PUT /v1/snapshots/:kind`

El hub sube una **instantánea** de solo lectura de cada cosa cuando cambia, para el panel. Desde la 1.11b la carta, la configuración y el personal también están en los registros de la nube ([ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)); las instantáneas siguen para los reportes y el acceso al panel.

- **Cuerpo:** `{ "fingerprint": string, "content": <json> }`, de hasta 2 MB.
- **Respuestas:** 204 si se guardó (o ya estaba igual), 400 si el formato es malo, 401 si la credencial no sirve, 413 si es muy grande.
- **Dónde se guarda:** la nube guarda solo la última de cada `kind`, por restaurante y sede (`location_id` del hub).
- **Cómo detecta el cambio el hub:**
  - arma cada instantánea y le calcula la huella (`fingerprint` de `canonicalJson`);
  - la sube solo si es distinta de la última que la nube aceptó, guardada en `counters` o junto a `cloud-link.json`;
  - lo revisa cuando cambia la carta o el personal, y en cada vuelta del uploader cuando está al día.

| `kind` | Contenido |
|---|---|
| `catalog` | Lo que devuelve `readCatalog()` (`/api/catalog`) |
| `config` | `{ config: configOf(…), time_zone }`: la misma configuración que usan los reportes |
| `people` | `[{ id, name, role_id, active }]`: todas las personas, también las archivadas (los reportes muestran nombres viejos). Sin PIN ni contraseñas |
| `roles` | `[{ id, name, permissions: string[], active }]` |
| `remote_users` | `[{ user_id, username, name, verifier, permissions: string[] }]`: solo las personas activas con usuario y contraseña cuyo rol tiene `remote_access` |

| `copy` | *(Desde la 1.11b ya no es una instantánea: el hub la sube una sola vez si escribió sin la nube, y la nube la convierte en registros. Un PC nuevo recibe una armada con los registros.)* La copia completa de la sede para instalar un PC de caja nuevo (tarea 1.12): `{ format: 1, catalog_version, tables: { <tabla>: filas }, credentials: [{ user_id, pin_hash, pin_generated_at, current, username, password_hash, password_changed_at }] }`, hasta 4 MB. Va a `location_copies` (una por sede), no a `snapshots`; el panel no la usa. `pin_hash` y `password_hash` son verificadores scrypt |

`verifier` es el mismo hash scrypt que guarda el hub (`scrypt$cost$r$p$salt$hash`, `apps/hub/src/access/secrets.ts`): la nube lo verifica con `node:crypto` (medido: unos 31 ms en workerd). No viaja ningún PIN, ni contraseñas en claro, ni las credenciales de los dispositivos. Por qué es aceptable: [ADR-013, enmienda del 29-oct-2026](DECISIONES.md#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña).

### Reportes de antes de la instalación: `GET /v1/hubs/report-summary?from=&until=`

Un PC de caja instalado desde la nube (tarea 1.12) tiene los eventos desde `history_from`. Para un período que empieza antes, el hub pide con su credencial el resumen de los días anteriores (como mucho 62) y lo suma al suyo (tarea 1.11c-3, [KPIS.md](KPIS.md#en-un-pc-de-caja-instalado-desde-la-nube)). Responde 200 `{ config, summary }` (`summary` es un `PeriodSummary` de `@pos/sync`, con sus listas), 202 `{ preparing }` mientras la nube suma, 400 y 401. El hub pregunta hasta 3 veces; si no, el reporte de la caja dice `earlier: 'preparing'` o `'missing'` y muestra solo lo suyo, con un aviso.

### Intentos fallidos de entrar: `POST /v1/hubs/sign-in-failures`

Cada intento fallido de entrar en el PC de caja (PIN o contraseña, tabla `sign_in_failures` del hub, migración 0008) sube a la nube apenas queda guardado, con el mismo reportero de las acciones a distancia (`remote-reporter.ts`): `{ failures: [{ id, at, business_day, kind, user_id, label, device_id, device_name, locked }] }`, de a 100, con el esquema `SignInFailure` de `@pos/core`. **Nunca lo que se escribió**: solo a quién era (el nombre de la persona si el hub la conoce, o el correo o usuario escrito), desde qué equipo y si quedó en espera. Como la tabla del hub solo acepta filas nuevas, lo que ya subió se guarda como un cursor (el `rowid`, en `counters`, `sign_in_failures_reported`) que solo avanza cuando la nube lo tomó; sin internet se reintenta. La nube responde 204 (el mismo `id` dos veces es la misma fila), 400 si no pasa el esquema (el hub lo parte en mitades hasta dejar solo el malo, y sigue) y 401 si el PC no está registrado o fue revocado.

### Latido

El uploader, cuando está al día, pregunta `GET /v1/events/last` cada **30 s** (antes 60) y agrega la cabecera `x-faro-hub-max: <maxSequence del hub>`.

La nube guarda en `hubs`:
- `last_seen_at`: la hora;
- `hub_max_sequence`: lo que el hub tiene.

Con eso el panel sabe desde cuándo no hay noticias del local y cuántos cambios faltan por subir.

El latido bloquea la fila del hub antes de leer la hora anterior: de dos llamadas al mismo tiempo, la segunda espera y ve la hora de la primera, así que solo una puede ser «volvió tras un silencio» (un solo `back_online`). Si el hub ya no está (lo revocaron entre la revisión de su credencial y el latido), no se escribe nada ni se avisa a nadie (revisión de la 1.11c-2, 3-nov-2026).

## Nube

### Migración 2

En `apps/cloud/src/migrations.ts`, con el mismo estilo de la 1: seguridad por fila con `faro.restaurant_id` y GRANT por columna a `faro_data`.

| Cambio | Detalle |
|---|---|
| `restaurants.slug` | `text UNIQUE` |
| `hubs.last_seen_at` | `timestamptz` |
| `hubs.hub_max_sequence` | `bigint` |
| `event_aggregates` | `(restaurant_id, event_id, aggregate_id, hub_id, hub_sequence)`. Es la misma idea que la tabla del hub, porque un evento toca varios pedidos (mover ítems, unir mesas). Se calcula con `ordersOf()` de `@pos/sync` al recibir, y se rellena con lo ya guardado |
| `snapshots` | `(restaurant_id, location_id, kind, fingerprint, content jsonb, hub_id, uploaded_at)` |
| `remote_users` | `(restaurant_id, location_id, user_id, username, name, verifier, permissions text[])` |
| `panel_sessions` | `(id, restaurant_id, user_id, secret_hash, verifier_fingerprint, created_at, last_used_at, expires_at, revoked_at)` |
| `panel_attempts` | `(restaurant_id, key, failures, blocked_until)` |
| Índices | Los que piden los reportes por día operativo, agregado y turno de caja |

### Migración 3 (tarea 1.12)

| Cambio | Detalle |
|---|---|
| `accounts` | Cuentas con correo, únicas en todo Faro: `(id, email UNIQUE, name, password_hash, must_change_password, created_at, password_changed_at)`. Sin seguridad por fila: no son de un restaurante |
| `account_restaurants` | `(account_id, restaurant_id, created_at, revoked_at)`: qué restaurantes administra cada cuenta |
| `account_tickets` | El ticket de 30 minutos tras entrar con la cuenta (solo su huella), y el hub que registró |
| `account_attempts` | Fallos por correo y por IP, con la misma espera creciente del panel |
| `location_copies` | `(restaurant_id, location_id, fingerprint, content jsonb, hub_id, uploaded_at)`: la última copia de cada sede, con seguridad por fila |
| `hubs` | `predecessor_id`, `start_sequence` y `account_id`: de qué hub siguió, desde qué secuencia y con qué cuenta se instaló |

### Migración 9 (tarea 1.11c-3)

Las migraciones 6, 7 y 8 vienen con tareas que se hacen al mismo tiempo; el número 9 queda para esta. Desde esta versión, `migrate` acepta números con huecos (siempre crecientes) y se niega a correr si falta una migración **menor** que la mayor ya aplicada.

| Cambio | Detalle |
|---|---|
| `report_days` | `(restaurant_id, location_id, business_day, version, computed_version, summary_format, summary jsonb, computed_at)`: el resumen del reporte de cada día operativo de cada sede ([KPIS.md](KPIS.md#sumar-períodos-tarea-111c-3)), con seguridad por fila. `faro_data` puede leer, insertar y cambiar solo la versión y el resumen, nunca borrar |
| Relleno | La migración crea una fila **sin calcular** por cada día con eventos que ya está en la nube (La Spritzzería, Faro Pruebas): se calculan al pedir el reporte, o todas de una vez con `admin rebuild-reports` |

**Orden al publicar:** `migrate`, luego `deploy`, luego `admin rebuild-reports <restaurante>` para cada restaurante. Entre `migrate` y `deploy` el Worker viejo sigue guardando eventos sin marcar días: `rebuild-reports` marca y calcula de nuevo todos los días del restaurante, así que nada queda viejo.

### Migración 10 (cierre de pendientes de la Fase 1)

| Cambio | Detalle |
|---|---|
| `sign_in_failures` | `(restaurant_id, id, location_id, hub_id, at, business_day, kind, user_id, label, device_id, device_name, locked, received_at)`: los intentos fallidos de entrar que suben los PC de caja, con seguridad por fila por restaurante. `faro_data` solo lee e inserta (nunca cambia ni borra) |

**Orden al publicar:** `migrate` antes de `deploy` (un Worker nuevo sin la tabla respondería 500 a los hubs, que reintentan solos). Un hub viejo no los sube: los sube al actualizarlo, incluidos los de antes.

### Migración 13 (tareas 2.1 y 2.2)

| Cambio | Detalle |
|---|---|
| `records` | Acepta las entidades del inventario: `inventory_settings`, `ingredients`, `warehouses`, `station_warehouses`, `recipes` |
| `stock_movements`, `stock_balances` | El libro de existencias y lo que hay ahora ([MODELO_DATOS.md](MODELO_DATOS.md#existencias)), con seguridad por fila por restaurante |
| `manage_inventory` | Se agrega al rol Administrador del sistema de cada restaurante que ya existe. Baja a los hubs como cualquier permiso; uno viejo lo guarda y no lo usa |

**Orden al publicar:** `migrate`, luego `deploy`. El Worker de antes sigue funcionando sobre la base nueva. **La nube va antes que una versión nueva del PC de caja.**

### Reportes con el mismo código

`reportData()` y `report()` son las mismas funciones del hub. La nube carga de Postgres los eventos del período en un store en memoria que cumple `HubStore`. Si `reportData` pide algo que no cargó (otros eventos de un pedido, los cargos de un turno), la nube lo trae y repite, hasta 4 veces. Los eventos se ordenan por `hub_sequence` dentro de la sede.

- **Cualquier período (1.11c-3):** la nube ya no carga los eventos de todo el período: suma los resúmenes de sus días operativos (`report_days`, [KPIS.md](KPIS.md#sumar-períodos-tarea-111c-3)). Los días sin resumen vigente se calculan en tandas de 7 días (una tanda carga unos 10 MB) y como mucho **62 días o 5 s por petición**; si falta, la respuesta es **202** `{ preparing: { ready, total } }` y el panel vuelve a pedir. Medido con 62 días al volumen del piloto (93.744 eventos, `report-days.performance.test.ts`): unos 50 ms por día, 15,7 KB por resumen, un mes de resúmenes en memoria 0,7 MB, sumar un año unos 60 ms.
- **Detalle hasta 31 días:** con más días, `detail_totals` trae cuántas anulaciones, cancelaciones y descuentos hubo y cuánto, y sus listas van vacías. `by_day` trae las ventas de cada día (para el CSV).
- **Prueba:** el panel y el hub dan **el mismo número** con las mismas historias de pedidos.
- **Eventos guardados como conflicto:** desde la tarea 1.7b el hub los marca (`unapplied`) y los reportes no los cuentan, igual en el hub y en la nube; su dinero va aparte en `Report.unapplied`. Uno guardado antes de la marca todavía cuenta ([KPIS.md](KPIS.md#eventos-guardados-como-conflicto)).
- **Una sola foto:** cada lectura del panel (`me`, el tablero, los reportes, el salón, la caja y las alertas) es una transacción `REPEATABLE READ, READ ONLY` (`inRestaurant(…, { readOnly: true })`): el reporte de hoy, los pedidos abiertos y las cajas salen de la misma foto de la base aunque el hub suba algo en medio, y la lectura no puede escribir.

### Rutas del panel (sesión por cookie)

| Ruta | Pide | Devuelve |
|---|---|---|
| `POST /v1/panel/sign-in` `{ email, password, restaurant_id?, new_password? }` | — | 200 `Me` y la cookie; 403 `must_change_password` (temporal: repetir con `new_password`, 10 caracteres o más y distinta); 400 `invalid_password`; 401 `invalid_credentials` (igual para todo, también sin `remote_access`); 429 con espera |
| `POST /v1/panel/sign-in` `{ restaurant, username, password }` | — | Lo de antes, durante la transición |
| `POST /v1/panel/restaurant` `{ restaurant_id }` | sesión de cuenta | 200 `Me` y cookie nueva en ese restaurante (la de antes termina); 403 |
| `POST /v1/panel/password` `{ current, password }` | sesión de cuenta | 200 `Me` y cookie nueva; las demás sesiones de la cuenta mueren; 401 actual errada; 400 `invalid_password`; 429 |
| `POST /v1/panel/sign-out` | sesión | 204 y borra la cookie |
| `GET /v1/panel/me` | sesión | 200 `Me` o 401 |
| `GET /v1/panel/summary` | `view_reports` | El tablero (abajo) |
| `GET /v1/panel/reports?from=&until=` | `view_reports` | La misma forma que `/api/reports` del hub (`PeriodReport` de `apps/pos/src/floor/engine.ts`) con `printer: false`, más `detail_totals` (null hasta 31 días) y `by_day`. Cualquier período; 202 `{ preparing }` mientras la nube suma los días; 400 si las fechas no son válidas o van al revés |
| `GET /v1/panel/floor?plan=<version>` | `remote_access` | El salón y la cocina ahora mismo ([En vivo](#en-vivo-111c-2)) |
| `GET /v1/panel/register` | `view_reports` | Las cajas abiertas y las cerradas hoy ([Caja](#caja)) |
| `GET /v1/panel/sign-in-failures?day=YYYY-MM-DD` | `close_register_shift` **o** `view_reports` | Los intentos fallidos de entrar de un día en la sede, del más nuevo al más viejo, hasta 50; sin `day`, hoy. Sin ninguno de los dos permisos: 403. Fecha inválida, que no ha llegado o de hace más de 14 días: 400 ([Caja](#caja)) |
| `GET /v1/panel/alerts?day=YYYY-MM-DD` | `view_reports` | Las alertas de un día; sin `day`, hoy ([Alertas](#alertas)). Fecha inválida, que no ha llegado o de hace más de 14 días: 400 |
| `GET /v1/panel/live` (WebSocket) | `remote_access` | El aviso «algo cambió» ([Aviso en vivo](#aviso-en-vivo-websocket)) |
| `GET /v1/panel/actions` | `remote_access` | `{ server_now, hub: { connected }, commands, requests }`: los comandos de los últimos minutos (solo de los tipos que la persona puede mandar) y, a quien tiene `authorize_remotely`, las solicitudes de autorización ([Acciones a distancia](#acciones-a-distancia-111d)) |
| `POST /v1/panel/commands` `{ kind, data }` | `remote_access` y el permiso del `kind` | 201 `{ id, expires_at }`; 409 `hub_offline` sin el canal (no guarda ni manda nada); 403; 400 |
| `GET /v1/panel/menu` | `remote_access` | La carta de la instantánea con lo agotado ahora en la sede |
| `GET /v1/panel/inventory` | `remote_access` y `manage_inventory` | El inventario de la sede ([Inventario](#inventario-21-a-23)) |
| `GET /v1/panel/inventory/movements?ingredient=&before=&id=&kind=` | `remote_access` y `manage_inventory` | Los movimientos de un insumo en la sede, del más nuevo al más viejo, de a 50: `{ movements, more }`. `before` es la `sequence` del último que ya se tiene. Con `id`, solo el movimiento que una pantalla envió con ese `id`, esté donde esté en el historial. `kind`: `all` (el de siempre), `by_hand` (ajustes y conteos), `sales` o `returns` (devoluciones y mermas). En `sales`, `to_waste: true` marca el plato que dejó de ser venta porque pasó a merma: así lo que se ve suma lo mismo que el consumo del libro. En los demás no sale, porque lo dice su merma. El par contrario (no se había preparado, y se supo después) no lleva la marca: sale en todos, con `correction` |
| `POST /v1/panel/inventory/movements` `{ movement, after, stuck? }` | `remote_access` y `manage_inventory` | 200 `{ balance, repeated }`; 409 `conflict`, o `stock_moved` con la existencia nueva en `balance` si cambió mientras se contaba, o `stock_pending` con cuántos pedidos faltan por descontar si se está contando, o `stock_stuck` si hay pedidos que ya fallaron 5 veces y la pantalla no lo había dicho. `stuck` es cuántos dijo la pantalla (`pending.stuck`); 400 con las palabras de la regla |
| `GET /v1/panel/staff` | `manage_users` | El personal con quién está bloqueado, por quién, cuándo y por qué |

Qué permiso pide cada ruta está en una tabla de `apps/cloud/src/api.ts` (`PANEL_ROUTES`); una ruta que no está ahí es 404.

- **`Me`:** `{ user: { id, name, permissions: string[] }, restaurant: { id, name, slug, time_zone, payment_methods }, account: { email, restaurants: [{ id, name, slug }] } | null }` (`account` es null si se entró con un usuario de antes).
- **Sesión de cuenta:** queda en la sede donde se abrió (`panel_sessions.location_id`) y muere si cambia la contraseña de la cuenta, si su membresía se revoca, si su persona pierde `remote_access` allí o cambia de correo, o si se revoca el último PC de caja de esa sede.
- **Varias pestañas:** al cambiar de restaurante, cambiar la contraseña, entrar o salir en una pestaña, las demás se enteran (`BroadcastChannel` y el evento `storage`) y vuelven a pedir `GET /v1/panel/me`: nunca muestran datos de un restaurante con el nombre de otro.
- **Tablero:**

```
{
  server_now, today,
  report,                      // report() de hoy hasta ahora
  last_week: { day, report_until_now, report_full },
  users,                       // id → nombre
  local: { last_seen_at, last_event_at, pending },
  open: { orders, tables, guests, total },  // «Mesas abiertas» (1.11c-2; D2)
  alerts,                      // cuántas alertas tiene hoy (1.11c-2)
  registers: {                 // «Cajas abiertas» (1.11c-3)
    open: [{ opened_by, opened_at, expected_cash }],
    expected_cash              // Σ del efectivo esperado de las abiertas
  }
}
```

  `pending` es `hub_max_sequence` menos lo recibido. En `open` cuentan los pedidos abiertos que ocupan su mesa (`occupiesTable`; también los que no tienen mesa) de un PC de caja activo (D1); `tables` cuenta cada mesa, también las unidas; `total` es **lo que aún no está en ventas**, sin propinas: el neto de cada pedido y, de una **cuenta reabierta, solo su neto actual menos el neto con que cerró la última vez** (decisión D2, 3-nov-2026; [KPIS.md](KPIS.md#mesas-abiertas-panel)). Puede ser negativo.

  **El día de la semana pasada** se lee una vez que ya no puede cambiar: el reporte de un día depende solo de los eventos de la sede hasta el último de ese día; cuando la nube ya tiene todos hasta ahí (algún hub subió sin huecos hasta más allá), se guarda unos minutos en la memoria del Worker (`lastWeek` en `panel.ts`) por ese último evento, y «hasta esta hora» por min(corte, último). Un evento de ese día que llega tarde (un equipo sin conexión) cambia el último y se vuelve a calcular. Mismos números, menos lecturas (revisión de la 1.11c-2, punto 7: medido, los dos reportes de la semana pasada eran la mitad del tablero). Las alertas de hoy reusan el reporte de hoy ya calculado.

- **Cookie:**
  - nombre `__Host-faro_panel` con valor `<session_id>.<secret>`;
  - `HttpOnly; Secure; SameSite=Strict; Path=/`;
  - la nube guarda solo el sha256 del secreto;
  - vence a los 7 días sin uso, o a los 30 días de todos modos.
- **Validación en cada petición:**
  - la nube vuelve a leer `remote_users`: si a la persona le quitaron el permiso, la archivaron o cambió la contraseña (otro `verifier`), la sesión muere y sus sockets en vivo se cierran (`closeSession`);
  - **la sesión lleva su sede**: la del usuario remoto con el que entró (la fila de `remote_users` cuyo `verifier` es el que la sesión recuerda: cada uno tiene su sal). No se recalcula con «el hub que llamó de último»: una llamada de otra sede del restaurante no la mueve ni la mata (revisión de la 1.11c-2, punto 14). Al entrar, la sede es la del hub activo que llamó de último (hoy cada restaurante tiene una);
  - todo `POST`, y el WebSocket de `/v1/panel/live`, exigen que `Origin` sea la dirección del panel.
- **Límite de intentos:**
  - Rate Limiting de Workers, por IP y por `restaurante:usuario`;
  - en `panel_attempts`, una espera que crece con cada fallo, hasta 10 s por usuario, como en el hub;
  - se calcula el hash aunque el usuario no exista, para que no se note la diferencia.

### En vivo (1.11c-2)

El salón y la cocina se calculan en la nube con **las mismas proyecciones de los equipos** (`openOrders`, `kitchenTickets`, `tableStatus`, `occupiesTable`), que viven en `packages/sync/src/views/` (`@pos/sync/views`). No hay tabla de pedidos abiertos ni migración (`apps/cloud/src/live.ts`):

1. Candidatos: por pedido, el último `OrderOpened`, `OrderReopened`, `OrderClosed` u `OrderCanceled` con `business_day` desde hoy − `LIVE_WINDOW_DAYS`; quedan los que terminan en abrir o reabrir y no se unieron a otro (el origen de un `OrdersMerged`, `data.source_order_id`, ya no está abierto; sus comandas llegan igual por el pedido destino).
2. Se cargan todos sus eventos (`event_aggregates`) y, vuelta tras vuelta (`untilComplete`, hasta `LIVE_MAX_ROUNDS = 8`), los de los otros pedidos que esos eventos tocan: un plato movido desde un pedido ya cerrado sigue en la comanda que ese pedido envió.
3. `openOrders` y `kitchenTickets` sobre esos eventos, todos confirmados y en el orden del hub. La prueba: con historias al azar da lo mismo que un equipo con todos los eventos.

**Límite: `LIVE_WINDOW_DAYS = 31`.** Un pedido cuyo último abrir o reabrir tiene más de 31 días operativos no sale en el panel (la caja sí lo tiene). Así el panel nunca lee la historia entera. Decisión del dueño del 2-nov-2026.

#### PC de caja revocado

**Un PC activo por sede (tarea 1.11c-3):** el código de un solo uso ya no registra un PC en una sede que tiene otro activo (un PC revocado que vuelve con un código nuevo): 409 `location_has_hub`, el código queda sin usar y el hub dice que se cambia de PC instalando el nuevo con la cuenta de Faro (que reemplaza al anterior). Los registros y las instalaciones en una sede se esperan uno al otro (un candado de la transacción), así que dos al mismo tiempo nunca entran los dos. Lo de abajo con dos PC activos sigue valiendo para los datos de antes.

**D1 (3-nov-2026):** lo **en vivo** (Salón, Cocina, las cajas abiertas y «Mesas abiertas») es solo lo que respalda un PC de caja **activo** de la sede: sus eventos y, de un PC revocado, solo los que un activo ya subió de nuevo sin huecos (`Scope.live` y `locationScopes` en `reports.ts`: `hub_sequence` ≤ el mayor `contiguous_sequence` de los activos). Un PC que se registra de nuevo con la misma base vuelve a subir su serie desde 1: la nube ya tenía esos eventos (bajo el PC viejo) y con eso vuelven a verse los pedidos que siguen abiertos. Lo que el PC revocado dejó abierto y nadie respalda no se queda en el salón como fantasma, con sus tiempos de cocina corriendo. Sin ningún PC activo, no hay nada en vivo. En los **reportes y las alertas** (historia) cuentan todos, también los revocados.

```
GET /v1/panel/floor?plan=<version>
{
  server_now, today,
  as_of,                       // el received_at más reciente de los eventos leídos
  local: { last_seen_at, last_event_at, pending },
  plan_version,                // la huella de la instantánea `catalog`; null sin carta
  plan: { zones, tables, elements, stations } | null,   // null si el panel ya tiene esa versión
  timers: { yellow, red },     // kitchenYellowMin y kitchenRedMin de la carta (10 y 20 sin ellos)
  orders: OrderState[],        // los pedidos abiertos
  tickets: [{ key, ticket_id, order_id, station_id, number, sent_at, item_ids, ready }],
  users                        // id → nombre: meseros y quien agregó cada producto
}
```

Del plano viajan solo esos cuatro campos de la carta, en una sola lectura (sin el plano si `?plan=` ya es la versión actual), revisados **pieza por pieza**: una zona, mesa, elemento o estación que no se pueda leer se deja por fuera sola, y el resto se dibuja; un campo que no es una lista llega vacío.

### Caja

Las cajas abiertas salen de los eventos, como los pedidos abiertos (`apps/cloud/src/register.ts`): por turno, el último `ShiftOpened` o `ShiftClosed` con `business_day` desde hoy − `LIVE_WINDOW_DAYS`; quedan los que terminan en abrir, solo de un PC de caja activo ([D1](#pc-de-caja-revocado)); los cierres de hoy son de todos (historia). Van por hora de apertura y, a la misma hora, por `shift_id`. La cuenta de cada una es **la del hub**: `savedReconciliation` de `@pos/sync` sobre sus eventos, sus cobros y los pagos que sus anulaciones reversan, cargados vuelta tras vuelta (`untilComplete`). La prueba: con historias al azar da exactamente lo mismo que `HubSync.reconciliation`. Un turno abierto ayer sigue abierto; uno abierto hace más de 31 días no sale (el mismo límite del salón).

La nube no tiene el nombre de la caja: el panel la identifica por quién la abrió.

Un pago, una anulación de pago o una devolución que el hub marcó como no aplicados (llegaron a un pedido ya cerrado, tarea 1.7b) **no cuentan** en lo cobrado ni en el efectivo esperado, igual que en el hub y en el equipo de caja: van en `reconciliation.unapplied`, con su medio y su monto con signo ([DINERO.md](DINERO.md#movimientos-no-aplicados-tarea-17b)). Uno guardado antes de la marca todavía cuenta, como antes.

**D3 (3-nov-2026):** el umbral de descuadre (`threshold`, y el que decide qué cierre es alerta) es **el valor actual** de `register_variance_threshold`, también para un cierre de otro día: si el dueño lo baja, un cierre viejo con una diferencia menor que el umbral de entonces pasa a ser alerta (y al revés). La justificación que el hub exigió al cerrar fue con el umbral de ese momento.

```
GET /v1/panel/register
{
  server_now, today, as_of, local,
  threshold,                   // register_variance_threshold actual de la config (1.000 sin ella; D3)
  open: [{ shift_id, register_id, opened_at, opened_by,
           reconciliation }],  // ShiftReconciliation de @pos/core, con closed: null
  closed: ReportClose[],       // los cierres de hoy, como los `closings` de /v1/panel/reports
  users                        // id → nombre: quien abrió y quien cerró
}
```

En **Caja**, debajo de las cajas, **«Intentos fallidos de entrar hoy (N)»**: cada intento con la hora, «con PIN» o «con contraseña», quién (el nombre si el PC de caja lo conocía, el correo escrito, o «no se sabe quién» para un PIN que no es de nadie), el equipo y «quedó en espera un rato» si lo bloqueó. Lo ven solo quienes cierran la caja o ven los reportes, como en la caja.

```
GET /v1/panel/sign-in-failures?day=YYYY-MM-DD
{
  server_now, today, day,
  failures: [{ at, kind: 'pin' | 'password', label, user_id, device_name, locked }]
}
```

### Alertas

`alerts()` de `@pos/core` (`packages/core/src/reports/alerts.ts`) arma las alertas de un día operativo; la nube solo reúne los eventos (`apps/cloud/src/alerts.ts`):

| Tipo | De dónde | `value` |
|---|---|---|
| `item_voided` | `report().voids` del día | lo anulado |
| `order_canceled` | `report().cancellations` del día | el neto del pedido |
| `discount` | `DiscountApplied` del día (descuento o cortesía); `removedAt` y `removedBy` si después hubo un `DiscountRemoved` | la suma de sus montos |
| `payment_voided` | `PaymentVoided` del día; `tip` y `roundingAdjustment`: la parte de `value` que fue propina y ajuste de redondeo | lo que devolvió: monto + ajuste + propina del pago; `null` (y `tip`, `roundingAdjustment` y `method` null) si el pago no está entre los eventos |
| `refund` | `RefundRecorded` del día | `sale_amount + tip_amount` |
| `order_reopened` | `OrderReopened` del día | el neto con que había cerrado; `null` sin los eventos anteriores del pedido |
| `register_variance` | los cierres de caja del día: el efectivo y cada otro medio (datáfono, apps) con `isLargeVariance(diferencia, register_variance_threshold)`, con el umbral **actual** (D3) | la diferencia, contado − esperado (negativa: faltó) |
| `unapplied_money` (tarea 1.7b) | `report().unapplied` del día: cada pago, anulación de pago o devolución que el hub guardó sin aplicar; `kind` dice cuál, con `method` y `customMethodId` | lo que habría movido la caja, con signo: + cobrado (monto + ajuste + propina), − devuelto; `null` (y `method` null) en una anulación cuyo pago no está entre los eventos |

Cada alerta lleva `id`, `time`, `order` (`{ id, number, tableId, channel }` como estaba justo antes; null en un descuadre), `userId` (quien lo hizo; en un descuadre, quien cerró), `authorizedById`, `reason` (en un descuadre, la justificación del cajero) y `value` en pesos, más los campos de su tipo. `value` es `number | null`: null solo en `payment_voided`, `order_reopened` y `unapplied_money` cuando no se puede saber (el panel dice «monto no disponible», nunca un 0 inventado). Van de la más nueva a la más vieja. Un `DiscountRemoved` de un descuento puesto otro día no es alerta (quitar un descuento no le quita plata al restaurante).

Un evento **guardado como conflicto** (no lo aplicó el pedido: llegó a una mesa ya cerrada, anuló un producto ya anulado) **no es alerta de lo que intentó**; si es dinero (un pago, una anulación de pago, una devolución), es una alerta **`unapplied_money`**, «Dinero no aplicado» en el panel, en rojo, con monto, medio, mesa y quién: alguien pudo recibir o entregar ese dinero y no está en la caja. Una anulación de producto, una cancelación o un descuento no aplicados no son alerta (no movieron dinero; el equipo que los mandó ya avisó). Un evento guardado antes de la marca se reconoce volviendo a aplicar su pedido: `alerts()` lo deja por fuera por sí misma, también la anulación o cancelación que `report()` todavía lista, y un `DiscountRemoved` guardado así no marca el descuento como quitado. Para eso la nube le pasa también todos los eventos de los pedidos de las anulaciones, las cancelaciones y el dinero no aplicado del día; sin la apertura del pedido, el evento viejo sí es alerta ([KPIS.md](KPIS.md#eventos-guardados-como-conflicto)).

En la pantalla, «Dinero no aplicado» va en el filtro por tipo y en rojo, con la leyenda «Rojo: salió dinero, la caja no cuadró o hubo dinero que no se aplicó».

```
GET /v1/panel/alerts?day=YYYY-MM-DD
{
  server_now, today,
  day,                         // el día de las alertas
  as_of, local, threshold,
  alerts: Alert[],
  users,                       // id → nombre
  tables                       // id → nombre de las mesas que nombran (de la carta)
}
```

### Aviso en vivo (WebSocket)

Cuando algo de una sede cambia en la nube, el panel abierto lo sabe al instante y vuelve a leer. El aviso **no lleva datos del restaurante**: solo dice «algo cambió»; los datos siguen saliendo de Postgres por las rutas de arriba, con su seguridad por fila. Investigación: [panel-cloudflare.md](integraciones/panel-cloudflare.md), secciones 4 y 7.

**Durable Object `PanelLive`** (`apps/cloud/src/live-object.ts`, binding `PANEL_LIVE`, migración `{ "tag": "v1", "new_sqlite_classes": ["PanelLive"] }` en `wrangler.jsonc`; se usa el arreglo `migrations`, no `exports`):
- uno por sede, con nombre `${restaurantId}:${locationId}` (`roomOf` en `live-protocol.ts`), que sale siempre de la sesión o del hub ya comprobados, nunca de la dirección;
- acepta cada WebSocket con la API de hibernación (`ctx.acceptWebSocket`), con la etiqueta `session:<id>` y el adjunto `{ sessionId, expiresAt, checkedAt }` (`checkedAt`: cuándo revisó el Worker la sesión para abrirlo);
- como mucho `MAX_SOCKETS_PER_SESSION = 10` sockets por sesión: uno nuevo cierra con 4401 el más viejo;
- `setWebSocketAutoResponse("ping" → "pong")`: el ping del panel se responde sin despertar al objeto;
- RPC `notify(reason)`: manda `{"type":"changed","reason":…}` a cada panel de la sede y cierra con **4401** los de sesión vencida y los abiertos con una revisión de sesión de hace `REVALIDATE_MS` = 1 h o más (el panel revisa `me` y, si la sesión sigue, abre otro); un socket roto no frena a los demás;
- RPC `closeSession(id)`: cierra con 4401 los sockets de esa sesión (todas sus pestañas);
- el navegador solo manda «ping»: cualquier otro mensaje cierra ese socket con **1008**; cuando el navegador cierra, responde el cierre con su código (1000 si es uno que no puede ir en un cierre: 1005, 1006, 1015);
- sin alarmas ni temporizadores (no lo dejarían dormir).

**`GET /v1/panel/live`**, en este orden y antes de tocar el Durable Object:
1. sin `Upgrade: websocket`: **426**;
2. `Origin` ausente, `null` o que no es el del panel (`PANEL_ORIGIN`, o el del Worker): **403** `invalid_origin` (otra página podría abrir el socket con la cookie);
3. sin sesión válida: **401** (y borra la cookie si traía una);
4. sin `remote_access`: 403 (en la práctica la sesión ya muere sin él: 401);
5. sin el binding (las pruebas del hub): 503.

El Worker le pasa al Durable Object el saludo del navegador **sin la cookie y sin ninguna cabecera `x-faro-*`** que haya mandado el navegador, y agrega las suyas: `x-faro-session-id` y `x-faro-session-expires` (el vencimiento absoluto de la sesión). La respuesta **101** del Durable Object se devuelve intacta: `handle` no le pone las cabeceras de seguridad, porque armar otra `Response` pierde el socket.

**Avisos** (`tellLive` en `api.ts`): siempre con `ctx.waitUntil`, después de responder; uno que falla solo se registra y no cambia la respuesta al hub.

| Cuándo | `reason` |
|---|---|
| `POST /v1/events` con al menos un evento `saved` (tras el commit). Si solo había ya guardados, divergentes o inválidos, no hay aviso | `events` |
| `PUT /v1/snapshots/:kind` guardada (una igual a la que había no avisa) | `snapshot` |
| Una llamada del hub tras más de `BACK_ONLINE_AFTER_MS` = 2 min callado (o la primera de su vida); el latido devuelve el `last_seen_at` anterior. Si en esa llamada también llegaron eventos nuevos, basta `events` | `back_online` |
| `POST /v1/panel/sign-out` | `closeSession` de esa sesión |
| Una petición del panel en la que la nube revoca la sesión (le quitaron el permiso, la archivaron, cambió la contraseña) | `closeSession` de esa sesión en las salas de las sedes del restaurante (`onSessionRevoked` de `Panel`) |
| `POST /v1/admin/hubs/revoke` que deja la sede sin PC activo (tarea 1.11c-3) | `closeSession` de cada sesión que eso terminó, en la sala de la sede, y `snapshot` a los demás paneles (lo en vivo cambió, D1) |
| Un PC nuevo que reemplaza al de la sede (`POST /v1/hubs/claim`) | `snapshot`: lo en vivo es ahora el del PC nuevo |

Desde la 1.11c-3, revocar el último PC de la sede cierra **al instante** los sockets de las sesiones que terminó; ya no espera a la revisión de cada hora (`REVALIDATE_MS`). Una sesión que muera de otra forma sin pasar por una petición sigue ese camino: por su socket no viajan datos, al siguiente aviso el panel relee y recibe 401, y a más tardar en `REVALIDATE_MS` el objeto lo cierra.

### Acciones a distancia (1.11d)

<a id="acciones-a-distancia-111d"></a>El panel le pide la acción al PC de caja, que decide con sus reglas ([ADR-020](DECISIONES.md#adr-020--acciones-a-distancia-desde-el-panel-el-camino-nube--hub), camino en [SYNC.md](SYNC.md#camino-nube--hub-tarea-111d)).

| `kind` | `data` | Permiso |
|---|---|---|
| `product_availability` | `{ product_id, variant_id, sold_out }` | `mark_product_sold_out` |
| `close_sessions` | `{ user_id }` | `manage_users` |
| `block_user` | `{ user_id, reason }` (1 a 200 letras) | `manage_users` |
| `unblock_user` | `{ user_id }` | `manage_users` |
| `authorization_decision` | `{ request_id, approve, reason }` | `authorize_remotely` |

- **La nube revisa antes de mandar:**
  - el permiso del `kind`;
  - que nadie se bloquee ni se cierre las sesiones a sí mismo;
  - que quien pidió una solicitud no la decida;
  - que la solicitud siga pendiente y sin vencer.
  
  El hub vuelve a revisar todo, con `remote_access` incluido.
- **Estados de un comando:**
  - `sent`: enviado al local, esperando respuesta;
  - `applied`: aplicado;
  - `rejected`: con el motivo del hub en palabras;
  - `not_delivered`: el local no tenía conexión;
  - `expired`: se calcula al leer, si sigue `sent` 15 s después de vencer (los comandos valen 2 minutos).
- **Solicitudes de autorización:** `pending`, `approved`, `rejected`, `canceled` (el mesero) y `expired` (5 minutos). El resumen lo arma el hub desde su pedido: `{ table, order_number, product, quantity, amount, reason, detail }` (`amount` hasta el tope de un pedido). Quitar un descuento o quitar adicionales de algo enviado no se piden a distancia.
- **Sesiones del panel de alguien bloqueado:** cuando llega la instantánea `members` o `remote_users` sin «Entrar desde fuera del local» para una persona (bloqueada, archivada o sin el permiso), la nube revoca sus sesiones del panel en ese momento y cierra sus sockets. Desbloquearla no revive la cookie vieja.
- **Pantallas:**
  - un 403 en Carta o Personal esconde lo leído antes y vuelve a preguntar los permisos de la sesión (`/v1/panel/me`);
  - un agotado ya aplicado que la carta todavía no muestra dice «Aplicado: … Esperando que la carta se actualice…» y el botón espera («Actualizando…», hasta 2 minutos).
- **Tablas** (migración 5):
  - `remote_commands`: cada comando, quién lo pidió y desde qué sesión, y cómo terminó;
  - `authorization_requests`: cada solicitud como la subió el hub. Un estado final no cambia.
  
  Las dos tienen seguridad por fila por restaurante.

### Editar los datos del restaurante (1.11b)

<a id="editar-111b"></a>La nube es la dueña de la carta, la configuración, el personal y el plano ([ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)). Rutas con la sesión del panel y el permiso «Entrar desde fuera del local»; cada edición pide además el suyo.

| Ruta | Qué hace |
|---|---|
| `GET /v1/panel/records` | `{ version, location_id, records: [{ entity, id, location_id, version, content }] }`: los registros del restaurante y los de la sede de la sesión, sin verificadores. El personal (`roles`, `role_permissions`, `users`, `user_credentials`) solo con `manage_users` |
| `POST /v1/panel/edits` | `{ operation, data, after? }` → 200 `{ result, version, records }`. `after` es la `version` que cargó la pantalla: un registro que cambió después da **409** `{ error: "conflict", message: "Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.", records }` y no se guarda nada. 400 con las palabras de la regla; 403 `no_permission` |
| `POST /v1/panel/photos` | `{ image }` (data URL WebP, JPEG o PNG, hasta 1 MB) → 201 `{ photo }`: el nombre de la foto (su huella). Después se pone en el producto con la operación `catalog.photo` |
| `GET /v1/photos/<restaurante>/<nombre>` | La foto, con `ETag` y `Cache-Control: private, max-age=31536000, immutable`; 304 si no cambió. Pide una sesión del panel de ese restaurante (o la credencial de un hub suyo). Nunca lista |

**Operaciones** (`packages/core/src/records`, las mismas reglas que en la caja):

| `operation` | Permiso |
|---|---|
| `catalog.changes` `{ changes }` | `edit_prices` si solo cambian precios; si no, `edit_catalog` |
| `catalog.photo` `{ product_id, photo }` | `edit_catalog` |
| `settings.tip`, `settings.threshold`, `settings.payment_methods`, `settings.custom_method`, `settings.card_terminal`, `settings.printer`, `settings.timers`, `settings.courses`, `settings.quick_notes`, `settings.table_lock`, `settings.printer_beep`, `settings.pre_bill_printer`, `settings.pre_bill_header`, `settings.cash_drawer_printer` | `manage_devices` |
| `settings.brand` | `manage_users`. El panel ya no la ofrece (ADR-024); se acepta por los PC de caja con la 0.15 |
| `staff.role`, `staff.person` | `manage_users` |

Al guardar, la nube manda `records_changed` a cada sede del restaurante por `HubChannel`, y cada hub baja lo que le falta.

### Inventario (2.1 a 2.3)

Diseño en el [ADR-022](DECISIONES.md#adr-022--inventario-vive-en-la-nube-y-se-descuenta-de-los-eventos-del-pedido); tablas en [MODELO_DATOS.md](MODELO_DATOS.md#inventario-fase-2). El permiso «Administrar inventario» se lee de los registros de la nube en cada petición, así que quitarlo vale al instante.

- **`GET /v1/panel/inventory`** → `{ enabled, version, location_id, rounding_mode, records, balances, pending, server_now, local }`. `records` trae la carta y los registros del inventario; `balances`, lo que hay de cada insumo en cada bodega de la sede, con el promedio como fracción (`{ n, d }`, en texto) y `by_hand`, la `sequence` del último movimiento que no es de una venta (`null`: nadie ha dicho cuánto hay). `pending` es `{ orders, failing, stuck, retry_at, before_activation, missed }`: los pedidos por descontar; de esos, los que fallaron y esperan; los que ya fallaron 5 veces o más, que el formulario de contar dice antes de guardar; a qué hora se intenta el primero; y los que llegaron con el inventario activo pero con hora de antes (7 días). `missed` dice que hay pedidos sin anotar, todavía sin saber cuántos. Si hay por descontar o por anotar, pedir esta ruta hace que la nube los intente después de responder. `local` es el mismo de «Hoy»: desde cuándo no hay noticias de la caja. El costo de cada plato lo calcula el panel con `@pos/core`.
- **Editar** usa `POST /v1/panel/edits`, con el mismo `after` y el mismo 409 que la carta:

| `operation` | `data` |
|---|---|
| `inventory.activation` | `{ enabled }` |
| `inventory.ingredient` | El insumo completo |
| `inventory.warehouse` | `{ id, name, active }` |
| `inventory.station_warehouse` | `{ station_id, warehouse_id }` (`null`: la primera bodega) |
| `inventory.recipe` | La receta completa, con sus líneas. Cada línea lleva `unit`, la unidad del insumo o la sub-receta que vio la pantalla: si cambió, 409 |
| `inventory.changes` | `{ changes: [{ operation, data }] }`, de 1 a 200 de las cuatro anteriores. Se guardan todas o ninguna, comparadas con el mismo `after`. La usa «Deshacer» cuando el cambio tocó varias cosas |

  Todas piden `manage_inventory`. No avisan a los hubs: no tienen nada que bajar. Con el inventario apagado, solo se acepta activarlo.
- **Movimientos** (`movement.type`): `initial` (cuánto hay y, si se sabe, el costo), `adjustment` (más o menos, con motivo) y `cost_adjustment` (el costo correcto, con motivo). Todos llevan `unit`, la unidad del insumo que vio la pantalla. El `id` lo crea la pantalla: enviado dos veces igual (también la unidad), cuenta una. El historial de un insumo devuelve ese `id`, para que la pantalla reconozca el suyo si se perdió la respuesta; es `null` en los que no se hicieron en el panel.
- **Los de los pedidos** (`consumption`, `return`, `waste`) no se piden: salen de los eventos. En el historial traen `order: { dish, units, table, channel, number }` (`table` es el nombre en el plano, o `null`) y `correction` (corrige uno anterior porque algo del pedido llegó tarde). Una merma sale en un solo renglón, aunque el libro guarda dos movimientos.
- **`after`** es la `sequence` que mostraba la pantalla para ese insumo en esa bodega (`null` si no tenía). Da **409** si alguien registró otro movimiento a mano después, si el insumo cambió de unidad o si el `id` ya se usó para algo distinto. La `sequence` es la cuenta de ese restaurante. Lo que descuentan las ventas no da conflicto.

- **Bodegas por sede:** activar crea «Bodega principal» en todas las sedes; una sede nueva recibe la suya cuando llega su primera copia o al volver a activar.

### Registros de otra sede

Una sesión o un hub solo escriben registros de su sede y los del restaurante. Si el `id` ya existe **con otra sede**, la edición se rechaza («Eso es de otra sede: cierra y vuelve a abrir esta pantalla») y no se guarda nada; el SQL lo comprueba también (`ON CONFLICT … WHERE location_id IS NOT DISTINCT FROM …`). Vale para todas las entidades y para la copia de un hub, que salta esas filas y las cuenta en `skipped`. La copia se compara con la sede **del hub que la envía**, no con la que dice la copia: una sede ajena o inventada no se importa ni recibe bodega.

## Panel (apps/pos)

- **Entrada:** una segunda entrada de la app, `panel.html` con `src/panel/`, que se compila a `dist-panel`. El Worker la sirve con Workers Static Assets: `run_worker_first: ["/v1/*"]` y `not_found_handling: "single-page-application"`.
- **Reutiliza** el design system (`src/ui`) y las pantallas de Reportes (el contenido, sin reimprimir el cierre Z).
- **Diseño:** primero para el celular.
- **En la 1.11c-1:**
  - consulta el tablero cada 15 s mientras está a la vista;
  - si no hay respuesta, dice desde qué hora tiene los datos.
- **En vivo (1.11c-2, `src/panel/live.ts`):**
  - un WebSocket por pestaña, a `wss://<host>/v1/panel/live`, abierto solo con sesión y con la pestaña a la vista (escondida lo cierra: Safari los corta igual);
  - manda `ping` cada 25 s; sin `pong` en 10 s da el socket por muerto y reconecta;
  - reconecta a los 1, 2, 5, 10, 20 y 30 s (y luego cada 30 s), cada espera con ±20 % de azar; al volver a la vista o con el evento `online`, al instante. La espera y el conteo de fallos vuelven a cero solo cuando el socket lleva **5 s vivo**: un servidor que acepta y corta enseguida no se reintenta cada segundo;
  - con un cierre 4401 (sesión vencida, revisión de cada hora o más de 10 sockets de la misma sesión), o tras 3 intentos seguidos que no abren (así se ve un 401 en el saludo), pregunta `me()`: si da 401 vuelve a «Entrar» con «Tu sesión se cerró»; si no, abre otro socket. Un `online` que llega mientras pregunta no se pierde: al terminar conecta al instante;
  - con un cierre **1008** (el navegador mandó algo que no es `ping`) no reintenta en bucle: queda sin socket hasta que la pestaña vuelva a la vista o regrese el internet, y mientras tanto las pantallas leen cada 15 s;
  - estados `connecting`, `live` y `down`; junto al título de cada pantalla, en pequeño y en gris: «En vivo», «Conectando…» o «Se actualiza cada 15 s»;
  - al reabrir tras una caída avisa «cambió» (lo que pasó mientras no se oyó).
- **En la 1.11c-3:**
  - **Reportes** con «Hoy», «Ayer», «Últimos 7 días», «Este mes», «Mes pasado», «Este año» y «Otras fechas» sin límite (la caja sigue con 62 días y sin «Este año»: «Los períodos más largos los ve el dueño en el panel de Faro»). Mientras la nube suma un período largo, «Preparando el reporte: X de Y días…» y vuelve a pedir sola cada 0,3 s (hasta 40 veces; elegir otro período detiene la anterior). Con más de 31 días, las tarjetas «Anulaciones y cancelaciones» y «Descuentos y cortesías» muestran cuántos y cuánto, con la nota del detalle;
  - **CSV** con «Ventas por día» y, con más de 31 días, los totales en vez de las listas;
  - **Salón:** las mesas cuya cocina va demorada o muy demorada (los mismos minutos de la pantalla de cocina, de su ticket más viejo sin terminar) llevan «Cocina demorada» o «Cocina muy demorada» con su ícono en la lista, y en el plano una marca roja o ámbar con «Demora» en la esquina (en la vista 3D, un anillo en el piso y «Demorada» en la etiqueta, [ADR-025](DECISIONES.md#adr-025--el-plano-del-salón-en-3d-dibujado-con-threejs-sobre-los-datos-de-siempre)); la leyenda cuenta cuántas. Lo que ya está listo para llevar no cuenta;
  - **Hoy:** la tarjeta «Cajas abiertas» con quién abrió cada caja y desde qué hora (más de dos: cuántas) y el efectivo que debe haber en todas; al tocarla va a Caja.
- **Estados de los datos** (`DataStatus.tsx`, en las cinco pantallas): «Leyendo…» pasa a «Tarda más de lo normal» a los 5 s; si una lectura falla, el aviso sale una sola vez, con la hora de las cifras y un botón **«Intentar ahora»**; «Sin noticias del restaurante desde las HH:MM» trae una segunda línea: «Puede que la caja esté apagada o sin internet. Las cifras son de las HH:MM.».
- **Relectura** (`poller.ts`): con `changed`, la pantalla visible vuelve a leer como mucho cada **3 s** en Salón y Cocina y cada **10 s** en Hoy, Caja, Alertas y Reportes (estos solo si el período llega a hoy), sin peticiones encimadas: si llega otro aviso durante una lectura, hace una más al terminar. La consulta de respaldo sigue: cada **60 s** con el socket vivo y cada **15 s** sin él. Escondida no pide; al volver a la vista pide al instante.
- **Editar (1.11b y cierre de la Fase 1, `src/panel/PanelEdit.tsx`):** solo con «Entrar desde fuera del local» y algo que se pueda editar. En el celular, quien edita tiene **Editar** en la barra de abajo (si no cabe, «Cocina» pasa a **Más**), y la pantalla abre en la última pestaña que usó en esa pestaña del navegador. Pestañas (`role="tablist"`) según los permisos:
  - **Carta y precios** y **Plano** (`edit_catalog`; precios también con `edit_prices`): los mismos editores de la caja (`floor/Menu.tsx`, `floor/FloorPlanEditor.tsx`), que leen y guardan por la fuente del panel (`src/panel/editing.ts`). El panel arma el catálogo de edición con los registros como lo hace el hub;
  - **Cocina e impresoras** (`manage_devices`): el editor de la caja (`floor/KitchenSettings.tsx`): impresoras con sus estaciones y su respaldo, timbre por impresora, tiempos de demora, cursos, notas rápidas y «Mesas por mesero». Sin lo que solo sabe el PC de caja: el estado de las impresoras, «Imprimir prueba», las impresoras instaladas en Windows (el nombre se escribe) y las pantallas de cocina;
  - **Caja y pagos** (`manage_devices`): el editor de la caja (`floor/RegisterSettings.tsx`): medios de pago, orden del cobro, datáfonos, propina sugerida, diferencia que se justifica, impresora y encabezado de la precuenta, impresora del cajón. Sin «Probar el cajón»;
  - **Personal y roles** (`manage_users`): el editor de la caja (`floor/Staff.tsx`): personas (con PIN nuevo, correo o usuario) y roles con sus permisos. Sin bloquear, sin contraseña temporal nueva y sin equipos: bloquear está en **Personal** (1.11d) y lo demás es del PC de caja.

  El panel lee la configuración de la sede uniendo la del restaurante y la de la sede (`printer_beep_ids`, impresoras de precuenta y del cajón), con los valores de fábrica para lo que falte. Cada guardado usa la operación de `packages/core/src/records`; el primero después de leer lleva su `after`. Un conflicto dice «Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.» y recarga lo nuevo. Salir del **Plano** con cambios sin guardar (otra sección, otra pestaña de Editar o «atrás» del navegador) pregunta primero.
- **Acciones a distancia (1.11d, `src/panel/PanelActions.tsx`):**
  - **Solicitudes pendientes** arriba de todas las pestañas, con un contador, para quien tiene «Autorizar a distancia»: qué se pide, mesa, producto, monto, quién lo pide, desde qué equipo y cuánto falta para que venza. «Autorizar» y «Rechazar» van directo;
  - **Carta** (`/menu`): buscar (tolerante a errores) y «Agotar» o «Ya hay» por producto o variante;
  - **Personal** (`/staff`): «Cerrar sesiones» y «Bloquear», cada uno con su «¿Seguro?» (el bloqueo pide el motivo); «Desbloquear»;
  - con el local sin conexión, las acciones avisan antes: «El local no tiene conexión: no se puede aplicar ahora»;
  - cada acción dice si se aplicó, se rechazó (con el motivo del hub) o venció. Los datos se leen cada 15 s, y al instante con el aviso `actions`.

- **Inventario (2.1 a 2.3, `src/panel/PanelInventory.tsx`):** en `/inventory`, solo con «Administrar inventario»; en el celular está en **Más**. Apagado, explica los tres pasos y ofrece «Activar el inventario». Lee al abrir y después de cada guardado; no se refresca sola, salvo mientras la nube está descontando ventas («Descontando los insumos de 3 pedidos…»): cada 4 s, hasta 15 veces. Si algunos no se han podido descontar, lo dice, aclara que las ventas están completas y vuelve a leer a la hora del siguiente intento: cuando se logra, el aviso se va solo. Si hace más de 2 minutos no hay noticias de la caja, dice desde cuándo, que revise si el PC de caja está encendido y con internet, y que esas ventas se descontarán al volver. Si llegaron pedidos con hora de antes de activar, dice cuántos no se descontaron, que no hay nada que arreglar si la caja estuvo sin internet, qué contar si no, y que el aviso se quita solo a los 7 días. Donde dice «avisa a Faro» sale el botón de soporte. Arriba dice de cuándo son los datos («Actualizado 9:41 p. m.»).
  - **Insumos:** búsqueda tolerante, un aviso arriba con cuántos están **en negativo** (rojo, con qué significa y qué hacer; el mismo texto sale en la lista y en la ficha), cuántos se **vendieron sin contar** y cuántos están **bajo el mínimo**, cada uno con su botón, que filtra la lista y deja el foco en el filtro; filtros «En negativo», «Vendidos sin contar» (si hay), «Bajo el mínimo», «Sin costo» y «Archivados (n)»; cada fila dice cuánto hay y cuánto cuesta por unidad de compra, o «Sin contar · vendidos 500 g». Lo que hay suma solo las bodegas contadas; si se vendió desde otra, agrega «Falta contar una bodega: vendidos 500 g». Al abrir uno (`InventoryIngredient.tsx`): **Cuánto hay** (por bodega: **Contar lo que hay**, la primera vez y las siguientes, con el cursor ya en la cantidad: dice «Hay 5 kilos y contaste 3: se restan 2 kilos», y si se vendió mientras tanto, un solo aviso con las cifras: «Mientras contabas se vendió: ahora hay 4 kilos. Tu conteo es 3 kilos: se resta 1 kilo.»; **Hay menos o hay más** con su motivo a un toque, sin ninguno ya puesto, y la corrección del costo. Al abrir un formulario vuelve a leer la existencia y avisa si las ventas la cambiaron. «Volver» conserva lo escrito: la ficha dice «Dejaste sin guardar…» con **Seguir**, y cerrar pregunta. Antes de guardar un ajuste dice cómo queda: «Queda en 250 kilos (250.000 gramos)»; «1.250» en kilos se pregunta), **Datos** y **Movimientos** (filtros «Todos», «Ajustes y conteos», «Ventas» y «Devoluciones y mermas», resueltos en la nube; un encabezado por día («Hoy», «Ayer» o la fecha), y en cada fila la hora, la persona, cuánto quedó y la bodega si hay varias. Las ventas dicen el plato y la mesa o el pedido: «2 Pizza Margarita · Mesa 5»; la devolución, la merma, lo cobrado sin enviar y las correcciones dicen por qué);
  - **Recetas:** los platos y bebidas de la carta con lo que cuestan, lo que dejan y su porcentaje de costo; filtros «Sin receta», «Sub-recetas», «Opciones» y «Archivados (n)» (lo que salió de la carta con su receta puesta, para poder quitarla). La receta (`InventoryRecipe.tsx`) recalcula el costo mientras se escribe. Se arma sin soltar el teclado: «harina 250» y Enter agrega el insumo con su cantidad y deja el buscador listo; si no se escribió la cantidad, el foco va a ella y Enter vuelve al buscador. Acepta la unidad escrita («harina 0,5 kg»); si se puede leer de dos maneras, pregunta, y si no se puede agregar, dice por qué ([DINERO.md](DINERO.md#cómo-se-lee-lo-que-se-escribe)). La lectura está en `quick-line.ts`. La merma está detrás de «+ merma»;
  - **Bodegas:** las de la sede con su valor, qué bodega usa cada estación (con dos o más) y «Apagar el inventario»;
  - un conflicto dice «Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.», trae lo que guardó la otra persona y conserva lo que se estaba escribiendo. Una línea que la otra persona quitó se va, salvo que aquí se haya cambiado: entonces queda marcada. Si quitó la receta entera, no se guarda hasta tocar «Volver a poner la receta». Una sub-receta archivada es de solo lectura hasta tocar «Volver a usarla», también si otra persona la archivó mientras se editaba;
  - si se perdió la respuesta de un movimiento, al leer de nuevo busca su `id` en el historial: si quedó guardado, lo dice y cierra el formulario para que nadie lo repita. Solo dice «Otra persona…» si lo comprobó;
  - **Deshacer** en el aviso al archivar o volver a usar, al quitar una receta o una línea y al cambiar la bodega de una estación. Va con la versión de ese cambio: si alguien guardó después, no se deshace nada y lo dice. Quitar una línea avisa «(falta Guardar)», y ese aviso se va al cerrar la receta;
  - **sin internet** no deja guardar, dice que lo escrito sigue ahí y vuelve a leer cada 15 s; junto a los botones apagados dice «Disponible cuando vuelva el internet.».

## Soporte de Faro (cierre de la Fase 1)

`GET /v1/support` (público, sin sesión) responde `{ "whatsapp": "573001234567" | null }`. Lo pone `POST /v1/admin/support` (token de administración, o `admin support-whatsapp <número|none>`). Donde una pantalla dice «avisa a Faro» (entrar al panel, el inventario, la instalación, «Copia en la nube» y el cierre de caja), sale **«Escribir a Faro por WhatsApp»** con ese número; sin número, solo el texto.
