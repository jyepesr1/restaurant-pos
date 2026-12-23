# Glosario: términos del dominio en el código

Desde el 26-oct-2026 el código de Faro está en inglés (ver [ADR-010](DECISIONES.md#adr-010--idioma-código-y-commits-en-inglés-interfaz-y-documentación-en-español)). La interfaz, lo que se imprime, los mensajes al usuario, la documentación y la conversación siguen en español. Esta tabla fija **un solo nombre en inglés por término** para todo el código: identificadores, archivos, tablas y columnas, rutas de la API, tipos de evento y claves guardadas.

Reglas generales:

- Inglés de producto POS estándar (Toast, Square), en inglés de Estados Unidos (`canceled`, `color`).
- Tipos y componentes en `PascalCase`, variables y funciones en `camelCase`, constantes en `UPPER_SNAKE`, columnas, claves de evento y códigos de error en `snake_case`, rutas en `kebab-case`.
- Eventos: sustantivo + participio, como en `ItemVoided`, `OrderOpened`, `ShiftClosed`.
- Tablas de la base en plural (`orders`, `order_items`); evita palabras reservadas de SQL (`order`, `table`, `user`) y deja las columnas en singular (`order_id`).
- Los textos en español que ve el personal no se traducen: pantallas, comanda, precuenta, cierre Z, mensajes (`mensaje` pasa a llamarse `message`, pero su contenido sigue en español), encabezados del CSV y avisos.

## Pedido y servicio a la mesa

| Español | Inglés | Notas |
|---|---|---|
| Pedido | `Order` · tabla `orders` | `PedidoAbierto` → `OrderOpened`, `PedidoCerrado` → `OrderClosed`, `PedidoReabierto` → `OrderReopened`, `PedidoCancelado` → `OrderCanceled` |
| Pedido de rescate | rescue order | `PedidoRescateCreado` → `RescueOrderCreated` |
| Pedidos unidos / unir mesas | merged orders / merge tables | `PedidosUnidos` → `OrdersMerged`, mesas unidas → `mergedTables` |
| Juntar cuentas (dos mesas con pedido) | join orders | pantalla `JoinOrdersPanel`; el evento es `OrdersMerged` y las notas juntas, `joinOrderNotes` |
| Ítem (línea del pedido) | `Item` · tabla `order_items` | `ItemAgregado` → `ItemAdded`, `ItemCambiado` → `ItemChanged`, `ItemQuitado` → `ItemRemoved`, `ItemBorrado` → `ItemDeleted`, `ItemsMovidos` → `ItemsMoved` |
| Separar unidades de una línea (para mover una sola) | split a line | `ItemSeparado` → `ItemSplit` (`item_id`, `new_item_id`, `quantity`) |
| Mesa sucia / limpiar | dirty table / clean | `MesaMarcadaSucia` → `TableMarkedDirty`, `MesaLimpia` → `TableCleaned`; marca de la mesa → `TableMark` (`tableMarks`) |
| Mesa reservada / reservar | reserved table / reserve | `MesaReservada` → `TableReserved` (con `note`), `ReservaCancelada` → `TableReservationCanceled` |
| Mesa bloqueada por mesero | table lock by waiter | configuración `table_lock_by_waiter`; el hub rechaza con `table_locked` |
| Notas rápidas | quick notes | configuración `quick_notes`, `DEFAULT_QUICK_NOTES`, campo `NoteField` |
| Marchar (un curso) | fire (a course) | `CursoMarchado` → `CourseFired`; retener → `CourseHeld` |
| Volver a cocina | return to the queue | `ItemReturnedToQueue` |
| Anulación / anular | void | `ItemAnulado` → `ItemVoided`, `PagoAnulado` → `PaymentVoided` |
| Cancelación / cancelar | cancellation / cancel | |
| Comanda | `Ticket` (comanda de cocina) | `comandas` → `tickets`; tipos de comanda: nueva → `new`, reimpresión → `reprint`, cambio → `modification`, anular → `void`, nota → `note`, cambio de mesa → `move` |
| Toma de pedido | order entry | `TomaPedido` → `OrderEntry` |
| Mesa | `Table` · tabla `dining_tables` | `mesa_id` → `table_id`. La tabla SQL lleva `dining_` porque `table` es palabra reservada |
| Zona | `Zone` | |
| Plano (de mesas) | floor plan | `elemento_plano` → `floor_plan_elements` |
| Sala (la operación: plano, pedidos, caja) | `Floor` | `src/sala` → `src/floor`, `SalaSync` → `FloorSync` |
| Salón (canal) | dine-in | canal `salon` → `dine_in`, `para_llevar` → `takeout`, `domicilio` → `delivery` |
| Canal | channel | |
| Comensal(es) | guest(s) | número de comensales → `guests` |
| Persona(s) (en la mesa) | people | |
| Silla | seat | |
| Curso / tiempo | course | entrada → `starter`, fuerte → `main`, postre → `dessert` |
| Plato | dish | |
| Nota | note | |
| Término (de cocción) | doneness | |
| Sabor | flavor | |
| Enviar / mandar a cocina | send (fire) | enviado → `sent`; enviar los cambios hechos después del primer envío → `ChangesSent`; cambio sin enviar → `unsentChanges`, nota sin enviar → `unsentNote` |
| Agotado / agotar | sold out / mark sold out | `ProductoAgotado` → `ProductSoldOut`, `ProductoDisponible` → `ProductAvailable` |
| Mesero | `Waiter` | No `server`, para no confundirlo con el servidor HTTP |
| Cocina | `Kitchen` | |
| Pantalla de cocina (KDS) | kitchen screen / KDS | dejar de ser pantalla → `leaveScreen` (ruta `/api/screens/leave`) |
| Estación | `Station` | |
| Borrador | draft | |

## Carta y catálogo

| Español | Inglés | Notas |
|---|---|---|
| Carta | `Menu` | |
| Catálogo | `Catalog` | `CatalogoCambiado` → `CatalogChanged`, `catalogo_cambio` → `catalog_changes` |
| Categoría | `Category` | |
| Producto | `Product` | |
| Variante | `Variant` | |
| Grupo de modificadores | `ModifierGroup` | |
| Modificador | `Modifier` | |
| Precio | price | precio unitario → `unitPrice` |
| Impuesto | `Tax` | |
| Tarifa | rate | |
| Foto | photo | |
| Marca (del restaurante) | brand | Ya no se usa (ADR-024): solo queda guardada, y la nube la acepta de los PC de caja con la 0.15 |

## Inventario

| Español | Inglés | Notas |
|---|---|---|
| Inventario | inventory | permiso `manage_inventory` («Administrar inventario»); registro `inventory_settings` (si está activo) |
| Insumo | `Ingredient` | registro `ingredients` |
| Unidad base (g, ml, unidad) | base unit | `g`, `ml`, `unit` |
| Unidad de compra | purchase unit | `purchase_unit`, `purchase_factor` (milésimas de la unidad base) |
| Existencia / existencias | stock | tabla `stock_balances` |
| Existencia mínima | minimum stock | `minimum_stock` |
| Primer conteo | initial stock | movimiento `initial`; antes «Existencia inicial» |
| Conteo («Contar lo que hay», también el primero) | count | movimiento `count`; lo que mostraba la pantalla → `seen` |
| Bodega | `Warehouse` | registro `warehouses`; la de cada estación, `station_warehouses` |
| Movimiento de inventario | stock movement | tabla `stock_movements` |
| Ajuste (de existencias) | adjustment | movimiento `adjustment` |
| Corrección del costo | cost adjustment | movimiento `cost_adjustment` |
| Consumo / devolución / merma (de un pedido) | consumption / return / waste | tipos de movimiento que salen de los eventos (`orderMovements`, 2.3) |
| Compra / traslado / consumo interno | purchase / transfer / internal use | tipos de movimiento de la 2.4 |
| Vendido sin contar | sold uncounted | `soldUncounted`, en el panel |
| Con hora de antes de activar | before activation | código `before_activation` de `stock_queue`; `EARLIER` |
| Pedidos por descontar | stock queue | tabla `stock_queue`; anotar → `noteOrders`, descontar → `settleStock` (antes de contar, `settleAllNoted`); los que quedaron sin anotar → `missOrders`, `stock_missed_from`, `missed`; un conteo que los espera → `stock_pending` |
| Pedido que no se ha podido descontar tras varios intentos | stuck | `STUCK_ATTEMPTS`, `pending.stuck`; un conteo sin haberlo dicho antes → `stock_stuck` |
| Descontado en un período anterior | taken earlier | `takenEarlier`: lo que se descontó antes de apagar y volver a activar |
| Venta que pasó a merma | to waste | `to_waste`, en el historial |
| Corrección (de un movimiento, por algo que llegó tarde) | correction | `part` mayor que 0 |
| En negativo | negative | |
| Costo promedio (ponderado) | average cost | `average` (fracción exacta) |
| Receta | `Recipe` | registro `recipes`; línea → `RecipeItem` |
| Sub-receta | sub-recipe | `target: 'sub_recipe'` |
| Rendimiento | yield | milésimas |
| Merma de una línea de receta | waste | puntos básicos sobre lo comprado |
| Margen | margin | |
| Porcentaje de costo («en insumos») | cost percent | décimas de por ciento |
| Último costo registrado | latest recorded cost | `cost_sequence` |

## Caja y dinero

| Español | Inglés | Notas |
|---|---|---|
| Caja (puesto y rol) | `Register` | `/api/caja/...` → `/api/register/...` |
| Cajero | cashier | |
| Turno | `Shift` | `TurnoAbierto` → `ShiftOpened`, `TurnoCerrado` → `ShiftClosed`, `CajaDelTurnoCambiada` → `ShiftRegisterChanged` |
| Apertura / cierre de turno | shift opening / shift close | |
| Arqueo | cash count | `ArqueoRegistrado` → `CashCountRecorded` |
| Cuadre | reconciliation | `CuadreTurno` → `ShiftReconciliation` |
| Diferencia | variance | diferencia del turno |
| Movimiento de caja | cash movement | `MovimientoCajaRegistrado` → `CashMovementRecorded`; entrada → `cash_in`, salida → `cash_out`, pago de propinas → `tip_payout`, retiro parcial → `withdrawal` |
| Anular un movimiento de caja | void a cash movement | `CashMovementVoided` (con motivo; el original no se borra) |
| Retiro parcial | withdrawal | dinero que va del cajón a la caja fuerte durante el turno |
| Abrir el cajón sin venta | open the drawer without a sale | `CashDrawerOpened`, permiso `open_drawer_no_sale` |
| Cajón (de dinero) | cash drawer | |
| Borrador del conteo | count draft | lo escrito del arqueo antes de guardarlo, en el equipo |
| Anulación de pago sin su pago | orphan void | `orphanVoids` en el cuadre |
| Fondo de propinas | tip pool | |
| Saldo anterior (del fondo) | tip pool opening | `tipPool.opening`; saldo acumulado → `tipPoolBalance` |
| Pagos en revisión o rechazados | held payments | `held_payments` en `/api/register/status` |
| Orden de los medios al cobrar | checkout order | `checkout_order` en la configuración |
| Proveedor del datáfono | card provider | `CardProvider`: `bold`, `redeban`, `credibanco`, `other` |
| Cortesía | comp | regla `comp` de `DiscountApplied`, permiso `comp` |
| Reabrir la cuenta | reopen the check | `OrderReopened`, permiso `reopen_check` |
| Pasar la mesa a otro mesero | reassign the table | `WaiterAssigned`, permiso `reassign_table` |
| Dividir por monto / por partes / por personas | split by amounts / by parts / by guests | `byAmounts`, fracciones en `byProducts`, `byGuests` |
| Precuenta | `PreBill` | `PrecuentaImpresa` → `PreBillPrinted`, ruta `pre-bill` |
| Cuenta (división del pedido) | `Check` | `CuentaDividida` → `CheckSplit` |
| Dividir | split | |
| Cobro / cobrar | checkout / charge | `Cobro.tsx` → `Checkout.tsx`. No `payment`, que es el pago ya registrado |
| Pago / pagar | `Payment` / pay | `PagoRegistrado` → `PaymentRecorded` |
| Reembolso | refund | `ReembolsoRegistrado` → `RefundRecorded` |
| Medio de pago | payment method | `medio` → `method` |
| Medio propio | custom method | medio que define el restaurante (`medio_propio_id` → `custom_method_id`) |
| Otros medios | other methods | |
| Efectivo | cash | |
| Tarjeta | card | |
| Datáfono | `CardTerminal` | |
| Propina | tip | |
| Descuento | discount | `DescuentoAplicado` → `DiscountApplied`, `DescuentoRetirado` → `DiscountRemoved` |
| Monto | amount | |
| Saldo | balance | |
| Neto / bruto | net / gross | |
| Redondeo | rounding | `ajuste_redondeo` → `rounding_adjustment`; los ajustes sumados de un pedido o un informe → `roundingAdjustments` |
| Reparto (mayor residuo) | allocation (largest remainder) | |
| Dinero | money | |
| Pesos | pesos | |

## Reportes

| Español | Inglés | Notas |
|---|---|---|
| Informe / reporte | `Report` | |
| Cierre Z | `ZReport` | `cierre-z` → `z-report` |
| Ventas | sales | |
| Día operativo | business day | `dia_operativo` → `business_day` |
| Período | period | |

## Acceso y personal

| Español | Inglés | Notas |
|---|---|---|
| Personal | staff | |
| Usuario | `User` · tabla `users` | |
| Rol | `Role` | |
| Permiso | `Permission` | |
| Gerente | manager | |
| Administrador | admin | |
| Administrador del sistema | admin (rol de fábrica `admin`) | entra con correo, sin PIN (ADR-019) |
| Supervisor (administrador en sitio) | supervisor | entra con PIN y es el único que autoriza con PIN |
| Correo | email | |
| Cuenta de Faro | account | tabla `accounts` de la nube |
| Membresía (de una cuenta en un restaurante) | membership | `account_restaurants` |
| Contraseña temporal | temporary password | `must_change_password` |
| Contraseña temporal solo de este PC | local override | `local_override` |
| Por confirmar (cuenta) | needs confirmation | `account_link = 'needs_confirmation'` |
| Ligar (una cuenta) | link | `account_link = 'linked'` |
| Entrar (iniciar sesión) | sign in | |
| Sesión | `Session` | |
| Contraseña | password | |
| Clave | key | `clave` del rol → `key` |
| Comprobante (de supervisor) | approval | prueba firmada de que alguien con el permiso aprobó |
| Autorización / autorizar | authorization / authorize | |
| Autorizar a distancia | authorize remotely | permiso `authorize_remotely`; la solicitud es `remote_authorizations` en el hub y `authorization_requests` en la nube |
| Bloquear / desbloquear (a una persona) | block / unblock | `users.blocked_at`; distinto de archivar |
| Cerrar sesiones (de una persona) | close sessions | comando `close_sessions` |
| Vigente | current | credencial no reemplazada |
| Activo | active | |
| Revocar | revoke | |
| Emparejar | pair | ya no se usa: los equipos entran sin emparejar (ADR-019); queda en `/api/pairings` sin uso |
| Credencial | credential | |
| Intentos | attempts | |
| Restablecer | reset | `restablecer-admin` → `reset-admin` |

## Equipos, sincronización e impresión

| Español | Inglés | Notas |
|---|---|---|
| Restaurante | `Restaurant` | |
| Sede | `Location` | |
| Hub (PC de caja) | `Hub` | |
| Nube | `Cloud` | `apps/nube` → `apps/cloud`, `@pos/nube` → `@pos/cloud` |
| Dispositivo / equipo | `Device` | |
| Evento | `Event` | `datos` → `data` |
| Agregado (pedido, producto, turno) | aggregate | `agregado_id` → `aggregate_id` |
| Secuencia | sequence | |
| Huella | fingerprint | |
| Comando (del panel al hub) | command | `RemoteCommand`, tabla `remote_commands` |
| Canal (nube → hub) | channel | `CloudChannel` en el hub, Durable Object `HubChannel` en la nube |
| Firma / firmar | signature / sign | |
| Cuarentena | quarantine | |
| Rechazado | rejected | |
| Acción auditada | audited action | `ActionAudited` (agregado `system`, lo crea el hub): reimprimir el Z, probar el cajón, descartar una impresión |
| Intento fallido de entrar | sign-in failure | tabla `sign_in_failures` (migración 0008) |
| Conflicto | conflict | |
| Proyección | projection | |
| Instantánea | snapshot | |
| Registro (de los datos del restaurante en la nube) | record | tablas `records`, `record_changes`, `record_counters` en la nube y `cloud_records` en el hub; `RecordSet` en `@pos/core` |
| Operación de edición | operation | `catalog.changes`, `settings.tip`, `staff.person`… (`OPERATIONS` en `@pos/core`) |
| Versión que cargó la pantalla | base version | `base_version` hacia el hub, `after` hacia la nube |
| Prueba en seco (correr la edición sin guardar) | dry run | |
| Fuente de los editores (hub o nube) | editing source | `EditingSource`, `floor/editing.tsx` |
| Copia de la sede | location copy | tabla `location_copies`; `GET /v1/hubs/copy` |
| Foto (de un producto) | photo | tabla `photos`, bucket R2 `faro-photos`, binding `PHOTOS` |
| Almacén (de datos) | store | |
| Motor (de la app) | engine | |
| Conexión | connection | |
| Sincronización | sync | |
| Impresora | `Printer` | |
| Trabajo de impresión | print job | tabla `print_jobs` |
| Cola | queue | |
| Respaldo | fallback | impresora de respaldo |
| Timbre (zumbador de la impresora) | beep / buzzer | configuración `printer_beep_ids`, comando `BEEP` (`ESC B`) |
| Modo de pantalla (claro, oscuro, según el equipo) | theme | `Theme`: `light`, `dark`, `system`; `ThemeChoice`, `ThemeButton` |
| Atajo de teclado | hotkey / shortcut | `useHotkeys` |
| Saltar al contenido | skip to content | |
| Aviso | alert / toast | `avisos.tsx` (avisos con Deshacer) → `toasts.tsx`; los demás avisos → `alert` |
| Diagnóstico | diagnostics | |
| Arranque | startup | |
| Migración | migration | |
| Esquema | schema | |
| Semilla / sembrar | seed | |
| Bocetos | mockups | `src/bocetos` → `src/mockups` |
| Pruebas (carpeta de ayudas) | testing | `pruebas/` → `testing/` |
| Montaje (de pruebas) | setup | |
| Mundo (de pruebas) | world | |
