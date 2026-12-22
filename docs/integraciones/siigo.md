# Siigo Nube (Colombia): ¿sirve para Faro?

## 1. Estado y fecha de consulta

- **Fecha de consulta de todos los enlaces:** 22 de diciembre de 2026. La mayoría de las páginas de Siigo no muestran fecha propia; cuando la tienen, se dice.
- **API:** rutas `/v1`, URL base `https://api.siigo.com` ([S-AUTH]). No vi ningún aviso de beta.
- **Qué no pude leer:** `siigoapi.docs.apiary.io` respondió 403 y `developer.siigo.com` falló por certificado. Por eso no confirmé las rutas de PDF y XML, ni la lista de webhooks, ni las páginas de catálogos (`/taxes`, `/payment-types`).
- **Condiciones de uso:** la versión que encontré es la V.7 de febrero de 2024 ([S-TYC]). Puede haber una más nueva.
- Las páginas se leyeron con una herramienta que las resume. Antes de programar hay que releer la especificación.
- Todo lo tributario y contable va marcado **VALIDAR con contador**.
- La norma está en [dian-documentos-venta.md](dian-documentos-venta.md) y la comparación de proveedores en [dian-proveedores.md](dian-proveedores.md).

## 2. Respuesta corta

### A. ¿Siigo como proveedor de facturación electrónica de Faro?

**No como proveedor de Faro. Como mucho, más adelante, como adaptador opcional solo de factura electrónica.**

| Pregunta | Lo encontrado |
|---|---|
| ¿DEE POS y nota de ajuste? | **No.** Siigo dice que decidió enfocarse solo en factura electrónica y no desarrollar el documento equivalente POS ([S-POS]). Su plan de restaurantes dice «No incluye POS electrónico» ([S-GASTRO]). La API no lista ningún recurso de documento equivalente ([S-API]). |
| ¿Factura y nota crédito? | Sí ([S-FV], [S-NC]). |
| ¿Quién pone el consecutivo? | `number` es opcional; si se envía no puede existir ya ([S-FV]). El tipo de comprobante tiene la opción `automatic_number` ([S-TIPOS]). Parece depender de esa configuración; **confirmar**. |
| ¿CUFE/CUDE? | Las respuestas traen `stamp.status`, `cufe`, `cude`, `observations` y `errors` ([S-FV-LISTA]). |
| ¿QR? | No documentado. |
| ¿PDF y XML? | La API permite consultar el PDF ([S-API]); ruta no leída. XML: no documentado. |
| ¿INC 8 %? | Se manda como impuesto por línea (`items.taxes.id`, creado antes en Siigo) ([S-FV]). En Siigo Nube hay que configurarlo ([S-INC]). |
| ¿Propina? | La factura por API no tiene campo de propina. Hay `global_charges` (cargos del tipo de comprobante) sin campos documentados ([S-FV]). La opción «Propinas» con su cuenta contable es del POS de Siigo ([S-PROPINA]). **VALIDAR con contador.** |
| ¿Un integrador atiende muchos NIT? | Sí en lo técnico: mismo `Partner-Id` para todas las empresas ([S-PARTNER]), pero **cada empresa genera su usuario y access key** (solo un administrador) ([S-CRED]). No encontré una cuenta maestra. |
| ¿Cada empresa paga su plan? | Sí: la API exige un plan que permita integración ([S-TYC], num. 24.1). |
| ¿Contingencia y fecha diferida? | En la API no está documentada la contingencia. La factura electrónica no puede llevar fecha anterior a hoy ([S-FV]). En la pantalla de Siigo sí hay talonario y transcripción tipo 03 ([S-CONT]). |

**Qué significa para Faro.** Una venta hecha sin internet ayer no se puede emitir por esta API con su fecha. La FAQ de Siigo dice que la fecha del documento electrónico debe ser igual a la del envío a la DIAN ([S-FAQ-FE]). La página de errores habla de un margen de 10 días y a la vez prohíbe fechas anteriores a hoy en facturas y notas crédito electrónicas ([S-ERR]).

**Para un restaurante que ya tiene Siigo.** Según Siigo, el documento equivalente es opcional si ya se usa factura electrónica ([S-POS]). Ese restaurante podría facturar todo como factura, incluido el consumidor final. **VALIDAR con contador** antes de ofrecerlo. Requeriría otro adaptador en `packages/dian`, sin DEE POS y con contingencia por resolver.

### B. ¿Siigo como contabilidad?

**Sí.** La API permite enviar comprobantes contables, facturas de venta y de compra, terceros y productos ([S-API]). Cada restaurante entrega sus credenciales y necesita un plan con API.

**Propuesta (no es norma, la decide el contador):** un **comprobante contable** (`POST /v1/journals`) por día o por cierre de caja, con ventas, INC, propina y medios de pago. Sirve igual si la factura la emite Alegra, The Factory HKA o Vendty, porque no toca la DIAN.

## 3. Requisitos previos

Lo que tramita cada restaurante:

1. Un plan de Siigo Nube con API. Las condiciones solo dicen «un plan y/o modalidad que permita la integración» ([S-TYC], 24.1). Un artículo de Siigo sin fecha nombra Profesional Independiente, Emprendedor y Premium ([S-BLOG]). Las mismas tres licencias se exigen para su conector MCP, que usa las credenciales de la API ([S-MCP]).
2. Un usuario **administrador** que genere las credenciales en Configuración → «Alianzas e integraciones» → «Credenciales de integración a plataformas digitales (Siigo API)», registre la aplicación y copie usuario y access key ([S-CRED]). Se admiten máximo 5 aplicaciones por empresa; «Restablecer credenciales» genera otra llave ([S-CRED]).
3. El contador configura en Siigo: tipo de comprobante para el asiento, cuentas (ventas, INC, propina por pagar, caja, bancos, datáfonos, cuentas por cobrar), terceros (consumidor final y los que exija), impuestos, formas de pago y centro de costo si aplica. Las cuentas y los terceros deben existir y estar activos ([S-JOURNAL]).

Lo que tramita Faro:

- Un `Partner-Id` estable, de 3 a 100 caracteres alfanuméricos, igual para todos los restaurantes ([S-PARTNER]). El portal valida el nombre de la aplicación y bloquea los inválidos ([S-CRED]). Desde un «31 de mayo» (la página no dice el año) solo se aceptan los de aplicaciones registradas ([S-CRED]).
- Aceptar los términos de la API ([S-TYC], num. 24). Obligan, entre otras, a entregar contacto técnico, describir las funciones que se usan, avisar cambios de la aplicación con 5 días hábiles, custodiar las llaves y tener plan de contingencia.
- **Alianza:** las condiciones definen «Aliado Estratégico» como empresa con convenio vigente con Siigo y «Desarrollador API» como el tercero que designa el suscriptor ([S-TYC], num. 2). Faro puede entrar como lo segundo. No encontré un programa de integradores con condiciones publicadas. Contacto: soporteapi.aliados@siigo.com ([S-PARTNER-KB]).

### Planes y precios

Página de precios de Siigo Colombia, leída el 22-dic-2026 ([S-PRECIOS]). Son precios anuales con descuento para clientes nuevos. La página **no dice cuáles incluyen API**.

| Plan | Al año |
|---|---|
| Profesional Independiente | $1.751.920 |
| Emprendedor | $2.152.425 |
| Premium | $2.494.425 |
| POS GastroBar PRO (compite con Faro) | $1.124.925 |

Los planes que solo son de facturación electrónica no conectan esa facturación con la contabilidad ([S-TYC], 22.2).

**Costo de la API:** no publicado. Siigo se reserva el derecho de cobrarla, incluso **por documento** ([S-TYC], 24.3).

## 4. Ambientes

| Ambiente | URL | Cómo se entra |
|---|---|---|
| Producción | `https://api.siigo.com` ([S-AUTH]) | Credenciales de cada empresa |
| Pruebas | URL aparte no documentada | Empresa de pruebas: se pide a las líneas de atención indicando el NIT registrado en Siigo; la envían por correo ([S-AUTH]). Límite de 10 peticiones por minuto ([S-ERR]) |

## 5. Endpoints y webhooks

**Autenticación:** `POST /auth` con `username` y `access_key`; devuelve un token Bearer de 24 horas (`expires_in: 86400`) ([S-AUTH]). Todas las peticiones llevan el encabezado `Partner-Id` ([S-PARTNER]). En Faro, llaves y token solo en la nube.

| Método y ruta | Para qué | Campos principales |
|---|---|---|
| `POST /v1/journals` | Comprobante contable | Obligatorios: `document.id`, `date`, `items[].account.code`, `items[].account.movement` (`Debit` o `Credit`), `items[].value` (2 decimales). La tabla marca también obligatorio `items[].customer.identification`. Según la cuenta, `items[].tax` o `items[].due`. Opcionales: `number`, `cost_center`, `observations` ([S-JOURNAL]) |
| `GET /v1/journals` y por id | Verificar | ([S-JOURNAL-GET]) |
| `POST /v1/invoices` | Factura de venta | `document.id`, `date`, ítems, `payments`; `stamp.send` (por defecto `false`; `true` la envía a la DIAN), `mail.send`, `retentions`, `global_charges`, `global_discounts`, `cost_center`, `number` ([S-FV]) |
| `POST /v1/credit-notes` | Nota crédito | Para facturas que no están en Siigo: `invoice_data` (`date`, `prefix`, `number`, `cufe`) en lugar de `invoice`, más `customer`, `seller`, `items`, `payments`. `number` y `cufe` obligatorios si `reason` es 2 ([S-NC]) |
| `POST /v1/vouchers`, `POST /v1/payment-receipts` | Recibos de caja y de egreso | ([S-IDEM], [S-EGRESO]) |
| `POST /v1/purchases` | Factura de compra | `document.id`, `date`, `supplier.identification`, `provider_invoice` (`prefix`, `number`), `items[]` (`type` `Product`, `FixedAsset` o `Account`; `code`, `quantity`, `price`, `taxes.id`), `payments`; opcionales `tax_included`, `retentions`, `items.warehouse` ([S-COMPRA]) |
| `/purchase-support-documents` | Documento soporte | Crear, editar, consultar y borrar ([S-API], [S-NOVEDADES]) |
| `POST /v1/customers` | Terceros (clientes, proveedores) | `person_type`, `id_type` (13 cédula, 31 NIT), `identification`, `name`, `fiscal_responsibilities`, `address` con códigos de ciudad, `contacts` ([S-TERCERO]) |
| `/products` | Productos | `code` (30), `name` (100), `account_group` existente; `taxes.id` opcional ([S-PRODUCTO]) |
| `GET /v1/document-types` | Tipos de comprobante | `id`, `automatic_number`, `consecutive`, `electronic_type`, `global_charges` ([S-TIPOS]) |
| `/payment-types`, `/taxes` | Formas de pago e impuestos ya creados en Siigo | Para leer los `id` ([S-FV], [S-COMPRA]) |

**Contradicciones en la documentación del comprobante** ([S-JOURNAL]): la tabla marca `items.product.code` y `quantity` como obligatorios (debe de ser solo para cuentas de inventario; confirmar), y el nombre del campo de activo fijo y la ubicación de `base_value` difieren entre tabla y ejemplo.

No encontré en la API un catálogo del plan de cuentas ([S-API]). Las cuentas las entrega el contador.

**Webhooks:** se suscriben con `application_id`, `url` y `topic`, uno por evento. El único ejemplo de `topic` es `public.siigoapi.products.create` ([S-WH]). Firma, reintentos y lista de eventos: **no documentados**. Para contabilidad no hacen falta.

## 6. Cómo llevar a Siigo una factura emitida por otro proveedor

La regla: **nunca mandar `stamp.send: true`** para algo que ya se emitió ante la DIAN.

| Forma | Ventaja | Riesgo |
|---|---|---|
| **Comprobante contable** resumen (propuesta) | No es un documento electrónico; pocas peticiones; admite `Idempotency-Key` | El contador debe aceptar el resumen y decir qué tercero lleva cada línea y qué ventas van detalladas (por ejemplo, facturas a NIT) |
| Factura de venta con un tipo de comprobante **no electrónico** (`electronic_type: NoElectronic`, [S-TIPOS]) | Queda en los informes de ventas de Siigo | Alguien tiene que crear bien ese tipo. Siigo calcula impuestos y puede diferir en pesos |
| Factura de tipo electrónico sin enviar | Ninguna | Queda en borrador sin CUFE ([S-FV]) y se puede enviar desde la pantalla, incluso en masa ([S-FE]): **documento duplicado ante la DIAN. No usar** |

Un comentario de soporte (no es documentación formal) dice que las facturas ya reportadas por otro sistema se pueden registrar en Siigo «a manera informativa», sin reenviarlas. También hay importación por Excel, hasta 500 registros por archivo ([S-EXCEL]); es la salida manual si el restaurante no tiene plan con API.

**Compras:** Siigo tiene una función para causar compras desde la DIAN ([S-CAUSACION], solo vi el título). Antes de que Faro envíe compras, preguntar al contador si ya la usa: se duplicarían.

**Inventario:** Faro lleva recetas y promedio ponderado. Si las líneas enviadas a Siigo mueven inventario allá, quedarían dos inventarios. Propuesta: a Siigo solo van valores contables. **VALIDAR con contador.**

## 7. Limitaciones

- **Uso:** 100 peticiones por minuto por empresa; 10 en la empresa de pruebas; error `requests_limit`, reintentar con espera exponencial ([S-ERR]).
- **Bloqueo:** si en 7 días más del 80 % de las peticiones fallan, bloquean el usuario hasta corregir ([S-BLOQUEO]).
- **Tiempos:** promedio menor a 2 segundos, pero recomiendan esperar 120 segundos o más, sobre todo al crear comprobantes ([S-ERR]).
- **Idempotencia:** `Idempotency-Key` solo en `POST` de facturas, notas crédito, comprobantes contables y recibos de caja; alfanumérica, máximo 30 caracteres (un ULID cabe). **No aplica a compras ni egresos.** No dice cuánto dura la clave ([S-IDEM]).
- **Sin internet:** la API no ofrece cola ni modo local. Para contabilidad, la nube de Faro encola y reintenta; la caja no depende de Siigo.
- **Contractuales** ([S-TYC]):
  - 24.5.10 prohíbe usar la API «para intentar reemplazar o replicar la experiencia de uso o funcionalidades». Faro compite con el POS de Siigo. **Pedir confirmación escrita.**
  - 24.6 no garantiza continuidad y permite cambiar o descontinuar la API con aviso.
  - 24.4.2 permite cambiar los límites con aviso.
  - 24.5 permite bloquear a quien incumpla.
- Todo error de fecha, cuenta, tercero o resolución lo corrige el restaurante en Siigo (`invalid_dian_resolution`, `invalid_account`, `invalid_date`) ([S-ERR]). Faro debe mostrar el estado del envío y permitir reintentar.

## 8. Preguntas abiertas

**Para Siigo** (soporteapi.aliados@siigo.com)

1. ¿Qué planes incluyen API hoy y tiene costo por uso o por documento?
2. ¿Un POS de terceros puede integrarse, dado el numeral 24.5.10? ¿Hace falta alianza?
3. ¿Habrá DEE POS o nota de ajuste por API?
4. ¿Cómo se consigue una empresa de pruebas para un desarrollador?
5. ¿Cuánto dura una `Idempotency-Key`? ¿Cómo evitar duplicados en compras?
6. En `/journals`, ¿el tercero y el producto son obligatorios en todas las líneas? ¿Cuántas líneas admite un comprobante?
7. ¿Se puede leer el plan de cuentas por API?
8. ¿Cómo se manda la propina en una factura por API (cargo global o servicio)?
9. ¿La API permite contingencia tipo 03 o fecha de venta anterior?
10. ¿Qué rutas entregan PDF y XML, y de dónde sale el QR?

**Para el contador**

1. ¿Acepta un comprobante diario o por cierre de caja? ¿Qué tipo de comprobante, cuentas y centro de costo?
2. ¿Qué ventas necesitan quedar por tercero (información exógena)?
3. ¿A qué cuenta va la propina y cómo se entrega a los empleados?
4. ¿Cómo registra datáfonos, comisiones, retenciones de las franquicias, faltantes y sobrantes de caja?
5. ¿Cómo causa hoy las compras? ¿Quiere que Faro las envíe?
6. ¿Cómo llegan hoy las ventas de Vendty a Siigo?

**Para el dueño**

1. ¿Qué plan de Siigo tiene (nombre exacto) y aparece la opción de credenciales API?
2. ¿Quién es el usuario administrador en Siigo?
3. ¿Le sirve primero un resumen para descargar o importar, y la conexión automática después?

## 9. Enlaces (consultados el 22 de diciembre de 2026)

[S-API]: https://developers.siigo.com/docs/siigoapi/
[S-AUTH]: https://developers.siigo.com/docs/siigoapi/autenticacion/autenticacion
[S-PARTNER]: https://developers.siigo.com/docs/siigoapi/partner-id/
[S-PARTNER-KB]: https://siigonube.portaldeclientes.siigo.com/campo-oblibatorio-para-siigo-api-partner-id/
[S-CRED]: https://siigonube.portaldeclientes.siigo.com/generar-credenciales-api/
[S-IDEM]: https://developers.siigo.com/docs/siigoapi/idempotencia/
[S-ERR]: https://developers.siigo.com/docs/siigoapi/manejo-de-errores/
[S-BLOQUEO]: https://developers.siigo.com/docs/siigoapi/bloqueo-de-usuarios/
[S-FE]: https://developers.siigo.com/docs/siigoapi/facturacion-electronica/
[S-NOVEDADES]: https://developers.siigo.com/docs/siigoapi/novedades/
[S-FV]: https://developers.siigo.com/docs/siigoapi/invoice/1-create-invoice/
[S-FV-LISTA]: https://developers.siigo.com/docs/siigoapi/invoice/3-get-invoices
[S-NC]: https://developers.siigo.com/docs/siigoapi/credit-note/1-create-credit-note
[S-JOURNAL]: https://developers.siigo.com/docs/siigoapi/journal-entry/1-create-journal
[S-JOURNAL-GET]: https://developers.siigo.com/docs/siigoapi/journal-entry/4-get-journal
[S-EGRESO]: https://developers.siigo.com/docs/siigoapi/payment-receipts/1-create-payment-receipts
[S-COMPRA]: https://developers.siigo.com/docs/siigoapi/purchase/1-create-purchase
[S-TERCERO]: https://developers.siigo.com/docs/siigoapi/customer/1-create-customer/
[S-PRODUCTO]: https://developers.siigo.com/docs/siigoapi/productos/crear-producto
[S-TIPOS]: https://developers.siigo.com/docs/siigoapi/catalog/6-ge-types-of-receipt/
[S-WH]: https://developers.siigo.com/docs/siigoapi/webhooks/1-create-webhook
[S-BLOG]: https://www.siigo.com/blog/tecnologia-innovacion/siigo-api/
[S-MCP]: https://siigonube.portaldeclientes.siigo.com/preguntas-frecuentes-de-mcp-conecta-siigo-con-asistentes-de-inteligencia-artificial-como-chatgpt-o-claude/
[S-PRECIOS]: https://www.siigo.com/precios-siigo/
[S-POS]: https://www.siigo.com/sistema-pos/
[S-GASTRO]: https://www.siigo.com/sistema-pos/restaurantes/
[S-INC]: https://siigonube.portaldeclientes.siigo.com/manejo-impoconsumo-factura-electronica/
[S-PROPINA]: https://posweb.portaldeclientes.siigo.com/configuracion-de-propina-voluntaria-en-siigo-pos-pos-avanzado-emprendedor/
[S-FAQ-FE]: https://siigonube.portaldeclientes.siigo.com/preguntas-frecuentes-elaborar-factura-electronica-de-venta/
[S-CONT]: https://siigonube.portaldeclientes.siigo.com/elaborar-factura-de-talonario-o-papel-contingencia/
[S-EXCEL]: https://siigonube.portaldeclientes.siigo.com/subir-desde-excel-facturas-de-venta/
[S-CAUSACION]: https://siigonube.portaldeclientes.siigo.com/sincronizar-la-causacion-automatica-de-compras-con-la-dian/
[S-TYC]: https://asset-latam-co-pd-acdqdgdseze4arh4.a03.azurefd.net/wordpress/2024/06/Condiciones-de-uso-de-Siigo-Nube-V.7-02-2024.pdf

- [S-API] Introducción y lista de recursos de Siigo API
- [S-TYC] Condiciones de uso de Siigo Nube V.7, febrero de 2024
- [S-CONT] Vista como extracto de búsqueda, no abierta
