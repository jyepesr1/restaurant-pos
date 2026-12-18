# Indicadores y reportes

Las fórmulas de cada número de los reportes (tarea 1.9). Todos salen de los **mismos eventos** del hub, con el código de `@pos/core` (`src/reports/`), para que cuadren entre sí. Dinero en pesos enteros (ADR-004); las reglas de dinero están en [DINERO.md](DINERO.md).

## Período

- Un reporte cubre uno o varios **días operativos** completos (por defecto de 6:00 a. m. a 5:59 a. m. del día siguiente, `business_day_start`).
- Un **pedido** cuenta en el día de su **primer cierre** (`OrderClosed`), con lo que tenía al cerrarse.
- **Lo ya reportado de un día no cambia nunca** (decisión del dueño, 26-oct-2026; DINERO.md#día-operativo-e-informes). Si una mesa se reabre y se vuelve a cerrar otro día, ese otro día suma **solo la diferencia** (el pedido al cerrar de nuevo menos como estaba en su cierre anterior); puede ser negativa si se corrigió un cobro. Una mesa reabierta que sigue abierta conserva lo que reportó en su cierre anterior. La cuenta y sus comensales se cuentan una sola vez, en el primer cierre.
- Un **pago**, una **anulación de pago**, un **reembolso** y un **movimiento de caja** cuentan en el día en que se registraron (`business_day` del evento).
- Una **anulación de producto** y una **cancelación** cuentan en el día en que se registraron.

### Eventos guardados como conflicto

El hub guarda **sin aplicar** lo que un equipo que no estaba al día mandó a un pedido que ya no lo admite: un producto ya anulado o con menos unidades de las que se quieren quitar, un pedido ya cerrado (un pago, una anulación de pago, una devolución, un descuento, una cancelación o un cierre que llegan después de que otro equipo cerró la mesa) ([SYNC.md](SYNC.md#rechazos-cuarentena-y-conflictos)). Queda guardado, pero **no cambió el pedido**.

Desde la tarea 1.7b el hub lo **marca** al guardarlo (`unapplied: true` en el evento, [SYNC.md](SYNC.md#rechazos-cuarentena-y-conflictos)) y nada lo cuenta:

- **Reportes:** no está en ventas, medios de pago, propinas ni fondo de propinas; una anulación de producto o una cancelación marcada **no se lista** en anulaciones ni cancelaciones; un cierre marcado no es un cierre más. El dinero va aparte en `Report.unapplied` (pagos, anulaciones de pago y devoluciones, con el signo de [DINERO.md](DINERO.md#movimientos-no-aplicados-tarea-17b)).
- **Caja:** no entra en el efectivo esperado ni en los demás medios; el cierre lo muestra aparte y exige justificación. El cierre Z impreso no cambia.
- **Alertas del panel:** el dinero marcado es una alerta propia, **«Dinero no aplicado»**, con monto, mesa y quién ([PANEL.md](PANEL.md#alertas)); lo demás (una anulación de producto, una cancelación, un descuento, una reapertura) no es alerta, y un `DiscountRemoved` así no marca el descuento como quitado.
- **El equipo** que lo mandó avisa a quien lo hizo, con un aviso que no se quita solo.

Un evento guardado **antes** de la marca (sin `unapplied`) se juzga como antes: la caja y los reportes **todavía lo cuentan** (no se rejuzga, para que los cierres y Z ya guardados sumen igual al reimprimirse), y las alertas lo reconocen volviendo a aplicar los eventos de su pedido con el reductor (`unappliedEvents`): el que sale con un problema (distinto de «ítems que no pasaron» al mover) no es alerta. Un pedido cuya apertura no está entre los eventos leídos no se juzga: su evento sí es alerta. Ese respaldo se quita pasados 14 días (los de las alertas) desde la publicación de la 1.7b.

## Ventas

Sobre los cierres de mesa del período (lo que sumó cada uno):

| Indicador | Fórmula |
|---|---|
| Bruto | Σ por línea: cantidad × precio unitario con extras |
| Anulado | Σ por línea: unidades anuladas × precio unitario con extras |
| Descuentos | Σ descuentos de las líneas |
| **Neto** (ventas) | bruto − anulado − descuentos. Es lo que pagan los clientes sin propina |
| Impuestos | Por tipo y tarifa, el desglose por línea del documento DIAN (DINERO.md#desglose-fiscal): las centésimas de todas las líneas del período se suman por grupo y se redondean a pesos **una sola vez**; la base es el neto del grupo menos su impuesto. Informativo hasta la Fase 2: **(validar)** con el contador |
| Ajuste por redondeo | Σ ajuste de redondeo del efectivo de los pagos de esos pedidos (lo cobrado de más o de menos al redondear; renglón propio del cierre Z) |
| Propinas | Σ propina de los pagos de esos pedidos, menos lo reembolsado de propina |
| Cuentas | Pedidos cerrados con neto > 0 |
| Comensales | Σ comensales de esos pedidos |
| Ticket promedio | neto ÷ cuentas, redondeado a pesos con el `rounding_mode` del restaurante (por defecto, mitad hacia arriba); 0 sin cuentas |
| Gasto por comensal | neto ÷ comensales, redondeado igual; 0 sin comensales |

Identidad: `neto = Σ (amount − reembolso de venta)` de los pagos de esos pedidos, sin importar el día en que se registró cada pago (DINERO.md#día-operativo-e-informes).

## Por medio de pago

Sobre los pagos **registrados** en el período (no los de los pedidos cerrados): por medio (los propios por su nombre), venta = Σ (monto + ajuste de redondeo) y propina = Σ propina, menos las anulaciones y reembolsos registrados en el período. Por eso puede diferir del neto: un abono de una mesa que se cierra mañana cuenta hoy aquí y mañana en ventas. Lo que el hub no aplicó (`unapplied`) no está aquí ([arriba](#eventos-guardados-como-conflicto)).

## Por mesero

Por defecto a **quien agregó cada ítem** (`sales_by_waiter: 'added_by'`), también si el ítem pasó a otra mesa; con `'assigned_waiter'`, al mesero de la mesa. Por mesero:

| Indicador | Fórmula |
|---|---|
| Neto | Σ neto de sus líneas en los pedidos cerrados |
| Cuentas | Pedidos cerrados en los que tiene al menos una línea con neto > 0 |
| Ticket promedio | su neto ÷ sus cuentas |

Las propinas van a un **fondo común** (ADR-011): no se reparten por mesero.

## Por producto

Por producto y variante, sobre las líneas de los pedidos cerrados: unidades vendidas (cantidad − anuladas), neto y % del neto total (con un decimal, solo para mostrar). Ordenado de más a menos neto.

## Anulaciones y cancelaciones

- **Anulaciones**: cada `ItemVoided` del período que el hub aplicó (el marcado `unapplied` no se lista: el producto ya estaba anulado), con producto, unidades, valor (unidades × precio con extras, del pedido tal como estaba al anular: el ítem pudo pasar después a otra mesa), motivo, si la cocina ya lo había hecho (merma), quién y quién autorizó.
- **Cancelaciones**: cada `OrderCanceled` del período que el hub aplicó, con lo que tenía, el motivo y quién.
- **Descuentos**: cada descuento aplicado y vigente en los pedidos cerrados, con regla, valor, monto y motivo (quién lo autorizó queda en el evento; el reporte aún no lo muestra).

## Mesas abiertas (panel)

La tarjeta «Mesas abiertas» del tablero de Hoy en el panel del dueño (tarea 1.11c-2) cuenta los pedidos abiertos que ocupan mesa o van sin mesa: cuántos, cuántas mesas (también las unidas), comensales y un **total** de lo que aún **no está en ventas**, en pesos y sin propinas:

- un pedido que nunca se cerró suma su **neto** actual;
- una **cuenta reabierta** suma solo **su neto actual menos el neto con que cerró la última vez** (decisión D2, 3-nov-2026): lo de ese cierre ya está en las ventas del día en que se cerró. Puede ser negativo (se reabrió para anular algo) o cero (se reabrió y no se ha cambiado nada).

Así «Ventas de hoy» + «Mesas abiertas» no cuenta dos veces lo de una mesa reabierta.

## Caja

- **Cierres**: cada turno cerrado del período, con el cuadre de [DINERO.md#caja](DINERO.md#caja): base, efectivo esperado, contado y diferencia, los demás medios (registrado, según su cierre y diferencia) y la justificación.
- **Fondo de propinas**: saldo acumulado entre días ([DINERO.md#fondo-de-propinas](DINERO.md#fondo-de-propinas)): saldo anterior (el de todos los días antes del período) + propinas registradas en el período (de todos los medios, netas de anulaciones y reembolsos) − propinas pagadas desde la caja (`tip_payout`, netas de los pagos de propinas anulados) = saldo al final del período. Si en el período solo se anularon pagos de propinas de otros días, «pagadas» queda negativo y se muestra como «Pagos anulados +$X». El CSV trae las mismas cuatro cifras.

## Cierre Z impreso

Al cerrar la caja sale en la impresora de precuentas (si hay una elegida) y se puede reimprimir desde Reportes:

- el cuadre del turno (efectivo y demás medios, con la justificación);
- las ventas del día operativo en que **se abrió** el turno (aunque se cierre pasadas las 6 a. m.): neto, ajuste por redondeo, impuestos discriminados, propinas, cuentas, comensales y ticket promedio;
- lo cobrado por medio de pago en el turno;
- lo anulado (la suma de las anulaciones registradas en el día, como la lista de Reportes), lo cancelado y lo descontado del día;
- los **retiros parciales** del turno, los **movimientos anulados** (con su motivo; no cuentan en lo esperado) y las veces que se **abrió el cajón sin venta**;
- el **fondo de propinas** del día en que se abrió el turno: saldo anterior, propinas, pagadas (o «Pagos anulados +$X») y saldo;
- una **advertencia** si hubo anulaciones de pago sin su pago (no se restaron).

Se reimprime igual mientras no lleguen más eventos de ese mismo día operativo: el saldo anterior es de los días anteriores y no cambia.

## Exportar

El reporte se descarga en CSV para Excel: separado por punto y coma, en UTF-8 con BOM (para que Excel en español lea las tildes), con los montos como enteros en pesos, sin separador de miles.
