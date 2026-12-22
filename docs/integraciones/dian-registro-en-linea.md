# Facturación electrónica sin hablar con un vendedor

**Consultado:** 22-dic-2026. El dueño pidió proveedores con registro y API en línea, porque escribirles es demorado. Completa la [comparación de proveedores](dian-proveedores.md).

## Respuesta para empezar con un solo restaurante

**Sí se puede, y todo en línea: [Invopop](https://www.invopop.com/pricing).** Se abre una cuenta, se prueba gratis y se pasa a producción desde su consola ([pasos][I-LIVE]). Emite por medio de Alegra, que está habilitada por la DIAN ([registro][I-REG]). También sirve para muchos restaurantes con una sola cuenta.

| | **Invopop (con Alegra)** | **Plemsi (ECA)** | **Alegra normal** |
|---|---|---|---|
| Habilitado por la DIAN | Sí, a través de Alegra | Sí, ECA, NIT 860517022 | Sí |
| Todo en línea | **Sí** | No: formulario, contrato de mandato y token pedido a soporte | Sí, con prueba gratis |
| Pruebas | Gratis | Sí, con token | Sin ambiente de pruebas documentado |
| Documento | Factura electrónica a consumidor final; **no** tiquete POS ([preguntas][I-FAQ]) | Tiquete POS y su nota | Factura; el tiquete POS se menciona, sin ejemplo |
| Impuesto al consumo | Sí ([preguntas][I-FAQ]) | Sin ejemplo | Sin confirmar |
| Venta sin internet | Documentada: papel con numeración de contingencia y 48 horas ([guía][I-FACT]) | Solo para factura | No documentado |
| 1.500 cuentas al mes | 140 € (unos $512.000) | $115.000 (hasta 2.000) | $139.900 (ventas hasta $180 millones al mes) |
| Riesgo principal | Precio en euros | Invopop dejó de usarlo y lo cambió por Alegra | Sus [términos][A-TERM] prohíben productos que compitan con Alegra, y Faro es un POS |

**Cómo se calcula Invopop:** cada factura gasta 6 créditos (guardar 1 y enviar a la DIAN 5) y cada restaurante registrado suele gastar 100 al mes ([precios][I-PRECIO]). El primer país no se cobra. 1.500 facturas son 9.100 créditos: el plan de 10.000. Cambio usado: 1 € = $3.658 (22-dic-2026).

**¿Factura en vez de tiquete?** La DIAN permite reemplazar el tiquete POS por factura electrónica de venta ([DIAN][D-DEE]). Validar con el contador, que además debe pedir una resolución de factura.

**Recomendación:** construir con las pruebas de Invopop y usarlo para el piloto si el costo es aceptable. Si no, Plemsi es la opción económica. Con varios restaurantes, negociar con Alegra directamente.

**Por comprobar en las pruebas:** la propina, el impuesto al consumo del 8 %, el tiempo de respuesta y que una venta de anoche no se rechace: la DIAN rechaza facturas con fecha anterior, salvo contingencia.

[I-LIVE]: https://docs.invopop.com/guides/how-to-go-live.md
[I-REG]: https://docs.invopop.com/guides/co-dian-registration.md
[I-FAQ]: https://docs.invopop.com/faq/colombia.md
[I-FACT]: https://docs.invopop.com/guides/co-dian-invoicing.md
[I-PRECIO]: https://docs.invopop.com/get-started/pricing.md
[A-TERM]: https://developer.alegra.com/docs/t%C3%A9rminos-y-condiciones-api-alegra.md
[D-DEE]: https://micrositios.dian.gov.co/sistema-de-facturacion-electronica/documento-equivalente-electronico/

## Los demás proveedores revisados

Aparte de Invopop, ninguno documenta un proceso totalmente en línea para muchos restaurantes. El más cercano es **MATIAS API**, que no está en la lista de la DIAN.

Un trámite no se evita con ningún proveedor: cada restaurante se habilita ante la DIAN, y necesita su resolución de numeración y un certificado de firma a su nombre.

| Proveedor | Pruebas en línea | Precio publicado | Muchos NIT con una cuenta | Tiquete POS por API | En la lista DIAN (30-nov-2026) |
|---|---|---|---|---|---|
| **MATIAS API** | **Sí, gratis** ([guía][M-INICIO]) | **Sí** ([casas][M-CASAS]) | **Sí** ([empresas][M-EMPRESA]) | Sí ([POS][M-POS]) | No: usa «software propio» |
| Alegra (API) | Sin confirmar: remite a registrarse, pero la página no mostró cómo | No | Sí | Sí | Sí |
| Alanube | Formulario comercial ([sitio][AL]) | No | Sí | Sí | No aparece con ese nombre |
| Dataico | Exige una reunión ([sitio][DA]) | No para la API | Parcial | Lo anuncia | Sí |
| Plemsi | Formulario; el token de la API se pide a soporte | Sí, un NIT por paquete ([precios][PL]) | Solo por WhatsApp | Sí | Sí, como ECA (NIT 860517022) |
| Factus | Credenciales por WhatsApp ([preguntas][FA]) | No | Bolsa compartida | **No** | No |
| Soenac | No documentado | No | Parcial | Sí | No |
| TorreSoftware | Compra por WhatsApp; se instala en servidor propio | Sí | Sí | Lo anuncia | No |

Nextpyme Plus no se pudo leer.

## MATIAS API

**En línea:** crear la cuenta de pruebas, confirmar el correo, sacar el token y emitir. Son 5.000 documentos por un año; las pruebas no llegan a la DIAN.

**Con una persona:** la dirección de producción se entrega al contratar ([introducción][M-INTRO]), y su propuesta habla de firmar un contrato anual. Cada restaurante valida la identidad de su titular para el certificado. Su equipo puede hacer la habilitación en la DIAN. Estiman de 2 a 4 semanas en total ([proceso][M-PROCESO]).

**Precios al año**, publicados como vigentes hasta el 31-dic-2026:

| Plan | Documentos | Precio |
|---|---|---|
| Un restaurante, certificado incluido | 8.000 | $560.000 |
| Un restaurante, certificado incluido | 15.000 | $750.000 |
| Un restaurante, certificado incluido | 30.000 | $1.140.000 |
| Casa de software, bolsa compartida | 10.000 | $400.000 |
| Casa de software, bolsa compartida | 30.000 | $630.000 |
| Casa de software, bolsa compartida | 150.000 | $2.250.000 |
| Certificado por restaurante (casa de software) | — | $104.000 |

El plan de casa de software exige al menos **3 clientes** activos durante el año; si no, pasa a plan por NIT. Lo que no se usa vence al año.

**Lo técnico que sirve a Faro**
- El consecutivo lo manda Faro. Devuelve CUDE, QR y XML firmado.
- Evita duplicados y tiene avisos (webhooks) firmados y con reintentos.
- La propina va como cargo aparte, fuera de la base del impuesto; el ejemplo es de factura, no de tiquete POS ([ejemplo][M-PROPINA]).
- El impuesto al consumo del 8 % aparece en ese mismo ejemplo de factura (`tax_id` 4). **No hay ejemplo en tiquete POS.**
- Se puede enviar la fecha y hora de la venta; no dicen cuántos días atrás aceptan.

**Riesgos**
- **No es proveedor tecnológico habilitado.** Trabaja como «software propio»: cada restaurante es el titular y el responsable directo ante la DIAN.
- **Su sitio se contradice** en su NIT, en cuánto guardan los XML (5 años o siempre), en los tipos de nota de ajuste POS y hasta en qué modalidad usan ([página][M-PROPIO]).
- Por defecto guardan el certificado de cada restaurante y pueden revocarlo por falta de pago ([términos][M-TERMINOS]). Se puede exportar.
- No documentan la contingencia sin internet para el tiquete POS.

## ¿Es válido el «software propio»?

**La modalidad existe; falta confirmar que cubra a un tercero como MATIAS.**
- La [Resolución 165 de 2023][D-165], art. 28, admite software «propio» o «adquirido» y pide registrar al fabricante.
- La [guía de la DIAN][D-GUIA] ofrece dos modos para el tiquete POS: proveedor tecnológico o software propio.
- La misma resolución exige que un proveedor tecnológico esté habilitado. No encontramos una regla expresa sobre un tercero que firma y transmite con el certificado del restaurante.

**Validar con el contador antes de producción.** Las pruebas no tienen ese riesgo, porque no llegan a la DIAN.

## Si se descarta Invopop

MATIAS API sirve para construir y probar gratis. Para producción haría falta que el contador valide su modalidad. El adaptador intercambiable del ADR-023 permite cambiar de proveedor.

[M-INICIO]: https://docs.matias-api.com/docs/sandbox/quickstart/
[M-INTRO]: https://docs.matias-api.com/docs/intro/
[M-CASAS]: https://matias-api.com/casas-de-software/
[M-EMPRESA]: https://docs.matias-api.com/docs/endpoints/company/
[M-POS]: https://docs.matias-api.com/docs/endpoints/invoices-pos/
[M-PROCESO]: https://matias-api.com/proceso-integracion/
[M-PROPINA]: https://docs.matias-api.com/docs/jsons-billing/invoice-with-tip/
[M-PROPIO]: https://matias-api.com/software-propio/
[M-TERMINOS]: https://matias-api.com/terminos/
[AL]: https://www.alanube.com/colombia/
[DA]: https://api-facturacion-electronica.dataico.com/
[PL]: https://plemsi.com/precios-facturacion-electronica/
[FA]: https://developers.factus.com.co/buenas-practicas/preguntas-frecuentes/
[D-165]: https://normograma.dian.gov.co/dian/compilacion/docs/resolucion_dian_0165_2023.htm
[D-GUIA]: https://www.dian.gov.co/impuestos/factura-electronica/Documents/Paso-a-paso-registro-y-seleccion-modo-de-operacion.pdf
