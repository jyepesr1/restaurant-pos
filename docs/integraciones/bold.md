# Bold: datáfono Smart Pro integrado al POS

## 1. Estado y fecha de consulta

- **Fecha de consulta de todas las fuentes: 22-dic-2026.** Cada dato lleva entre corchetes la fuente y la fecha (`[INT 22-12]`); los enlaces están al [final](#10-enlaces).
- Producto: **API Integrations** (llaves «API datáfono»). Las páginas leídas no indican número de versión ni que esté en beta [INT 22-12]. El BRIEF (4.12) dice que está en beta: **hoy no se pudo confirmar**. Applink, otra integración, sí dice Beta [APP 22-12].
- Las páginas se leyeron con una herramienta que las resume. Antes de programar hay que comprobar contra la página y el sandbox los nombres exactos de los campos, sobre todo el cuerpo de `app-checkout`.

### En resumen

| Se necesita | ¿La documentación lo ofrece? |
|---|---|
| Mandar el monto al Smart Pro | Sí |
| Saber el resultado | Sí, por webhook; hay una consulta de respaldo |
| Cancelar un cobro enviado | **No** |
| Anular o devolver por API una venta del datáfono | **No documentado** |
| Listar las transacciones de un rango | **No documentado** |
| Idempotencia al crear el cobro | **No documentado** |
| Una llave de integrador para muchos comercios | **No documentado**; las llaves las saca cada comercio |

## 2. Requisitos previos

| Requisito | Fuente |
|---|---|
| Cuenta Bold habilitada | [INT 22-12] |
| Al menos un datáfono compatible vinculado a la cuenta | [INT 22-12] |
| Datáfono encendido, con la app abierta o en segundo plano | [INT 22-12] |
| Modelos: **Smart Pro** y **Smart** (Smart desde el sistema `D20_Bold_release_20250414`) | [INT 22-12] |
| La página de pruebas solo menciona SmartPro | [SBX 22-12] |
| Llave de identidad de «API datáfono»: panel.bold.co, «Integraciones». Las de pruebas y producción son distintas | [INT 22-12] |
| La página general de llaves dice entrar con la cuenta del comercio, ir a «Integraciones > Llaves de integración» y pulsar «Activar llaves» la primera vez. Aparecen la llave de identidad y la secreta, de pruebas y de producción | [LLV 22-12] |
| En la app de Bold: «Mi perfil > Preferencias de cobro > Conexiones API», activar API Integrations y **marcar cada datáfono**. El que no esté marcado no funciona con la API | [INT 22-12] |
| Para webhooks: «Integraciones > Webhooks» en el panel | [WH 22-12] |

- **¿De quién es la llave?** La de identidad identifica al negocio [LLV 22-12] y se obtiene entrando con la cuenta del comercio [LLV 22-12]. No encontré en la documentación un programa de integradores, OAuth ni una llave de plataforma. Para Faro (multirestaurante), la consecuencia es que **cada restaurante saca sus llaves y las entrega a Faro**. Los términos comercio-Bold no se pudieron leer completos [TYC 22-12]: **no está confirmado que un comercio pueda entregar sus llaves a un software de un tercero**.
- **Certificación para producción:** no documentada para API datáfono. Sí se exige para la «API de pagos en línea», que es otro producto [LLV 22-12].
- **Llave comprometida:** se pide la revocación a `soporte.online@bold.co` y se genera una nueva [LLV 22-12].

## 3. Ambientes

| | Pruebas (sandbox) | Producción | Fuente |
|---|---|---|---|
| URL base | `https://integrations.api.bold.co` | la misma | [INT 22-12], [SBX 22-12] |
| Se distingue por | llave de identidad de pruebas | llave de producción | [INT 22-12], [SBX 22-12] |
| Webhook | uno de pruebas por comercio | hasta 5 | [WH 22-12] |
| Firma del webhook | **clave vacía** | llave secreta | [WH 22-12] |

El sandbox **necesita un SmartPro real** vinculado, encendido y con la app abierta; el flujo en el datáfono se ve marcado como prueba [SBX 22-12]. El resultado se escoge con el monto total [SBX 22-12]:

| `total_amount` | Resultado simulado |
|---|---|
| Entre 1.000 y 2.000.000 | Aprobada |
| 111.111 | Fondos insuficientes |
| 222.222 | PIN inválido |
| 333.333 | Tarjeta vencida |
| 444.444 | Falla de red |
| 999.999 | Rechazo general |

No documentado que simule: respuesta tardía, webhook perdido o duplicado, datáfono apagado, anulaciones. Eso lo debe cubrir un simulador propio de Faro.

## 4. Endpoints y webhooks

Autenticación de la API: cabecera `Authorization: x-api-key <llave_de_identidad>` [INT 22-12].

| Método y ruta | Para qué | Fuente |
|---|---|---|
| `GET /payments/payment-methods` | Medios activos (`name`, `enabled`) | [INT 22-12] |
| `GET /payments/binded-terminals` | Datáfonos compatibles vinculados: `payload.available_terminals[]` con `terminal_model`, `terminal_serial`, `status` (ejemplo `BINDED`), `name` | [INT 22-12] |
| `POST /payments/app-checkout` | Mandar el cobro. Responde 201 con `payload.integration_id` (sirve para soporte) | [INT 22-12] |
| `GET /payments/webhook/notifications/<id>` | Consulta de respaldo de las notificaciones | [WH 22-12] |

- Medios en producción: `POS` (tarjeta), `NEQUI`, `PAY_BY_LINK`, `PAY_BY_QR_BOLD`; con `payment_method` vacío se elige en el datáfono [INT 22-12]. La página de pruebas lista `DAVIPLATA` y no el QR [SBX 22-12]: se manda lo que devuelva `payment-methods`.

### 4.1 Cuerpo de `app-checkout` [INT 22-12]

| Campo | Obligatorio | Detalle |
|---|---|---|
| `amount.currency` | Sí | `COP` |
| `amount.total_amount` | Sí | Total a procesar, **incluye propina e impuestos** |
| `amount.tip_amount` | Sí | Propina |
| `amount.taxes` | Sí | Ver abajo |
| `payment_method` | Sí | Ver arriba |
| `terminal_model`, `terminal_serial` | Sí | De `binded-terminals` |
| `reference` | Sí | Vuelve en el webhook. Longitud y unicidad: **no documentadas** |
| `user_email` | Sí | Correo de quien vende |
| `description` | No | |
| `payer` | No | `email`, `phone_number`, `document` (`document_type`, `document_number`) |

- **Contradicción de la propia página:** el ejemplo usa `total_amount` y `tip_amount`; la tabla de campos, `amount.total` y `amount.tip`. Confirmar en el sandbox.
- **Impuestos**, dos formas: por etiqueta (`type`: `IVA_19`, `IVA_5` o `IAC_8`; solo uno) o por valor (`type`: `VAT` o `CONSUMPTION` con `value`; Bold calcula la base; uno o ambos).
- No documentado: si `taxes` puede ir vacío (restaurante no responsable), si `value` admite decimales, montos mínimo y máximo.

**Cómo encaja con Faro** (propuesta): `total_amount` = `amount + tip` del pago (la regla de [DINERO.md](../DINERO.md#pagos) para datáfono); `tip_amount` = `tip`; el impuesto al consumo **por valor** en pesos enteros según la precuenta, **(validar con contador)**; `reference` = un ULID nuevo por intento, guardado en `PaymentRecorded.charge_reference` (ya existe en `@pos/core`); `user_email` = el correo del cajero.

### 4.2 Errores [INT 22-12]

| Código | Significado | HTTP |
|---|---|---|
| AP001 | Falla no clasificada | 500 |
| AP002 | `taxes` no es una configuración válida | 400 |
| AP003 | Medio de pago no activo | 400 |
| AP004 | Datáfono no vinculado | 400 |
| AP005 | Falta un campo obligatorio | 400 |
| AP006 | Tipo de dato incorrecto | 400 |

No documentado: error por datáfono apagado, ocupado o con un cobro pendiente.

### 4.3 Webhook [WH 22-12]

- `POST` por HTTPS al endpoint que **cada comercio registra en su panel** (hasta 5).
- Eventos: `SALE_APPROVED`, `SALE_REJECTED`, `VOID_APPROVED`, `VOID_REJECTED`.
- Cuerpo tipo CloudEvents: `id` (único por notificación), `type`, `subject` (id de la transacción), `source`, `spec_version`, `time`, `datacontenttype`, `data`.
- En `data`: `payment_id`, `merchant_id`, `created_at` (ISO 8601, hora de Bogotá), `amount` (`currency`, `total`, `taxes[]`, `tip`), `user_id`, `metadata.reference`, `bold_code`, `payer_email`, `payment_method`, `integration`. Con tarjeta: `approval_number` y `card` (`brand`, `cardholder_name`, `masked_pan`, `terminal_id`, `capture_mode`, `installments`, `card_type`). El ejemplo de la consulta de respaldo usa `franchise` en lugar de `brand`: el lector debe aceptar ambos.
- **Firma:** cabecera `x-bold-signature`. Se codifica en Base64 el cuerpo crudo, se calcula HMAC-SHA256 con la llave secreta, en hexadecimal, y se compara en tiempo constante. Las ventas hechas por API Integrations se firman con la llave **API Datáfono**. Las demás, con la de Botón de pagos si está activa y, si no, con la de API Datáfono. Sin ninguna activa no se envían notificaciones.
- En pruebas la clave es la cadena vacía, así que **cualquiera puede falsificar un aviso de pruebas**: producción nunca debe aceptar la firma con clave vacía.
- **Respuesta:** HTTP 200 en máximo 2 segundos.
- **Reintentos:** hasta 5, a los 15 min, 1 h, 4 h, 8 h y 24 h.
- **Retraso:** hasta 10 minutos para ventas del datáfono, links, botones y versiones antiguas de la app. No dice cuánto tarda un cobro iniciado por API.
- **Duplicados:** puede llegar más de una vez.
- **Ventas fuera de la integración:** la página dice que cubre Datáfono Bold Plus, links, botones y la app antigua, además de API Integrations. **No nombra el Smart Pro** ni confirma que lo cobrado a mano en él genere aviso. El BRIEF lo da por hecho: hay que confirmarlo.

### 4.4 Consulta de respaldo [WH 22-12]

`GET https://integrations.api.bold.co/payments/webhook/notifications/<payment_id>` con la llave de identidad. Con `?is_external_reference=true` se busca por la `reference` propia. Devuelve hasta 10 en `notifications[]`. Es solo respaldo; la página advierte bloqueos por exceso de peticiones y no dice el límite.

La consulta `GET https://payments.api.bold.co/v2/payment-voucher/...` es **solo del Botón de pagos** y no sirve aquí [CON 22-12].

### 4.5 Anulaciones y devoluciones

- **No hay endpoint documentado para anular ni devolver una venta de datáfono.** `POST /v1/payment/void` y `/v1/payment/refund/v2` son de la «API de pagos en línea» [APIL 22-12]; no se deben usar para esto.
- A mano: solo el mismo día, antes de las 9 p. m., con la misma tarjeta (coinciden los últimos 4). La ayuda da los pasos para Bold Plus y para la app, **no menciona el Smart Pro** [ANU 22-12].
- El webhook tiene eventos `VOID_*` [WH 22-12]. No documentado: si una anulación hecha en el datáfono los genera, ni qué campo la une a la venta original.

## 5. Limitaciones

| Tema | Lo documentado | Consecuencia para Faro (propuesta) |
|---|---|---|
| Cancelar | No se puede cancelar a distancia; la notificación queda en el datáfono hasta que alguien la abre o la descarta [INT 22-12] | «Cancelar» solo deja de esperar. Antes de «Registrar manual», avisar que se descarte en el datáfono, para no cobrar dos veces |
| Datáfono bloqueado | Si lleva más de 2 min bloqueado, el cobro espera y entra al desbloquearlo [INT 22-12] | Un cobro viejo puede aparecer después. Un solo cobro pendiente por datáfono |
| Tiempo de espera o vencimiento del cobro | No documentado | Faro pone su propio contador; vencido queda «sin confirmar», nunca «rechazado» |
| Idempotencia al crear | No documentada | Nunca reintentar `app-checkout` solo. Ante un corte, el resultado es desconocido: consultar por `reference` |
| Respuesta tardía | Webhook hasta 10 min, o más con reintentos [WH 22-12] | Asociar por `reference`; si ya se registró a mano, marcar para revisar, no crear otro pago |
| Rechazo y luego aprobación | No documentado | Un `SALE_REJECTED` no debe impedir un `SALE_APPROVED` posterior con la misma referencia |
| Cobro sin tocar el datáfono | Se apagan las «Notificaciones de cobro» en «Conexiones API» [INT 22-12] | Decisión por restaurante |
| Uso manual | No se puede bloquear; Bold dice que desarrolla ese modo [INT 22-12] | Seguirá habiendo cobros digitados a mano |
| «POS Desconectado» | Sesión vencida: bloquear y desbloquear, o reiniciar [INT 22-12] | Ponerlo en la ayuda de la pantalla |
| Sin internet | La API es por internet [INT 22-12]; no documenta modo local ni USB | Caer al registro manual |
| Límites de uso | No documentados [INT 22-12], [WH 22-12] | |
| Navegador | No documentado (ni CORS ni dónde debe correr) [INT 22-12] | **No llamar desde el navegador**: con la llave se pueden crear cobros y leer avisos |
| PC del local o servidor | Nada documentado lo restringe (ni IP fija ni dominio) [INT 22-12] | Ambos parecen posibles; confirmar con Bold |

**Costos.** Un artículo de Bold presenta API Integrations como sin costo para sus comercios [ART 22-12]; solo se vio en el resumen del buscador, la página no se pudo leer completa: **confirmarlo**. Las comisiones por venta no se investigaron. La asesoría técnica opcional cuesta $50.000 (30 min), $75.000 (45 min) o $100.000 (1 h); Bold no implementa por el integrador [SOP 22-12].

## 6. Nube y PC de caja (ADR-016)

Propuesta, no decidida. Se apoya en [ADR-016](../DECISIONES.md#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local) y en el canal de [ADR-020](../DECISIONES.md#adr-020--acciones-a-distancia-desde-el-panel-el-camino-nube--hub).

| Vive en la nube (Worker y Neon) | Vive en el PC de caja (hub) |
|---|---|
| Llaves de cada restaurante, cifradas; nunca bajan al equipo ni al navegador | Qué datáfono es cada `card_terminal` (copia de los registros de la nube, ADR-021) |
| Llamadas a `app-checkout`, `binded-terminals` y la consulta de respaldo | El intento de cobro (`reference`, monto, datáfono, turno), guardado **antes** de pedirlo |
| Endpoint del webhook: verificar firma, guardar sin duplicar, responder 200 | Registrar `PaymentRecorded` con sus reglas de caja: la nube nunca crea pagos |
| Bandeja de transacciones del proveedor y entrega al hub hasta que confirme | Registro manual sin internet y la conciliación del cierre |

- **Por qué las llaves en la nube:** el webhook solo puede llegar ahí y necesita la llave secreta; y sin internet la API tampoco sirve, así que llamar desde el hub no daría trabajo sin conexión.
- **Camino:** equipo → hub (red local) → nube (HTTPS) → Bold → datáfono. Vuelta: Bold → nube → hub.
- **Entrega al hub:** no usar los comandos de ADR-020 tal como están, porque vencen a los 2 minutos. Un aviso de Bold puede llegar horas después y no se puede perder: se guarda en Neon y se entrega hasta que el hub lo confirme; el `HubChannel` solo avisa que hay algo nuevo.
- **Una URL de webhook por restaurante** (con un identificador opaco), para saber con qué llave verificar. Con dos sedes en una cuenta, se reparte por `reference` y `terminal_id`.
- **Sin internet:** Nivel 1. Al volver, los avisos atrasados alimentan la conciliación.
- **Contra el adaptador del BRIEF:** `iniciarCobro` = `app-checkout`; `recibirWebhook` = webhook; `consultarEstado` = solo la consulta de respaldo; `anular` y `listarTransacciones` = **sin soporte en Bold**.
- **Con lo que Faro hace hoy:** la tarjeta se registra solo con el monto y el número de aprobación es opcional (ADR-011); Bold se concilia por día calendario y Redeban y Credibanco por lote ([DINERO.md](../DINERO.md#datáfonos)). Con la integración, `approval_number`, franquicia y terminal llegarían solos.

## 7. Reportes para importar

| Proveedor | Lo público | Columnas |
|---|---|---|
| **Bold** | Excel de transacciones, diario o mensual, con sus estados [CON 22-12]. La página habla de ventas en línea; no confirma que incluya las del datáfono | **No publicadas** |
| **Bold, cierre de turno** | Desde el «Historial de ventas» del datáfono, con envío por correo o impresión; no es un archivo de datos [CT 22-12, visto en el resumen del buscador] | No publicadas |
| **Redeban, SIC WEB** | Portal para consultar y conciliar transacciones [RVD 22-12]; no se halló qué formato exporta | **No publicadas** |
| **Redeban, Voucher Digital** | Descarga de comprobantes, cierres y reportes «en diferentes formatos», historia de 5 años [RVD 22-12, visto en el resumen del buscador; la página dio 404 al abrirla] | **No publicadas** |
| **Redeban, DataMás Comercios** | Exporta PDF o Excel; es para análisis del negocio [RDM 22-12, resumen del buscador] | No publicadas |

El importador necesita **un archivo real de cada uno**, sin datos sensibles (BRIEF 4.12).

## 8. Qué debe pedir el dueño a Bold

1. Confirmación por escrito de que Faro, un software de un tercero, puede usar las llaves de API datáfono de cada comercio y guardarlas en sus servidores, o el nombre del programa de integradores si existe.
2. Activar las llaves de **API datáfono** (identidad y secreta, pruebas y producción). No enviarlas por chat ni correo; se cargarán en Faro por una pantalla o comando seguro.
3. Confirmar que sus datáfonos son Smart Pro, actualizar la app y el sistema, y activar «Conexiones API» con cada datáfono marcado.
4. Si hace falta certificación o aprobación para producción, iniciarla.
5. Las condiciones y el costo de API Integrations, y si sigue en beta.
6. Un Excel de transacciones de ejemplo, de un día con ventas por datáfono, con propina y con una anulación.
7. Las respuestas a la sección 9.
8. Cuando Faro tenga la dirección lista: registrar el webhook de pruebas y el de producción (se le darán los pasos).

## 9. Preguntas abiertas para Bold

1. ¿Un software multicomercio tiene una llave de integrador o programa de partners, o usa las llaves de cada comercio?
2. ¿API datáfono está en beta? ¿Exige certificación? ¿Tiene costo?
3. Con la llave API datáfono, ¿se entrega llave secreta y es la que firma los webhooks de esas ventas?
4. ¿`app-checkout` es idempotente por `reference`? ¿Qué longitud y caracteres admite, y debe ser única?
5. ¿Cuánto vive un cobro pendiente? ¿Habrá cancelación por API? ¿Qué pasa con dos cobros seguidos al mismo datáfono?
6. ¿Cómo responde la API si el datáfono está apagado o sin red?
7. ¿Cuánto tarda el webhook de un cobro iniciado por API? ¿Se avisa el abandono o la expiración?
8. ¿Las ventas digitadas a mano en un Smart Pro generan webhook? ¿Y las anulaciones hechas en el datáfono? ¿Qué campo las une a la venta?
9. ¿`terminal_id` del webhook es el mismo `terminal_serial`?
10. ¿El correcto es `total_amount`/`tip_amount` o `total`/`tip`? ¿`taxes` puede ir vacío? ¿`value` admite decimales?
11. ¿`user_email` debe ser un usuario de la cuenta Bold?
12. ¿Cuáles son los límites de peticiones y la disponibilidad comprometida? ¿Hay restricción de origen (IP, CORS)?
13. ¿Habrá anulación, devolución o listado de transacciones por API para datáfono?
14. ¿Cómo anular en un Smart Pro, hasta qué hora y el cierre del día es por fecha calendario?
15. ¿Qué columnas trae el Excel y con qué formato de números y fechas? ¿Incluye datáfono, número de aprobación y propina?

Para Redeban (fuera del alcance de esta consulta): formato y columnas de la exportación de SIC WEB o Voucher Digital.

## 10. Enlaces

Todos consultados el 22-dic-2026.

| Clave | Fuente |
|---|---|
| INT | https://developers.bold.co/api-integrations/integration |
| SBX | https://developers.bold.co/api-integrations/integration-sandbox |
| WH | https://developers.bold.co/webhook |
| LLV | https://developers.bold.co/pagos-en-linea/llaves-de-integracion |
| CON | https://www.developers.bold.co/pagos-en-linea/consulta-de-transacciones |
| APIL | https://developers.bold.co/pagos-en-linea/api-de-pagos-en-linea/integracion |
| APP | https://developers.bold.co/app-link |
| SOP | https://developers.bold.co/integrations-support |
| ANU | https://ayuda.bold.co/como-puedo-anular-una-transaccion-rkPGJztXK |
| TYC | https://bold.co/legal/terminos-y-condiciones.html |
| ART | https://bold.co/academia/resena-de-productos/api-integrations-la-integracion-que-simplifica-tus-ventas |
| CT | https://bold.co/academia/resena-de-productos/cierre-de-turno-tu-aliado-para-un-control-eficiente-de-ventas |
| RVD | https://www.redeban.com/voucher-digital |
| RDM | https://www.redeban.com/grandes-comercios-y-retail/otras-soluciones/datamas-comercios |
