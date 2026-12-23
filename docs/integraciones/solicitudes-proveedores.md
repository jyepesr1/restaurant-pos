# Mensajes para pedir información (Fase 2)

Listos para copiar y enviar. Los envía el dueño de Faro desde su correo. Ninguna clave ni token se manda por correo ni por chat: cuando lleguen, se guardan en un gestor de contraseñas.

## 1. Alegra Proveedor Electrónico y The Factory HKA

El mismo mensaje sirve para los dos. Con dos cotizaciones se puede comparar.

- **Alegra:** pídelo para **«Proveedor Electrónico» (la API)**, no para el programa de contabilidad ni su POS.
- **The Factory HKA:** entra por su página de [casas de software](https://thefactoryhka.com.co/casa-de-software/).

> **Asunto:** Cotización de API de facturación electrónica para un software POS con varios restaurantes
>
> Hola. Desarrollo un software POS para restaurantes en Colombia y quiero integrar la facturación electrónica por API: documento equivalente electrónico tiquete POS, factura electrónica de venta, notas de ajuste y notas crédito. Un solo contrato mío atendería a muchos restaurantes, cada uno con su NIT.
>
> Les pido, por favor:
>
> 1. Precio por documento o por paquete, si hay mínimo mensual o costo de entrada, y si los documentos vencen.
> 2. Costo del certificado digital por cada NIT.
> 3. Acceso al ambiente de pruebas y requisitos para pasar a producción.
> 4. Cómo se da de alta y de baja cada restaurante, y si puede llevarse sus XML.
> 5. Cómo se envía la propina voluntaria para que quede fuera de la base del impuesto al consumo.
> 6. Cuánto tarda en responder la emisión, y si devuelve CUDE y QR cuando la DIAN está lenta o caída.
> 7. En contingencia por falta de internet en el local: qué numeración lleva el documento impreso, cuál el transmitido, y si conserva la fecha y hora de la venta.
> 8. Límites de uso de la API, y firma y reintentos de los webhooks.
> 9. Contrato de tratamiento de datos personales y tiempo de conservación de los XML.
>
> Gracias.

## 2. Bold

> **Asunto:** Integrar el datáfono Smart Pro con un software POS
>
> Hola. Desarrollo un software POS para restaurantes y quiero enviar los cobros al datáfono Smart Pro con la API Integrations.
>
> 1. ¿Un comercio puede entregarle sus llaves de «API datáfono» a un software de terceros para que las guarde y las use en su nombre? Necesito la confirmación por escrito. ¿Tienen un programa para integradores?
> 2. Si se envía dos veces un cobro con la misma referencia, ¿se cobra una sola vez?
> 3. ¿Cuándo vence un cobro que nadie atiende en el datáfono? ¿Se puede cancelar?
> 4. ¿El webhook avisa también las ventas que el cajero digita a mano en el Smart Pro, y las anulaciones?
> 5. ¿El cobro puede abrir solo en el datáfono, sin que el cajero toque la notificación?
>
> Gracias.

**También sirve conseguir** un reporte de ventas en Excel descargado de Bold que tenga alguna propina y una anulación. Antes de compartirlo, revisa que no tenga datos de clientes.

## 3. Contador de La Spritzzería

> Vamos a cambiar de Vendty a otro POS y necesito confirmar:
>
> 1. ¿Emitimos hoy documento equivalente POS, factura electrónica o los dos? ¿Con qué prefijos y resoluciones, y cuándo vencen?
> 2. ¿Somos responsables del impuesto al consumo del 8 %? ¿Hay productos con IVA o exentos?
> 3. Para el cambio, ¿pedimos una resolución y un prefijo nuevos, o se sigue con los actuales?
> 4. Si se cae el internet, ¿cómo debemos numerar y marcar el documento de contingencia, y qué prueba de la falla se guarda?
> 5. ¿Cómo se muestra y se registra la propina?
> 6. ¿Está bien valorar el inventario con costo promedio ponderado? ¿Cómo se tratan las cortesías y el consumo del personal?
> 7. Llevamos la contabilidad en Siigo. ¿Sirve que el POS mande un comprobante contable con el resumen de cada día o de cada cierre de caja? ¿Con qué comprobante, cuentas y terceros?
> 8. ¿Cómo llegan hoy a Siigo las ventas de Vendty y las compras a proveedores?
> 9. ¿Cómo se registran las comisiones y retenciones de los datáfonos?
> 10. ¿Podemos emitir el tiquete POS electrónico en modalidad de «software propio», con la API de una empresa que no está en la lista de proveedores tecnológicos de la DIAN y que guarda nuestro certificado de firma?
> 11. ¿Podemos emitir factura electrónica a consumidor final en todas las ventas, en lugar del tiquete POS electrónico? ¿Pide usted la resolución de factura y la numeración de contingencia?
> 12. ¿El costo de los insumos se registra con IVA o sin IVA?
> 13. ¿El costo promedio se lleva por bodega o uno solo por sede?
> 14. ¿Se puede revalorar lo que ya hay al corregir un costo mal escrito? ¿Y cuando llega una compra y la existencia estaba en negativo?
> 15. ¿Cómo se registran los insumos que se gastan en «consumo interno» y los que «se dañaron»? ¿Qué soporte hay que guardar?
> 16. Cuando se anula un plato que no se alcanzó a preparar, los insumos vuelven al inventario. ¿A qué costo: al que tenían cuando se envió o al costo promedio de hoy? (Hoy usamos el promedio del momento.)
> 17. Si se vende un plato antes de haber escrito cuánto cuesta uno de sus insumos, esa venta queda con costo $0. ¿Se deja así y se informa aparte, o hay que ponerle el costo cuando se conozca?
> 18. ¿Las cortesías se deben separar de las ventas al descontar el inventario (otra cuenta u otro documento)? Hoy las dos salen como consumo.

## 4. Siigo

Sirve para la contabilidad, no para emitir el tiquete POS ([investigación](siigo.md)). Antes de escribirles, mira en Siigo qué plan tienen y si aparece **«Credenciales de integración»**. No copies ni envíes esas credenciales.

> **Asunto:** Enviar ventas desde un software POS a Siigo Nube por API
>
> Hola. Mi restaurante lleva la contabilidad en Siigo Nube y desarrollo el software POS que usamos. Quiero enviar por API un comprobante contable con el resumen diario de ventas. Las facturas las emitiría otro proveedor.
>
> 1. ¿Mi plan incluye la API? ¿Tiene algún costo adicional?
> 2. Sus condiciones limitan usar la API para replicar funciones de Siigo. ¿Me confirman por escrito que este uso está permitido, y que puedo ofrecerlo a otros restaurantes que también usen Siigo?
> 3. ¿Cómo se registra una venta ya facturada con otro proveedor, sin volver a enviarla a la DIAN?
>
> Gracias.
