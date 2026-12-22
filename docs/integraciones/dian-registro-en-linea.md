# Facturación electrónica sin hablar con un vendedor

**Consultado:** 22-dic-2026. El dueño pidió proveedores con registro y API en línea, porque escribirles es demorado. Completa la [comparación de proveedores](dian-proveedores.md).

## Respuesta

**Para construir y probar, sí. Para producción, ninguno de los revisados documenta un proceso totalmente en línea para muchos restaurantes.** El más cercano es **MATIAS API**.

Un trámite no se evita con ningún proveedor: cada restaurante se habilita ante la DIAN, y necesita su resolución de numeración y un certificado de firma a su nombre.

| Proveedor | Pruebas en línea | Precio publicado | Muchos NIT con una cuenta | Tiquete POS por API | En la lista DIAN (30-nov-2026) |
|---|---|---|---|---|---|
| **MATIAS API** | **Sí, gratis** ([guía][M-INICIO]) | **Sí** ([casas][M-CASAS]) | **Sí** ([empresas][M-EMPRESA]) | Sí ([POS][M-POS]) | No: usa «software propio» |
| Alegra (API) | Sin confirmar: remite a registrarse, pero la página no mostró cómo | No | Sí | Sí | Sí |
| Alanube | Formulario comercial ([sitio][AL]) | No | Sí | Sí | No aparece con ese nombre |
| Dataico | Exige una reunión ([sitio][DA]) | No para la API | Parcial | Lo anuncia | Sí |
| Plemsi | Compra en línea; el paso a la API no se pudo leer | Sí, un NIT por paquete ([precios][PL]) | Solo por WhatsApp | Sí | No; dice ser de ECA SAS, que sí aparece |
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

## Recomendación

1. **Construir y probar con la cuenta gratuita de MATIAS API.** No obliga a contratar nada.
2. **Elegir para producción después de probar**, con el tiquete POS, el 8 %, la propina y la nota de ajuste funcionando.
3. **Mantener Alegra como alternativa** por estar habilitada ante la DIAN. El adaptador intercambiable del ADR-023 permite cambiar.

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
