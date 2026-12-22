# Proveedores tecnológicos DIAN con API, para Faro

## 1. Estado y fecha de consulta

- **Fecha de consulta de todos los enlaces de este documento:** 22 de diciembre de 2026.
- **Para qué sirve:** elegir el proveedor tecnológico de la Fase 2. La norma (qué lleva cada documento) está en [dian-documentos-venta.md](dian-documentos-venta.md) y no se repite aquí.
- **Cómo leerlo:** «No documentado» significa que no lo encontré en la fuente oficial que pude leer, no que el proveedor no lo tenga. Todo lo tributario va marcado **VALIDAR con contador**.
- **Límite de la lectura:** las páginas se leyeron con una herramienta que las resume. Algunas estaban truncadas o necesitan JavaScript. Antes de programar, hay que releer la especificación del proveedor elegido.
- Las versiones de las API que vi: Alegra Proveedor Electrónico `col/v1`; Factus `v2`; Siigo `v1`. En las demás, no documentado.
- **Siigo** tiene su propio documento, con lo que sirve para facturar y para llevar la contabilidad: [siigo.md](siigo.md).

## 2. Recomendación

**Alegra Proveedor Electrónico (la API «e-provider», no el programa de contabilidad ni el POS de Alegra)**, con **The Factory HKA** como segunda opción. Es una recomendación condicionada: falta confirmar el precio. Los dos están en la lista vigente de la DIAN (corte 30-nov-2026).

Por qué Alegra:

1. Documenta el DEE POS y su nota de ajuste con rutas propias ([A-POS], [A-AJUSTE]).
2. Multiempresa en el propio diseño: un token, una compañía principal y muchas compañías asociadas que se crean por API ([A-COMPANIA], [A-CREAR]).
3. Es la única de las que leí que documenta idempotencia para el DEE POS (`Idempotency-Key`) ([A-POS]).
4. Tiene webhooks para documentos equivalentes y sus notas de ajuste ([A-WH-DEE]).
5. El número lo manda el integrador, así que encaja con el modelo de Faro (el hub calcula el consecutivo) ([A-POS]).
6. Tiene sandbox separado y habilitación por API ([A-ENTORNOS], [A-TESTSET]).

En contra de Alegra: el precio de la API no es público; los webhooks no documentan firma ni reintentos ([A-WH]); la especificación tiene contradicciones (por ejemplo, el ejemplo y el esquema de la nota de ajuste no coinciden, [A-AJUSTE]); no documenta límites de uso; y **Alegra también vende un POS**, así que es competidor de Faro. El adaptador intercambiable de `packages/dian` cubre ese riesgo.

The Factory HKA como plan B: está en la lista de la DIAN de 2020, documenta DEE POS, INC y contingencia, ofrece alianza para casas de software y recibe el consecutivo del integrador ([H-CASA], [H-TABLAS], [H-METODOS]). En contra: credenciales por empresa, documentación en una wiki dispersa, sin webhooks ni idempotencia que yo haya encontrado y precio a cotizar.

**Siigo no sirve como proveedor único de Faro:** no desarrolla el documento equivalente POS, cada empresa usa sus propias credenciales y su plan, y la factura electrónica por API no admite fecha anterior a hoy. Sí sirve para la contabilidad. Detalle en [siigo.md](siigo.md).

## 3. Tabla comparativa

| Criterio | Alegra | The Factory HKA | Factus | Plemsi | Dataico | Siigo |
|---|---|---|---|---|---|---|
| **Lista vigente, corte 30-nov-2026** ([D-ZIP]) | **Sí** (NIT 900559088) | **Sí** (900390126) | No aparece | No aparece | Sí (901223648) | Sí (830048145) |
| Lista DIAN del 9-sep-2020 ([D-2020]) | Sí (NIT 900559088) | Sí (900390126) | No aparece | No aparece (tampoco ECA) | Sí (901223648) | Sí (830048145) |
| Lo que dice de sí mismo | Se elige como proveedor en el portal DIAN ([A-HAB]) | Proveedor tecnológico ([H-CASA]) | «Tu proveedor tecnológico» ([F-WEB]) | «Proveedores tecnológicos autorizados» ([P-WEB]) | «Proveedor Tecnológico Autorizado» ([T-API]) | Proveedor tecnológico en sus condiciones de uso ([S-TYC]) |
| DEE POS por API | Sí ([A-POS]) | Sí, código 20 ([H-TABLAS]) | **No documentado**; ofrece factura para POS ([F-FAQ]) | Sí ([P-API]) | Lo anuncia; documentación no legible ([T-API]) | **No**: decidió no desarrollar el DEE POS ([S-POS]) |
| Nota de ajuste del DEE | Sí ([A-AJUSTE]) | Sí, códigos 93 y 94 ([H-TABLAS]) | No documentado ([F-DOC]) | Nota crédito a documento equivalente ([P-API]) | No documentado | No (no emite DEE POS, [S-POS]) |
| Factura y nota crédito | Sí ([A-INDICE]) | Sí ([H-METODOS]) | Sí ([F-DOC]) | Sí ([P-API]) | Sí ([T-API]) | Sí ([S-FV], [S-NC]) |
| INC e IVA | `01` IVA, `04` INC, `ZA` ([A-POS]) | `04` INC ([H-TABLAS]) | Impuestos por línea con código y tarifa; código INC no leído ([F-CAMPOS]) | No leído | No documentado | Impuesto por línea, por `id` creado en Siigo ([S-FV]) |
| Propina | Sin campo propio; hay cargos a nivel de documento ([A-POS]) | No documentado | Cargos (`allowance_charges`); hay un ejemplo «con propina» que no pude abrir ([F-CAMPOS], [F-DOC]) | No documentado | No documentado | Sin campo propio; hay `global_charges` sin documentar ([S-FV]) |
| Muchos NIT con una integración | Sí ([A-COMPANIA]) | Alianza por cliente habilitado; tokens por empresa ([H-CASA], [H-TOKEN]) | Una cuenta por cliente; bolsa de documentos compartible ([F-FAQ]) | Un token por empresa pedido a soporte; bolsa a cotizar ([P-API], [P-WEB]) | No documentado | Mismo `Partner-Id`, credenciales y plan de cada empresa ([S-PARTNER], [S-CRED], [S-TYC]) |
| Autenticación | Token Bearer ([A-AUTH]) | Token de empresa y contraseña ([H-GEN]) | OAuth2 con contraseña, 1 hora ([F-AUTH]) | Token Bearer ([P-API]) | No documentado | Usuario y access key; token Bearer de 24 horas ([S-AUTH]) |
| Pruebas | Sandbox contra habilitación DIAN ([A-ENTORNOS]) | Demo que no transmite a la DIAN ([H-URLS], [H-FAQ]) | Sandbox público compartido gratis; privado al pagar ([F-FAQ]) | `pruebas.plemsi.com` ([P-API]) | Sandbox gratis anunciado ([T-API]) | Empresa de pruebas pedida a soporte ([S-AUTH]) |
| Idempotencia | `Idempotency-Key`, 7 días ([A-POS]) | No documentado | `reference_code` repetido devuelve el existente ([F-CREAR]) | No encontrada ([P-API]) | No documentado | `Idempotency-Key` en facturas, notas crédito, comprobantes y recibos de caja ([S-IDEM]) |
| Webhooks | Sí ([A-WH]) | No documentado | **No tiene** ([F-FAQ]) | No encontrados ([P-API]) | No documentado | Sí, suscripción; lista de eventos, firma y reintentos no documentados ([S-WH]) |
| Quién pone el número | El integrador ([A-POS]) | El integrador ([H-METODOS]) | **El sistema** ([F-CAMPOS]) | El integrador ([P-API]) | No documentado | `number` opcional; depende del tipo de comprobante, por confirmar ([S-FV], [S-TIPOS]) |
| Límite de uso | No documentado | No documentado | 80 por minuto por usuario ([F-LIM]) | No documentado | No documentado | 100 por minuto por empresa; 10 en pruebas ([S-ERR]) |
| Precio público de la API | No | No ([H-CASA]) | Parcial: certificado $130.000 al año ([F-FAQ]) | Sí, paquetes por NIT ([P-PRECIOS]) | No para la API ([T-PRECIOS]) | No; puede cobrar por documento ([S-TYC]) |
| Calidad de la documentación | Buena (OpenAPI), con contradicciones | Regular (wiki) | Buena y clara, pero sin DEE | Regular (colección Postman) | No pude leerla | Buena para contabilidad, incompleta (catálogos, PDF, webhooks), sin DEE |

Descartado: **Facture**. Su página de documentos equivalentes redirige hoy a `estela.com` ([FA]) y no encontré documentación pública de API ni confirmé el cambio de nombre.

## 4. Requisitos previos (lo que tramita cada restaurante)

Con Alegra ([A-HAB], guía de DEE POS). **VALIDAR con contador.**

1. Estar registrado como facturador electrónico en la DIAN.
2. En el portal de habilitación, en «Documentos equivalentes», elegir software de proveedor tecnológico, escoger Soluciones Alegra S.A.S. y asociar. Anotar el código del set de pruebas (TestSetId).
3. El set de pruebas son 30 documentos equivalentes y 10 notas de ajuste; Alegra los envía con `POST /test-sets` y `type: "pos"` ([A-TESTSET]).
4. Pedir en Muisca la numeración «D.E. / P.O.S.» (formato 1302). La resolución empieza por 1876.
5. Esperar al menos una hora y asociar el prefijo al proveedor en «Facturando Electrónicamente».
6. Para factura electrónica: habilitación y numeración propias (es un trámite distinto). Para factura, el set es `type: "invoices"` ([A-COMPANIA]).

Certificado digital: con Alegra se puede usar el de Alegra (`useAlegraCertificate: true`) o subir el propio ([A-CREAR]). Con Factus cuesta $130.000 al año ([F-FAQ]).

Alta de un restaurante en Faro (multirestaurante): `POST /companies` con `name`, `identification`, `dv` y `useAlegraCertificate`; después el set de pruebas y sus resoluciones ([A-CREAR], [A-COMPANIA]). Se puede automatizar, pero los pasos en los portales de la DIAN los hace el contribuyente.

Si el restaurante ya tiene numeración electrónica con otro proveedor, la guía de Alegra dice que se puede conservar, quitando la asociación anterior ([A-HAB]). **VALIDAR** que no se crucen consecutivos al migrar.

## 5. Ambientes

| Proveedor | Pruebas | Producción |
|---|---|---|
| Alegra ([A-ENTORNOS]) | `https://sandbox-api.alegra.com/e-provider/col/v1` | `https://api.alegra.com/e-provider/col/v1` |
| The Factory HKA, emisión REST ([H-URLS]) | `https://demoemision21-api.thefactoryhka.com.co` | `https://emision21-api.thefactoryhka.com.co` |
| Factus ([F-AUTH]) | `https://api-sandbox.factus.com.co` | `https://api.factus.com.co` |
| Plemsi ([P-API]) | `https://pruebas.plemsi.com` | No documentado en lo leído |

Cómo conseguir el acceso:

- **Alegra:** el token lo entrega Alegra; la página de autenticación remite a registrarse en su página de API ([A-AUTH]). No encontré el proceso ni el costo. En sandbox, los documentos se rechazan si el NIT emisor no está habilitado y asociado; para pruebas la documentación sugiere usar el NIT de Alegra con un prefijo único ([A-ENTORNOS]).
- **The Factory HKA:** formulario o portal demo; los tokens se ven en el portal ([H-CASA], [H-FAQ]).
- **Factus:** sandbox público gratis; privado al comprar paquete ([F-FAQ]).

## 6. Endpoints y webhooks (Alegra, el recomendado)

Autenticación: `Authorization: Bearer <token>` ([A-AUTH]). El token solo debe vivir en el Worker, nunca en el hub ni en el navegador.

| Método y ruta | Para qué | Campos principales |
|---|---|---|
| `POST /companies` | Alta de un restaurante | `name`, `identification`, `dv`, `useAlegraCertificate`, `webhooks` ([A-CREAR]) |
| `POST /test-sets` | Habilitación | `type` (`pos`, `invoices`), `governmentId`, `company.id` ([A-TESTSET]) |
| `GET /resolutions/{nit}` | Numeración autorizada (solo producción) | Rango, prefijo, fechas, `technicalKey`; no da el siguiente número ([A-RES]) |
| `POST /equivalent-documents/pos` | Emitir DEE POS | Obligatorios: `number`, `resolution`, `company`, `items`, `totalAmounts`, `payments`. Opcionales: `customer` (sin él es consumidor final), `discountsAndCharges`, `cashRegister`. `documentType: "07"` solo para contingencia, con `additionalDocumentReference` ([A-POS]) |
| `GET /equivalent-documents` | Buscar tras una respuesta perdida | Filtros `type`, `prefix`, `number`, `status`, `legalStatus`; sin filtro por fecha ([A-LISTA]) |
| `POST /adjustment-note-equivalent-documents` | Anular o corregir un DEE | `number`, `documentReference`, `discrepancy.responseCode` (1 a 5), `company`, `items`, `totalAmounts`, `payments` ([A-AJUSTE]) |
| `POST /invoices` | Factura electrónica | `documentType`, `number`, `resolution`, `company`, `customer`, `items`, `totalAmounts`, `payments`. Contingencia es `04` (en Alegra `03` es mandato) ([A-FACTURA]) |
| Nota crédito de factura | Anular o devolver | Existe ([A-INDICE]); ruta y campos no leídos (página truncada) ([A-NC]) |

**Respuesta del DEE POS** ([A-POS]): `id`, `date`, `status`, `legalStatus`, `cude`, `prefix`, `number`, `fullNumber`, `governmentResponse`, `qrCodeContent`, `errors` y enlaces a XML, AttachedDocument y ZIP (vencen a los 60 minutos; el ZIP puede tardar hasta un minuto). Faro debe guardar el XML, no el enlace. Para imprimir, el CUDE y el texto del QR vienen de Alegra.

**Estados** ([A-POS]):

- `status`: `REGISTERED`, `WAITING_RESPONSE`, `FAILED`, `SENT`.
- `legalStatus`: `ACCEPTED`, `ACCEPTED_WITH_OBSERVATIONS`, `REJECTED`.

**Si se corta la respuesta** ([A-POS], [A-AJUSTE]):

1. Reintentar con la misma `Idempotency-Key` (UUID v4; Faro debe guardarla junto al documento antes de enviar) y el mismo cuerpo.
2. `409 IDEMPOTENCY_REQUEST_IN_PROGRESS`: esperar unos segundos.
3. `409 IDEMPOTENCY_OUTCOME_INDETERMINATE`: consultar el documento antes de usar una llave nueva.
4. `422`: la llave se reutilizó con otro cuerpo.
5. `Idempotent-Replayed: true`: es una respuesta guardada; confirmar el estado con `GET` o el webhook.

Las llaves duran 7 días. La idempotencia de `POST /invoices` y notas crédito no quedó confirmada ([A-FACTURA]).

**Webhooks** ([A-WH], [A-WH-DEE]):

- Se configuran por compañía con `url`, `headers` propios y `status`.
- `equivalentDocuments.emissionFinished` cubre también las notas de ajuste; el cuerpo trae `type`, `id`, `status`, `legalStatus`, `governmentResponse`, `errors`.
- **Firma:** no documentada. Usar un secreto en un encabezado propio y confirmar siempre con `GET`.
- **Reintentos y tiempos de espera:** no documentados. Hace falta además un proceso periódico que consulte los pendientes.

**Errores de la DIAN:** en mantenimiento responde `503` con código `GE503` y hay que reenviar después ([A-MANT]). `EPR500` y `EPR503` son fallas de comunicación con la DIAN y se recomienda reintentar ([A-ERR]).

## 7. Sin internet: ¿puede el hub imprimir un tiquete numerado y transmitirlo después?

**Sí, pero solo como documento equivalente de contingencia en papel, no como DEE normal. VALIDAR con contador.**

Lo que exige la norma:

- Si por un inconveniente tecnológico no se puede generar o transmitir, el documento equivalente se puede expedir **físico**, con los requisitos de los arts. 19 y 20 de la Res. 165, **sin** los numerales 10, 11, 12, 13 y 15 del art. 19 (software, CUDE, QR, firma y anexo) ([D-165], art. 21).
- El XML se genera y transmite **máximo 48 horas** después de superado el inconveniente; hay que conservar la prueba de la falla ([D-165], art. 37; [D-9544]).
- El Concepto 9544 de 2024 incluye las fallas de internet, los cortes de luz y los daños de equipos ([D-9544]).
- Solo aplica a quien esté debidamente habilitado ([D-165], art. 37; [D-9544]).
- Si la falla es de la DIAN, también hay 48 horas desde que se restablece el servicio ([D-165], art. 37).

Lo que queda abierto:

- **Numeración del tiquete de contingencia:** no encontré si sale del mismo rango POS o de uno aparte para el DEE. Para factura es un documento de papel o talonario; Plemsi exige numeración `CONT` registrada aparte para facturas de contingencia ([P-API]). No extrapolar al DEE.
- **Cómo lo recibe el proveedor:** Alegra usa `documentType: "07"` con la referencia al documento físico ([A-POS]); The Factory HKA tiene códigos de contingencia 07 y 08 ([H-TABLAS]).
- **Fecha:** la solicitud del DEE POS de Alegra no tiene campo de fecha de emisión; la pone Alegra ([A-POS]). La venta original solo iría en la referencia de contingencia. Hay que confirmarlo.

Diseño que se desprende (propuesta, no norma):

1. Con internet: hub, Worker, proveedor, y se imprime con CUDE y QR. Ningún proveedor publica tiempos de respuesta, así que hace falta un tiempo máximo de espera tras el cual se imprime en contingencia. Un tiempo de espera agotado no prueba que el documento no exista: primero consultar, para no emitir dos veces la misma venta.
2. Sin internet: el hub numera, imprime «documento de contingencia» sin CUDE ni QR y lo encola; al volver, la nube transmite con `07` dentro de las 48 horas, con alerta antes de vencer.
3. Un solo dueño del consecutivo por prefijo (el hub de esa caja), y un prefijo por caja.

## 8. Limitaciones

- No encontré tiempos de respuesta ni acuerdos de servicio de la API de Alegra, ni límites de uso.
- El INC se indica como impuesto `04`; la propina va fuera de su base (**VALIDAR con contador**). No hay en ninguna fuente leída un campo de propina para DEE POS. Un cargo a nivel de documento parece no alterar la base de las líneas, pero es una inferencia mía. Además, en el DEE POS de Alegra `reasonCode` solo admite `00` y `01`, descritos como descuentos ([A-POS]).
- Los plazos deben quedar configurables.
- El DIAN no publica en lo leído una interfaz estándar entre el software y el proveedor: cada adaptador es distinto.

## 9. Lo que el dueño debe pedir o contratar

**Antes de decidir**

1. ~~Revisar la [lista vigente de la DIAN][D-ZIP]~~ Hecho el 22-dic-2026 (Excel con corte 30-nov-2026): aparecen Alegra (900559088), The Factory HKA (900390126), Siigo y Dataico. No aparecen Factus ni Plemsi, buscados por nombre.
2. Pedir a Alegra Proveedor Electrónico, por escrito:
   - Precio por documento o paquete para una casa de software con muchos NIT, y si hay mínimo, costo de entrada o vencimiento de documentos.
   - Costo del certificado digital por NIT.
   - Token de sandbox y condiciones para producción.
   - Contrato de encargado de tratamiento de datos personales y plazo de conservación de XML.
   - Respuestas a las preguntas de la sección 10.
3. Pedir la misma cotización a The Factory HKA (alianza de casas de software).

**Para el piloto, con el contador**

4. Confirmar si emitirá DEE POS, factura o ambos; su calidad tributaria y tarifa de INC.
5. RUT actualizado, habilitación como facturador y como emisor de DEE POS, resoluciones POS y de factura (un prefijo por caja) y lo necesario para contingencia.
6. Si ya factura electrónicamente, decir con qué proveedor y prefijos.

## 10. Preguntas abiertas

**Para el proveedor**

1. ¿Cómo se envía la propina en el DEE POS y en la factura para que quede fuera de la base del INC, y entra en el total?
2. En contingencia `07`: ¿qué numeración lleva el documento físico y cuál el XML? ¿Qué fecha queda?
3. ¿Se puede transmitir un documento con la fecha y hora de la venta, hechas en el local?
4. ¿Tiempo típico y máximo de respuesta del `POST` del DEE POS? ¿Devuelve CUDE y QR si la DIAN está lenta o caída?
5. ¿Límites de uso por token o por compañía?
6. ¿Firma, reintentos y direcciones de origen de los webhooks?
7. ¿`Idempotency-Key` funciona en facturas y notas crédito?
8. ¿Código de `type` para buscar DEE POS y nota de ajuste en `GET /equivalent-documents`?
9. ¿El set de pruebas y la habilitación del DEE POS exigen antes la de factura?
10. ¿La compañía asociada se puede dar de baja o exportar sus XML si el restaurante cambia de proveedor?

**Para el contador**

1. ¿Numeración y marca del documento de contingencia del DEE POS?
2. ¿Qué evidencia de la falla se guarda y si hay que reportarla a la DIAN?
3. ¿Cómo se registra y muestra la propina?

**Para el dueño de Faro**

1. ¿Cada restaurante paga sus documentos o Faro compra una bolsa y la cobra dentro del plan?
2. ¿Molesta depender de un proveedor que también vende POS?
3. ¿Cuántos documentos al mes por restaurante se esperan? Sin eso no se puede comparar precios.

## 11. Enlaces (consultados el 22 de diciembre de 2026)

**DIAN y normograma**

- [D-2020] Lista de proveedores tecnológicos, corte 9-sep-2020 (desactualizada)
- [D-ZIP] Lista vigente, enlazada desde el [micrositio de proveedores tecnológicos](https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/proveedores-tecnologicos/) (leída el 22-dic-2026)
- [D-165] Resolución 165 de 2023, arts. 21 y 37 (compilada después en la Res. 227 de 2025)
- [D-9544] Concepto DIAN 9544 de 2024

**Alegra:** [A-INDICE], [A-AUTH], [A-ENTORNOS], [A-COMPANIA], [A-CREAR], [A-HAB], [A-TESTSET], [A-RES], [A-POS], [A-LISTA], [A-AJUSTE], [A-FACTURA], [A-NC], [A-WH], [A-WH-DEE], [A-ERR], [A-MANT]

**The Factory HKA:** [H-CASA], [H-URLS], [H-GEN], [H-METODOS], [H-TABLAS], [H-TOKEN], [H-FAQ]

**Factus:** [F-WEB], [F-DOC], [F-AUTH], [F-CREAR], [F-CAMPOS], [F-LIM], [F-FAQ]

**Plemsi:** [P-WEB], [P-API], [P-PRECIOS]

**Dataico:** [T-API], [T-PRECIOS]

**Siigo:** [S-AUTH], [S-PARTNER], [S-CRED], [S-IDEM], [S-ERR], [S-FV], [S-NC], [S-TIPOS], [S-WH], [S-POS], [S-TYC] (el resto está en [siigo.md](siigo.md))

**Facture:** [FA]

[D-2020]: https://www.dian.gov.co/impuestos/factura-electronica/Documents/Proveedores_tecnologicos_autorizados_DIAN.pdf
[D-ZIP]: https://www.dian.gov.co/impuestos/factura-electronica/Documents/Proveedores-habilitados-30112026.zip
[D-165]: https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0165_2023.htm
[D-9544]: https://normograma.dian.gov.co/dian/compilacion/docs/oficio_dian_9544_2024.htm

[A-INDICE]: https://e-provider-docs.alegra.com/llms.txt
[A-AUTH]: https://e-provider-docs.alegra.com/docs/autenticaci%C3%B3n
[A-ENTORNOS]: https://e-provider-docs.alegra.com/docs/entornos.md
[A-COMPANIA]: https://e-provider-docs.alegra.com/docs/gu%C3%ADa-creaci%C3%B3n-de-una-compa%C3%B1%C3%ADa-asociada.md
[A-CREAR]: https://e-provider-docs.alegra.com/reference/createcompany.md
[A-HAB]: https://e-provider-docs.alegra.com/docs/gu%C3%ADa-del-proceso-de-habilitaci%C3%B3n-en-la-dian-documento-equivalente-pos-electr%C3%B3nico.md
[A-TESTSET]: https://e-provider-docs.alegra.com/reference/createtestset.md
[A-RES]: https://e-provider-docs.alegra.com/reference/getresolutions.md
[A-POS]: https://e-provider-docs.alegra.com/reference/createequivalentdocumentpos
[A-LISTA]: https://e-provider-docs.alegra.com/reference/getequivalentdocuments.md
[A-AJUSTE]: https://e-provider-docs.alegra.com/reference/createadjustmentnoteequivalentdocument.md
[A-FACTURA]: https://e-provider-docs.alegra.com/reference/createinvoice.md
[A-NC]: https://e-provider-docs.alegra.com/reference/createcreditnote.md
[A-WH]: https://e-provider-docs.alegra.com/docs/webhooks.md
[A-WH-DEE]: https://e-provider-docs.alegra.com/docs/webhook-equivalentdocumentemissionfinished.md
[A-ERR]: https://e-provider-docs.alegra.com/docs/errores.md
[A-MANT]: https://e-provider-docs.alegra.com/docs/mantenimientos-dian.md

[H-CASA]: https://thefactoryhka.com.co/casa-de-software/
[H-URLS]: https://felcowiki.thefactoryhka.com.co/index.php/Tips_Urls_de_Emisi%C3%B3n
[H-GEN]: https://felcowiki.thefactoryhka.com.co/index.php/Generalidades_-_Indice_Manual_Integraci%C3%B3n_Directa
[H-METODOS]: https://felcowiki.thefactoryhka.com.co/index.php/M%C3%A9todos_Servicio_Emisi%C3%B3n_Web_TFHKA_-_Indice_del_Manual_Integraci%C3%B3n_Directa_HKA_Documentos_Equivalentes_Electr%C3%B3nicos
[H-TABLAS]: https://felcowiki.thefactoryhka.com.co/index.php/Tablas_de_c%C3%B3digos_de_propiedades_para_emisi%C3%B3n_de_Documentos_Equivalentes_Electr%C3%B3nicos_-_Indice_del_Manual_Integraci%C3%B3n_Directa_HKA_Documentos_Equivalentes_Electr%C3%B3nicos
[H-TOKEN]: https://felcowiki.thefactoryhka.com.co/index.php/Generalidades_-_Indice_Manual_Integraci%C3%B3n_Directa
[H-FAQ]: https://felcowiki.thefactoryhka.com.co/index.php/Preguntas_Frecuentes_de_Integraci%C3%B3n_con_servicio_Web_(Val._Previa)

[F-WEB]: https://www.factus.com.co/
[F-DOC]: https://developers.factus.com.co/
[F-AUTH]: https://developers.factus.com.co/autenticacion/auth/
[F-CREAR]: https://developers.factus.com.co/facturas/crear-y-validar/
[F-CAMPOS]: https://developers.factus.com.co/facturas/descripcion-de-campos/
[F-LIM]: https://developers.factus.com.co/limite-de-request
[F-FAQ]: https://developers.factus.com.co/buenas-practicas/preguntas-frecuentes/

[P-WEB]: https://plemsi.com/
[P-API]: https://documenter.getpostman.com/view/15737545/UVJbJHv7
[P-PRECIOS]: https://plemsi.com/precios-facturacion-electronica/

[T-API]: https://api-facturacion-electronica.dataico.com/
[T-PRECIOS]: https://www.dataico.com/planes-y-precios

[S-AUTH]: https://developers.siigo.com/docs/siigoapi/autenticacion/autenticacion
[S-PARTNER]: https://developers.siigo.com/docs/siigoapi/partner-id/
[S-CRED]: https://siigonube.portaldeclientes.siigo.com/generar-credenciales-api/
[S-IDEM]: https://developers.siigo.com/docs/siigoapi/idempotencia/
[S-ERR]: https://developers.siigo.com/docs/siigoapi/manejo-de-errores/
[S-FV]: https://developers.siigo.com/docs/siigoapi/invoice/1-create-invoice/
[S-NC]: https://developers.siigo.com/docs/siigoapi/credit-note/1-create-credit-note
[S-TIPOS]: https://developers.siigo.com/docs/siigoapi/catalog/6-ge-types-of-receipt/
[S-WH]: https://developers.siigo.com/docs/siigoapi/webhooks/1-create-webhook
[S-POS]: https://www.siigo.com/sistema-pos/
[S-TYC]: https://asset-latam-co-pd-acdqdgdseze4arh4.a03.azurefd.net/wordpress/2024/06/Condiciones-de-uso-de-Siigo-Nube-V.7-02-2024.pdf

[FA]: https://www.facture.co/documentos-equivalentes
