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
- **Fondo de propinas**: saldo acumulado entre días ([DINERO.md#fondo-de-propinas](DINERO.md#fondo-de-propinas)): saldo anterior (el de todos los días antes del período) + propinas registradas en el período (de todos los medios, netas de anulaciones y reembolsos) − propinas pagadas desde la caja (`tip_payout`, netas de los pagos de propinas anulados) = saldo al final del período. Si en el período solo se anularon pagos de propinas de otros días, «pagadas» queda negativo y se muestra como «Pagos anulados +$X». El CSV trae las mismas cuatro cifras. En un PC de caja instalado desde la nube, el saldo anterior de un período que empieza antes de `history_from` lo da la nube (`tip_pool_opening`); desde `history_from`, el PC con lo que trajo al instalarse (`tip_pool_carried`) y sus eventos: dan lo mismo que el PC viejo. Lo pendiente de cada día (de qué días son las propinas que faltan) no es un reporte: es lo que la caja ofrece al pagar propinas ([DINERO.md](DINERO.md#lo-pendiente-de-cada-día-cierre-de-pendientes-de-la-fase-1)).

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

## Sumar períodos (tarea 1.11c-3)

El panel del dueño muestra **cualquier período, sin límite** (decisión del dueño). La nube no relee los eventos de meses: guarda un **resumen por día operativo** de cada sede y suma los resúmenes del período. El resumen es el mismo cálculo del hub partido en dos pasos (`@pos/core`, `src/reports/report.ts`):

1. `summarize`: las **partes que se suman** de un día (o de cualquier período): totales, conteos, las centésimas de cada impuesto y las listas, cada cosa con el **orden** en que apareció (`rank`: la secuencia del evento).
2. `summaryReport`: lo que **no se suma**, calculado al final desde esas partes: promedios, el impuesto en pesos y el orden de las listas.

`report` es exactamente `summaryReport(summarize(…))`: el hub y la nube calculan igual. Sumar los resúmenes de los días (`sumSummaries`) y terminar da **el mismo reporte, peso por peso**, que calcular todo el período desde los eventos. Lo comprueban dos pruebas de propiedades con historias al azar (pagos, anulaciones, cierres que se reabren otro día, cobros tardíos a un turno ya cerrado, eventos marcados `unapplied`): `packages/sync/src/report.summaries.properties.test.ts` (los días sumados contra el período entero, en el hub) y `apps/cloud/src/report-days.properties.test.ts` (los resúmenes guardados en la nube contra el reporte del hub, subiendo los eventos por tandas y con eventos atrasados).

### Qué se suma y qué se calcula al final

| Cifra | En el resumen de cada día | Al final, para el período |
|---|---|---|
| Bruto, anulado, descuentos, neto, ajuste por redondeo, propinas | La suma del día, en pesos enteros | Σ de los días |
| Cuentas y comensales | Los pedidos de su **primer** cierre (uno reabierto otro día no vuelve a contar) | Σ de los días: nunca cuentan dos veces |
| **Impuestos** por tipo y tarifa | El neto del grupo y sus **centésimas exactas**, sin redondear | Σ de neto y de centésimas por grupo; se redondea a pesos **una sola vez**, con el `rounding_mode` (igual que en un solo día, [arriba](#ventas)). La base es neto − impuesto. Sumar impuestos ya redondeados por día daría otro número: por eso se guardan las centésimas |
| **Ticket promedio** | — (no se guarda) | neto del período ÷ cuentas del período, redondeado con el `rounding_mode`; 0 sin cuentas. **Nunca** el promedio de los promedios diarios |
| **Gasto por comensal** | — | neto ÷ comensales, igual |
| Por medio de pago | Venta, propina y número de pagos por medio (también los que quedaron en 0) | Σ por medio; se quitan los que suman 0 |
| **Por mesero** | Neto y cuentas por mesero (`checks`: pedidos de su primer cierre en ese día) | Σ por mesero; su **ticket promedio** = su neto ÷ sus cuentas, al final; ordenado de más a menos neto |
| Por producto | Unidades y neto por producto y variante (también en 0 tras una reapertura) | Σ por producto; el **nombre** es el de la primera vez que apareció en el período (como al calcular todo junto); el **%** se calcula al mostrar |
| Anulaciones, cancelaciones, descuentos, dinero no aplicado | La lista del día | Las listas de los días, juntas y en el orden de sus eventos |
| Fondo de propinas | Lo pagado desde la caja (`tip_payout`) | Propinas registradas (Σ de las propinas por medio) − Σ pagado = saldo |
| Cierres de caja | Los cierres del día, con la secuencia de su `ShiftClosed` | Todos, en orden |

**Sin repartos:** sumar no reparte dinero entre partes, así que no hay residuos que asignar: cada cifra es una suma de enteros o, en los impuestos, de centésimas enteras que se redondean una vez. El mayor residuo de [DINERO.md](DINERO.md) sigue aplicando donde se reparte (dividir la cuenta, el desglose de un documento), no aquí.

**Tiempos:** los reportes todavía no tienen tiempos promedio (de cocina o de mesa). Cuando lleguen, el resumen guardará la suma de minutos y cuántos, y el promedio se calculará al final como los demás.

**Otra configuración:** un resumen guarda la configuración con que se hizo (`sales_by_waiter`, `rounding_mode`). No se suman resúmenes con otra configuración: si cambia, la nube vuelve a calcular esos días.

### Cuándo se vuelve a calcular un día

La nube guarda los resúmenes en `report_days` (una fila por restaurante, sede y día operativo; migración 9 de la nube). Cada fila tiene una **versión**: cada evento nuevo que la cambia la sube, y el resumen vale solo si se calculó con la versión vigente, con el mismo formato (`SUMMARY_FORMAT`) y con la configuración de hoy. Al guardar un evento nuevo (también uno atrasado que llega días después, o uno que el hub marcó `unapplied`) quedan pendientes de volver a calcular:

- el **día del evento**;
- los días en que **ese pedido o ese turno** tiene un cierre, un pago, una anulación de pago, una devolución, una anulación de producto, una cancelación o un movimiento de caja: lo que esos días leen del pedido o del turno pudo cambiar. Por ejemplo, un cobro tardío a un turno que se cerró otro día cambia el cierre de ese día, y una anulación de pago necesita el pago que revierte (`staleReportDays` en `apps/cloud/src/cloud.ts`).

El panel calcula al pedir un reporte los días que falten (como mucho 62 días o 5 s por petición). Si un período largo no alcanza en una vuelta, la nube contesta «preparando» (202, con cuántos días van) y el panel vuelve a pedir. Lo ya calculado queda guardado: la segunda vez es una suma (un año, unos 60 ms). Si se publica un cambio de cálculo, se sube `SUMMARY_FORMAT` y todos los días se rehacen solos. Para rehacer todo un restaurante: `admin rebuild-reports` ([PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md)).

### El detalle, hasta 31 días

En un período de **más de 31 días** el panel no lista una por una las anulaciones, cancelaciones y descuentos: muestra **cuántos y cuánto** (`detail_totals`: anulaciones con sus unidades y su valor, pedidos cancelados y su valor, descuentos y cortesías y su monto, contados como en la lista: uno quitado al reabrir es un renglón más, con el monto negativo), con la nota «Para ver cada anulación y cada descuento, elige un período de hasta 31 días». Los totales son la suma de las mismas listas, así que cuadran con las de cualquier mes que se abra. Todo lo demás (ventas, medios, meseros, productos, cierres de caja) sale completo en cualquier período.

### En un PC de caja instalado desde la nube

Un PC de caja nuevo (tarea 1.12) tiene los eventos desde el día en que se instaló (`history_from`). Si el período empieza antes, la caja pide a la nube el resumen de esos días y lo suma al suyo del resto: mismo reporte que un PC que siempre tuvo todo. Sin internet, si la nube todavía está sumando o si su configuración no es la de la caja, la caja muestra solo lo que tiene y lo dice, con «Intentar de nuevo».

## Exportar

El reporte se descarga en CSV para Excel: separado por punto y coma, en UTF-8 con BOM (para que Excel en español lea las tildes), con los montos como enteros en pesos, sin separador de miles.

En el panel, un período de varios días trae además **«Ventas por día»** (día, ventas, cuentas, comensales y propinas, de los días con eventos) y, si pasa de 31 días, las anulaciones, cancelaciones y descuentos en totales en vez de la lista.
