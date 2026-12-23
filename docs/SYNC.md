# Sincronización

Cómo viajan los datos entre los celulares, el hub y la nube sin perder ni duplicar nada. Decisión de fondo: [ADR-007](DECISIONES.md#adr-007--sincronización-propia-con-el-mismo-protocolo-en-dos-niveles). Lo aprendido en celulares reales: [ADR-001](DECISIONES.md#adr-001--los-dispositivos-abren-la-app-por-la-ip-del-hub-con-http-y-sin-instalar-nada). Entidades y eventos: [MODELO_DATOS.md](MODELO_DATOS.md).

Se implementa en `packages/sync` (tarea 0.6, dispositivo ↔ hub). El nivel hub ↔ nube usa el mismo protocolo. Desde [ADR-016](DECISIONES.md#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local) (26-oct-2026) **la base oficial es Postgres en Neon** y el PC de caja es el puente local.

**Estado de la implementación (0.6):** lógica del hub (`HubSync`, `FloorSync`), almacén SQLite, cliente del dispositivo (`SyncClient`) y gestor de conexión (`ConnectionManager`), probados con una red simulada (escenarios 1 a 13). Diferencias con este documento, por ahora:
- **`foto`**: un dispositivo nuevo o sin datos pide `pull from: 0`; la foto llega cuando el volumen lo justifique (Fase 1).
- **`ConflictoDetectado`** se registra en la tabla `conflicts` del hub, no como evento; la pantalla de caja lo consultará al hub (Fase 1).
- **Pedido de rescate**: un ítem que llega a un pedido ya cerrado queda como conflicto `order_closed` (guardado, sin aplicar, con la marca `unapplied`); el equipo que lo mandó avisa que no fue a cocina. El rescate automático llega más adelante.
- **Sesiones y tokens** (tareas 0.7 y 1.3b): entrar, el cierre y las autorizaciones van por la **API HTTP** del hub (`POST /api/sign-in`, `/api/sessions/close`, `/api/authorizations`, `/api/devices/:id/revoke`, y el personal en `/api/staff/…`), con el token en `Authorization: Bearer`; no por el WebSocket. El WebSocket solo lleva eventos. El emparejamiento por código (`/api/pairings`, `/api/pair`) queda en el hub sin uso: la pantalla de cocina la convierte el administrador con `POST /api/screens` (tarea 1.4, ADR-015).
- **Cierre por inactividad**: lo hace el dispositivo (pide el PIN otra vez tras `session_idle_min`), porque el hub no ve el uso sin conexión. El hub cierra una sesión al cerrarla el usuario, al entrar otra persona en ese dispositivo, al revocar el dispositivo o al archivar al usuario.
- **Eventos de producto** (tarea 1.3): `ProductSoldOut` y `ProductAvailable` viajan en la misma secuencia que los pedidos (agregado `product`). El hub los acepta con el permiso `mark_product_sold_out` y no los pasa por el reductor del pedido. Un ítem de un producto agotado que llega de un equipo sin conexión se acepta con el conflicto `sold_out` (cierre de la Fase 1): se aplica y la caja lo ve.
- **Catálogo** (tarea 1.1): el mensaje `catalog` solo avisa la versión nueva y el dispositivo pide la carta entera por HTTP (`GET /api/catalog`, es pequeña); también la pide cada vez que se conecta. Mandar solo los registros cambiados queda para cuando la carta sea grande o la edite la nube (1.11).
- **Suscripciones** (cierre de la Fase 1): la caja recibe todo; los meseros y la pantalla de cocina no reciben los eventos de turno de caja (`register_shift`) ni la auditoría (`system`). La pantalla de cocina usa los eventos de pedido, no el mensaje `comanda`, que no existe. Un equipo que pasa a caja vuelve a bajar desde 0.
- **WebSocket real e IndexedDB** quedaron conectados en la tarea 0.10: `GET /api/sync/ws` (mensajes de hasta 1 MB, latido cada 5 s, se cierra si no saluda en 10 s) y el almacén del dispositivo en IndexedDB con índices para los pendientes propios y los eventos de cada pedido. El **escenario 14 con dos navegadores (Playwright)** queda para la corrida e2e del final. Desde el cierre de la Fase 1 el dispositivo revisa cada mensaje del hub con el esquema de su tipo (`parseHubMessage`) e ignora lo que no cuadra. Deja pasar los campos que no conoce, para que un hub más nuevo le siga hablando.
- **`affects`** siempre va vacío: en la Fase 0 ningún evento se aplica fuera de su agregado y sus `related`. Lo mismo los conflictos `item_moved`, `table_locked` y `price_mismatch`: llegan con el bloqueo de mesas, mover ítems sin conexión y el catálogo (Fase 1).
- **`previous_until`** de `new` es la última secuencia anterior que **ese tipo de equipo** ve. El dispositivo toma el evento si su cursor está en `previous_until` o más adelante, porque lo de en medio no es para él. Si su cursor está antes, pide lo que falta.
- **Lo más pedido** (cierre de la Fase 1): `GET /api/catalog` trae `mostOrdered`, los productos más pedidos en la sede en los últimos 14 días de operación (cada 10 minutos). El equipo lo usa en vez de contar solo lo que vio él.
- **Un PC de caja nuevo** (bajada de la nube, cierre de la Fase 1): además de los eventos recientes, la nube baja lo que sigue vigente de antes: la última reserva o marca de sucia de cada mesa que nadie quitó, y los agotados sin `ProductAvailable` después.
- **Instantáneas `members`** (cierre de la Fase 1): cuando cambia el sello de las cuentas, el hub vuelve a subir su lista de personal aunque no haya cambiado, una vez por sello.
- **Proyecciones del hub**: solo los pedidos abiertos quedan en memoria; los cerrados se reconstruyen de la base al consultarlos. Al arrancar, el hub repasa todos los eventos; en la Fase 1 las proyecciones se guardan en la base para no repasarlo todo.

## Idea en una frase

Cada acción es un **evento** con un código único. Se guarda primero donde se hizo, se envía al hub hasta que este confirme, y el hub le da un **número de secuencia** que define el orden oficial. Los demás piden "lo que haya después del número N".

## Modo normal y modo de respaldo

- **Lo normal es estar en línea**: los equipos del local están conectados al hub por la red del restaurante, y el hub sube cada evento a la nube apenas lo acepta (con internet, en uno o dos segundos). La nube es la base oficial, con respaldos (ADR-016).
- **Si se cae internet, el salón no se detiene**: el hub sigue atendiendo a los equipos e imprimiendo comandas, y guarda lo que falta por subir en su cola. Al volver la conexión lo sube en orden y sin duplicar. La caja muestra cuántos cambios faltan por subir. Sin internet no se edita la carta, el personal ni la configuración (su autoridad es la nube).
- **El modo sin conexión es un respaldo** para cuando se cae el Wi-Fi o el hub. En ese modo el celular sigue tomando pedidos y los guarda en su cola; al volver la conexión se envían solos.
- Para no complicar el caso excepcional, **sin conexión con el hub no se puede**:
  - pedir autorización de supervisor;
  - registrar pagos, cerrar mesas ni mover caja (todo eso es del cajero, que está en el PC del hub);
  - mover ítems entre pedidos ni unir pedidos (el hub debe validar los dos pedidos a la vez);
  - editar el catálogo.

## Nodos y autoridad

```mermaid
flowchart LR
  subgraph salon["Salón · red local"]
    M1["Celular mesero"] <--> H[("Hub · PC de caja · SQLite")]
    M2["Celular mesero"] <--> H
    K["KDS"] <--> H
    C["Caja · localhost"] <--> H
  end
  H <-->|"mismo protocolo · sube al instante · encola sin internet"| N[("Nube · Postgres en Neon · base oficial")]
```

| Nodo | Guarda | Es autoridad de |
|---|---|---|
| Dispositivo (celular, tablet, KDS) | Copia de trabajo en IndexedDB y su cola de salida | Nada: su copia puede borrarse (ADR-001) |
| Hub | Los eventos del restaurante en SQLite (copia de trabajo) y su cola de subida | El salón: orden, numeración, sesiones, permisos y reglas |
| Nube (Postgres en Neon) | **La base oficial**: todos los eventos, con respaldos; los registros de la carta, la configuración, el personal y el plano (tarea 1.11b) | Carta, configuración, personal, plano, impresoras y datáfonos (ADR-021); reportes de varios días y sedes; integraciones; restaurar un hub |

**Eventos que crea el propio hub**: además del pedido de rescate (`RescueOrderCreated`), el hub registra `ActionAudited` (agregado `system`) para las acciones sensibles que no tienen evento propio: reimprimir un cierre Z, probar el cajón (solo si abrió) y descartar un trabajo de impresión. Lleva el usuario de la sesión que lo pidió y sube a la nube como cualquier evento; un equipo que lo mande se rechaza. Los intentos fallidos de entrar (PIN o contraseña) quedan en la tabla `sign_in_failures` del hub, no como eventos; suben a la nube aparte, para el panel (`POST /v1/hubs/sign-in-failures`, [PANEL.md](PANEL.md#intentos-fallidos-de-entrar-post-v1hubssign-in-failures)), con un cursor sobre la tabla.

## Sobre del evento

| Campo | Lo pone | Notas |
|---|---|---|
| `id` | Quien crea | ULID. Clave de idempotencia junto con `restaurant_id` |
| `type`, `schema_version` | Quien crea | Los esquemas viejos se convierten al leer, nunca se reescriben |
| `aggregate_type`, `aggregate_id` | Quien crea | Pedido, mesa, producto, turno de caja, conciliación o sistema |
| `related` | Quien crea | Otros agregados afectados (p. ej. el pedido destino de `ItemsMoved`) |
| `data` | Quien crea | Validados con Zod en `packages/core` |
| `session_id` | Quien crea | Sesión abierta en el hub con el PIN. El hub verifica que la sesión pertenezca al dispositivo del token y estuviera abierta a la `hub_estimated_time` del evento. **No se difunde**: el hub la quita antes de enviar el evento a otros |
| `user_id`, `device_id` | **El hub** | Se toman de la sesión y del token; lo que mande el cliente se ignora |
| `restaurant_id` | **El hub** | Se toma del token del dispositivo |
| `authorization_id`, `reason` | Quien crea | Comprobante de supervisor emitido por el hub (ver [Seguridad](#seguridad)) |
| `signature` | Quien crea | HMAC-SHA256 del evento con el secreto de la sesión (`signEvent`, sin `signature` ni `base_sequence`). Solo viaja al hub: no se guarda con el evento ni cuenta para la huella de idempotencia |
| `authorized_by_id` | Hub | Supervisor del comprobante, copiado al aceptar; queda en el evento para siempre |
| `device_time` | Quien crea | Informativa; **nunca** se usa para ordenar |
| `hub_estimated_time` | Quien crea | `device_time` + desfase aprendido en `welcome`. El hub la acepta solo si está entre 12 h antes y 1 min después de `received_at`; si no, usa `received_at` |
| `base_sequence` | Quien crea | Última secuencia que el dispositivo había visto. Si es mayor que la secuencia máxima del hub, el evento se rechaza. No cuenta para la huella de idempotencia: al reenviar a un hub [restaurado](#fallas-y-qué-pasa) el dispositivo la baja a 0, y el hub reconoce como el mismo evento lo que el respaldo ya tenía |
| `sequence` | Hub | Consecutivo por restaurante; el orden oficial |
| `received_at` | Hub | Hora oficial de recepción |
| `business_day` | Hub | Calculado con `hub_estimated_time` (acotada como se indica arriba) y la configuración del restaurante |
| `assignments` | Hub | Números que asigna el hub al aceptar: `day_number` del pedido al abrirlo y `ticket_numbers` (por `ticket_id`, consecutivos en el día operativo) al enviar a cocina (ADR-015) |
| `affects` | Hub | Pedidos a los que se aplica el evento cuando no es solo su agregado: el pedido actual de un ítem movido, el pedido de rescate |

## Flujo de una acción

```mermaid
sequenceDiagram
  participant U as Mesero
  participant D as Celular
  participant H as Hub
  participant O as Otros dispositivos
  U->>D: Toca "Agregar Margarita"
  D->>D: Guarda evento y proyección en una transacción
  D-->>U: Se ve agregado al instante
  D->>H: push [evento]
  H->>H: Valida, guarda, asigna secuencia 1042
  H-->>D: result confirmed 1042
  H-->>O: new evento 1042
```

1. **Persistir antes de mostrar.** El dispositivo guarda el evento y aplica la proyección en una sola transacción de IndexedDB; solo entonces lo muestra como hecho.
2. **Enviar.** El evento queda en `ColaSalida` como `pending`. Se envía en lotes de hasta 100, **un lote a la vez**: el siguiente sale cuando llega el `result` del anterior.
3. **El hub valida y guarda** cada evento en su propia transacción SQLite:
   - si `(restaurant_id, id)` ya existe con el mismo contenido, responde lo mismo que la primera vez (confirmado o rechazado);
   - si existe con **contenido distinto**, lo rechaza (`duplicate_id`) y lo audita;
   - si es nuevo: valida `id` con `isValidId`, tamaño (máx. 64 KB) y anidamiento (máx. 32 niveles), token, sesión, esquema, permisos (o comprobante) y reglas; lo guarda con la siguiente `sequence`, sus `assignments` y `affects`, y actualiza las proyecciones.
4. **Confirmar.** El hub responde `confirmed` con la secuencia y las asignaciones; el dispositivo marca el evento `confirmed`.
5. **Difundir.** El hub envía el evento a los dispositivos suscritos.
6. **Ponerse al día.** Al conectarse, cada dispositivo pide `pull from: N` y recibe lo que falte, por páginas.

## Mensajes por WebSocket

| Mensaje | Dirección | Contenido |
|---|---|---|
| `hello` | dispositivo → hub | token, último cursor contiguo, versión de catálogo, versión de la app |
| `welcome` | hub → dispositivo | `hub_instance` (cambia si el hub se reinstala o se restaura de un respaldo), secuencia máxima, hora del hub |
| `error` | hub → dispositivo | `revoked_token`, `invalid_token`, `outdated_app`, `esquema_desconocido`, … y qué hacer |
| `foto` | hub → dispositivo | Estado actual (pedidos abiertos, mesas, catálogo vigente) y la secuencia en que se tomó; para un dispositivo nuevo o que perdió sus datos |
| `push` / `result` | ida y vuelta | Lote de eventos / por evento `confirmed` (secuencia, asignaciones) o `rejected` (motivo) |
| `pull` / `events` | ida y vuelta | `from` / página ordenada por secuencia y `has_more` |
| `new` | hub → dispositivos | Evento recién aceptado |
| `catalog` | hub → dispositivos | El catálogo cambió y quedó en la versión N; el dispositivo lo pide por HTTP |
| `printers` | hub → dispositivos | Cómo está cada impresora de comandas (lista o falla, el error y cuántas comandas esperan). Llega al conectar y cada vez que cambia; los equipos muestran la alerta (ADR-015) |
| `comanda` | hub → KDS | Comanda de sus estaciones (nueva, modificación o anulación) con ítems y modificadores |
| `ping` / `pong` | dispositivo ↔ hub | El dispositivo mide latencia y comprueba al instante si el canal vive al volver a la pantalla |
| `heartbeat` | hub → dispositivos | Cada 5 s; sin nada durante 15 s, la conexión se da por muerta |
| `iniciar_sesion`, `autorizar` | dispositivo → hub | PIN para abrir sesión, o PIN del supervisor para una acción y un `event_id` concretos; el hub responde con la sesión y su secreto, o con el comprobante. Van por HTTP (ver el estado de la implementación arriba) |

**Suscripciones por tipo de dispositivo:**
- La **caja** recibe todo.
- Los **meseros** reciben los eventos de pedidos, mesas, productos y catálogo; no la caja, la conciliación ni la auditoría.
- El **KDS** no recibe eventos: recibe la proyección `Ticket` de sus estaciones (mensaje `comanda`) y envía eventos de preparación.
- Cada mensaje `events` y `new` trae `until`: la secuencia máxima que el hub ya consideró para ese dispositivo, haya enviado o filtrado eventos. Así un dispositivo filtrado también sabe que no le falta nada.
- Un equipo que cambia de tipo (un celular que pasa a caja o a pantalla de cocina) recibe por la misma conexión lo que ve su tipo nuevo desde el siguiente evento: el hub avisa a `FloorSync` (`deviceTypeChanged`) después de guardar el cambio. Uno que pasa a caja, o una caja nueva en un navegador que ya tenía datos de un celular, deja el cursor en 0 y baja todo otra vez (lo que ya tiene no se repite).

**Una sola pestaña por navegador** (cierre de la Fase 1): dos pestañas del mismo navegador comparten la base del equipo, así que solo una sincroniza. La otra no carga la sesión y muestra «Faro está abierto en otra pestaña» con **Usar aquí**. Se ponen de acuerdo con Web Locks donde la página es segura y, en `http://` de la red local (donde el navegador no los tiene), por un `BroadcastChannel` (si dos piden a la vez gana la que pidió primero; de dos «Usar aquí» a la vez, la última).

**Salir sin conexión:** el equipo guarda el cierre y olvida la sesión en una sola transacción. No guarda el secreto (firma eventos) sino su SHA-256, el mismo que guarda el hub, que solo sirve para `POST /api/sessions/close-later` de ese equipo. Lo manda al instante, al reconectar y cada 30 s hasta que el hub lo oiga; cualquier respuesta del hub (cerrada, vencida) termina el intento.

## Cursor, huecos y orden

- El dispositivo guarda el último `until` recibido. Si llega un `new` cuyo `previous_until` no coincide con su cursor (por ejemplo, cursor 1040 y llega 1045), pide `pull from: 1040` y no avanza el cursor hasta cubrir el hueco.
- Descarta duplicados por `id`, incluido el eco de sus propios eventos (que puede llegar antes que el `result`).
- Estado de un pedido en el dispositivo = eventos confirmados en orden de secuencia + **eventos propios pendientes** encima, en su orden de creación. Al confirmarse, el evento pasa a su lugar y la proyección se recalcula.
- La proyección de un pedido usa los eventos cuyo `aggregate_id` es el pedido **o** que lo incluyen en `related` o en `affects`. Para sus eventos aún sin confirmar, el dispositivo calcula `affects` con su propio estado; al confirmarse, manda el del hub.

## Conexión (aprendido en celulares reales)

- La conexión se pierde **cada vez que se bloquea la pantalla** (Android ~5 s después; Safari al volver). Es normal, no un error.
- Al volver a la pantalla: si el canal no está abierto, reconectar **de inmediato**; si parece abierto, enviar `ping` y descartarlo si no hay `pong` en 3 s. Luego `hello` y `pull`. Objetivo: al día en menos de 1 s.
- Si el canal se cierra justo después de volver (en los 5 s siguientes), el **primer** reintento sale de inmediato; los siguientes esperan como siempre, para no martillar a un hub caído. (Requisito nuevo para la 0.6: la herramienta de diagnóstico espera 1 s y midió 1,4 s en iPhone.)
- Lo que llega por una conexión que ya se cerró se descarta, y un trabajo que quedó a medias al cortarse no envía nada por la conexión nueva.
- Un intento de conexión que no abre en 4 s se abandona y se repite. Reintentos con espera creciente: 1, 2, 3, 4, 5 s como máximo.
- Todos estos tiempos se inyectan en el motor para poder probarlos con relojes simulados.

## Rechazos, cuarentena y conflictos

**Siempre se rechaza**, esté o no al día el dispositivo: `id` inválido o repetido con otro contenido, token o sesión inválidos, esquema incorrecto, permiso que falta (sin comprobante válido), pagos y movimientos de caja que violan las reglas de [DINERO.md](DINERO.md#pagos).

Para las demás reglas, el hub decide si el dispositivo estaba **al día**: lo estaba si no hay eventos **de otros dispositivos** en el mismo agregado (ni en sus `related`) con secuencia mayor que su `base_sequence`. Los propios no cuentan: el dispositivo los conocía porque los hizo. Lo calcula el hub, no el dispositivo.

Hoy son conflicto (si el dispositivo no estaba al día) el ítem inexistente, ya enviado, ya anulado o con menos cantidad de la que se quiere quitar, el pedido cerrado y la mesa ocupada. El resto de las reglas (descuentos, pagos, división) son de la caja, que siempre está conectada, y se rechazan.

Si procesar un evento hace fallar al hub, pero el hub todavía puede guardar, el evento se rechaza como `internal_error` y el lote sigue: así un evento con un dato que provoca un error no tumba al hub cada vez que se reenvía. Si ni siquiera puede guardar el rechazo, el hub se detiene y el servicio lo reinicia.

| Caso | Qué es | Qué hace el hub |
|---|---|---|
| **Rechazo** | Lo de arriba, o una regla violada por un dispositivo **al día**. | No lo aplica, lo guarda en `rejected_events` y responde `rejected`. También rechaza los eventos que dependen de él: los del mismo agregado o que lo tienen en `related`, en ese lote. El dispositivo extiende el rechazo a los dependientes que tenga en su cola, deshace su efecto local y lo muestra en pantalla; nunca se descarta en silencio. |
| **Cuarentena** | Eventos de un dispositivo revocado con `hub_estimated_time` anterior a la revocación, o con una sesión que el hub ya no conoce tras una restauración. | Los guarda en `quarantined_events` y la caja los revisa, con aviso de su origen. Los de dinero del turno (y los rechazados) se rescatan al cerrar la caja (`POST /api/register/held-payments/resolve`, permiso `close_register_shift`, con motivo): «Registrar» los vuelve a crear como evento de quien cierra, con id nuevo, y pasan por todas las reglas de un evento de un celular; «Descartar» los deja fuera (lo de una caja retirada, solo desde otra caja). Lo dice un `ActionAudited` (`held_payment_recorded` o `held_payment_discarded`), así que la nube y un PC reconstruido lo saben. Mientras haya dinero apartado de un pedido en un turno abierto, el hub rechaza (`money_held`) sus demás pagos, anulaciones y devoluciones, juntarlo con otro, moverle productos y cancelarlo, salvo ese mismo evento, su rescate o un **reenvío tras restaurar**: un evento con `base_sequence` 0 (así reenvía el dispositivo cuando cambia la `hub_instance`) hecho antes de que se generara esa `hub_instance` (su ULID trae la hora). Lo que se cobra después, o con el reloj atrasado, no pasa. Una copia de la base puesta a mano, sin generar otra `hub_instance`, no cuenta como restauración: esos reenvíos se rechazan y se resuelven al cerrar la caja. Si se rechaza mover productos a una mesa libre, el equipo cancela solo el pedido vacío que había abierto allá (al instante, o al volver la red). Un descuento o una división no los rechaza, porque pueden hacerse sin red y arrastrarían los productos agregados después: los frena la pantalla. Resolverlo también se puede desde la cuenta del pedido: `POST /api/register/order-money` dice lo apartado de ese pedido en cualquier turno y qué dinero suyo ya tiene el hub, para que un equipo atrasado no lo cobre de nuevo (solo en una caja y con permiso de dinero; a los demás, solo `stopped`: si la cuenta espera). El equipo que lo mandó lo dice de una vez (`SetAsideError`), sin esperar los 10 s de «no contestó». Un token revocado solo puede entregar lo que ya tenía en su cola: no recibe `new` y `pull` le responde `error revoked_token`. Como la hora la pone el dispositivo, hay un tope de 500 eventos en cuarentena por dispositivo; lo demás se rechaza. |
| **Conflicto** | Regla violada por un dispositivo **no al día**. | Lo acepta y lo guarda; si no se puede aplicar, la proyección no cambia y el evento lleva la marca `unapplied` ([abajo](#la-marca-unapplied-tarea-17b)). Agrega **un conflicto de cada tipo** por evento (un reenvío no crea otro) en la tabla `conflicts`: por ejemplo, `table_locked` y `price_mismatch` juntos (migración 0011). |

| Situación (sin conexión) | Resultado |
|---|---|
| Dos meseros agregan ítems al mismo pedido | Se aceptan ambos. No hay conflicto. |
| Dos meseros abren la misma mesa libre | Se aceptan ambos pedidos; conflicto `duplicate_table`: la caja los une con un toque. |
| Un mesero agrega a una mesa bloqueada para otro | Si no estaba al día: se acepta con conflicto `table_locked`. Si estaba al día: rechazo. Desde el cierre de la Fase 1 el hub lo cumple con `table_lock_by_waiter` prendido: cuenta lo que necesita `take_order` o `remove_unsent_item` sobre un pedido abierto de otro mesero (abrir el pedido no), y quien tiene `reassign_table` pasa. Otro conflicto del mismo evento no tapa a `table_locked`. |
| Se abre un pedido, se cambia de mesa, se une o se marca una mesa que no existe, o se cambia o une a una mesa archivada (cierre de la Fase 1) | Al día: rechazo (`unknown_table`, `table_archived`). No al día: se acepta con ese conflicto. Abrir un pedido en una mesa archivada se acepta (un celular sin red puede no saberlo). |
| Se anula un ítem que otro ya movió | El hub lo aplica al pedido donde está el ítem (`affects`); conflicto informativo `item_moved`. |
| Se agrega a un pedido que la caja ya cerró | El hub crea un pedido de rescate (`RescueOrderCreated`) y lo aplica allí; conflicto `order_closed`. |
| El precio, extras o impuesto copiados no coinciden con el historial del catálogo en su `catalog_version`, o la franja horaria ya no aplicaba según la hora del hub | Se acepta con conflicto `price_mismatch`. |
| Mismo evento enviado dos veces | Idempotente: misma respuesta. |
| Un pago, anulación o reembolso sin turno abierto, o en el turno de otra caja (tarea 1.6) | Rechazo (`no_shift`, `other_register_shift`): los pagos solo salen de la caja conectada. Igual un efectivo con otra regla de redondeo que la del restaurante (`rounding_mismatch`) y un segundo turno en la misma caja (`shift_already_open`). Un cierre de caja que no cuadra con lo que registró el hub (`expected_mismatch`, `counted_mismatch`, `cash_count_not_found`) o sin la justificación que pide el umbral (`missing_justification`) también se rechaza (tarea 1.7); lo mismo un cierre sin justificación con movimientos no aplicados en el turno (tarea 1.7b). |

### La marca `unapplied` (tarea 1.7b)

Cuando el hub guarda un evento como conflicto **que su pedido no aplica** (uno de los mapeados a `item_not_found`, `item_already_sent`, `item_already_voided` u `order_closed`), le pone `unapplied: true` en los campos que agrega el hub (`Acceptance`), junto con la secuencia. `duplicate_table` y `price_mismatch` **no** la llevan: esos sí se aplican. Sin la marca, el evento se aplicó (así quedan todos los guardados antes de la 1.7b: no se rejuzgan).

- **Viaja con el evento**: en la confirmación al equipo que lo mandó, en `new` y en `events` a los demás, y a la nube (que lo guarda en su `content` sin cambiar el esquema de Postgres). En el hub es la columna `events.unapplied` (migración `0002_event_verdict`).
- **Lo pone solo el hub**: si un equipo lo manda (una app vieja que reenvía tras una restauración), el hub lo quita antes de calcular la huella y validar; el equipo también lo quita al reenviar (`withoutAcceptance`).
- **Nada lo cuenta**: el reductor lo salta (`issue: 'unapplied'`); la caja y los reportes dejan su dinero aparte ([DINERO.md](DINERO.md#movimientos-no-aplicados-tarea-17b), [KPIS.md](KPIS.md#eventos-guardados-como-conflicto)).
- **El equipo avisa**: cuando el hub le confirma un evento propio con la marca (`onUnapplied` de `SyncClient`), el equipo muestra un aviso que **no se quita solo**, con lo que hay que hacer (sobre todo con el dinero), hasta que alguien toca «Entendido»; vuelve si se cierra la app antes, y se quita solo si la copia del hub llega después sin la marca (un hub restaurado de un respaldo que esta vez sí lo aplicó). Un cobro o una anulación de pago que espera la confirmación (`recordConfirmed`) falla con ese texto: la pantalla no dice «Pago registrado» ni cierra la mesa sola. Cerrar un pedido que ya estaba cerrado no avisa (no cambia nada).
- **Riesgo**: un hub restaurado de un respaldo vuelve a juzgar lo que se reenvía y el veredicto puede cambiar; la nube conserva la primera copia y la otra va a `divergent_events`.

### «Para revisar» en la caja (cierre de la Fase 1)

Lo que el hub guardó como conflicto, apartó en cuarentena o rechazó se ve en la caja, en el menú **Administración → Para revisar**, explicado en palabras del restaurante (qué cambio era, quién y desde qué equipo, por qué quedó así y qué hacer). Rutas del hub, con la sesión y el token del equipo como las demás:

| Ruta | Permiso | Qué hace |
|---|---|---|
| `POST /api/review` | `close_register_shift` o `view_reports` | Lista los conflictos sin revisar y los revisados en los últimos 7 días (con su evento, el pedido reconstruido y si quedó `unapplied`), la cuarentena sin resolver y la resuelta en 7 días (marcando si mueve dinero: `PaymentRecorded`, `PaymentVoided`, `RefundRecorded`), y los rechazos de los últimos 7 días (uno por evento, sin los que después se aceptaron). Devuelve `pending` (conflictos sin revisar + cuarentena sin resolver) y `can_discard`. Hasta 200 de cada uno. |
| `POST /api/review/conflicts/reviewed` | el mismo | Marca un conflicto como revisado (`resolved_at`, `resolution = 'reviewed'` en `conflicts`) y lo registra con `ActionAudited` (`conflict_reviewed`, `target_id` = el evento). No cambia el pedido: lo que el conflicto hizo queda como está. Dos veces: `409 already_reviewed`. |
| `POST /api/review/quarantine/discard` | `manage_devices` | Descarta un evento en cuarentena que **no mueve dinero** (`resolution = 'discarded'`, con quién) y lo registra con `ActionAudited` (`quarantine_discarded`). Nunca se aplica. Un cobro apartado responde `409 money_event`: se revisa al cerrar la caja ([DINERO.md](DINERO.md)). |

Los rechazos solo se consultan: el equipo que los mandó ya los mostró en su pantalla y no hay nada que resolver. **Aceptar** (aplicar) un evento en cuarentena no existe todavía: quien lo necesite lo rehace desde un equipo de ahora y descarta el apartado.

## Catálogo y configuración

- **Desde la tarea 1.11b los escribe la nube** ([ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)); ver «Registros de la nube» abajo. Un hub sin cuenta en la nube (desarrollo y pruebas) los sigue escribiendo él solo, con las mismas reglas (`@pos/core`, `packages/core/src/records`).
- **Dos que editan lo mismo:** cada pantalla manda con su siguiente guardado la versión que cargó (`base_version`). Si un registro que se escribe cambió después, es un 409 «Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.», no se guarda nada y la pantalla recarga lo nuevo.
- Cada cambio toma el siguiente valor de un **contador global de catálogo** del restaurante y lo guarda como `version` del registro, y deja su fila en el **historial** (`catalog_changes`, [MODELO_DATOS.md](MODELO_DATOS.md#catálogo)).
- Se edita desde la caja con `POST /api/catalog/changes`: una lista de cambios que se aplica entera o no se aplica, con la sesión y el permiso `edit_catalog` (o `edit_prices` si solo cambian precios). Al guardar, el hub manda `catalog` a los conectados. Conectado a la nube, el hub reenvía la edición a la nube y aplica lo que ella guardó antes de responder; sin internet responde 503 `offline` y no guarda nada.
- Las filas de unión (`product_stations`, `role_permissions`, …) también tienen `active`: quitar un vínculo es archivarlo, y eso viaja como cualquier cambio.
- Las credenciales de los equipos (`device_credentials`) son locales del hub y **nunca** viajan. Las de las personas (`user_credentials`) viajan solo como verificadores `scrypt`, entre el hub y la nube; el panel nunca los ve.
- Agotar un producto es un evento, no una edición, para que llegue a todos al instante.

## Seguridad

- **Entrar sin emparejar** ([ADR-013](DECISIONES.md#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña), [ADR-019](DECISIONES.md#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros)): desde cualquier navegador de la red, `POST /api/sign-in` con el PIN (meseros y supervisores) o con `{ email, password }` (todos los demás; no tienen PIN). Mientras alguien activo tenga un usuario de antes, también `{ user, password }`. La respuesta trae `must_change_password` cuando la contraseña es temporal. Sin token, con el acierto el hub **registra el navegador como dispositivo** (`waiter` si entró con PIN, `register` si entró con contraseña) y le devuelve su token propio, que se ve solo esa vez; con token, entra en ese dispositivo. Entrar con contraseña en un dispositivo `waiter` lo vuelve `register`.
- Entrar abre una **sesión** en el hub. Entrar otra vez cambia de usuario al instante: la sesión anterior de ese dispositivo se cierra. La sesión se cierra tras `session_idle_min` sin uso (en el dispositivo).
- En cada evento el hub exige, en este orden: sesión conocida (si no, **cuarentena**: pudo perderse al restaurar), del mismo dispositivo, del mismo usuario que dice el evento, abierta a la hora del evento (60 s de margen), usuario activo, y el permiso del rol o un comprobante válido. Pagos y cierres, además, solo desde un dispositivo `register`. Si algo falla, rechaza con el motivo (`no_session`, `foreign_session`, `user_mismatch`, `session_closed`, `user_inactive`, `no_permission`, `invalid_authorization`, `register_only`, `hub_only`).
- Intentos fallidos de PIN o contraseña: espera creciente **por dispositivo** (o **por IP** si aún no tiene token), con tope de 60 s, también para el PIN de supervisor; la contraseña espera además **por usuario**, para que probar una cuenta desde muchas IP no evite el freno. Un usuario que no existe y una contraseña errada dan la misma respuesta. Por restaurante no se bloquea (un celular no puede dejar sin acceso a todo el local en pleno servicio): si hay muchos fallos en 10 minutos, se avisa al administrador. La auditoría guarda conteos por ventana, nunca el PIN escrito.
- El dispositivo guarda un **secreto de sesión** que recibe al iniciar sesión y que piden el cierre, las autorizaciones y la revocación. En los eventos basta el `session_id`, porque viajan por la conexión del token del dispositivo y el hub exige que la sesión sea de ese dispositivo.
- Solo autoriza el PIN de quien entra con PIN (el supervisor) y solo para `AUTHORIZABLE_PERMISSIONS` (anular lo enviado, cancelar un pedido, descuentos, cortesías y pasar una mesa); cualquier otra acción responde `invalid_data`. Convertir un equipo en pantalla de cocina (`POST /api/screens`) se hace con la sesión abierta de quien tiene `manage_devices`, no con un PIN.
- La autorización de supervisor es un **comprobante de un solo uso** que emite el hub para el **evento exacto**: la app arma el evento, manda su huella (`authorizableFingerprint`, SHA-256 sin `authorization_id`, `signature` ni `base_sequence`) junto con el PIN del supervisor, y el comprobante solo vale para ese contenido, desde esa sesión. Vale si el evento se creó (según su `hub_estimated_time`, que va dentro de la huella) dentro de los 2 minutos siguientes a la emisión, y llega al hub en menos de 12 horas. El hub copia el supervisor en `authorized_by_id`.
- Cada evento va **firmado** con el secreto de su sesión. El secreto sale de la clave del hub (HMAC del id de la sesión), así que el hub comprueba la firma sin guardarlo; el dispositivo lo olvida al cerrar la sesión. Así nadie puede crear eventos a nombre de otro con un `session_id` viejo que quedó en el celular. Si el hub perdió su clave y creó otra, lo pendiente de sesiones anteriores va a cuarentena.
- Un cambio del administrador no borra trabajo hecho antes: si el evento es anterior a que archivaran al usuario o le quitaran un permiso, va a cuarentena en vez de rechazarse.
- Cambiar los modificadores de un ítem ya enviado de modo que cueste menos exige `void_sent_item`, como una anulación parcial.
- La espera por PIN errados no se reinicia con un acierto: se olvida tras 10 minutos sin errores. Se avisa al administrador con 20 fallos en 10 minutos en el hub o 15 seguidos de un mismo equipo (por ahora en la ventana del hub).
- Los permisos se evalúan con el rol del usuario **al recibir** el evento.
- La sesión se valida contra la hora del evento, no contra la de recepción: un mesero que trabajó 40 minutos sin conexión no pierde sus pedidos porque su sesión "venció" mientras tanto. Los eventos recibidos también cuentan como uso de la sesión.
- Riesgo aceptado (ADR-001 y ADR-013): con HTTP en la red local, PIN, contraseña y token viajan sin cifrar, y sin emparejamiento cualquier celular del Wi-Fi puede intentar PIN; por eso el Wi-Fi del personal debe estar separado del de los clientes. El hub no registra cuerpos de mensajes en su log.

## Fallas y qué pasa

| Falla | Qué pasa |
|---|---|
| Un celular pierde la conexión | Sigue tomando pedidos en su cola. Muestra "sin conexión" y cuántos eventos tiene pendientes. |
| Se cae el proceso del hub | El servicio de Windows lo reinicia en segundos. Mientras tanto, los celulares acumulan en su cola; no se imprimen comandas, no llega nada al KDS y la caja no puede cobrar. |
| Se apaga el PC de caja (sin UPS) | Contingencia manual: se anotan los cobros en papel y se registran al volver. (La contingencia DIAN es de la Fase 2.) |
| El hub se reinicia a mitad de un lote | Lo guardado queda (una transacción por evento); lo demás se reenvía y la idempotencia evita duplicados. |
| El hub se restaura de un respaldo o se reinstala | El comando de instalación o restauración genera una `hub_instance` nueva, guardada fuera de la base de datos (así un respaldo no trae la vieja). El dispositivo la compara con la de su `CursorSync`: si cambió, **reenvía todos los eventos que tenga** (idempotente), recibe una `foto` y reinicia su cursor. Los eventos con sesiones que el hub ya no conoce van a cuarentena. Los dispositivos registrados después del respaldo deben entrar de nuevo. |
| El navegador borra los datos del celular | Se pierden solo los eventos no confirmados; la app pide una `foto` al reconectar. Por eso los eventos se envían de inmediato y la pantalla avisa si hay pendientes viejos. |
| Sin hub, el usuario cierra la app o el navegador la descarta | No vuelve a abrir hasta que el hub responda: sin service worker por HTTP (ADR-001), la página no queda guardada para abrirse sin red. |
| Reloj del celular desfasado | No afecta el orden (lo da la secuencia del hub). El dispositivo aprende el desfase con `hub_time` de `welcome`, lo guarda y lo suma para la `hub_estimated_time` de sus eventos. |
| App del celular más vieja que el hub | **No se recarga sola**: el hub no revisa la versión de la app, así que un equipo abierto sigue con la vieja. Al actualizar el PC de caja hay que recargar la página en **todos** los equipos (otras cajas, celulares y pantallas de cocina). Mientras tanto el hub rechaza lo que no se puede, pero la app vieja no lo avisa antes. |

## Hub ↔ nube (ADR-016)

- El hub es un "dispositivo" de la nube y empuja sus eventos ya secuenciados apenas los acepta (tarea 1.11, `apps/hub/src/cloud`). No hay una cola aparte: como la secuencia del hub no tiene huecos, lo pendiente es todo lo que va después de la última secuencia que la nube confirmó (`GET /v1/events/last`). El hub la guarda en su tabla local `counters` (`cloud_confirmed`) para mostrar el pendiente aunque arranque sin internet.
- Sube en lotes de hasta 500 eventos y 3 MB (`POST /v1/events`); un 413 parte el lote a la mitad. Sin respuesta o con un 5xx: «sin internet», reintento a 1, 2, 5, 10, 20 y 30 s. Un 401: revocado, no sube nada hasta conectarse con un código nuevo. Otro 4xx, un evento que la nube no guarda o una nube con más secuencia que el hub: «atascado», reintento cada 5 minutos. Al día, pregunta a la nube cada 30 s, con la cabecera `x-faro-hub-max` (lo que el hub tiene): ese latido le dice al panel del dueño desde cuándo no hay noticias del local y cuánto falta por subir.
- El estado viaja a los equipos por el WebSocket con el mensaje `cloud` (`state`, `pending`, `last_upload_at`, `reachable`), al conectarse y cada vez que cambia. `reachable` es la conectividad confirmada: la última petición del hub a la nube (la subida o las cuentas) tuvo una respuesta buena. No es lo mismo que `state`: «subiendo» se anuncia antes de un intento que puede fallar. Con `reachable` deciden el hub y la app si hay internet para exigir el cambio de una contraseña temporal (ADR-019).
- El registro del hub en la nube lleva su restaurante: un código de otro restaurante se rechaza sin gastarlo. La credencial queda en `cloud-link.json` en la carpeta de datos y nunca sale del hub.
- La nube guarda por `(restaurant_id, id)`, conserva la `sequence` del hub y numera los suyos aparte. No rechaza un evento que el hub ya aceptó: si algo no cuadra, lo marca como conflicto.
- **Instantáneas** (1.11c-1, [PANEL.md](PANEL.md)): el hub sube una copia de solo lectura de cada cosa cuando cambia (`PUT /v1/snapshots/:kind`): `remote_users`, `members`, `roles`, `people`, `config` y `catalog`. Desde la 1.11b la copia `copy` ya no es una instantánea (ver «Registros de la nube»). Las dos primeras salen antes, porque dan o quitan el acceso al panel: desde la 1.15 `members` lleva correo y permisos de quien tiene cuenta de Faro (sin huella) y `remote_users` solo a quien todavía tiene un usuario de antes. Solo sube lo que cambió (huella en `cloud-snapshots.json`). Si un tipo falla, los demás siguen, y el que falló se reintenta cada vez más espaciado.
- **Registros de la nube (tarea 1.11b, [ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano), `apps/hub/src/cloud/records.ts`).** <a id="registros-de-la-nube-tarea-111b"></a> La carta, la configuración, el personal y los roles son del restaurante; el plano, las impresoras y los datáfonos, de cada sede.
  - **Bajar** (`GET /v1/hubs/records?after=<cursor>&limit=500` → `{records, next, more}`): al arrancar, al abrir el canal, con el comando `records_changed` (`{version}`, que manda la nube al guardar cualquier edición) y cada 5 minutos. Sin respuesta, reintenta a los 5 s, 15 s, 1 min y 5 min. Baja **todas** las páginas y las aplica en una transacción con las llaves foráneas diferidas. El cursor queda en `counters.cloud_records`; la versión de la nube de cada registro, en `cloud_records` (migración 0009). La nube da los registros del restaurante y los de la sede del hub.
  - **Aplicar:** cada registro con el autor y la hora que trae, con su versión del catálogo del hub y su fila en `catalog_changes` (la revisión del precio copiado sigue igual). Uno que no se puede aplicar se aparta y se informa. Un cambio de rol, un archivo o un cambio de cómo entra una persona cierra sus sesiones. Los equipos reciben `catalog` como siempre.
  - **Editar** (`POST /v1/hubs/edits` `{operation, data, user_id, after}`): el hub corre la operación sin guardar (así responde él lo que las reglas rechazan y el conflicto con `base_version`), la reenvía con `after` = su cursor, y aplica lo que la nube devuelve. 409: aplica los registros nuevos que trae la respuesta y responde el conflicto. 401: «Este PC de caja ya no está conectado a la nube.». Sin respuesta o 5xx: 503 `offline`.
  - **Un PC que escribió sin la nube** (una versión de antes de la 1.11b, o el `seed`): su catálogo pasó la marca `counters.cloud_records_in_step`. Sube su copia una vez (`PUT /v1/snapshots/copy`, sin `catalog_changes`) y la nube la mezcla: un registro de la nube se reemplaza solo si el de la copia es más nuevo, o si el de la nube también vino de una copia. Antes, cada registro activo de la carta pasa por las reglas del editor; lo que rechazan (y lo que apunta a algo rechazado) no entra. Después la nube revisa toda la carta (`reviewMenu`): corrige el precio de un producto con variantes (el de la más barata) y un enlace repetido a un grupo de opciones, y anota el resto en su registro ([ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)).
  - **Fotos:** al bajar, el hub trae las fotos de los productos que no tiene (`GET /v1/photos/<restaurante>/<nombre>`). La primera vez sube las suyas que la nube no tiene (`GET /v1/hubs/photos`, `PUT /v1/hubs/photos/<nombre>`). Una foto nueva de la caja sube a la nube antes de quedar en el producto.
  - **Sin internet**, el hub sirve lo último que bajó. Al volver, aunque sea después de días, baja todo lo que le falta.
- Sin internet, el salón no nota nada: la cola del hub crece y se vacía al volver la conexión. La caja muestra cuántos cambios faltan por subir.
- **Cuentas de Faro (tarea 1.15, [ADR-019](DECISIONES.md#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros), `apps/hub/src/cloud/members.ts`).** <a id="cuentas-de-faro-tarea-115"></a> La nube es la fuente de la contraseña; el hub guarda la huella para funcionar sin internet.
  - **Subir personas** (`POST /v1/hubs/members`): quien se creó en la caja con correo y contraseña temporal (`pending`) sube con su huella. Si el correo no tenía cuenta, se crea (debe cambiarla) y queda `linked`. Si ya tenía, queda `needs_confirmation`: la persona entra una vez con su contraseña de Faro y el hub la confirma (`/confirm`); nunca se liga una cuenta solo por el correo. Hasta entonces la temporal sirve en esa caja.
  - **Bajar huellas** (`GET /v1/hubs/members`): al arrancar, y cada vez que la cabecera `x-faro-members` de una respuesta de la nube cambia. Una huella nueva reemplaza la del hub solo si es más reciente (`cloud_password_at`) y cierra las sesiones de esa persona.
- **El WhatsApp de soporte de Faro** (cierre de la Fase 1): cada respuesta de la nube a la subida del hub (`POST /v1/events`, `GET /v1/events/last`) trae la cabecera `x-faro-support` con el número (solo dígitos; vacía si Faro no puso uno). El hub guarda el último en `hub_settings` (`support_whatsapp`) y lo da a los equipos dentro del estado de la nube (`support_whatsapp` de `CloudStatus`, por WebSocket y en `/api/cloud/status`; no va si no hay número). Una respuesta sin la cabecera (una nube anterior, o un fallo al leerlo allá) deja el que tenía; algo que no sea un número no se guarda. El panel y la instalación de un PC lo piden a `GET /v1/support` (público) solo cuando una pantalla lo necesita.
  - **Entrar:** si la contraseña no coincide con lo del hub, el hub le pregunta a la nube en segundo plano (contraseña cambiada en el panel, o la primera vez con la de Faro); la respuesta de ese intento no espera a la nube, así todo fallo es igual, y el siguiente intento entra.
  - **Cambiar la contraseña** (`POST /api/account/password` → `/v1/hubs/members/password`): necesita internet; la sesión desde la que se cambió sigue abierta.
  - **Contraseña temporal** (`POST /api/staff/people/password`): con internet es la de Faro (`/reset`, solo si la cuenta no está confirmada en otro restaurante); sin internet queda solo en ese PC (`local_override`) y, al volver la red, pasa a Faro si la cuenta es solo de ese restaurante o se olvida si no.
- **La copia de la sede (tarea 1.12, [ADR-018](DECISIONES.md#adr-018--los-datos-de-cada-restaurante-viven-en-la-nube-un-pc-de-caja-nuevo-se-instala-entrando-con-la-cuenta)):** desde la 1.11b la nube la **arma con los registros** al pedirla (`GET /v1/hubs/copy`, huella `records-<versión>`), con una línea base del historial de precios y `history_since` (el hub nuevo revisa el precio copiado desde ahí). Ya no crece con el historial del catálogo. Antes era la copia completa de la sede que subía el hub. Tiene todas las filas de la carta, el plano, la configuración, las estaciones, las impresoras, los datáfonos, el personal, los roles y el historial del catálogo, más las credenciales como verificadores `scrypt` (formato 2 desde la 1.15: con correo y estado de la cuenta, sin `local_override`; un PC nuevo acepta también el formato 1). Los equipos no van. Sube la última, de hasta 4 MB.
- **Un hub nuevo** (PC cambiado o dañado) se instala con la cuenta de quien administra:
  1. entra (`POST /v1/accounts/sign-in`), elige restaurante y sede, y se registra (`POST /v1/hubs/claim`);
  2. si la sede tenía otro hub, la persona confirma el reemplazo y el anterior queda revocado;
  3. baja la copia (`GET /v1/hubs/copy`) y los eventos que la operación necesita sin internet (`GET /v1/hubs/events?from_day=…&after=…`, en páginas de 1000), en una sola transacción. Son los de los pedidos abiertos (todos sus días), los del turno de caja abierto (desde el día en que se abrió) y los de ayer y hoy. Con ellos, lo pendiente del fondo de propinas de cada día anterior (`GET /v1/hubs/tip-pool?before=<history_from>`, cierre de pendientes de la Fase 1), que guarda en `tip_pool_carried`: sin eso empezaría el fondo en 0. Una nube sin esa ruta hace fallar la instalación (se publica el Worker antes que el hub);
  4. los eventos bajados conservan su `sequence`. El hub nuevo sigue desde la última secuencia que la nube tiene seguida de la sede (`start_sequence`, guardada en `counters.sequence_start` y `cloud_confirmed`), así la nube recibe su siguiente evento justo después;
  5. guarda esos eventos con la huella `imported`: un equipo que reenvíe uno recibe la versión del hub, sin rechazo por `duplicate_id`;
  6. desde `hub_settings.history_from` tiene todos los eventos: los reportes de antes se ven en el panel.
- Lo que el hub anterior no alcanzó a subir no llega al nuevo.
- **El turno de caja abierto sigue en la caja nueva.** Los equipos no viajan, así que el turno quedaba atado a la caja del PC viejo. En **Caja**, quien tenga «Cerrar la caja» ve «Hay un turno abierto desde…» y toca **Seguir este turno aquí** (`ShiftRegisterChanged`). El hub lo acepta solo si la caja anterior ya no está en uso, es decir, si no existe en este hub o fue retirada.
- **La bajada se completa sola.** Un turno tocado en la ventana baja desde el día en que se abrió. Un pedido tocado baja con todos sus eventos, como un pago viejo anulado hoy o el primer cierre de una cuenta reabierta. Desde `history_from`, los reportes y la caja dan lo mismo que en el PC viejo.
- **Secuencia:** los eventos bajados no siguen la regla «sin huecos» (huella `imported`). Los nuevos siguen desde `sequence_start`. Un equipo que reenvía uno bajado lo ve confirmado solo si dice lo mismo (tipo, agregado y datos).

### Camino nube → hub (tarea 1.11d)

<a id="camino-nube--hub-tarea-111d"></a>Las acciones del panel bajan al PC de caja por un WebSocket que abre el hub. Decisión en el [ADR-020](DECISIONES.md#adr-020--acciones-a-distancia-desde-el-panel-el-camino-nube--hub); investigación en [cloudflare-nube-a-hub.md](integraciones/cloudflare-nube-a-hub.md).

- **Conexión** (`apps/hub/src/cloud/channel.ts`):
  - el hub abre `wss://<nube>/v1/hubs/channel` con `Authorization: Bearer <credencial>`;
  - el Worker valida la credencial antes de pasar al Durable Object `HubChannel` de la sede (uno por sede, `apps/cloud/src/hub-channel.ts`);
  - sin credencial (no conectado a la nube) mira otra vez cada 60 s;
  - un 401 en el saludo, un cierre 4403 (revocado) o un 401 en la subida de eventos lo deja esperando hasta un registro nuevo; sin credencial no aplica ningún comando.
- **Saludo:** al abrir, el hub manda `{"type":"hello"}`. El objeto responde `{"type":"welcome"}` y le reenvía los comandos suyos sin ack que no han vencido. Con `welcome` el hub se da por conectado.
- **Latido:** el texto `ping` cada 30 s, respondido con `pong` por `setWebSocketAutoResponse`, sin despertar al objeto. Sin `pong` en 10 s el hub cierra. Reconecta a los 1, 2, 5, 10, 30 y 60 s, con azar.
- **Comandos:** `{"type":"command","command":{ id, kind, data, by: { user_id, name }, issued_at, expires_at }}`.
  - El hub lo guarda en `remote_commands` y responde `{"type":"ack","id":…}`. Uno repetido no se vuelve a aplicar.
  - El objeto lo guarda con el id del hub al que lo mandó hasta recibir el ack, y solo a ese hub se lo reenvía.
  - Solo va al PC de caja **activo** de la sede, como lo dice Postgres en ese momento: el Worker se lo pasa al objeto en cada `send` y `status`. Cualquier otro socket se cierra con 4403 y pierde sus pendientes.
  - Agotar usa el id del comando como id del evento: aplicado dos veces, es un solo evento.
  - Cualquier otro mensaje del hub cierra el socket con 1008.
- **Resultados** (`apps/hub/src/cloud/remote-reporter.ts`):
  - van por HTTP, con reintentos a los 2, 5, 15, 30 y 60 s: `POST /v1/hubs/commands/results` `{ results: [{ id, status, reason, message }] }` y `POST /v1/hubs/authorization-requests` `{ requests: [...] }` (cada solicitud al crearse y en cada cambio de estado);
  - en lotes de 100, hasta vaciar lo pendiente;
  - lo que no pasa el esquema compartido no se manda;
  - un lote que la nube rechaza (400 o 413, también por texto que Postgres no guarda) se parte en mitades, para que un registro malo no frene a los demás;
  - la nube avisa a los paneles con el motivo `actions`.
- **Cierres:** 4403 revocado (`closeHub` al revocar el hub, `closeOthers` al registrar otro PC para la sede), 4409 reemplazado por un socket nuevo del mismo hub, 1008 mensaje inesperado.
- **Equipos:**
  - `{"type":"sessions_closed","session_ids":[…]}`: esos equipos salen de la sesión al instante (cerrar sesiones o bloquear);
  - `{"type":"remote_authorization","id","status"}`: solo al equipo que pidió la autorización;
  - al reconectar, el equipo pregunta si su sesión sigue abierta (`POST /api/sessions/check`: 204 o 401 `invalid_session`).
- **Autorizar a distancia** (rutas del equipo, con la sesión en el cuerpo):
  - `POST /api/authorizations/remote` `{ session_id, secret, event }`: el evento sin firmar. El hub saca de él la acción, la huella y el resumen. 201 con el estado; 400 `invalid_data`; 503 `offline` sin el canal; 409 `already_authorized`;
  - `POST /api/authorizations/remote/state` y `/cancel` `{ session_id, secret, id }`.

## Pruebas de aceptación (tarea 0.6)

### Arquitectura para probar

El motor de sincronización y la aceptación del hub son funciones con **puertos inyectables**: transporte, almacenamiento, reloj y temporizadores. Las pruebas de Vitest corren varios dispositivos y un hub en memoria, con una red simulada que puede cortar, duplicar, reordenar y retrasar mensajes, y con puntos de falla definidos (antes de guardar, después de guardar sin responder, a mitad de un lote).

**"Ven lo mismo"** significa: para la caja, misma lista de eventos ordenada por secuencia, contigua de 1 a N; para los demás, los mismos eventos de su vista con el mismo `until`; y en todos, proyecciones idénticas campo por campo.

### Escenarios

1. Dos dispositivos sin hub crean pedidos en mesas distintas, se reconectan y ven lo mismo, sin duplicados (criterio del brief).
2. Los dos agregan ítems al mismo pedido sin conexión: se conservan todos.
3. Los dos abren la misma mesa sin conexión: dos pedidos y **exactamente un** `ConflictoDetectado`, también después de reenviar el lote.
4. Se pierde una respuesta y el mismo lote llega dos veces: sin duplicados.
5. El hub se cae en cada punto de falla: al volver, nada perdido ni duplicado.
6. Un dispositivo con el reloj desfasado horas: el orden sale de la secuencia, no de `device_time` ni del orden de los ULID.
7. Un evento rechazado arrastra a sus dependientes del mismo pedido y el dispositivo deshace su efecto.
8. Llega `new` con un hueco: el dispositivo trae lo que falta y no avanza el cursor antes.
9. El hub se restaura con una secuencia menor que el cursor: los dispositivos reenvían y todos quedan iguales.
10. Se borran los datos de un dispositivo con eventos ya confirmados: recibe una `foto` y queda igual a los demás.
11. Un lote de más de 100 eventos pendientes se envía completo, en orden.
12. Dispositivo revocado con eventos pendientes de antes de la revocación: quedan en cuarentena, no se pierden.
13. Al volver a la pantalla, con reloj simulado: reconexión y `pull` en menos de 1 s; canal mudo descartado a los 3 s.
14. Playwright: dos navegadores con la conexión cortada **con `page.routeWebSocket`** (cortar la red del navegador puede no cerrar un WebSocket ya abierto) repiten el escenario 1.
