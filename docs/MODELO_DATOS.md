# Modelo de datos

Entidades del sistema y cómo se relacionan. Las fórmulas de dinero están en [DINERO.md](DINERO.md). Decisiones de fondo: [ADR-004](DECISIONES.md#adr-004--dinero-en-pesos-enteros-decimales-solo-dentro-del-cálculo-fiscal) (dinero), [ADR-005](DECISIONES.md#adr-005--los-pedidos-son-eventos-que-solo-se-agregan-nada-se-borra) (eventos), [ADR-006](DECISIONES.md#adr-006--ids-ulid-del-dispositivo-el-orden-lo-da-la-secuencia-del-hub) (IDs) y [ADR-008](DECISIONES.md#adr-008--inicio-de-sesión-solo-con-pin-generado-por-el-sistema) (PIN). La sincronización está en [SYNC.md](SYNC.md).

La columna **Fase** dice en qué fase se crea la tabla: la tarea 0.4 migra solo las marcadas **0**; las demás se migran en su fase.

## Convenciones

### Campos comunes

Registros versionados (categoría V):

| Campo | Tipo | Notas |
|---|---|---|
| `id` | texto (ULID) | Generado en el nodo que crea el registro. |
| `restaurant_id` | ULID | En todas las tablas: el sistema será multirestaurante. |
| `created_at`, `updated_at` | texto ISO 8601 UTC | Hora del hub. |
| `version` | entero | Valor del contador global de cambios del catálogo al guardar (ver [SYNC.md](SYNC.md#catálogo-y-configuración)). |
| `user_id`, `device_id` | ULID | Quién hizo el último cambio y desde dónde. |
| `active` | booleano | Los registros se archivan, nunca se borran. También en las tablas de unión. |

Los **eventos** (categoría E) no llevan `updated_at` ni `version` porque nunca cambian: llevan el sobre descrito en [SYNC.md](SYNC.md#sobre-del-evento).

### Tipos

| Dato | Cómo se guarda | Ejemplo |
|---|---|---|
| Dinero | **Entero en pesos, ≥ 0**. Con signo solo `rounding_adjustment` y `variance` del turno. Límites en [DINERO.md](DINERO.md#principios) | `40900` = $40.900 |
| Valores fiscales del documento DIAN | Entero en **centésimas de peso** | `3787037` = $37.870,37 |
| Porcentajes y tarifas | Entero en **puntos básicos** (1 % = 100) | `800` = 8 % |
| Cantidad vendida | Entero de unidades, > 0. No se vende por peso. | `2` |
| Cantidad de insumo (Fase 2) | Entero en **milésimas** de la unidad base (con signo en movimientos) | 7,5 g → `7500` |
| Fracción (ítem compartido) | Numerador y denominador enteros | 1/3 de botella → `{ n: 1, d: 3 }` |
| Fecha y hora | Texto ISO 8601 en UTC | `2026-10-23T22:09:18.939Z` |
| Día operativo | Texto `AAAA-MM-DD` | venta a la 1 a. m. del 24 → `2026-10-23` |
| Estados y tipos | Texto de una lista cerrada definida en `packages/core` | `'open'` |

No hay ningún número con decimales en la base de datos. Los cálculos intermedios que multiplican montos (repartos, desglose fiscal) usan `BigInt` y devuelven enteros seguros; los esquemas Zod rechazan fracciones, negativos donde no corresponde y enteros fuera de rango.

### Categorías

| Categoría | Qué es | Reglas |
|---|---|---|
| **E** · evento | Hecho que solo se agrega. Una sola tabla `events` para todo (pedidos, mesas, productos, caja, conciliación, auditoría). | **Ni `UPDATE` ni `DELETE`.** Una prueba automática lo verifica. |
| **P** · proyección | Estado calculado a partir de eventos (pedido, ítems, cuentas, pagos, turnos). | Tabla materializada en el hub y en el dispositivo. Se puede borrar y reconstruir aplicando los eventos en orden (comando `rebuild`). |
| **V** · versionado | Catálogo y configuración. | Desde la tarea 1.11b lo escribe la nube ([ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)), que lo guarda en `records` y lo baja a cada hub; un hub sin cuenta en la nube lo escribe él solo. Se archiva, no se borra. Cada cambio también se registra como evento `CatalogChanged` (antes y después), que sirve de historial para validar precios copiados y de auditoría. |
| **L** · local | Datos propios de un nodo que nunca se sincronizan. | Credenciales, sesiones, colas, cursores. |

## Diagrama del núcleo (fases 0 y 1)

```mermaid
erDiagram
  restaurants ||--o{ locations : tiene
  locations ||--o{ zones : tiene
  zones ||--o{ dining_tables : tiene
  zones ||--o{ floor_plan_elements : tiene
  locations ||--o{ Register : tiene
  locations ||--o{ devices : tiene
  restaurants ||--o{ users : emplea
  roles ||--o{ users : asigna
  roles ||--o{ role_permissions : concede

  categories ||--o{ products : agrupa
  products ||--o{ variants : tiene
  products ||--o{ product_modifier_groups : usa
  modifier_groups ||--o{ modifiers : contiene
  products ||--o{ product_stations : "se prepara en"
  taxes ||--o{ products : grava

  events }o--|| orders : "forma (agregado)"
  dining_tables ||--o{ orders : ocupa
  orders ||--o{ order_items : contiene
  order_items ||--o{ order_item_modifiers : lleva
  orders ||--o{ Ticket : genera
  orders ||--o{ Check : "se divide en"
  Check ||--o{ Payment : recibe
  RegisterShift ||--o{ Payment : registra
  Register ||--o{ RegisterShift : abre
  RegisterShift ||--o{ ShiftMovement : tiene
```

## Organización y salón

| Entidad | Fase | Cat. | Campos principales |
|---|---|---|---|
| `restaurants` | 0 | V | `name`, `nit`, `config` (ver [Configuración](#configuración-del-restaurante)). `pin_salt` (migración 3): la sal de los PIN de todo el restaurante |
| `locations` | 0 | V | `name`, `address`, `time_zone` (`America/Bogota`) |
| `zones` | 0 | V | `location_id`, `name`, `position`, `level` |
| `dining_tables` | 0 | V | `zone_id`, `name` ("12", único entre las mesas activas del restaurante), `shape` (`round`, `square`, `rectangular`, `bar`), `x`, `y` (esquina superior izquierda), `width`, `height`, todo en **centímetros enteros**; `rotation` (grados enteros, alrededor del centro), `capacity` |
| `floor_plan_elements` | 1 | V | `zone_id`, `type` (`wall`, `door`, `plant`, `bar`, `text`), `text` (solo el de tipo texto), geometría igual que `dining_tables`. Parte del esquema de la migración 1 |
| `devices` | 0 | V | `location_id`, `name`, `type` (`waiter`, `register`, `kds`), `paired_at` (desde la 1.3b, cuándo lo registró el hub al entrar por primera vez), `revoked_at`, `revocation_sequence`, `station_ids` (solo las pantallas de cocina: qué estaciones muestran, ADR-015) |
| `device_credentials` | 0 | L (hub) | `device_id`, `token_hash` |

El plano se edita desde la caja con la misma API que el catálogo (`POST /api/catalog/changes`, permiso `edit_catalog`). El hub no deja archivar una mesa con un pedido abierto ni una zona con mesas activas. Los cambios del plano no van al historial `catalog_changes` (no afectan precios).

El estado de una mesa (libre, ocupada, con pedido enviado, precuenta, por pagar, sucia, unida a otra) **no se guarda en `dining_tables`**: es la proyección `TableStatus`, calculada a partir de los pedidos abiertos y de los eventos de mesa.

## Usuarios y permisos

| Entidad | Fase | Cat. | Campos principales |
|---|---|---|---|
| `users` | 0 | V | `name`, `role_id`, `screen` (1 en el usuario técnico de una pantalla de cocina: no es una persona, no sale en Personal ni entra con PIN o contraseña, ADR-015). Desde la tarea 1.11d ([ADR-020](DECISIONES.md#adr-020--acciones-a-distancia-desde-el-panel-el-camino-nube--hub), migración 0006): `blocked_at`, `blocked_by` y `blocked_reason` (obligatorio, hasta 200 letras). Bloqueada, la persona no entra con PIN ni con correo, sus sesiones se cierran y sale de las instantáneas que dan acceso al panel; conserva su rol, su PIN y su cuenta. Es distinto de archivar (`active`) |
| `user_credentials` | 0 | L (hub) | `user_id`, `pin_hash` (desde la tarea 1.12, verificador scrypt determinista del PIN con la sal del restaurante, `restaurants.pin_salt`: no depende del PC y viaja en la copia de la nube; el HMAC con la clave del hub de antes se convierte al arrancar; único entre usuarios activos), `pin_generated_at`. Desde la tarea 1.3b (hoy parte del esquema de la migración 1): `username` (en minúsculas, único entre los activos **de cada restaurante**) y `password_hash` (scrypt con sal), que van juntos, y `password_changed_at`. Desde la tarea 1.15 ([ADR-019](DECISIONES.md#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros), migración 0004): `email` (la cuenta de Faro, en minúsculas, único entre los activos de cada restaurante); `pin_hash` y `pin_generated_at` son opcionales: **quien tiene correo no tiene PIN ni usuario**, y quien entra con contraseña tampoco tiene PIN; `account_link` (`local` sin correo, `pending` creada aquí y por subir, `linked` con la huella de la nube, `needs_confirmation` el correo ya tenía cuenta y la persona debe entrar una vez con su contraseña de Faro); `must_change_password`; `local_override` (contraseña temporal puesta sin internet, sirve solo en ese PC y nunca viaja en la copia) y, desde la migración 0005, `local_override_kind`: `staff` si la dio quien administra el personal (al volver la red se sube como la de Faro si la cuenta es solo de ese restaurante) o `recovery` si la dio `pnpm reset-admin` (nunca sube: al volver la red se olvida; las que ya existían antes de la 0005 quedan como `recovery`, porque no se sabe quién las puso); `cloud_password_at` (desde cuándo vale la contraseña de la nube). El usuario de antes sigue mientras alguien activo no tenga correo. Ni el PIN ni la contraseña escritos se guardan o se registran. |
| `roles` | 0 | V | `name`, `system` (los de fábrica no se renombran ni se archivan; sus permisos sí cambian), `system_key` (desde la 1.15: `admin`, `supervisor`, `cashier`, `reports`, `waiter`; el hub reconoce los de fábrica por esta clave y no por el nombre), `hidden` (el rol «Pantalla de cocina», con `SCREEN_PERMISSIONS`: no se ve, no se edita ni se asigna a personas) |
| `role_permissions` | 0 | V | `role_id`, `permission` |
| `sessions` | 0 | L (hub) | `user_id`, `device_id`, `secret_hash`, `start`, `last_used` (avanza también con los eventos recibidos), `closed_at`; desde la migración 0005, `local_override` (1 si se abrió con la contraseña temporal de ese PC: cuando esa contraseña se olvida, se rechaza o vence, la sesión se cierra); desde la 0006, `closed_by_block` (1 si la cerró un bloqueo: lo hecho en ella antes del bloqueo que llega tarde va a revisión, aunque la persona ya esté desbloqueada) |
| `authorizations` | 0 | L (hub) | Comprobante de un solo uso emitido cuando un supervisor escribe su PIN: `supervisor_id`, `action`, `aggregate_id`, `event_id` que autoriza, `content_hash` (huella SHA-256 del evento exacto que se autorizó), `session_id` que lo pidió, `issued_at`, `used_at`. Al aceptar el evento, el hub copia el supervisor en `authorized_by_id` del evento. Desde la 1.11d, `remote_request_id`: el comprobante salió de una autorización a distancia (`supervisor_id` es quien la aprobó en el panel) |
| `remote_authorizations` | 1.11d | L (hub) | La solicitud de autorización a distancia de un mesero: `session_id`, `requested_by`, `device_id`, `action`, `aggregate_id`, `event_id`, `content_hash`, `order_sequence` (la última secuencia del pedido al pedirla: si cambia, la aprobación no vale), `summary` (lo que ve el panel, armado por el hub desde su pedido), `created_at`, `expires_at` (5 minutos), `status` (`pending`, `approved`, `rejected`, `canceled`, `expired`), `decided_by`, `decided_at`, `reason`, `authorization_id`, `reported_at` |
| `remote_commands` | 1.11d | L (hub) | Cada comando que llegó del panel por el canal: `kind`, `data`, `requested_by` y su nombre, `issued_at`, `expires_at`, `received_at`, `status` (`received`, `applied`, `rejected`), `reason`, `message`, `finished_at`, `reported_at` |
| `Marcacion` | 1 | E | Evento `MarcacionRegistrada`: `user_id`, `type` (`entrada`, `salida`) |

Las tablas de credenciales **solo existen en el hub** y no se sincronizan entre equipos (ADR-008). Desde la 1.12 viajan a la nube solo como verificadores en la copia de la sede, y desde la 1.15 la nube es la fuente de la contraseña de cada cuenta: el hub baja su huella ([SYNC.md](SYNC.md#cuentas-de-faro-tarea-115)).

En la nube (migración 10, cierre de pendientes de la Fase 1): `sign_in_failures`, los intentos fallidos de entrar que suben los PC de caja (`location_id`, `hub_id`, `at`, `business_day`, `kind`, `user_id`, `label`, `device_id`, `device_name`, `locked`, `received_at`), con seguridad por fila por restaurante; el panel los muestra a quien cierra la caja o ve reportes ([PANEL.md](PANEL.md#caja)).

En la nube (migración 5, tarea 1.11d): `remote_commands` (cada comando del panel, su sesión, su hub y cómo terminó: `sent`, `not_delivered`, `applied`, `rejected`) y `authorization_requests` (las solicitudes como las sube el hub), las dos con seguridad por fila por restaurante ([PANEL.md](PANEL.md#acciones-a-distancia-111d)).

En la nube (migración 4): `account_restaurants` es la **membresía** de una cuenta en un restaurante (`user_id` de la persona allí, `source` `faro` o `hub`, `confirmed_at`), y `restaurant_members` dice quién tiene cuenta en cada sede y con qué permisos (instantánea `members`, sin huella).

### Permisos

Las claves de permiso son fijas y están definidas en `packages/core`, con su nombre para la pantalla (`PERMISSION_DESCRIPTIONS`). **Qué roles las tienen lo decide cada restaurante** en la pantalla **Personal y roles** (`role_permissions`, tarea 1.3b): el administrador crea los roles que quiera y marca sus permisos. Siempre debe quedar al menos una persona activa, con correo (o un usuario de antes), que pueda `manage_users`.

Quien entra con PIN no puede tener ningún permiso de `EMAIL_PERMISSIONS` (cobrar, anular pagos, cerrar mesas, reabrir cuentas, turnos y movimientos de caja, abrir el cajón, editar la carta o los precios, ver reportes, administrar personal o equipos, entrar desde fuera del local): el hub no lo deja entrar con PIN y no deja guardar una persona o un rol que quede así. Un PIN solo autoriza `AUTHORIZABLE_PERMISSIONS` (anular lo enviado, cancelar un pedido, descuentos, cortesías y pasar una mesa a otro mesero), y solo el de alguien que entra con PIN (ADR-019).

Los cinco roles de fábrica ([ADR-013](DECISIONES.md#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña), [ADR-019](DECISIONES.md#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros)) son solo el punto de partida de un restaurante nuevo:

| Permiso | Administrador del sistema | Supervisor | Cajero | Reportes | Mesero |
|---|:-:|:-:|:-:|:-:|:-:|
| `take_order` (abrir, agregar, enviar, mover, unir) | ✓ | ✓ | ✓ | | ✓ |
| `remove_unsent_item` | ✓ | ✓ | ✓ | | ✓ |
| `void_sent_item` | ✓ | ✓ | ✓ | | |
| `cancel_order` | ✓ | ✓ | ✓ | | |
| `apply_discount` | ✓ | ✓ | ✓ | | |
| `comp` | ✓ | ✓ | ✓ | | |
| `reassign_table` | ✓ | ✓ | ✓ | | |
| `split_check` | ✓ | | ✓ | | |
| `record_payment` | ✓ | | ✓ | | |
| `void_payment` | ✓ | | | | |
| `close_table` | ✓ | | ✓ | | |
| `reopen_check` | ✓ | | | | |
| `open_register_shift`, `close_register_shift` | ✓ | | ✓ | | |
| `cash_movement` | ✓ | | ✓ | | |
| `open_drawer_no_sale` |
| `ActionAudited` | system | `action` (`z_report_reprinted`, `cash_drawer_tested`, `print_job_discarded`, `conflict_reviewed` y `quarantine_discarded` (la revisión de «Para revisar»: `target_id` = el evento); desde el cierre de pendientes de la Fase 1, `held_payment_recorded` y `held_payment_discarded`: un pago retenido que el cajero rescató al cerrar, con `target_id` = el evento retenido y el motivo en `detail`), `target_id`, `detail`. Lo crea **solo el hub**, para acciones sensibles que no tienen evento propio; nunca lleva `related` | — (lo crea el hub) | ✓ | | | | |
| `mark_preparation` (en preparación, listo, entregado) | ✓ | ✓ | | | ✓ |
| `mark_product_sold_out` | ✓ | | ✓ | | |
| `edit_catalog`, `edit_prices` | ✓ | | | | |
| `manage_users`, `manage_devices` | ✓ | | | | |
| `manage_inventory` (insumos, recetas, costos y existencias, solo en el panel; tarea 2.1) | ✓ | | | | |
| `view_reports` | ✓ | | | ✓ | |
| `view_own_reports` | | ✓ | ✓ | | ✓ |
| `remote_access` (entrar al panel de la nube, [ADR-017](DECISIONES.md#adr-017--panel-del-dueño-en-la-nube-en-vivo-y-con-acciones-a-distancia)) | ✓ | | | ✓ | |
| `authorize_remotely` (autorizar desde el panel lo que pide el PIN de un supervisor, [ADR-020](DECISIONES.md#adr-020--acciones-a-distancia-desde-el-panel-el-camino-nube--hub)) | ✓ | | | | |

El administrador del sistema, el cajero y Reportes entran con correo; el supervisor y el mesero, con PIN. El cajero tiene las acciones que autoriza el supervisor para hacerlas desde la caja con su propia sesión cuando no hay supervisor.

Un hub de antes de la 1.15 reconoce sus roles de fábrica por su nombre de antes, renombra «Administrador» a «Administrador del sistema» y recibe el rol Supervisor; los permisos de sus roles no cambian (su Cajero no recibe cortesías ni cancelar). Un hub de antes de la 1.3b conserva lo suyo: Contador pasa a llamarse Reportes, y Gerente y Cocina quedan como roles propios del restaurante, con sus permisos y su gente. Los permisos de los roles que ya existían no se tocan, con una excepción: un hub de antes de la 1.11c le da `remote_access` al rol Administrador **una sola vez** al arrancar (contador local `remote_access_granted`); si el administrador se lo quita después, no vuelve. Lo mismo con `authorize_remotely` en un hub de antes de la 1.11d (contador `authorize_remotely_granted`). Para autorizar desde el panel hace falta también `remote_access`.

Una acción está permitida si el usuario tiene el permiso **o** si el evento trae un comprobante válido de un supervisor que lo tiene. Reglas adicionales: pagos, cierres y movimientos de caja **solo desde un dispositivo `register`** (un equipo pasa a ser de caja cuando alguien que cobra entra en él con correo y contraseña); el supervisor no puede autorizarse a sí mismo.

## Catálogo

| Entidad | Fase | Cat. | Campos principales |
|---|---|---|---|
| `categories` | 0 | V | `name`, `position`, `station_id` por defecto, `photo` |
| `products` | 0 | V | `category_id`, `name`, `description`, `price` (pesos, ≥ 0, **incluye impuesto**), `tax_id`, `photo` (opcional, desde la 1.3c: nombre del archivo en `data/photos/` del hub, que es la huella de su contenido; se cambia solo con `POST /api/catalog/photos`), `favorite` |
| `variants` | 0 | V | `product_id`, `name` ("Copa", "Botella"), `price` (reemplaza el del producto), `position`. Si un producto tiene variantes, el ítem del pedido **debe** elegir una ([DINERO.md](DINERO.md#precio-copiado)) |
| `modifier_groups` | 0 | V | `name` ("Término", "Sabor", "Adicionales"), `minimum`, `maximum` (sabor obligatorio: 1 y 1) |
| `product_modifier_groups` | 0 | V | `product_id`, `group_id`, `position` |
| `modifiers` | 0 | V | `group_id`, `name`, `extra_price` (pesos, **≥ 0**; no hay modificadores que resten) |
| `stations` | 0 | V | `name` (cocina, barra), `position` |
| `product_stations` | 0 | V | `product_id`, `station_id` (un producto puede ir a varias) |
| `taxes` | 0 | V | `name`, `type` (`inc`, `iva`, `exempt`), `rate` (puntos básicos) — **(validar)** con contador |
| `Combo` | 1 | V | `product_id` del combo, ítems incluidos y su reparto de precio en pesos (suma exacta) |
| `PrecioCanal` | 1 | V | `product_id`/`variant_id`, `channel`, `price`, franja horaria (happy hour, brunch). La franja se evalúa con la hora del hub. |

Agotado (86) no es un campo editable: son los eventos `ProductSoldOut` / `ProductAvailable` (agregado `product`, desde la tarea 1.3), y la proyección `DisponibilidadProducto`, que cada equipo calcula con los eventos que tiene: lo confirmado en el orden del hub y, encima, lo propio pendiente. Sin `variant_id` se agota el producto entero; con ella, solo esa variante.

**Historial del catálogo** (tarea 1.1): cada cambio de un registro del catálogo deja una fila en la tabla inmutable `catalog_changes` del hub, con la versión que tomó del contador, la entidad, el registro, cómo estaba (`before`), cómo quedó (`after`), quién, desde qué equipo y cuándo. Ese es el `CatalogChanged` de la tabla de eventos de abajo. No va a la tabla `events` ni a la secuencia de los dispositivos: a ellos les llega el aviso `catalog` ([SYNC.md](SYNC.md#catálogo-y-configuración)). Con el historial, el hub sabe qué precio valía en cada `catalog_version` ([DINERO.md](DINERO.md#precio-copiado)). Al crearse (tarea 1.1) se llenó con el estado de cada registro en ese momento; hoy la tabla es parte del esquema de la migración 1.

## Configuración del restaurante

`restaurants.config` es un objeto validado con Zod. Parámetros de dinero y operación (valores por defecto del piloto):

| Parámetro | Por defecto | Notas |
|---|---|---|
| `business_day_start` | `"06:00"` | En la zona horaria de la sede. |
| `table_lock_by_waiter` | `false` | ADR-011. Desde el cierre de la Fase 1 se cumple: con él prendido, el hub rechaza (`table_locked`) lo que cambia el pedido de otro mesero (eventos con permiso `take_order` o `remove_unsent_item`, salvo abrirlo), menos para quien tiene `reassign_table`. Entregar, anular y cobrar no entran. La app muestra el pedido solo para ver, con el aviso. Se prende en «Cocina e impresoras → Mesas por mesero». |
| `cash_rounding` | `100` | Múltiplo en pesos para cobros en efectivo (ADR-004). |
| `suggested_tip` | `1000` (10 %) | Puntos básicos. |
| `tip_base` | `'pre_tax'` | Sobre la base sin INC (decisión del dueño) — **(validar)** tope legal con contador. |
| `tax_granularity` | `'line'` | Cómo se desglosa la base: por línea o por documento — **(validar)** con proveedor DIAN. |
| `sales_by_waiter` | `'added_by'` | A quién se cuentan las ventas en los reportes (las propinas van al fondo común). |
| `rounding_mode` | `'half_up'` | Redondeo de porcentajes y del desglose fiscal ([DINERO.md](DINERO.md#principios)). |
| `cash_rounding_mode` | `'nearest_half_down'` | Al múltiplo más cercano; la mitad, a favor del cliente. |
| `session_idle_min` | `30` | Minutos sin uso para cerrar la sesión en un dispositivo compartido. |
| `courses_enabled` | `false` | Si se toman pedidos por curso (entrada, fuerte, postre; retener y marchar). Apagado: no se ve «Curso» al tomar el pedido (ADR-011). |
| `kitchen_yellow_min` / `kitchen_red_min` | `10` / `20` | Minutos desde el envío tras los que lo de cocina pasa a ámbar y a rojo en «Pedidos en cocina» y en la pantalla de cocina (ADR-015). Se cambian en «Cocina e impresoras». |
| `brand` | `"faro"` | **Sin uso** desde el [ADR-024](DECISIONES.md#adr-024--un-solo-look--feel-se-quita-la-marca-por-restaurante): todos ven Faro igual. Se conserva lo guardado y se acepta porque un PC de caja con la 0.15 todavía la lee y la manda. |
| `payment_methods` | efectivo, tarjeta, Nequi, Daviplata, Bre-B, transferencia | Los que salen al cobrar, en ese orden (tarea 1.6). El efectivo siempre está. Se cambian en «Caja y pagos». |
| `pre_bill_printer_id` | `null` | Dónde sale la precuenta; sin impresora, solo se ve en pantalla (tarea 1.6). |
| `pre_bill_header` | `'name'` | Qué sale arriba de la precuenta impresa: el nombre del restaurante o su logo (`'logo'`) (2-nov-2026). |
| `cash_drawer_printer_id` | `null` | A qué impresora va conectado el cajón monedero (tarea 1.13). El hub lo abre solo, con el pulso `ESC p 0 25 250`, al guardar un `PaymentRecorded` o un `RefundRecorded` en efectivo y todo `CashMovementRecorded`; nunca por un evento `unapplied` ni por uno creado hace más de 2 minutos (`hub_estimated_time`: lo que llega tarde tras estar sin red no abre el cajón horas después). No es un trabajo de `print_jobs`: un intento y un reintento a los 1,5 s; si falla, queda en el registro del hub. Sin impresora, o con la elegida archivada, no se abre solo. Se elige y se prueba en «Caja y pagos». Solo sube a la nube cuando hay cajón. |
| `quick_notes` | «Sin hielo», «Sin sal», «Sin cebolla», «Sin picante», «Término medio», «Bien asado», «Para llevar» | Notas rápidas (cierre de la Fase 1): botones en la nota de cada línea; un toque la agrega, otro la quita. Hasta 12, de 1 a 30 letras, sin repetir. Se editan en «Cocina e impresoras». Solo suben a la nube si cambian. |
| `printer_beep_ids` | `[]` | Impresoras que suenan su timbre (`ESC B 3 2`) al llegar una comanda de cocina (cierre de la Fase 1); la precuenta, el cierre Z y la prueba no suenan. Se prende por impresora en «Cocina e impresoras». Solo sube a la nube si hay alguna. |
| `print_logo` | `null` | El logo para imprimir, ya en blanco y negro: `{ width, height, data }`, raster de 1 bit para `GS v 0` (ancho múltiplo de 8, hasta 384 × 240 puntos, `data` en base64). Lo convierte el equipo al subirlo. Solo sube a la nube cuando hay logo. |
| `register_variance_threshold` | `1000` | Desde qué diferencia (sobrante o faltante) el cierre de caja pide justificación (tarea 1.7). |
| `custom_methods` | `[]` | Medios que crea el restaurante, con `id`, `name` y `active` (hasta 20). Un pago con uno de ellos va con `method: 'other'` y `custom_method_id`. |

## Eventos

### Tabla `events`

Una sola tabla para todos los eventos. Columnas = el sobre de [SYNC.md](SYNC.md#sobre-del-evento): `id`, `type`, `schema_version`, `aggregate_type` (`order`, `table`, `product`, `catalog`, `register_shift`, `user`, `system`; desde la Fase 1 también `card_terminal`, `reconciliation` y, en la Fase 2, `document`), `aggregate_id`, `related`, `data`, `session_id`, `user_id`, `device_id`, `authorization_id`, `reason`, `device_time`, `hub_estimated_time`, `base_sequence`, y lo que agrega el hub: `sequence`, `received_at`, `business_day`, `assignments`, `affects` (pedidos a los que se aplica, resuelto por el hub), `authorized_by_id` y `unapplied`.

`unapplied` (tarea 1.7b, migración `0002_event_verdict`): `INTEGER NOT NULL DEFAULT 0 CHECK (unapplied IN (0, 1))`. Vale 1 cuando el hub guardó el evento como conflicto que su pedido **no aplica** (un pago a un pedido ya cerrado, la anulación de un producto ya anulado…); en el evento viaja como `unapplied: true` y solo cuando vale 1, así el JSON de los eventos viejos no cambia ni un byte ([SYNC.md](SYNC.md#la-marca-unapplied-tarea-17b)). La migración no rejuzga los eventos ya guardados: quedan en 0. La tabla sigue siendo solo de agregar (`UPDATE`/`DELETE` abortan).

`reason` vive solo en el sobre (no dentro de `data`). Los eventos que emite el propio hub usan el usuario y dispositivo `system`.

### Eventos del pedido (versión 1)

Cada tipo tiene su esquema Zod en `packages/core` (tarea 0.5). Los montos que salen de un cálculo (descuentos, divisiones, propinas sugeridas) **se guardan ya calculados en pesos dentro del evento**; la proyección solo los lee. Así, cambiar una fórmula en una versión futura nunca altera pedidos pasados.

| Evento | Datos principales | Permiso |
|---|---|---|
| `OrderOpened` | `channel`, `table_id`, `guests` | `take_order` |
| `WaiterAssigned` | `waiter_id` | `reassign_table` si no es al abrir |
| `GuestsChanged` | `guests` | `take_order` |
| `OrderNoteChanged` | `notes` (para todo el pedido: alergias, celebraciones; `null` la quita). Sale en cada comanda que se envíe después y en la pantalla de cocina. Si ya hay platos en cocina, queda pendiente (`unsentNote`) hasta `ChangesSent` | `take_order` |
| `ItemAdded` | `item_id`, `product_id`, `catalog_version`, `price_channel_id`, `variant_id`, **copias** de nombre y `unit_price`, **copia del impuesto** (`tax_type`, `rate`), `quantity`, `guest`, `course`, `modifiers` (con nombre y `extra_price` copiados; heredan el impuesto del ítem), `notes`. Nace `held` si su curso está retenido. | `take_order` |
| `ItemChanged` | `item_id`, nueva `quantity` / `guest` / `course` / `notes` — solo antes de enviar | `take_order` |
| `ItemRemoved` | `item_id` — solo antes de enviar; es también el "deshacer" | `remove_unsent_item` |
| `ItemsSent` | `tickets`: `[{ ticket_id, station_id, item_ids }]` | `take_order` |
| `ItemModifiedAfterSend` | `item_id`, cambio (notas, modificadores), `ticket_id` de modificación. No imprime: el ítem queda en `unsentChanges` hasta `ChangesSent` | `take_order` |
| `ChangesSent` | `item_ids` (los cambiados tras enviar), `order_note` (si va la nota del pedido). Es el «Enviar» de lo que cambió después del primer envío: sale una comanda «CAMBIO» por comanda original y la nota va en ella o, si la estación no tiene cambios, en una «NOTA NUEVA». Lo que otro equipo ya envió no se repite (`nothing_to_send`). Vale con el pedido cerrado | `take_order` |
| `TicketReprinted` | `ticket_id` | `take_order` |
| `CourseHeld` / `CourseFired` | `course` | `take_order` |
| `ItemInPreparation` / `ItemReady` / `ItemServed` | `item_ids` | `mark_preparation` |
| `ItemReturnedToQueue` | `item_ids` (recuperar algo marcado listo por error; desde el cierre de la Fase 1, también algo entregado, pasado el Deshacer) | `mark_preparation` |
| `ItemSplit` | `item_id`, `new_item_id` (distinto), `quantity`: separa unidades de una línea en otra igual (mismo precio, modificadores, nota, persona, curso y estado), para mover una sola unidad de una línea de varias (cierre de la Fase 1). Solo si quedan más unidades vigentes que las que se separan, sin descuentos, sin división y sin cambios sin enviar. La comanda de la línea nueva es la de su origen (`lineage`): un cambio de mesa o una reimpresión la encuentran | `take_order` |
| `ItemVoided` | `item_id`, `quantity` (anulación parcial: 1 de 3), `already_prepared` (si es merma), `ticket_id` de anulación | `void_sent_item` |
| `ItemsMoved` | `target_order_id`, **copia completa** de los ítems movidos (incluido `added_by`); va en el pedido origen con el destino en `related`. Los ítems conservan su `item_id`. | `take_order` |
| `OrderMovedTable` | `target_table_id` | `take_order` |
| `TablesMerged` / `TablesSeparated` | `table_ids`: mesas que el pedido ocupa además de la suya (un grupo grande, tarea 1.5). Van en el agregado del pedido, no en uno de mesa: el pedido es lo que ocupa las mesas. El hub no deja unir una mesa con otro pedido abierto. Un pedido ocupa sus mesas mientras tenga algo vigente o no tenga nada (recién abierto, o con lo no enviado quitado); pasar todo a otra mesa (`emptiedOnMove`) o anularlo todo las suelta. Cualquier evento que vuelva a ocupar una mesa (reabrir, agregar a un pedido vaciado) pasa por la misma revisión | `take_order` |
| `OrdersMerged` | `source_order_id`, copia de todas sus líneas (las anuladas del todo, como `voided`), `order_note` (empieza por la nota del destino y termina en la del origen) y `source_guests` (sus personas, que se suman al destino); solo si el origen no tiene pagos, descuentos, división ni cambios sin enviar. El origen queda cancelado y su mesa libre | `take_order` |
| `DiscountApplied` | `discount_id`, `scope` (`item`, `order`), `item_id`, `rule` (`percent` o `value`, informativa), `unit_count` (cortesía de 1 de 3), **`amounts`: pesos por línea ya prorrateados** ([DINERO.md](DINERO.md#descuentos)) | `apply_discount` o `comp` |
| `DiscountRemoved` | `discount_id` | `apply_discount` |
| `PreBillPrinted` | `check_id` (opcional), `subtotal`, `suggested_tip` en **pesos** tal como se imprimió | `take_order` |
| `CheckSplit` | `checks`: `[{ check_id, name, items (con fracción `{n, d}` en el ítem compartido), amount, suggested_tip }]` en pesos, calculados sobre el saldo; lo no asignado queda en `unassigned` y los pagos previos en `general` ([DINERO.md](DINERO.md#división-de-la-cuenta)) | `split_check` |
| `SplitUndone` | — (solo si ninguna cuenta tiene pagos) | `split_check` |
| `PaymentRecorded` | `payment_id`, `check_id`, `register_shift_id`, `method`, `amount`, `tip`, `tendered`, `change`, `rounding_adjustment` con la regla `rounding` (múltiplo y modo) que lo produjo, datos del datáfono (obligatorios con tarjeta; desde la 1.6 el número de aprobación es opcional y va `card_type`: crédito o débito), `charge_reference`, `custom_method_id` (con `method: 'other'`). El hub rechaza un medio apagado, un medio propio archivado y un datáfono que no está activo | `record_payment` |
| `PaymentVoided` | `payment_id`, `register_shift_id` del turno **actual** (donde cae la reversa) | `void_payment` |
| `RefundRecorded` | `payment_id`, `sale_amount`, `tip_amount` (topes en [DINERO.md](DINERO.md#pagos)), `method`, `register_shift_id` | `void_payment` |
| `RescueOrderCreated` | `original_order_id`, `waiter_id` (el del pedido original); lo emite el hub con un ID nuevo cuando llegan ítems a un pedido ya cerrado | — |
| `OrderClosed` | — (solo con saldo 0) | `close_table` |
| `OrderReopened` | — (si ya hubo documento DIAN, la diferencia va en una nota) | `reopen_check` |
| `OrderCanceled` | — (solo sin pagos vigentes) | `cancel_order`; `take_order` si el pedido no tiene ningún producto, ni anulado (solo libera la mesa; con «mesas por mesero», la de otro no). Si quien lo cancela lo veía sin productos y otro equipo ya le agregó alguno, el hub lo rechaza (`order_not_empty`), aunque tenga `cancel_order`: lo sabe por su `base_sequence` y sus propios eventos |

### Eventos de mesa, producto y caja

| Evento | Agregado | Datos principales | Permiso |
|---|---|---|---|
| `TableMarkedDirty` / `TableCleaned` | table | `table_id` (igual al `aggregate_id`, sin `related`). Desde el cierre de la Fase 1: se marca a mano desde una mesa libre («Marcar sucia», «Ya está limpia»). No es automático al cerrar la cuenta. Abrir un pedido en la mesa, pasarle uno o unirla quita la marca. `TableCleaned` solo quita «sucia» | `take_order` |
| `TableReserved` / `TableReservationCanceled` | table | `table_id`; `TableReserved` lleva `note` (para quién y a qué hora, hasta 100 letras, o `null`). Igual que la anterior: la marca la decide el último evento de la mesa, y sentar a alguien la quita. `TableReservationCanceled` solo quita «reservada» | `take_order` |
| `ProductSoldOut` / `ProductAvailable` | product | `product_id`, `variant_id` | `mark_product_sold_out` |
| `ShiftOpened` | register_shift | `register_id`, `base` (pesos). Desde la tarea 1.6 la caja es el equipo de caja donde se abre (`register_id` = su `device_id`). El hub no deja abrir un segundo turno en una caja que ya tiene uno, y un pago, anulación o reembolso solo cae en un turno abierto de la caja que lo registra | `open_register_shift` |
| `ShiftRegisterChanged` | register_shift | `register_id` (la caja que lo sigue, que es el equipo que lo registra), `previous_register_id`. Desde la tarea 1.12: otra caja sigue un turno abierto cuyo equipo de caja ya no está en el hub (el PC de caja se reemplazó y los equipos no viajan, o el equipo se retiró). El hub lo rechaza si esa caja sigue en uso (`register_in_use`) o si la caja nueva ya tiene un turno abierto. Desde ahí, los pagos, movimientos y el cierre de ese turno salen de la caja nueva | `close_register_shift` |
| `CashMovementRecorded` | register_shift | `movement_id` (único en el turno: `movement_already_exists`), `type` (desde la 1.7: `cash_in`, `cash_out`, `tip_payout`; desde el cierre de pendientes de la Fase 1, `withdrawal`, el retiro parcial), `amount`, `description`; en `tip_payout`, `to_whom` y los `days` del fondo (los que el cajero elige). Un `tip_payout` mayor que el saldo del fondo se rechaza (`tip_pool_exceeded`), y mayor que lo pendiente de los días que nombra, también (`tip_days_exceeded`, [DINERO.md](DINERO.md#lo-pendiente-de-cada-día-cierre-de-pendientes-de-la-fase-1)) | `cash_movement` |
| `CashMovementVoided` | register_shift | `movement_id` del movimiento que anula, con motivo. Solo de un movimiento del mismo turno abierto, una vez (`movement_not_found`, `movement_already_voided`); el original no se borra y deja de contar ([DINERO.md#caja](DINERO.md#caja)) | `cash_movement` |
| `CashDrawerOpened` | register_shift | — (con motivo). El cajón se abrió sin venta; no mueve dinero y queda en el cierre y el Z. El hub manda el pulso al cajón | `open_drawer_no_sale` |
| `CatalogChanged` | catalog | `entity`, `record_id`, `before`, `after`, `catalog_version`. Se guarda en `catalog_changes`, no en `events` (ver [Catálogo](#catálogo)) | `edit_catalog`, o `edit_prices` si solo cambian precios |
| `CashCountRecorded` | register_shift | `cash_count_id`, `tally` (`[{ value, quantity }]`, el billete y la moneda del mismo valor juntos) y `counted_cash`, que debe sumar el conteo; desde la 1.8, `others` con lo que dice el cierre de cada medio que no es efectivo (`method`, `custom_method_id`, `reported`); en la tarjeta, opcional, `providers` (`[{ provider, reported }]`, `bold`, `redeban`, `credibanco` u `other`, sin repetir y sumando `reported`). Cada conteo queda, aunque se vuelva a contar | `close_register_shift` |
| `ShiftClosed` | register_shift | `cash_count_id` (el conteo con que se cierra), `expected_cash`, `counted_cash`, `variance` (contado − esperado, con signo) y `justification` (obligatoria desde `register_variance_threshold`). Desde la 1.8, `other_methods`: por medio, `expected` (venta + propina registradas), `reported` (lo del conteo) y `variance`. El hub lo rechaza si el esperado no es el suyo, si el contado no es el del último arqueo o si los demás medios no son los que él calcula (`other_methods_mismatch`) | `close_register_shift` |
| `ConflictoDetectado` | el del evento | `type` (lista cerrada abajo), `event_id`, descripción — lo emite el hub, uno por evento | — |
| `ConflictoResuelto` | el del evento | `conflicto_id`, `resolution` | `close_table` |

Tipos de conflicto (solo situaciones causadas por un dispositivo desactualizado): `duplicate_table`, `table_locked`, `item_not_found`, `item_already_sent`, `item_already_voided`, `item_moved`, `order_closed`, `price_mismatch` y `sold_out` (un producto agotado vendido sin conexión, desde el cierre de la Fase 1). Cada evento guarda a lo sumo un conflicto de cada tipo (`UNIQUE (restaurant_id, event_id, type)`, migración 0011). Los errores de pago (monto mayor que el saldo, pago ya anulado, sin turno abierto) son **rechazos**: los pagos solo salen de la caja, que está conectada al hub.

### Reglas de aplicación

- `applyEvent(status, event)` (`packages/core/src/order/apply.ts`) es **total y determinista**: nunca lanza error y da el mismo resultado en celular, hub y nube. Cuando no puede aplicar un evento devuelve el estado sin cambios y un `issue` (`IssueType`); con eso el hub decide si es rechazo o conflicto.
- Un evento válido que no se puede aplicar al estado (por ejemplo anular un ítem ya anulado) **no cambia la proyección**, se guarda igual con la marca `unapplied` y el hub emite un `ConflictoDetectado`. El reductor salta un evento con la marca (`issue: 'unapplied'`) sin volver a juzgarlo, y su dinero no cuenta en la caja ni en los reportes ([DINERO.md](DINERO.md#movimientos-no-aplicados-tarea-17b)).
- Un ítem agregado a un pedido que ya estaba cerrado va a un **pedido de rescate**: el hub emite `RescueOrderCreated` y pone el rescate en `affects` del evento, con conflicto `order_closed`; no cuenta como venta hasta cobrarse.
- Un evento sobre un ítem que se movió a otro pedido se aplica donde esté el ítem: el hub lo resuelve y lo pone en `affects`, con conflicto informativo `item_moved`.
- Con descuentos en la línea o el pedido dividido, cambiar cantidad, anular, mover o agregar extras con precio exige antes `DiscountRemoved` o `SplitUndone`.
- Con el pedido cerrado o cancelado solo valen los eventos que no tocan montos (cocina: en preparación, listo, entregado, devuelto a la cola; reimpresión de comanda y de precuenta). Todo lo demás, incluidos anulaciones, pagos y reembolsos, exige reabrirlo primero.
- Un evento con una secuencia ya aplicada se ignora (`event_already_applied`), y un evento que no toca al pedido no se aplica (`foreign_event`).
- Un cambio de estado de varios ítems (enviar, listo, entregado) se aplica a los que pueden y avisa con `items_omitted` de los demás; el mesero puede marcar entregado directo desde enviado (estaciones sin KDS).
- Al mover o unir, la copia de cada ítem debe coincidir con el ítem real del origen (precio, extras, cantidad, anulado, estado, quién lo agregó); unir trae todos los ítems y exige que el origen no tenga pagos ni descuentos. El hub valida los dos pedidos antes de aceptar el evento.
- Ningún pedido pasa de $10.000.000.000 en bruto.
- Un pago con reembolsos ya no se anula, y devolver toda la venta de un pago en efectivo con ajuste de redondeo se hace anulando el pago.
- Anular un ítem que dejaría el saldo negativo se rechaza: primero se anula el pago o se registra un reembolso.
- No se mueven ítems que ya están pagados en una cuenta.

## Proyecciones del pedido y del cobro

| Entidad | Fase | Cat. | Campos principales |
|---|---|---|---|
| `orders` | 0 | P | `channel`, `table_id`, `day_number` (del hub, ver asignaciones), `provisional_number`, `guests`, `assigned_waiter_id`, `status` (`open`, `closed`, `canceled`), `opened_at`, `closed_at`, `business_day` (el del **primer** cierre), `rescue_order_of` |
| `order_items` | 0 | P | `order_id`, `product_id`, `variant_id`, `name`, `unit_price`, `tax_type`, `rate`, `quantity`, `voided_quantity` (anulación parcial; la cantidad original se conserva para los informes), `guest`, `course`, `status` (`held`, `pending`, `sent`, `in_preparation`, `ready`, `served`, `voided`), `added_by` (mesero), `notes`, `station_ids` |
| `order_item_modifiers` | 0 | P | `order_item_id`, `modifier_id`, `name`, `extra_price` |
| `Ticket` | 1 | P | `order_id`, `station_id`, `number` (del hub), `type` (`new`, `reprint`, `modification`, `void`, `note`, `move`), `items` |
| `Check` | 1 | P | `order_id`, `name`, ítems o montos asignados, `total`, `paid`, `balance` |
| `OrderDiscount` | 1 | P | `order_id`, `item_id`, `amounts` por línea, `reason`, supervisor que autorizó |
| `Payment` | 1 | P | Proyección de `PaymentRecorded` / `PaymentVoided` / `RefundRecorded`: todos sus campos más `voided` |
| `FondoPropinas` | 1 | P | Por `business_day`: propinas del día por medio, pagos (`tip_payout`) y **saldo acumulado** que pasa al día siguiente. El reparto lo decide el equipo fuera del sistema (reglas automáticas en Fase 5). |
| `RegisterShift` | 1 | P | `register_id`, `cajero_id`, `base`, `opened_at`, `closed_at`, `business_day`, esperado / contado / diferencia por medio, `justification` |
| `TableStatus` | 1 | P | Estado de color de cada mesa, unión de mesas, tiempo ocupada, total actual |
| `conflicts` | 0 | P | Conflictos abiertos para la caja |

### Reglas de dinero del cobro

Están en [DINERO.md](DINERO.md#pagos): monto y saldo, efectivo con `tendered = amount + rounding_adjustment + tip + change`, redondeo a $100 solo en el pago que deja el saldo en 0, turnos, reembolsos y día operativo.

## Datáfonos y conciliación (Fase 1)

| Entidad | Cat. | Campos principales |
|---|---|---|
| `card_terminals` | V | Desde la tarea 1.6 (hoy parte del esquema de la migración 1): `name` y `provider` (`bold`, `redeban`, `credibanco`, `other`). En la 1.8: `terminal` y `nivel_integracion` (1 manual, 2 Bold API, 3 Redeban integrado) |
| `TransaccionDatafono` | P (de `TransaccionDatafonoRegistrada`, `TransaccionDatafonoAnulada`) | `card_terminal_id`, `approval_code`, `rrn`, `franchise`, `tarjeta_enmascarada`, `amount`, `tip`, **`total`** (lo que aprobó el datáfono), `fecha_hora`, `lote`, `origen` (`manual`, `importada`, `webhook`, `integrada`), `status` |
| `Conciliacion` | P (de `ConciliacionIniciada`, `ConciliacionCerrada`) | `card_terminal_id`, `lote` o rango de fechas (puede abarcar varios turnos), `total_pos`, `total_datafono`, `status` |
| `ConciliacionItem` | P (de `ConciliacionItemMarcado`) | `conciliacion_id`, `pago_ids`, `transaccion_ids` (una pasada de tarjeta puede pagar dos cuentas), `status` (`conciliada`, `solo_pos`, `solo_datafono`, `diferencia_monto`, `duplicada`, `anulada`), `justification` |

Reglas: se concilia `Σ (amount + tip)` de los pagos contra `total` de la transacción. El número de aprobación no se puede repetir para el mismo datáfono y día. El importador usa el formato numérico configurado para cada proveedor y convierte a enteros sin `parseFloat`; rechaza fracciones ([DINERO.md](DINERO.md#datáfonos)).

## Impresión (Fase 1)

Desde la tarea 1.4 ([ADR-015](DECISIONES.md#adr-015--comandas-impresas-por-estación-pantalla-de-cocina-opcional-y-entrega-por-el-mesero)); hoy parte del esquema de la migración 1:

| Entidad | Cat. | Campos principales |
|---|---|---|
| `printers` | V | `name`, `connection` (`network` o `usb`), `address` (en red, la IP privada; en USB, el nombre de la impresora en Windows, tal como sale en Configuración → Impresoras y escáneres), `port` (9100 por defecto; `null` en USB), `width` (58/80 mm), `code_page` (`pc850`, `wpc1252` o `no_accents`: cómo imprime tildes y eñes cada marca), `fallback_id`, `station_ids` |
| `print_jobs` | L (hub) | `printer_id`, `type` (`ticket`, `test`; `preBill` desde la tarea 1.6 y `report`, el cierre Z, desde la 1.9), `event_id` y `ticket_id` (únicos con la impresora: reintentar el evento no duplica), `content` (la comanda ya resuelta en JSON; se convierte en bytes al imprimir, con el ancho de la impresora que la imprime), `status` (`pending`, `printed`, `discarded`; no se borra), `attempts`, `last_error`, `printed_on_id` (puede ser la de respaldo), `discarded_by_id` |

El cierre Z (tarea 1.9, [KPIS.md](KPIS.md#cierre-z-impreso)) se crea en la transacción de `ShiftClosed`, en la impresora de precuentas, con los montos congelados; una reimpresión desde Reportes va sin `event_id` y dice que es reimpresión.

**USB** (tarea 1.13, [ADR-003](DECISIONES.md#adr-003--el-hub-es-un-servicio-de-windows-en-el-pc-de-caja)): la impresora va instalada en Windows con su controlador en el PC de la caja, y el hub (que corre ahí como servicio) le entrega los bytes ESC/POS a su cola en modo RAW (`XPS_PASS` si el controlador es v4 y no acepta RAW), con PowerShell y winspool.drv; en «Cocina e impresoras» se elige de la lista de impresoras de Windows. Fuera de Windows no imprime y lo dice. **Limitación conocida:** si la impresora USB está apagada o desconectada, Windows suele aceptar el trabajo y guardarlo en su cola hasta que vuelva; Faro lo cuenta como impreso y no lo pasa a la de respaldo.

Una comanda se crea en la misma transacción que el evento que la pide (`ItemsSent`, `TicketReprinted`, `ItemVoided` de algo en cocina, `ChangesSent`), una por impresora activa de su estación. El número de comanda del día lo da el hub en `assignments.ticket_numbers` del envío (uno por estación); la reimpresión, la anulación y la modificación llevan el de la comanda original.

## Facturación electrónica (Fase 2) — (validar) con proveedor y contador

| Entidad | Cat. | Campos principales |
|---|---|---|
| `ResolucionNumeracion` | V | `register_id`, `tipo_documento`, `prefijo`, `desde`, `hasta`, `vigente_desde`, `vigente_hasta`. **El siguiente número no se guarda aquí:** lo calcula el hub a partir de los documentos emitidos, así nunca retrocede. |
| `DocumentoElectronico` | P (de `DocumentoEmitido`, `DocumentoTransmitido`, `DocumentoAceptado`, `DocumentoRechazado`) | `type`, `resolucion_id`, `numero`, `order_id`, `check_id`, `documento_referencia_id` (para notas), `cliente_id`, líneas y totales por tarifa en **centésimas**, `cufe_cude`, `status`, `xml`, `pdf`, `attempts` |
| `Cliente` | V | `tipo_documento`, `numero_documento`, `name`, `correo`, `celular`, `consentimiento_datos` (Ley 1581) |

Los reportes de impuestos **suman los documentos emitidos**; no recalculan sobre totales. Desde la Fase 1, el cierre Z calcula los impuestos con la misma función de `packages/core` que usará el documento.

## Inventario (Fase 2)

Vive **solo en la nube** ([ADR-022](DECISIONES.md#adr-022--inventario-vive-en-la-nube-y-se-descuenta-de-los-eventos-del-pedido)); fórmulas en [DINERO.md](DINERO.md#inventario-existencias-costo-y-margen). Construido en las tareas 2.1 y 2.2 (migración 13) y 2.3 (migración 14).

### Registros (`records`)

Se editan y se versionan como la carta, pero **ningún hub los baja**: la nube los deja fuera de `GET /v1/hubs/records` y de `GET /v1/hubs/copy`. El `until` que recibe el hub sí incluye sus versiones, así que su cursor avanza.

| Entidad | Alcance | Campos |
|---|---|---|
| `inventory_settings` | Restaurante | `enabled` (sin este registro, apagado), `enabled_at` (desde cuándo cuentan las ventas) |
| `ingredients` | Restaurante | `name`, `unit` (`g`, `ml`, `unit`; no cambia si ya tiene movimientos o recetas), `purchase_unit`, `purchase_factor` (milésimas de la unidad base; libra = `500000`, por confirmar con el dueño), `minimum_stock` (milésimas; con 0 no hay mínimo), `active` |
| `warehouses` | Sede | `name`, `active`. Al activar el inventario se crea «Bodega principal» en **cada** sede, y en las que se creen después |
| `station_warehouses` | Sede | `station_id`, `warehouse_id`. Una estación sin fila usa la primera bodega activa: la que la nube creó antes (`created_at`; si empatan, el `id` menor) |
| `recipes` | Restaurante | `target` (`product`, `variant`, `modifier`, `sub_recipe`), `target_id`, `name` y `unit` (solo sub-recetas), `yield` (milésimas de porción o de su unidad), `items` (hasta 100 líneas: `type`, `id`, `quantity` en milésimas de la unidad de lo que lleva, `waste` en puntos básicos), `active`. Al guardar, cada línea trae además `unit`, la que vio la pantalla: se comprueba y no se guarda |

- Nada se borra: se archiva. No se archiva lo que se usa en una receta (el mensaje dice en cuál), ni un insumo o una bodega con existencias, ni la única bodega de la sede.
- Cada producto, variante u opción tiene **una sola** receta. Las cantidades negativas solo valen en una opción («Sin queso»).
- Una receta que se contiene a sí misma, directa o a través de otras, se rechaza. También una de más de diez toneladas por porción o con más de diez sub-recetas una dentro de otra.
- Quitar una receta solo cambia `active`: sus líneas quedan como estaban.

### Existencias

| Tabla | Qué guarda |
|---|---|
| `stock_movements` | El libro: un renglón por movimiento, **solo de agregar** (la base rechaza cambiarlo o borrarlo). `location_id`, `warehouse_id`, `ingredient_id`, `type`, `quantity` (milésimas, con signo), `value` (centésimas de peso, con signo), `cost` (lo que costó de verdad una compra, 2.4), `quantity_after`, `value_after`, `average_n`/`average_d`, `sequence` (la cuenta de **ese restaurante**: no dice nada de los demás), `reason`, `source` y `source_id` (de dónde salió: `panel` y el `id` de la pantalla, u `order` y el `id` del evento), `user_id`, `at` y `saved_at`. Los de un pedido llevan además `order_id`, `item_id`, `dish` y `units` (el plato y cuántas unidades movió), `table_id`, `channel`, `order_number` y `part` (0; 1 en adelante, si corrige uno anterior) |
| `stock_balances` | Lo que hay ahora de cada insumo en cada bodega: el resultado del último movimiento (`sequence`) y cuál fue el último que dijo el costo (`cost_sequence`), escrito en la misma transacción. Leer las existencias no recorre el libro |
| `stock_queue` | Los pedidos cuyos eventos todavía no se han descontado: `location_id`, `order_id`, `added_at`, `attempts`, `retry_at` y `error` (solo un código). El código `before_activation` no es una falla: el pedido llegó con el inventario activo pero con hora de antes y no descontó nada; se queda, sin reintentarse, para que el panel lo diga durante 7 días desde la primera vez. Se escribe en la transacción que guarda los eventos y se borra en la que guarda los movimientos ([ADR-022](DECISIONES.md#lo-que-se-precisó-al-construir-la-23)). Es la única tabla del inventario donde se borra: es una nota de trabajo, no un registro |
| `hubs.stock_missed_from` | Desde qué número del PC de caja quedaron pedidos sin anotar, si falló solo la nota y las ventas entraron igual. El siguiente descuento los anota todos y lo borra. Nulo casi siempre |

- **Tipos:** a mano se escriben `initial` («Primer conteo»), `count` («Conteo»), `adjustment` y `cost_adjustment`; de los pedidos salen `consumption`, `return` y `waste`. La tabla ya acepta `purchase`, `transfer` e `internal_use`, para la 2.4.
- **No se repite:** `(restaurant_id, source, source_id, type, warehouse_id, ingredient_id, item_id, part)` es único. El primer conteo, además, es uno solo por insumo y bodega. Repetir un `id` con otra cantidad, unidad, bodega, sede o motivo es un conflicto (409).
- **La unidad viaja en el movimiento:** si el insumo ya no se mide en la que vio la pantalla, da 409 y no se guarda. La unidad no se puede cambiar si el insumo tiene movimientos o **si alguna receta lo llevó alguna vez**: una venta sin subir todavía puede gastarlo con la receta de entonces.
- **Un conteo lleva lo que mostraba la pantalla** (`seen`): si ya hay otra existencia, da 409 `stock_moved` con la nueva y no se guarda. Antes de comparar se descuentan los pedidos pendientes de la sede; si alguno no se puede, da 409 `stock_pending` con cuántos faltan. Los que llevan 5 intentos fallidos (`attempts`) no lo impiden si la pantalla ya lo había dicho; si no, 409 `stock_stuck`. Lo mismo con el primer conteo.
- **Dos personas a la vez:** los movimientos de un restaurante se guardan de a uno (toman su contador con `FOR UPDATE`). Un ajuste hecho con la pantalla vieja da 409 si otra persona movió el insumo; las ventas no estorban.
- Las tres tienen seguridad por fila por restaurante.

### Qué hace cada evento con las existencias

Estos eventos del pedido mueven inventario, y solo sobre platos enviados o cobrados desde que se activó (`enabled_at`). Fórmulas y casos en [DINERO.md](DINERO.md#consumo-devolución-y-merma-de-un-pedido).

| Evento | Qué hace |
|---|---|
| `ItemsSent` | **Consumo** de la receta de cada línea enviada, por su cantidad, de la bodega de su estación |
| `OrderClosed` | **Consumo** de las líneas vivas que **nunca se enviaron**, con la receta y la bodega de esa hora, una sola vez. Las enviadas, nada. Tampoco las unidades que ya se habían cobrado antes de activar |
| `ItemModifiedAfterSend` | Si cambian las opciones: **consumo** de lo que se agrega; lo que se quita es **merma** si el plato estaba listo o servido, y si no, **devolución**. Si solo cambia la nota, nada |
| `ItemVoided`, línea enviada | `already_prepared: false`: **devolución**. `true`: **merma**; las existencias no cambian, porque ya se habían descontado |
| `ItemVoided`, línea sin enviar | Nada |
| `OrderCanceled` | Cada línea viva y descontada: **merma** si estaba lista o servida; si no, **devolución**. Las que no se enviaron ni se cobraron, nada |
| `OrderOpened`, `WaiterAssigned`, `GuestsChanged`, `OrderNoteChanged` | Nada |
| `ItemChanged`, `ItemRemoved` | Antes de enviar, nada. Si la línea se cobró sin enviar y la cuenta se reabrió: **consumo** o **devolución** de la diferencia, con `units` = las unidades que cambiaron. Ningún evento cambia la cantidad de algo ya enviado |
| `ItemAdded` | Nada |
| `ChangesSent`, `TicketReprinted`, `CourseHeld`, `CourseFired` | Nada: es papel y ritmo de cocina. El cambio ya se descontó al hacerlo |
| `ItemInPreparation`, `ItemReady`, `ItemServed`, `ItemReturnedToQueue` | Nada por sí solos. Deciden si lo que se cancela o se le quita a un plato es merma |
| `ItemSplit` | Nada: lo descontado se reparte entre las dos líneas |
| `ItemsMoved`, `OrdersMerged`, `OrderMovedTable`, `TablesMerged`, `TablesSeparated`, `RescueOrderCreated` | Nada: la línea se lleva lo que ya se le descontó. Si llega sin enviar, descuenta cuando se envíe |
| `DiscountApplied` (también cortesía), `DiscountRemoved` | Nada: el plato salió igual |
| `PreBillPrinted`, `CheckSplit`, `SplitUndone`, `PaymentRecorded` | Nada |
| `PaymentVoided`, `RefundRecorded`, `OrderReopened` | Nada: devuelven o corrigen dinero, no comida. Si después se anula un plato, lo mueve ese `ItemVoided` |
| Eventos de mesa, producto y caja | Nada |

- **Repetido:** no hace nada.
- **En desorden:** el resultado es el mismo que si hubieran llegado en orden. Una anulación que llega antes que su envío espera a que llegue. Una división o una unión que llega tarde vuelve a calcular los pedidos que conecta.
- **De otra sede:** nada. Un pedido solo se arma con eventos de los PC de caja de su sede.
- **Con veredicto `unapplied`** (el hub lo guardó como conflicto): nada. Tampoco los rechazados y los de cuarentena, que no suben.

### Lo que falta

| Entidad | Tarea |
|---|---|
| Compras, mermas, traslados y conteo físico a ciegas | 2.4 |
| Proveedor (`nit`, nombre, contacto) | 2.5 |

## Auditoría y sincronización

| Entidad | Fase | Cat. | Campos principales |
|---|---|---|---|
| `Auditoria` | 0 | E | Evento `AccionAuditada` para lo que no es de un pedido: `action` (`inicio_sesion`, `pines_fallidos` (conteo agregado por ventana de 10 min, nunca el PIN escrito), `apertura_cajon`, `dispositivo_revocado`, `config_cambiada`, …), `entity`, `entidad_id`, `before`, `after` |
| `rejected_events` | 0 | L (hub) | Eventos rechazados con su motivo y contenido, para revisión y rescate |
| `sign_in_failures` | 0008 | E (hub) | Cada intento fallido de entrar en este PC de caja (PIN o contraseña): `kind`, `label` (a quién o qué se intentó), `device_id`, `user_id` si se sabe, `locked` (si dejó la cuenta en espera), `at` y `business_day`. Solo se agrega; la caja lo avisa a quien cierra o ve reportes. Sube a la nube (tabla `sign_in_failures`, migración 10) para el panel; lo que ya subió es el cursor `sign_in_failures_reported` de `counters` |
| `quarantined_events` | 0 | L (hub) | Eventos de un dispositivo revocado con `hub_estimated_time` anterior a la revocación, o con una sesión que el hub ya no conoce tras restaurarse; esperan a que la caja los acepte o descarte. Los pagos, anulaciones y devoluciones del turno se rescatan al cerrar la caja: «Registrar» crea un evento nuevo de quien cierra y «Descartar» lo deja fuera; los dos con motivo y un `ActionAudited`, y la fila queda con `resolved_at`, `resolved_by` y `resolution` (`accepted` o `discarded`). Nunca se borra |
| `tip_pool_carried` | 0010 | L (hub) | Lo pendiente del fondo de propinas de cada día operativo anterior a `history_from`, como lo dio la nube al instalar este PC (`GET /v1/hubs/tip-pool`): `(restaurant_id, business_day, pending)`, nunca 0 ni se edita ni se borra. Al guardarlas se escribe `hub_settings.tip_pool_carried` (el día desde el que vale, aunque no haya filas); sin esa marca (un PC instalado antes de la 0010) el hub cuenta todos sus eventos, como antes. El hub suma encima sus eventos desde `history_from` ([DINERO.md](DINERO.md#lo-pendiente-de-cada-día-cierre-de-pendientes-de-la-fase-1)) |
| `cloud_records` | 1.11b | L (hub) | La versión de la nube de cada registro que bajó este PC: `(restaurant_id, entity, id, version)`. En `counters`: `cloud_records` (hasta qué versión bajó) y `cloud_records_in_step` (la versión del catálogo del hub cuando quedó igual a la nube; si el hub escribió sin la nube, sube su copia una vez). Migración 0009 |
| `hub_settings` | 1.12 | L (hub) | Ajustes propios de este PC, `(restaurant_id, name, value)`: `history_from` (desde qué día operativo tiene todos los eventos un PC instalado desde la nube; antes de ese día, los reportes están en el panel), el equipo técnico del panel y `support_whatsapp` (el último número de soporte de Faro que dijo la nube, solo dígitos; vacío si no hay). En `counters` del mismo PC: `sequence_start`, la secuencia desde la que sigue en la nube |
| `faro_settings` | cierre F1 | L (nube) | Ajustes de Faro mismo, iguales para todos los restaurantes (sin seguridad por fila: no son de un restaurante): `name` (clave), `value` y `updated_at`. Hoy solo `support_whatsapp`, el WhatsApp de soporte (dígitos con el indicativo; vacío: sin número), que pone `admin support-whatsapp`. Migración 12 de la nube |
| `ColaSalida` | 0 | L | En cada dispositivo (IndexedDB) y en el hub hacia la nube: `event_id`, `status` (`pending`, `enviado`, `confirmed`, `rejected`), `attempts`, `last_error` |
| `CursorSync` | 0 | L | `hub_instance`, último `until` recibido, desfase del reloj con el hub y versión de catálogo, por nodo |

## Registros de la nube (tarea 1.11b)

La nube es la dueña de la carta, la configuración, el personal y el plano ([ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)). Migración 8 de la nube, con seguridad por fila por restaurante (rol `faro_data`).

| Tabla | Qué guarda |
|---|---|
| `records` | Un registro por `(restaurant_id, entity, id)`: `location_id` (nulo para lo del restaurante), `version` (del contador del restaurante) y `content` (`jsonb`, las mismas columnas de la tabla del hub). Las entidades son las de la carta (`taxes`, `stations`, `categories`, `products`, `variants`, `modifier_groups`, `modifiers`, `product_modifier_groups`, …), del restaurante (`restaurants`, con `config`), del personal (`roles`, `role_permissions`, `users`, `user_credentials`) y de cada sede (`locations`, `zones`, `dining_tables`, `floor_plan_elements`, `printers`, `card_terminals`). Desde la migración 13, también las del [inventario](#inventario-fase-2), que no bajan a los hubs |
| `record_counters` | El contador de versiones de cada restaurante; una edición lo toma con `FOR UPDATE` |
| `record_changes` | Historial append-only: entidad, id, versión, antes, después, quién (`user_id`, `hub_id`), de dónde (`panel`, `hub`, `copy`, `system`) y cuándo. Lo usa la revisión del precio copiado |
| `photos` | El manifiesto de las fotos de la carta: `(restaurant_id, name)`, tamaño, tipo, quién la subió y cuándo. El archivo está en R2 (`restaurants/<restaurante>/photos/<nombre>`) |

- **Una carta por restaurante:** la carta, el personal y la configuración van con `location_id` nulo y valen en todas las sedes. El plano, las impresoras y los datáfonos llevan su sede. Agotar sigue siendo un evento de cada sede.
- **Credenciales:** `user_credentials.content` guarda el PIN solo como verificador `scrypt` (el del hub). Una persona con correo enlazado no guarda contraseña: es la de su cuenta de Faro (`accounts`), y la nube se la da al hub al bajar.
