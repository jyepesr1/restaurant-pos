# Design system de Faro

Cómo se ve Faro y por qué (ADR-014 y ADR-024). Hay **un solo look & feel** para todos los restaurantes: no existen temas ni marcas. La verdad está en el código: `src/styles.css` (tokens), `src/ui` (componentes) y `src/floor/FloorFrame.tsx` (marco). Este documento lo resume para quien diseña la próxima pantalla.

## Estilo

El de la imagen de referencia del dueño (22-dic-2026): un POS claro y sobrio, sin adornos. Superficies blancas sobre un gris muy tenue, líneas finas en lugar de sombras y mucho orden.

- La identidad de Faro vive en los detalles:
  - el verde azulado en la acción principal y en lo elegido;
  - el logo del faro;
  - la letra Inter.
- El color de estado dice qué pasa y nunca va solo: siempre con ícono y texto.

## Color

Estrategia contenida: neutros fríos y un acento. Todo par de texto y fondo cumple AA en claro y oscuro (`src/ui/contrast.test.ts`).

**Capas**

| Token | Para qué |
|---|---|
| `background` | El lienzo de la pantalla. |
| `surface` | Tarjetas, paneles, el plano. |
| `surface-2` | Lo hundido: filas que se tocan, fondos de foto. |
| `sidebar` | La barra lateral y la superior. |
| `divider` | Separadores y bordes de tarjeta. |
| `line` | Borde de botones y chips, que su texto ya identifica. |
| `border` | Borde de los campos donde se escribe (3:1). |
| `--shadow` (`shadow-float`) | Solo lo que flota sobre la pantalla: cajones y avisos. Las tarjetas no llevan sombra. |

**Tonos con significado.** Cada uno tiene `-strong` (fondo con texto blanco), `-soft` (fondo tenue) y `-text` (texto sobre el `-soft`):

| Tono | Significa |
|---|---|
| `action` | La acción principal y lo elegido. Verde azulado `#0f766e`. |
| `free` | Verde: libre, listo, pagado. |
| `progress` | Ámbar: tomando pedido, en preparación, en espera. |
| `alert` | Rojo: demora, error, lo destructivo. |
| `neutral` | Gris: lo demás. |

Una tarjeta teñida (`SOFT_TONES`) lleva la línea fina de su mismo tono (`EDGE_TONES`) y su estado en una etiqueta sólida (`Label main`).

## Letra

- **Una sola familia:** Inter Variable, empaquetada para funcionar sin internet.
- **Escala fija:**
  - 14 px lo secundario;
  - 16 px el cuerpo;
  - 18 px títulos de sección y botones grandes;
  - 20 px el título de la pantalla;
  - 24 a 36 px cifras grandes.
- Nada por debajo de 14 px.
- Cifras de dinero y tiempo en `.figures` (dígitos del mismo ancho).
- Títulos en peso 600; el peso 700 es solo para cifras de dinero. El espacio entre letras (`-0.011em`) va en el `body`.

## Formas

- **Esquinas:** `rounded-lg` en controles y avisos, `rounded-xl` en tarjetas y paneles, `rounded-t-2xl` en los cajones del celular, `rounded-full` en etiquetas, avatares y fotos de producto.
- **Elegir** (`src/ui/Options.tsx`, `src/ui/Tabs.tsx`):
  - lo elegido se ve por el borde, el fondo suave y el ✓, nunca solo por el color;
  - las pestañas son texto con subrayado y peso, y dicen cuántos hay cuando sirve; van en una línea que se desliza;
  - los medios de pago son botones con el ícono sobre el nombre (`shape="tile"`).
- **Táctil:** todo lo que se toca mide al menos 48 × 48 px; los botones grandes, 56.
- **Íconos:** de trazo, en `src/ui/icons.tsx`, del mismo grosor; nunca emoji.

## Marco (`FloorFrame`)

- **Caja (≥ 1024 px):** barra lateral de 256 px con el logo de Faro y el nombre del restaurante, quién entró y las secciones agrupadas (Servicio, Administración) según sus permisos. Salir va abajo.
- **Tablet (768 a 1023 px):** la misma barra, solo con íconos (80 px).
- **Celular:** barra superior con menú; la barra lateral se abre como cajón desde la izquierda.
- **Barra superior:** título de la pantalla, conexión y pendientes, acciones de la pantalla y modo oscuro. En el celular cabe en una fila: «Solo red local» se abrevia «Local», y el modo oscuro va en el menú.
- **Lo que no se aplicó** (tarea 1.7b): una franja roja al pie de la barra superior (es parte de ella, así que no se va al bajar), en todas las pantallas (`alert-soft` con borde superior `alert-strong`, ícono de advertencia, «No se aplicó (lo hizo Ana)» y el texto), con lo que este equipo hizo y el PC de caja guardó sin aplicar. **De a uno**: si hay varios dice «1 de 3» y al tocar «Entendido» sale el siguiente en el mismo lugar (el foco se queda en la franja). No se va solo (no es un aviso de 5 s): es dinero que quizá haya que devolver. Vuelve si se cierra la app sin tocarlo, y se quita solo si el PC de caja (restaurado de un respaldo) al final sí lo aplicó. Tras un cobro o una anulación de pago que no se aplicó, la cuenta dice «No se cobró: la cuenta ya estaba cerrada. Mira el aviso de arriba.» («No se anuló el pago…» para una anulación) y el foco va a la franja.

## Avisos (`src/ui/toasts.tsx`)

Salen abajo y se van solos: a los 5 s lo hecho, a los 10 s un error. El tiempo se detiene mientras el dedo, el mouse o el foco están encima. Hay dos:

- **Hecho** (`notify`): fondo oscuro con ✓. Puede llevar «Deshacer» o un botón que lleva a otra pantalla. El lector de pantalla lo lee cuando termina lo que está diciendo.
- **No se hizo** (`notify.error`): fondo rojo (`alert-strong`) con el ícono de advertencia. Es para lo que falló y para lo que no se puede hacer ahora («Gin está agotado», «Una línea lleva hasta 99»). El lector de pantalla lo lee de inmediato (`role="alert"`).

En el celular van encima de la barra de abajo, también cuando tiene dos filas. Con un panel lateral abierto se ven y se leen, pero el botón que actúa detrás del panel espera a que se cierre. El «Deshacer» de algo hecho en el mismo panel sí funciona.

## Panel del dueño en la nube (`panel.html`, tarea 1.11c)

Es otra entrada de la app, con su propio marco (`src/panel/PanelFrame.tsx`) y sin barra lateral:

- **Barra superior:**
  - el logo de Faro, el nombre del restaurante y, debajo, quién entró;
  - modo oscuro;
  - «Salir», con texto visible también en el celular.
- **Celular (< 768 px):** las secciones van en una **barra inferior fija**, al alcance del pulgar:
  - **Hoy · Salón · Cocina · Alertas · Más**, con ícono y texto, de 56 px de alto («Más» abre Caja y Reportes en un cajón; cada pestaña muestra solo si el rol tiene su permiso);
  - un nombre largo se corta (`truncate`) en vez de empujar las otras pestañas fuera de la pantalla;
  - respeta la zona segura del teléfono (`env(safe-area-inset-bottom)`);
  - el contenido deja espacio abajo para que la barra no lo tape.
- **Desde 768 px:** las mismas secciones van como pestañas de texto en una fila propia debajo del encabezado y la barra inferior desaparece. Es **una sola línea** (`ScrollRow`): si no caben, se desliza hacia los lados, con la sección actual a la vista. Solo queda fija la barra superior; la fila se va al bajar, para no tapar el contenido.
- **Estado de los datos:** un bloque `rounded-lg` arriba de las cifras (no una pastilla: en el celular angosto el texto largo se parte bien):
  - «Actualizado 9:41 p. m.» en neutro;
  - «Faltan N datos del local por llegar» en ámbar;
  - «Sin noticias del restaurante desde…» con una segunda línea («Puede que la caja esté apagada o sin internet. Las cifras son de las 9:38 p. m.»), o «Sin conexión a internet: no llegan datos del restaurante», en rojo, con la nube tachada y las cifras fechadas («Ventas hasta las 9:38 p. m.»);
  - cuando la lectura falla, «Intentar ahora» (48 px) en el mismo bloque;
  - antes de la primera respuesta, «Leyendo…» y, a los 5 s, «Tarda más de lo normal»; si falla, el aviso va una sola vez (sin la línea de estado encima).
- **«En vivo»:** pequeño y en gris junto al título: «En vivo» con un punto del color del texto, «Conectando…» o «Se actualiza cada 15 s». Nunca en verde (verde es libre y listo).
- **Alertas:** cada fila lleva su tipo en palabras («Anulación», «Cortesía», «No aplicado»…). Rojo para lo que sacó dinero, descuadró la caja o es dinero que el PC de caja no aplicó; ámbar, «para revisar», para descuentos, cortesías y cuentas reabiertas. Una leyenda arriba de la lista lo dice.
- **Comparación con el mismo día de la semana pasada a la misma hora:** flecha y porcentaje. La subida va en verde; la bajada, en neutro con su flecha (no es una alarma).

## Pantallas

- **Salón:**
  - pestañas de zona;
  - 3D, Plano o Lista en un control de tres (`FloorViewSwitch`);
  - leyenda de estados con cuántas mesas hay de cada uno;
  - el plano con sus sillas (`Seats`), mesas teñidas del color de su estado;
  - en 3D (`plan3d`, ADR-025), madera y luz para el mobiliario, y el color de estado solo en las sillas, el piso alrededor de la mesa y su etiqueta. Los textos van siempre en etiquetas de la página, nunca dentro del dibujo; debajo, «Girar» y «Acercar»;
  - a la derecha (abajo en el celular), los pedidos abiertos en tarjetas del color de su estado y los botones de pedidos sin mesa.
- **Toma de pedido:**
  - en el computador de la caja (≥ 1024 px), arriba de la carta, los pedidos abiertos en tarjetas (`OrderCard`): se pasa de uno a otro con un toque. En tablet y celular no salen;
  - las categorías como pestañas de texto con cuántos productos tienen;
  - desde la tablet, tarjetas con la foto redonda (o el ícono de su estación), el nombre, el precio en negrita y − N +;
  - «−» quita una unidad de quien está elegido en «Para»; si puede ser más de una línea (tamaños, opciones, personas), pregunta cuál (`TakeOnePanel`);
  - en el celular, filas: foto, nombre, precio y el «+» bajo el pulgar;
  - el panel del pedido a la derecha con productos, total y «Enviar N» (N en unidades). Con notas o cambios hechos después del primer envío, el botón lleva una segunda línea más pequeña: «Enviar 3» y «+ 1 cambio», o «Enviar» y «2 cambios» si no hay productos nuevos;
  - en el celular, la barra de abajo lleva «Pedido» y el botón de lo que sigue: «Enviar», «Marchar», «Entregar N» o «Cuenta». Mientras ese botón es «Marchar» o «Entregar N» y ya se puede cobrar, «Cuenta» va en su propia fila encima (decisión del dueño, 22-dic-2026);
  - arriba del panel, en una franja hundida (`surface-2`) y con controles de borde `line` (`rounded-lg`), lo que es del pedido y no un producto: personas con − y +, «Mesa y pedido» y «Nota del pedido» (o «Cambiar nota», con la nota en un recuadro punteado debajo). Después, el rótulo «Productos» y la lista, cuyas filas solo llevan separador;
  - cada línea sin enviar dice «Toca para nota»; su panel trae cantidad, persona y nota (para una sola unidad se escribe en la nota: «1 sin hielo»). La nota se guarda con «Guardar», como la del pedido; cerrar con algo escrito sin guardar pregunta «Hay cambios sin guardar. ¿Salir sin guardarlos?»;
  - una nota o cambio después del primer envío queda marcado «Cambio sin enviar» (ámbar, con reloj) en su línea o en la nota del pedido, hasta tocar «Enviar»;
  - agregar y + / − no muestran aviso (el número cambia a la vista); quitar una línea sí deja Deshacer;
  - «Curso» solo se ve si el restaurante usa cursos (apagado por defecto);
  - en lo que está en cocina, «Entregar» por línea y «Todo entregado».
- **Estados de la mesa**, de lo más urgente a lo menos: tomando pedido (ámbar), listo para llevar (verde, ícono servir), pidió la cuenta (acción, ícono recibo: hay precuenta o un pago parcial), en preparación (ámbar), servida (gris), sin productos (borde punteado, ícono asiento: alguien la abrió y no ha pedido), libre (verde).
- **Cuenta y cobro** (tarea 1.6): la precuenta a la izquierda y, a la derecha, cómo se paga (una cuenta, partes iguales, por productos) con un «Cobrar» por cuenta. El cobro va en panel lateral: monto, medio, propina sugerida ya marcada y, en efectivo, billetes rápidos con el cambio grande. El panel es la confirmación del dinero: su único botón dice cuánto y cómo, «Registrar $63.800 en efectivo», y registra con un toque (decisión del dueño, 22-dic-2026). Un segundo toque apenas abre el panel no hace nada. Si la caja no contesta a tiempo, el panel queda abierto con «guardado, sin confirmar» en ámbar y el cambio a entregar, sin volver a ofrecer el cobro. Si la cuenta cambia mientras tanto, el botón pasa a cobrar lo que falta. Con el teclado, Enter en un campo pasa al botón y otro Enter registra. Al quedar el saldo en 0 se muestra «Pagado y cerrado» con el cambio a entregar.
- **Pedidos en cocina** (caja): tarjetas por comanda del color de su demora (a tiempo sin color, solo con borde; ámbar y rojo según los minutos del local), con «Listo» y «Reimprimir»; abajo, lo listo para llevar, en verde, con «Volver a cocina». En cocina el verde es solo «listo». Arriba, la alerta de impresoras que no imprimen, con lo que espera y «Descartar».
- **Pantalla de cocina**: sin barra lateral, para una tablet o un televisor; letra más grande, un solo botón «Listo» por tarjeta, reloj, conexión y sonido. La nota del pedido va en un recuadro neutro con lápiz y el rótulo «Para todo el pedido», sin el color de la demora.
- **Cocina e impresoras**: cómo recibe cada estación, las impresoras con su prueba y su panel de edición, las pantallas, los minutos del ámbar y el rojo, y «Usar cursos».
