# Reglas de dinero

Fórmulas exactas de todo cálculo de dinero. Las implementa `packages/core` (tarea 0.5) y son las mismas en el celular, el hub y la nube. Decisión de fondo: [ADR-004](DECISIONES.md#adr-004--dinero-en-pesos-enteros-decimales-solo-dentro-del-cálculo-fiscal). Lo marcado **(validar)** debe confirmarlo el contador o el proveedor DIAN antes de producción; todo lo marcado como parámetro está en `restaurants.config` ([MODELO_DATOS.md](MODELO_DATOS.md#configuración-del-restaurante)).

## Principios

1. **Pesos enteros** en todo monto. Fiscal en **centésimas** enteras. Porcentajes en **puntos básicos** (1 % = 100).
2. Las fracciones solo existen dentro de una fórmula, como numerador y denominador enteros (`BigInt`), y se redondean **una sola vez**, al final.
3. **Redondeo** por defecto: a la mitad hacia arriba, `redondeo(a / b) = ⌊(2a + b) / (2b)⌋` para `a, b ≥ 0`. Parámetro `rounding_mode`.
4. **Repartos por mayor residuo**: las partes suman exactamente el total. Desempate por orden: el de las líneas es el orden en que se agregaron; el de las cuentas, el orden de creación.
5. Todo monto que sale de un cálculo **se guarda ya calculado en el evento**; la proyección lo lee y nunca lo recalcula.
6. Límites: la unidad completa (precio + extras) ≤ $100.000.000; cantidad de 1 a 999; bruto de un pedido ≤ $10.000.000.000. Todo resultado debe caber en `Number.MAX_SAFE_INTEGER`. Zod rechaza lo que se salga.

Campos de dinero **con signo** (los únicos que pueden ser negativos): `rounding_adjustment`, `variance` del turno por medio y, en el inventario, la existencia y su valor (`quantity`, `value`, `quantity_after`, `value_after`), lo que cuesta una opción que quita insumos, el margen y el porcentaje de costo ([abajo](#inventario-existencias-costo-y-margen)). Todos los demás son ≥ 0.

## Línea de pedido

```
bruto_linea      = quantity × (unit_price + Σ extra_price de sus modificadores)
neto_tras_linea  = bruto_linea − Σ descuentos de la línea
neto_linea       = neto_tras_linea − Σ partes de los descuentos del pedido
```

Ejemplo: 2 × hamburguesa $39.900 con extra de queso $3.000 → bruto 2 × 42.900 = **85.800**.

## Descuentos

Siempre en **pesos con impuesto incluido**. Los porcentajes se convierten a pesos al aplicarse y quedan fijos en el evento.

| Tipo | Cálculo | Ejemplo |
|---|---|---|
| % a una línea | `redondeo(bruto_linea × bp / 10000)` | 15 % de $12.950 = 1.942,5 → **1.943** |
| Valor a una línea | El valor | $5.000 a una pizza de $40.900 → neto 35.900 |
| Cortesía | `k × (unit_price + Σ extras)` para `k` unidades de la línea | 1 de 3 cervezas de $14.900 → 14.900 |
| % al pedido | `redondeo(Σ neto_tras_linea × bp / 10000)`: sobre el neto de las líneas después de sus propios descuentos, **sin** restar otros descuentos del pedido | |
| Valor al pedido | El valor | |

- El **valor** de cada descuento del pedido se calcula sobre la misma base común (`Σ neto_tras_linea`), así que no hay cascada en el monto.
- Su **reparto** entre líneas es por mayor residuo, en proporción a lo que **le queda a cada línea** después de los descuentos del pedido ya aplicados. Ejemplo: $5.000 sobre 40.900 + 12.900 → **3.801 + 1.199**. Con `descuento ≤ Σ lo que queda`, ninguna línea puede quedar negativa, ni siquiera por residuos empatados (líneas 12.900 + 12.950 + 12.950 con 5 % y luego 95 % → netos 0, 0, 0).
- **Ninguna línea queda negativa**: se rechaza el descuento que lleve una línea (o el pedido) por debajo de 0. Ejemplo: 3 cervezas en cortesía (44.700) + pizza 40.900, y luego 10 % al pedido: el 10 % se calcula sobre el neto 40.900 → 4.090, todo a la pizza; la cerveza queda en 0, no en −4.470.
- Mientras una línea tenga descuentos o el pedido esté dividido, cambiar su cantidad, anularla, moverla o agregarle modificadores con precio exige antes `DiscountRemoved` o `SplitUndone`. Así un descuento fijado en pesos nunca queda mayor que su línea.
- Un descuento al pedido **queda fijo en pesos sobre las líneas que había**: lo que se agrega después, y lo que llega al juntar otra mesa (`OrdersMerged`), no lo recibe. Ejemplo: 10 % sobre $100.000 = $10.000; al juntar una mesa de $50.000 el neto queda en $140.000, no en $135.000. Para que cubra todo, se quita y se vuelve a aplicar.
- Trato fiscal de cortesías y descuentos al pedido: **(validar)**.

### Descuentos desde la app (cierre de pendientes de la Fase 1)

- **Un solo cálculo**: la app calcula los montos con `discountData` (`packages/core/src/order/discounts.ts`) con el redondeo del restaurante (`rounding_mode`), sobre el pedido guardado justo antes de registrar, y los manda ya fijos en `DiscountApplied`. La vista previa del panel usa el mismo cálculo y el mismo redondeo: lo que el supervisor autoriza es lo que se guarda.
- **Base del % a una línea**: las unidades que siguen en pie, `(quantity − anuladas) × (unit_price + Σ extras)`.
- **Reparto con $0**: una línea a la que el mayor residuo le da $0 queda **cubierta** por el descuento (va en el evento con monto 0), para que no parezca que llegó después.
- **No más de lo que falta por cobrar**: un descuento (de línea o de pedido) mayor que el saldo pendiente se rechaza antes de registrar nada («ya se pagó parte de la cuenta»); el reductor también lo rechaza (`negative_balance`).
- **El hub revisa el porcentaje**: en un `DiscountApplied` con `rule: percent`, el hub recalcula `round(base × bp / 10000)` sobre el pedido como lo tiene y exige los mismos montos, con 1 peso de tolerancia por el modo de redondeo; si no, `discount_mismatch`. Las proyecciones siguen leyendo los montos del evento, sin recalcularlos.
- **Reaplicar sobre todo** (después de juntar o de agregar): `DiscountRemoved` y luego `DiscountApplied` con la misma regla y valor sobre el pedido sin el anterior. Los dos se guardan juntos en el equipo (o los dos o ninguno) y salen en ese orden. Se valida antes de quitar el original; si el hub rechaza solo el nuevo (otro equipo cambió el pedido en ese instante), la app lo recalcula **una vez** sobre el pedido como quedó; si también se rechaza o ya no cabe, vuelve como **valor fijo** por lo que descontaba el original (Σ de sus montos) y lo dice. Nunca se devuelve el original con sus mismos montos: ya no serían su porcentaje y el hub los rechazaría (`discount_mismatch`). Si el hub no contesta a tiempo en cualquiera de esos pasos, o falla algo que no es un rechazo, **no** se da nada más: los dos cambios ya están guardados y salen solos, y devolver el original dejaría dos descuentos. La app sigue esperando la respuesta (hasta media hora) y, si al final el hub rechaza solo el nuevo, avisa que la cuenta quedó sin descuento para darlo otra vez.
- **Permisos**: dar o quitar un descuento pide `apply_discount`; dar o quitar una cortesía, `comp`. Sin el permiso: PIN de supervisor o autorización a distancia (ADR-020).
- Ejemplo de reaplicar con pagos: 10 % sobre $100.000; se junta una mesa de $50.000 (neto $140.000) y se pagan $137.000. Reaplicar daría $15.000 (neto $135.000 < pagado): **se rechaza** y el descuento original sigue.

## Desglose fiscal (documento DIAN, cierre Z)

Por cada línea neta, con la tarifa `t` copiada en el ítem:

```
base_c     = redondeo(neto_linea × 100 × 10000 / (10000 + t))      (centésimas)
impuesto_c = neto_linea × 100 − base_c
```

Base e impuesto siempre suman el total exacto. Ejemplos:

| Neto de la línea | Tarifa | Base (centésimas) | Impuesto (centésimas) |
|---|---|---|---|
| $40.900 | 8 % | 3.787.037 | 302.963 |
| 2 × $12.900 = $25.800 | 8 % | 2.388.889 | 191.111 |
| $16.000 | 8 % | 1.481.481 | 118.519 (¹) |
| $0 | 8 % | 0 | 0 |
| $40.900 | exento (0) | 4.090.000 | 0 |

(¹) Calculado como diferencia, el impuesto puede diferir en 1 centésima de `base × tarifa` (pasa con $200, $2.500, $16.000, $29.900, $34.900, $40.300). **(validar)** si el proveedor DIAN lo acepta o exige `impuesto = redondeo(base × tarifa)` con un ajuste en otro campo.

- Granularidad por línea por defecto (`tax_granularity`) **(validar)**.
- **Separar una línea** (`ItemSplit`, para mover una sola unidad de una línea de varias, cierre de la Fase 1): como el redondeo va por línea, partir una línea en dos puede mover 1 centésima del impuesto (3 × $3.000 al 8 %: 66.667 antes, 44.444 + 22.222 = 66.666 después; 3 × $2.000: 44.444 antes, 44.445 después). El neto no cambia nunca (base + impuesto sigue siendo exacto), ni el total, ni la propina. En la precuenta o el cierre Z, que redondean la suma del grupo una sola vez, puede mover a lo más **1 peso** entre base e impuesto. Es lo mismo que si el mesero hubiera pedido dos líneas desde el principio, y solo pasa con pedidos abiertos (nunca con un documento ya emitido). **(validar)** con el contador junto con `tax_granularity`. Prueba: `packages/core/src/order/split.test.ts`.
- Desde la Fase 1, el cierre Z calcula impuestos con esta misma función. Los reportes de impuestos suman los documentos emitidos; no recalculan sobre totales.

## Propina sugerida

Sobre la **base sin INC, neta de descuentos** (decisión del dueño), con un solo redondeo:

```
propina = redondeo( Σ_líneas neto_linea × 10000 / (10000 + t_linea) × tasa / 10000 )
```

| Cuenta | Propina 10 % | Nota |
|---|---|---|
| $100.000 al 8 % | **9.259** | base exacta 92.592,59 |
| $16.000 al 8 % | **1.481** | redondear primero la base daría 1.482 (error) |
| $2.500 al 8 % | **231** | redondear primero daría 232 |
| $53.800 con 10 % de descuento (neto 48.420) | **4.483** | sobre el neto, no sobre el bruto |

- En cuentas divididas se calcula la propina **sobre el saldo que se divide** (sin la cuenta `general` ya pagada) y se reparte por mayor residuo en proporción al `amount` de cada cuenta; cada precuenta guarda el monto impreso (`PreBillPrinted` con `check_id`). Ejemplo: pedido de $100.000 al 8 % con $40.000 ya pagados y el saldo de $60.000 en 2 cuentas → propina de las dos cuentas 5.556 → 2.778 + 2.778.
- La propina va fuera de la base gravable y fuera del documento como venta. Tope legal y si aparece en el documento: **(validar)**.
- El tope (10 %) y las opciones de la propina sugerida están una sola vez en `@pos/core` (`MAX_SUGGESTED_TIP`, `SUGGESTED_TIP_OPTIONS`); el porcentaje se escribe con coma decimal («7,5 %», `percentText`).
- **En efectivo**, la propina se sugiere redondeada al múltiplo del efectivo (`cash_rounding`, con `cash_rounding_mode`): $23.843 → **$23.800**, para que el total se pueda pagar con billetes. El cajero la puede cambiar, y si el cliente deja el cambio, ese cambio pasa a `tip`. Con tarjeta va exacta. Es un redondeo de la propina, no de la venta: no toca `rounding_adjustment` ni el documento DIAN (decisión del dueño, 24-oct-2026).

## División de la cuenta

- Los montos de cada cuenta se calculan al dividir y quedan fijos en `CheckSplit`. **Partes iguales**: mayor residuo sobre el saldo (100.000 ÷ 3 → 33.334 + 33.333 + 33.333).
- **Ítem compartido**: fracción como numerador/denominador enteros (1/3 de botella); su neto se reparte por mayor residuo.
- **Por monto libre**: cada cuenta paga el monto que se escribe; `Σ montos ≤ saldo` y lo que no se asigne queda en la cuenta `unassigned`. La propina sugerida de lo asignado se reparte entre las cuentas por mayor residuo en proporción a cada monto.
- **Partes de un producto**: con «−» y «+» una cuenta paga más partes de un producto compartido (2 de 3 partes de una botella → fracciones 2/3 y 1/3; $90.000 → 60.000 + 30.000). Con hasta 10 cuentas y 9 partes por cuenta, el denominador nunca pasa de 100 (`ItemFraction`).
- **Usar las personas del pedido**: cada producto va a la cuenta de su comensal (`guest`); los productos sin comensal quedan sin asignar. Solo con 2 a 10 comensales.
- **Con pagos previos**: se divide el saldo pendiente; los pagos ya hechos quedan en la cuenta `general`.
- Lo que se agregue después de dividir va a `unassigned`. Una cuenta con pagos nunca se recalcula. `SplitUndone` solo si ninguna cuenta tiene pagos.

## Pagos

| Regla | Detalle |
|---|---|
| Monto | `0 < amount ≤ saldo de la cuenta`. `amount` es la parte del saldo que el pago cancela. |
| Efectivo | `tendered = amount + rounding_adjustment + tip + change`, con `change ≥ 0`. Si el cliente deja el cambio, el cajero lo marca y pasa a `tip`. |
| Otros medios | Sin `tendered` ni `change`. En datáfono, `amount + tip` debe ser igual al total aprobado. |
| Redondeo del efectivo | Solo en el pago en efectivo **que deja el saldo en 0**. Se cobra el saldo redondeado al múltiplo `m = cash_rounding` ($100) más cercano; la mitad, a favor del cliente — parámetro `cash_rounding_mode`: `cobrado = m × ⌊(2 × saldo + m − 1) / (2m)⌋`. `rounding_adjustment = cobrado − amount`. El evento trae la regla (`rounding`: múltiplo y modo) y el reductor exige que el ajuste sea exactamente el que da esa regla. |
| Saldo de hasta medio múltiplo | Saldo de $30 (o de $50) tras pagar con tarjeta: se cobra $0 y el ajuste es −30 (o −50). |
| Sin turno | `PaymentRecorded` se rechaza si la caja no tiene turno abierto. |
| Reembolsos | Por el mismo medio del pago. Cada reembolso separa `sale_amount` y `tip_amount`. Topes: `Σ sale_amount ≤ amount` y `Σ tip_amount ≤ tip`; en efectivo, además, el total no puede pasar de lo cobrado (`amount + rounding_adjustment + tip`). El de venta exige nota crédito si ya hubo documento DIAN; el de propina resta del fondo el día del reembolso. Para devolver toda la venta de un pago en efectivo con ajuste, se anula el pago (así el ajuste también se revierte); un pago con reembolsos ya no se anula. |

Ejemplos de efectivo:

| Saldo | Cobrado | Ajuste | El cliente da | Cambio |
|---|---|---|---|---|
| $36.810 | $36.800 | −10 | $40.000 | $3.200 |
| $36.850 | $36.800 | −50 | $40.000 | $3.200 |
| $36.851 | $36.900 | +49 | $40.000 | $3.100 |
| $36.860 | $36.900 | +40 | $50.000 | $13.100 |
| $36.800 | $36.800 | 0 | $36.800 | $0 |

El documento DIAN dice el **total exacto de la venta**; la suma de los `rounding_adjustment` de los pagos de ese pedido o cuenta va como redondeo del valor a pagar (`PayableRoundingAmount` en UBL). Ejemplo: total 100.000 pagado con 63.190 en tarjeta y 36.810 en efectivo (se cobran 36.800) → documento por 100.000 con redondeo −10 **(validar)**.

## Caja

```
esperado_efectivo = base
                  + Σ efectivo (amount + rounding_adjustment + tip)
                  − Σ reversas y reembolsos en efectivo del turno
                  + cash_in − cash_out − tip_payout − retiros_parciales

esperado_otro_medio = Σ (amount + tip) − Σ anulaciones y reembolsos de ese medio
diferencia          = contado − esperado     (por medio, con signo)
```

- **Retiro parcial** (`CashMovementRecorded` con `type: withdrawal`): dinero que sale del cajón a la caja fuerte durante el turno; resta de lo esperado como una salida, pero se lista aparte en el cierre y en el Z.
- **Movimiento anulado** (`CashMovementVoided`, con motivo): el movimiento original **nunca se borra**; deja de contar en lo esperado una sola vez y queda tachado en la lista. «Anular y registrar el correcto» es una anulación más un movimiento nuevo. Solo se anula un movimiento del turno abierto de esa caja (`movement_not_found`, `movement_already_voided`); un id de movimiento repetido se rechaza (`movement_already_exists`). Una anulación después de contar hace viejo el conteo (`stale_cash_count`) y, mientras no la confirme el hub, el conteo espera.
- **Cajón abierto sin venta** (`CashDrawerOpened`, con motivo y permiso `open_drawer_no_sale`): no mueve dinero; queda listado en el cierre y en el Z. Anular un pago en efectivo también abre el cajón.
- **Anulación de pago sin su pago** (en el turno no está el `PaymentRecorded` que anula, por ejemplo en una historia incompleta): **no resta nada**, pero no se calla: va en `orphanVoids`, la caja lo avisa, el cierre exige justificación (también el hub, `missing_justification`) y el Z lo imprime como advertencia.
- **Pagos en revisión o rechazados**: lo que el hub dejó en cuarentena o rechazó de los pagos, anulaciones y devoluciones del turno (`POST /api/register/status`) se avisa en el cierre con su monto y exige justificación en la app. El conteo no se guarda hasta leer ese estado para el turno. Lo que quedó **en cuarentena** también se ve en la cuenta de su pedido, **desde cualquier caja**: mientras no se registre o se descarte (ahí mismo o al cerrar, con motivo, con `close_register_shift` y en la caja dueña del turno; si esa caja fue retirada, cualquier otra puede descartarlo), esa cuenta no deja cobrar, anular, devolver, dividir ni dar o quitar descuentos, porque el mismo dinero podría quedar dos veces. Deshacer una división sí se puede. El pago se ve solo en una caja y con permiso de mover o resolver dinero; a los demás (supervisor, meseros, celulares) el hub les dice únicamente que la cuenta espera (`stopped`), sin datos del pago. El hub rechaza (`money_held`) los demás cobros, anulaciones y devoluciones, y así no entran aunque dos cajas lo hagan a la vez; lo mismo al juntar mesas, **mover productos** (de esa cuenta o hacia ella) o cancelar el pedido. La app lo pregunta al hub justo antes de guardar cada cobro, anulación o devolución (`POST /api/register/order-money`): si el hub no contesta, o ya tiene dinero de ese pedido que aún no llega al equipo, no guarda nada y lo dice. Antes de un descuento o de dividir pregunta igual cuando hay red; sin red se guardan como siempre, porque el hub los acepta después y no duplican dinero. **«Registrar»** pide confirmar que son dos pagos distintos (`same_payment`) si la cuenta ya tiene un pago vigente, llegado después, por la misma venta: lo mismo cobrado (`amount + rounding_adjustment` de cada uno) o la misma parte de la cuenta (`amount`), aunque cambie la propina. La pregunta dice el valor y la propina de los dos. Vale para lo apartado y para lo rechazado. Si la cuenta cambió y el pago ya no cabe como se hizo (`invalid_adjustment`, `rounding_mismatch`, `check_not_found`), se descarta y se registra como abono por ese monto, sin pedir el dinero otra vez. Si era efectivo de una caja retirada, ese dinero pasa al cajón de la caja que lo registra. Lo de un turno ya cerrado no bloquea, porque ya no se puede registrar: la cuenta solo lo avisa.

Ejemplo: base 200.000; venta en efectivo con saldo 36.810 (ajuste −10, propina 3.000); `tip_payout` 20.000 → esperado **219.800**.

En el cierre (tarea 1.8), cada medio que no es efectivo se compara con lo que dice su cierre (el del datáfono, lo que llegó a la app): `diferencia = reportado − esperado_otro_medio`. Lo esperado puede ser **negativo** (un turno con solo una devolución de un pago de otro día), y lo reportado también.

Un `PaymentVoided` o reembolso cae en el turno en que se registra, no en el del pago original. La reversa en efectivo de un pago anulado es lo que se cobró: `amount + rounding_adjustment + tip`.

### Movimientos no aplicados (tarea 1.7b)

Un pago, una anulación de pago o una devolución que el hub **guardó sin aplicar** (llegó de un equipo que no estaba al día a un pedido ya cerrado: lleva la marca `unapplied`, [SYNC.md](SYNC.md#rechazos-cuarentena-y-conflictos)) **no entra en ninguna sumatoria** de arriba: ni en `esperado_efectivo`, ni en `esperado_otro_medio`, ni en lo cobrado por medio, ni en el fondo de propinas. Va en un **renglón aparte**, «Movimientos no aplicados», con lo que habría movido la caja:

```
monto_no_aplicado = + (amount + rounding_adjustment + tip)   un pago
                    − (amount + rounding_adjustment + tip)   una anulación de pago (del pago anulado; sin el pago a mano, «monto no disponible»)
                    − (sale_amount + tip_amount)             una devolución
```

- El cierre de la caja **exige justificación** cuando el turno tiene alguno, con la misma regla que un descuadre grande (sin PIN de supervisor extra): el cajero explica qué pasó con ese dinero. El hub rechaza el cierre sin ella con `missing_justification`.
- El equipo de caja **no deja guardar el conteo** mientras tenga movimientos de dinero del turno (pagos, anulaciones, devoluciones, entradas y salidas) sin confirmar por el hub: «Esperando a que el PC de caja confirme N movimientos». Así lo esperado no cambia después de contar porque el hub no aplicó uno.
- **El cierre Z impreso no cambia** (decisión del dueño): no lleva el renglón.
- Un evento guardado **antes** de la marca (sin `unapplied`) sigue contando como antes; no se rejuzga, para que los cierres y Z ya guardados se reimpriman igual.
- Pruebas: `packages/core` (`shiftReconciliation` y `report()` con eventos marcados), `packages/sync` (el hub rechaza el cierre sin justificación), `apps/cloud/src/conflicts.test.ts` (la nube da lo mismo que el hub, con y sin la marca) y `apps/pos/src/floor/engine.unapplied.test.ts` (el equipo lo deja aparte y el cierre pide explicarlo).

## Fondo de propinas

- Todas las propinas del día, de todos los medios, van a un fondo común (decisión del dueño).
- Cada `tip_payout` indica de qué días del fondo sale (`days`, de 1 a 31) y a quién se pagó (texto libre). La caja muestra los días con propinas por pagar y empiezan todos elegidos; el cajero puede quitar días.
- El fondo lleva **saldo acumulado** entre días:

```
saldo_fondo = saldo_anterior + propinas − pagadas
propinas    = Σ tip de los pagos − Σ tip de pagos anulados − Σ tip_amount de reembolsos
pagadas     = Σ tip_payout − Σ tip_payout anulados (CashMovementVoided)
```

  `saldo_anterior` es el saldo de todos los días antes del período (la nube lo calcula en Postgres; el hub con sus eventos). Lo no aplicado (`unapplied`) no cuenta. Es exactamente lo que movieron los informes de esos días, uno por uno: una anulación cuenta el día de la anulación aunque su pago o su pago de propinas sea de otro día (en una caja real nunca es posterior, pero la prueba de propiedades mezcla los días). El informe que suma días por partes (1.11c-3) no guarda el saldo: el hub y el panel se lo pasan al final.
- **El pago de propinas se controla contra el fondo y contra sus días**: un `tip_payout` mayor que el saldo del fondo en ese momento se rechaza (`tip_pool_exceeded`); mayor que lo que tienen pendiente los días que nombra, también (`tip_days_exceeded`). Igual a cualquiera de los dos, se acepta.
- La propina de un pago anulado sale del fondo del día de la anulación; un pago de propinas anulado vuelve al fondo el día de la anulación (en el informe de ese día, `pagadas` puede quedar negativo: se muestra como «Pagos anulados +$X»).

### Lo pendiente de cada día (cierre de pendientes de la Fase 1)

Además del saldo, el hub lleva **cuánto falta pagar de las propinas de cada día** (`tipDays` en `@pos/core`). Se recorre la historia en el orden del hub (`sequence`), sin lo no aplicado:

```
pendiente[día del pago]   += tip                     un pago
pendiente[día del pago]   −= tip                     una anulación de ese pago
pendiente[día del pago]   −= tip_amount              una devolución (sin el pago a mano: su propio día)
pago de propinas de X:    se toma de los días que nombra, del más viejo al más nuevo, hasta lo
                          pendiente de cada uno (lo que sea > 0); lo que sobre (pagos de antes de
                          esta regla, que nombraban «hoy»), de los días más viejos con pendiente
                          hasta el día del pago; y lo que aún sobre, en negativo el día del pago
pago de propinas anulado: devuelve a cada día lo que le había tomado
```

- **`Σ pendiente de todos los días = saldo_fondo`** siempre (prueba de propiedades en `packages/core/src/reports/tip-days.test.ts`, con anulaciones y devoluciones de otros días y pagos que nombran días sin propinas). El reparto por días no cambia ningún total ni informe: solo dice de qué días son las propinas que faltan.
- Ejemplo: propinas de $5.000 el lunes y $9.000 el martes (fondo $14.000). El miércoles, pagar $6.000 nombrando solo el lunes se rechaza (`tip_days_exceeded`: el lunes tiene $5.000), aunque el fondo alcance. Pagar $11.000 nombrando lunes y martes se acepta → lunes 0, martes 3.000, fondo 3.000.
- **Devolución de una propina ya repartida** (decisión, **(validar con contador)**): se permite, porque el dinero es del cliente. El día de ese pago queda en negativo y el fondo puede quedar en negativo; mientras el fondo no sea positivo no se puede pagar más propina (el control contra el saldo). La app lo avisa antes de devolver: «Esa propina ya se repartió: el fondo de propinas quedará en −$X…», y en «Pago de propinas»: «El fondo quedó en negativo…». Quién repone ese dinero (el restaurante o los meseros) es una regla del local, no del sistema.
- **PC de caja instalado desde la nube** (ADR-018): baja los eventos desde ayer (`history_from`) y, además, lo pendiente de cada día anterior (`GET /v1/hubs/tip-pool?before=<history_from>`: la nube aplica el mismo `tipDays` a sus eventos de antes, con el mismo alcance que la bajada). El hub lo guarda tal cual en `tip_pool_carried` (migración 0010, nunca se edita) y suma encima solo sus eventos desde `history_from`: el fondo y sus días quedan iguales a los del PC viejo (prueba `apps/hub/src/setup/setup.rebuild.test.ts`). `saldo_anterior` de un informe que empieza antes de `history_from` lo da la nube (`tip_pool_opening` del resumen); desde `history_from`, el hub: `Σ tip_pool_carried + lo movido desde history_from hasta el día anterior`. La nube y el hub dan lo mismo (prueba de propiedades `apps/cloud/src/tip-days.properties.test.ts`).
- **Anular un pago cuya propina ya se repartió** sigue la misma regla que la devolución: se permite y el panel de anular avisa antes que el fondo quedará en negativo **(validar con contador)**.
- **Rescatar un pago retenido al cierre**: el evento nuevo es del día operativo y del turno en que se rescata, no del día en que llegó el retenido; su propina queda pendiente en ese día **(validar con contador)**. Su id sale del id del retenido, así que un rescate cortado a mitad no cobra dos veces.
- **Alcance en la nube**: lo pendiente que baja al instalar (`GET /v1/hubs/tip-pool`) cuenta solo los eventos que el PC activo respalda (alcance `live`); el saldo anterior de los resúmenes para el hub (`tip_pool_opening`) usa los mismos eventos que el resumen (alcance `all`, también lo que subió un PC revocado). Solo difieren si un PC revocado subió propinas o pagos de propinas que el activo nunca confirmó: entonces un informe que empieza antes de la instalación y uno que empieza después no cuadran por esa diferencia (pendiente: decidir con el contador si esos eventos cuentan).
- Un PC instalado desde la nube **antes** de la migración 0010 no tiene la marca `hub_settings.tip_pool_carried`: cuenta todos los eventos que tiene, como antes. Un informe que empieza antes de la instalación en un PC con lo llevado y una nube que no dice el saldo anterior (un Worker viejo) no se une: sale como «faltan los días de antes».

## Día operativo e informes

- Un pedido pertenece al día operativo de su **primer cierre**. Si se reabre otro día, las diferencias van al día de la reapertura; el cierre Z de un día ya cerrado no cambia.
- Cada pago pertenece al turno y al día en que se registró.
- Identidades que siempre deben cumplirse (prueba de propiedades sobre servicios simulados):
  - `bruto − descuentos − anulaciones = neto`;
  - `Σ neto de líneas de los pedidos cerrados en el día = Σ amount (menos reembolsos de venta) de los pagos de esos mismos pedidos`, sin importar en qué día o turno se registró cada pago. La caja, en cambio, cuadra por turno de registro, y los abonos de mesas aún abiertas se muestran aparte como saldos abiertos;
  - `Σ cobrado = Σ amount + Σ rounding_adjustment` (el ajuste es un renglón propio del cierre Z);
  - ventas por medio de pago = ventas por mesero (a quien agregó cada ítem, también tras mover o unir) = resumen = documentos DIAN.

## Precio copiado

- El celular copia en `ItemAdded` el precio, los extras y el impuesto vigentes en su catálogo, con la `catalog_version` y el `price_channel_id` (happy hour, brunch).
- El hub compara esos valores con el **historial del catálogo** en esa versión (`apps/hub/src/prices.ts`) y, cuando existan las franjas horarias, con su propia hora. Cualquier diferencia → el ítem **se acepta** con conflicto `price_mismatch` para la caja: ya se pidió, quizá sin conexión, y no se pierde. La tarifa siempre se valida contra `taxes`. Una versión de catálogo que el hub no tiene también es `price_mismatch`.
- **Un producto con variantes exige `variant_id`**, y `unit_price` es el `price` de esa variante. `products.price` de un producto con variantes (el de la más barata) solo sirve para mostrar. Ejemplo: Ramón Bilbao Crianza sin variante sería una botella de $129.900 cobrada a $30.900. La pantalla obliga a elegir, y el hub marca `price_mismatch` un ítem sin variante, con una variante de otro producto o con el precio de otra variante (pruebas en `apps/hub/src/prices.test.ts`).
- **Cada cambio del catálogo deja su `CatalogChanged`** en el historial: el editor y el seed escriben por el mismo camino (`apps/hub/src/access/records.ts`).
- Lo que se revisa: el producto activo; la variante obligatoria si tiene, y de ese producto; el precio de la variante o del producto; el impuesto activo con su tipo y tarifa; cada opción activa, una sola vez, de un grupo activo enlazado al producto, con su precio extra. Un `price_channel_id` todavía no es válido (los precios por canal llegan después).
- El historial es parte del esquema de la migración 1 (`history_since`, agregado cuando se creó el historial): para una versión anterior solo se conoce el estado de cada registro en ese momento, y se compara contra él.
- **Con la carta en la nube (tarea 1.11b):** cada registro que baja de la nube deja su fila en el historial del hub con la versión que toma ahí, así que un precio nuevo se revisa desde la versión en que llegó. Un PC nuevo instalado desde la nube empieza con la numeración de la nube (`history_since` = su contador + 1): un equipo que traiga en su cola un pedido con la `catalog_version` del PC viejo podría marcarse `price_mismatch` sin motivo, o pasar sin revisión si su precio coincide con el de hoy. Ese caso no llega a pasar: los equipos del PC viejo no pueden entregar su cola al nuevo (su token es del PC viejo y sus sesiones van a cuarentena). No se cambia (cierre de pendientes de la Fase 1).
- **Pendiente:** `ItemModifiedAfterSend` también trae precios extra y no se revisa todavía (llega con la toma de pedido de la 1.3). Un evento guarda un solo conflicto: si ya tenía otro (p. ej. `order_closed`), el de precio no se anota.

## Datáfonos

- Conciliación: `Σ (amount + tip)` de los pagos contra el `total` aprobado de la transacción.
- **Cierre de la tarjeta en la caja** (cierre de pendientes de la Fase 1):
  - Con datáfonos de **varios proveedores**, el cierre pide un campo por proveedor; la tarjeta es la suma y el desglose (`others[].providers`) va en el conteo, siempre sumando lo reportado.
  - **Bold cierra por día calendario** (su app da el total del día): `este_turno = cierre_del_día − Σ lo reportado de Bold por los turnos anteriores del mismo día`, de cualquier caja. Solo se restan los cierres de la **misma fecha calendario** (un turno que pasa la medianoche empieza otro día de Bold, aunque el día operativo siga). Sin datáfonos configurados se toma igual que Bold.
  - **Redeban, Credibanco y «otro» cierran por lote**: lo que se escribe ya es del turno; no se resta nada.
  - Si los turnos anteriores de hoy reportaron tarjeta, el campo es obligatorio aunque este turno no tenga cobros con tarjeta (vacío restaría los anteriores de $0).
  - Un cierre anterior sin desglose por proveedor no se puede atribuir: con varios proveedores no se resta.
  - Lo que se escribe con coma decimal («125.000,00») se lee hasta la coma.
  - **(validar)** con el dueño y con cada proveedor: el supuesto de día calendario de Bold y de lote de los demás. Con dos cajas cerrando Bold a la vez, la resta supone que cada cierre anterior ya incluía lo de las otras cajas.
- El importador lee montos como texto con el **formato numérico configurado por proveedor** (separador de miles y decimal) y los convierte a enteros sin `parseFloat`; rechaza fracciones de peso.

## Inventario: existencias, costo y margen

Diseño: [ADR-022](DECISIONES.md#adr-022--inventario-vive-en-la-nube-y-se-descuenta-de-los-eventos-del-pedido). Lo implementa `packages/core/src/inventory` y corre en la nube y en el panel. Es una **valoración**, no dinero que se cobra: por eso admite centésimas de peso. **(validar)** con el contador el promedio ponderado.

### Unidades

- **Cantidades** en **milésimas enteras** de la unidad base (`g`, `ml` o `unidad`): 1 g = 1.000, 1 kg = 1.000.000.
- **Unidad de compra**: su `factor` es cuántas milésimas de la unidad base trae. Kilo = 1.000.000; libra = 500.000; botella de 750 ml = 750.000. La libra es la comercial de Colombia, de 500 g **(por confirmar con el dueño)**.
- **De unidad de compra a milésimas:** `cantidad = redondeo±(lo escrito en milésimas × factor / 1.000)`. Solo se redondea si el factor no es múltiplo de mil.
- **Valor de las existencias** en **centésimas de peso** enteras.
- **Costo de un insumo**: fracción exacta de centésimas por milésima (`n / d`, enteros). Quien digita escribe pesos por unidad de compra: `costo = pesos × 100 / factor`. Ejemplo: $4.000 el kilo → 400.000 / 1.000.000 = 0,4.
- **Límites**, para que ningún dato aceptado impida leer el inventario. Lo que se salga se rechaza y no se guarda nada:
  - existencia: hasta ±10¹² milésimas (mil toneladas); valor: hasta ±10¹⁵ centésimas;
  - costo de un insumo: hasta $100.000.000 por gramo, mililitro o unidad;
  - una receta: hasta diez toneladas por porción, sumando sus sub-recetas, y diez sub-recetas una dentro de otra.
  - Si aun así un plato pasa de $10.000.000.000, se dice **«Demasiado grande: revisa las cantidades»** y no se muestra costo ni margen; los demás se siguen viendo.

### Cómo se lee lo que se escribe

Una sola regla, la misma de los pesos: **el punto separa miles y la coma separa decimales** (hasta tres).

| Se escribe | Se lee |
|---|---|
| `1.200` | mil doscientos |
| `1,5` | uno y medio |
| `0.5`, `1.25` | medio; uno y cuarto: ese punto no puede separar miles |
| `1.250` en gramos, mililitros o unidades, y en pesos | mil doscientos cincuenta |
| `1.250` en unidades de compra (kilos, botellas…) | **se pregunta**: «¿1.250 kilos o 1,25 kilos?», con dos botones; sin escoger no se guarda |

Se pregunta solo en unidades de compra porque ahí casi siempre se quiere decir 1,25 y el error sería de mil veces.

**En una receta, el insumo y su cantidad se escriben juntos** («harina 250»). La cantidad queda en la unidad del insumo:

| Se escribe | Se lee |
|---|---|
| `harina 250`, `harina 250 g`, `harina 0,25 kg` | 250 gramos. Unidades: g, gr, gramos · kg, kilos · ml, mililitros · l, lt, litros · u, unidades |
| `harina 1000`, si existen «Harina» y «Harina 000» | 1.000 gramos de **Harina**: el nombre exacto gana |
| `vino 750`, si existen «Vino» y «Vino 750 ml» | **se pregunta** cuál de los dos |
| `harina 1.250`, si se compra por libra | **se pregunta**: «¿1.250 gramos o 1,25 libras?» (1,25 libras son 625 gramos) |
| `harina 1.250`, si se compra por kilo | 1.250 gramos, sin preguntar: 1,25 kilos es la misma cantidad. La lista muestra las dos |
| `harina 1.250 kg` | **se pregunta**: «¿1,25 kilos o 1.250 kilos?» |
| `harina 1 litro` | no se agrega: «Harina se mide en gramos: escribe «harina 250».» |

Mientras hay una pregunta, Enter no agrega nada: hay que tocar una de las opciones.

**Una cantidad vale para la unidad con que se escribió.** Si mientras tanto cambia la unidad del insumo o cómo se compra, 2 kilos no pasan a ser 2 bultos: lo escrito se borra, se dice qué cambió y hay que escribirlo de nuevo. El costo del primer conteo, que es opcional, puede quedar vacío. En una receta, la nube también lo comprueba línea por línea.

### Existencia, valor y promedio

Cada insumo en cada bodega tiene `(q, v, p)`: existencia, valor y promedio. `p` puede ser **desconocido** mientras nadie haya dicho el costo. Siempre se cumple:

```
v = redondeo±(q × p)        redondeo± : a la mitad, alejándose de cero (igual con signo − que con +)
v = 0                       si p es desconocido
```

`q` y `v` pueden ser negativos: se vendió más de lo que Faro creía que había. El modo de redondeo es fijo: `rounding_mode` es para impuestos y porcentajes.

| Movimiento | Existencia | Promedio | Valor |
|---|---|---|---|
| **Primer conteo** (`Q ≥ 0`, costo `c`) | `Q` | `c` | `redondeo±(Q × c)` |
| **Entrada** `Q > 0` que costó `C`, con `q > 0` y `p` conocido | `q + Q` | `(v + C) / (q + Q)` | `v + C` |
| **Entrada** `Q > 0` que costó `C`, con `q ≤ 0` o `p` desconocido | `q + Q` | `C / Q` | `redondeo±((q + Q) × C / Q)` |
| **Salida o ajuste** de `±Q` | `q ± Q` | no cambia | `redondeo±((q ± Q) × p)` |
| **Conteo** de `Q ≥ 0` | `Q` | no cambia | `redondeo±(Q × p)` |
| **Corrección del costo** a `c` | no cambia | `c` | `redondeo±(q × c)` |

- **El valor de un movimiento es la diferencia** entre el valor de después y el de antes. Así la suma de los movimientos siempre es igual al valor de la bodega, sin centésimas perdidas, y al llegar a cero el valor es cero.
- **Entrada con existencias en negativo**: lo que faltaba se había descontado a un costo viejo y se revalora al nuevo. Por eso el valor del movimiento puede ser distinto de lo que costó la compra; el movimiento guarda los dos.
- **Un movimiento que llega tarde** usa el promedio del momento en que se registra. No recalcula lo anterior.
- **Primer conteo**: una sola vez por insumo y bodega, y solo si antes nadie registró otro movimiento a mano. Con `Q = 0` sirve para dejar solo el costo. Lo que ya habían gastado las ventas no estorba: queda en `Q`, que es lo que hay en ese momento, y el movimiento guarda la diferencia.
- **Conteo** («Contar lo que hay»): la persona escribe `Q` y la nube calcula `Q − q` con la existencia de ese momento, en la misma transacción. Si `q` ya no es la que mostraba la pantalla, no guarda nada: devuelve la nueva para que la persona la vea primero. Contar lo mismo que hay también queda registrado, con diferencia 0. **Antes de comparar se descuentan los pedidos que la nube ya recibió y tiene pendientes**, también con el primer conteo: si no, se restarían después de lo contado. Si alguno no se puede descontar, no guarda y dice cuántos faltan. Uno que ya falló **5 veces** no lo impide: se dice antes de guardar y, si se descuenta después, se resta de lo contado ([ADR-022](DECISIONES.md#lo-que-se-precisó-al-construir-la-23)). Los que tienen hora de antes de activar no cuentan. **Las ventas que la caja todavía no ha subido se restan cuando lleguen**, aunque ya no estuvieran al contar.

**Costo de un insumo en la sede** (el que usan las recetas), con varias bodegas:

```
costo_sede = Σ (qᵢ × pᵢ) / Σ qᵢ      solo las bodegas con qᵢ > 0 y pᵢ conocido
           = el último costo registrado   si ninguna tiene existencia
           = desconocido              si nadie ha dicho el costo
```

El **último costo registrado** es el promedio de la bodega donde se escribió un costo más recientemente: con el primer conteo, una corrección del costo o una compra. Una salida, un ajuste o un conteo no cuentan, aunque sean posteriores: no dicen nada del costo.

**Existencia mínima:** avisa si es mayor que 0 y lo que hay en la sede es menor. Con 0 no hay mínimo. **Lo que hay en la sede suma solo las bodegas que alguien contó:** lo vendido desde una bodega sin contar se muestra aparte, y no se resta de lo que otra tiene. Que un insumo esté **en negativo** se avisa aparte, tenga o no mínimo.

Casos de prueba:

| # | Antes | Movimiento | Después |
|---|---|---|---|
| E1 | nada | inicial 5 kg a $4.000/kg | 5 kg · $20.000 · $4.000/kg |
| E2 | E1 | entrada 10 kg por $46.000 | 15 kg · $66.000 · **$4.400/kg** |
| E3 | E2 | salida 250 g | 14,75 kg · $64.900 (movimiento −$1.100) · $4.400/kg |
| E4 | 300 g a $4.400/kg ($1.320) | salida 500 g | −200 g · −$880 · $4.400/kg |
| E5 | E4 | entrada 1 kg por $4.800 | 800 g · $3.840 · **$4.800/kg** (movimiento +$4.720: $4.800 menos $80 de revalorar 200 g) |
| E6 | 0 g, último promedio $4.400/kg | entrada 1 kg por $5.000 | 1 kg · $5.000 · **$5.000/kg** |
| E7 | nada | inicial 3 unidades de compra a $5.000 (un factor no redondo: 453.592) | 1.360,776 g · $15.000 exactos |
| E8 | 1 g de sal a $2.000/kg (200 centésimas) | mil salidas de 0,001 g | 0 g · $0; los mil movimientos suman −200 centésimas exactas |
| E9 | 2 kg con costo desconocido ($0) | corrección a $3.000/kg | 2 kg · $6.000 · $3.000/kg |
| E10 | bodega A 1 kg a $4.000, bodega B 3 kg a $5.000 | — | costo de la sede $4.750/kg |
| E11 | bodega A en cero, con costo de $6.000/kg escrito de último; bodega B en cero, movida después | — | costo de la sede $6.000/kg |
| E12 | −250 g con costo desconocido (se vendió antes de decir cuánto había) | inicial 5 kg a $4.000/kg | 5 kg · $20.000 · $4.000/kg (movimiento +5,25 kg y +$20.000) |
| E13 | 10 kg a $4.400/kg ($44.000) | conteo de 7 kg | 7 kg · $30.800 · $4.400/kg (movimiento −3 kg y −$13.200) |

### Costo de un plato

Una receta rinde `R` (en milésimas: de **porciones** si es de un producto, una variante o una opción; de su unidad si es una sub-receta). Cada línea lleva una cantidad `x` ya limpia y una **merma** `m` en puntos básicos (la parte de lo comprado que se bota):

```
bruto_línea   = x × 10000 / (10000 − m)
costo_línea   = bruto_línea × costo(insumo o sub-receta)
costo_tanda   = Σ costo_línea
costo de una sub-receta (por milésima) = costo_tanda / R
costo_plato   = redondeo±(costo_tanda × 1000 / R / 100)      (pesos: el único redondeo)
```

- Todo va en fracciones exactas de punta a punta, también a través de las sub-recetas. **Se redondea una sola vez**, en el plato.
- La merma es **sobre lo comprado**: con 20 % de merma, 100 g limpios gastan 125 g. **(validar)** con el dueño.
- El costo que se muestra por línea sale del costo del plato por **mayor residuo**, así que las líneas siempre suman el total.
- Una **opción** puede llevar cantidades negativas («Sin queso»): su costo es lo que suma o resta al plato.
- **Nunca se muestra un costo parcial.** Si a una línea le falta la cantidad o el costo, no hay total ni margen y la pantalla dice qué falta: «Falta la cantidad de Queso», «Falta el costo de Sal». Las líneas completas sí muestran el suyo.
- La variante con receta propia usa la suya; sin ella, la del producto.

### Margen

El precio de la carta **incluye el impuesto** ([desglose](#desglose-fiscal-documento-dian-cierre-z)); el margen se saca del precio **sin** impuesto, con la tarifa `t` del producto. Es lo que queda después de los insumos, sin descontar arriendo ni sueldos:

```
precio_neto       = precio × 10000 / (10000 + t)                       (fracción exacta)
precio_neto_pesos = redondeo(precio_neto)                              (con `rounding_mode`)
margen            = precio_neto_pesos − costo_plato                    (puede ser negativo)
porcentaje_costo  = redondeo±(costo exacto × 1000 / precio_neto)       (décimas de por ciento, como se muestra)
```

- El porcentaje se redondea **una sola vez**, del costo exacto a la décima que se ve: 14,9454 % es 14,9 %, no 15,0 %.
- Con precio $0 no hay porcentaje. El margen no resta propina, descuentos ni comisión de datáfono.
- **Sin impuesto conocido no hay margen.** Si el impuesto del producto no aparece, el margen es desconocido; no se supone 0 %.
- **Una opción que se cobra** tiene su propio margen: su precio sin impuesto menos lo que cambia el costo. Usa la tarifa de los productos que la ofrecen, si todos tienen la misma; si no, es desconocido. Una opción sin precio no tiene margen.
- **El margen del plato no incluye opciones.** Vender el plato con una opción deja la suma de los dos, **menos cuando la opción quita más de un insumo de lo que lleva el plato**: el consumo se corta en cero ([C6](#consumo-devolución-y-merma-de-un-pedido)), así que el costo real es mayor que esa suma. Con la pizza y «Sin nada de queso» (−200 g), la suma resta 200 g y la venta solo ahorra los 133,333 g que llevaba. El costo de lo vendido (2.6) sale del libro, nunca de esta suma.
- Una variante usa su precio y la tarifa de su producto.

Casos de prueba (harina $4.400/kg, queso $28.000/kg, tomate $3.000/kg, aceite $20.000/L, sal $2.000/kg):

| # | Receta | Resultado |
|---|---|---|
| R1 | Salsa: 2.500 g de tomate + 100 ml de aceite, rinde 2.000 g | tanda $9.500 · $4,75 el gramo |
| R2 | Pizza: 250 g de harina, 120 g de queso con 10 % de merma, 80 g de salsa | líneas $1.100 + $3.733 + $380 = **$5.213** (exacto 5.213,33) |
| R3 | R2 a $40.900 con INC 8 % | neto $37.870 · margen **$32.657** · costo **13,8 %** |
| R4 | 0,2 g de sal | $0 (exacto 0,40) |
| R5 | Tres insumos de 0,2 g con el costo de la sal | **$1** (1,20): se redondea el plato, no cada línea |
| R6 | Opción «Sin queso»: −120 g con 10 % de merma | −$3.733 |
| R7 | R2 rinde 4 porciones | $1.303 por porción (exacto 1.303,33) |
| R8 | 100 g de un insumo con 20 % de merma a $10.000/kg | 125 g · $1.250 |
| R9 | R2 a $5.000 con INC 8 % | neto $4.630 · margen **−$583** · costo 112,6 % |
| R10 | Un insumo sin costo | costo desconocido, falta ese insumo |
| R11 | Merma del insumo y de la sub-receta a la vez ($10.000/kg, 20 % y 20 %, 80 g) | 80 → 100 → 125 g · **$1.250** |
| R12 | $13 con impuesto del 4 % (neto exacto 12,50) | neto $13 con `half_up`, $12 con `half_even` |
| R13 | Opción de $2.160 con INC 8 % que suma $400 en insumos | neto $2.000 · margen $1.600 |

### Consumo, devolución y merma de un pedido

Qué evento mueve existencias y cuál no está en la [tabla de MODELO_DATOS.md](MODELO_DATOS.md#qué-hace-cada-evento-con-las-existencias). Lo implementa `packages/core/src/inventory/consumption.ts`; el cuándo y el cómo se registra, el [ADR-022](DECISIONES.md#lo-que-se-precisó-al-construir-la-23).

**Lo que gasta una unidad** del plato, por insumo, en fracción exacta de milésimas y con las recetas vigentes a la hora del envío:

```
receta del plato  = la de la variante, si tiene; si no, la del producto; si no, ninguna
gasto(receta)     = Σ línea: bruto_línea × 1000 / R                   (bruto_línea y R, como en el costo de un plato)
                    una sub-receta se abre en sus insumos: bruto_línea × gasto de cada uno por milésima
gasto_unidad      = max(0, gasto(receta del plato) + Σ gasto(receta de cada opción))      por insumo
```

- **Primero se suma todo y después se corta en cero.** «Sin queso» y «Extra queso» juntos dejan solo el extra. Si las opciones quitan más de lo que lleva el plato, ese insumo queda en cero: nunca devuelve existencias.
- Una opción elegida dos veces cuenta dos veces.
- Un plato sin receta gasta solo lo que suman sus opciones. Sin nada que gastar no hay movimiento.

**Al enviar** una línea de `u` unidades:

```
usado = redondeo±(gasto_unidad × u)        una sola vez por línea e insumo; milésimas enteras
movimiento: consumo de −usado
```

**Lo que se cobra sin haberse enviado** se descuenta al cerrar la cuenta (`OrderClosed`), con la misma cuenta: la receta de esa hora y la bodega de la estación de su categoría (sin ella, la primera estación, como al enviar). Una sola vez: si la cuenta se reabre y la línea se envía o se vuelve a cobrar, no se descuenta de nuevo. Decisión del dueño (22-dic-2026).

Desde ahí la línea recuerda lo que **de verdad se descontó** (`usado`), y todo lo que sigue sale de ese número, no de la receta de hoy.

**Al anular** `k` de las `u` unidades que le quedan:

```
queda  = redondeo±(usado × (u − k) / u)
sale   = usado − queda                     anular todo saca exactamente todo lo usado
```

- **No se preparó:** devolución de `+sale`.
- **Se preparó:** merma de `−sale` y, con ella, un consumo de `+sale`. Las existencias no cambian, porque ya se habían descontado al enviar. El par pasa esa cantidad de «consumo» a «merma», así que la suma de cada tipo es lo que de verdad se vendió, se devolvió y se botó.

**Al cancelar el pedido** se hace lo mismo con cada línea que quede viva, completa. El evento no dice si se preparó, así que decide el estado en cocina, igual que el valor inicial del interruptor al anular: **listo o servido es merma; lo demás es devolución**. Decisión del dueño (22-dic-2026).

**Al cambiar las opciones** después de enviar, por insumo:

```
nuevo      = redondeo±(gasto_unidad con las opciones nuevas × u)     con las recetas de la hora del envío
diferencia = nuevo − usado          0 si el gasto por unidad de ese insumo no cambió
             > 0: consumo de −diferencia
             < 0: devolución de +|diferencia|, o merma si cocina ya lo había marcado listo o servido
```

Es la misma regla de la cancelación (decisión del dueño, 22-dic-2026). La merma es el mismo par de la anulación: consumo de `+|diferencia|` y merma de `−|diferencia|`, así que las existencias no cambian. Lo que se agrega siempre es consumo. Si cocina lo devolvió a la fila, ya no está listo: vuelve.

**Si la cuenta se reabre** y se corrige una línea que se cobró sin enviar, solo se mueve la diferencia: cambiar la cantidad de `u` a `u'` usa la fórmula de arriba con `u'`, y quitarla del pedido devuelve todo lo usado. Antes de cobrarla o enviarla, cambiarla o quitarla no mueve nada.

**Cada movimiento dice cuántas unidades movió**, no cuántas tiene la línea: de `u` a `u'`, `|u' − u|`; al anular, `k`; al cambiar opciones, las que cuentan.

**Las unidades cobradas antes de la última activación no cuentan**, y una línea las lleva aparte:

```
cuentan = vivas − ya descontadas en un período anterior − cobradas antes sin descontar
```

- **Las que ya se descontaron** en un período anterior no se vuelven a tomar nunca, ni vuelven a la bodega. Se sabe porque el libro tiene su consumo, y se cuentan **unidad por unidad**: cada evento descontó las que dice su movimiento, y al dividir la línea cada parte se queda con las suyas.
- **Las que nunca se descontaron** no salen al volver a cobrar, pero sí si se envían después de activar: ahí la cocina las hace (C25). Si no se envían después, el panel dice que ese pedido no se descontó, aunque otras unidades de la misma línea sí se hubieran descontado. Las que se quitan sin enviarse no se avisan.
- **Solo salen las nuevas:** de 2 a 5, tres. Al quitar unidades se van primero las que cuentan.

**Al dividir una línea** no hay movimiento: lo usado se reparte entre las dos con la misma cuenta de la anulación (la nueva se lleva `sale`), y suman lo mismo que antes.

**Qué hora manda.** La del equipo corregida con el reloj del PC de caja (`hub_estimated_time`), si cae entre 12 horas antes y 1 minuto después de cuando la recibió la caja; si no, la de la caja (`received_at`). Es la misma regla del [día operativo](#día-operativo-e-informes). Nunca es posterior a la hora en que la nube guardó el evento. Esa hora escoge la receta y la bodega, y decide si el envío es posterior a la activación.

- **Si el reloj atrasado es el del PC de caja**, sus dos horas están mal y la nube no puede corregirlas: un pedido enviado sin internet antes de activar se ve exactamente igual. Por eso **nada con hora anterior a la activación se descuenta**, y lo que llegó después de activar con hora de antes **se cuenta y se dice en el panel** durante 7 días: «3 pedidos no se descontaron…», con qué revisar. No se adivina cuál de los dos casos fue: la salida es corregir el reloj y contar.
- **Si está adelantado**, la hora se recorta a cuando la nube lo guardó.

**A qué costo.** Todos son salidas o ajustes de la tabla de arriba: usan el promedio del momento en que **se registran**, también una devolución. Por eso devolver un plato no cambia el promedio, aunque su valor puede ser distinto del que tuvo al enviarse.

Casos de prueba. La pizza es la R2: 250 g de harina, 120 g de queso con 10 % de merma (133,333… g) y 80 g de salsa (100 g de tomate y 4 ml de aceite).

| # | Qué pasa | Movimientos |
|---|---|---|
| C1 | Se envía 1 pizza | consumo: harina −250 g, queso −133,333 g, tomate −100 g, aceite −4 ml |
| C2 | Se envían 3 en una línea | queso −**400 g**: se redondea la línea, no cada pizza (3 × 133,333 = 399,999) |
| C3 | La variante «Grande» tiene receta (400 g de harina) | solo harina −400 g; la del producto no suma |
| C4 | 1 pizza con «Extra queso» (+50 g) | queso −183,333 g; lo demás, como C1 |
| C5 | 1 pizza con «Sin queso» (−120 g, 10 % de merma) | sin movimiento de queso; lo demás, como C1 |
| C6 | 1 pizza con «Sin nada de queso» (−200 g) | igual que C5: queda en cero, no devuelve 66,667 g |
| C7 | 1 pizza con «Sin queso» y «Extra queso» | queso −50 g |
| C8 | Un plato sin receta con «Extra queso» | queso −50 g |
| C9 | De las 3 de C2 se anula 1 sin preparar, y luego las otras 2 | queso +133,333 g y después +266,667 g: suman los 400 g exactos |
| C10 | De las 3 de C2 se anula 1 ya preparada | queso: consumo +133,333 g y merma −133,333 g; las existencias no cambian |
| C11 | 2 pizzas enviadas pasan a «Sin queso» | queso: devolución de +266,667 g; lo demás no se mueve |
| C12 | 2 pizzas enviadas pasan a «Extra queso» | queso: consumo de −100 g (366,667 − 266,667) |
| C13 | Se envía 1 pizza, la receta pasa a 300 g de harina y se anula sin preparar | harina +250 g, lo que se descontó |
| C14 | De las 3 de C2 se separa 1 en otra línea y se anula esa sin preparar | nada al separar; queso +133,333 g al anular |
| C15 | Se cancela un pedido con una pizza lista y otra enviada | la lista, merma; la enviada, devolución |
| C16 | Hay 100 g de harina a $4.400/kg y se envía 1 pizza | −150 g · −$660 |
| C17 | La harina no tiene costo y se envía 1 pizza | −250 g · $0 · costo desconocido |
| C18 | Se envía 1 pizza con la harina a $4.400/kg, una entrada deja el promedio en $4.800/kg y se anula sin preparar | harina +250 g y +$1.200; al enviar fue −$1.100. El promedio sigue en $4.800/kg |
| C19 | Se envía, se activa el inventario y se anula | nada |
| C20 | La sal se gasta de a 0,0004 g por plato: se envían 1 y luego 3 | sin movimiento (0,4 milésimas) y −0,001 g (1,2 milésimas) |
| C21 | Se cobran 2 pizzas que nadie envió | al cerrar: consumo de harina −500 g, queso −266,667 g, tomate −200 g, aceite −8 ml |
| C22 | C21, se reabre y se envían, o se vuelve a cerrar | nada más, aunque la receta haya cambiado |
| C23 | C21, se reabre, pasan a 3 y luego a 1 | consumo de 1 pizza (`units` 1) y después devolución de 2 (`units` 2) |
| C24 | C21, se reabre y se quitan, se cancela el pedido, o se envían y se anulan sin preparar | todo vuelve. Enviadas y anuladas ya preparadas: merma |
| C25 | Se cobran antes de activar el inventario; después se reabre y se vuelve a cerrar | nada. Si se envían después de activar, se descuentan |
| C26 | A una pizza enviada le quitan el queso, según su estado en cocina | enviada, en preparación o devuelta a la fila: devolución de 133,333 g. Lista o servida: consumo +133,333 g y merma −133,333 g; las existencias no cambian. Anularla después no mueve ese queso otra vez. Con 1 pizza lista: quitarlo y volver a agregarlo da consumo −133,333 g y merma −133,333 g; si además se cancela, consumo 0 y merma −266,666 g |
| C27 | C21; se apaga y se prende el inventario; se reabre y se envían, se vuelven a cobrar, se quitan o se separan | nada: ya se habían descontado. Tampoco se avisa, aunque el evento que llega tarde no sea el que las descontó |
| C28 | Se cobran 2 antes de activar; después se reabre, pasan a 5 y se vuelve a cobrar | consumo de 3 (`units` 3), se hubieran descontado o no las 2 primeras. Si luego baja a 4, vuelve 1 de las nuevas |
| C29 | Se cobran 2 y ese cobro no ha llegado; se reabre, se separan y se envía una; se apaga y se prende; se envía la otra, y por fin llega el cobro | una se descontó antes y la otra después: 2 en total. El cobro no mueve ni avisa nada |
| C30 | C21; se reabre, pasan a 5 y se envían, pero eso llega después de apagar y prender | nada: tiene hora de antes. Faltan las 3 nuevas, y el panel lo dice |

Propiedades: la suma del libro es la existencia y su valor; enviar y anular todo sin preparar, en las partes que sea y aunque la línea se divida o cambie de opciones, deja las cantidades como estaban; anular lo preparado no cambia las existencias; el orden en que llegan los eventos no cambia las cantidades; cobrar, reabrir y volver a cobrar las veces que sea descuenta una sola vez, también si el inventario se apaga y se prende en medio.

**Para los reportes de inventario (2.6):**
- **Lo vendido antes de tener costo vale $0** (C17) y así se queda: escribir el costo después no lo recalcula. El reporte debe decir cuánto se vendió sin costo, no sumarlo como si fuera gratis.
- **Las cortesías salen como consumo**, sin distinguirse de una venta: el libro sabe el pedido, no el descuento. Separarlas exige cruzar con el pedido. **(preguntar al contador)**
- **El costo de una devolución es el promedio de hoy** (C18), que puede ser distinto del que salió al vender. **(preguntar al contador)**

## Casos de prueba de la tarea 0.5

Cada regla con caso normal, bordes y, donde aplique, prueba de propiedades (fast-check).

| Área | Casos |
|---|---|
| Redondeo | mitad hacia arriba; `a = 0`; denominador 1; valores máximos con `BigInt` |
| Mayor residuo | 100.000/3; 1 parte; total 0; más partes que pesos (2/3 → 1+1+0); pesos todos 0; desempate determinista. Propiedades: Σ partes = total, partes ≥ 0, cada parte a menos de 1 de lo exacto |
| Línea | 2 × 12.900; cantidad × (precio + extras); extra de $0; rechazo de cantidad 0, negativa, fraccionada o > 999 |
| Desglose fiscal | 40.900 → 3.787.037 + 302.963; 25.800; 16.000, 29.900, 200 (diferencia de 1 centésima); precio 0; exento; IVA 19 %; precio máximo. Propiedad: base + impuesto = neto × 100 |
| Descuentos | 15 % de 12.950 → 1.943; $5.000 al pedido → 3.801 + 1.199; varios sin cascada; cortesía 1 de 3; cortesía total + % al pedido sin negativos; descuento mayor que el neto → rechazo; pedido de $0; cambio de cantidad con descuento → exige retirarlo; dos descuentos de pedido que suman el 100 % con residuos empatados (12.900 + 12.950 + 12.950, 5 % y 95 %). Propiedad: Σ partes = descuento, ninguna línea < 0 |
| Propina | 100.000 → 9.259; 16.000 → 1.481; 2.500 → 231; con descuento → 4.483; tarifas mezcladas; reparto entre cuentas suma la total; con pago previo en `general` (5.556); división por monto libre; tasa 0 |
| División | partes iguales; 1 comensal; por ítems; por monto con `unassigned`; ítem compartido 1/3; varios compartidos; ítem agregado después; con pago previo; `SplitUndone` con pagos → rechazo. Propiedad: Σ cuentas = total |
| Efectivo | tabla de ejemplos de arriba (36.850 frente a 36.851); saldo de $30 y de $50 → $0; saldo múltiplo de 100; pago mixto con tarjeta; cambio que pasa a propina; identidad de `tendered` |
| Pagos | monto 0 o mayor que el saldo → rechazo; sin turno → rechazo; doble pago; anulación en otro turno; reembolso parcial, mayor que lo pagado y con ajuste negativo; reembolso partido en venta y propina; cierre solo con saldo 0; anulación de ítem que dejaría saldo negativo → rechazo; anulación parcial (1 de 3) |
| Caja y fondo | esperado con ajuste, propina, `tip_payout` y reversas (ejemplo 219.800); diferencia con signo; fondo con propinas que pasan de un día a otro |
| Informes | identidades de arriba sobre servicios simulados con reasignación, movimiento y unión de pedidos, abono antes del corte de día y cierre después, abono en una mesa aún abierta, y reapertura de otro día |
| Proyección | mismos eventos → mismo estado; `applyEvent` nunca lanza; los montos se leen del evento |
| Esquemas | negativos donde no corresponde, fracciones, enteros no seguros y montos sobre el límite → rechazo |
