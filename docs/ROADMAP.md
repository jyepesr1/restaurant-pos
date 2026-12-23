# Roadmap

Estados: ✅ terminado · 🚧 en curso · ⏳ pendiente · ⏭️ omitida

## Fase 0 — Fundaciones

| # | Tarea | Estado |
|---|---|---|
| 0.1 | Prueba de conexión en dispositivos reales | ✅ |
| 0.2 | Monorepo, herramientas y CI | ✅ |
| 0.3 | Documentos vivos (DECISIONES, MODELO_DATOS, SYNC, DINERO) | ✅ |
| 0.4 | Modelo de datos y migraciones | ✅ |
| 0.5 | Núcleo de dominio: dinero y eventos del pedido | ✅ |
| 0.6 | Motor de sincronización | ✅ |
| 0.7 | Autenticación con PIN, roles y permisos | ✅ |
| 0.8 | Seed con la carta de La Spritzzería | ✅ |
| 0.9 | Design system y bocetos de las 5 pantallas | ✅ |
| 0.10 | Pantalla mínima para la demo de sincronización | ✅ |
| 0.11 | Demo guiada | ⏭️ omitida |

**0.11 omitida por decisión del dueño (24-oct-2026):** se pasa directo a la Fase 1. La prueba de aceptación de la Fase 0 con dos navegadores (Playwright) se escribe al cierre de la Fase 1, junto con la de la 1.14.

## Fase 1 — MVP de salón (operar un servicio completo sin facturación electrónica)

Orden aprobado por el dueño el 24-oct-2026.

| # | Tarea | Estado |
|---|---|---|
| 1.1 | Catálogo completo: editor, variantes, modificadores, estaciones y catálogo sincronizado | ✅ |
| 1.2 | Editor de plano y vista operativa de mesas | ✅ |
| 1.3 | Toma de pedido por comensal y curso | ✅ |
| 1.3b | Acceso por rol ([ADR-013](DECISIONES.md#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña)): meseros con PIN desde la IP sin emparejar; caja, administración y reportes con usuario y contraseña; roles y permisos que decide cada restaurante | ✅ |
| 1.3c | Marca del producto (**Faro**, [ADR-014](DECISIONES.md#adr-014--faro-nombre-identidad-y-estilo-del-producto)) y rediseño: barra lateral, salón con sillas y pedidos abiertos, carta en tarjetas con foto opcional, marca opcional por restaurante | ✅ |
| 1.4 | Comandas: impresora ESC/POS por estación y KDS básico ([ADR-015](DECISIONES.md#adr-015--comandas-impresas-por-estación-pantalla-de-cocina-opcional-y-entrega-por-el-mesero)): comanda impresa por estación con cola y respaldo, pantalla de cocina opcional, «Entregado» del mesero y «Pedidos en cocina» en la caja | ✅ |
| 1.5 | Mover ítems, cambiar y unir mesas, anular con motivo y permiso | ✅ |
| 1.6 | Precuenta, división, pagos mixtos y propina | ✅ |
| 1.7 | Apertura, cierre y arqueo de caja | ✅ |
| 1.8 | Datáfonos nivel 1 y conciliación en el cierre | ✅ (por totales; el importador espera un reporte real de Bold) |
| 1.9 | Reportes básicos y `docs/KPIS.md` | ✅ |
| 1.10 | Nube ([ADR-016](DECISIONES.md#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local)): base Postgres en Neon y API en Cloudflare Workers; restaurantes y hubs con credencial; recibir eventos sin duplicar | ✅ (publicada el 26-oct-2026) |
| 1.11 | Subida hub → nube: cola, reintentos y «cambios por subir» en la caja | ✅ (publicada el 29-oct-2026) |
| 1.11c-1 | Panel del dueño ([ADR-017](DECISIONES.md#adr-017--panel-del-dueño-en-la-nube-en-vivo-y-con-acciones-a-distancia), [PANEL](PANEL.md)): entrar con los usuarios del local (permiso «Entrar desde fuera del local»); tablero del día y todos los reportes ([KPIS](KPIS.md)) de hasta 14 días, actualizados cada 15 s | ✅ (publicada el 2-nov-2026) |
| 1.11c-2 | Panel en vivo: aviso al instante (Durable Object), salón, cocina, caja, alertas y «sin noticias del local desde…» | ✅ (publicada el 3-nov-2026) |
| 1.11c-3 | Panel: reportes de cualquier período (resúmenes por día operativo en la nube), demora en el Salón, «Cajas abiertas» en Hoy; la caja pide a la nube los días de antes de instalarse. Las fotos de los productos van con la 1.11b | ✅ (nube publicada el 22-dic-2026; falta actualizar el hub) |
| 1.11d | Acciones a distancia desde el panel ([ADR-020](DECISIONES.md#adr-020--acciones-a-distancia-desde-el-panel-el-camino-nube--hub)): agotar un producto, autorizar anulaciones, descuentos y cortesías, y cerrar sesiones o bloquear un usuario | ✅ (nube publicada el 22-dic-2026; falta actualizar el hub) |
| 1.11b | Carta, configuración y personal editados en la nube (también desde el panel) y bajando al hub ([ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)); fotos de la carta en R2 | ✅ (nube publicada el 22-dic-2026; falta actualizar el hub) |
| 1.7b | Dinero de eventos guardados como conflicto: aviso al cajero, renglón aparte en el cierre, alerta en el panel y veredicto guardado por el hub | ✅ (nube publicada el 4-nov-2026; falta actualizar el hub) |
| 1.12 | PC de caja desde la nube ([ADR-018](DECISIONES.md#adr-018--los-datos-de-cada-restaurante-viven-en-la-nube-un-pc-de-caja-nuevo-se-instala-entrando-con-la-cuenta)): todos los datos del restaurante en la nube (carta, plano, configuración, impresoras, datáfonos, personal, roles y PIN protegidos); quien administra entra con su correo; al instalar el hub e iniciar sesión baja todo, incluidos pedidos y caja abiertos. **Va antes de instalar el piloto** | ✅ |
| 1.15 | Una sola forma de entrar ([ADR-019](DECISIONES.md#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros)): correo para todos menos meseros en la caja, el panel y la instalación; Supervisor con PIN que autoriza; Administrador del sistema sin PIN | ✅ |
| 1.13 | Hub en el PC de caja (Windows): instalador, servicio, impresora USB y cajón | ✅ (falta probarlo en el PC piloto) |
| 1.14 | Prueba de aceptación: servicio de 2 horas con un corte de internet y la sincronización al volver (y la e2e de la Fase 0) | ⏳ |

**Cambio de arquitectura (26-oct-2026):** el dueño decidió que Faro funcione principalmente en línea, con la base oficial en Postgres (Neon) y el PC de caja como puente local para no detenerse sin internet ([ADR-016](DECISIONES.md#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local)). Por eso se agregan las tareas 1.10 a 1.12 antes del instalador del hub (antes 1.10, ahora 1.13) y de la prueba de aceptación (antes 1.11, ahora 1.14).

**Panel del dueño (29-oct-2026):** el dueño quiere ver **en vivo** lo que pasa en el restaurante desde fuera del local, ya en el piloto ([ADR-017](DECISIONES.md#adr-017--panel-del-dueño-en-la-nube-en-vivo-y-con-acciones-a-distancia)). Por eso el panel web de la nube, que el brief dejaba para después, entra en la Fase 1 antes de restaurar un hub y del instalador, en este orden:
- **1.11c**, ver: el tablero y todos los reportes en vivo, el salón, la cocina, la caja y las alertas;
- **1.11d**, actuar: agotar, autorizar y cerrar sesiones;
- **1.11b**, la carta: editar la carta y los precios.

**Estado de la Fase 1 (22-dic-2026):** el código está completo y `pnpm check` pasa entero (core 1128, db 447, printing 165, sync 565, app 2265, hub 2892 y nube 974 pruebas). Falta:
- actualizar el PC de caja y los equipos, con los pasos 5 a 7 de [Publicar la Fase 1 completa](PUESTA_EN_MARCHA.md#publicar-la-fase-1-completa-diciembre-de-2026). Los datos de La Spritzzería ya subieron desde el Mac (22-dic-2026: 237 registros, comparados con la base del Mac) y su dueño ya tiene cuenta de Faro: falta instalar el PC de Windows;
- probar el instalador en el PC piloto (1.13);
- la prueba de aceptación, con las pruebas Playwright (1.14).

**Publicado el 22-dic-2026:** el bucket `faro-photos`, las migraciones 5, 8, 9, 10 y 12 en Neon, el Worker `faro-api` con el panel (versión c8ef9a3c) y los resúmenes de los reportes. El hub va en `Faro-PC-de-caja-0.15.exe`.

**Corregido al subir la primera copia real (22-dic-2026):** la nube guardaba la carta registro por registro, tardaba más de los 15 segundos que espera el PC de caja y la petición cortada deshacía todo, una y otra vez. Ahora guarda por lotes (`saveRecords` en `apps/cloud/src/records.ts`). Por mejorar: una edición desde los editores (hasta 200 cambios de una vez) todavía guarda uno por uno; las normales son de pocos cambios.

Las pruebas necesitan el Mac conectado y sin el modo de bajo consumo: en ese modo, las del hub se pasan de su tiempo límite sin que haya un error.

Los **avisos en el celular** (anulaciones grandes, cierre Z, cocina con demora) quedan para una tarea posterior, sin fecha.

**Operar sin instalar nada (13-dic-2026):** el dueño preguntó si se puede trabajar solo con la nube, entrando desde el navegador en los equipos del local y sin instalar el hub. Hoy no se puede: el hub imprime las comandas y es la autoridad del salón ([ADR-016](DECISIONES.md#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local)). Construirlo pediría tres cosas:
- servir la app de meseros y caja desde la nube, con la nube como autoridad del salón;
- imprimir sin PC, con impresoras que reciben trabajos desde el navegador (Epson ePOS-Print, Star WebPRNT) o desde internet (Star CloudPRNT, Epson Server Direct Print);
- aceptar que, sin internet, ese restaurante se detiene.

**Decisión:** seguir con el hub para el piloto. Esta opción queda para después, como alternativa por restaurante: se investiga y se decide con un ADR antes de construirla.

**Código en inglés (26-oct-2026):** el dueño decidió que el código y los commits vayan en inglés; la interfaz, lo impreso, la documentación y la conversación siguen en español ([ADR-010](DECISIONES.md#adr-010--idioma-código-y-commits-en-inglés-interfaz-y-documentación-en-español), [glosario](GLOSARIO.md)). Se reescribió todo el código sin cambiar la lógica antes de seguir con la 1.11 (sección «Código en inglés» más abajo).

## Fase 2 — Cumplimiento DIAN e inventario

Orden aprobado por el dueño el 22-dic-2026: facturación electrónica primero, con el inventario en paralelo porque no depende de terceros. La prueba de la Fase 1 sigue a la vez: sus errores tienen prioridad.

| # | Tarea | Estado |
|---|---|---|
| 2.1 | Inventario: insumos con unidades de compra y de uso, bodegas y existencias ([ADR-022](DECISIONES.md#adr-022--inventario-vive-en-la-nube-y-se-descuenta-de-los-eventos-del-pedido)) | ✅ (publicada el 22-dic-2026; falta probarla a mano) |
| 2.2 | Recetas y sub-recetas; costo y margen por plato | ✅ (publicada el 22-dic-2026; falta probarla a mano) |
| 2.3 | [Descuento automático al enviar a cocina](#23--descuento-automático-al-enviar-a-cocina-), con anulaciones y cambios | ✅ (publicada el 22-dic-2026; falta probarla a mano) |
| 2.4 | Compras, mermas, traslados y conteo físico; alertas de existencias mínimas ([lo que dejó anotado la 2.1](#21-y-22--inventario-insumos-bodegas-existencias-recetas-y-margen-)) | ⏳ |
| 2.5 | Entradas desde la factura XML del proveedor | ⏳ |
| 2.6 | Reportes de inventario y costos | ⏳ |
| 2.7 | Facturación: diseño ([ADR-023](DECISIONES.md#adr-023--facturación-electrónica-la-emite-la-nube-con-un-proveedor-intercambiable)) y elección del [proveedor tecnológico](integraciones/dian-proveedores.md) | 🚧 (diseño propuesto; faltan las cotizaciones: [mensajes](integraciones/solicitudes-proveedores.md); [opción con registro en línea](integraciones/dian-registro-en-linea.md)) |
| 2.8 | Documentos electrónicos, numeración y resoluciones con un proveedor simulado | ⏳ |
| 2.9 | Factura a nombre del cliente; notas de ajuste y notas crédito | ⏳ |
| 2.10 | Contingencia sin internet y comprobante de informe diario | ⏳ |
| 2.11 | Proveedor real en su ambiente de pruebas | ⏳ (necesita el contrato) |
| 2.12 | Reportes fiscales para el contador | ⏳ |
| 2.12b | Enviar las ventas a Siigo como comprobante contable ([investigación](integraciones/siigo.md)) | ⏳ (necesita al contador y la confirmación de Siigo) |
| 2.13 | Cobro con el datáfono Bold Smart Pro ([investigación](integraciones/bold.md)) | ⏳ (necesita respuestas de Bold y un datáfono) |
| 2.14 | Importar reportes de Bold y Redeban | ⏳ (necesita un archivo real de cada uno) |
| 2.15 | Cargar la carta desde una foto con IA | ⏳ |
| 2.16 | Prueba de aceptación de la Fase 2 | ⏳ |
| 2.17b | Avisos de error, cobrar con un toque menos y «Cuenta» en el celular | ✅ (en `main`; va en `Faro-PC-de-caja-0.16.exe`; falta instalarlo y que el dueño la pruebe) |
| 2.17 | Un solo look & feel y sin marca por restaurante ([ADR-024](DECISIONES.md#adr-024--un-solo-look--feel-se-quita-la-marca-por-restaurante)) | ✅ (panel publicado el 22-dic-2026; la caja, con el próximo instalador; falta que el dueño la pruebe) |
| 2.18 | [Plano del salón en 3D](#218--plano-del-salón-en-3d-) en el Salón, el panel y el editor ([ADR-025](DECISIONES.md#adr-025--el-plano-del-salón-en-3d-dibujado-con-threejs-sobre-los-datos-de-siempre)) | ✅ (panel publicado el 23-dic-2026; la caja, con el instalador siguiente al 0.16; falta probarlo en un Android y en el PC de caja) |

**Decisiones del dueño (22-dic-2026):**
- **Faro contrata un solo proveedor de facturación** para todos los restaurantes, si el proveedor lo permite.
- **La Spritzzería factura hoy con Vendty.** Hasta que Faro emita documentos aceptados, sigue facturando allá; el cambio necesita planear la numeración con el contador.
- Las del inventario están en el ADR-022.

### 0.1 — Prueba de conexión en dispositivos reales ✅

Pantalla **Diagnóstico del dispositivo** en `/diagnostics` (queda como herramienta para instalar restaurantes). Comprueba en cada celular o tablet abierto por IP con HTTP:
- canal en tiempo real con el hub (WebSocket con latidos, reconexión y detección de conexión muerta) y tiempo de respuesta;
- qué pasa al bloquear la pantalla: si la conexión sobrevive y si el navegador recarga la página solo;
- datos locales (IndexedDB), vibración, sonido, pantalla encendida y notificaciones.

Los resultados se envían al hub y quedan en `apps/hub/data/diagnostics.jsonl` (máximo 5 MB).

**Resultado:** la app funciona por IP con HTTP en Android (Chrome) y en iPhone (Safari) sin instalar nada. Decisión, evidencia y consecuencias para el diseño en [ADR-001](DECISIONES.md#adr-001--los-dispositivos-abren-la-app-por-la-ip-del-hub-con-http-y-sin-instalar-nada). Lo más importante: la conexión se pierde cada vez que se bloquea la pantalla y el reloj de los celulares no es confiable.

**Queda pendiente:**
- Confirmar en Android la reconexión de menos de 1 s con la versión corregida (el Android probó la versión anterior).
- Fase 1: repetir la prueba con el hub en el PC de caja (Windows 11), cuando exista el instalador del hub.

**Cómo probarlo a mano:**

1. Inicia el hub: `pnpm --filter @pos/app build && pnpm --filter @pos/hub start`. Debes ver `Hub running` y la dirección `http://192.168…:4000`.
2. En el celular, conectado al mismo Wi-Fi, abre esa dirección agregando `/diagnostics`. Debes ver **Diagnóstico del dispositivo** y **✓ Conectado** en «Canal en tiempo real».
3. Sigue los cuatro pasos numerados de la pantalla. Al enviar debes ver **✓ Resultados enviados**.

## Antes de probar cualquier tarea

Para dejar Faro funcionando en el local, de principio a fin, sigue [PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md).

En cada terminal nueva, desde la carpeta del proyecto:

1. Escribe `nvm use 24`. Debes ver `Now using node v24…`.
2. Solo la primera vez: escribe `corepack enable pnpm`. No muestra nada; es normal.

### 2.18 — Plano del salón en 3D ✅

El Salón y el panel tienen tres vistas: **3D**, **Plano** y **Lista** ([ADR-025](DECISIONES.md#adr-025--el-plano-del-salón-en-3d-dibujado-con-threejs-sobre-los-datos-de-siempre)). El 3D sale del mismo plano del editor. La comparación de alternativas y las mediciones están en [PLANO_3D](PLANO_3D.md).

- **Salón y panel:** en pantallas anchas se abre en 3D; en el celular, en la lista. Se gira de a un cuarto de vuelta, se acerca con + y −, y al volver de un pedido queda como estaba. Si el equipo no puede con el 3D, se ve el plano 2D.
- **Editor:** «Ver en 3D» muestra el borrador como se verá en el Salón; tocar una mesa abre sus datos. Se mueve y se mide en el plano 2D.
- **Leyenda:** el Salón cuenta las mesas con la cocina demorada, como ya lo hacía el panel.
- **Revisiones:** Codex, QA y UX. Se corrigieron sus hallazgos: mesas que podían quedar encimadas o detrás del dibujo en salones muy grandes, un nombre de mesa como «-1» que lo dañaba, personas repetidas en mesas unidas de dos zonas, la franja de unión sobre una mesa ajena, el plano cortado al girar, el foco del teclado y «Intentar de nuevo» si el 3D no carga.
- **No se cambió, de lo que sugirió UX:** los textos de 14 px de la etiqueta (más grandes, cabrían menos datos), avisar cada giro al lector de pantalla (girar no cambia las mesas ni su orden) y la pausa de 0,35 s tras aparecer el 3D (evita tocar la mesa equivocada).
- **Publicado:** el Worker `faro-api` con el panel en 3D, el 23-dic-2026 (versión `1d8af459`; la anterior es `78944063`). Comprobado: responde, sirve el panel nuevo y el 3D carga con sus reglas de seguridad. Falta verlo con una cuenta real.
- **Código:** `apps/pos/src/floor/plan3d`. El boceto `/mockups/floor-plan-3d` usa los mismos componentes con mesas de ejemplo.

**Queda pendiente:**
- Probarlo en un Android de gama media y en el PC de caja. Solo se ha medido en el Mac.
- Dibujar en el editor el plano real de La Spritzzería (paredes, barra, puertas y medidas). Hoy tiene una cuadrícula provisional de 25 mesas.
- Que el hub entregue los archivos comprimidos: el 3D son 598 KB la primera vez que un equipo lo abre.

**Cómo probarlo a mano:**

1. En el computador, entra al **Salón**. Debes ver primero el plano de siempre y enseguida el salón en 3D, con «3D» marcado arriba a la derecha.
2. Toca una mesa. Debe abrirse su pedido. Agrega un producto y vuelve: la mesa debe verse en ámbar, con su tiempo y su total, y las personas sentadas si las contaste.
3. Toca las flechas de **Girar** y luego **+**. **Vista inicial** debe activarse; tócala y el plano vuelve al frente.
4. Toca **Plano**, recarga la página y mira que siga en «Plano».
5. En el celular, el Salón debe abrir en **Lista**; toca **3D** y desliza el plano de lado. Cada mesa ocupada muestra su tiempo; con **+** salen también el total y el mesero.
6. En **Plano del salón**, agrega una pared y toca **Ver en 3D**. Debes verla en 3D. Toca **Volver al plano** y luego **Descartar**.

### 2.17b — Avisos de error, cobrar con un toque menos y «Cuenta» en el celular ✅

Tres mejoras que señaló la revisión de pantallas de la 2.17. El dueño eligió cómo quedan el cobro y la barra del celular (22-dic-2026).

**Qué cambió:**
- **Avisos de error:** lo que falla o no se puede hacer sale en rojo, con el ícono de advertencia, y el lector de pantalla lo lee de inmediato. También funciona con un panel abierto, por ejemplo cuando un cobro falla. Dura 10 s y los avisos de lo que sí se hizo no lo sacan.
- **Cobrar:** el panel es la confirmación. Su botón dice «Registrar $63.800 en efectivo» y registra con un toque. En efectivo exacto son 2 toques (antes 3); con otro medio, 3 (antes 4).
  - Un doble toque en «Cobrar» no registra nada, ni cierra el panel, ni cambia el medio o la propina.
  - Con el teclado, Enter en un campo pasa al botón; otro Enter registra.
  - Si la caja no confirma a tiempo, el panel sigue abierto, dice que el pago quedó guardado y muestra el cambio a entregar. No ofrece cobrarlo otra vez. Si después la caja lo confirma, no lo acepta u otra caja lo anula, también lo dice.
  - Si la cuenta cambia con el panel abierto (otro equipo cobró una parte), el botón se bloquea y ofrece cobrar lo que falta.
  - Si se cae la red con el panel abierto, no se guarda nada y lo dice.
  - Si el pago entró pero la mesa no se cerró, el aviso dice las dos cosas.
- **Celular:** con platos en cocina y nada por enviar, «Cuenta» sale en su propia fila, encima de «Pedido» y «Entregar N». Lo mismo con «Marchar».
- **Un pago que la caja apartó para revisar** (cuarentena) no se puede cobrar dos veces. Se dice de una vez, sin esperar 10 s, y la cuenta lo muestra desde cualquier caja. Mientras esté ahí no deja cobrar, anular, devolver, dividir ni dar descuentos; deshacer una división sí. Quien puede cerrar la caja lo registra o lo descarta en la misma cuenta, con el motivo.
  - Supervisores, meseros y celulares ven «La caja está revisando un pago de esta cuenta», sin datos del pago. Si la cuenta ya estaba abierta en otro equipo, se vuelve a preguntar antes de descontar o dividir.
  - Tampoco se pueden mover sus productos a otra mesa. Si la caja lo rechaza después de abrir la mesa de destino, avisa «La mesa 8 quedó abierta sin productos». Se libera a mano: ábrela y toca (en el celular, dentro de **Pedido**) **Mesa y pedido → Liberar la mesa**.
  - **Liberar la mesa** es cancelar un pedido sin productos: lo puede hacer el mesero, con el motivo y sin PIN ni autorización. Si otro equipo ya le agregó algo, la caja no la libera.
  - Mientras tanto la mesa sale **«Sin productos»** en el plano y en la lista, con quien la tiene, en vez de «Libre».
  - Si la caja no contesta al liberarla, dice «Guardado: la mesa 8 se libera cuando la caja conteste». Si después no la acepta, avisa «No se liberó la mesa 8» y por qué.
  - Lo de una caja retirada solo se descarta desde otra caja. Si fue en efectivo, dice que hay que pasar ese dinero a este cajón.
- **Antes de guardar un cobro, una anulación o una devolución** la app le pregunta al PC de caja si hay algo apartado o un pago que aún no llega a este equipo. Si no contesta, no guarda nada. El PC de caja también lo rechaza, aunque dos cajas cobren a la vez, y tampoco deja juntar esa mesa con otra ni cancelar el pedido.
- **Registrar un pago apartado o rechazado que ya se cobró otra vez:** si la cuenta tiene otro pago posterior por el mismo valor, aunque cambie la propina, pregunta «¿Son dos pagos distintos?» antes de registrarlo y dice la propina de los dos. Si la cuenta cambió y ya no cabe, dice que se descarte y se registre como abono, sin pedir el dinero otra vez.
- **Un descuento sin respuesta a tiempo** ya no queda dos veces. Reaplicar guarda los dos cambios juntos y no devuelve el de antes mientras no haya respuesta. Si la caja rechaza el nuevo porque el pedido cambió en ese instante, lo recalcula una vez; si tampoco entra, el descuento vuelve como un valor fijo por lo que descontaba. Si lo rechaza después de la espera, avisa para darlo otra vez.
- **Un equipo que se reconecta** no envía nada hasta que la caja lo salude. Así, tras restaurar una copia, un pago ya confirmado llega con su marca y no sale rechazado.
- **No cambia:** ninguna fórmula ni lo que sale impreso.

**Cómo probarlo**

1. En la caja, abre una mesa con pedido y toca **Cuenta → Cobrar $…**. Abajo del panel debe decir **Registrar $… en efectivo**.
2. Toca **Nequi**. El botón debe decir **en Nequi**. Tócalo: la mesa queda «pagada y cerrada», sin otra pregunta.
3. En otra cuenta, haz doble clic en **Cobrar $…**. El panel se abre y no se registra nada.
4. Escribe 100.000 en **El cliente entrega** y oprime Enter. No se registra: el botón queda marcado. Oprime Enter otra vez: se registra y se ve el cambio.
5. En un celular, entra con un PIN de mesero, envía un producto y vuelve a la mesa. Abajo deben salir **Cuenta** en una fila y, debajo, **Pedido** y **Entregar 1**.
6. Toca **Entregar 1**. La barra vuelve a una fila, con **Pedido** y **Cuenta**. El aviso «Entregado» no debe tapar los botones.
7. Marca un producto como agotado y tócalo. El aviso «… está agotado» debe salir en **rojo**, con el triángulo de advertencia.
8. Abre una mesa libre, agrega un producto, quítalo y vuelve al salón. Debe salir con borde punteado y decir **Sin productos**, no «Libre». Entra otra vez y toca **Mesa y pedido → Liberar la mesa**: vuelve a **Libre**.
9. **Al actualizar el PC de caja, recarga la página en todos los equipos** (otras cajas, celulares y cocina): la app no se recarga sola.

Un pago apartado sale solo en casos raros (se restauró una copia del PC de caja, o se bloqueó a la persona o al equipo mientras cobraba), así que a mano es difícil de provocar. Se probó en el navegador con un hub temporal que olvidó la sesión de la caja: el pago quedó apartado, la cuenta no dejó cobrar, se tocó **Registrar** con el motivo y la mesa cerró con un solo pago.

**Revisado por** Codex y `auditor-dinero` en tres rondas (22-dic-2026). Lo que podía duplicar o perder dinero en un servicio normal se corrigió con una prueba por caso; lo que quedó está en la lista siguiente. Los arreglos de la 0.16 (mesa «Sin productos», liberar sin respuesta y reconexión) los revisaron Codex, `qa-pruebas` y `revisor-ux` (23-dic-2026).

**Queda pendiente** (venía de antes o no cambia lo que el dueño pidió):
- **Dos cajas que cobran el mismo abono en el mismo instante**, sin nada apartado: si los dos caben en el saldo, el PC de caja los acepta, como antes. Evitarlo pide que cada cobro diga qué saldo vio.
- **Anular productos** baja lo que se debe: si el pago apartado queda por encima, ya no se puede registrar y la caja dice que hay que descartarlo.
- **Si se restaura otra vez el PC de caja** con una copia anterior al pago apartado, el PC deja de conocerlo y la cuenta se desbloquea. Tras restaurar una copia, revisa las cuentas abiertas antes de cobrar.
- **El aviso de un descuento rechazado tarde** se pierde si la app se recarga o la caja tarda más de media hora. Queda en «Para revisar».
- **Dos equipos que dan el mismo descuento a la vez:** si los dos caben, la caja acepta los dos. Se ve en la cuenta y se quita uno.
- **El aviso de una mesa que quedó abierta** cuando la caja rechaza el cambio tarde se pierde si la app se recarga o pasa más de media hora. La mesa se libera igual, pero en el plano sale «Sin productos».
- **Tras restaurar una copia, revisa también las mesas que se estaban cancelando:**
  - la caja puede rechazar una cancelación buena, y hay que repetirla;
  - puede aceptar la de una mesa que se vio vacía aunque otro equipo ya le hubiera agregado productos. Queda el rastro;
  - la que venía de una sesión que la copia no conoce sale rechazada, en vez de quedar para revisar;
  - un pago bueno puede salir rechazado si dependía de otro que se rechazó. Se registra desde la caja.
- **La marca de «ya confirmado»** la dice el equipo y la caja no la puede comprobar. Un equipo alterado, con una sesión válida, podría usarla para cobrar con un pago apartado.
- **Liberar una mesa vacía** pide 5 toques y un motivo pensado para anular platos («Producto dañado…»). `revisor-ux` propone el botón junto a «Mesa y pedido», con un motivo fijo y «Deshacer».
- **Cancelar un pedido con productos** no ve lo que otro equipo le agregó en ese instante: se cancela todo.
- **«¿Son dos pagos distintos?»** no sale si el pago se volvió a cobrar en partes ($60.000 y $40.000 en vez de $100.000).
- **Si cambia el permiso de la persona** mientras la cuenta consulta los pagos apartados, una respuesta vieja puede esconder los botones para resolverlo. Se arregla al salir de la cuenta y volver.
- **Un equipo que no se recargó** después de actualizar no dice qué pagos ya estaban confirmados: si además se restaura el PC de caja y la cuenta tiene un pago apartado, sus pagos salen como rechazados y se registran al cerrar la caja.
- **Sin red**, un descuento o una división se guardan aunque la caja tenga un pago apartado de esa cuenta: ese equipo no puede saberlo.
- **La versión de la app** no se revisa al conectar: un equipo que no se recargó sigue con la vieja hasta que alguien lo recargue.
- **Una propina en pesos pedida en la precuenta** se vuelve a proponer entera después de un pago parcial.
- **Si otra caja cierra la mesa** mientras el panel dice «guardado, sin confirmar», el panel deja de mostrar el cambio: se ve al tocar «Ver la cuenta».
- **«La caja no confirmó a tiempo… antes de cobrar otra vez»** sale igual en operaciones que no son un cobro (anular, devolver, descuentos), y en rojo aunque quedó guardado. Falta un texto por operación y un tono ámbar de «pendiente».
- **La propina en efectivo** se redondea a billetes sin explicarlo en el panel.
- **Al actualizar el saldo con el panel abierto**, dos coincidencias raras: una propina en pesos que da justo el 5 % se recalcula como 5 %, y si en ese momento se archivó el datáfono elegido, queda marcado otro. El botón dice el valor, y el datáfono si hay más de uno.
- **Un «Deshacer» de cocina** que sale justo cuando se abre otro panel se puede tocar desde ese panel. Deshace lo que dice; no daña nada.
- **Lector de pantalla:** falta oír los avisos de error con VoiceOver y TalkBack con un panel abierto.

### 2.17 — Un solo look & feel ✅

Todos los restaurantes ven Faro igual ([ADR-024](DECISIONES.md#adr-024--un-solo-look--feel-se-quita-la-marca-por-restaurante)). El dueño aprobó el estilo sobre capturas de la pantalla de pedido.

**Qué cambió:**
- **Se quitó la marca por restaurante:** la pantalla «Marca del restaurante» de la caja, la pestaña «Marca» del panel, los temas y sus logos, y `POST /api/restaurant/brand`.
- **Estilo nuevo en todas las pantallas** (caja, celulares, cocina, instalación, diagnóstico, panel y bocetos), en claro y en oscuro: letra Inter empaquetada, superficies blancas con líneas finas, pestañas de texto y tarjetas pastel ([DESIGN.md](../apps/pos/DESIGN.md)).
- **Toma de pedido:** en el computador de la caja, los «Pedidos abiertos» van arriba de la carta. En el celular, los productos van en filas.
- **Cobro:** los medios de pago son botones con su ícono.
- **No cambia:** cálculos, permisos, flujos, ni lo que sale impreso.

**Un PC de caja con la 0.15** sigue viéndose como antes, con su marca, hasta que se actualice. La nube sigue aceptando lo que manda.

**Revisado por** Codex (dos veces), `qa-pruebas`, `auditor-dinero` y `revisor-ux`. Lo encontrado se corrigió, y entró una prueba por cada error.

**Lo que señaló `revisor-ux`** y venía de antes (los avisos de error con ✓, el «Cobrar» repetido y «Cuenta» en el celular) se resolvió en la [2.17b](#217b--avisos-de-error-cobrar-con-un-toque-menos-y-cuenta-en-el-celular-).

**Cómo probarlo**

Prepara la caja y un celular como en [Antes de probar cualquier tarea](#antes-de-probar-cualquier-tarea).

1. Abre la caja en el computador. Debes ver el logo del faro, en verde azulado, y el nombre del restaurante.
2. Entra con el Administrador del sistema y mira el menú de la izquierda. **No** debe estar «Marca del restaurante».
3. Entra con un PIN y abre una mesa con pedido. Arriba de la carta debes ver **Pedidos abiertos**. Toca otro pedido de la fila: se abre ese.
4. Agrega un producto con **+** y quítalo con **−**. El número de la tarjeta y el total de la derecha deben cambiar.
   - Agrega el mismo producto en dos tamaños, o para dos personas, y toca **−** con otra persona elegida: debe preguntar **«¿Cuál quitas…?»** y quitar solo el que toques.
5. Toca **Cobrar** en la cuenta. Los medios de pago deben salir como botones con ícono, y el elegido con borde y ✓.
6. En un celular, entra con un PIN de mesero y abre una mesa. Los productos deben salir en filas, con el **+** a la derecha, y **no** debe salir la fila de «Pedidos abiertos».
7. En el menú, cambia **Modo de pantalla** a «Oscuro». Recorre Salón, un pedido y la cuenta: todo se debe leer bien.
8. Abre el panel y toca **Editar**. Debes ver **Carta y precios**, **Plano**, **Cocina e impresoras**, **Caja y pagos** y **Personal y roles**, sin **Marca**.
9. Desconecta el computador de internet y recarga la caja. La letra debe seguir igual.

### 2.1 y 2.2 — Inventario: insumos, bodegas, existencias, recetas y margen ✅

Construidas, revisadas (código, pruebas, dinero y pantallas) y publicadas el 22-dic-2026: la migración 13 y el Worker. La migración se aplicó con el conector de Neon, en una sola transacción, después de comprobar en una base local que daba el mismo resultado que `migrate`. En La Spritzzería el panel se puede usar cuando el PC de caja esté instalado y el administrador entre con su correo. Diseño en el [ADR-022](DECISIONES.md#adr-022--inventario-vive-en-la-nube-y-se-descuenta-de-los-eventos-del-pedido), fórmulas en [DINERO.md](DINERO.md#inventario-existencias-costo-y-margen), tablas en [MODELO_DATOS.md](MODELO_DATOS.md#inventario-fase-2) y rutas en [PANEL.md](PANEL.md#inventario-21-a-23).

**Qué trae:**
- La sección **Inventario** del panel del dueño, con Insumos, Recetas y Bodegas. Se activa por restaurante y nace apagada.
- El permiso **«Administrar inventario»**, que al principio solo tiene el Administrador del sistema.
- Primer conteo, ajuste con motivo y corrección del costo, con el historial de cada insumo.
- Costo y margen por plato, con sub-recetas, mermas, tamaños y opciones que suman o quitan.

**Qué no trae:** el descuento de las ventas es de la [2.3](#23--descuento-automático-al-enviar-a-cocina-). Compras, mermas, traslados y conteo son de la 2.4.

**Para la 2.4:**
- decidir si un traslado cuenta como «último costo» (`WITH_COST` y `cost_sequence`, [ADR-022](DECISIONES.md#lo-que-se-precisó-al-construir-la-21-y-la-22));
- la ficha del insumo dice «Costo que escribiste», porque hoy siempre lo es: con compras debe decir cuándo es el promedio;
- la corrección del costo dice «Faro todavía no registra compras»: cambiar esa nota por el paso para registrar la compra.

**Un PC de caja con la versión 0.15 no se rompe:** se probó su código contra esta nube. Baja el rol con el permiso nuevo, ignora el inventario y sigue bajando los cambios de la carta. Entre `migrate` y `deploy`, el Worker de hoy también sigue funcionando.

**Para publicarlo, en este orden:**

1. Corre `pnpm --filter @pos/cloud migrate` y pega la cadena de conexión cuando la pida. Debes ver `Done: applied migrations 13. The database is at version 13.`
2. Corre `pnpm --filter @pos/cloud run deploy`. Debes ver la dirección del Worker publicado.
3. Una versión nueva del PC de caja, si la hay, va después.

**Cómo probarlo a mano** (empieza en «Faro Pruebas»):

1. Entra al panel con tu correo de administrador. En el celular toca **Más → Inventario**; en el computador, **Inventario** arriba. Debes ver «El inventario está apagado».
2. Toca **Activar el inventario**. Debes ver las pestañas Insumos, Recetas y Bodegas, y en Bodegas una «Bodega principal».
3. En **Insumos → Nuevo insumo**, escribe «Harina de prueba», deja **Gramos** y **Kilo**, pon 5000 en «Avisar cuando queden menos de» y guarda. Debes verla en la lista con «Sin contar».
4. Ábrela, toca **Contar lo que hay**, pon 4 kilos a $4.000 y guarda. En la lista debes ver «4.000 g», «Cuesta $4.000 por kilo» y el aviso «Bajo el mínimo».
5. Ábrela otra vez, toca **Hay menos o hay más**, pon 1 kilo menos y toca un motivo, por ejemplo **Se dañó**: sin motivo no deja guardar. Antes debes ver «Queda en 3 kilos (3.000 gramos)». Guarda: debe quedar en 3.000 g y el costo no cambia. En **Movimientos** deben estar los dos, con tu nombre. Haz otro ajuste y escribe «1.250» en kilos: debe preguntar «¿1.250 kilos o 1,25 kilos?» y no dejar guardar hasta que escojas.
6. En **Recetas**, abre un plato que diga «Sin receta», escribe «harina de prueba 250»: la lista debe decir «250 gramos». Toca Siguiente en el teclado (Enter) y guarda. Prueba también «harina de prueba 0,25 kg», que es lo mismo, y «harina de prueba 1 litro», que debe decir que se mide en gramos. La porción debe costar $1.000. «Te deja» es el precio sin impuesto menos $1.000: a un plato de $21.600 con impuesto del 8 % le quedan $19.000 y se va en insumos el 5 %.
7. Crea una sub-receta «Masa» con 1.000 g de harina que rinda 1.600 g, y agrégala a otro plato. Luego intenta agregar «Masa» a su propia receta: no debe salir en la búsqueda.
8. Abre el mismo plato en dos pestañas del navegador. Cambia la cantidad y guarda en la primera; cambia otra cosa y guarda en la segunda. Debes ver «Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.», con lo de la primera ya puesto y lo tuyo sin perderse.
9. En la caja, cambia un precio y envía un pedido. Todo debe funcionar como siempre. Si el plato tiene receta, sus insumos bajan (se prueba en la [2.3](#23--descuento-automático-al-enviar-a-cocina-)).
10. En **Bodegas**, toca **Apagar el inventario** y confirma. Al activarlo de nuevo, todo debe seguir ahí.
11. En **Recetas**, abre un plato con receta, toca **Quitar esta receta** y guarda. En el aviso toca **Deshacer**: la receta debe volver.
12. Archiva ese plato en **Editar → Carta y precios**. En **Inventario → Recetas → Archivados** debe salir, y desde ahí se puede quitar su receta.
13. Con la receta abierta, apaga el Wi-Fi del celular. Debe decir que sin internet no se puede guardar y que lo que escribiste sigue ahí. Al volver la conexión, debe dejar guardar.
14. En un insumo toca **Contar lo que hay** y escribe 2 kilos. Sin guardar, pasa a **Datos**, cambia cómo se compra a otra presentación y guarda. Al volver a **Cuánto hay**, la cantidad debe estar vacía, con un aviso que dice qué cambió y qué habías escrito.
15. En **Recetas → Sub-recetas**, abre «Masa», sácala antes de los platos que la usan y archívala. Ábrela en **Archivados**: no debe dejar cambiar nada hasta tocar **Volver a usarla**.

**Falla que ya estaba publicada, corregida aquí:** con dos sedes, una sesión o un PC de caja de una sede podía sobrescribir una **zona, una mesa o un elemento del plano** de la otra si enviaba su `id`. Las impresoras y los datáfonos no la tenían. Llega a producción al publicar esta rama. También se corrigió que **Editar** se saliera de la pantalla en el celular.

**Lo que no se corrigió, y por qué:**
- **Una sede nueva no recibe su bodega en el instante de crearse**, sino con la primera copia de su PC de caja. Antes de eso no hay carta ni estaciones que usar.
- **El margen de una opción que ofrecen platos con impuestos distintos** no se muestra: tendría dos respuestas.
- **«Deshacer» no existe en conteos, ajustes ni costos:** el libro solo agrega. Se corrige con otro movimiento, y la pantalla lo avisa antes de guardar.

### 2.3 — Descuento automático al enviar a cocina ✅

Construida, revisada (Codex, pruebas, dinero y pantallas) y corregida. Publicada el 22-dic-2026: la migración 14 se aplicó con el conector de Neon en una sola transacción, después de comprobar en una base local que daba el mismo resultado que `migrate`, y luego el Worker. Diseño en el [ADR-022](DECISIONES.md#lo-que-se-precisó-al-construir-la-23), fórmulas y casos en [DINERO.md](DINERO.md#consumo-devolución-y-merma-de-un-pedido) y qué hace cada evento en [MODELO_DATOS.md](MODELO_DATOS.md#qué-hace-cada-evento-con-las-existencias).

**Qué trae:**
- Al enviar un plato a cocina, la nube descuenta los insumos de su receta de la bodega de su estación.
- Al anularlo, los insumos vuelven o quedan como merma, según se responda **Sí, ya se hizo** o **No, todavía no**. Al cambiar opciones, se mueve solo la diferencia; lo que se quita es merma si el plato ya estaba listo o servido.
- Lo que se cobra sin haberse enviado a cocina se descuenta al cerrar la cuenta, una sola vez.
- El historial del insumo dice qué plato fue, de qué mesa o pedido, a qué hora y quién, por días y con filtros.
- **Contar lo que hay**, la primera vez y las siguientes: se escribe lo contado y Faro calcula la diferencia, también si se vendió mientras se contaba. Antes descuenta las ventas pendientes.
- En **Insumos** hay avisos con cuántos están en negativo, vendidos sin contar y bajo el mínimo.
- El panel avisa si la caja está sin internet (esas ventas se descuentan al volver) y si llegaron pedidos con hora de antes de activar.
- Se puede escribir cuánto hay de un insumo aunque ya se haya vendido con él.

**La caja no cambia ni espera.** El descuento se calcula después de recibir la venta. Si falla, la venta queda igual y la nube lo intenta otra vez.

**Cómo se publica en otra base, en este orden:**

1. Corre `pnpm --filter @pos/cloud migrate` y pega la cadena de conexión cuando la pida. Debes ver `Done: applied migrations 14. The database is at version 14.` **Este paso va antes que el 2:** el Worker nuevo necesita la tabla `stock_queue` para recibir ventas.
2. Corre `pnpm --filter @pos/cloud run deploy`. Debes ver la dirección del Worker publicado. El PC de caja no se actualiza.

**Qué no trae:** compras, mermas a mano, traslados, el conteo a ciegas de toda la bodega y alertas (2.4); reportes de inventario (2.6).

**Cómo probarlo a mano** (en «Faro Pruebas», con el inventario activo y la prueba de la 2.1 y la 2.2 hecha). Usa un plato que lleve 250 g de «Harina de prueba» y anota cuánta harina hay.

1. En la caja o en un celular, abre una mesa, agrega **2** de ese plato y envía a cocina.
2. Espera unos segundos y abre **Inventario → Insumos** en el panel. La harina debe haber bajado 500 g.
3. Abre la harina y toca **Movimientos**. Debajo de **Hoy** debe decir «Consumo», «−500 g», «2» y el nombre del plato, la mesa, la hora y quién lo envió. Toca **Ventas** y luego **Ajustes y conteos**: en el segundo no debe salir ningún plato.
4. En la mesa, anula **1** y elige **No, todavía no**. En el panel, la harina debe subir 250 g y en **Movimientos** debe decir «Devolución» y «No se preparó: los insumos volvieron a la bodega.».
5. Anula el otro y elige **Sí, ya se hizo**. La harina no debe cambiar, y debe salir «Merma» con «Ya se había descontado al enviarlo: lo que hay no cambia.». En **Ventas** ese plato sale con «deja de contar como venta y pasa a merma».
6. En **Recetas**, ponle a una opción de ese plato (por ejemplo «Extra harina») 50 g de harina. Envía un plato sin la opción y luego cámbialo en la mesa para agregársela. La harina debe bajar 250 g y después 50 g.
   Envía otro plato **con** la opción, márcalo **listo** en la pantalla de cocina y luego quítale la opción en la mesa. La harina no debe subir, y en **Movimientos** debe decir «Merma» y «Cambiaron el plato cuando ya estaba preparado…».
7. Cambia la receta del plato a 300 g. Anula el primer plato del paso 6 con **No, todavía no**. Deben volver 300 g (los 250 y los 50 que se descontaron), no 350.
8. Envía un plato, muévelo a otra mesa, divide la cuenta y cobra. La harina debe bajar solo al enviar.
   Luego agrega otro plato a una mesa y **cóbralo sin enviarlo** a cocina: la harina debe bajar al cerrar la cuenta, y en **Movimientos** debe decir «Se cobró sin enviarlo a cocina…».
9. Envía suficientes platos para que la harina quede por debajo de cero. La caja debe dejar vender. En **Insumos** debe salir «1 insumo en negativo.» y la harina con «En negativo». Toca **Ver en negativo**, abre la harina y toca **Ver qué se vendió**: deben salir solo las ventas.
   Vuelve a **Cuánto hay**, toca **Contar lo que hay**: el cursor debe quedar en la cantidad. Escribe 3. Antes de guardar debe decir cuánto hay, que contaste 3 y cuánto se suma. Toca **Volver**: debe decir «Dejaste sin guardar «Contar lo que hay».». Toca **Seguir**: el 3 debe seguir ahí. Envía un plato desde la caja, espera unos segundos y toca **Guardar**: no debe guardar, y debe salir un solo aviso: «Mientras contabas se vendió: ahora hay… Tu conteo es 3 kilos: …». Toca **Guardar** otra vez: debe quedar en 3 kilos.
10. Desconecta de internet el PC de caja y envía dos platos. A los 3 minutos abre **Inventario**: debe decir «Sin noticias de la caja desde…», que revises si está encendida y con internet, y que esas ventas se descuentan cuando vuelva. Conéctalo. En un minuto la harina debe bajar por los dos, y en **Movimientos** debe salir la hora en que se enviaron.
11. Apaga el inventario en **Bodegas**, envía un plato y vuelve a activarlo. La harina no debe cambiar.
12. Crea un insumo nuevo, agrégalo a la receta y envía un plato antes de decir cuánto hay. Debe salir «Sin contar · vendidos…» y arriba «1 insumo vendido sin contar.». Su ficha debe decir cuánto se vendió y que no lo sumes. Toca **Contar lo que hay**, pon 5 kilos y guarda: debe quedar en 5 kilos.

**Lo que decidió el dueño (22-dic-2026):**
- Lo que se cobra sin enviarlo a cocina se descuenta al cerrar la cuenta.
- En un pedido cancelado, lo que cocina marcó listo o servido es merma; lo demás vuelve.
- Al quitar una opción después de enviar, se usa la misma regla: merma si el plato ya estaba listo o servido; si no, vuelve.

**Lo que no se corrigió, y por qué:**
- **Un PC de caja con el reloj atrasado** no se puede distinguir de uno que estuvo sin internet antes de activar. El panel dice cuántos pedidos quedaron sin descontar; no adivina.
- **Lo que vuelve a un insumo archivado** queda en ese insumo.
- **Mientras un pedido lleve menos de 5 intentos de descontarse, no se puede contar** en esa sede (unos 15 minutos): el conteo quedaría mal. Después sí: el formulario dice antes de guardar «Hay 1 pedido sin descontar…» y que, si se descuenta después, se restará de lo contado. **Hay menos o hay más** se puede usar siempre.
- **Un plato sin receta que solo gasta por una opción**, cobrado, reabierto y enviado con la estación en otra bodega, si el cobro llega de último: al anularlo, ese insumo vuelve a la bodega del cobro y no a la del envío. El total es correcto; el reparto entre las dos bodegas, no. Se arregla con un ajuste en cada una.
- **Apagar y prender el inventario con cuentas abiertas** deja tres casos sin cubrir (última revisión de Codex, 22-dic-2026). Todos exigen, además, que algo llegue tarde a la nube. No se corrigen porque piden seguir cada unidad de un período al otro, y la salida es sencilla: apagarlo y prenderlo con las cuentas cerradas y contar después.
  - Una línea dividida en tres, con una de las divisiones de última: lo ya descontado se le puede asignar a la parte equivocada y queda sin descontar una unidad.
  - El aviso de «pedidos que no se descontaron» puede salir por una venta que sí se descontó, si su cobro llega de último.
  - Ese aviso puede quedarse hasta 7 días después de que el plato se movió a otro pedido y se descontó allí. La cantidad de insumos está bien.

**Para la 2.4:**
- Si se cuenta mientras hay ventas sin subir, esas ventas se restan al llegar. El conteo debe guardar su hora y compararse con lo que había en ese momento.

### Pantallas: cierre de pendientes de la Fase 1 ✅

Cierra los pendientes de pantallas del panel del dueño y de la caja que quedaban de la 1.11b, de «Salón y cocina» y de la unión de las ramas. Las decisiones del dueño: el panel edita todo ([ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)) y el soporte es un botón de WhatsApp con el número puesto en la nube.

**Qué trae:**
- **El panel edita todo** en **Editar** ([PANEL.md](PANEL.md#editar-111b)), con los mismos editores, reglas y permisos de la caja:
  - **Cocina e impresoras**: impresoras, timbre por impresora, tiempos de demora, cursos, **notas rápidas** y **«Mesas por mesero»**;
  - **Caja y pagos**: medios de pago, orden del cobro, **datáfonos**, propina, diferencia del cierre, impresoras de precuenta y del cajón, encabezado de la precuenta (reemplaza la pestaña «Caja» que solo tenía propina y diferencia);
  - **Personal y roles**: personas (PIN nuevo, correo o usuario) y roles con sus permisos.
  
  Lo que solo sabe o hace el PC de caja no sale en el panel: el estado de las impresoras, «Imprimir prueba», «Probar el cajón», las impresoras de Windows (el nombre se escribe), las pantallas de cocina, los equipos, bloquear (está en **Personal**, 1.11d) y dar una contraseña temporal.
- **Salir del Plano con cambios sin guardar** en el panel pregunta, sea por otra sección, otra pestaña de **Editar** o el «atrás» del navegador.
- **El timbre de cada impresora** se apaga sin internet en la caja, como los demás ajustes.
- **Menos toques en el celular:** quien edita tiene **Editar** en la barra de abajo (si no cabe, «Cocina» pasa a **Más**) y **Editar** abre en la última pestaña usada. Cambiar un precio: Editar → producto → Guardar (3, antes 4). Agregar una mesa a la zona: Editar → forma de la mesa → Guardar (3, antes 5).
- **Archivar una zona entera pide confirmar**: «¿Archivar Terraza y sus 6 mesas? …».
- **«Más»** lleva tres puntos en vez del «+» (que parecía «agregar»).
- **Los filtros de la carta** en el celular muestran una sombra y una flecha en el borde mientras hay más categorías a la derecha (o a la izquierda).
- **El plano en el celular** usa todo el ancho de la pantalla en el panel.
- **Pestañas de verdad** para el lector de pantalla (`role="tablist"`, `tab`, `aria-selected` y `tabpanel`; las flechas, Inicio y Fin cambian): «Qué editar» de la carta, «Qué ver» de Personal y roles, y las de **Editar** en el panel.
- **Contraste:** medidos todos los grises (`text-muted`) sobre el fondo, las tarjetas, lo hundido y los tonos suaves, en Faro y La Spritzzería, claro y oscuro: todos pasan AA (el más bajo, 5,3:1 en claro y 6,6:1 en oscuro). Lo que fallaba era el texto **desvanecido** con opacidad (una impresora archivada, una persona inactiva, una sesión cerrada, lo ya revisado y las teclas de atajo en los botones: hasta 2,7:1). Ahora no se desvanece: lo archivado va con borde punteado sobre fondo hundido. Una prueba nueva impide volver a desvanecer texto.
- **Cerrar un producto con una nota escrita** pregunta «Escribiste una nota y el producto no se agregó. ¿Salir sin agregarlo?», con «Seguir aquí» como opción segura.
- **«Para revisar»** en la caja (para quien cierra la caja o ve reportes): los eventos que el PC de caja guardó con un aviso (conflicto), apartó (cuarentena) o no aceptó en los últimos 7 días, explicados en español, con «Marcar como revisado», «Abrir la mesa» (mientras el pedido siga abierto), «Ir a la caja» (si mueve dinero, se resuelve en el cierre) y «Descartar» (solo quien administra equipos). Rutas en [SYNC.md](SYNC.md).
- **«Escribir a Faro por WhatsApp»** donde una pantalla dice «avisa a Faro» (entrar al panel, la instalación, **Copia en la nube**, la barra de la caja y el cierre). El número se pone en la nube con `admin support-whatsapp` ([PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md#el-whatsapp-de-soporte-de-faro)); sin número, las pantallas solo dicen «avisa a Faro».
- **Documentos:** los pasos a mano que todavía decían «emparejar» ahora dicen entrar ([ADR-019](DECISIONES.md#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros)).
- **La pantalla del pedido** quedó partida en archivos más pequeños (`OrderEntry.tsx`, `OrderMenu.tsx`, `OrderTicket.tsx`, `OrderLinePanels.tsx`, `TableMarkBar.tsx`, `order-entry-commands.ts`, `order-entry-helpers.ts`), sin cambiar lo que hace.

**Migraciones:** la **12** de la nube (`faro_settings`, para el número de soporte). El hub no tiene migración nueva: guarda el número en `hub_settings`.

**Al publicar:** la migración 12 y el Worker; luego el hub. El panel nuevo funciona con la nube que ya tiene la 1.11b.

**Queda pendiente:**
- La demora se ve distinta en la caja y en el panel (anillo con minutos en la caja, «Cocina demorada» en el panel): **para el dueño**.
- En el celular, «Impresoras listas» sigue sin verse (no cabe junto a la conexión); solo se ve cuando una falla. El mesero no necesita verlo cuando todo está bien.
- Juntar y mover productos siguen con sus toques (mueven dinero): para revisarlo con el dueño, como quedó en «Salón y cocina».
- **Lo que no se corrigió de la revisión** (Codex, `revisor-ux` y `qa-pruebas`; lo demás quedó corregido):
  - un cobro apartado (cuarentena) sigue «por revisar» después de cerrar la caja: marcarlo resuelto al cerrar es de la tarea de dinero que trabaja el rescate de pagos en el cierre;
  - en la caja, un segundo guardado sin recargar todavía no se revisa contra lo que otro cambió (en el panel ya sí: cada guardado sigue con la versión que dio el anterior);
  - archivar una impresora, una persona o un rol sigue pidiendo confirmar (se puede volver a poner); cambiarlo por «Deshacer» queda para revisarlo con el dueño;
  - en «Caja y pagos», tocar un medio de pago espera a la nube antes de verse cambiado (sin «Deshacer»);
  - en el celular del panel, «Personal» sigue en «Más» (bloquear son 5 toques) y los nombres de la barra van a 14 px;
  - «Para revisar» no muestra cuántos hay en el menú (decisión de abajo).

**Decisiones para validar con el dueño:**
- El panel no bloquea personas, no da contraseñas temporales, no maneja equipos ni pantallas de cocina, ni imprime pruebas: eso queda en la caja (bloquear también en **Personal** del panel).
- En el panel, quien tiene cuenta ligada sale como lista; si debe cambiar su contraseña solo lo sabe el PC de caja.
- «Editar» sube a la barra del celular y «Cocina» pasa a «Más» para quien edita.
- «Para revisar»: no hay «Aceptar» para lo apartado; lo que mueve dinero se resuelve en el cierre de caja; lo ven quienes cierran la caja o ven reportes, y descartan quienes administran equipos; muestra 7 días (hasta 200); lo no aceptado no cuenta como pendiente y no hay contador en el menú.
- El soporte: un solo número para todos los restaurantes, público, con el mensaje «Hola, necesito ayuda con Faro.»; un PC que nunca se conectó a la nube no lo tiene.

**Cómo probarlo**

Prepara la caja y un celular como en [Antes de probar cualquier tarea](#antes-de-probar-cualquier-tarea), con la nube conectada (el PC de caja de prueba, `pnpm test-register`) y la impresora de prueba.

*Panel*
1. En el celular abre el panel y entra con tu correo de Administrador del sistema. En la barra de abajo debe estar **Editar** (con el lápiz) y **Más** con tres puntos; **Cocina** está dentro de **Más**.
2. Toca **Editar**. Debes ver las pestañas **Carta y precios**, **Plano**, **Cocina e impresoras**, **Caja y pagos** y **Personal y roles**.
3. En **Cocina e impresoras**, prende **Timbre al llegar una comanda** de una impresora, agrega la nota rápida «Sin limón» y prende **Mesas por mesero**. En la caja, en unos segundos, **Cocina e impresoras** debe mostrar los tres cambios. En el panel no deben salir «Imprimir prueba» ni las pantallas de cocina, sino «Las pantallas de cocina se configuran desde la caja del local…».
4. En **Caja y pagos**, agrega un datáfono «Bold 2» y cambia la propina sugerida. En la caja, **Caja y pagos** debe tenerlos.
5. En **Personal y roles**, crea un mesero «Prueba» con PIN: debe salir su PIN una vez. En un celular del local, entra con ese PIN. En el panel, al abrir a esa persona, no debe haber «Bloquear» ni «Contraseña temporal», sino el texto que manda a **Más → Personal**.
6. **Conflicto:** abre **Cocina e impresoras** en la caja y en el panel. Cambia los tiempos de demora en el panel y guarda. En la caja cambia las notas rápidas y guarda: debe salir «Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.» y la pantalla mostrar lo del panel.
7. **Salir sin guardar:** en **Editar → Plano**, mueve una mesa sin guardar. Toca **Carta y precios**: abajo debe salir «Tienes cambios sin guardar en esta zona.» con **Descartar los cambios**, **Guardar y seguir** y **Seguir editando**. Toca **Seguir editando**. Ahora toca **Hoy** en la barra: pregunta igual. Usa el «atrás» del navegador: también.
8. Toca **Plano → Cuadrada** y **Guardar**: la mesa nueva queda. Sal a **Hoy** y vuelve a **Editar**: abre en **Plano** (la última pestaña).
9. En el plano, elige la zona, toca **Archivar esta zona (y sus mesas)**: debe preguntar «¿Archivar … y sus N mesas?». Toca **No**: no cambia nada.
10. En un celular de 320 px de ancho, el plano debe usar todo el ancho.
11. En **Carta y precios**, con muchas categorías, el borde derecho de los filtros debe tener una sombra con una flecha; al llegar al final, se va.

*Caja*
12. Quita el internet del PC de caja y espera un minuto. En **Cocina e impresoras**, el interruptor **Timbre al llegar una comanda** debe verse apagado y no dejar tocarlo.
13. En **Carta**, con un lector de pantalla (VoiceOver), las opciones «Productos · Grupos de opciones · Categorías» deben leerse como pestañas («pestaña, seleccionada, 1 de 3»). Las flechas cambian de pestaña. Igual en **Personal y roles**.
14. En un pedido, toca un producto con opciones, escribe una nota y cierra el panel: debe preguntar «Escribiste una nota…». **Seguir aquí** conserva la nota; **Salir sin agregar** cierra.
15. En modo oscuro, en **Cocina e impresoras**, archiva una impresora: debe verse con borde punteado y el texto con el mismo contraste que las demás.

*Para revisar*
16. Entra en la caja como Cajero. En el menú debe estar **Para revisar**. Ábrelo: con todo bien, «No hay nada por revisar.».
17. Pon un celular en modo avión y cambia una mesa que, al mismo tiempo, cambias desde la caja (por ejemplo, agrega un producto a la Mesa 12 en los dos). Quita el modo avión. En **Para revisar** debe salir el aviso en español, con la mesa, quién y desde qué equipo, **Abrir la mesa** (si el pedido sigue abierto) y **Marcar como revisado**. Márcalo: pasa a «Ver lo ya revisado en los últimos 7 días (1)».
18. Si algo quedó apartado y no mueve dinero, quien administra equipos ve **Descartar**, que pregunta «¿Descartarlo? No se aplicará nunca…». Un Cajero ve «Descartarlo lo hace quien administra los equipos.». Si mueve dinero, sale **Ir a la caja** (se resuelve en el cierre).
19. Un mesero no ve **Para revisar**.

*Soporte*
20. Pon el número con `admin support-whatsapp` (pasos en [PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md#el-whatsapp-de-soporte-de-faro)). En el PC de caja, en **Copia en la nube**, cuando haya un cambio rechazado, debe salir **Escribir a Faro por WhatsApp**; al tocarlo se abre WhatsApp con «Hola, necesito ayuda con Faro.».
21. Quita el número con `admin support-whatsapp none`: las pantallas dicen solo «avisa a Faro», sin botón.

**De la revisión, corregido:** «Para revisar» ya no muestra la sesión de otros equipos ni la firma; descartar es final (si el equipo lo reenvía, se rechaza «discarded»); un pedido que el PC nunca tomó se nombra por su apertura; un conflicto con un segundo problema (precio distinto) lo muestra; «al pedido» y «del pedido»; ids como «constructor» no rompen los textos; el número de soporte guardado se relee igual (también uno de Islandia, +354, o uno guardado con «+»); «Editar» quita al instante el editor de un permiso perdido; el panel lee la cocina y la caja de una sola versión, encadena la versión de cada guardado y no deja salir dos guardados a la vez sin versión; las flechas con Alt o Ctrl ya no cambian de pestaña; la pregunta de archivar no pasa a otra zona; «Imprimiendo» va en ámbar; en el panel, una estación sin impresora dice que la pantalla de cocina se ve en la caja; «Ir a la caja» solo para quien cierra la caja.

**Pruebas:** en la app, la fuente del panel para cocina, caja y personal (configuración unida de restaurante y sede, conflictos, versión que se devuelve si falla), pestañas y teclado, barra del celular, salir con cambios, archivar una zona, la nota al cerrar, el timbre sin internet, el borde con más categorías y que ningún texto se desvanezca; las de «Para revisar» y del soporte en el hub, la nube y la app.

### 1.11b — La nube es la dueña de la carta, la configuración, el personal y el plano ✅

Decisiones del dueño del 18-dic-2026 en el [ADR-021](DECISIONES.md#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano). La bajada está en [SYNC.md](SYNC.md#registros-de-la-nube-tarea-111b), las rutas del panel en [PANEL.md](PANEL.md#editar-111b) y las tablas en [MODELO_DATOS.md](MODELO_DATOS.md#registros-de-la-nube-tarea-111b).

**Qué trae:**
- **La nube guarda una sola versión** de la carta, la configuración, el personal y los roles (del restaurante) y del plano, las impresoras y los datáfonos (de cada sede). Migración 8: tablas `records`, `record_counters`, `record_changes` y `photos`, con seguridad por fila. Las copias que ya tenía (La Spritzzería y Faro Pruebas) pasaron a esas tablas sin perder nada.
- **Las mismas reglas en la nube y en el hub** (`packages/core/src/records`), con los mismos permisos.
- **La caja edita a través de la nube**, con las mismas pantallas:
  - al guardar, el hub revisa las reglas, reenvía a la nube y aplica lo que ella guardó;
  - **sin internet** los editores se ven pero no dejan guardar, con el aviso «Sin internet no se puede editar…»; agotar sí funciona;
  - **si alguien guardó primero**, sale «Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.» y la pantalla muestra lo nuevo.
- **La bajada a los hubs:** al guardar, la nube avisa por `HubChannel` (`records_changed`) y cada hub baja lo que le falta. También al arrancar, al reconectar y cada 5 minutos. Un hub que vuelve después de días baja todo de una vez. Sin internet sigue sirviendo lo último que bajó.
- **Desde el panel**, en **Más → Editar**: la carta y los precios, el plano y la marca (con los mismos editores de la caja), y la propina sugerida y el cierre de caja.
- **Fotos de la carta en R2** (bucket privado `faro-photos`): el panel y la caja suben las nuevas, las que tenía el hub suben una vez y un PC nuevo las baja. Para verlas hace falta sesión.
- **La copia `copy` se retiró:** el hub ya no la sube; un PC nuevo recibe una que la nube arma con los registros. Un hub viejo que la siga mandando no se rompe. Se cierra el pendiente «la copia pasa de 4 MB» de la 1.12.
- **De paso:**
  - el Cajero de fábrica recibe los permisos de una instalación nueva, sin devolver los que el restaurante le quitó a mano;
  - `admin account` sobre un vínculo anulado ya no dice «ya administraba»;
  - guardar dos veces seguidas una persona nueva no crea dos (la pantalla elige su id al abrirse).
- **Migraciones:** la 8 de la nube y la **0009** del hub (`cloud_records`). Las dos aceptan números salteados. Después de unir las ramas: la 9 de la nube es de la 1.11c-3 y la 0008 del hub de «Caja y dinero»; la 6 y la 7 de la nube y la 0007 del hub no existen.

**Queda pendiente:**
- **Publicar, en este orden** (pasos en [PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md#publicar-la-fase-1-completa-diciembre-de-2026)):
  1. crear el bucket: `cd apps/cloud && npx wrangler@4.149.0 r2 bucket create faro-photos`;
  2. la migración 8 de la nube (`pnpm --filter @pos/cloud migrate`);
  3. el Worker (`pnpm --filter @pos/cloud run deploy`);
  4. el hub (instalador nuevo con la 0009);
  5. recargar cada equipo.
- ~~**El panel todavía no edita** el personal y los roles (altas, PIN nuevos, contraseñas temporales), las impresoras ni los datáfonos~~. Hecho en el cierre de la Fase 1 (sección «Pantallas: cierre de pendientes de la Fase 1»).
- **Medir en Cloudflare real** el CPU de scrypt al crear un PIN (costo 15) y el tiempo de una bajada grande.
- **Un guardado sin recargar no se revisa** contra lo que otro cambió (para no chocar con el guardado propio). Las pantallas de cocina y de caja ahora recargan al chocar.
- ~~**En el panel, salir del plano con cambios sin guardar** no pregunta~~. Hecho en el cierre de la Fase 1 (sección «Pantallas: cierre de pendientes de la Fase 1»).
- **Lo que no se corrigió de la revisión del 18-dic-2026** (Codex, QA y dinero quedaron corregidos salvo esto):
  - ~~dinero: la carta unida de dos sedes no se valida con las reglas después de unirla~~: hecho en «Dinero: cierre de los pendientes de la Fase 1». Después de unir (migración 8 y cada copia que sube un hub viejo) la nube revisa toda la carta con las reglas del editor. Corrige sola el precio de un producto con variantes (el de la más barata). Anota en el registro del Worker lo demás (también un grupo de opciones enlazado dos veces: archivarlo dejaría sin ese grupo al PC de la sede que lo tiene; el PC nuevo ya baja uno solo por par), y cuándo dos sedes traen otro precio o tarifa para el mismo registro. `admin review-menu [restaurante]` hace la misma revisión cuando se quiera;
  - ~~dinero: la copia que sube un hub viejo no pasa por las reglas de la carta~~: hecho en el mismo cierre. Lo que las reglas rechazan no entra (la nube conserva el suyo), ni lo que apunta a algo rechazado. Lo archivado siempre entra;
  - dinero: en un PC nuevo la revisión del precio copiado usa la numeración de la nube. **No se cambia:** un equipo del PC viejo no puede entregar su cola al nuevo (su token es del PC viejo y sus sesiones van a cuarentena), y lo peor posible es un `price_mismatch` de más, que no mueve dinero;
  - ~~dinero (bajo): el tope de la propina y los montos del umbral están escritos en varios lugares; el porcentaje se escribe con punto~~: hecho. Están una sola vez en `@pos/core` y el porcentaje sale con coma («7,5 %»);
  - dinero (bajo): el hub pide `edit_catalog` para el precio de un producto que todavía no bajó (la nube no); es más estricto, no inseguro;
  - ~~UX: cambiar un precio desde el celular son 4 toques (Más → Editar → producto → Guardar) y agregar una mesa, 5~~. Hecho en el cierre de la Fase 1 (sección «Pantallas: cierre de pendientes de la Fase 1»).
  - ~~UX: archivar una zona entera no pide confirmación; el icono de «Más» es un «+»; los filtros de la carta en el celular no muestran que hay más a la derecha; el plano en un celular de 320 px es estrecho; las pestañas usan `aria-pressed` en vez de un `tablist`; el contraste de `text-muted` en modo oscuro está sin medir~~. Hecho en el cierre de la Fase 1 (sección «Pantallas: cierre de pendientes de la Fase 1»).
  - un registro que el hub no puede aplicar porque su id ya lo tiene otro tipo de registro se informa y se aparta; si tenía hijos, la bajada entera falla hasta corregirlo en la nube (no pasa con ids ULID generados por Faro).
- **Para validar con el dueño:**
  - dos sedes con cartas distintas quedan con la unión de las dos (gana el último cambio);
  - ver una foto pide sesión;
  - la nube calcula el verificador del PIN (y no el navegador).

**Cómo probarlo** (después de publicar el bucket, la nube, el Worker y el hub):

1. En el PC de caja de prueba (`pnpm test-register`, ver [PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md#un-pc-de-caja-de-pruebas-en-el-mac)), arranca la versión nueva. En los registros debe salir «Database updated to version 9.» y, en la barra, «Nube al día».
2. En el celular abre el panel y entra con tu correo de Administrador del sistema. En **Más** debe aparecer **Editar**.
3. **Del panel a la caja:** en **Editar → Carta y precios**, abre un producto, cambia su precio y toca **Guardar**. Debes ver «Guardaste …». En la caja, en unos segundos, el producto tiene el precio nuevo (también al pedirlo desde un celular).
4. **De la caja a la nube:** en la caja abre **Carta**, cambia otro precio y guarda. En el panel, sal de **Editar** y vuelve a entrar: debe salir el precio nuevo.
5. **Conflicto:** abre el mismo producto en la caja y en el panel, sin guardar. Cambia el precio en el panel y guarda. Luego cambia el precio en la caja y toca **Guardar**: debe salir **«Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.»** y la carta debe mostrar el precio del panel. Ciérralo, ábrelo otra vez, cambia el precio y guarda: ahora sí.
6. **Sin internet:** desconecta el internet del PC de caja y espera un minuto. Abre **Carta**, **Plano**, **Personal y roles** o **Caja y pagos**: arriba debe decir «Sin internet no se puede editar…» y los campos y botones deben estar apagados. Abre una mesa y agrega productos: vender sigue igual. **Agota** un producto: funciona.
7. **Días sin internet:** con el internet todavía desconectado, cambia en el panel dos precios, una mesa del plano y la propina sugerida. Conecta el internet otra vez: en menos de un minuto la caja tiene los tres cambios, sin reiniciar.
8. **Personal:** en la caja, en **Personal y roles**, crea un mesero con PIN (con internet). Toca **Guardar** dos veces seguidas rápido: debe quedar una sola persona. Su PIN debe servir en un celular.
9. **Fotos:** en la caja, en **Carta**, ponle una foto a un producto. En el panel, en **Editar → Carta y precios**, ese producto debe mostrar la foto. Cámbiala desde el panel: en la caja debe salir la nueva.
10. **PC nuevo:** instala otro PC de caja de prueba desde la nube (como en la 1.12). Debe bajar la carta con sus fotos, el plano, el personal con sus mismos PIN y la propina que cambiaste en el panel.
11. **Dos sedes** (si el restaurante de prueba tiene dos): cambia un precio desde el panel de una sede; la otra sede también lo recibe. Mueve una mesa en el plano de una: la otra no cambia.

### 1.11c-3 — Reportes de cualquier período en el panel ✅

El dueño decidió que el panel muestre **cualquier período, sin límite**. Las fórmulas están en [KPIS.md](KPIS.md#sumar-períodos-tarea-111c-3) y las rutas en [PANEL.md](PANEL.md#migración-9-tarea-111c-3).

**Qué trae:**
- **Resúmenes por día operativo en la nube:** tabla `report_days`, migración 9. Se calculan con el mismo código del hub, partido en «partes que se suman» y «lo que se calcula al final».
  - Cada evento nuevo marca viejos los días que puede cambiar, también los que llegan tarde o fuera de orden.
  - El panel calcula lo que falte al pedir el reporte. En un período largo dice «Preparando el reporte: X de Y días…».
  - `admin rebuild-reports` rehace todo un restaurante.
- **Sumar períodos:** dos pruebas de propiedades comprueban que sumar los días da peso por peso lo mismo que calcular desde los eventos.
  - Lo que no se suma sale de las partes sumadas: ticket promedio, gasto por comensal, ticket por mesero e impuesto en pesos.
  - Medido: un año ya calculado se suma en unos 60 ms. Calcular 62 días al volumen del piloto toma unos 3 s, con unos 10 MB por tanda de 7 días, lejos de los 128 MB del Worker.
- **En el panel:**
  - «Este mes», «Mes pasado», «Este año» y fechas libres sin límite;
  - con más de 31 días, las anulaciones, cancelaciones y descuentos salen en totales;
  - el CSV trae «Ventas por día»;
  - en el Salón, la marca «Cocina demorada» o «Cocina muy demorada»;
  - en Hoy, la tarjeta «Cajas abiertas».
- **En la caja instalada desde la nube:** pide a la nube los días anteriores a su instalación y los suma a los suyos. Sin internet, muestra solo desde la instalación y lo dice. Los cierres de esos días no se reimprimen ahí.
- **Pendientes cerrados:**
  - revocar el último PC de la sede cierra al instante los sockets del panel;
  - el código de un solo uso no deja entrar un segundo PC activo a una sede;
  - la bajada de un PC nuevo se pagina en SQL y se niega si dos eventos tienen la misma secuencia.

Revisado por Codex, `auditor-dinero`, `qa-pruebas` (unas 110 pruebas nuevas de bordes) y `revisor-ux`. Se corrigió:
- un pago que llegaba después de su anulación no rehacía el cierre del turno que lo anuló;
- sin nube, la caja sumaba pedazos de días anteriores a su instalación;
- la consulta a la nube podía pasar los 8 s que la caja espera al hub;
- tras perder la respuesta del registro, escribir otro código dejaba el PC sin poder conectarse;
- se ofrecía reimprimir cierres que el PC no tiene;
- tras perder la respuesta del registro, un segundo intento fallido ya no borra el primer id;
- el panel seguía preguntando al salir de Reportes;
- textos, colores y anuncios de lector de pantalla.

**Queda pendiente:**
- **Publicar, en este orden:**
  1. la migración 9 (`pnpm --filter @pos/cloud migrate`);
  2. el Worker (`pnpm --filter @pos/cloud run deploy`);
  3. `CLOUD_URL=… pnpm --filter @pos/cloud admin rebuild-reports <restaurante>` para La Spritzzería y para Faro Pruebas (rehace los días que el Worker viejo guardó entre los pasos 1 y 2);
  4. el hub (instalador nuevo).
- **Un día con eventos y sin fila** (si se olvida el paso 3) no sale en el panel. La nube no lo detecta sola: hacerlo en cada reporte costaría leer todos los eventos del período.
- **Tiempos promedio** (cocina, mesa): los reportes no los tienen. Cuando lleguen, se guardará la suma de minutos y cuántos.
- **La caja** sigue con 62 días y sin «Este año».
- **Las fotos de los productos** van con la 1.11b.
- **Para validar con el dueño:**
  - un solo PC de caja activo por sede: para cambiar de PC se instala el nuevo con la cuenta de Faro;
  - con más de 31 días, el detalle sale en totales; un descuento quitado al reabrir cuenta como un renglón más (con monto negativo), igual que en la lista;
  - si la caja no alcanza la nube, muestra solo lo suyo con un aviso.

**Cómo probarlo** (después de publicar):

1. En el celular, abre el panel (`https://faro-api.johanyepes.workers.dev/r/la-spritzzeria`) y entra con tu correo. En **Reportes** deben salir **«Este mes»**, **«Mes pasado»** y **«Este año»**, todos activos.
2. Toca **«Este año»**. Puede decir unos segundos «Preparando el reporte: X de Y días…»; luego salen las ventas del año. Tócalo otra vez: ahora sale al instante.
3. Compara con la caja: en el PC de caja abre **Reportes → Mes pasado**. La venta, las cuentas, el ticket promedio, los impuestos y los medios de pago deben dar **exactamente** lo mismo que en el panel.
4. En el panel, elige **Otras fechas** con más de 31 días. En «Anulaciones y cancelaciones» y «Descuentos y cortesías» deben salir cuántos y cuánto, con la nota «Para ver cada anulación y cada descuento, elige un período de hasta 31 días.».
5. Toca **Descargar CSV** y ábrelo en Excel. Debe traer la sección **«Día · Ventas · Cuentas · Comensales · Propinas»**, con un renglón por día.
6. En **Hoy**, con una caja abierta, debe salir **«Cajas abiertas ahora»**, con quién la abrió, a qué hora y el efectivo que debe haber. Tócala: debe ir a **Caja**.
7. En el celular de un mesero, manda una comanda y no la marques lista. Pasados los minutos de demora de la cocina, en el **Salón** del panel la mesa debe llevar **«Cocina demorada»** en la lista y una marca con un reloj en el plano. La leyenda dice «Cocina demorada 1».
8. En el PC de caja de pruebas del Mac (`pnpm test-register`, instalado desde la nube), abre **Reportes → Mes pasado**. Debe decir en gris que los días antes de la instalación vienen de la nube, y las cifras deben ser las del panel. Desconecta el internet y toca otra vez **Mes pasado**: debe salir el aviso «Estos totales solo cuentan desde el…» con **Intentar de nuevo**.
9. En la consola, revoca ese PC de pruebas (`admin revoke <hub>`) con el panel abierto en el Salón. El panel debe volver a «Entrar» al instante, si esa sede no tiene otro PC.
10. Pide un código nuevo (`admin code`) y escríbelo en **Copia en la nube** de un PC revocado cuando la sede ya tiene otro conectado. Debe decir «Esta sede ya tiene otro PC de caja conectado…».

### Sincronización, hub y nube: cierre de pendientes de la Fase 1 ✅

Cierra los pendientes de sincronización, hub, nube y solidez interna que quedaban en las tareas de la Fase 1 (sin las pantallas de caja y panel ni el dinero, que van en otras dos ramas).

**Qué cambió:**
- **La cuarta revisión de Codex de la 1.15** (los siete hallazgos):
  - una sede sin su primera lista de personal protege la cuenta de quien confirmó ahí, sin darle huella;
  - una sede cuya lista no cambia vuelve a subirla cuando cambia el sello de las cuentas;
  - las sesiones abiertas antes de la 0005 con la contraseña de recuperación se cierran al olvidarla (migración 0011);
  - al volver la red, el hub revisa las cuentas aunque el sello no haya cambiado;
  - una respuesta de la nube sin `last_sequence` ya no la da por alcanzable;
  - al cerrar las sesiones de una temporal local, el equipo se entera de inmediato;
  - una respuesta tardía de «confirmar cuenta» ya no cae sobre la sesión de la siguiente persona.
- **Pruebas de impresión en GitHub:** las dos pruebas al azar que pasaban de 5 s («un nombre nunca da órdenes a la impresora» y «a 58 mm ninguna línea se pasa del ancho») usan generadores rápidos y una sola comprobación por caso; una prueba aparte recorre todos los caracteres.
- **Comprobar contraseñas y PIN no detiene al hub:** scrypt corre fuera del hilo principal en las rutas de entrar, autorizar y cambiar contraseña. La nube sigue con la versión directa (los Workers no tienen hilos aparte).
- **Transacciones anidadas con savepoint:** si una de adentro falla y quien la llama sigue, lo que alcanzó a escribir se deshace.
- **Equipos:**
  - al registrarse un equipo nuevo, el hub retira los celulares de mesero sin usar en 30 días, y con 60 equipos activos también el que lleva más tiempo sin usarse (si pasaron 12 h). Las cajas y las pantallas de cocina solo se retiran a mano. A nadie se le niega la entrada;
  - un celular de mesero y una pantalla de cocina ya no reciben la caja (turnos, arqueos, entradas y salidas) ni la auditoría. Un equipo que pasa a caja baja todo otra vez.
- **Permisos que cambian:** quien ya está trabajando ve los botones nuevos sin volver a entrar (al cambiar la carta, el personal o los roles, y al reconectar).
- **Precios y agotados:**
  - el hub revisa el precio de los extras de `ItemModifiedAfterSend` con la versión de la carta de la línea;
  - un producto agotado que llega de un equipo sin conexión se acepta con el conflicto nuevo `sold_out`;
  - cada evento guarda un conflicto de cada tipo (antes uno solo tapaba a los otros).
- **«Lo más pedido»** sale de toda la sede (los últimos 14 días), no de lo que vio cada celular.
- **Mensajes del hub:** el equipo revisa cada mensaje con el esquema de su tipo e ignora lo que no cuadra.
- **Salir sin conexión** cierra la sesión en el hub apenas vuelve la red.
- **Dos pestañas:** en un mismo navegador solo una pestaña usa el POS. La otra dice «Faro está abierto en otra pestaña» con **Usar aquí**.
- **Un producto cuyo impuesto se archivó** ya no desaparece de la carta. Cada venta queda con `price_mismatch` para revisarla.
- **Un PC de caja reinstalado desde la nube** baja también las reservas, las mesas sucias y los agotados que siguen vigentes aunque sean de antes.
- **Panel en vivo:** una unión de pedidos que solo subió un PC de caja revocado ya no esconde nada.
- **La prueba del logo** que fallaba al azar espera a que todo se quede quieto.
- **La revisión de Codex de esta rama** (catorce hallazgos, todos corregidos menos el de la pantalla de conflictos, que queda pendiente):
  - la pestaña que espera no carga la sesión, no la vence ni la toca; «Usar aquí» la vuelve a leer como está, y si otra pestaña se la quita a la vez se queda esperando;
  - las pestañas se ponen de acuerdo también en `http://192.168…` (allí el navegador no tiene Web Locks): por un `BroadcastChannel`;
  - salir guarda primero el cierre y después olvida la sesión; lo que guarda no es el secreto (que firma eventos) sino su huella, que solo sirve para cerrar esa sesión (`/api/sessions/close-later`). Lo que el hub no oyó se reintenta cada 30 s y al reconectar;
  - un equipo que pasa a pantalla de cocina (o a caja) recibe por su conexión abierta lo que ve su tipo nuevo, sin reconectar;
  - una caja nueva en un navegador que ya había bajado datos como celular baja todo otra vez; el cursor en 0 se guarda después de detener la conexión anterior;
  - entrar, autorizar y abrir sesión miran otra vez si el equipo fue retirado o cambió de tipo mientras se calculaba scrypt;
  - restablecer una contraseña vuelve a revisar la sesión y el permiso de quien la pidió justo antes de cambiarla o mandarla a la nube;
  - al cerrar las sesiones de quien recibe una contraseña nueva de la nube, sus equipos se enteran de inmediato;
  - sumar unidades a una línea de un producto agotado también queda con `sold_out`;
  - el hub busca el `previous_until` una vez por tipo de equipo y evento, no una por conexión;
  - una lista vacía de «Lo más pedido» del hub se respeta (no se cambia por la del celular);
  - de dos revisiones de permisos seguidas vale solo la última respuesta;
  - el equipo revisa también `affects`, `assignments`, `authorized_by_id` y `unapplied` de cada evento que llega.
- **Segunda revisión de Codex de los arreglos** (seis hallazgos, todos corregidos):
  - dos pestañas que abren a la vez por `http://` se ponen de acuerdo (gana la que preguntó primero; de dos «Usar aquí» a la vez, la última);
  - salir guarda el cierre y olvida la sesión en una sola transacción: cerrar la pestaña en el medio no la revive;
  - los cierres guardados por la versión anterior (con el secreto) se pasan a huella antes de mandarlos;
  - la cola de cierres se lee y se escribe en una sola transacción: un reintento no borra un cierre nuevo;
  - el tipo «caja» y el cursor en 0 se guardan juntos;
  - una pestaña a la que le quitan el turno mientras lee la base no se conecta ni carga la sesión.

**Migraciones:** hub `0011_phase1_closing`:
- cierra las sesiones de antes de la 0005 de quien tiene recuperación local;
- rehace `conflicts` con el tipo `sold_out` y un conflicto de cada tipo por evento.

La nube no tiene migración nueva (la 11 no se usó).

**Queda pendiente:**
- **La foto inicial (`foto`)**: un equipo nuevo o sin datos baja todos los eventos por páginas. Con el volumen del piloto es rápido. La foto llega cuando un local lo necesite.
- **Las proyecciones guardadas en la base:** el hub repasa todos los eventos al arrancar. Medir con el piloto cuánto tarda con meses de datos antes de hacerlo.
- **El pedido de rescate:** un ítem que llega a un pedido ya cerrado sigue siendo el conflicto `order_closed`, y el equipo avisa que no fue a cocina. Abrir solo un pedido nuevo pondría dinero en otra cuenta sin que nadie lo decida. Va con el dueño (ver «Decisiones para validar»).
- **`affects`:** sigue vacío. Solo lo necesitan el pedido de rescate y anular un ítem que otro movió sin conexión.
- **Borrar `unappliedEvents`:** cuando pasen 14 días desde la publicación del hub (1.7b).
- **Retirar no es para siempre:** un celular retirado que borra sus datos puede volver a entrar como equipo nuevo si alguien sabe un PIN válido. Para sacar a una persona: bloquearla o cambiarle el PIN.
- **Ver los conflictos en la caja:** el hub los guarda (`sold_out`, `price_mismatch`, `order_closed`…) pero la caja todavía no tiene una pantalla que los liste. Es una pantalla, va con la rama de la caja y el panel.
- Las pruebas Playwright quedan para la 1.14.

**Decisiones para validar con el dueño:**
- Un producto con el impuesto archivado se sigue vendiendo, y cada venta queda para revisar (`price_mismatch`).
- Un agotado que llega sin conexión se acepta y se marca (`sold_out`), nunca se rechaza.
- «Lo más pedido» usa los últimos 14 días de operación y se recalcula cada 10 minutos.
- Un cambio de extras después de enviar vale si coincide con la versión de la carta de la línea o con la de ahora.
- Equipos: retiro automático a los 30 días sin uso, tope de 60 activos, y nunca automático para cajas y pantallas de cocina.
- La migración 0011 cierra las sesiones viejas de quien tiene recuperación local. Puede cerrar alguna abierta con la contraseña normal: esa persona vuelve a entrar.
- Una sede sin su primera lista de personal protege la cuenta, pero no le da huella hasta que llegue la lista.
- El pedido de rescate se deja como conflicto, sin pedido nuevo automático.

**Cómo probarlo a mano:**

Antes: `nvm use 24`, cierra el hub y arráncalo con la versión nueva (`pnpm --filter @pos/app build && pnpm --filter @pos/hub start`). La base pasa a la migración 0011.

1. **Dos pestañas:** en el PC de caja abre el POS en una pestaña y luego en otra. La segunda debe decir «Faro está abierto en otra pestaña». Toca **Usar aquí**: la segunda queda trabajando y la primera muestra el mismo aviso.
2. **Salir sin conexión:** en un celular entra con el PIN de un mesero y pon modo avión. Toca **Salir**. Quita el modo avión y en la caja abre **Personal y roles → Equipos**: en segundos el celular ya no tiene a nadie con la sesión abierta.
3. **Permisos sin volver a entrar:** con un mesero dentro de un celular, en la caja abre **Personal y roles**, edita el rol Mesero y quítale «Anular» (o dáselo). Guarda. En el celular, sin salir, abre una mesa con algo enviado: el botón **Anular** debe aparecer o desaparecer en segundos.
4. **Agotado sin conexión:** pon un celular en modo avión y agrega un producto a una mesa. En la caja, marca ese producto como agotado. Quita el modo avión: el pedido queda con el producto, sin rechazo. (El conflicto `sold_out` queda guardado en el hub; la caja todavía no tiene pantalla para verlo, ver «Queda pendiente».)
5. **Lo más pedido:** en un celular nuevo (o en una ventana privada), entra con un PIN y abre una mesa. «Lo más pedido» debe mostrar los productos que más se piden en el local, no una lista vacía.
6. **Impuesto archivado:** en **Editar → Carta**, archiva el impuesto de un producto (o pásalo a otro y archiva el viejo). El producto debe seguir en la carta del celular.
7. **Un celular que no recibe la caja:** abre la caja con una base y registra una entrada de efectivo. El celular de un mesero debe seguir al día con los pedidos, sin avisos de cambios pendientes.
8. **Dos pestañas en el celular:** en el celular abre el POS por la dirección `http://192.168…` en dos pestañas. La segunda debe decir «Faro está abierto en otra pestaña», igual que en el PC de caja.
9. **Pantalla de cocina sin reconectar:** en una tablet con la sesión de un administrador, conviértela en pantalla de cocina. Desde un celular, envía un plato: la tablet lo muestra sin recargar, y una entrada de efectivo en la caja no le llega.
10. **Reservas en un PC reinstalado:** reserva una mesa para pasado mañana. Instala el PC de caja de pruebas desde la nube (`pnpm test-register`, ver [PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md)): la mesa debe salir reservada. Esto requiere publicar el Worker con esta versión.

**Pruebas:** ver el resultado de `pnpm check` en el commit de esta sección. Hay pruebas nuevas en cada punto. Las que comprueban un arreglo fallan con el código de antes.

### Dinero: cierre de los pendientes de la Fase 1 ✅

Lo que quedó pendiente de dinero y caja al cerrar «Caja y dinero» y la 1.11b. Fórmulas en [DINERO.md](DINERO.md#lo-pendiente-de-cada-día-cierre-de-pendientes-de-la-fase-1) y [KPIS.md](KPIS.md).

**Qué hay:**
- **El fondo de propinas viaja al PC nuevo.** Al instalar un PC de caja desde la nube, además de los eventos desde ayer, baja lo que cada día anterior tiene pendiente del fondo (`GET /v1/hubs/tip-pool`) y lo guarda en `tip_pool_carried`. El fondo, sus días y el saldo anterior de los reportes quedan iguales a los del PC viejo. Un reporte que empieza antes de la instalación toma el saldo anterior de la nube (`tip_pool_opening`).
- **Lo pendiente de cada día.** El hub lleva de qué días son las propinas que faltan por pagar (`tipDays` en `@pos/core`). Siempre suman el saldo del fondo; la nube lo calcula con el mismo código (prueba de propiedades).
- **Pago de propinas con días.** En **Caja → Pago de propinas** salen los días con propinas por pagar («sáb 24 oct · $3.000»), todos elegidos. Se pueden quitar días; dice «De esos días falta pagar $X» y **Poner $X** llena el monto (luego se registra). No deja pagar más de lo que tienen los días elegidos ni más que el fondo (el hub lo rechaza con `tip_days_exceeded` o `tip_pool_exceeded`).
- **Devolver una propina ya repartida** se permite (el dinero es del cliente), pero antes avisa: «Esa propina ya se repartió: el fondo de propinas quedará en −$X…». Con el fondo en negativo, el pago de propinas lo explica y no deja pagar.
- **Rescatar pagos retenidos al cerrar la caja.** En el cierre, cada pago, anulación o devolución en revisión o rechazado trae **Registrar** (el dinero sí entró: se crea de nuevo como evento de quien cierra, con todas las reglas de un cobro) o **Descartar**, los dos con motivo. Queda un `ActionAudited` (`held_payment_recorded` o `held_payment_discarded`) y la copia retenida nunca se borra. Si el PC de caja no lo acepta, dice por qué («La cuenta ya está cerrada: reábrela…») y sigue retenido. Una vez guardado el conteo ya no se rescata (cambiaría lo esperado): vuelve atrás o explícalo. Cada fila dice de qué pedido es (si este equipo lo conoce) y a qué hora llegó. El evento que rescata tiene un id fijo para cada pago retenido: si el PC se cae a mitad del rescate, volver a tocar «Registrar» lo termina sin cobrar dos veces. Ese pago ya guardado no se puede descartar. Solo lo rescata la caja del turno, con el turno abierto, y solo la copia que se vio (si cambió, pide recargar).
- **Intentos fallidos en el panel:** cada intento fallido de entrar en el PC de caja (PIN o contraseña) sube a la nube apenas pasa; sin internet, al volver. En **Caja** del panel sale «Intentos fallidos de entrar hoy» con la hora, si fue con PIN o con contraseña, quién (o «no se sabe quién»), el equipo y si quedó en espera. Solo lo ven quienes cierran la caja o ven los reportes. Nunca se guarda ni se muestra lo que se escribió.
- **La carta unida de dos sedes y la copia de un hub viejo** pasan por las reglas del editor (ver la 1.11b): corrige sola el precio de un producto con variantes; lo demás (también un grupo de opciones enlazado dos veces) queda en el registro del Worker y en `admin review-menu [restaurante]`.
- El tope de la propina sugerida y el umbral del cierre están una sola vez en `@pos/core`, y el porcentaje sale con coma («7,5 %»).

**Migraciones:** hub `0010_tip_pool_carried`; nube **10** (`sign_in_failures`). Los intentos fallidos que ya subieron quedan como un cursor en `counters` (sin migración del hub).

**Al publicar, en este orden:**
1. la migración 10 de la nube (`pnpm --filter @pos/cloud migrate`);
2. el Worker (`pnpm --filter @pos/cloud run deploy`): sin él, un PC nuevo no se puede instalar (la instalación pide el fondo de propinas y falla si la nube no lo sabe dar);
3. el hub (instalador nuevo con la 0010);
4. recargar **todos** los equipos a la vez: una app vieja no conoce los `ActionAudited` nuevos.

**Decisiones para validar:**
- Una devolución de propina después de pagarla a los meseros **se permite** y deja el fondo en negativo hasta que entren propinas; no se pueden pagar más mientras tanto. Quién repone ese dinero es una regla del local **(validar con contador)**.
- Un pago de propinas toma de los días elegidos, del más viejo al más nuevo. Los pagos de antes de esta versión (que nombraban «hoy») toman de los días más viejos con propinas pendientes.
- La lista de días ofrece los 62 más viejos con algo pendiente (se paga del más viejo al más nuevo); un pago nombra hasta 31.
- Rescatar un pago retenido pide «Cerrar la caja» (no solo «Cobrar») y un motivo de al menos 3 letras. «Registrar» crea un evento nuevo de quien cierra; el original queda retenido como estaba, marcado como rescatado.
- Los intentos fallidos se ven en **Caja** del panel y solo los de hoy (la ruta acepta hasta 14 días atrás). Quien solo tiene «Cerrar la caja», sin «Ver todos los reportes», tiene permiso en la ruta pero no ve la pestaña **Caja**. Se muestran hasta 50 por día.
- Anular un pago cuya propina ya se repartió también se permite, con el mismo aviso del fondo en negativo.
- Un pago rescatado al cierre es del día y del turno del rescate (su propina queda pendiente en ese día), no del día en que llegó el retenido.
- La revisión de la carta corrige sola solo una cosa (el precio de un producto con variantes); lo inválido de un hub viejo se descarta y queda en el registro del Worker (el hub recibe 204).

**Queda pendiente:**
- **Cerrar una caja huérfana desde otro equipo con el PIN del administrador** (1.7): hoy se hace con «Seguir este turno aquí» desde la caja nueva (1.12), que pide que la vieja ya no esté en uso. Lo de un PIN de administrador es de acceso, no de dinero: queda para revisarlo con la tarea de pantallas.
- El hub sigue pidiendo `edit_catalog` para el precio de un producto que todavía no bajó (más estricto, no inseguro).
- Lo que la revisión de la carta informa solo queda en el registro del Worker; la revisión no mira mesas con el mismo nombre en sedes distintas.
- Las pruebas Playwright de estos flujos quedan para el final de la fase.
- Un rol propio con «Anular pagos» pero sin «Cobrar», «Cerrar la caja» ni «Movimientos de caja» no ve el aviso del fondo en negativo al anular o devolver (no puede leer el estado de la caja). Queda para una lectura solo del saldo.
- De la revisión de UX quedan: confirmar con un segundo toque al anular un pago (ya era así antes de esta tarea) y precargar el monto del pago de propinas con lo pendiente de los días elegidos.
- La subida de intentos fallidos manda hasta 25.000 por vuelta; si hay más (un PC actualizado con muchos viejos), el resto sube en la siguiente vuelta del canal, no enseguida.
- Un grupo de opciones enlazado dos veces al mismo producto (dos sedes unidas) queda activo en las dos sedes; cada PC tiene el suyo y no baja el de la otra. Unirlos de verdad es tarea de la sincronización de registros.
- La nube calcula lo que baja al instalar con lo que respalda el PC activo y el saldo anterior de los resúmenes con todo lo subido (también lo de un PC revocado): si un PC revocado subió propinas que el activo no confirmó, dos informes seguidos no cuadran por esa diferencia. Queda escrito en DINERO.md para decidirlo con el contador.
- Un PC de caja instalado desde la nube **antes** de la migración 0010 no bajó el fondo de propinas: sigue contando solo los eventos que tiene, como antes (no se le pone en 0 lo que sí tiene). Para que traiga los días de antes hay que reinstalarlo desde la nube o, más adelante, una bajada del fondo para los PC ya instalados.

**Cómo probarlo a mano:**

Antes: `nvm use 24`, `pnpm --filter @pos/app build && pnpm --filter @pos/hub start` (la base pasa a la migración 0010) y entra en el PC de caja con el correo de **Caja**. Abre la caja.

*Pago de propinas por días*
1. Cobra una mesa con propina de $3.000. Al día siguiente (o cambiando la hora de inicio del día en **Caja y pagos**), cobra otra con $5.000.
2. En **Caja**, toca **Pago de propinas**: debe decir «En el fondo de propinas hay $8.000» y mostrar los dos días, los dos elegidos, con «De esos días falta pagar $8.000.».
3. Quita el día más nuevo: dice «De esos días falta pagar $3.000.». Escribe 4.000: sale «Es más de lo que falta pagar de los días elegidos ($3.000): elige más días.» y no deja registrar.
4. Toca **Poner $3.000**, escribe a quién y registra: el fondo queda en $5.000 y al volver a abrir solo sale el día más nuevo.

*Devolver una propina ya repartida*
5. Paga todas las propinas del fondo. Reabre la cuenta de una mesa cobrada con propina y toca **Devolver** en su pago; escribe la propina en «De la propina»: sale «Esa propina ya se repartió: el fondo de propinas quedará en -$X…». Devuélvela.
6. Abre **Pago de propinas**: sale «El fondo quedó en negativo…» y no deja registrar nada.

*Rescatar un pago retenido*
7. Con un celular de caja, cobra una mesa sin red (modo avión) y, antes de que vuelva la red, retira ese equipo en **Personal y roles → Equipos**. Vuelve la red: el pago queda en revisión.
8. En **Caja → Cerrar la caja**, en «Pagos retenidos por el PC de caja» sale el pago con **Registrar** y **Descartar**. Toca **Registrar**, escribe «El cliente sí pagó» y **Registrar $X**: dice «Quedó registrado en la caja: $X», sale de la lista y entra en «Debería haber».
9. Repite con otro pago y toca **Descartar** con un motivo: sale de la lista y no cuenta.
10. Si la cuenta de ese pago ya estaba cerrada, **Registrar** dice «La cuenta ya está cerrada: reábrela…» y el pago sigue en la lista.

*PC de caja nuevo con el fondo de propinas*
11. Con el Worker publicado y un restaurante de pruebas con propinas sin pagar de hace días, instala un PC de caja nuevo (`pnpm test-register`). En **Caja → Pago de propinas** debe salir el mismo fondo y los mismos días que en el PC viejo.
12. En **Reportes**, un período que empieza antes de la instalación muestra el mismo «Saldo anterior» del fondo que el PC viejo.

*Intentos fallidos en el panel* (después de publicar la migración 10, el Worker y el hub)
13. En el PC de caja, espera a que la barra diga «Nube al día». Desde un celular, intenta entrar con un PIN equivocado; en la caja, con un correo bien escrito y una contraseña equivocada.
14. En el panel, con una cuenta que vea los reportes, abre **Caja**: debajo de las cajas sale «Intentos fallidos de entrar hoy (2)», con «… · con PIN · no se sabe quién · en <celular>» y «… · con contraseña · <el correo>».
15. Equivócate de PIN tres veces seguidas en el mismo celular: en unos 15 segundos el renglón más nuevo termina en «quedó en espera un rato».
16. Desconecta el internet del PC de caja y equivócate otra vez: el panel no lo muestra. Conecta el internet: en menos de un minuto aparece.
17. Entra al panel con alguien que no ve los reportes ni cierra la caja: no ve la lista.

*La carta unida*
18. Sin publicar: `pnpm --filter @pos/cloud test copy-import.rules` (8 pruebas pasan).
19. Después de publicar el Worker: `CLOUD_URL=… pnpm --filter @pos/cloud admin review-menu <restaurante>`. Dice «N menu records of restaurant … fixed.» y «Nothing else to fix: the menu follows the rules.», o la lista de lo que hay que corregir a mano.
20. En el panel, **Editar → Carta y precios**, crea un vino con copa $30.900 y botella $129.900: en la carta del celular sale desde $30.900.
21. En **Caja y pagos → Propina sugerida** salen «Sin propina», «5 %», «8 %» y «10 %»; al elegir, «Propina sugerida: 8 %».

### Revisión final del cierre de la Fase 1 (21-dic-2026) ✅

La última revisión de Codex sobre las tres ramas unidas (`5937cd0..9b15978`) encontró 8 problemas. Se corrigieron los 8, cada uno con una prueba que fallaba antes, y lo que señalaron el auditor de dinero y QA:

1. **Descartar un pago retenido es definitivo.** Al descartarlo en el cierre de caja queda un rechazo con su huella. Si el equipo lo vuelve a mandar cuando recupera el permiso, el PC de caja lo rechaza («Lo descartaron al revisarlo») y nunca lo aplica. Usa la misma regla que «Descartar» en «Para revisar».
2. **Registrar un pago retenido tampoco deja una segunda copia** (auditor de dinero). Si el original llega otra vez, se rechaza de una («Ya lo registraron en la caja al cerrarla»). Antes podía quedar guardado «sin aplicar», con el aviso de devolver un dinero que sí cuenta. El rechazo se guarda antes de la auditoría: si el PC se apaga a mitad, el pago sigue retenido para terminarlo y ya no se puede aplicar dos veces.
3. **Entrar en una pestaña que perdió el control.** Si otra pestaña toma el control mientras el PC de caja contesta el inicio de sesión, la respuesta tardía no guarda nada ni arranca otra sincronización. Avisa que otra pestaña está usando Faro y cierra en el PC de caja la sesión que sobró. El equipo y la sesión se guardan juntos, en un solo paso.
4. **Dos pestañas dueñas por la red local (http).** La pestaña que tiene el control lo repite cada 5 segundos, al volver al frente y cuando llega una respuesta tardía. Si dos quedaron con el control, se lo queda la más nueva y la otra muestra «Usar aquí».
5. **Cambiar la contraseña local.** La sesión y el equipo se revisan otra vez justo antes del cambio. Si cerraron la sesión desde el panel o retiraron el equipo mientras se calculaba la clave, no cambia nada.
6. **«Para revisar» dice cómo terminó cada pago.** Un pago apartado que se registró en el cierre sale «Registrado en la caja por …» y dice que ya cuenta (antes decía «Descartado»). Un pago no aceptado que se resolvió en el cierre sale como resuelto, sin el consejo de «hacerlo otra vez». También el intento de rescate que el PC de caja rechazó, aunque el original sea de hace más de 7 días. Y si el PC se apagó antes de marcarlo, se sabe por la auditoría.
7. **Quién revisó cada aviso.** Un mismo cambio puede tener varios avisos (uno por tipo). Cada uno muestra quién revisó ese aviso, no el último que revisó cualquiera.
8. **Pagos no aceptados con un id raro.** Uno sin id, o con un id que no es ULID (hasta 100 caracteres), ya se puede registrar o descartar en el cierre. Antes se mostraba con los botones, pero los dos fallaban.

Textos nuevos para lo que no aceptó el PC de caja: «Ese pago ya estaba registrado», «Ese pago ya estaba anulado», «Esa devolución ya estaba registrada».

Una segunda revisión de Codex, solo sobre estos arreglos, encontró 6 problemas más. También se corrigieron todos:
- Un pago apartado que el PC de caja ya aceptó cuando el equipo lo volvió a mandar no sigue saliendo como retenido. Tampoco se le puede poner encima un «descartado».
- Si otra pestaña toma el control justo cuando se guarda el inicio de sesión, no se guarda nada. Esto se revisa dentro del mismo paso que guarda.
- Un pago no aceptado con un id raro (por ejemplo «1») se reconoce por su id y por su contenido. Si el mismo id vuelve con otro dinero, ese dinero no se esconde.
- «Para revisar» lee las auditorías una sola vez por lista. Lo que quedó resuelto a medias se marca antes de aplicar el límite de 7 días.
- Al volver a una página guardada por el navegador, la pestaña avisa de una que tiene el control.

Nada quedó sin corregir. Una salvedad: si el PC se apaga justo después de guardar el rechazo de un descarte y la cajera, al volver, elige «Registrar», el reenvío del original se rechaza con el motivo «descartado» en vez de «registrado». El dinero cuenta una sola vez; solo cambia la frase.

**Cómo probarlo a mano**
1. En el equipo de caja, desconecta el wifi y cobra $7.000 en una mesa. Desde otro equipo, en **Personal y roles**, quítale a esa persona el permiso de cobrar y reconecta el wifi. El cobro queda apartado.
2. Devuélvele el permiso. Al cerrar la caja, el cobro aparece en «Pagos retenidos». Tócalo en «Descartar» con un motivo: no cuenta en la caja ni aparece en la cuenta. (Que un reenvío del equipo tampoco lo aplique lo prueban las pruebas automáticas: es difícil de forzar a mano.)
3. Repite con otro cobro, pero tócalo en «Registrar»: cuenta una vez. En **Para revisar → Ver lo ya revisado** sale «Registrado en la caja por <tu nombre>».
4. Abre Faro en dos pestañas del mismo celular por `http://192.168…`. Deja la primera en segundo plano un rato y abre la segunda. A los pocos segundos, solo una sigue sincronizando y la otra muestra «Usar aquí».

### Caja y dinero: cierre de pendientes de la Fase 1 ✅

Lo que quedaba de caja y dinero para cerrar la Fase 1 (decisión del dueño: «Sí, todo»). Los eventos `DiscountApplied`, `DiscountRemoved`, `OrderReopened`, `RefundRecorded` y `WaiterAssigned` ya existían en `@pos/core`; ahora la app los crea. Fórmulas en [DINERO.md](DINERO.md) y [KPIS.md](KPIS.md); nombres en [GLOSARIO.md](GLOSARIO.md).

**Qué hay:**
- **Descuentos y cortesías** en la cuenta: por porcentaje (con 5 %, 10 % y 15 % de un toque) o por valor, a un producto o a toda la cuenta, y cortesía de unidades de un producto, con motivo. El monto se ve antes de darlo, calculado como lo verá el hub. Sin «Dar descuentos» o «Dar cortesías»: PIN de supervisor o «Pedir autorización a distancia». Quitar un descuento pide el mismo permiso y un motivo.
- El aviso **«Tiene descuentos: primero hay que quitarlos en caja»** (al anular, mover o juntar) trae **Ver descuentos**, que abre la cuenta en la lista de descuentos.
- **Pasar una mesa a otro mesero** (Mesa y pedido → Pasar a otro mesero): con PIN del supervisor o a distancia; el Cajero lo hace con su sesión.
- **Reabrir una cuenta cerrada** (desde la caja, «Cuentas cerradas de este turno», o desde la cuenta) con permiso y motivo, y desde ahí **anular un pago** o **devolver dinero** (venta y propina por separado, por el mismo medio, con confirmación).
- **Caja:** retiro parcial, anular o «Anular y registrar el correcto» un movimiento (el original queda tachado), **Abrir el cajón** sin venta con motivo (sale en el cierre y en el Z), anular un pago en efectivo abre el cajón.
- **Cierre:** borrador del conteo en el equipo, pagos en revisión o rechazados y anulaciones de pago sin su pago (piden justificación), aviso de intentos fallidos de PIN o contraseña del día (a quien cierra o ve reportes), cierre de la tarjeta por proveedor y repartido entre los turnos del día (Bold), pago de propinas limitado por el fondo.
- **Fondo de propinas** con saldo acumulado entre días, en Reportes, el CSV y el Z.
- **Cobrar:** dividir por monto libre, por partes de un producto (2 de 3 partes de una botella) y «Usar las personas del pedido»; el orden de los medios se configura en **Caja y pagos → Orden al cobrar**; abrir la caja espera la confirmación del PC de caja.
- **Juntar mesas** con un descuento a la cuenta destino: lo explica antes de juntar y deja **Reaplicar sobre todo** después.
- **Auditoría:** `ActionAudited` (lo crea el hub) al reimprimir un Z, probar el cajón y descartar una impresión; tabla `sign_in_failures` (migración 0008) con los intentos fallidos.

**Migraciones:** hub `0008_sign_in_failures` (el número 0007 no existe; el hub acepta el hueco). La nube no necesita migración, pero sus resúmenes por día (1.11c-3) cambiaron de forma al unir las ramas (`SUMMARY_FORMAT` 2: las anulaciones de pago sin su pago y los pagos de propinas anulados), así que se recalculan solos la primera vez que se piden.

Revisado por Codex, `auditor-dinero`, `revisor-ux` y `qa-pruebas` (21 pruebas de punta a punta de la app contra el hub, bordes de descuentos). Se corrigió:
- reaplicar un descuento podía quitarlo y perderlo si ya había pagos; ahora se valida antes y, si igual falla, se devuelve el original;
- el hub no revisaba los montos de un descuento por porcentaje (`discount_mismatch`);
- la vista previa redondeaba distinto de lo que se guardaba;
- un producto que desaparecía mientras se daba el descuento lo volvía descuento a toda la cuenta;
- el cierre de tarjeta restaba los turnos anteriores también a Redeban (que cierra por lote), a turnos de otra fecha y con el campo vacío;
- el conteo se podía guardar sin haber leído los pagos en revisión ni los cierres anteriores;
- la coma decimal de un cierre («125.000,00») se leía como pesos;
- la aprobación a distancia de un descuento se mostraba hecha antes de que el hub la aceptara;
- los intentos fallidos los podía leer cualquiera que cobrara;
- una devolución sobre un pago de una cuenta dividida dejaba la cuenta sin poder cerrarse: ya no se ofrece (se anula el pago);
- textos: «hub» por «PC de caja», «la para llevar», «Anular» en rojo, etiquetas mientras se guarda, avisos sin conexión.

**Para validar con el dueño:**
- Bold cierra por **día calendario** y Redeban y Credibanco **por lote**; con dos cajas cerrando Bold el mismo día, se resta lo que reportaron las demás.
- Reaplicar un descuento es quitarlo y darlo otra vez (dos eventos), solo con el permiso; sin él, se quita y se da con PIN.
- Devolver dinero exige reabrir la cuenta si ya está cerrada; en una cuenta dividida no se devuelve, se anula el pago.
- Quitar una cortesía pide «Dar cortesías».
- La lista para pasar una mesa es todo el personal activo, no solo los meseros en turno.
- El borrador del conteo queda en el equipo (no en el PC de caja); los intentos fallidos los ven quien cierra la caja o ve reportes.
- Los pagos en revisión piden justificación en la app; el hub la exige solo para lo no aplicado, los descuadres y las anulaciones sin su pago.
- «Anular» un movimiento no pide un «¿Seguro?» extra (ya pide motivo); el movimiento corregido se prellena con el mismo monto.
- Pasar una mesa no trae «Deshacer» (deshacerlo pediría otra vez la autorización).

**Queda pendiente:**
- ~~**Un PC de caja instalado desde la nube empieza con el fondo de propinas en 0**~~ (hecho en «Dinero: cierre de los pendientes de la Fase 1»).
- ~~Los intentos fallidos no suben a la nube ni salen en el panel~~ (hecho en el mismo cierre).
- ~~Elegir de qué días sale un pago de propinas; una devolución de propina posterior puede dejar el fondo negativo~~ (hecho en el mismo cierre: se eligen los días, y la devolución se permite con aviso).
- ~~Los pagos en revisión o rechazados no se rescatan desde el cierre (solo se avisan)~~ (hecho en el mismo cierre: «Registrar» o «Descartar», con motivo).
- Las pruebas Playwright de estos flujos quedan para el final de la fase.
- ~~`CLAUDE.md` todavía dice que el hub tiene seis migraciones~~: corregido al unir las ramas.

**Cómo probarlo a mano:**

Antes: `nvm use 24`, `pnpm --filter @pos/app build && pnpm --filter @pos/hub start` (la base pasa a la migración 0008), y en el PC de caja entra con el correo de **Caja**. Abre la caja con una base (por ejemplo $200.000): el botón dice «Abriendo…» hasta que el PC de caja lo confirma.

*Descuentos y cortesías*
1. Un mesero abre la Mesa 5 con dos productos y los envía. En la caja, abre su cuenta y toca **Descuento o cortesía**.
2. Deja **A toda la cuenta**, toca **10 %**, elige el motivo **Cliente frecuente**. Debe decir «Descuento: $X» y el botón «Dar el descuento de $X». Tócalo: la cuenta muestra «Descuentos y cortesías» con «10 % · Toda la cuenta» y el total baja.
3. Toca **Descuento o cortesía**, elige un producto, **Cortesía**, 1 unidad y **Cortesía de la casa**: el producto queda en $0.
4. En el celular del mesero (sin permiso), abre la cuenta, **Descuento o cortesía**, **Valor**, escribe 5.000 y un motivo: en vez del botón sale el PIN. Escribe el PIN del supervisor: queda dado. Repite con **Pedir autorización a distancia** y autoriza desde el panel: el celular dice «Descuento dado: lo autorizó…» solo después de que el PC de caja lo acepta.
5. En la cuenta, toca **Quitar** en un descuento, elige el motivo y **Quitar el descuento**: vuelve a cobrarse.

*El aviso que lleva a los descuentos*
6. Con un descuento en un producto, en el celular intenta **Anular** ese producto: sale «Tiene descuentos…» con **Ver descuentos**. Tócalo: se abre la cuenta en la lista de descuentos.

*Juntar con descuento*
7. Con 10 % a toda la cuenta de la Mesa 5, abre Mesa y pedido → **Juntar con otra mesa** y elige la Mesa 6: el texto avisa que el descuento no cubre lo que llega. Junta. El aviso trae **Ver descuentos**; en la cuenta, el descuento dice «No cubre N productos que llegaron después» y **Reaplicar 10 % sobre todo**. Tócalo: ahora cubre todo.

*Pasar a otro mesero*
8. En el celular, Mesa y pedido → **Pasar a otro mesero**: la lista no incluye a quien la atiende. Elige otro, pasa el celular al supervisor y escribe su PIN: «Ahora la atiende …». En la caja (Cajero) se hace sin PIN.

*Reabrir, anular un pago y devolver*
9. Cobra la Mesa 5 completa en efectivo. En **Caja**, en «Cuentas cerradas de este turno», toca la mesa: la cuenta dice cerrada, con **Reabrir la cuenta**. Elige el motivo y **Sí, reabrir la cuenta**.
10. En el pago, toca **Devolver**, escribe 5.000 de la venta, un motivo y **Devolver $5.000 en efectivo** → **Sí, devolver $5.000**. El pago dice «devuelto $5.000» y la cuenta vuelve a deber $5.000: cóbralos para cerrarla.
11. Reabre otra vez y toca **Anular** en un pago en efectivo, con motivo: el cajón se abre (si hay cajón) y el saldo vuelve a deberse.

*Caja*
12. Toca **Retiro parcial**, 100.000, confirma: lo esperado baja $100.000 y se lista como retiro.
13. Registra una **Salida** equivocada de $10.000 y tócala → **Anular y registrar el correcto**: la primera queda tachada «Anulado · motivo» y se abre la nueva con el mismo monto para corregirlo.
14. Toca **Abrir el cajón**, elige el motivo: sale «Se mandó a abrir el cajón…» y en el cierre aparece «Cajón abierto sin venta».
15. **Pago de propinas** por más de lo que hay en el fondo: el botón no deja y dice cuánto hay.

*Cierre*
16. Toca **Cerrar la caja**, escribe algunas cantidades y sal a otra pantalla: al volver siguen ahí (también al recargar).
17. Con dos datáfonos, uno Bold y otro Redeban (en Caja y pagos), el cierre pide «Cierre de Bold» y «Cierre de Redeban». Si otro turno de hoy ya cerró con Bold, el campo dice «del día» y abajo «Este turno: $X (el datáfono dice $Y del día, menos $Z de turnos anteriores)».
18. Desde otro celular, intenta entrar con un PIN equivocado: en la caja aparece el aviso de intentos fallidos de hoy.
19. Sin conexión con el PC de caja, el conteo dice que no se puede guardar; con conexión pero sin haber leído el estado, «Leyendo el estado de la caja…».

*Cobrar*
20. En la cuenta, **Dividir** → **Por monto**: escribe 30.000 y 50.000; lo que falta queda sin asignar o va a la última con «Lo que falta… en la última cuenta».
21. **Por productos** en una mesa con personas: **Usar las personas del pedido (N)** reparte cada producto a su persona. Toca una botella en dos cuentas y usa **+** en una: «2 de 3 partes».
22. En **Caja y pagos → Orden al cobrar**, sube Nequi al primer lugar: al cobrar, Nequi sale primero.

*Reportes*
23. En **Reportes**, «Fondo de propinas» muestra el saldo anterior, las propinas, lo pagado y el saldo al final; el CSV trae las mismas cifras. Al reimprimir un Z, la reimpresión queda auditada.

### 1.11d — Acciones a distancia desde el panel ✅

Decisiones del dueño del 18-dic-2026 en el [ADR-020](DECISIONES.md#adr-020--acciones-a-distancia-desde-el-panel-el-camino-nube--hub). El camino está en [SYNC.md](SYNC.md#camino-nube--hub-tarea-111d) y las rutas del panel en [PANEL.md](PANEL.md#acciones-a-distancia-111d).

**Qué trae:**
- **Camino nube → hub:** el PC de caja abre un WebSocket a un Durable Object nuevo por sede (`HubChannel`), con hibernación y latido sin despertarlo. Cada comando lleva id y ack, y la nube reenvía al reconectar lo que el hub no confirmó. El hub reconecta solo, y al revocarlo se le cierra el socket. La 1.11b lo reusa para bajar la carta.
- **Desde el panel:**
  - agotar y desagotar productos o variantes (Más → Carta);
  - cerrar las sesiones de una persona y bloquearla o desbloquearla (Más → Personal);
  - autorizar o rechazar las solicitudes de los meseros, visibles arriba de cualquier pestaña con un contador.
  
  Bloquear y cerrar sesiones piden «¿Seguro?»; autorizar y agotar van directo. Sin conexión en el local, el panel avisa antes de intentar. Cada acción dice si se aplicó, se rechazó (con el motivo) o venció.
- **Bloquear:** cierra al instante las sesiones de la persona y no la deja entrar ni con PIN ni con correo hasta desbloquearla. Guarda quién, cuándo y por qué (el motivo es obligatorio). También se hace desde Personal y roles en la caja, donde se ve «Bloqueada: motivo».
- **Autorizar a distancia:**
  - permiso nuevo «Autorizar a distancia»; de fábrica lo tiene el Administrador del sistema;
  - en el celular, donde se pide el PIN, aparece «Pedir autorización a distancia», con su cuenta regresiva de 5 minutos y «Cancelar la solicitud»;
  - aprobada, el hub da el mismo comprobante que un PIN y el celular sigue con la acción;
  - en el equipo está para anular lo enviado y cancelar un pedido. Descuentos, cortesías y pasar una mesa funcionan en el hub, la nube y el panel, pero la app todavía no tiene esas pantallas (ADR-020).

Revisado por Codex, `revisor-ux` y `qa-pruebas` (unas 140 pruebas nuevas de bordes: canal, reconexión, reenvío, revocación, carreras entre aprobar, cancelar y vencer, reinicio del hub en medio, seguridad por fila). No se pasó por `auditor-dinero`: no cambia ningún cálculo y el monto del resumen usa las funciones de siempre.

Se corrigió, entre otras cosas:
- el equipo describía lo que pedía: ahora el hub lo saca del evento y de su pedido;
- la aprobación no se ataba al estado del pedido;
- los comandos pendientes no se ataban a su PC;
- la lista del panel mostraba comandos de otros permisos;
- un comando se podía quedar a medias si el PC se apagaba;
- un equipo sin conexión no se enteraba de que le cerraron la sesión;
- la espera reiniciaba el contador de inactividad.

Segunda revisión de Codex (12 puntos, todos corregidos y con pruebas; detalle en el ADR-020):
- un hub revocado ya no recibe comandos aunque su socket siga abierto;
- bloquear cierra de inmediato el panel de esa persona, y desbloquear no revive la cookie vieja;
- lo hecho antes del bloqueo sigue yendo a revisión tras desbloquear;
- agotar no duplica el evento si el PC se apaga en medio;
- cancelar un pedido grande se puede pedir a distancia;
- una fila mala no frena las colas, y un texto con caracteres inválidos no se reintenta para siempre;
- quitar un descuento no se pide a distancia;
- en el celular, la anulación aprobada solo se da por hecha si la caja la acepta, y la solicitud no se cancela si se va la conexión;
- en el panel, un 403 esconde el personal, y un agotado aplicado espera a que la carta se actualice.

**Queda pendiente:**
- **Publicar, en este orden:**
  1. la migración 5 de la nube (`pnpm --filter @pos/cloud migrate`);
  2. el Worker (`pnpm --filter @pos/cloud run deploy`), que crea el Durable Object `HubChannel` (migración `v2`);
  3. el hub (instalador nuevo con la migración 0006);
  4. recargar cada equipo.
- **Medir en Cloudflare real:** cuánto aguanta el socket del hub sin tráfico, la latencia desde Colombia y el corte al publicar código.
- ~~**Pantallas de descuento, cortesía y pasar mesa** en el equipo~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).
- **Para validar con el dueño:**
  - un comando vale 2 minutos;
  - desbloquear va sin «¿Seguro?»;
  - si el pedido cambia mientras se espera la autorización, hay que pedirla de nuevo.
- Agotar se hace desde la Carta del panel; desde el Salón del panel no.

**Cómo probarlo** (después de publicar la nube, el Worker y el hub):

1. En el PC de caja de prueba, arranca el hub con la versión nueva: `pnpm --filter @pos/app build && pnpm --filter @pos/hub start`. En el salón de la caja debe decir «Nube al día».
2. En el celular, abre el panel (`https://faro-api.johanyepes.workers.dev`) y entra con tu correo de Administrador del sistema. En **Más** deben aparecer **Carta** y **Personal**.
3. **Agotar:** en Más → Carta, busca «apreol» (con el error): debe salir Aperol. Toca **Agotar**. En unos segundos el renglón dice **Agotado**, y en la caja ese producto aparece agotado. Toca **Ya hay** para devolverlo.
4. **Bloquear:** en un segundo celular, entra como mesero con su PIN. En el panel, en Más → Personal, toca **Bloquear** en ese mesero, escribe un motivo y toca **Sí, bloquear**. El celular del mesero debe salir al instante con el aviso «Se cerró tu sesión desde la administración…». Si intenta su PIN, no entra.
5. En la caja abre **Personal y roles**: el mesero dice **«Bloqueada: …»** con quién y cuándo. Toca **Desbloquear** (en la caja o en el panel): el mesero vuelve a entrar con su PIN.
6. **Cerrar sesiones:** con el mesero dentro, en el panel toca **Cerrar sesiones** en él y confirma. Su celular sale al instante.
7. **Autorizar a distancia:** el mesero abre una mesa, agrega un producto y lo envía. Toca el producto, **Anular**, elige el motivo y toca **Pedir autorización a distancia**. Debe ver «Esperando la autorización desde el panel…» con la cuenta regresiva.
8. En el panel, arriba de cualquier pestaña, debe salir **«Autorizaciones pendientes (1)»** con la mesa, el producto, el monto y quién lo pide. Toca **Autorizar**. En el celular del mesero, en segundos: «Anulaste 1: lo autorizó …», y en cocina sale la comanda «ANULAR». En **Alertas** la anulación sale con quién la autorizó.
9. **Rechazar y vencer:** repite el paso 7 y toca **Rechazar** en el panel: el mesero ve «No lo autorizó …». Repite y no hagas nada: a los 5 minutos dice «Nadie respondió en 5 minutos: la solicitud venció.». Repite y toca **Cancelar la solicitud** en el celular: desaparece del panel.
10. **Sin internet:** desconecta el internet del PC de caja y espera un par de minutos. En el panel, Carta y Personal deben decir «El local no tiene conexión: no se puede aplicar ahora», con los botones apagados. En el celular, «Pedir autorización a distancia» responde que pidas el PIN. Al volver el internet, todo funciona otra vez solo.
11. **El panel de alguien bloqueado:** entra al panel en otro navegador con una cuenta que tenga «Entrar desde fuera del local» (por ejemplo la de Reportes). Desde tu panel, bloquéala. En segundos su panel debe volver a «Entrar». Desbloquéala: su pestaña sigue en «Entrar» y tiene que escribir su contraseña otra vez.
12. **El pedido cambió mientras se esperaba:** repite el paso 7. Antes de autorizar en el panel, agrega otro producto a esa mesa desde la caja. Autoriza en el panel. El celular del mesero debe decir «La caja no lo aceptó: el pedido cambió mientras esperabas. Pide la autorización de nuevo.», y el producto sigue sin anular.
13. **Se va la conexión mientras se espera:** repite el paso 7 y apaga el wifi del celular unos segundos. Debe decir «Se perdió la conexión con la caja: la solicitud sigue en pie…» con la cuenta regresiva. Vuelve a encender el wifi y autoriza en el panel: la anulación se hace.

### Salón y cocina: cierre de pendientes de la Fase 1 ✅

Cierra los pendientes de salón, pedido, cocina y pantallas que quedaban en las tareas 1.2 a 1.5 y en los ajustes posteriores. Las decisiones del dueño quedaron en [ADR-011](DECISIONES.md#adr-011--reglas-de-operación-acordadas-para-el-piloto) y [ADR-015](DECISIONES.md#adr-015--comandas-impresas-por-estación-pantalla-de-cocina-opcional-y-entrega-por-el-mesero).

**Qué se hizo**

*Salón*
- **Mesa sucia y reservada**: desde una mesa libre, «Marcar sucia» / «Ya está limpia» y «Reservar» (con nota) / «Quitar reserva». Son eventos nuevos de la mesa (`TableMarkedDirty`, `TableCleaned`, `TableReserved`, `TableReservationCanceled`, ver el [glosario](GLOSARIO.md)). Sentar a alguien quita la marca.
- **Demora en el plano**: la mesa con platos esperando lleva un anillo ámbar desde `kitchen_yellow_min` y rojo desde `kitchen_red_min`, con el texto «Demora» (el color no va solo).
- **Comensales** en la tarjeta de la mesa («3 personas»), **esqueleto** al cargar y **aviso de zona vacía**.
- **«Listos para llevar»** en el salón del celular: un botón con cuántas comandas de mis mesas están listas, que abre la primera. El aviso de listo trae «Abrir».
- **Juntar con la mesa de otro mesero** sin pedir nada; al otro le llega «Tu mesa 5 se juntó con la 7 de Ana». La lista va por zona y la opción no sale sin otra mesa ocupada. Si la caja no confirma en 10 s, el celular explica qué pasa.
- **Franja entre mesas unidas de zonas distintas.**
- **Mover una sola unidad** de una línea de varias (evento `ItemSplit`); si se pasa todo, la pantalla dice que la mesa quedó libre.
- El hub **revisa que la mesa exista** al abrir, cambiar, unir o marcar (`unknown_table`) y no deja cambiar ni unir a una archivada (`table_archived`).
- **Mesas por mesero** (`table_lock_by_waiter`) se cumple en el hub y en la app: el pedido de otro mesero se ve solo para ver, con el aviso; quien tiene «Pasar una mesa a otro mesero» pasa.
- **Editor del plano**: aviso (sin bloquear) si dos mesas se tapan, «Zonas archivadas» con «Volver a mostrar», el borrador queda en el equipo, y el gesto «atrás» pregunta por los cambios sin guardar. Las sillas ya no se encuentran en planos grandes.

*Pedido*
- **Notas rápidas** en botones al escribir la nota de una línea («Sin hielo»…), configurables en «Cocina e impresoras».
- Con cursos y solo platos retenidos, la barra del celular dice **«Marchar …»**.
- En el celular, el panel de la línea ya no queda encima del panel del pedido; al cerrarlo, vuelve al pedido.
- La línea con «Entregar» deja el nombre a lo ancho (el botón baja si no cabe).
- La pantalla de cocina muestra la nota **como se envió**; la «NOTA NUEVA» llega también a la estación que solo tiene platos traídos de otra mesa.
- **«Más de 6»** personas (7 a 20).
- Al enviar, el celular **vibra corto** y no suena (decisión del dueño).

*Cocina*
- En la pantalla de cocina: **«Agotados»**, **«Ajustes de la pantalla»** con el modo claro u oscuro y **«Dejar de ser pantalla»** (correo y contraseña de quien administra equipos).
- **Volver a cocina** algo entregado, pasado el Deshacer, desde el panel de la línea.
- **Indicador permanente** de impresoras («Impresoras listas») junto al de conexión.
- «Pedidos en cocina» y el aviso de listo comparten una sola lectura de los eventos del equipo.
- **Timbre** por impresora al llegar una comanda (`printer_beep_ids`); la impresora de prueba hace sonar la terminal.

*Pantallas*
- **Foto del producto** con texto alternativo («Foto de …») y confirmación antes de quitarla; los productos sin foto llevan un **ícono por categoría** (postre, vino, café, hamburguesa, pizza, botella, copa).
- **Tablet**: la barra lateral muestra los nombres bajo los íconos.
- **Atajos**: en la cuenta, F6 precuenta y F9 cobrar todo; en Reportes, 1 a 9 eligen el período. «Saltar al contenido» con Tab al entrar.
- **Editor de la carta**: «Deshacer» después de guardar un producto o un grupo, y Enter guarda.
- La marca anterior ya no vuelve un momento si llega tarde una carta vieja.
- **Logos SVG** en la precuenta: se limpian antes de convertirlos (sin scripts, sin enlaces fuera del archivo).
- **Modo oscuro**: sigue el equipo y se puede fijar a mano («Modo de pantalla» en el menú y en la pantalla de cocina). Los colores oscuros de Faro y de La Spritzzería pasan la prueba de contraste AA; el papel no cambia.

**Revisado** por Codex, `revisor-ux`, `qa-pruebas` y `auditor-dinero`. Se corrigió:
- con la cuenta dividida, F9 abría el cobro de toda la cuenta; y un atajo podía quedar con la cuenta anterior si el pedido se cerraba mientras tanto;
- mover productos: ahora revisa que lo que queda no sea menos que un abono, que la mesa de destino no sea de otro mesero con «Mesas por mesero», y solo dice «Pasaste…» cuando la caja lo aceptó; un pedido vaciado ya no se queda con su mesa;
- una línea separada antes de enviarla salía también en la comanda de la línea original (pantalla y reimpresión); un plato pasado a otra mesa mostraba en la pantalla de cocina la nota vieja;
- una reserva se quitaba con un cambio de mesa que la caja guardó sin aplicar;
- con la mesa bloqueada, la caja perdía el aviso de precio distinto del mismo evento;
- «Dejar de ser pantalla» con una contraseña temporal; los demás equipos no se enteraban de que la pantalla ya no estaba;
- «Deshacer» en la carta deshacía también lo que otra caja cambió mientras tanto: ahora no deshace y lo dice;
- una nota rápida que no cabe se rechaza con aviso (antes cortaba la nota);
- «Agotados» de la pantalla no mostraba los productos de categorías sin estación (van a la primera);
- el modo oscuro del encabezado y el de los ajustes no se enteraban el uno del otro;
- el SVG dejaba pasar un `url(` escrito con escapes; «Caffè» no tenía el ícono de café;
- el anillo de demora usaba el reloj del equipo y no el del hub; el aviso de juntar recorría todos los eventos por cada unión;
- interfaz: «Sucia» va en gris (el rojo es demora) y marcar sucia o reservar tiene «Deshacer»; descartar el borrador del plano también; la leyenda incluye «Pidió la cuenta»; los nombres de la barra lateral de la tablet y la franja entre zonas a 14 px y con contraste en oscuro; «Agotados» con su ícono; el modo de pantalla con su nombre en la caja y la tablet; «Dejar de ser pantalla» en rojo;
- al pasar productos, una precuenta impresa de la mesa de origen queda vieja.

**Queda pendiente:**
- ~~Una reserva hecha días antes, sin pedidos en esa mesa desde entonces, no baja a un PC de caja reinstalado desde la nube~~. Hecho en el cierre de la Fase 1 (sección «Sincronización, hub y nube: cierre de pendientes de la Fase 1»). Falta publicar el Worker.
- Juntar pide confirmar («No se puede deshacer») y son 4 toques; mover productos son 5 con un solo producto y no tiene «Deshacer». Se dejó así porque mueven dinero entre cuentas; queda para revisarlo con el dueño.
- ~~Cerrar el panel de un producto nuevo con su nota escrita la descarta sin preguntar (ya pasaba antes)~~. Hecho en el cierre de la Fase 1 (sección «Pantallas: cierre de pendientes de la Fase 1»).
- En el celular, «Impresoras listas» no se ve (no cabe junto a la conexión); solo se ve cuando una falla.
- Al pasar todo a otra mesa, el pedido de origen queda vacío con sus personas y el de destino abre con 0 personas: el gasto por persona del día sale un poco alto. (validar) con el dueño si las personas se pasan también.
- El botón «Cambiar» de la propina en la cuenta mide 40 px; es de la parte de cobro, que trabaja otra tarea.
- **Lo que dejó la unión con la 1.11b, la 1.11c-3 y «Caja y dinero»** (18-dic-2026):
  - la demora se ve distinta en la caja y en el panel: en la caja, el anillo y «Demorada · N min»; en el panel (que no tiene los minutos de cada comanda), la marca «Cocina demorada». Las dos salen de los mismos umbrales; unificarlas queda para revisarlo con el dueño;
  - ~~el interruptor del timbre de cada impresora no se apaga sin internet como los demás ajustes~~. Hecho en el cierre de la Fase 1 (sección «Pantallas: cierre de pendientes de la Fase 1»).
  - ~~las notas rápidas, «Mesas por mesero» y el timbre todavía no se editan desde el panel~~. Hecho en el cierre de la Fase 1 (sección «Pantallas: cierre de pendientes de la Fase 1»).

**Migraciones:** ninguna. Lo nuevo de la configuración (`quick_notes`, `printer_beep_ids`) va en el objeto de configuración. Al unir esta rama con la 1.11b, esos cambios (y «Mesas por mesero») se guardan como los demás ajustes: a través de la nube, con las operaciones `settings.quick_notes`, `settings.table_lock` y `settings.printer_beep`; sin internet no se guardan. `printer_beep_ids` es de cada sede (nombra sus impresoras), como la impresora de precuentas.

**Al publicar:** la nube guarda los eventos nuevos (`ItemSplit` y los de mesa) aunque su Worker sea anterior, pero el panel en vivo solo los entiende con el Worker nuevo: publicar el Worker con esta versión. Actualizar todos los celulares a la vez: una app vieja no conoce `ItemSplit`.

**Decisiones para validar con el dueño**
- La mesa no se marca sucia sola al cerrar la cuenta.
- Con «Mesas por mesero» prendido, juntar con la mesa de otro mesero queda bloqueado (gana el bloqueo sobre «juntar sin pedir nada»).
- Al pasar todo a otra mesa, el pedido de origen no se cierra: queda vacío y su mesa libre, con el aviso.
- «Dejar de ser pantalla» pide el correo y la contraseña de alguien con «Administrar equipos», no un PIN.
- Las notas rápidas de fábrica: «Sin hielo», «Sin sal», «Sin cebolla», «Sin picante», «Término medio», «Bien asado», «Para llevar».
- Los atajos (F6, F9 y 1 a 9) y el ícono por categoría, que se elige por palabras del nombre de la categoría.

**Cómo probarlo**

Prepara la caja y un celular como en [Antes de probar cualquier tarea](#antes-de-probar-cualquier-tarea), con la carta de ejemplo (`pnpm seed`) y la impresora de prueba (`pnpm --filter @pos/hub test-printer`).

*Salón*
1. En el celular, entra con el PIN de un mesero y toca una mesa libre. Arriba debes ver **Marcar sucia** y **Reservar**. Toca **Marcar sucia**: sale «Mesa N: sucia» con **Deshacer**, y en el salón la mesa dice «Sucia» en gris con la escoba. Ábrela y toca **Ya está limpia**: vuelve a «Libre».
2. Toca otra mesa libre, **Reservar**, escribe «Gómez 8 p. m.» y guarda. La mesa debe decir «Reservada» y la nota. En la caja se ve igual. Abre un pedido en esa mesa: la reserva se quita.
3. Envía un plato a cocina y espera 10 minutos (o baja `kitchen_yellow_min` a 1 en «Cocina e impresoras»). La mesa debe llevar un anillo ámbar y la palabra «Demora»; en rojo desde el segundo tiempo.
4. Abre una mesa con 3 personas: la tarjeta debe decir «3 personas».
5. En la caja, en «Pedidos en cocina», marca **Listo** un plato de una mesa del mesero. En el celular de ese mesero debe salir el aviso con **Abrir** y, arriba del salón, «1 listo para llevar: Mesa N» con **Abrir**. Tócalo: se abre ese pedido.
6. Con dos meseros (Ana y Luis), cada uno abre una mesa. Ana abre su mesa → **Mesa y pedido → Juntar con otra mesa**: la lista debe ir por zona («Salón», «Terraza»). Elige la de Luis y confirma. En el celular de Luis debe salir «Tu mesa N se juntó con la M de Ana».
7. Con una sola mesa ocupada, **Mesa y pedido** no debe mostrar «Juntar con otra mesa».
8. Apaga el hub y junta dos mesas desde el celular: a los 10 s debe salir el aviso «La caja no confirmó a tiempo la unión…». Prende el hub: la unión se hace sola.
9. Une una mesa del Salón con una de la Terraza (**Unir mesas**): en el plano debe verse una franja entre las dos, además del halo.
10. En un pedido con «3 Aperol Spritz», toca **Mesa y pedido → Mover productos**, elige la línea y baja a **1** con el botón «−». Pasa a otra mesa: el origen queda con 2 y el destino con 1. La comanda dice «CAMBIO DE MESA» con 1.
11. Pasa todo lo que queda a otra mesa: debe salir «Pasaste todo a la mesa N: la mesa M quedó libre».
12. En la caja, **Cocina e impresoras → Mesas por mesero**, prende el interruptor. En el celular de Luis, abre la mesa de Ana: arriba debe decir «Esta mesa es de Ana: solo Ana la cambia…» y no deja agregar. Con la caja (que puede reasignar) sí se puede. Apágalo al terminar.
13. En el editor del plano, pon una mesa encima de otra: abajo debe salir «La mesa N y la M quedan una encima de otra…» (deja guardar). Archiva una zona: arriba debe salir «Zonas archivadas (1)» con **Volver a mostrar**.
14. En el editor del plano mueve una mesa y, sin guardar, recarga la página: debe salir «Hay un borrador sin guardar de…» con **Recuperarlo** y **Descartarlo**. Mueve otra mesa y usa el gesto o el botón «atrás» del navegador: debe preguntar si salir sin guardar.
15. Arma un salón grande (más de 18 m) o una barra con 5 puestos y míralo en el celular: las sillas no deben tocarse.

*Pedido*
16. En un pedido, toca una línea y luego **Nota**: deben verse los botones de notas rápidas. Toca «Sin hielo»: se agrega a la nota; tócalo otra vez y se quita. En **Cocina e impresoras → Notas rápidas** agrega «Sin limón»: aparece en el celular.
17. Prende los cursos, agrega un fuerte, toca **Retener** y envía lo demás. Con solo el fuerte retenido, la barra del celular debe decir **Marchar fuerte**. Tócalo: sale la comanda.
18. En el celular, abre **Pedido**, toca una línea: el panel de la línea reemplaza al del pedido (no quedan dos encima). Ciérralo: vuelve el pedido.
19. Envía un plato de nombre largo y míralo en el pedido con «Entregar»: el nombre debe verse a lo ancho; «Entregar» baja si no cabe.
20. Con una pantalla de cocina, cambia la nota de un plato enviado sin tocar **Enviar**: la pantalla debe seguir con la nota vieja. Toca **Enviar**: cambia.
21. Pasa a la mesa 2 un plato de barra de la mesa 1, y en la mesa 2 cambia la nota del pedido y toca **Enviar**: la barra debe recibir una «NOTA NUEVA».
22. En una mesa nueva toca **Más de 6** y elige 8: el pedido debe decir «8 personas» y dejar elegir P1 a P8.
23. En un celular Android, al tocar **Enviar** debe vibrar corto y no sonar.

*Cocina*
24. Convierte una tablet en pantalla de cocina. Arriba deben verse **Agotados**, el modo de pantalla y **Ajustes de la pantalla**, y el estado de las impresoras. Toca **Agotados**, agota un producto: en el celular se ve «Agotado». Deshazlo.
25. En **Ajustes de la pantalla → Dejar de ser pantalla**, escribe el correo y la contraseña de la caja. La tablet debe volver a la entrada como caja (o celular, si esa persona no cobra). La pantalla ya no aparece en «Personal y roles → Equipos» como pantalla.
26. En un pedido marca **Entregar** un plato, espera más de 5 s, toca la línea y **Volver a cocina**: el plato vuelve a «Pedidos en cocina».
27. Con las impresoras bien, junto a «Conectado» debe verse «Impresoras listas» (en la caja y la tablet).
28. En **Cocina e impresoras**, prende **Timbre al llegar una comanda** de la impresora de prueba. Envía un plato: la ventana de la impresora de prueba debe mostrar «[timbre]» y sonar. La precuenta no suena.

*Pantallas*
29. En la caja, **Carta**: en un producto con foto, la foto se describe como «Foto de …» y **Quitar foto** pregunta «¿Quitar la foto de …?». Los productos sin foto llevan el ícono de su categoría (Postres, Vinos, Cafés…).
30. En una tablet (de 768 a 1024 px de ancho), la barra lateral debe mostrar el nombre de cada sección bajo su ícono.
31. En la cuenta de una mesa, presiona **F6**: sale la precuenta. **F9** abre el cobro de toda la cuenta. En Reportes, **1**, **2**, **3**… cambian el período. Al entrar, la primera tecla **Tab** muestra «Saltar al contenido».
32. En la carta, cambia el precio de un producto y toca **Guardar** (o Enter en el campo): sale el aviso de guardado con **Deshacer**; tócalo y vuelve el precio anterior.
33. En **Caja y pagos → Encabezado de la precuenta**, sube un logo SVG: debe verse en blanco y negro y salir en la precuenta. Un SVG con un script se acepta sin el script.
34. En el menú, **Modo de pantalla**: «Según el equipo», «Claro» u «Oscuro». Con «Según el equipo», cambia el modo del sistema: la app lo sigue.

**Pruebas:** `pnpm check` pasa: 7.079 pruebas (app 1.738, hub 2.534, core 982, cloud 712, sync 529, db 421, printing 163). Unas 300 nuevas en esta tarea: `ItemSplit` y los eventos de mesa en el núcleo; en el hub, mesa inexistente o archivada, bloqueo por mesero, rutas nuevas, timbre, «NOTA NUEVA» a platos traídos y comandas de líneas separadas; en la app, marcas de mesa, anillo de demora, «Listos para llevar», uniones, mesas encimadas, borrador del plano, atrás, atajos, Deshacer de la carta, SVG con intentos de saltarlo, marca tardía y cortes de red (unir sin respuesta de la caja, bloqueo y marcas sin conexión). Playwright queda para el final (1.14).

### 1.15 — Una sola forma de entrar ✅

Decisiones del dueño del 17-dic-2026 en [ADR-019](DECISIONES.md#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros). Hecho: core, base del hub (migraciones 0004 y 0005), hub, nube (migración 4), app (caja, Personal y roles, «Mi cuenta» y panel) y docs. Decisiones del dueño del 18-dic-2026: el rol se sigue llamando «Cajero» y conserva cortesías y cancelar pedido; con contraseña temporal y con internet solo se puede cambiarla.

**Qué trae:**
- **Correo para todos menos meseros y supervisor**, en la caja (también sin internet), el panel y la instalación. Mínimo 10 caracteres. Quien tiene correo no tiene PIN.
- **Roles de fábrica:** «Administrador del sistema» (antes Administrador, sin PIN), **Supervisor** (PIN; único que autoriza con PIN: anular lo enviado, cancelar, descuentos, cortesías, pasar mesa), Cajero (en restaurantes nuevos también cortesías y cancelar, para hacerlo desde la caja sin supervisor), Reportes (con «Entrar desde fuera del local») y Mesero. El hub los reconoce por `roles.system_key`.
- **Cuentas en la nube:** el PC de caja sube a quien se crea con correo, baja las huellas cuando cambian (`x-faro-members`), confirma con la contraseña de Faro a quien ya tenía cuenta, y cambia o restablece contraseñas. Sin internet, una contraseña temporal sirve solo en ese PC.
- **Panel con la cuenta:** entrar con correo, elegir y cambiar de restaurante (las otras pestañas se enteran), «Mi cuenta → Cambiar contraseña». La entrada con restaurante y usuario de antes sigue como opción secundaria mientras dure la transición.
- **Contraseña temporal:** con internet, el hub no deja hacer nada más hasta cambiarla (403 `must_change_password`; los eventos quedan en revisión). «Con internet» es la última respuesta buena de la nube (`reachable` en el estado de la nube), no el estado de la subida. Sin internet se sigue trabajando y se pide al volver la red. Las sesiones abiertas con una temporal de ese PC se cierran cuando esa temporal se olvida, se rechaza o vence. Quien está por confirmar liga su cuenta con su contraseña de Faro («Liga tu cuenta de Faro») o sigue con la temporal en esa caja.
- **Instalar un PC** solo con la cuenta que Faro creó o con alguien que pueda administrar equipos; el primer administrador de un restaurante nuevo nace con el correo de la cuenta.
- **Seed:** Caja y Reportes con correos de ejemplo (`@laspritzzeria.example`) y contraseña temporal, y un Supervisor con PIN.

**Publicado el 18-dic-2026:** la migración 4 de la nube en Neon y el Worker `faro-api` (versión 598218f6). El hub va en el instalador `Faro-PC-de-caja-0.14.exe` (migraciones 0004 y 0005 al arrancar); después de instalarlo, recargar cada equipo.

**Cómo probarlo a mano** (con `pnpm dev`, un hub vacío):
1. Abre la caja: el hub muestra el usuario `admin` y su contraseña (sin PIN). Entra con ellos.
2. En **Personal y roles**, crea a «Carla» con el rol Cajero, «Con su correo» `carla@ejemplo.test` y la contraseña temporal `temporal-123`. Debes ver «Sin internet: vale solo en esta caja» (este hub no está conectado a la nube); «Ver por qué» lo explica.
3. Sal y entra con `carla@ejemplo.test` y `temporal-123`. Debes ver «Pon tu contraseña nueva».
4. Crea a «Sofía» con el rol Supervisor: sale su PIN. En un celular, entra con el PIN de un mesero, pide anular un producto enviado y escribe el PIN de Sofía: se anula. Con el PIN de un mesero no.
5. Dale a Sofía el rol Cajero sin correo: la caja dice «Sofía entra con PIN y su rol permite «Cobrar»: ponle su correo, o quita ese permiso».
6. Con el hub conectado a la nube (paso 1.10 de [PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md)): crea a alguien con correo y, en unos segundos, su estado pasa a «Debe cambiar su contraseña» (y a «Lista» cuando la cambie). Restablece su contraseña sin internet: dice «Sin internet: vale solo en esta caja»; al volver el internet pasa a ser la de Faro.
7. En el panel, entra con ese correo y su contraseña: si es temporal, pide una nueva. Cámbiala desde **Mi cuenta → Cambiar contraseña**: en la caja la vieja deja de servir en unos segundos y su sesión abierta se cierra.
8. Con internet, entra en la caja con alguien que tenga contraseña temporal: «Pon tu contraseña nueva» no ofrece seguir sin cambiarla (el PC de caja tampoco acepta otra cosa de esa sesión). Desconecta el internet del PC de caja y vuelve a entrar: al guardar dice que no hay internet y aparece «Seguir con la temporal»; al volver el internet la pide otra vez.
9. Crea a alguien con el correo de una cuenta que ya existe en Faro (por ejemplo la tuya). Entra en la caja con su contraseña temporal: debes ver «Liga tu cuenta de Faro». Con la contraseña de Faro queda ligada; con «Seguir con la temporal en este PC» sigue trabajando.
10. En el panel, con dos pestañas abiertas y una cuenta de dos restaurantes, cambia de restaurante en una: la otra muestra el mismo restaurante sin recargar. «Entrar con restaurante y usuario (de antes)» sigue funcionando para quien no tiene correo.
11. Con el hub cerrado, corre `pnpm reset-admin` para un administrador con correo y vuelve a abrir el hub con internet: la contraseña que mostró no cambia la de Faro (en el panel sigue la de siempre).
12. Sin internet, entra en la caja con la contraseña que dio `pnpm reset-admin` (o con una temporal que diste en Personal sin internet a alguien que también trabaja en otro restaurante). Vuelve a conectar el internet: en unos segundos esa sesión se cierra y la caja pide entrar otra vez; con la contraseña de Faro entra.
13. Entra con alguien que tenga contraseña temporal y quita el internet del PC de caja mientras sigue abierto «Pon tu contraseña nueva»: al guardar dice que no hay internet; con «Seguir con la temporal» trabaja normal aunque la barra diga «Subiendo…», y el hub no pone sus pedidos en revisión.
14. Entra con un usuario de antes (por ejemplo `caja`), quita el internet del PC de caja y abre **Mi cuenta → Cambiar contraseña**: el botón está activo y la cambia; el texto dice que esa contraseña es de este PC de caja.

**Corregido tras las revisiones (18-dic-2026):**
- Revisión de Codex (11 hallazgos): revocar el último PC de una sede quita el acceso de sus cuentas por esa sede; el panel y la instalación comparan el correo de la instantánea; el restablecimiento cuenta el acceso que dio Faro aunque esté por confirmar e ignora membresías viejas; quien se archiva o pasa a PIN deja de recibir huellas; la lista de huellas y su sello salen de las mismas filas; restablecer y confirmar van uno tras otro sobre la misma cuenta; quien está por confirmar puede ligar su cuenta o seguir con la temporal; el panel conserva la entrada de antes; la contraseña de `reset-admin` se queda en el PC (migración 0005); las pestañas del panel se enteran del cambio de restaurante; «Mi cuenta → Cambiar contraseña» en el panel.
- Revisión de pantallas (17 puntos): un solo texto para «olvidé mi contraseña», tres estados de cuenta, accesibilidad (radios en Rol y Cómo entra, «Mostrar contraseña» fijo, la espera dicha una vez), «Copiar» la temporal, confirmar «Nuevo PIN», reintentar al fallar Personal, aviso del correo compartido y textos más claros.
- Tercera revisión de Codex (9 hallazgos, 18-dic-2026):
  - **Nube con seguridad por fila:** la lista de huellas y el restablecimiento leían las instantáneas fuera del contexto del restaurante; con el rol de producción (`faro_api`, sin `BYPASSRLS`) no veían nada. Ahora cada restaurante se evalúa con su contexto, también cada otro restaurante que mira el restablecimiento. **Las pruebas de la nube corren como `faro_data`** (`apiSql` en `createWorld`; `world.owner` es el dueño): eso destapó también una prueba del cajón que leía la configuración fuera del contexto (en producción siempre se lee dentro). El resto de las 708 pruebas de la nube y las del hub con la nube pasaron igual con el rol nuevo.
  - **Membresía recién confirmada:** solo deja de proteger la cuenta si todas las instantáneas `members` de ese restaurante llegaron después de la confirmación y ninguna la trae. Queda una ventana: una instantánea armada antes y recibida después de la confirmación (el tiempo de una petición) cuenta como posterior, porque la instantánea no dice cuándo se armó.
  - **Restaurantes de antes de la 1.15:** el respaldo exige que no exista el registro de la instantánea `members`; revocar el último hub lo deja vacío y con fecha, así un hub nuevo no recibe las huellas de gente archivada antes de su primera instantánea.
  - **Migración 0005:** las temporales que ya existían quedan como `recovery` (solo locales), no como `staff`. La 0005 no se había publicado y se corrigió en su sitio, junto con la columna nueva de `sessions` (la base de desarrollo de este equipo está en la versión 2: no la tenía aplicada; un hub que sí la hubiera corrido no arranca, porque el hub compara la huella de cada migración).
  - **Internet confirmado** (`reachable`): la última respuesta buena de la nube, de la subida o de las cuentas; un fallo de red, un error del servidor o una página que no es de la nube lo quitan. El hub (`passwordChangeRequired`) y la app la juzgan igual (`cloudReachable` en `@pos/sync`).
  - **Sesiones con temporal local:** `sessions.local_override` (migración 0005); se cierran al olvidarse, rechazarse o vencer esa temporal, salvo la sesión donde la persona acaba de probar su contraseña de Faro.
  - **App:** si cambiar la temporal responde `needs_confirmation`, la sesión pasa a «Liga tu cuenta de Faro»; quien entra con un usuario de antes cambia su contraseña sin internet.
  - **Panel:** un número de generación compartido por todas las consultas de la sesión y los cambios de la pestaña: una respuesta vieja de `me()` o la de una conexión en vivo detenida no cambia nada.
- La prueba «a restarted hub does not send again what the cloud already has» era inestable: la barrera esperaba cualquier copia y la del arranque ya estaba; ahora espera la copia que trae a la persona nueva.

**Pendiente:** las pruebas Playwright (1.14). ~~Lo que encontró la cuarta revisión de Codex (18-dic-2026)~~:Hecho en el cierre de la Fase 1 (sección «Sincronización, hub y nube: cierre de pendientes de la Fase 1»). Lo que encontró era: El dueño decidió publicar sin corregirlo, porque casi todo solo pasa con varias sedes o varios restaurantes y el piloto tiene una sola:
- **[P1] Sede sin su primera instantánea:** si alguien confirma su cuenta en una sede que todavía no ha subido su lista de personal, y otra sede sube una lista sin esa persona, la membresía deja de proteger la cuenta y otro restaurante puede restablecerle la contraseña (`apps/cloud/src/members.ts:89-92`).
- **[P1] Sede cuya lista no cambia:** el hub no vuelve a subir una instantánea igual. Con dos sedes, alguien confirmado y después archivado en una sigue recibiendo su huella si la lista de la otra no ha cambiado desde antes de la confirmación (`members.ts:91-92`). Hace falta revalidar las instantáneas sin cambios y no exigir frescura a sedes revocadas.
- **[P1] Sesiones de antes de la 0005:** al actualizar desde la versión 4, una sesión abierta con la contraseña de recuperación queda con `local_override = 0` y no se cierra cuando esa contraseña se olvida (`packages/db/src/migrations/0005_local_recovery.ts:15-19`). Afecta al piloto solo si alguien usó `reset-admin` antes de actualizar.
- **[P1] Temporal puesta sin internet:** cuando vuelve la red, el hub no sincroniza las cuentas si el sello no cambió, así que la temporal sigue valiendo hasta otro cambio de personal o un reinicio (`apps/hub/src/cloud/connection.ts:161-166`).
- **[P2]** Una respuesta de la nube con JSON pero sin `last_sequence` marca `reachable` como verdadero (`apps/hub/src/cloud/uploader.ts:383-390`).
- **[P2]** Al cerrar las sesiones de una temporal local, el equipo no se entera hasta su siguiente petición (`apps/hub/src/access/service.ts:749-755`).
- **[P2]** Una respuesta tardía de `needs_confirmation` puede caer sobre la sesión de la siguiente persona que entra en esa caja (`apps/pos/src/floor/engine.ts:762-768`).

### Juntar dos mesas con pedido en una cuenta (10-nov-2026) ✅

Al probar «Unir mesas», el dueño preguntó si se pueden juntar dos mesas que ya tienen pedido. Antes solo se podían unir mesas libres al pedido de la mesa, o mover productos de una mesa a otra. Decisiones del dueño (10-nov-2026), en la [fila «Juntar dos cuentas» de las reglas de operación](DECISIONES.md):
- queda el pedido de la mesa donde está el mesero, con su mesero;
- las dos notas del pedido se juntan;
- la otra mesa queda libre;
- a cocina no sale papel.

**Qué cambia:**
- En el pedido, **Mesa y pedido → Juntar con otra mesa** muestra las mesas ocupadas, cada una con su mesero, cuántos productos tiene, su total y su nota.
- Al tocar una, explica qué va a pasar: «Los 3 productos de la mesa 5 (de Ana) pasan a esta cuenta y la mesa 5 queda libre. Su nota se suma a la de este pedido. No se puede deshacer.» Se confirma con **Sí, juntar la mesa 5**, o se vuelve con **Volver**.
- **Las notas se juntan**: «cumpleaños · Mesa 5: alérgico al maní». La pantalla de cocina las muestra así de una vez, y la próxima comanda las lleva en papel.
- **Las personas se suman** (2 + 4 = 6), para que el gasto por persona salga bien.
- Las líneas anuladas de la otra mesa pasan como anuladas, así que las ventas conservan su bruto y lo anulado.
- Si la cuenta de esta mesa ya tenía precuenta impresa, queda vieja: hay que pedirla otra vez.
- **Las mesas que no se pueden juntar** salen con borde punteado y dicen por qué:
  - tiene pagos («cóbrala aparte en caja, o anula el pago allá»);
  - tiene descuentos;
  - tiene la cuenta dividida;
  - tiene más de 200 productos;
  - las dos notas juntas pasan de 500 letras.

  Si esta cuenta está dividida, tampoco se puede juntar.
- **Si la otra mesa tiene cambios sin enviar** a cocina (una nota cambiada después del primer envío), se puede juntar igual. Su tarjeta dice «2 cambios sin enviar (salen al juntar)» y el botón, **Enviar y juntar la mesa 5**. Primero sale el «CAMBIO» a nombre de la mesa 5, como si se hubiera tocado «Enviar» allá, y luego se juntan. Antes había que ir a esa mesa, enviar y volver (unos 12 toques).
- Si otro celular cambió algo mientras tanto (un pago, la nota de cualquiera de las dos), la caja no lo acepta y el panel dice qué pasó: no se pierde nada.
- Pide conexión con la caja, como cambiar o unir mesas.

**Revisado por** `revisor-codigo`, `qa-pruebas`, `revisor-ux` y `auditor-dinero`. Se corrigió:
- la nota del destino no se pisa si otro celular la cambió mientras tanto;
- la nota de la otra mesa debe ir al final de la nota junta (antes bastaba con que apareciera en cualquier parte);
- «sin maní» y «maní» ya no se toman por la misma nota;
- las líneas anuladas del todo y las personas de la otra mesa ya no se pierden en los reportes;
- la precuenta del destino queda vieja, también al mover productos;
- las mesas bloqueadas dicen por qué sin tocarlas;
- el aviso dice que la otra mesa quedó libre;
- el ícono ya no es el de la cuenta.

**Pruebas:** 118 nuevas, todas pasan:
- núcleo: 35;
- sincronización: 32, con hub, salón, cocina y reportes;
- hub: 12, en papel;
- app: 34, con reglas, panel y motor del celular contra el hub, sin conexión y con el hub caído;
- nube: 5.

No se probó en el navegador: el hub que corría en este equipo era de otra sesión y no se reinició.

**«Enviar y juntar»** (pedido del dueño después de la primera entrega, el mismo día) lo revisaron `revisor-codigo`, `qa-pruebas` y `revisor-ux`. Se corrigió:
- después de enviar los cambios se vuelven a leer las dos cuentas: un pago o una nota que llegue mientras tanto se respeta;
- si otro celular ya había enviado esos cambios, la unión sigue igual;
- si los cambios salieron pero la unión falla, el aviso lo dice: «Los cambios de la mesa 5 ya salieron a cocina, pero no se pudo juntar: …»;
- los textos dicen que el cambio sale en papel.

Tiene 31 pruebas nuevas en la app y el hub. Cubren el cobro en medio de los dos pasos, el corte de red entre ellos, el reintento sin repetir el papel, solo la nota pendiente y un plato nunca enviado.

**Queda pendiente:**
- ~~Falta que el dueño decida si juntar la mesa de otro mesero debe pedir PIN o avisarle~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~La lista no agrupa las mesas por zona, y la opción sale aunque no haya otra mesa ocupada~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~Si la caja tarda más de 10 s en confirmar, la unión queda pendiente en el celular y se aplica al volver la conexión (o se rechaza si algo cambió)~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- Un descuento al pedido del destino no cubre lo que llega ([DINERO.md](DINERO.md#descuentos)): hay que quitarlo y volver a aplicarlo.
- En la nube, «Mesas abiertas» oculta el pedido unido aunque la unión venga de un PC de caja revocado (`apps/cloud/src/live.ts`, sin el filtro de alcance). El riesgo es bajo.
- Todos los equipos se actualizan a la vez: un celular viejo no conoce `order_note` ni `source_guests`, y la caja nueva rechaza sus uniones.

**Cómo probarlo:**

1. Cierra el hub (**Ctrl+C**) y arráncalo con la versión nueva:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

2. En el celular abre la **mesa 3**, pon **2 personas**, agrega **Polpette d'Amore** y toca **Enviar 1**. Toca **Nota del pedido**, escribe «cumpleaños» y **Guardar**, y luego **Enviar**.
3. Abre la **mesa 5**, pon **4 personas**, escribe la nota del pedido «alérgico al maní», agrega **Aperol Spritz** y toca **Enviar 1**.
4. Vuelve a la mesa 3 y abre **Pedido**. Toca **Mesa y pedido → Juntar con otra mesa**. Debe salir «Mesa 5 · (tu nombre)» con «1 producto», su total y «Nota: alérgico al maní».
5. Toca la mesa 5. Abajo debe decir «El producto de la mesa 5 (de …) pasa a esta cuenta y la mesa 5 queda libre. Su nota se suma a la de este pedido. No se puede deshacer.» Toca **Sí, juntar la mesa 5**.
6. Debe salir el aviso «Juntaste la mesa 5 con esta cuenta: la mesa 5 quedó libre». El pedido de la mesa 3 debe tener la Polpette y el Aperol, **6 personas** y la nota «cumpleaños · Mesa 5: alérgico al maní». **No debe salir papel.**
7. En el salón, la mesa 5 debe verse **libre** y la mesa 3 con el total de las dos.
8. En la caja toca **Pedidos en cocina**: el Aperol debe aparecer en la **Mesa 3**, con su mismo número de comanda.
9. Agrega un **Tiramisú** a la mesa 3 y toca **Enviar 1**. La comanda debe llevar «NOTA DEL PEDIDO: CUMPLEAÑOS · MESA 5: ALÉRGICO AL MANÍ».
10. Cambios sin enviar: abre la **mesa 7**, agrega un **Aperol Spritz** y toca **Enviar 1**. Toca el Aperol, escribe «sin hielo» en su nota y toca **Guardar**, **sin tocar Enviar**: no debe salir papel.
11. Vuelve a la mesa 3 y toca **Mesa y pedido → Juntar con otra mesa**. La mesa 7 debe decir «1 cambio sin enviar (salen al juntar)». Tócala: la explicación debe empezar con «Primero sale a cocina, en papel, el cambio que la mesa 7 tenía sin enviar», y el botón debe decir **Enviar y juntar la mesa 7**.
12. Tócalo. En la barra debe salir **una comanda «CAMBIO» de la Mesa 7** con «NOTA: SIN HIELO», y nada más. La mesa 7 queda libre y el Aperol pasa a la mesa 3 con su nota.
13. Para ver un bloqueo: en la caja cobra una parte de otra mesa ocupada. Desde la mesa 3, en **Juntar con otra mesa**, esa mesa debe salir con borde punteado y «ya tiene pagos: cóbrala aparte en caja, o anula el pago allá», sin dejar elegirla.

### Notas y cambios después de la primera comanda (10-nov-2026) ✅

Pedidos del dueño al probar un servicio con la impresora real. Decisiones del dueño: las anulaciones siguen saliendo al instante; las notas en papel, a doble alto con el ancho normal. Detalle en la [enmienda del 10-nov-2026 del ADR-015](DECISIONES.md#enmienda-del-10-nov-2026-los-cambios-después-del-primer-envío-esperan-a-enviar-y-las-notas-se-leen-mejor).

**Qué cambia:**
- **Nota de un producto con «Guardar»**, como la nota del pedido. Si cierras el panel con algo escrito sin guardar, pregunta «Hay cambios sin guardar. ¿Salir sin guardarlos?».
- **Los controles del pedido ya no parecen productos**: personas, «Mesa y pedido» y la nota del pedido van en una franja propia con botones con borde; debajo, el rótulo «Productos» y la lista.
- **Después de la primera comanda, los cambios esperan**: una nota nueva de un plato en cocina, o la nota del pedido, queda marcada «Cambio sin enviar» y no sale en papel. El botón dice **Enviar** con «2 cambios» debajo (o **Enviar 1** con «+ 1 cambio» si también hay productos nuevos). Al tocarlo sale **una comanda «CAMBIO» por estación** con todos los cambios y la nota del pedido. Anular, cambiar de mesa y mover productos siguen saliendo al instante.
- **Notas legibles en papel**: «NOTA:» y «NOTA DEL PEDIDO:» salen **en MAYÚSCULAS**, en negrita, el doble de altas y con las letras un poco separadas (27 letras por línea en 58 mm, 41 en 80 mm), sin fondo negro. La pantalla de cocina ya las mostraba sin fondo negro: no cambia (en pantalla siguen como se escribieron).
- La mesa con cambios sin enviar se ve como «Tomando pedido» en el salón.

**Revisado por** `revisor-codigo`, `qa-pruebas` y `revisor-ux`. Se corrigió:
- un cambio a un plato anulado o entregado ya no queda pendiente para siempre, ni impide unir el pedido;
- un pedido cancelado no imprime cambios;
- si un plato se movió de mesa, el resto de los cambios igual sale;
- una nota que vuelve a ser la que tiene la cocina, o que se pone y se quita antes de enviar, ya no imprime nada;
- el botón cuenta aparte productos y cambios;
- quitar la nota del pedido dice «Nota quitada».

**Pruebas:** todas pasan (`pnpm check`, 6.249). Unas 105 nuevas: el núcleo (`ChangesSent`), el hub (dos equipos, sin conexión, caída del hub, cerrado, cancelado, movido), el motor del celular, la vista del salón y el ancho de las notas en 58 y 80 mm. Se probó en el navegador (celular y caja) con la impresora de prueba.

**Queda pendiente:**
- ~~la pantalla de cocina muestra la nota nueva de un plato apenas se guarda, antes de «Enviar» (el piloto no tiene pantalla de cocina)~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~una estación que solo tiene platos traídos de otra mesa no recibe la «NOTA NUEVA» en papel: se reimprime su comanda desde «Pedidos en cocina»~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~en el celular, la columna del nombre del plato es angosta cuando la línea tiene «Entregar»: los nombres largos se parten en dos líneas~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).

**Cómo probarlo** (con la impresora real o la de prueba):

1. Actualiza el hub **sin mesas abiertas que tengan notas cambiadas después de enviar**: cierra el hub (**Ctrl+C**) y arráncalo con la versión nueva:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

2. En el celular abre una mesa y agrega **Polpette d'Amore** y **Aperol Spritz**. Toca **Pedido (2)**. Arriba debe verse una franja con «Sin contar personas», **Mesa y pedido** y **Nota del pedido** como botones con borde, y debajo el rótulo **Productos** con los dos platos.
3. Toca **Polpette d'Amore**, escribe «sin queso» en la nota y toca la **✕**. Debe preguntar «Hay cambios sin guardar. ¿Salir sin guardarlos?». Toca **No** y luego **Guardar**: la línea muestra «sin queso».
4. Toca **Nota del pedido**, escribe «cumpleaños» y toca **Guardar**. Toca **Enviar 2**. En papel, las notas deben salir **en MAYÚSCULAS** («NOTA: SIN QUESO»), en negrita, el doble de altas, con las letras un poco separadas y **sin fondo negro**.
5. Vuelve a la mesa y abre **Pedido**. Toca **Polpette d'Amore**, cambia la nota a «sin queso, bien caliente» y toca **Guardar**. Debe decir «Cambio de Polpette d'Amore guardado: sale a cocina al tocar «Enviar»», y la línea debe mostrar **Cambio sin enviar** en ámbar. **No debe salir papel.**
6. Toca **Aperol Spritz**, escribe «sin hielo» y **Guardar**. Cambia la nota del pedido a «alérgico al maní» y **Guardar**. El botón debe decir **Enviar** con «3 cambios» debajo. Sigue sin salir papel.
7. Toca **Enviar**. Debe salir **una comanda «CAMBIO · COCINA»** con la Polpette y su nota nueva, y **una «CAMBIO · BARRA»** con el Aperol, las dos con «NOTA DEL PEDIDO: alérgico al maní».
8. Anula el Aperol (tócalo → **Anular**): la comanda «ANULAR» sale **de inmediato**, sin esperar a Enviar.

### 1.12 — PC de caja desde la nube ✅

Decisiones del dueño (13-dic-2026), detalladas en [ADR-018, «Cómo quedó»](DECISIONES.md#adr-018--los-datos-de-cada-restaurante-viven-en-la-nube-un-pc-de-caja-nuevo-se-instala-entrando-con-la-cuenta):
- la primera cuenta de un restaurante la crea Faro, con una contraseña temporal;
- la contraseña olvidada también la restablece Faro;
- la contraseña de la cuenta y la del usuario de la caja van separadas;
- un PC nuevo solo baja lo que la operación necesita sin internet; los reportes viejos se ven en el panel.

**Qué trae:**
- **Cuentas con correo** en la nube (migración 3): `admin account <correo> "<nombre>" [restaurante]`, `admin reset-password <correo>` y `admin new-restaurant "<nombre>"`. Entrar con la cuenta tiene la misma espera creciente que el panel ante fallos.
- **Copia completa de la sede** en la nube: el hub sube la instantánea `copy` cada vez que cambia algo. Lleva la carta con su historial, el plano, la configuración, las estaciones, las impresoras, los datáfonos, el personal y los roles, con PIN y contraseñas solo como verificadores. En **Copia en la nube**, la caja dice si ya está arriba: «Datos para un PC nuevo: Sí…».
- **PIN que sirven en otro PC:** se guardan con un verificador scrypt y una sal por restaurante, ya no con la clave del PC. Los de antes se convierten solos al arrancar. Perder `pin-key` ya no invalida los PIN.
- **Instalar entrando con la cuenta:** el servicio de Windows arranca en modo instalación (`FARO_SETUP=cloud`) mientras no haya restaurante. La caja pide correo y contraseña, la contraseña nueva si es temporal, el restaurante y la sede, y confirma si reemplaza al PC actual. Después baja la copia y los eventos de los pedidos abiertos, del turno de caja abierto, de ayer y de hoy, en una sola transacción, y muestra el resumen. Solo atiende desde el propio PC.
- **El PC anterior queda revocado.** El nuevo sigue la secuencia donde la nube la tenía, así que la subida continúa sin huecos.
- **Si se corta a mitad**, al abrir de nuevo sale «Seguir bajando los datos», sin volver a entrar.
- **Restaurante sin datos:** el PC empieza vacío. Quien entra queda de administrador de la caja, con un usuario sacado de su correo, la misma contraseña de la cuenta y un PIN nuevo que se muestra una vez.
- **El turno de caja abierto sigue en la caja nueva** (decisión del dueño, 13-dic-2026): en **Caja**, «Hay un turno abierto desde…» → **Seguir este turno aquí** (evento `ShiftRegisterChanged`, permiso de cerrar caja). El hub lo acepta solo si la caja anterior ya no está en uso. Sirve también para una tableta de caja dañada: se retira en **Personal y roles → Equipos** y la nueva sigue el turno.
- **La bajada se completa:** un turno tocado en los días que bajan trae los días desde su apertura, y un pedido tocado baja entero (un pago anulado hoy que se cobró antes, una cuenta reabierta). Los reportes desde `history_from` dan lo mismo que en el PC viejo.
- **Impresoras:** al terminar se prueba cada impresora de red, y las que no responden salen en el resumen.
- **Reportes:** si el período empieza antes de lo que el PC bajó, la pantalla avisa que esos días están en el panel.
- **El instalador ya no ofrece «Traer los datos de otro PC de caja»** y no muestra la contraseña del administrador. «Nueva contraseña del administrador» no hace nada en un PC todavía sin instalar.
- **Arreglo del instalador (visto en el PC piloto con la 0.12):** decía «Faro quedó instalado pero no responde todavía» aunque Faro ya corría. Preguntaba a `localhost`, que en Windows intenta IPv6 primero, y el hub solo escucha en IPv4; además esperaba solo 60 s. Ahora pregunta a `127.0.0.1` (también el ícono de Faro), espera unos 3 minutos y, si aún no responde, dice con calma que Faro sigue arrancando y que lo abra en un rato con el ícono.
- Versión de la app: 0.13.

**Publicación (13-dic-2026):**
- **Neon:** migración 3 (`accounts`) aplicada en el proyecto `faro`.
- **Instalador:** `Faro-PC-de-caja-0.13.exe` armado (SHA-256 `1d885401cb8218bc85e109274bf7c43d3befd391b02b8c0872ec19e398ac80f5`).
- **Worker `faro-api`:** publicado el 17-dic-2026 (versión `1fcea384`).
- **Comprobado en la nube real:**
  - `/v1/health` responde 200;
  - entrar con un correo que no existe da «Revisa el correo y la contraseña.» (401), así que las tablas nuevas y sus permisos funcionan;
  - un registro sin datos da 400, y un PC sin registrar que pide eventos da 401.
- **Falta en el restaurante:** la instalación completa contra la nube real no se probó desde aquí, porque reemplazaría al PC de caja del piloto. Se hace al instalar, siguiendo `PUESTA_EN_MARCHA.md` sección 1:
  - 1.1: abrir el hub del Mac con la versión nueva, para que suba la copia de la sede (hoy Neon tiene 0 copias);
  - 1.2: crear la cuenta del dueño con `admin account`;
  - 1.3: instalar el PC con Windows.

**Revisado por** `revisor-codigo`, `qa-pruebas` (66 pruebas nuevas: cortes en cada paso, procesos matados a mitad de la importación, reconstrucción de pedidos y turno, la copia del piloto), `revisor-ux` y `auditor-dinero`. Se corrigió:
- el turno de caja que quedaba sin dueño;
- la bajada que dejaba pagos y cierres incompletos;
- el trigger de secuencia que impedía importar con huecos;
- un corte justo al registrarse en la nube, que dejaba el PC sin poder instalarse;
- un restaurante nuevo a medio crear;
- el ticket usable dos veces;
- las sesiones vigentes tras restablecer la contraseña;
- el DNS rebinding;
- un día inexistente en `from_day`;
- un evento bajado reenviado con otros datos;
- el foco y los textos de la instalación.

**Queda pendiente:**
- ~~**Las fotos de la carta** no suben a la nube~~: suben desde la 1.11b (R2), y un PC nuevo las baja.
- **La cocina (KDS) y los celulares** tienen que volver a entrar en el PC nuevo: sus credenciales eran del PC viejo.
- ~~**Reportes viejos desde la caja por internet**~~: hecho en la 1.11c-3. La caja pide a la nube los días de antes de instalarse (hasta 62).
- ~~**Editar la carta y el personal en la nube**~~: hecho en la 1.11b.
- ~~**El código de un solo uso** reconectaba un PC revocado aunque la sede ya tuviera otro activo~~: hecho en la 1.11c-3. Ahora responde «Esta sede ya tiene otro PC de caja conectado» y el código queda sin usar.
- **Lo que el PC viejo no alcanzó a subir** antes del reemplazo no llega al nuevo. La pantalla de reemplazo lo advierte.
- **Enlace por correo** para recuperar la contraseña de la cuenta, cuando haya dominio propio y envío de correos.
- **La cuenta todavía no entra al panel del dueño:** el panel sigue con los usuarios del local.
- ~~**La copia crece con el historial de la carta**~~: desde la 1.11b la nube la arma con sus registros y el hub ya no la sube.
- ~~**Bajar los eventos en un Worker:** cada página recalculaba la lista completa~~: hecho en la 1.11c-3. Ahora se pagina en SQL.
- ~~**`admin account` sobre un vínculo anulado** lo reactiva, pero la consola dice «ya administraba»~~: corregido en la 1.11b.
- **Riesgos aceptados** (ADR-018, «Cómo quedó»): los verificadores de PIN se pueden adivinar, y en un restaurante nuevo la contraseña del administrador es la de la cuenta.

**Cómo probarlo** (pasos completos en [PUESTA_EN_MARCHA.md §1](PUESTA_EN_MARCHA.md#1-instalar-faro-en-el-pc-de-caja-una-sola-vez)):

1. En el Mac, con la versión nueva: `pnpm --filter @pos/app build && pnpm --filter @pos/hub start`. Debe decir «Database updated to version 3.».
2. En la caja, como administrador, **Copia en la nube**: «Nube al día» y «Datos para un PC nuevo: Sí…». Cierra Faro en el Mac.
3. Crea tu cuenta: `CLOUD_URL=https://faro-api.johanyepes.workers.dev pnpm --filter @pos/cloud admin account tu@correo.com "Tu nombre"`. Anota la contraseña temporal.
4. En el PC de Windows, instala `Faro-PC-de-caja-0.13.exe` (sin página de datos). Al terminar sale «Ahora abre Faro en este PC y entra con el correo…».
5. Faro abre **«Instalar este PC de caja»**: correo y contraseña temporal → **«Pon tu contraseña»** → La Spritzzería, sede Envigado → **Instalar aquí** → **Reemplazar ese PC de caja**.
6. Debe salir **«Listo»** con 98 productos, 25 mesas, 6 personas y 2 impresoras. Si una impresora no responde, también sale.
7. **Entrar** → entra con tu usuario y contraseña de la caja de siempre. Un mesero entra con su PIN de siempre desde su celular (con la dirección nueva).
8. En **Reportes**, elige un período que empiece antes del que dice el resumen: arriba sale el aviso «Estos totales solo cuentan desde el…».
9. **Con la caja abierta en el Mac** antes del cambio: en **Caja** del PC nuevo sale «Hay un turno abierto desde…» → **Seguir este turno aquí**. Cobra una mesa y cierra la caja: el esperado incluye lo cobrado en el Mac.
10. Abre otro pedido en la caja nueva: en el panel del dueño aparece en segundos.

### 1.13 — Hub en el PC de caja (Windows) ✅

Decisiones del dueño (8-nov-2026): el PC del piloto es Windows 11; las versiones nuevas se instalan a mano con el instalador nuevo; el instalador va **sin firma digital** por ahora; los datos del Mac se traen al PC de Windows; la impresora USB de la caja imprime precuentas y el cierre Z y abre el cajón al cobrar en efectivo. Diseño en [ADR-003](DECISIONES.md#adr-003--el-hub-es-un-servicio-de-windows-en-el-pc-de-caja).

**Qué trae:**
- **Instalador `Faro-PC-de-caja-<versión>.exe`** (`pnpm --filter @pos/hub installer`, armado en el Mac con NSIS): deja Faro como **servicio de Windows** que arranca solo con el PC, sin ventana, y se reinicia si se cae. Instalar encima es la actualización: conserva los datos.
- ~~**Datos de otro PC de caja**~~ (traer la carpeta `data` en una memoria): reemplazado en la 1.12 por instalar entrando con la cuenta de Faro.
- ~~**Primera vez:** el instalador muestra una sola vez el usuario y la contraseña del administrador~~: desde la 1.12 el PC baja su restaurante de la nube y no crea un administrador local.
- **La caja** abre Faro en su propia ventana de Edge (ícono en el escritorio y, si se elige, al iniciar sesión). **«Nueva contraseña del administrador»** y **«Registros de Faro»** en el menú Inicio.
- **El PC no se duerme** con corriente (opcional, marcado) y el **firewall** deja entrar a los celulares solo desde la red local.
- **«Para conectar un celular»** en **Personal y roles → Equipos**: la dirección que antes salía en la ventana del hub.
- **Impresoras USB** por la cola de Windows y **cajón monedero** que se abre solo al cobrar en efectivo (y al devolver o mover efectivo), configurado en **Caja y pagos**.

**Queda pendiente:**
- ~~Publicar la nube antes de elegir el cajón~~: publicada el 8-nov-2026 (versión `d6a8fede`); ya acepta `cash_drawer_printer_id`.
- **Probado solo en el Mac:** el hub empaquetado arranca, sirve la app, entrega los datos del administrador y se detiene limpio (prueba automática), y el instalador compila sin advertencias. **Falta instalarlo en un Windows real** (el PC del piloto) y probar la impresora USB y el cajón con el equipo de verdad.
- **Abrir el cajón sin venta** (con registro y permiso «Abrir el cajón sin venta»): tarea aparte, necesita un evento auditado.
- **Anular un pago en efectivo no abre el cajón** (solo cobrar, devolver y las entradas o salidas de caja): si al anular hay que devolver billetes, se abre con la llave o, más adelante, con «Abrir el cajón sin venta».
- **Revisado por** `revisor-codigo`, `revisor-ux` y `qa-pruebas` (unas 350 pruebas nuevas: el hub empaquetado como el servicio, datos traídos de otro PC, nombres de impresora hostiles, el cajón con eventos repetidos, viejos o de otro restaurante, la nube con PGlite). `auditor-dinero` no, porque no cambia ningún cálculo de dinero. Se corrigió: el cajón que se abría media hora después con la impresora USB apagada, nombres de impresoras compartidas por otro PC, la contraseña del administrador perdida en una instalación silenciosa, tildes cortadas en la lista de impresoras de Windows y una prueba de PIN que fallaba al azar.
- **Impresora USB apagada:** Windows guarda el trabajo y lo imprime al volver; Faro lo cuenta como impreso y no usa la de respaldo. El pulso del cajón no: si Windows no lo entrega en 3 s, lo saca de la cola (un cajón que se abre solo media hora después es peor).
- **Por medir en el PC piloto:** cada impresión USB abre PowerShell y compila su parte en C# (1 a 2 s más por papel); revisar también que no se acumulen archivos en `C:\Windows\Temp`. Si pesa, se deja un PowerShell abierto o se precompila.
- **Firma digital** del instalador antes de vender a otros restaurantes, y **actualizar solo desde la nube**, para después.

**Cómo probarlo** (en el PC de Windows del piloto; los pasos completos están en [PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md#1-instalar-faro-en-el-pc-de-caja-una-sola-vez)):

1. En el Mac: cierra el hub (**Ctrl+C**) y copia `apps/hub/data` a una memoria USB. Arma el instalador: `pnpm --filter @pos/hub installer`. Al final debe decir `Installer: …/Faro-PC-de-caja-0.11.exe` con su SHA-256. Cópialo a la memoria.
2. En el PC de Windows, abre el instalador: «Windows protegió su PC» → **Más información → Ejecutar de todas formas** → **Sí**.
3. **Siguiente** → «Traer los datos de otro PC de caja» → **Buscar…** → la carpeta `data` de la memoria → **Siguiente** → **Instalar** → **Finalizar**. Debe abrirse Faro en su propia ventana, con la pantalla para entrar.
4. Entra como administrador. Debes ver el salón de La Spritzzería y, arriba, **«Nube al día»**.
5. **Personal y roles → Equipos**: debe salir «Para conectar un celular» con `http://192.168.…:4000`. Ábrela en un celular conectado al Wi-Fi: debe salir el teclado del PIN.
6. **Reinicia el PC** sin iniciar sesión: desde el celular, recarga. Debe volver a conectarse a la caja apenas Windows termina de arrancar.
7. Cierra la ventana de Faro en la caja: el celular sigue funcionando. Ábrela otra vez con el ícono **Faro** del escritorio.
8. **Impresora USB:** con el driver de la impresora instalado en Windows, en **Cocina e impresoras → Agregar impresora** elige **USB** y la impresora de la lista; toca **Guardar** e **Imprimir prueba**. Debe salir la hoja de prueba.
9. **Cajón:** en **Caja y pagos**, elige en «Cajón monedero» la impresora USB y toca **Probar el cajón**: debe abrirse. Cobra una mesa en efectivo: el cajón se abre solo; con tarjeta, no.
10. **Actualizar:** vuelve a abrir el mismo instalador. No pregunta por los datos; al terminar, todo sigue igual.

### 1.11c-2 — Panel en vivo: salón, cocina, caja, alertas y aviso al instante ✅

Decisiones del dueño ([enmienda a ADR-017 del 2-nov-2026](DECISIONES.md#enmienda-del-2-nov-2026-cómo-llega-lo-nuevo-al-panel-tarea-111c-2)); contrato completo en [PANEL.md](PANEL.md).

**Qué trae el panel:**
- **Salón:** el plano (o la lista) con las mesas ocupadas, cuánto llevan, su total y su mesero; al tocar una mesa, su pedido completo de solo lectura (productos y su estado, subtotal, descuentos, pagos, devoluciones, redondeo). Pedidos sin mesa y mesas quitadas del plano con cuenta abierta, aparte.
- **Cocina:** lo enviado sin entregar, por estación, con la demora en ámbar y rojo (con texto, no solo color) y «Listos para llevar».
- **Caja:** cajas abiertas (quién y a qué hora, fondo inicial, efectivo esperado con su desglose, lo cobrado por medio) y las cerradas hoy con su diferencia y justificación.
- **Alertas:** anulaciones, pedidos cancelados, descuentos y cortesías, pagos anulados y devoluciones, cuentas reabiertas y descuadres de caja (efectivo y cada medio, con el umbral de la caja), cada una con quién, quién autorizó, motivo y valor. Filtros por tipo y hasta 14 días atrás. Rojo: salió dinero o la caja no cuadró; ámbar: para revisar.
- **Hoy:** tarjetas «Mesas abiertas» y «Alertas de hoy».
- **En vivo:** un Durable Object por sede avisa a los paneles abiertos cuando llegan eventos; el panel vuelve a leer (cada 3 s como mucho en Salón y Cocina, 10 s en lo demás) y sigue consultando cada 60 s (15 s si el aviso se cae). Junto al título: «En vivo» o «Se actualiza cada 15 s».
- **«Sin noticias del restaurante desde las HH:MM»** a los 2 minutos sin señal del PC de caja; las demoras se congelan a esa hora.
- **Permisos:** con solo «Entrar desde fuera del local» se ven Salón y Cocina (el pedido completo); Hoy, Caja, Alertas y Reportes piden «Ver todos los reportes». Barra del celular: Hoy · Salón · Cocina · Alertas · Más (Caja y Reportes).

**Decisiones tomadas por Claude con lo recomendado** (3-nov-2026): lo que dejó abierto un PC de caja revocado no sale en vivo (sí en reportes y alertas); una cuenta reabierta suma en «Mesas abiertas» solo lo nuevo; el umbral de descuadre de las alertas es el actual; un pedido abierto hace más de 31 días sin movimiento no sale en el Salón.

Revisado por `revisor-codigo`, `auditor-dinero` (dos veces), `revisor-ux` y `qa-pruebas` (unas 200 pruebas nuevas: historias al azar contra el hub, cortes de red, sesión revocada con el socket abierto, aislamiento entre restaurantes y sedes). Se corrigió, entre otras cosas: alertas que repetían dinero de eventos guardados como conflicto, el descuento restado dos veces en el detalle de una mesa, una cuenta reabierta contada dos veces, lecturas con una sola foto de la base, una segunda sede que cerraba la sesión del dueño, la reconexión en bucle, topes de sockets por sesión y el tablero de Hoy (de 127 a ~62 ms).

**Queda pendiente:**
- **Publicada:** el Worker `faro-api` con esta versión quedó publicado el 3-nov-2026 (versión `f1ec7281`), el primer despliegue con Durable Objects (clase `PanelLive`). Comprobado: `/v1/health` responde, `/v1/panel/live` rechaza sin `Upgrade` (426), sin `Origin` (403) y sin sesión (401). Falta medir con el celular cuánto aguanta la conexión sin mensajes y la demora desde Colombia.
- **Dinero de eventos en conflicto:** resuelto en la tarea 1.7b (abajo).
- **No medido en Cloudflare real:** el tiempo de inactividad del WebSocket (ping cada 25 s es un supuesto), la hibernación y la latencia desde Colombia. `wrangler dev` 4.149.0 no acepta la fecha de compatibilidad de faro-api (2026-10-26); se probó con 2026-10-13.
- ~~**No cubierto:** revocar un PC de caja no cerraba al instante los sockets del panel; faltaban la marca de demora en el Salón y la tarjeta «Cajas abiertas» en Hoy~~: hecho en la 1.11c-3.
- Las pruebas del proceso del hub con la nube (`cloud.process`, `snapshots.process`) fallaban por carreras de la propia prueba: corregidas el 4-nov-2026 (esperan a que el hub anote la respuesta y a que termine la revisión de instantáneas). Otras pruebas pueden seguir tardando de más con la máquina muy cargada.

**Cómo probarlo** (después de publicar la nube):

1. En el PC de caja de prueba, arranca el hub con la versión nueva: `pnpm --filter @pos/app build && pnpm --filter @pos/hub start`. En el salón debe decir «Nube al día».
2. En el celular abre `https://faro-api.johanyepes.workers.dev/r/la-spritzzeria` y entra con tu usuario y contraseña de la caja. Junto al título debe decir **«En vivo»**.
3. En la caja abre una mesa, agrega dos productos y envíalos. En unos segundos, en el celular: **Salón** muestra la mesa ocupada con su total, y **Cocina** la comanda con su tiempo.
4. Toca la mesa en Salón: debe verse su pedido completo. En Hoy, «Mesas abiertas» cuenta 1.
5. En la caja anula un producto con motivo. En **Alertas** debe salir «… anuló 1 …» con el motivo y el valor.
6. Cobra la mesa con tarjeta. En **Caja** (Más → Caja) cambia lo cobrado; en Salón la mesa queda libre.
7. Apaga el internet del PC de caja. A los 2 minutos el panel debe decir «Sin noticias del restaurante desde las …». Vuelve a prenderlo: en segundos desaparece el aviso y se pone al día.

### 1.7b — Dinero de eventos guardados como conflicto ✅

Encontrado por `auditor-dinero` en la 1.11c-2; el dueño la dejó como tarea propia (3-nov-2026). Decisiones del dueño (4-nov-2026) y diseño en la [enmienda a ADR-007](DECISIONES.md).

**El problema:** un equipo desactualizado registra un cambio sobre una cuenta que otro equipo ya cambió o cerró (un pago, una anulación de pago o una devolución en una cuenta cerrada, un producto ya anulado…). El hub lo guarda como conflicto y el pedido no lo aplica, pero la caja y los reportes sí lo contaban, y el cajero veía «hecho».

**Qué cambió:**
- **El hub guarda el veredicto** en el evento: marca «no aplicado» (`unapplied`, columna nueva en la migración `0002_event_verdict`). Viaja a los equipos y a la nube con el evento, y todos filtran por esa marca: el efectivo esperado, lo cobrado por medio, el fondo de propinas, las anulaciones y cancelaciones del informe y las alertas dejan esos movimientos fuera. Un equipo no puede poner la marca: el hub la quita si llega.
- **Al cajero:** un aviso rojo fijo arriba que no se quita solo («Entendido»), uno a la vez («1 de 3»), con quién lo hizo y qué hacer con el dinero; sobrevive a reiniciar la app y se quita solo si un hub restaurado termina aplicándolo. El cobro dice «No se cobró: la cuenta ya estaba cerrada» y no cierra la mesa.
- **Al cerrar la caja:** renglón aparte «Movimientos no aplicados» (medio y monto, fuera de «Debería haber»); si hay alguno, se exige justificación (también en el hub: `missing_justification`). No se deja guardar el conteo ni cerrar mientras el equipo tenga movimientos de dinero del turno sin confirmar.
- **Al dueño:** alerta «Dinero no aplicado» en el panel, en rojo, con monto, mesa y quién.
- **Cocina:** una anulación, cancelación o envío no aplicado ya no imprime ni dibuja comandas de más.
- **Lo viejo no cambia:** los eventos de antes de la marca siguen contando igual, sin rellenar desde la tabla `conflicts`; los cierres y Z guardados se reimprimen idénticos. El Z impreso no lleva renglón nuevo (decisión del dueño).

Revisado por `revisor-codigo`, `auditor-dinero`, `revisor-ux` y `qa-pruebas` (historias al azar con tres cajas que se desconectan, reinicios del hub, la nube con PGlite, reenvío tras restaurar, un equipo que intenta poner la marca, base vieja migrada a 0002).

**Queda pendiente:**
- **Nube publicada** el 4-nov-2026 (versión `5eaff590`): responde, sirve el panel con la alerta nueva y rechaza sin sesión. **Falta el hub:** en el PC de caja, actualizarlo y recargar cada equipo (app 0.11). Una app vieja en caché sigue contando ese dinero: el hub le rechaza el cierre («la caja no coincide») hasta recargarla.
- **Borrar `unappliedEvents`** (respaldo de las alertas para eventos sin marca) cuando pasen 14 días desde la publicación del hub.
- Un hub restaurado de un respaldo vuelve a juzgar los eventos que no tenía: el veredicto puede cambiar; la nube guarda la primera copia y la otra queda en `divergent_events`.

**Cómo probarlo** (con el hub y la app nuevos):

1. En el PC de caja: `pnpm --filter @pos/app build && pnpm --filter @pos/hub start`. Abre la Mesa 5 desde un celular de mesero, agrega un producto y envíalo.
2. En ese celular pon **modo avión**. Agrega otro producto a la Mesa 5 y toca **Enviar** (queda pendiente: la barra dice que hay cambios por subir).
3. En la caja cobra la Mesa 5 completa y ciérrala.
4. Quita el modo avión del celular. En segundos debe salir arriba un **aviso rojo** «No se aplicó (lo hizo …)»: ese producto no se agregó a la Mesa 5 porque la cuenta ya estaba cerrada, con qué hacer y **Entendido**. En cocina no debe salir comanda nueva.
5. Cierra y abre la app del celular sin tocar Entendido: el aviso sigue. Toca **Entendido**: desaparece y no vuelve.
6. El caso con dinero (dos cajas que cobran la misma mesa casi a la vez) es difícil de provocar a mano: lo cubren las pruebas automáticas. Si pasa, al cerrar esa caja debe salir «Movimientos no aplicados» y pedir explicación, y en el panel la alerta «Dinero no aplicado».

### Logo del restaurante en la precuenta (2-nov-2026) ✅

Pedido del dueño: poder imprimir el logo en vez del nombre arriba de la precuenta.

- En **Caja y pagos → Impresora de precuentas → Qué sale arriba de la precuenta**: «Nombre del restaurante» (por defecto) o «Logo». Sin impresora de precuentas la sección se ve, apagada, porque solo aplica al papel.
- **Subir el logo**: PNG, JPG o WebP. El equipo lo pasa a blanco y negro al tamaño en que se imprime (hasta 384 × 240 puntos, cabe en 58 y en 80 mm) y muestra la vista previa exacta. Avisa si queda casi todo negro (fondo oscuro) o casi vacío (colores claros). «Quitar el logo» tiene Deshacer.
- Se imprime como imagen ESC/POS (`GS v 0`), centrada. Se guarda en la configuración del restaurante (`print_logo`, `pre_bill_header`; ver `docs/MODELO_DATOS.md`).

Revisado por `revisor-codigo`, `revisor-ux` y `qa-pruebas` (pruebas nuevas en core, printing, hub y app). Se corrigió:
- la nube publicada rechazaba la configuración de un PC de caja actualizado, aunque no usara logo: ahora los dos campos solo suben cuando dicen algo;
- la imagen podía mandar a la impresora más bytes de los anunciados;
- faltaban los estados «Preparando el logo…» y «Guardando…», un mensaje propio en español si la imagen no se lee, y el aviso de logo negro o vacío.

**Nube:** el Worker `faro-api` con esta versión quedó publicado el 2-nov-2026 (versión `84635e51`), así que ya acepta la configuración con logo. Una nube anterior la rechazaría: si se vuelve a una versión vieja del Worker, quitar el logo antes. Sin logo no pasa nada.

**Queda pendiente:**
- ~~Logos SVG: no se aceptan todavía (el navegador no siempre los convierte); se pide PNG o JPG~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- Volver a una versión anterior del PC de caja después de cambiar la configuración con esta: la versión vieja no reconoce los campos nuevos.
- Probar en una impresora real que la imagen sale centrada y nítida (hasta ahora, solo con la impresora de prueba y pruebas automáticas).
- La prueba «the announcement does not count as a data change» del motor de la app falla a veces por tiempos (1 de cada 3 o 4 corridas), sin relación con este cambio.

**Cómo probarlo:**

1. Arranca el hub con la versión nueva (la nube ya está publicada).
2. En **Caja y pagos**, elige una impresora de precuentas (puede ser la de prueba, `pnpm --filter @pos/hub test-printer`).
3. En «Qué sale arriba de la precuenta», toca **Subir el logo** y elige el logo en PNG o JPG. Debe verse la vista previa en blanco y negro y quedar elegido «Logo».
4. Abre una mesa con algo enviado y toca **Cuenta → Imprimir precuenta**. En la impresora de prueba debe salir `[logo 384×…]` arriba, en vez del nombre.
5. Toca **Quitar el logo**: el aviso trae **Deshacer** y la precuenta vuelve a salir con el nombre.

### El total de la precuenta ya no se parte (2-nov-2026) ✅

En letra grande caben 24 caracteres (80 mm) o 16 (58 mm). «Total con propina $90.357» no cabía, y el valor bajaba solo a la línea siguiente, como cortado.
- La línea se llama **«Con propina»**, como en la pantalla de la cuenta, y en 80 mm cabe con el valor.
- Si aun así no cabe (58 mm, o un valor enorme), la etiqueta va arriba en negrita y el valor entero debajo, grande y a la derecha. Igual con «A pagar».

**Cómo probarlo:** con una impresora de precuentas configurada, toca **Imprimir precuenta** en una mesa. En 80 mm debe salir «Con propina» y el valor en la misma línea grande; en 58 mm, «Con propina» en negrita y el valor grande debajo.

### La comanda solo lleva lo que usa la cocina (2-nov-2026) ✅

Decisión del dueño ([enmienda a ADR-015](DECISIONES.md#enmienda-del-2-nov-2026-la-comanda-solo-lleva-lo-que-usa-la-cocina)): la comanda la lee la cocina, no el mesero. Ya no se imprime:
- el **número de pedido** cuando el pedido tiene mesa (sin mesa se sigue imprimiendo, porque identifica al cliente);
- las **personas** de la mesa («3 pers.»);
- **para quién es cada plato** («P1», «P2»), que se sigue viendo en la pantalla del pedido.

La precuenta no cambia. Una comanda que ya estaba en la cola de impresión al actualizar puede salir una vez con «Pedido N».

Revisado por `revisor-codigo` y `qa-pruebas`: el número se decide por si el pedido tiene mesa, igual que el rótulo «Mesa N», no por el canal. Pruebas nuevas en printing (116) y en la cola del hub.

**Cómo probarlo:**

1. Con la impresora de prueba abierta (`pnpm --filter @pos/hub test-printer`) y configurada para Cocina, arranca el hub con la versión nueva.
2. En una mesa elige personas, asigna un plato a la persona 1 y envía. La comanda debe decir «Mesa N  #M» y debajo solo mesero y hora: sin «Pedido», sin «pers.» y sin «P1».
3. Abre un pedido **Para llevar**, agrega un plato y envíalo: la comanda sí dice «Pedido N».

### Etiquetas del cierre de caja que no se parten (2-nov-2026) ✅

En **Caja → Cerrar la caja → Los demás medios**, el campo ocupaba todo el ancho y las etiquetas se partían en pedazos («Llegó / por / Bre- / B»). Ahora el campo mide lo justo y la etiqueta queda en una línea en el computador y en una o dos en el celular.

**Cómo probarlo:** abre la caja, toca **Cerrar la caja** y baja a **Los demás medios**: «Cierre de Bold (total con propinas)», «Llegó por Bre-B» y «Llegó por Transferencia» deben leerse enteras a la izquierda de su campo.

### Al cerrar una mesa sin cambio, vuelve solo al salón (2-nov-2026) ✅

Pedido del dueño: tras cobrar, la pantalla «Pagado y cerrado» pedía un toque más para volver.

- **Sin cambio que entregar** (tarjeta, transferencia, efectivo exacto): vuelve de inmediato al salón con el aviso «Mesa N: pagada y cerrada».
- **Con cambio**: se queda en «Pagado y cerrado» con el cambio en grande y «Volver al salón», para que el cajero alcance a leerlo.

**Cómo probarlo:**

1. Con la caja abierta, abre una mesa, agrega un producto, envíalo y toca **Cuenta → Cobrar** con tarjeta. Debe volver al salón con el aviso «Mesa N: pagada y cerrada» y la mesa libre.
2. Repite cobrando en efectivo con un billete mayor al total. Debe quedarse en «Pagado y cerrado» mostrando «Cambio a entregar».

### Grupos de opciones más claros en el editor del producto (2-nov-2026) ✅

Pedido del dueño: en la Burrata Spritz, «Grupos de opciones que se piden» no era claro y salía «Sabor» dos veces. Son dos grupos distintos con el mismo nombre (el del Té Hatsu y el de la Soda Hatsu).

- La sección se llama **«Grupos de opciones de este producto»** y explica para qué sirve.
- Cada grupo es una tarjeta con su regla y sus opciones: «Sabor · Obligatorio: elige 1 · Rojo, Amarillo, Blanco». Con más de 6 opciones muestra 5 y «y N más». Un grupo archivado que el producto aún usa dice «Archivado».
- Quien no puede editar ve los grupos separados por «;», cada uno con sus opciones.

Revisado por `revisor-codigo` y `revisor-ux`: se corrigió la lista de solo lectura, que con un grupo borrado podía salir con comas sueltas. 4 pruebas de `groupOptionNames`.

**Nombres de los grupos:** el seed ahora los llama **«Sabor del té»** y **«Sabor de la soda»** (antes, los dos «Sabor»). En una base ya cargada se renombran en **Carta → Grupos de opciones**, o volviendo a correr `pnpm seed` con el hub cerrado.

**Cómo probarlo:**

1. Con la versión nueva (ver la tarea de arriba), entra como administrador y abre **Carta → Burrata Spritz**.
2. Baja hasta **Grupos de opciones de este producto**. Deben estar **Sabor del té** (Rojo, Amarillo, Blanco) y **Sabor de la soda** (Limon, Sandía), cada una con «Obligatorio: elige 1».

### «Cuenta» en el pedido solo cuando ya hay algo que cobrar (2-nov-2026) ✅

Pedido del dueño: mientras el mesero toma el pedido de una mesa y no ha enviado nada, «Cuenta» estorba al lado de «Enviar».

- **En mesa**, «Cuenta» aparece cuando al menos un producto salió a cocina o barra. Antes, «Enviar» ocupa todo el ancho.
- **Para llevar, domicilio y barra**: sigue apareciendo desde el primer producto, porque ahí se suele cobrar antes.
- **Excepciones en mesa**: también aparece si el restaurante no tiene estaciones (nada se envía nunca) o si el pedido ya tiene un pago.

Revisado por `revisor-codigo`, `qa-pruebas` y `revisor-ux`. Se corrigieron dos casos que dejaban la mesa sin forma de cobrar: sin estaciones y con un pago ya hecho. 25 pruebas de `showsCheck` (enviados, servidos, anulados, movidos, mesas unidas, cursos retenidos, pagos parciales).

**Queda pendiente:** ~~con cursos prendidos, una mesa con solo platos retenidos muestra «Enviar» apagado en la barra del celular~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).

**Cómo probarlo:**

1. Cierra el hub (**Ctrl+C**) y arráncalo con la versión nueva:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

2. En el celular abre una mesa libre y agrega dos productos. Toca **Pedido (2)**: abajo solo debe estar **Enviar 2**, a todo el ancho, sin «Cuenta».
3. Toca **Enviar 2** y vuelve a abrir la mesa. Ahora debe aparecer **Cuenta**.
4. Desde el salón abre un pedido **Para llevar** y agrega un producto: **Cuenta** debe estar desde el primero.

### 1.4 — Comandas impresas y pantalla de cocina ✅

Decisiones del dueño del 25-oct-2026 ([ADR-015](DECISIONES.md#adr-015--comandas-impresas-por-estación-pantalla-de-cocina-opcional-y-entrega-por-el-mesero)). En La Spritzzería la cocina no tiene pantalla: trabaja con la comanda en papel. Las impresoras son **Jaltech POS 80** de red (cable al router).

**Cómo llega cada pedido:**
- **Cada estación decide** en **Cocina e impresoras**: impresora, pantalla o las dos. Si una no tiene ninguna, la pantalla lo advierte.
- **Comanda impresa:**
  - lleva estación, mesa o canal, número de comanda del día, pedido, mesero, hora y personas;
  - los productos van por curso, con las opciones resaltadas y las notas en negro;
  - avisa los cursos que siguen en espera;
  - también hay comanda de reimpresión, de anulación y de cambio.
- **Si la impresora no responde:**
  - se reintenta sola (espera creciente hasta 30 s, sin rendirse);
  - a los 3 fallos la comanda sale por la **impresora de respaldo**, si tiene;
  - todos los equipos ven arriba en rojo «Cocina no imprime»;
  - en «Pedidos en cocina» se ve por qué y lo que espera, y la caja puede descartar una comanda atascada.
- **Si se va la luz justo después de enviar**, la comanda igual sale al volver: se guarda con el pedido, en la misma transacción.
- **Tildes y eñes**: cada impresora tiene su tabla de caracteres (Latina, Windows o sin tildes). La página de prueba muestra cuál sirve.

**Quién marca qué:**
- **Sin pantalla en cocina**, el mesero toca **Entregar** al llevar el plato, o **Todo entregado**. Se puede deshacer unos segundos.
- **Pedidos en cocina** (nueva sección):
  - lo enviado que falta entregar, por estación;
  - el tiempo desde el envío y su color: sin color a tiempo (solo borde), ámbar desde 10 minutos, rojo desde 20 (se cambian); el verde queda para «Listo para llevar»;
  - quien puede marcar toca **Listo** si cocina avisa, y el mesero de la mesa recibe un aviso en su celular;
  - **Reimprimir** una comanda.
- **Pantalla de cocina (opcional)**:
  - el administrador entra con su usuario en una tablet, va a **Cocina e impresoras** y la **convierte**;
  - desde ahí muestra solo las comandas de sus estaciones, con sonido, y el cocinero solo toca **Listo**;
  - lo marcado por error se recupera;
  - se quita retirándola en **Personal y roles, Equipos**.
- **Salón**: dos estados nuevos de mesa, **Listo para llevar** (verde) y **Servida** (gris).

**Por dentro:**
- `packages/printing` (nuevo): la comanda en líneas del ancho de la impresora (48 caracteres en 80 mm) y en bytes ESC/POS.
  - Un nombre de producto nunca puede mandarle órdenes a la impresora: se quitan los bytes de control.
- **Migración 6** (hoy parte de la migración 1):
  - tablas `printers` y `print_jobs` (la cola, que no se borra);
  - columnas `devices.station_ids`, `users.screen` y `roles.hidden`.
- **Hub**:
  - numera las comandas por día operativo (`assignments.ticket_numbers`);
  - arma los trabajos dentro de la transacción del evento (`onSave`), y si falla el evento igual se acepta;
  - avisa el estado de las impresoras por WebSocket (`printers`).
- **La pantalla de cocina** marca a nombre de un usuario técnico propio. Solo puede marcar listo y agotados, no sale en Personal y no entra con PIN ni contraseña.
- **Impresora de prueba**: `pnpm --filter @pos/hub test-printer` muestra en la ventana cada comanda, para probar sin papel.

Revisado por `revisor-codigo`, `qa-pruebas` y `revisor-ux`. Se corrigieron, entre otros:
- **Hub**:
  - una impresora caída con respaldo nunca volvía: ahora se vuelve a probar al vencer su espera y, si responde, imprime lo suyo;
  - la dirección de una impresora servía para tantear la red: ahora solo IP privadas y puertos 9100 a 9109;
  - el PC de la caja no se puede convertir en pantalla;
  - una comanda que no se arma ya no se pierde en silencio: todos los equipos ven la alerta 15 minutos, y lo armado a medias se deshace;
  - una estación archivada ya no impide guardar una impresora o una pantalla;
  - una impresora archivada sin respaldo hacía girar la cola cuatro veces por segundo;
  - la página de prueba ya no sale por otra impresora y se descarta sola a los 5 minutos;
  - el orden de la cola no depende del reloj del PC;
  - descartar deja también el equipo;
  - con solo el temporizador, la comanda de una impresora caída nunca llegaba al respaldo;
  - la caja no veía por qué no salía lo de una impresora archivada;
  - anular o cambiar un plato que se pasó a otra mesa no le llegaba a la cocina;
  - un envío que no imprimía nada gastaba un número de comanda (la cocina veía #1 y #3);
  - una IP con ceros a la izquierda («010.0.0.1») salía fuera de la red del local;
  - un registro de la cola no se puede reemplazar.
- **Pantalla**:
  - la pantalla de cocina no mostraba las impresoras caídas;
  - su letra era pequeña para verse de lejos;
  - el sonido podía no sonar en una tablet hasta tocarla: ahora lo dice;
  - la tablet se apagaba sola;
  - su reloj adelantado pintaba todo de ámbar: los tiempos se miden con la hora del hub;
  - mostraba todas las estaciones mientras no sabía las suyas;
  - en el celular, «Entregar» queda a un toque en la barra de abajo;
  - el mesero ya no ve «Listo» (es de la cocina o la caja);
  - el aviso de listo no se repite al cambiar de mesero;
  - USB ya no se puede elegir;
  - textos técnicos (IP, tabla de caracteres, ámbar y rojo) en palabras del restaurante;
  - «A tiempo» va sin color, solo con borde (decisión del dueño): en cocina el verde es solo «Listo para llevar»;
  - un equipo que vuelve a entrar en un hub reinstalado se quedaba con la carta del hub anterior.

**Pruebas:**
- **Hub:** 1.111.
  - Comandas: numeración por día y sin saltos, lo ya enviado por otro equipo, envíos tardíos, los cuatro tipos de comanda, dos restaurantes en la misma base.
  - Cola: reintentos, respaldo y vuelta de la principal, archivadas, reinicio con trabajos pendientes, una impresora caída no frena la sincronización.
  - Las 8 rutas con su matriz de permisos y datos inválidos.
  - Pantalla de cocina: sus permisos, el rol oculto y retirarla.
  - TCP real contra una impresora de prueba.
- **App:** 630. Lo que está en cocina, la demora, los estados de mesa, convertir en pantalla, que no se cierre por inactividad y el aviso de impresoras.
- **Impresión:** 49, con propiedades al azar: ninguna línea pasa del ancho y ningún texto produce un byte de control.
- **Base:** 353 (más la `it.fails` de la 1.3b), con la migración 6 sobre una base real de la versión 5.
- **Núcleo:** 345.
- **Sincronización:** 170.

**Queda pendiente:**
- **Impresoras USB**: la de la caja es para recibos y cajón (1.6 y 1.7). La impresión por USB llega con el instalador de Windows (1.13).
- ~~**El timbre de la impresora** (algunas Jaltech de cocina traen zumbador): no se usa todavía~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- **Agrupar productos iguales** y la pantalla de expedidor: Fase 3 (KDS completo).
- ~~**Tiempo por mesa** en el plano con los colores de cocina: en una tarea siguiente~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~**Volver a usar una pantalla** sin retirarla («Dejar de ser pantalla» desde la propia tablet con la contraseña del administrador): hoy se retira desde la caja y la tablet entra de nuevo~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~**Agotados desde la pantalla de cocina**: el permiso existe; falta el botón~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- **«Todo entregado» entrega también lo que cocina no marcó listo**, a propósito: en el piloto nadie marca listo.
- ~~**Volver a cocina algo entregado** pasados los 5 s del Deshacer~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~**El aviso de listo** no lleva al pedido; falta un contador «Listos para llevar» en el salón del celular~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~**Indicador permanente de impresoras** (también cuando están bien): hoy solo se ve cuando una falla~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~**Rendimiento**: «Pedidos en cocina» y el aviso de listo releen los eventos del equipo por separado~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).

**Cómo probarlo:**

Antes, con las impresoras:

1. Conecta cada Jaltech con su cable de red al router del local y préndela.
2. Saca su hoja de configuración: apágala, mantén presionado el botón de avance de papel (FEED) y préndela sin soltarlo; suéltalo cuando empiece a imprimir. Debes ver una hoja con una línea **IP Address**, por ejemplo `192.168.1.87`. Anótala.
3. En el PC de la caja, abre **Configuración → Red e Internet → Propiedades** y mira la **Dirección IPv4**, por ejemplo `192.168.1.20`. Los tres primeros números deben coincidir con los de la impresora (`192.168.1`). Si no coinciden (por ejemplo, la impresora dice `192.168.123.100`), hay que cambiar la IP de la impresora con el programa de Jaltech: avísame y te doy esos pasos aparte.

En el hub:

4. Cierra el hub si está abierto (**Ctrl+C**) y arráncalo con la versión nueva:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

   Debes ver «Database at version 1.» (o «Database updated to version 1.» si la base es nueva).
5. En el PC de la caja entra como administrador. En la barra lateral toca **Cocina e impresoras**. Debes ver Cocina y Barra con «No le llega nada».
6. Toca **Agregar impresora**. Escribe «Cocina», toca la estación **Cocina**, deja «Cable de red», escribe la IP del paso 2, deja el puerto 9100 y 80 mm, y toca **Guardar**. Debe salir en la lista con «Lista».
7. Toca **Prueba**. La impresora de la cocina debe sacar una hoja «PRUEBA DE IMPRESIÓN»: la regla de números debe ocupar una sola línea y las tildes y eñes deben verse bien. Si salen símbolos raros, toca **Editar**, elige **Windows (1252)**, guarda y prueba otra vez.
8. Repite los pasos 6 y 7 con la de barra («Barra», estación **Barra**). En **Si no responde, imprimir en** puedes elegir la otra como respaldo.
9. En el celular de un mesero abre una mesa, agrega un plato y una bebida y toca **Enviar**. En la cocina debe salir la comanda del plato y en la barra la de la bebida, con la mesa y el número de comanda.
10. En la caja toca **Pedidos en cocina**. Deben estar las dos comandas, blancas con borde (a tiempo) y con su tiempo.
11. En el celular abre la misma mesa. Al lado de cada producto debe haber **Entregar**. Toca **Todo entregado**. En la caja, las comandas deben desaparecer de «Pedidos en cocina» y la mesa debe quedar **Servida** en el salón.
12. Desconecta el cable de red de la impresora de barra y envía otra bebida. En unos segundos, arriba debe salir en rojo «Barra no imprime». Vuelve a conectar el cable: la comanda debe salir sola y la alerta debe desaparecer.

Opcional, la pantalla de cocina:

13. En una tablet, entra con el usuario del administrador, ve a **Cocina e impresoras**, elige **Cocina** en «Usar este equipo como pantalla de cocina» y toca **Convertir este equipo → Convertir**. Debe quedar la pantalla con las comandas de cocina. Toca **Listo** en una: en el celular del mesero debe salir «Mesa N: listo para llevar».
14. Para quitarla: en la caja, **Personal y roles → Equipos**, toca **Retirar** en «Pantalla cocina».

### 1.5 — Mover, cambiar y unir mesas, anular y cancelar ✅

Decisiones del dueño del 25-oct-2026 ([ADR-011](DECISIONES.md#adr-011--reglas-de-operación-acordadas-para-el-piloto)).

**Lo nuevo en el pedido** (botón **Mesa y pedido**, arriba del pedido):
- **Cambiar de mesa**: todo el pedido pasa a una mesa libre. Si la cocina ya tiene algo, recibe «CAMBIO DE MESA» con la mesa nueva y la anterior.
- **Unir mesas** para un grupo grande: se eligen mesas libres y quedan ocupadas con el mismo pedido. Se ve «Mesa 5 + 6». En el plano, las mesas del grupo llevan un halo de su color y una franja las une (si la franja cruzaría otra mesa, quedan solo los halos). La principal lleva el tiempo y el total, y la otra dice «con la 5»; si está en otra zona, «con la 5 (Terraza)». Se sueltan en el mismo panel.
- **Mover productos** a otra mesa: uno, varios o «Todo de P1». Si la mesa tiene pedido se suman a ese; si está libre, se abre uno. Pide conexión. Lo que ya estaba en cocina sale como «CAMBIO DE MESA».
- **Cancelar el pedido**: con motivo; sin el permiso, con el PIN de quien autoriza. La cocina recibe «ANULAR» de lo que tenía y la mesa queda libre.

**Lo nuevo en un plato ya enviado** (tocar la línea):
- **Anular**: cuántas unidades, el motivo (lista o «Otro») y si la cocina ya lo hizo (merma). El mesero, sin el permiso, pide el **PIN del cajero o del administrador** en su celular. La cocina recibe «ANULAR».
- **Cambiar la nota**: la cocina recibe una comanda «CAMBIO».

**Por dentro:**
- Eventos nuevos `TablesMerged` y `TablesSeparated` en el pedido (un grupo ocupa varias mesas).
- El hub no deja abrir, cambiarse ni unir una mesa que otro pedido ocupa, contando también las mesas unidas.
- El motor arma eventos con motivo, con el pedido relacionado (al mover) y con el comprobante del supervisor: la huella del evento se firma en el hub con su PIN (ADR-008).
- Comandas nuevas: «CAMBIO DE MESA» y la anulación de un pedido cancelado.
- La lista de pedidos del equipo y «Pedidos en cocina» siguen a los productos que pasan de un pedido a otro.
- «Todo entregado» y «Entregar» cuentan unidades.

Revisado por `revisor-codigo`, `qa-pruebas` y `revisor-ux`. Se corrigieron:
- **App:**
  - mover productos los quitaba del origen pero no aparecían en el destino (la lista de pedidos agrupaba solo por el pedido principal del evento);
  - «Pedidos en cocina» perdía los platos que pasaban a otra mesa;
  - anular proponía todas las unidades: ahora una;
  - el PIN del cajero frenaba la toma de pedido mientras se comprobaba: ahora va aparte, con el mismo teclado de entrar (al cuarto dígito se envía, con la espera tras intentos);
  - la nota cambiada de un plato enviado se perdía al cerrar: ahora sale como «CAMBIO»; uno ya entregado no la cambia;
  - avisos falsos sin conexión;
  - cambiar de mesa y unir sin conexión podían perder lo tomado después: ahora piden conexión;
  - «Cancelar el pedido» era ambiguo: ahora está aparte, como zona de peligro, con «Volver» y «Sí, cancelarlo», y no se ofrece si hay pagos;
  - unir mesas se puede antes del primer producto;
  - soltar una mesa unida no se podía deshacer en el panel.
- **Hub:**
  - un pedido que quedó vacío al pasar todo a otra mesa seguía ocupando la suya;
  - reimprimir una comanda cuyos platos se movieron no imprimía nada;
  - reabrir una cuenta cuya mesa ya tenía otro pedido, o agregar a un pedido vaciado cuya mesa tomó otro, dejaba dos pedidos en la mesa: ahora el hub revisa cualquier evento que vuelva a ocupar una mesa.
- **Salón:** cada mesa unida mostraba el mismo total y parecían dos cuentas; la franja quedaba tapada entre mesas pegadas.
- **Hub y app:** quitar un producto que aún no se enviaba soltaba la mesa; ahora solo la sueltan pasar todo a otra mesa o anularlo todo.
- **Hub:** un aviso de dos pedidos en la mesa tapaba el de precio distinto; ahora van juntos.

**Pruebas:** 241 nuevas (núcleo 80, sincronización 43, impresión 4, hub 53, app 61), todas pasan.

**Queda pendiente:**
- ~~**Juntar dos cuentas en una**~~: hecho el 10-nov-2026 (sección «Juntar dos mesas con pedido en una cuenta»).
- ~~**Mover solo una unidad** de una línea de varias: hoy se mueve la línea entera~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~Un pedido que queda vacío al mover todo sigue abierto sin productos (la mesa se ve libre)~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~Mesas unidas de zonas distintas no llevan franja en el plano: solo el halo y «con la 5 (Terraza)»~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- El plano con mesas unidas no tiene prueba automática (necesita el ancho real de la pantalla): queda para Playwright (1.14).
- ~~El hub no revisa que la mesa exista al abrir o cambiarse (solo que esté libre)~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- Un celular con una versión vieja de la app no conoce `TablesMerged`: hay que actualizar todos los equipos a la vez.

**Cómo probarlo:**

1. Cierra el hub (**Ctrl+C**) y arráncalo con la versión nueva:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

2. En el celular, entra con el PIN de un mesero, abre la mesa 3, agrega 2 Aperol y toca **Enviar 2**.
3. Abre otra vez la mesa 3 y el pedido, y toca la línea de Aperol. Debe decir que ya salió a cocina, con **Anular**. Tócalo: elige 1, el motivo «El cliente cambió», y en **PIN de quien autoriza** escribe el PIN del supervisor (desde la 1.15 el administrador no tiene PIN). Toca **Anular 1**. Debe quedar 1 Aperol; en la barra sale una comanda «ANULAR».
4. Toca **Mesa y pedido → Unir mesas**, elige la 4 y toca **Guardar**. El título debe decir «Mesa 3 + 4». En el salón, la 3 y la 4 tienen un halo naranja y una franja las une; la 3 tiene el total y la 4 dice «con la 3».
5. **Mesa y pedido → Cambiar de mesa**, elige la 10 y toca **Pasar a la mesa 10**. El título dice «Mesa 10 + 4»; la 3 queda libre y la barra recibe «CAMBIO DE MESA».
6. Agrega y envía otro producto, y luego **Mesa y pedido → Mover productos**: elígelo, elige la mesa 8 y toca **Mover 1 a la mesa 8**. La mesa 8 debe mostrarlo.
7. Abre la mesa 8, **Mesa y pedido → Cancelar el pedido**, elige un motivo, escribe el PIN del supervisor y toca **Cancelar el pedido**. La mesa 8 queda libre.
8. Toca un plato enviado, cambia su nota y toca **Enviar el cambio a cocina**: sale una comanda «CAMBIO».

### Código en inglés (26-oct-2026) ✅

Decisión del dueño ([ADR-010](DECISIONES.md#adr-010--idioma-código-y-commits-en-inglés-interfaz-y-documentación-en-español)). Una reescritura **sin cambiar la lógica**: mismo comportamiento y mismas pruebas (core 798, printing 113, db 398 + 1 falla esperada, sync 431, hub 1496, app 976, cloud 296).

**Qué cambió:**
- **Todo el código en inglés**, con un nombre por término según [GLOSARIO.md](GLOSARIO.md): identificadores, archivos y carpetas (`apps/nube` → `apps/cloud`, `src/sala` → `src/floor`, `src/bocetos` → `src/mockups`…), paquetes (`@pos/cloud`), comentarios y títulos de las pruebas.
- **Valores de código:** tipos de evento (`ItemAnulado` → `ItemVoided`), estados, canales, permisos, códigos de error, rutas de la API (`/api/caja/precuenta` → `/api/register/pre-bill`, `/v1/salud` → `/v1/health`), rutas de la app (`/pedido?mesa=` → `/order?table=`) y claves de IndexedDB y localStorage.
- **Traducciones literales corregidas** (segunda pasada, sin cambiar lógica): el curso «entrada» es `starter` (también en el `CHECK` de `order_items.course` de la migración 1); los movimientos de caja son `cash_in`/`cash_out`/`tip_payout` (contadores `cashIn`/`cashOut`); los tipos de comanda son `new`, `reprint`, `modification`, `void`, `note` y `move`; los ajustes por redondeo sumados de un pedido o un informe son `roundingAdjustments`; el campo del `ping`/`pong` es `stamp`; y nombres sueltos de las pruebas (prefijos de carpetas temporales, `version_app: 'test'`, casos de `limits.test.ts`) quedaron en inglés.
- **Tokens de color** de `apps/pos/src/styles.css` y las clases de Tailwind que los usan, también en inglés, sin cambiar ningún color ni tamaño: `--fondo` → `--background`, `--superficie` → `--surface`, `--texto-suave` → `--muted`, `--borde` → `--border`, `--linea` → `--divider`, `--lateral` → `--sidebar`, los tonos `accion`/`libre`/`proceso`/`alerta`/`neutro` → `action`/`free`/`progress`/`alert`/`neutral` con `-strong`/`-soft`/`-text` (`bg-alert-soft`, `text-action-text`), `font-heading`, `shadow-float`, la clase del modo oscuro `.oscuro` → `.dark`, el atributo `data-marca` → `data-brand`, la carpeta `public/marca` → `public/brand` y las clases `.logo-marca`, `.firma-marca`, `.aviso-tiempo` y `.cifras` → `.brand-logo`, `.brand-signature`, `.notice-timer` y `.figures`.
- **Bases de datos nuevas:**
  - SQLite: las 8 migraciones se cambiaron por **una sola migración 1** con el mismo esquema final, en inglés y con tablas en plural (`orders`, `order_items`, `dining_tables`, `print_jobs`…). Se comprobó objeto por objeto (35 tablas, 38 disparadores) que el esquema es el mismo.
  - Neon: se borró el esquema en español (vacío) y se aplicó la migración 1 nueva con su huella. El rol `faro_api` es miembro de `faro_data`, sin `BYPASSRLS`. La seguridad por fila se comprobó como `faro_api`: cada restaurante ve solo lo suyo y no puede escribir en otro (prueba revertida, la base quedó vacía).
  - El Worker `faro-api` se volvió a publicar con el mismo Hyperdrive y el mismo secreto `TOKEN_ADMIN`: `/v1/health` responde 200 y las rutas de hub y de administración dan 401.
- **Comandos renombrados:** `pnpm reset-admin`, `pnpm --filter @pos/hub test-printer`, `pnpm seed --no-staff`, `pnpm --filter @pos/cloud migrate`, `CLOUD_URL=… pnpm --filter @pos/cloud admin restaurant | code | revoke`, `pnpm --filter @pos/cloud run deploy`. La carpeta de datos del hub es `apps/hub/data` y las variables `DATA_DIR`, `APP_DIR`, `DIE_AT`, `CLOUD_URL`.

**Se quedan en español a propósito:** todo lo que ve o imprime el restaurante; la carta del piloto (`docs/datos/carta-la-spritzzeria.yaml`) y sus claves, porque es un formato exportado; y los mensajes que la API muestra en pantalla. Desde el 2-nov-2026 la salida del hub y de los scripts (`pnpm seed`, `reset-admin`, `admin`, `migrate`, la impresora de prueba), los logs y los archivos con PIN (`admin-pin.txt`, `pins-….txt`, `reset-….txt`) también van en inglés.

**Cómo probarlo a mano** (la base del hub se crea de nuevo, porque la vieja está en la versión 8 y en español):
1. Cierra el hub si está abierto (en la ventana donde corre, `Ctrl+C`).
2. En la carpeta del proyecto, en una terminal: `nvm use 24`.
3. Borra la carpeta de datos vieja: en Finder, entra a `restaurant-pos/apps/hub/` y manda a la papelera la carpeta **`datos`** (si ya existe una carpeta **`data`** de una prueba anterior, mándala también).
4. Corre `pnpm seed`. Debes ver una tabla con `products  98 new` y `dining_tables  25 new`, y al final los usuarios y PIN de ejemplo. Quedan también en `apps/hub/data/pins-….txt`.
5. Corre `pnpm --filter @pos/app build && pnpm --filter @pos/hub start`. Debes ver «Database at version 1.» y las direcciones para abrir desde el celular.
6. Abre `http://localhost:4000` en el navegador. Si el navegador ya había abierto Faro antes, borra los datos del sitio (en Chrome: candado de la barra de direcciones → «Configuración del sitio» → «Borrar datos») y recarga. Debes ver «Escribe tu PIN».
7. Escribe el PIN de «Mesero 1» del archivo de PIN. Debes ver el salón con 25 mesas libres y arriba «Solo red local».
8. Toca la mesa 5, agrega un producto y envíalo. Debes ver la mesa «En preparación» en el plano. Todos los textos siguen en español.

**Pendiente (no cambia lógica, se hace aparte):**
- Las e2e «the home screen links to /diagnostics» y «app start (sign in): everything is at least 48×48» ya fallaban antes de la reescritura: buscan un enlace «Diagnóstico del equipo» y un encabezado «Escribe tu PIN» que la pantalla de entrar no tiene.
- El historial de esta tarea se limpió antes del push: tres archivos de la carpeta vieja `apps/hub/datos` (la llave de los PIN, `hub-instancia` y `diagnosticos.jsonl`) se habían guardado por error y ya no están en ningún commit.
- Los celulares y tablets que ya abrieron Faro guardan una base local con los nombres viejos: hay que borrar los datos del sitio en cada uno (paso 6) antes de usarlos de nuevo.

### 1.11c-1 — Panel del dueño: entrar, tablero y reportes ✅

Decisiones del dueño del 29-oct-2026 ([ADR-017](DECISIONES.md#adr-017--panel-del-dueño-en-la-nube-en-vivo-y-con-acciones-a-distancia) y [enmienda de ADR-013](DECISIONES.md#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña)). El contrato entre el hub, la nube y el panel está en [PANEL.md](PANEL.md):
- se entra con los mismos usuarios del local;
- se usa primero en el celular;
- la dirección es la del Worker mientras dure el piloto.

**Lo nuevo:**
- **Permiso «Entrar desde fuera del local»** (`remote_access`):
  - el rol Administrador lo trae;
  - en un hub existente se le da una sola vez y, si el administrador lo quita, no vuelve;
  - el administrador se lo puede dar a otro rol (gerente, contador).
- **El hub sube instantáneas** de la carta, la configuración, el personal, los roles y quién puede entrar desde fuera, cada vez que cambian (ver [SYNC.md](SYNC.md#hub--nube-adr-016)). De las contraseñas sube solo la huella scrypt, y solo de quien tiene el permiso. Los PIN nunca salen del hub.
- **Latido** cada 30 s, con lo que tiene el hub.
- **La nube** (migración 2):
  - calcula los reportes con el **mismo código** del hub: con las mismas historias da exactamente los mismos números;
  - el tablero compara con el mismo día de la semana pasada **a esta misma hora**, cortado por el orden de los cambios y no por el reloj del PC;
  - entrada con cookie segura y límite de intentos (cada intento se cobra antes de comprobar la contraseña);
  - la sesión se cierra apenas a la persona le quitan el permiso, cambia la contraseña o la archivan;
  - revocar el último PC de una sede cierra el panel de esa sede.
- **El panel** (`apps/pos`, entrada `panel.html`, servido desde el mismo Worker):
  - **Entrar:** restaurante (por su nombre), usuario y contraseña.
  - **Hoy:** ventas, ticket promedio, comensales, propinas y medios de pago, comparados con la semana pasada a esta hora. Se actualiza cada 15 s y dice «Sin noticias del restaurante desde las…» si el local lleva más de 2 minutos callado.
  - **Reportes:** la misma pantalla de la caja, sin reimprimir el cierre Z, con su CSV. Máximo **14 días**: «Este mes» y «Mes pasado» se ven deshabilitados hasta la 1.11c-3.
  - Lleva la marca del restaurante.

**Revisiones:**
- **Código:**
  - el límite de intentos se podía saltar con entradas en paralelo;
  - la API podía leer la huella de las credenciales de los PC;
  - un error con un tipo de instantánea frenaba a los demás;
  - un PC revocado dejaba a su gente con acceso.
- **Dinero:**
  - una configuración ilegible caía a la de defecto sin avisar; ahora la nube la rechaza;
  - el corte de «la semana pasada» dependía del reloj del PC;
  - el cambio de hora en zonas con horario de verano;
  - las secuencias repetidas en una sede.
- **Pantallas:**
  - un local sin noticias se veía igual que uno al día;
  - el restaurante se pedía como nombre técnico;
  - la comparación no decía «a esta hora»;
  - textos con jerga.
- **Pruebas** (163 nuevas, entre ellas hub y nube de punta a punta):
  - el año 0000 daba error 500;
  - una subida en el mismo instante de la revocación podía revivir accesos;
  - un Wi-Fi con portal cautivo colgaba el panel.

Todo está corregido y `pnpm check` pasa.

**Medido:**
- un reporte de 31 días con 1.500 eventos por día tarda ~1,1 s, pero carga ~35 MB, demasiado cerca de los 128 MB de un Worker; por eso el máximo es 14 días;
- verificar una contraseña en el Worker toma ~31 ms en workerd local; en la nube publicada, un intento de entrar usó 94 ms de CPU y ~1,3 s en total, casi todo esperando a la base en São Paulo.

**Publicada el 2-nov-2026:**
- la migración 2 se aplicó en Neon (la base quedó en las migraciones 1 y 2, La Spritzzería con `la-spritzzeria`, la API sin acceso a las credenciales de los PC de caja) y se borró la rama temporal;
- el Worker `faro-api` sirve el panel en `https://faro-api.johanyepes.workers.dev/r/la-spritzzeria`;
- revisado en vivo: la pantalla de entrar se ve en el celular, `/v1/panel/me` sin sesión da 401, un `POST` sin `Origin` da 403, una contraseña errada da 401 y al tercer fallo seguido pide esperar (429).

**Queda pendiente:**
- **Plan de Cloudflare:** entrar usa ~94 ms de CPU, más de los 10 ms del plan gratuito. Resuelto: el dueño confirmó el 2-nov-2026 que la cuenta está en Workers Paid.
- **Salón, cocina, caja, alertas y aviso al instante:** hechos en la 1.11c-2.
- **Períodos de más de 14 días y fotos de los productos:** 1.11c-3.
- **Pruebas de los hooks del panel:** `@pos/app` no tiene entorno DOM, así que se prueban por partes (cliente, sondeo, render) y no montados. Se verá con Playwright en la 1.14.
- ~~**Contacto de Faro** en la pantalla Copia en la nube~~. Hecho en el cierre de la Fase 1 (sección «Pantallas: cierre de pendientes de la Fase 1»).

**Cómo probarlo a mano** (con el PC de caja conectado a la nube):
1. En la caja, entra como administrador. En **Personal y roles**, abre el rol **Administrador**: debe tener marcado «Entrar desde fuera del local».
2. En tu celular, con datos móviles (no el Wi-Fi del local), abre `https://faro-api.johanyepes.workers.dev/r/la-spritzzeria`. Debes ver «Entrar» con el restaurante ya escrito.
3. Escribe tu usuario y la contraseña de la caja y toca **Entrar**. Debes ver **Hoy**, con las ventas del día y «frente al jueves pasado a esta hora» (o el día que corresponda).
4. En la caja, cobra y cierra una mesa. En menos de 20 s, las ventas de **Hoy** deben subir en el celular.
5. Toca **Reportes** → **Ayer**. Deben salir los mismos números que en los reportes de la caja para ayer.
6. Apaga el PC de caja (o desconecta su internet). A los 2 minutos, **Hoy** debe decir «Sin noticias del restaurante desde las…».
7. En la caja, quítale el permiso a un rol de prueba con alguien que haya entrado al panel. En menos de un minuto, en su celular debe salir «Tu sesión se cerró».

### 1.11 — Subida del PC de caja a la nube ✅

Decisiones del dueño del 29-oct-2026:
- la tarea se partió: la subida va aquí y la carta, la configuración y el personal bajando de la nube quedan para la **1.11b**;
- el PC de caja se conecta a la nube desde una **pantalla en la caja**, no por terminal;
- el estado de la subida se ve **siempre en la barra de la caja**.

**Lo nuevo:**
- **El PC de caja sube cada cambio a la nube apenas lo guarda.**
  - Sube en orden y sin duplicar, en lotes, desde lo último que la nube confirmó. No hay otra cola: lo pendiente es todo lo que el hub guardó después de eso.
  - El salón nunca espera a internet.
  - Sin internet reintenta solo: a los 1, 2, 5, 10, 20 y 30 segundos, y luego cada 30. Mientras espera, los pedidos nuevos no golpean la puerta de la nube.
  - Al día y sin movimiento, pregunta a la nube cada minuto: si se cae internet con la caja quieta, la barra deja de decir «Nube al día».
- **Conectar el PC de caja**: en la caja, **Administración → Copia en la nube** (solo el administrador). Se escribe una vez el código de un solo uso que da Faro.
  - Un código de otro restaurante se rechaza sin gastarlo.
  - Si la respuesta se pierde, el mismo código sirve otra vez.
  - Un PC revocado se conecta con un código nuevo y vuelve a subir todo sin duplicar.
  - La credencial queda en `cloud-link.json`, en la carpeta de datos. Nunca llega a las pantallas ni a los registros.
- **En la barra de la caja** (quien cobra o administra; los meseros ven «En línea» o «Solo red local»):
  - «Nube al día»;
  - «Subiendo 40 cambios»;
  - «12 cambios por subir · sin internet», en gris: el salón sigue normal;
  - «La nube no acepta esta caja · avisa al administrador» y «3 cambios sin subir · avisa a Faro», en rojo.
  
  En el celular se acorta («Al día», «12 por subir») para caber en una fila. El administrador la toca y llega a la pantalla Copia en la nube.
- **Al cerrar la caja**, la confirmación dice cuántos cambios faltan y qué pasa con ellos. El cierre se hace igual.
- **Atascado (`stuck`)**: si la nube no puede guardar un cambio (o dice tener más que el hub), la subida se detiene ahí. Todo sigue guardado en el PC y se reintenta cada 5 minutos.
- **La nube** (`apps/cloud`):
  - el registro exige el restaurante del hub;
  - «hasta dónde está todo» cuenta también lo que un PC re-registrado reenvía y ya estaba guardado, así no se queda en cero.

Revisado por `revisor-codigo`, `qa-pruebas` y `revisor-ux`. Se corrigió:
- un error de la base durante la subida podía tumbar el hub;
- al cerrar el hub con la nube colgada, tardaba 15 s;
- la hora de «Última subida» cambiaba sin que subiera nada;
- tras conectar, la pantalla podía seguir pidiendo el código;
- si fallaba el disco al guardar la credencial, el hub subía con una que perdería al reiniciar;
- un error del disco o de la base se mostraba como «sin internet»;
- una credencial vacía contaba como conexión;
- un 4xx de la nube se mostraba como «sin internet» (ahora es «atascado»);
- tras un 413, el lote quedaba pequeño para siempre;
- con el PC al día y sin movimiento, la caída de internet no se veía;
- un archivo de conexión dañado no quedaba en el registro;
- `CLOUD_URL` sin `https` se aceptaba;
- el aviso de cierre prometía que todo subía solo aunque la caja estuviera revocada o atascada;
- sin internet se veía en rojo, como una alarma;
- «En línea» y «Nube al día» aparecían a la vez, y la barra no cabía en una fila en el celular;
- la pantalla Copia en la nube no tenía cómo reintentar si no leía el estado, y el foco se perdía tras conectar.

**Pruebas:** hub 1749 (253 de la subida), app 1037, sync 447 y nube 318. Hay pruebas del hub real contra la API real de la nube sobre Postgres embebido:
- 1250 eventos;
- cortes y respuestas perdidas;
- lotes entregados dos veces;
- reinicio y revocación a mitad de subida;
- el proceso del hub con `SIGKILL` y `SIGTERM`.

`pnpm check` pasa. Revisado en el navegador en escritorio y celular.

**Publicada el 29-oct-2026:** el Worker `faro-api` quedó con el registro nuevo (versión `102afa3e`), sin cambios en la base. `/v1/health` responde 200; un registro sin el restaurante da 400 y uno con un código inventado da 403 «el código no existe». La sección se llama **Copia en la nube**, decisión del dueño.

**Bases al día (29-oct-2026):** Neon tiene la migración 1 con la misma huella que el código, y no hay migraciones nuevas. La Spritzzería ya está creada en la nube con el mismo id del hub; aún sin PC de caja ni eventos. La base del hub ya tiene la migración 1, y el seed se volvió a correr sin cambios: lo editado a mano en impuestos y datáfonos se respetó. Por eso el paso 1 de abajo debe decir «was already in the cloud».

**Queda pendiente:**
- **Contacto de Faro** (WhatsApp o teléfono) en la pantalla Copia en la nube, para pedir el código y para «avisa a Faro» **(validar con el dueño)**.
- **Dirección de la nube:** por defecto es `faro-api.johanyepes.workers.dev`, con `CLOUD_URL` para cambiarla. Pasa a un dominio propio junto con el límite de intentos (1.10).
- **En Windows**, `chmod` no protege `cloud-link.json`: lo protegen los permisos de la carpeta de datos, que pone el instalador (1.13).
- **Un PC restaurado de una copia vieja**, donde la nube tiene más de lo que tiene el hub, queda «atascado» a propósito. Se resuelve con la 1.12.
- ~~**La carta, la configuración y el personal** siguen editándose en el hub~~: desde la 1.11b se editan en la nube.

**Cómo probarlo a mano** (el Worker ya está publicado; en una terminal en la carpeta del proyecto, `nvm use 24` primero):
1. **Crea tu restaurante en la nube** (una sola vez):

```bash
CLOUD_URL=https://faro-api.johanyepes.workers.dev pnpm --filter @pos/cloud admin restaurant
```

   Pega el token de administración (no se ve). Debes ver «Done: "La Spritzzería" was created in the cloud» o «was already in the cloud».
2. **Pide un código:**

```bash
CLOUD_URL=https://faro-api.johanyepes.workers.dev pnpm --filter @pos/cloud admin code
```

   Debes ver un código como `K7PM-QX2R-9DHT` y hasta cuándo sirve.
3. **Abre el hub:** `pnpm --filter @pos/app build && pnpm --filter @pos/hub start`. En `http://localhost:4000` entra con el usuario y la contraseña del administrador. Arriba debes ver «Sin conectar a la nube».
4. **Conecta el PC:** en el menú, **Copia en la nube**. Escribe el código y toca **Conectar a la nube**. Debes ver «El PC de caja quedó conectado a la nube» y, en segundos, «Nube al día» en la barra y en la pantalla, con la hora de la última subida.
5. **Prueba el corte:** desconecta el Wi-Fi o el cable del PC. Toma un pedido desde un celular y envíalo. En menos de un minuto la barra de la caja dice «1 cambio por subir · sin internet», y la comanda sale igual.
6. **Vuelve a conectar el internet.** En menos de 30 segundos la barra vuelve a «Nube al día».
7. **Cierra la caja con internet desconectado y un cambio pendiente:** en la confirmación debes ver «Quedan 1 cambio por subir a la nube. La caja se cierra igual…».

### 1.10 — La nube: Postgres en Neon y API en Cloudflare Workers ✅

**En marcha desde el 26-oct-2026:**
- **Neon:** proyecto `faro` (`divine-moon-41531979`), región **AWS São Paulo** (`aws-sa-east-1`), Postgres 18, plan gratis (6 horas para restaurar). Migración 1 aplicada y registrada con su huella. Comprobado en Neon:
  - las tablas existen y la seguridad por fila está activa en `events` y `divergent_events`;
  - un evento de otro restaurante se rechaza;
  - el rol de la API `faro_api` (creado por el dueño con su clave) es miembro de `faro_data`, no tiene `BYPASSRLS` y no está en `neon_superuser`.
- **Cloudflare:**
  - Hyperdrive `faro-neon` (id `482abd5728404ed88ce40944a75e52df`) apunta a Neon con `faro_api`, sin pooler y con la caché apagada;
  - el Worker `faro-api` está publicado en https://faro-api.johanyepes.workers.dev con el secreto `TOKEN_ADMIN`.
- **Probado contra la API publicada:**
  - `/v1/health` responde `{"ok":true}`;
  - sin credencial, con una inventada o con un token de administración equivocado, la respuesta es 401;
  - una credencial inventada consulta la base: el camino Worker → Hyperdrive → Neon funciona.

Decisión del dueño del 26-oct-2026 ([ADR-016](DECISIONES.md#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local)). Investigación oficial: [integraciones/neon-cloudflare.md](integraciones/neon-cloudflare.md).

**Lo nuevo** (`apps/cloud`):
- **La base de la nube** en Postgres:
  - restaurantes;
  - códigos de registro: sirven para un solo PC de caja y vencen a las 24 horas;
  - los PC de caja, cada uno con su credencial;
  - los eventos de todos los restaurantes, que no se pueden cambiar ni borrar.
- **Cada restaurante ve solo lo suyo, también dentro de la base** (seguridad por fila): aunque una consulta olvide filtrar, la base no devuelve nada de otro restaurante. La API se conecta con su propio rol, sin permisos de más.
- **La API** (un Worker de Cloudflare conectado a Neon por Hyperdrive):
  - **el administrador de Faro** crea restaurantes, da códigos y revoca PC de caja;
  - **un PC de caja** se registra con su código y sube lotes de hasta 500 eventos sin duplicar, y sabe hasta dónde ya está todo en la nube;
  - **reglas:**
    - si llega el mismo evento con otro contenido, no pisa lo guardado: queda aparte para revisarlo;
    - si un evento trae algo que Postgres no acepta, se marca inválido sin tumbar el lote;
    - si la respuesta del registro se pierde, el mismo PC puede repetirlo con el mismo código.
- **Comandos** (piden las claves sin mostrarlas en pantalla ni dejarlas en el historial):
  - `pnpm --filter @pos/cloud migrate` crea las tablas en Neon;
  - `pnpm --filter @pos/cloud admin` crea el restaurante de este PC en la nube, da el código o revoca un PC.

Revisado por `revisor-codigo` y `qa-pruebas`. Se corrigió:
- «hasta dónde está todo» daba la mayor secuencia recibida aunque faltaran eventos antes: ahora es la última sin huecos desde la 1;
- un carácter nulo en una nota tumbaba el lote entero;
- el registro no se podía repetir si se perdía la respuesta;
- dos registros a la vez del mismo PC daban error interno;
- el Worker abría una conexión a la base incluso para rutas que no la usan;
- un cuerpo enorme sin tamaño declarado se leía entero;
- el registro de errores podía guardar datos del restaurante;
- la API podía cambiar columnas de los PC de caja que no necesita.
- el mismo evento repetido dentro de un lote con otro contenido no quedaba para revisión;
- una fecha que Postgres no acepta (el año 0, un 30 de febrero) o un dato anidado sin fondo tumbaban el lote entero; ahora ese evento queda inválido y el resto entra.

**Pruebas:** 296 en la nube (idempotencia, aislamiento entre restaurantes, registro, bordes de la API, migraciones, conector y Worker), todas contra Postgres embebido (PGlite). `pnpm check` pasa.

**Queda pendiente:**
- **Subir los eventos desde el PC de caja**: hecho en la 1.11.
- **Límite de intentos** en el registro y la API (regla de Cloudflare): necesita un dominio propio; con la dirección `workers.dev` no se puede.
- **Medir la latencia** desde Colombia a São Paulo (la región elegida) frente a Estados Unidos; si conviene cambiar, se crea otro proyecto antes de tener datos **(validar)**.
- **Planes de pago antes de clientes reales:**
  - Neon Launch, con 7 días para restaurar;
  - Workers Paid, USD 5 al mes.

**Cómo se puso en marcha** (los pasos 1 a 8 ya están hechos; quedan como referencia para otra cuenta o para rehacerla; las claves solo las escribe el dueño):

1. **Crea la cuenta de Cloudflare** en https://dash.cloudflare.com/sign-up, con verificación en dos pasos. Debes ver el panel de Cloudflare.
2. **Crea la cuenta de Neon** en https://console.neon.tech y un proyecto llamado `faro`, con Postgres 18 y región **AWS São Paulo** (o Estados Unidos este). Debes ver el proyecto con la rama `main` y la base `neondb`.
3. **Copia la cadena de conexión del dueño:** en Neon, botón **Connect**, rama `main`, base `neondb`, rol `neondb_owner`, **desmarca «Connection pooling»** y copia. Debe empezar con `postgresql://neondb_owner:` y no contener `-pooler`. Guárdala en tu gestor de contraseñas.
4. **Crea las tablas.** En una terminal, en la carpeta del proyecto:

```bash
pnpm --filter @pos/cloud migrate
```

   Pega la cadena cuando la pida (no se ve al pegarla) y presiona Enter. Debes ver «Done: applied migrations 1».
5. **Crea el rol de la API.** En Neon, abre **SQL Editor** y ejecuta esto, cambiando la clave por una larga que generes en tu gestor de contraseñas:

```sql
CREATE ROLE faro_api WITH LOGIN PASSWORD 'pon-aqui-una-clave-larga' IN ROLE faro_data;
```

   Debes ver «Statement executed successfully». Arma su cadena de conexión: es la del paso 3, cambiando `neondb_owner:<clave>` por `faro_api:<la clave que pusiste>`.
6. **Conecta Cloudflare con Neon (Hyperdrive).** En la terminal, primero inicia sesión (se abre el navegador; acepta):

```bash
npx wrangler@4.149.0 login
```

   Después escribe este comando, presiona Enter, pega la cadena de `faro_api` (no se ve) y presiona Enter otra vez:

```bash
read -s CADENA
```

   Y crea la conexión, con la caché apagada para que la carta nunca llegue vieja:

```bash
npx wrangler@4.149.0 hyperdrive create faro-neon --connection-string="$CADENA" --caching-disabled
```

   Debes ver un mensaje con el **id** de la configuración. Ese id no es secreto: pásamelo (o ponlo en `apps/cloud/wrangler.jsonc`, en lugar de `REEMPLAZAR_CON_EL_ID_DE_HYPERDRIVE`).
7. **Publica la API:**

```bash
pnpm --filter @pos/cloud run deploy
```

   Debes ver una dirección como `https://faro-api.<tu-cuenta>.workers.dev`. Ábrela en el navegador agregando `/v1/health`: debe decir `{"ok":true}`.
8. **Crea el token de administración.** Genera uno largo en tu gestor de contraseñas y guárdalo ahí. Luego:

```bash
cd apps/cloud && npx wrangler@4.149.0 secret put TOKEN_ADMIN
```

   Pégalo cuando lo pida. Debes ver «Success! Uploaded secret TOKEN_ADMIN».
9. **Crea tu restaurante en la nube.** Cierra el hub (**Ctrl+C**) y, en la carpeta del proyecto, cambiando la dirección por la tuya:

```bash
CLOUD_URL=https://faro-api.TU-CUENTA.workers.dev pnpm --filter @pos/cloud admin restaurant
```

   Pega el token de administración (no se ve). Debes ver «Done: "La Spritzzería" was created in the cloud».
10. **Pide el código del PC de caja** (se usará en la 1.11):

```bash
CLOUD_URL=https://faro-api.TU-CUENTA.workers.dev pnpm --filter @pos/cloud admin code
```

   Debes ver un código como `K7PM-QX2R-9DHT` y hasta cuándo sirve (24 horas).

### 1.9 — Reportes básicos y cierre Z ✅

Decisiones del dueño del 26-oct-2026 ([ADR-011](DECISIONES.md#adr-011--reglas-de-operación-acordadas-para-el-piloto)). Las fórmulas están en [KPIS.md](KPIS.md).

**Lo nuevo:**
- **Reportes** en el menú, solo para quien tiene «Ver todos los reportes» (el mesero no ve nada por ahora). Se elige Hoy, Ayer, Últimos 7 días, Este mes, Mes pasado u Otras fechas (hasta 62 días), siempre por día operativo. Muestra:
  - las cifras del período: ventas, cuentas, ticket promedio, comensales y propinas;
  - los cierres de caja, con su diferencia en efectivo y en los demás medios, la justificación y «Reimprimir cierre»;
  - ventas con el impuesto discriminado y el ajuste por redondeo del efectivo;
  - por medio de pago, por mesero y por producto;
  - anulaciones (con merma), cancelaciones, descuentos y cortesías;
  - el fondo de propinas.
- **Descargar CSV** para Excel (punto y coma, con tildes, montos sin puntos de miles).
- **Cierre Z impreso**: sale solo al cerrar la caja, en la impresora de precuentas, con el cuadre, lo cobrado por medio, las ventas del día en que abrió el turno y lo anulado. Se reimprime desde Reportes, marcado como reimpresión.
- **Mesa reabierta:** lo ya reportado de un día no cambia; la diferencia aparece el día en que se vuelve a cerrar.

**Por dentro:**
- `report` en `@pos/core` calcula todo; el hub (`reportData`) solo junta los eventos del período.
- Migración 8 (hoy parte de la migración 1): la cola de impresión acepta el cierre Z.

Revisado por `revisor-codigo`, `auditor-dinero`, `revisor-ux` y `qa-pruebas`. Se corrigió:
- una anulación de algo que después se pasó a otra mesa salía como «Producto» por $0;
- los impuestos se redondeaban por mesa y luego se sumaban (3 × $16.000 daba $3.555 en vez de $3.556);
- el cierre Z no mostraba el ajuste por redondeo, tomaba las ventas del día del cierre en vez del de apertura y contaba lo anulado distinto de la lista;
- al cambiar rápido de período podían verse cifras de otro, y «Intentar de nuevo» recargaba el período equivocado;
- «Reimprimir» con dos toques imprimía dos veces;
- una fecha mal escrita daba un error interno;
- un cierre Z pendiente salía sin nombre en la lista de impresión;
- la búsqueda de los cobros de un turno recorría todo el historial.

**Pruebas:** todas pasan con `pnpm check` (núcleo, sincronización, hub, impresión, base y app), con pruebas de propiedades sobre historias al azar.

**Queda pendiente:**
- El mesero no ve sus ventas (`view_own_reports`); se decide después.
- Los reportes se calculan en el PC de la caja cada vez: para períodos largos (más de 62 días) hará falta la nube (Fase 3) o guardar resúmenes por día.
- ~~El fondo de propinas es del período elegido, no un saldo acumulado~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).
- ~~Una anulación de pago cuyo pago original no aparece no resta nada (no debería pasar; no avisa)~~: sigue sin restar, pero ya avisa: el cierre la muestra aparte y pide justificación (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).
- ~~Sin atajos de teclado en Reportes (es una pantalla de consulta)~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).

**Cómo probarlo:**

1. Cierra el hub (**Ctrl+C**) y arráncalo con la versión nueva:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

2. Entra como administrador o con la cuenta de **Reportes**. En el menú de la izquierda debe aparecer **Reportes**.
3. Abre **Reportes**: arriba ves «Hoy» marcado, el día en palabras y las cifras del día.
4. Toca **Últimos 7 días**: cambia el título y las cifras. Toca **Otras fechas** y elige dos fechas: se carga solo.
5. Toca **Descargar CSV** y abre el archivo en Excel: debe verse en columnas, con tildes y los montos sin puntos.
6. En **Caja y pagos**, elige la impresora de precuentas. Abre la caja, cobra una mesa y **cierra la caja**: debe salir el papel «CIERRE DE CAJA».
7. En **Reportes → Cierres de caja**, toca **Reimprimir cierre**: sale otra vez, con «Reimpresión» y la hora.

### 1.8 — Conciliación de datáfonos y apps en el cierre ✅

Decisiones del dueño del 26-oct-2026 ([ADR-011](DECISIONES.md#adr-011--reglas-de-operación-acordadas-para-el-piloto)).

**Lo nuevo** (al cerrar la caja):
- Con el conteo del efectivo, el cajero escribe lo que dicen los demás cierres: **el total del cierre de Bold** (con propinas) y **lo que llegó por cada app** (Nequi, Daviplata, Bre-B, transferencia y los medios propios). También a ciegas.
- En el resultado, por medio: lo registrado, lo que dice su cierre y si **cuadra, sobra o falta**. Si el datáfono tiene más que lo registrado, se cobró algo que no se registró en el POS.
- Desde el umbral (el mismo del efectivo) hay que justificar.
- El hub no acepta un cierre cuyos medios no cuadren con los que él calcula.

Revisado por `revisor-codigo`, `auditor-dinero`, `revisor-ux` y `qa-pruebas`. Se corrigió:
- la pantalla de la caja mostraba al cajero lo cobrado en efectivo y en cada medio, y así podía saber lo esperado antes de contar: ahora solo ve cuántos pagos hay (los montos los ve quien tiene permiso de reportes);
- un medio con solo devoluciones no se podía cerrar en negativo;
- un campo vacío contaba como $0: ahora los medios con cobros deben tener su cierre escrito;
- lo esperado cambiaba en pantalla si entraba un pago después del conteo: ahora queda fijo y avisa;
- cerrar no pedía confirmar, y «Volver a contar» borraba todo;
- un medio propio archivado salía como «Otro».

**Pruebas:** 188 nuevas (núcleo 83, sincronización 55, app 50), todas pasan.

**Queda pendiente:**
- **Importar el reporte de Bold** (Excel o CSV) y conciliar pago por pago: hace falta un archivo de ejemplo real descargado del portal de Bold (el brief pide no inventar el formato).
- ~~Varios turnos por día: el cierre de Bold es del día; si hay cambio de cajero, hay que repartirlo~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).
- ~~Restaurantes con datáfonos de varios proveedores: hoy se escribe la suma de sus cierres en una sola línea~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).
- Integración con Bold por API (nivel 2) y Redeban (nivel 3).
- ~~Guardar un borrador del conteo si se sale de la pantalla o se recarga~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).

**Cómo probarlo:**

1. Arranca el hub con la versión nueva:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

2. Abre la caja, cobra una mesa con **Tarjeta crédito** y otra con **Nequi**.
3. Toca **Cerrar la caja**. Debajo del efectivo aparecen «Cierre de Bold (total con propinas)» y «Llegó por Nequi», sin mostrar lo registrado.
4. Escribe el total de Bold igual a lo cobrado con tarjeta y en Nequi $1.000 menos.
5. Toca **Guardar el conteo**: Bold debe decir «Cuadra» y Nequi «Faltan $1.000», y se pide escribir por qué.
6. Escribe el motivo y toca **Cerrar la caja**.

### 1.7 — Apertura, cierre y arqueo de caja ✅

Decisiones del dueño del 26-oct-2026 ([ADR-011](DECISIONES.md#adr-011--reglas-de-operación-acordadas-para-el-piloto)).

**Lo nuevo** (en **Caja**, en el computador de la caja):
- **Movimientos de efectivo:** «Entrada», «Salida» (con motivo: compra, pago a proveedor u otro) y «Pago de propinas» (a quién se entregaron). Cada uno pide confirmar y queda en la lista del turno.
- **Cerrar la caja con arqueo ciego:**
  - se cuentan billetes y monedas por denominación; en la caja se escribe el número y Enter pasa al siguiente;
  - «Guardar el conteo» lo deja registrado, y solo entonces se ve lo que debería haber (base + efectivo cobrado + entradas − salidas − propinas pagadas), lo contado y si **cuadra, sobra o falta**;
  - desde $1.000 de diferencia hay que escribir por qué (se cambia en **Caja y pagos → Cierre de caja**); por debajo es opcional;
  - «Volver a contar» empieza de cero; el conteo anterior queda guardado;
  - si quedan mesas abiertas, las nombra con su saldo y deja cerrar: lo que se cobre después cae en el próximo turno;
  - «Otros medios» muestra lo cobrado con tarjeta, Nequi y demás, para revisarlo con su cierre.
- Una caja abierta de un día anterior lo avisa para cerrarla.

**Por dentro:**
- Eventos `CashMovementRecorded`, `CashCountRecorded` y `ShiftClosed` (agregado `register_shift`), solo desde la caja y con sus permisos.
- `shiftReconciliation` en `@pos/core` calcula el cuadre igual en el hub y en la caja.
- El hub no acepta un cierre que no cuadre con lo suyo: sin el último conteo, con pagos o movimientos después del conteo, con otro esperado o sin la justificación. Después del cierre, ese turno no recibe pagos.

Revisado por `revisor-codigo`, `auditor-dinero`, `revisor-ux` y `qa-pruebas`. Se corrigió:
- el aviso de una salida grande mostraba lo esperado y rompía el arqueo ciego;
- el hub aceptaba cerrar con un conteo que no era el último o anterior a un pago;
- faltaba el billete de $1.000;
- el día del pago de propinas usaba el reloj y las 6 a. m. del equipo, no los del restaurante;
- un reembolso de otro turno perdía su medio;
- un cierre pendiente mostraba la caja cerrada antes de que el hub lo aceptara;
- «Volver» borraba el conteo;
- los movimientos no pedían confirmar;
- el cierre no avisaba sin conexión;
- con el teclado, Tab caía en − y +.

**Pruebas:** 261 nuevas (núcleo 121, sincronización 66, hub 39, app 35), todas pasan.

**Queda pendiente:**
- ~~**Corregir un movimiento equivocado** (anularlo con motivo)~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»): `CashMovementVoided`.
- **Cerrar una caja huérfana** (si se cambia el PC de caja con un turno abierto) desde otro equipo, con el PIN del administrador.
- ~~El pago de propinas no se controla contra el fondo~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»): se controla contra el saldo acumulado; los días se eligen desde «Dinero: cierre de los pendientes de la Fase 1».
- ~~Imprimir el cierre y guardarlo para verlo después~~: hecho con el cierre Z (1.9).
- ~~Avisar en el cierre de pagos que quedaron en cuarentena o rechazados~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).
- ~~Retiros parciales durante el turno~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).

**Cómo probarlo:**

1. Cierra el hub (**Ctrl+C**) y arráncalo con la versión nueva:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

2. En el PC de la caja entra con el usuario de **Caja** y abre la caja con 200.000 de base (en **Caja**).
3. Cobra una mesa en efectivo (por ejemplo 46.350 con propina): en **Caja** debe aparecer en «Cobrado en este turno».
4. Toca **Entrada**, escribe 50.000, elige «Cambio para la caja», **Registrar** y **Sí, registrar**. Debe salir en «Movimientos de efectivo».
5. Toca **Cerrar la caja**. Escribe cuántos billetes y monedas hay (Enter pasa al siguiente). No debe verse cuánto debería haber.
6. Toca **Guardar el conteo**: ahora se ve «Debería haber», «Contado» y si cuadra. Si la diferencia es de $1.000 o más, escribe por qué.
7. Toca **Cerrar la caja**. Debes ver el resultado y el formulario para abrirla de nuevo. Intenta cobrar: la cuenta pide abrir la caja.

### 1.6 — Precuenta, división, pagos mixtos y propina ✅

Decisiones del dueño del 26-oct-2026 ([ADR-011](DECISIONES.md#adr-011--reglas-de-operación-acordadas-para-el-piloto)).

**Lo nuevo:**
- **Cuenta** (botón junto a «Enviar», o tocar en la caja una mesa que «pidió la cuenta»):
  - la precuenta en pantalla con el **impuesto discriminado** (base sin impuestos, INC 8 %, total), lo ya pagado, el saldo y la propina;
  - la propina se cambia ahí mismo (sugerida, 5 %, sin propina u otro valor) y así sale en la precuenta y en el cobro;
  - «Imprimir precuenta» si hay impresora elegida; si no, «Pidió la cuenta». Las dos marcan la mesa «Pidió la cuenta» hasta que se agregue algo nuevo.
- **Dividir:** en partes iguales o por productos (un producto que tocan varias cuentas se reparte entre ellas). Cada cuenta se cobra aparte, con su precuenta. «Deshacer la división» mientras ninguna cuenta tenga pagos.
- **Cobrar** (solo el cajero, en la caja, con la caja abierta y conexión):
  - valor del pago (pagos parciales);
  - medio: efectivo, tarjeta crédito, tarjeta débito, Nequi, Daviplata, Bre-B, transferencia y los **medios propios** del restaurante;
  - propina: la sugerida ya marcada con su porcentaje, 5 %, sin propina u otro valor en pesos o en porcentaje;
  - solo en efectivo: lo que entrega el cliente, el cambio y «Deja el cambio de propina»; con los medios digitales se cobra lo justo;
  - con tarjeta no se pide el datáfono (los de un mismo proveedor tienen un solo cierre; solo se elige el proveedor si hay varios) ni el número de aprobación;
  - el panel es la confirmación: su botón dice cuánto y cómo (tarea 2.17b); el pago se muestra cobrado solo cuando el hub lo acepta;
  - al quedar el saldo en 0 la mesa se cierra sola y se ve el cambio a entregar. Si el cierre falla, «Cerrar la mesa».
  - Atajos en la caja: F2 efectivo, F3 crédito, F4 débito, Enter registra (en un campo, primero pasa al botón), Esc cierra el panel.
- **Caja:** abrir la caja con la base y ver lo cobrado en el turno por medio, con el total. El cierre con arqueo es la 1.7.
- **Caja y pagos** (administración): medios de pago (prender y apagar; crear los propios), propina sugerida (sin propina, 5 %, 8 % o 10 %), impresora de precuentas y datáfonos (el seed crea dos Bold).

**Por dentro:**
- Evento `ShiftOpened` (agregado `register_shift`). El hub no deja abrir dos turnos en la misma caja y rechaza pagos, anulaciones y reembolsos sin turno abierto, de otra caja, con un medio apagado, con un datáfono archivado o con otra regla de redondeo.
- Migración 7 (hoy parte de la migración 1): tabla `card_terminals` y la cola de impresión acepta precuentas.
- La propina de un pago parcial es la diferencia entre la pendiente antes y después: las partes suman la propina entera. La de una cuenta pagada en parte es la parte de su propina que falta.
- La precuenta impresa la arma el hub con el pedido (no confía en los montos del equipo).

Revisado por `revisor-codigo`, `auditor-dinero`, `revisor-ux` y `qa-pruebas`. Se corrigió:
- el cobro mostraba pagado lo que el hub todavía no aceptaba;
- sin cierre automático la mesa quedaba en saldo 0 sin salida;
- una cuenta pagada en parte mostraba la propina completa;
- los pagos parciales sumaban $1 de más de propina;
- el resumen del turno no ponía las anulaciones en el turno donde se hacen;
- el hub no revisaba el medio ni el datáfono;
- los botones de cobrar quedaban fuera del pulgar en el celular;
- se habían perdido los atajos de teclado;
- la mesa seguía en «Pidió la cuenta» al pedir más;
- `/api/register/payment-methods` respondía error del servidor con «other»;
- dividir por productos fallaba si otro equipo anulaba un producto asignado;
- un `ShiftOpened` podía nombrar un pedido y quedar en su historia;
- las opciones de un plato salían sin sangría en la precuenta.

**Pruebas:** 589 nuevas (núcleo 92, sincronización 60, base 35, hub 205, impresión 49, app 148), todas pasan.

**Queda pendiente:**
- ~~**Anular un pago de una mesa ya cerrada** (pide reabrir la cuenta con permiso)~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).
- ~~Dividir por **monto libre** y **fracciones** (1/3 de botella), y «usar las personas del pedido»~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).
- **Cerrar la caja** con arqueo (1.7). Mientras tanto, el turno no se cierra: una caja abierta ayer sigue abierta.
- ~~El orden de los medios de pago al cobrar es fijo~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).
- Bonos de regalo con saldo.
- La propina impresa en la precuenta no tiene tope en el hub (es la que se eligió) — (validar) con el contador si debe tenerlo.
- ~~Abrir la caja no espera la respuesta del hub~~ (hecho en «Caja y dinero: cierre de pendientes de la Fase 1»).

**Cómo probarlo:**

1. Cierra el hub (**Ctrl+C**) y arráncalo con la versión nueva (la base queda en la versión 1):

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

2. Con el hub cerrado una vez, carga los datáfonos de ejemplo (no toca el personal):

```bash
pnpm seed -- --no-staff
```

3. En el PC de la caja entra con el usuario y la contraseña de **Caja**. En el menú toca **Caja**, escribe la base (por ejemplo 200.000) y toca **Abrir con $200.000**. Debes ver «Caja abierta desde las…».
4. En un celular, un mesero abre la mesa 5, agrega dos productos y los envía. Toca **Cuenta**: debes ver la base sin impuestos, el INC 8 %, el total y la propina sugerida del 10 %.
5. Toca **Cambiar** junto a la propina y elige **Sin propina**: la última línea pasa a «A pagar». Vuelve a elegir la sugerida.
6. En la caja, toca la mesa 5 en el salón: se abre la cuenta. Elige **Partes iguales**, deja 2 personas y toca **Dividir en 2**.
7. En **Persona 1** toca **Cobrar**, deja **Efectivo**, escribe 100.000 en «El cliente entrega» y toca **Registrar $… en efectivo**. Debe quedar «Pagada» y el cambio a entregar.
8. En **Persona 2** toca **Cobrar**, elige **Tarjeta crédito** (no aparece «El cliente entrega» ni se pregunta el datáfono) y registra. Debes ver «Pagado y cerrado» y, en el salón, la mesa 5 libre.
9. En **Caja** debes ver lo cobrado por efectivo y por tarjeta, con sus propinas.
10. En **Caja y pagos** (con el administrador) agrega un medio propio, por ejemplo «Sodexo»: debe salir al cobrar.

### Ajustes del pedido en el celular (25-oct-2026) ✅

Pedidos del dueño al probar la 1.4 en su iPhone:
- **Pista para la nota**: cada línea sin enviar dice «Toca para nota»; al tocarla se abre su panel.
- **Nota para una sola unidad**: se escribe en la nota de la línea («1 sin hielo»); el campo lo sugiere cuando hay varias. (Se probó separar la unidad en su propia línea, con un botón y luego con «Solo para 1»; el dueño prefirió quitarlo: en la nota se especifica.) La nota se aplica al cerrar el panel, no al salir del campo.
- **Sin avisos al agregar**: agregar un producto o tocar + y − ya no muestra «Aperol Spritz: 3 · Deshacer» (estorbaba al tomar pedidos); el número cambia a la vista y se corrige con «−». Quitar una línea completa sí deja Deshacer, porque se pierden su nota y sus opciones.
- **Nota del pedido**: arriba del pedido, «Nota del pedido» (alergias, cumpleaños). Sale resaltada en cada comanda y en la pantalla de cocina. Si cambia o se quita con platos ya en cocina, sale en papel una comanda «NOTA NUEVA» a cada estación con algo pendiente (una alergia no puede quedar solo en pantalla). Evento nuevo `OrderNoteChanged`.
- **«Enviar» cuenta unidades**: 3 Aperol dicen «Enviar 3», no «Enviar 1».
- **El encabezado del celular cabe en una fila**: «Solo red local» se abrevia «Local»; el modo oscuro sigue arriba y también está en el menú.
- **Cursos apagados**: «Curso», «Retener» y «Marchar» ya no se ven. Se prenden en **Cocina e impresoras → Cursos** si un restaurante los usa ([ADR-011](DECISIONES.md#adr-011--reglas-de-operación-acordadas-para-el-piloto)).

Revisado por `revisor-codigo`, `qa-pruebas` y `revisor-ux`. Se corrigieron:
- guardar la nota del pedido vacía en una mesa libre la ocupaba;
- con el pedido ya cerrado, la nota se perdía sin aviso;
- cambiar la nota con platos en cocina no llegaba al papel;
- la nota del pedido no sale en anulaciones ni cambios;
- con cursos apagados, un curso elegido antes seguía aplicándose;
- en la cocina, la nota tomaba el color de la demora.
- la impresora cambiaba las comillas «» por «?».

**Pruebas:** 137 nuevas, todas pasan.
- **Núcleo:** 384. La nota con propiedades al azar; se rechaza con el pedido cerrado.
- **Hub:** 1.171. Comanda con la nota y «NOTA NUEVA» por estación; `/api/kitchen/courses` con su matriz de permisos.
- **App:** unidades por enviar; la nota del pedido sobre el motor y sin conexión.

**Queda pendiente:**
- cambiar la nota de **un plato** ya enviado: llega con la 1.5 (comanda de cambio);
- ~~notas rápidas en botones («sin hielo», «sin cebolla»)~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~en el celular, el panel de la línea se abre encima del panel del pedido (dos niveles)~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- **unir pedidos (1.5)**: hoy la nota del pedido de origen se pierde al unirlo; al construir «unir» en la 1.5, la nota del origen debe pasar al destino (una alergia no se puede perder).

**Cómo probarlo:**

1. Cierra el hub (**Ctrl+C**) y arráncalo con la versión nueva:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

2. En el celular abre una mesa y toca 3 veces **Aperol Spritz**. Abajo debe decir **Enviar 3**.
3. Toca **Pedido (3)**. Debajo de «Aperol Spritz» debe decir «Toca para nota». Tócalo: el campo de la nota sugiere «1 sin hielo…».
4. Escribe «1 sin hielo» en la nota y cierra el panel con la ✕. La línea debe mostrar «1 sin hielo». Al agregar o tocar + y − no debe salir ningún aviso.
5. Toca **Nota del pedido**, escribe «Cumpleaños, traer vela» y toca **Guardar**. Debe verse arriba del pedido.
6. Toca **Enviar 3**. En la impresora de barra debe salir la comanda con «NOTA DEL PEDIDO: Cumpleaños, traer vela» en negro, y «NOTA: 1 sin hielo».
7. Cambia la nota del pedido a «Alérgico al maní» y guárdala. En la barra debe salir otra comanda, «NOTA NUEVA», con esa nota.
8. Arriba, el encabezado debe ocupar una sola fila, con «Local» y el modo oscuro.

### 1.3c — Faro: marca del producto y rediseño ✅

Decisión del dueño del 25-oct-2026 ([ADR-014](DECISIONES.md#adr-014--faro-nombre-identidad-y-estilo-del-producto)). El POS es un producto propio para muchos restaurantes; La Spritzzería es el primer cliente.

**La marca del producto:**
- **Nombre: Faro.** Falta validar la marca registrada (SIC) y el dominio antes de usarlo en público.
- **Color:** verde azulado. **Letra:** Figtree, empaquetada para funcionar sin internet.
- **Logo:** un faro, también como ícono de la pestaña.
- Lo que hace y para quién está en `apps/pos/PRODUCT.md`; cómo se ve, en `apps/pos/DESIGN.md`.

**Marca opcional por restaurante:**
- Un restaurante sin configurar se ve como Faro.
- Quien administra el personal elige la marca en **Marca del restaurante**: hoy, Faro o La Spritzzería (sus colores, sus letras y su logo). Se puede deshacer.
- La marca se guarda en el hub y llega a todos los equipos con la carta.
- **Los colores de estado no cambian con la marca**: verde libre, ámbar en proceso, rojo demora. Hay una prueba que lo exige.

**Pantallas nuevas:**
- **Marco:**
  - en la caja, barra lateral con el logo, quién entró y las secciones (Servicio; Administración: Carta, Plano del salón, Personal y roles, Marca del restaurante), según los permisos;
  - en la tablet, la barra solo con íconos;
  - en el celular, un menú que se abre desde la izquierda.
- **Salón:**
  - pestañas de zona, Plano o Lista, y la leyenda con cuántas mesas hay de cada estado;
  - las mesas con sus sillas y teñidas del color de su estado;
  - los pedidos abiertos en tarjetas a la derecha (abajo en el celular), con los botones de pedidos sin mesa.
- **Toma de pedido:**
  - la carta como tarjetas con foto o, sin foto, el ícono de su estación (copa la barra, plato la cocina);
  - el precio, el «+» y `×N` si ya va en el pedido;
  - el pedido en un panel a la derecha con el total grande.
- **Fotos de productos (opcionales):**
  - en **Carta**, cada producto tiene Subir foto, Cambiar y Quitar;
  - el celular achica la foto antes de mandarla (800 px);
  - el hub la guarda en `data/photos`.

**Por dentro:**
- Tokens de color en `apps/pos/src/styles.css`; una marca nueva es un bloque `data-brand` en claro y oscuro, más su entrada en `BRANDS`.
- `brand` en la configuración del restaurante (por defecto `faro`); `POST /api/restaurant/brand`.
- Fotos:
  - `POST /api/catalog/photos` (permiso de editar la carta, máximo 1 MB, solo WebP, JPEG o PNG comprobados por su contenido);
  - se sirven en `/photos/…` con el nombre sacado de su contenido;
  - el token se revisa antes de leer la foto.
- **Seed:** a La Spritzzería le pone su marca si no tenía una.

Revisado por `revisor-codigo`, `qa-pruebas` y `revisor-ux`. El skill de diseño usado (Impeccable) trae dos revisores propios que no están disponibles aquí: los reemplazó `revisor-ux`, y `DESIGN.md` se escribió a mano. Se corrigieron, entre otros:
- **Hub**:
  - la foto se escribía a medias si el hub se cerraba en medio (ahora se escribe aparte y se renombra);
  - el hub leía una foto de hasta 2 MB antes de saber si el equipo podía subirla;
  - faltaba `nosniff` al servir las fotos.
- **Pantalla**:
  - la marca parpadeaba al entrar;
  - en la tablet la carta salía en una columna angosta;
  - los avisos tapaban el panel del pedido;
  - en el celular los pedidos abiertos tapaban el salón;
  - la marca de La Spritzzería cambiaba los colores de estado;
  - el menú del celular no devolvía el foco ni bloqueaba lo de atrás;
  - el control Plano/Lista medía menos de 48 px;
  - textos técnicos.

**Pruebas:**
- **Hub:** 779.
  - Fotos con nombres raros y rutas que intentan salir de la carpeta.
  - El tipo se saca del contenido, no de lo que dice el equipo.
  - Límite de 1 MB exacto.
  - Dos subidas iguales al tiempo.
  - Producto de otro restaurante.
  - Carpeta perdida y reinicio del hub.
  - Sesiones inválidas y equipos retirados.
  - Marca con dos restaurantes en la misma base.
  - El seed respeta la marca elegida.
- **App:** 531.
  - Sillas con propiedades aleatorias: la cuenta exacta, ninguna dentro de la mesa, ninguna encima de otra.
  - Contraste de todas las marcas, también sobre la barra lateral.
  - La lista de marcas de la app coincide con la del hub y con `styles.css`.
  - Subir foto y cambiar marca sin red, con sesión vencida y con respuestas raras.
- **Base:** 288 (más la `it.fails` de la 1.3b).
- **Núcleo:** 345.
- **Sincronización:** 112.

**Queda pendiente:**
- **Copia de seguridad**: la carpeta `data/photos` debe entrar en la copia del hub cuando se haga (1.12): con ADR-016 las fotos suben a la nube.
- ~~**Tablet**: la barra lateral muestra solo íconos, sin nombres~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~**Celular**: los paneles dentro de paneles (opciones de un producto) se apilan~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~Más de 6 personas en un pedido; atajos de teclado y un salto al contenido para la caja~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»). Siguen: el tiempo a partir del cual la demora sale en rojo se cambia en «Cocina e impresoras» (ya existía); los nombres P1, P2 de las personas se mantienen (no hay nombres propios por persona).
- ~~Detalles menores: un esqueleto mientras carga, el aviso de zona vacía, los comensales en la tarjeta de la mesa, el texto alternativo de la foto y pedir confirmación antes de quitarla, el ícono por categoría en vez de por estación~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~**Sillas encimadas en planos grandes**: con un salón de más de unos 18 m visto en un celular, o una barra con más de 3 puestos, las sillas se tocan. Solo es dibujo~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~**Marca que vuelve un momento**: si a un equipo le llega tarde una carta vieja, ve la marca anterior hasta el siguiente aviso, que la corrige sola~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- **scrypt asíncrono** (de la 1.3b).

**Cómo probarlo:**

1. En la ventana del hub, ciérralo con **Ctrl+C**. Debes volver a ver la línea de comandos.
2. Escribe `pnpm seed`. Debe terminar sin error. Desde ahora La Spritzzería tiene su marca.
3. Compila y arranca:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

4. En el PC de la caja abre la dirección del hub. La pestaña debe mostrar el faro y la pantalla de entrar una tarjeta blanca. Entra con el usuario del administrador.
5. Debes ver la barra lateral con el logo de La Spritzzería, tu nombre y las secciones. En el salón, las mesas con sus sillas y, a la derecha, los pedidos abiertos.
6. En la barra lateral toca **Marca del restaurante** y luego **Usar** en Faro. Todo debe pasar a verde azulado con el logo del faro, y salir un aviso con **Deshacer**. Toca **Deshacer**: vuelve La Spritzzería.
7. Toca **Carta**, abre un producto y toca **Subir foto**. Elige una foto del PC. Debe verse en el producto.
8. Vuelve al **Salón** y abre una mesa libre. El producto debe salir con su foto; los demás, con el ícono de copa o de plato. Toca uno: el `×1` aparece en la tarjeta y el producto en el panel de la derecha, con el total.
9. En el celular abre la misma dirección y entra con un PIN de mesero. Debe verse con la marca que elegiste. Toca el menú de arriba a la izquierda: se abre la barra lateral. Ciérrala con la ✕.
10. En el salón del celular, los pedidos abiertos van debajo de las mesas. Abre una mesa: abajo debe salir la barra con las unidades y el total.

### 1.3b — Acceso por rol ✅

Decisión del dueño del 24-oct-2026 ([ADR-013](DECISIONES.md#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña)). Reemplaza el emparejamiento de la 0.7: **ya no hay que emparejar ningún celular**.

**Entrar:**
- **Meseros**: abren la IP del hub en el celular y escriben su PIN. El hub registra el celular la primera vez.
- **Caja, administración y reportes**: entran con **usuario y contraseña** desde cualquier equipo del local. El hub recuerda en cada equipo cómo se entró la última vez.
- **Quien puede cobrar, manejar la caja, editar la carta, ver reportes o administrar entra siempre con contraseña**, aunque su rol se cambie. Su PIN no le sirve para entrar: con él aprueba anulaciones y descuentos en el celular de un mesero.
- **Contraseña errada**: la misma respuesta si el usuario no existe. Tras varios intentos hay una espera, que por usuario dura como máximo 10 s.

**Personal y roles** (botón en el salón, para quien puede administrar el personal):
- **Personas**:
  - alta con nombre, rol y cómo entra (PIN, o usuario y contraseña); el PIN se muestra una sola vez;
  - **Nuevo PIN**, archivar (con confirmación) y volver a activar.
- **Roles**:
  - los de fábrica (Administrador, Cajero, Reportes y Mesero) y los que cree el restaurante;
  - **los permisos de cada rol se marcan uno por uno**;
  - los de fábrica no se renombran ni se archivan.
- **Equipos**: cada equipo con su último uso y quién lo usó; **Retirar** uno perdido o robado.
- **Protecciones**:
  - siempre queda al menos una persona que puede administrar, con contraseña;
  - avisa si solo hay una;
  - pide confirmar antes de quitarte tu propio acceso y antes de salir con cambios sin guardar.

**Por dentro:**
- `POST /api/sign-in` (PIN o usuario y contraseña, con o sin token) y `/api/staff/…`.
- Contraseñas con scrypt en la migración 5 (hoy parte de la migración 1), solo en el hub. Usuarios únicos por restaurante.
- Un hub de antes conserva lo suyo:
  - Contador pasa a ser Reportes;
  - Gerente y Cocina quedan como roles propios;
  - el administrador recibe usuario y contraseña al arrancar.
- **Seed**: «Caja» y «Reportes» con usuario y contraseña, y tres meseros con PIN.
- **Si se pierde la contraseña del administrador**: `pnpm reset-admin` en el PC del hub, con el hub cerrado.
- **«Simular corte»** ahora solo se ve en desarrollo o abriendo la app una vez con `?demo=1` (`?demo=0` lo quita).

Revisado por `revisor-codigo`, `qa-pruebas` y `revisor-ux`. Se corrigieron, entre otros:
- **Seguridad**:
  - un rol de caja o de administración podía entrar solo con PIN;
  - el tiempo de respuesta delataba qué usuarios existían;
  - probar contraseñas dejaba al administrador afuera hasta 60 s;
  - cualquier celular podía crear códigos de emparejamiento de caja;
  - el arranque y `reset-admin` no filtraban por restaurante;
  - `reset-admin` perdía el PIN que regeneraba;
  - reactivar a alguien cuyo PIN tenía otra persona daba un error 500.
- **Pantalla**:
  - archivar no pedía confirmación;
  - el PIN nuevo se perdía con un toque afuera;
  - cambiar a «Con su PIN» borraba la contraseña sin avisar;
  - no se podía retirar un celular perdido;
  - los errores se escondían en el botón;
  - los mensajes hablaban de «hub» y de «emparejar».

**Pruebas:**
- **Hub:** 701.
  - Fuerza bruta de PIN y contraseña, rotando IP.
  - Tiempos iguales para usuarios que existen y que no.
  - Contraseñas con Unicode.
  - Dos restaurantes en la misma base, sin cruces.
  - Carreras al quitar el último administrador.
  - Roles viejos convertidos.
  - Reinicio y pérdida de la clave de los PIN.
  - `reset-admin` como proceso real.
- **App:** 463, con el motor sin conexión, con un token falso y con uno retirado.
- **Base:** 288, con la migración 5 y las transacciones anidadas. Una más falla a propósito (`it.fails`): documenta lo del savepoint.
- **Núcleo:** 341.
- **Sincronización:** 112.

**Queda pendiente:**
- ~~**El hub espera mientras comprueba**: comprobar una contraseña (scrypt) detenía al hub~~. Hecho en el cierre de la Fase 1 (sección «Sincronización, hub y nube: cierre de pendientes de la Fase 1»).
- **Equipos de más**: cada vez que alguien entra desde un navegador sin datos guardados se registra un equipo nuevo. ~~No hay tope ni limpieza automática~~. Hecho en el cierre de la Fase 1 (sección «Sincronización, hub y nube: cierre de pendientes de la Fase 1»).
- ~~**Permisos que cambian**: quien ya está trabajando veía los botones nuevos al volver a entrar~~. Hecho en el cierre de la Fase 1 (sección «Sincronización, hub y nube: cierre de pendientes de la Fase 1»).
- **Pantalla de cocina**: cómo entra (sin rol Cocina de fábrica) se decidió en la 1.4: la convierte el administrador ([ADR-015](DECISIONES.md#adr-015--comandas-impresas-por-estación-pantalla-de-cocina-opcional-y-entrega-por-el-mesero)).
- **Roles de un hub ya instalado**: un hub que ya existía conserva los permisos de sus roles. En el tuyo, el Cajero no tiene anular ni descontar hasta que los marques en **Personal y roles**.
- **Pasos viejos**: los de las tareas 0.7 y 0.10 que dicen «emparejar» ahora son «entrar».
- ~~**Transacciones anidadas sin savepoint**~~. Hecho en el cierre de la Fase 1 (sección «Sincronización, hub y nube: cierre de pendientes de la Fase 1»).
- **Doble envío del formulario**: guardar dos veces seguidas una persona nueva crea dos personas. Se archiva la repetida.
- **Retirar no es para siempre**: un celular retirado que borra sus datos puede volver a entrar como equipo nuevo, si alguien sabe un PIN válido. Sigue así: para sacar a alguien, bloquearlo o cambiarle el PIN.

**Cómo probarlo:**

Desde la [1.15](#115--una-sola-forma-de-entrar-) quien no es mesero ni supervisor entra con su correo (el botón dice «Caja, administración o reportes: entrar con correo») y nadie nuevo recibe usuario: los pasos al día para entrar con correo están en la 1.15. Estos siguen sirviendo para el PIN de los meseros y para retirar un equipo.

1. Cierra el hub si está abierto (**Ctrl+C**). Escribe `pnpm seed` y anota lo que muestra:
   - **Administrador**: usuario y contraseña;
   - **Caja** y **Reportes**: usuario y contraseña;
   - **Mesero 1, 2 y 3**: su PIN.

   Si tu base ya tenía el seed, solo verás «Caja» y «Reportes» con contraseña nueva. La del administrador sale al arrancar el hub en el paso 2.
2. Compila y arranca:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

   Si el administrador todavía entraba con PIN, la ventana muestra «Admin (to sign in at the register)» con su usuario y contraseña. Anótalos.
3. En el PC de la caja abre la dirección del hub. Debes ver **Entrar** con Usuario y Contraseña. Escribe una contraseña errada: debe decir «Usuario o contraseña incorrectos» y conservar el usuario. Luego entra con la del administrador: debes ver el salón y el botón **Personal y roles**.
4. Toca **Personal y roles → Roles → Cajero**. Marca «Anular lo ya enviado a cocina» y «Dar descuentos», y toca **Guardar**. Debe decir «Guardaste el rol Cajero».
5. En **Personas**, toca **Persona nueva**, escribe «Pedro», deja el rol Mesero y «Con su PIN», y toca **Guardar**. Debe salir el PIN de Pedro en grande. Toca **Ya lo anoté**.
6. Toca otra vez **Persona nueva**, escribe «Laura» y elige el rol **Cajero**. Debe pasar sola a «Con usuario y contraseña», con el usuario «laura». Escribe una contraseña de al menos 8 caracteres y guarda. Debe salir su PIN, explicado como PIN para aprobar anulaciones y descuentos.
7. En el celular, conectado al Wi-Fi del local, abre la misma dirección. Debes ver el teclado del PIN. Escribe el de Pedro: debes ver el salón, sin los botones de la carta ni de personal.
8. En el celular toca **Salir**, luego «Caja, administración o reportes: entrar con correo», y entra como «laura». Debe entrar. Este celular ahora cuenta como caja.
9. En la caja, abre **Personal y roles → Equipos**. Debes ver el celular con «Último uso: Laura». Toca **Retirar** y confirma. En el celular, la app debe decir que el equipo no puede entrar.
10. Abre a Pedro y toca **Archivar**: debe preguntar antes. Confirma. En el celular su PIN ya no entra.

### 1.3 — Toma de pedido por comensal y curso ✅

**Toma de pedido** (tocar una mesa en el salón):
- Arriba: buscador tolerante a errores, **Favoritos** (lo marcado así en la carta), **Lo más pedido** (lo que más se ha pedido en este equipo) y las categorías.
- **¿Cuántas personas?** con botones del 1 al 6 al sentar la mesa; después se ajusta con − y + en el pedido. Fuera del salón no se cuentan personas.
- **Para** (Mesa, P1, P2…) y **Curso** (Sin curso, Entrada, Fuerte, Postre) valen para todo lo que se agregue después. En el celular cada fila se desliza.
- Tocar un producto lo agrega. El mismo producto, para la misma persona y el mismo curso, **suma a su línea**. Cada toque deja un aviso con **Deshacer**.
- Productos con opciones o tamaños abren un panel con cantidad y nota para cocina. Si solo hay una cosa que elegir, tocarla ya lo agrega.
- En el buscador, **Esc** lo borra y **Enter** agrega el producto si queda uno solo.
- **El ticket** va agrupado por curso: − y + en cada línea (dos toques seguidos cuentan dos), y al tocar la línea se cambia cantidad, persona, curso o nota, o se duplica o quita.
- **Retener** un curso: el fuerte espera mientras la entrada sale. **Enviar** manda lo pendiente; lo retenido sale al tocar **Marchar**.
- **Agotados (86)**: quien tiene el permiso `mark_product_sold_out` (admin y cajero) toca **Agotados** y luego los productos. Se ve al instante en todos los equipos, también sin conexión para quien lo marcó, y se puede deshacer. Un producto con tamaños deja agotar uno solo.
- **Pedidos sin mesa**: en el salón, **Para llevar**, **Domicilio** y **Barra** abren un pedido con número del día. Los abiertos se ven ahí con su total y su mesero.

**Por dentro:**
- Agotar y volver a ofrecer son eventos `ProductSoldOut` y `ProductAvailable` del producto (no de un pedido), firmados y ordenados por el hub como los demás ([SYNC.md](SYNC.md)).
- Lo agotado y lo más pedido se calculan en cada equipo a partir de los eventos que tiene guardados.

Revisado por `revisor-codigo`, `qa-pruebas`, `revisor-ux` y `auditor-dinero`. Se corrigieron, entre otros:
- **en el hub:** un evento de producto podía nombrar un pedido y contarse como suyo; dos variables con el mismo nombre impedían correr las pruebas;
- **al tocar:** − y + usaban la cantidad de la pantalla, así que dos toques rápidos contaban uno; sumar a una línea retenida o con otro precio la mezclaba;
- **en «Lo más pedido»:** no contaba lo sumado a una línea y contaba lo quitado;
- **en la pantalla:** el aviso decía «el entrada»; la nota se perdía al cerrar el panel; el foco saltaba al título cuando un pedido para llevar recibía su número.

**Pruebas:**
- **Núcleo:** 340.
- **Sincronización:** 112, con lotes mixtos sin conexión, caída del hub a mitad de lote y convergencia entre equipos.
- **Hub:** 528, con WebSocket de verdad. Un mesero no puede agotar: el hub lo rechaza y su equipo deja de verlo agotado.
- **App:** 435.
- **Base:** 270.

**Queda pendiente:**
- **Acceso:** el acceso por rol (meseros con PIN desde la IP, sin emparejar; caja con usuario y contraseña) es la tarea 1.3b.
- **Lo que el hub todavía no revisa:**
  - el precio de un cambio después de enviado (`ItemModifiedAfterSend`);
  - un producto agotado que se agrega desde un equipo que no lo sabía. Lo acepta: el aviso es solo en la pantalla.
- **Datos:**
  - el ítem no guarda la versión de la carta con que se agregó, así que Deshacer y Duplicar la buscan en los eventos guardados;
  - «Lo más pedido» es por equipo: cada uno cuenta lo que ha visto.
- **Agotar por tamaño:** no se probó a mano, porque la carta del piloto no tiene productos con tamaños (botella y copa son productos aparte).
- **Código:** la lógica de la pantalla de pedido vive dentro del componente y no tiene pruebas unitarias propias. Conviene separarla en archivos más pequeños.

**Cómo probarlo:**

1. Cierra el hub si está abierto (**Ctrl+C**). Si la base no tiene la carta (el salón dice «Todavía no hay mesas»), escribe `pnpm seed` y anota los PIN que muestra.
2. Compila y arranca:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

   Debes ver `Hub running` y las direcciones.
3. En la caja, entra con el correo del cajero (o de quien administra) y toca una mesa libre. Debes ver **¿Cuántas personas?** con botones del 1 al 6. Toca **2**: arriba del ticket debe decir «2 personas» y aparecen **Para: Mesa, P1, P2**.
4. Toca **P1**, luego **Entrada**, y toca dos veces un producto. En el ticket, bajo «Entrada», debe quedar una línea con 2 y «P1 · sin enviar».
5. Toca **P2**, luego **Fuerte**, y toca otro producto. Debe aparecer bajo «Fuerte».
6. En la línea de la entrada toca **−**: debe quedar en 1. En «Fuerte» toca **Retener**: debe decir «Fuerte · espera» y, abajo, que «Enviar» no lo manda.
7. Toca **Enviar 1**. Debes volver al salón con «Enviado a cocina y barra (1)». Abre la mesa otra vez y toca **Marchar 1**: debe decir «Enviado el fuerte (1)» y las dos líneas «enviado».
8. Toca **Agotados** y un producto: debe verse tachado con «Agotado» y un aviso con **Deshacer**. Toca **Deshacer** y luego **Listo**.
9. En el celular, con el mesero, abre la misma mesa: si agotaste algo, debe verse agotado y no deja agregarlo.
10. Vuelve al salón y toca **Para llevar**. Agrega algo: el título debe cambiar a «Para llevar #N» y, en el salón, el pedido debe aparecer junto a los botones con su total.

### 1.2 — Editor de plano y vista operativa de mesas ✅

**Salón** (la pantalla inicial):
- Cada zona o piso con sus mesas en su lugar real y su forma, a escala de la pantalla. Se ven también las paredes, puertas, plantas, el mostrador y los textos.
- En cada mesa ocupada: estado, tiempo desde que se abrió y total; el mesero, si la mesa se ve grande.
- **Ver en lista**: la misma información en filas. Es la vista por defecto en el celular y se recuerda en cada equipo.
- Si quedó un pedido abierto en una mesa que ya no está en el plano, aparece un aviso para la caja.

**Editor del plano** (botón **Editar plano**, para quien puede editar la carta):
- **Zonas:** salón, terraza, segundo piso, con su piso.
- **Mesas:** cuadradas, redondas, rectangulares o puestos de barra, con nombre y puestos. **Varias a la vez…** pone N mesas iguales en filas con los números siguientes; un salón de 25 mesas son unos pocos toques.
- **Elementos:** paredes, puertas, plantas, el mostrador y textos.
- **Edición:**
  - se arrastra para mover y la esquina cambia el tamaño;
  - se gira de 15 en 15 o 90°, y se duplica;
  - todo va a una cuadrícula de 10 cm;
  - con el teclado: las flechas mueven, la R gira y Ctrl+Z deshace.
- **Deshacer**, **Descartar** (pregunta antes) y **Guardar**. Al cambiar de zona, volver, salir o recargar con cambios, pregunta. Ahí se puede **Guardar y seguir**.
- Las mesas quitadas de una zona se pueden **volver a poner**.

**En el hub:**
- Zonas, mesas y elementos se editan con la misma API que la carta, con el permiso `edit_catalog`. La tabla `floor_plan_elements` llega con la migración 4 (hoy parte de la migración 1).
- **Reglas:**
  - dos mesas activas no se llaman igual, ni en zonas distintas;
  - no se archiva una mesa con un pedido abierto, ni una zona con mesas activas.
- La carta que reciben los equipos trae la geometría de cada mesa, los elementos y el personal (solo id y nombre, para mostrar el mesero).
- Un equipo con una carta guardada por la versión anterior de la app la completa en vez de quedar en blanco. Este error apareció al probar.

Revisado por `revisor-codigo`, `qa-pruebas` y `revisor-ux`. Se corrigieron, entre otros:
- los campos de medidas no dejaban escribir números de varias cifras;
- cambiar el tamaño de algo girado iba en la dirección equivocada;
- un pedido en una mesa archivada no se veía en ninguna parte;
- «Salir» y «Descartar» borraban los cambios sin preguntar;
- dibujar 25 mesas costaba más de 50 toques;
- mesas y el control de tamaño por debajo de 48 px;
- textos por debajo de 14 px;
- el foco se perdía al agregar o quitar;
- al llenarse la primera fila, las mesas nuevas se apilaban en una sola columna y con unas 80 mesas el hub rechazaba el guardado;
- el hub no veía repetidos los nombres de mesa con tildes o eñes («Ñandú» y «ñandú»).

**Pruebas:**
- **Hub:** 508. Incluyen el hub de verdad como proceso: un pedido abierto por WebSocket impide archivar su mesa, también tras reiniciar el hub. También el seed después de dibujar el salón.
- **App:** 387, con propiedades al azar: mover, girar y medir siempre quedan en la cuadrícula y dentro de los límites; guardar y volver a abrir da lo mismo.
- **Base:** 270, con la migración 4 sobre una base con datos.

**Queda pendiente:**
- Unir y separar mesas, y los estados precuenta, por pagar, sucia y reservada: tareas 1.5 y 1.6 (sucia y reservada, en el cierre de la Fase 1).
- Pedidos sin mesa (para llevar, domicilio, barra) y los comensales: tarea 1.3.
- ~~Color de demora por tiempo en la mesa: los tiempos de cocina ya existen (1.4); falta pintarlos en el plano~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~El gesto de «atrás» del celular dentro de la app no pregunta por cambios sin guardar (recargar y cerrar la pestaña sí). El borrador del editor no se guarda en el equipo: si se cae el navegador, se pierde lo no guardado~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~Una zona archivada no se puede volver a mostrar desde la pantalla todavía~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).
- ~~No avisa si dos mesas quedan una encima de otra~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»).

**Cómo probarlo:**

1. Cierra el hub si está abierto (**Ctrl+C**) y arráncalo de nuevo:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

   Debes ver `Database at version 1.` (o `Database updated to version 1.` si la base es nueva) y `Hub running`.
2. En la caja, entra con tu PIN de administrador o de gerente. En el salón debes ver las 25 mesas en cuadrícula. Toca **Editar plano**.
3. Toca **Nueva zona**, escribe «Terraza» como nombre, toca **Varias a la vez…**, elige **Redonda**, deja 10 y 5 por fila, y toca **Agregar 10**. Debes ver dos filas de mesas redondas con los números 26 a 35.
4. Arrastra la mesa 26 a otro lugar y toca **Guardar**. Debes ver «Guardaste Terraza».
5. Vuelve al salón (flecha arriba a la izquierda). Debes ver las pestañas **Salón** y **Terraza**. En Terraza, las mesas en su lugar.
6. En el celular, abre la app: debe verse en lista, con las mesas de las dos zonas. Toca **Ver plano** para ver el dibujo.
7. Toma un pedido en la mesa 5 y vuelve: en el plano, la mesa 5 debe verse en ámbar con el tiempo y el total.
8. En el editor, elige la mesa 5, toca **Quitar del plano** y **Guardar**. Debe decir que la mesa 5 tiene un pedido abierto.

### 1.1 — Catálogo completo ✅

**Editor de la carta** en la caja (botón **Carta** en el salón, para quien tenga permiso de editar la carta o los precios):
- **Productos:** nombre, descripción, categoría, impuesto y precio; **tamaños** con su precio (copa y botella); los grupos de opciones que pide; archivar y volver a poner en la carta. Búsqueda tolerante y lista de archivados.
- **Grupos de opciones:** término de la carne, sabor o adicionales con precio extra, con cuántas se pueden y se deben elegir. Un grupo sirve para varios productos; la lista dice cuáles lo usan.
- **Categorías y estaciones:** a qué estación va cada categoría (cocina o barra).
- Con solo el permiso `edit_prices` se ve todo, pero solo se cambian precios.
- Un precio mal escrito («53,900», «1.5») no se guarda. Al cerrar un panel con cambios, pregunta antes de descartarlos.

**En el hub:**
- `POST /api/catalog/changes`: los cambios de un guardado se aplican todos o ninguno, con la sesión y el permiso.
- No deja dejar la carta rota: nada activo apunta a algo archivado. No se archiva un impuesto o una categoría con productos activos, ni una estación con categorías activas. Archivar un grupo lo quita de sus productos.
- Repetir el mismo guardado (un reintento tras un corte) no cambia nada ni avisa a nadie.
- **Historial de la carta** (`catalog_changes`, migración 3; hoy parte de la migración 1): cada cambio queda con cómo estaba, cómo quedó, quién y desde qué equipo. El seed escribe por el mismo camino.
- **Aviso a los equipos:** al guardar, el hub manda `catalog` y cada equipo trae la carta nueva sin recargar. También la trae al reconectarse.
- **Revisión del precio copiado:** cada ítem que llega se compara con la carta en la versión que vio el equipo. Si algo no cuadra, el ítem se acepta (ya se pidió, quizá sin conexión) y queda como conflicto `price_mismatch` para la caja. Se revisan:
  - el producto;
  - la copa o botella obligatoria;
  - los precios y el impuesto;
  - que cada opción sea de ese producto y no venga repetida.

Revisado por `revisor-codigo`, `qa-pruebas`, `auditor-dinero` y `revisor-ux`. Se corrigieron, entre otros:
- un precio mal escrito se guardaba con el último número válido («53,900» quedaba en $53), y «1.5» se leía como 15;
- cerrar el panel descartaba los cambios sin preguntar;
- se podía archivar un impuesto o una categoría en uso y sus productos desaparecían de la carta sin aviso;
- una respuesta vieja de la carta podía pisar una más nueva en el equipo;
- abrir y guardar sin tocar nada mandaba cambios si había un tamaño archivado en medio;
- archivar un producto y tocar uno de sus tamaños en el mismo guardado hacía que el hub lo rechazara todo;
- un adicional de otro producto o repetido pasaba sin conflicto;
- el Deshacer de «Quitar» en la toma de pedido marcaba un precio distinto falso.

**Pruebas:** 450 en el hub y 320 en la app. Incluyen:
- la migración sobre una base con datos;
- 300 cambios seguidos del mismo producto;
- un guardado de 200 cambios;
- el aviso por WebSocket, que no llega a equipos revocados;
- propiedades con datos al azar: guardar un borrador y volverlo a abrir da lo mismo.

**Queda pendiente:**
- Cambiar las opciones de un ítem ya enviado (`ItemModifiedAfterSend`) todavía no se revisa contra la carta: llega con la toma de pedido de la 1.3.
- Un evento guarda un solo conflicto: si ya tenía otro, el de precio no se anota.
- Agotar un producto (86) llega en la 1.3.
- ~~Sin Deshacer al guardar en el editor; Enter no guarda~~. Hecho en el cierre de la Fase 1 (sección «Salón y cocina: cierre de pendientes de la Fase 1»). Los dos grupos «Sabor» (Té Hatsu y Soda Hatsu) se llaman igual en los botones del producto: conviene renombrarlos desde el editor.
- Editar la carta pide conexión con el hub; sin ella, el cambio no se guarda y el panel lo dice.
- Los modificadores reales con precio (quitar ingredientes, adicionales) los puede cargar el restaurante desde el editor.

**Cómo probarlo:**

1. Cierra el hub si está abierto (**Ctrl+C** en su terminal) y arráncalo de nuevo:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

   Debes ver `Database at version 1.` (o `Database updated to version 1.` si la base es nueva) y `Hub running`.
2. En la caja, entra con tu PIN de administrador o de gerente. En el salón debes ver el botón **Carta**. Tócalo.
3. Toca **Pinsa**, cambia el precio a `22.900` y toca **Guardar**. Debes ver «Guardaste Pinsa» y el precio nuevo en la lista.
4. En el celular, abre una mesa: la Pinsa debe decir **$22.900** sin recargar la página.
5. En la caja, vuelve a abrir la Pinsa, escribe `22,900` en el precio. Debes ver «Hay un precio mal escrito» y el botón sin poder tocarse. Toca la **X** y luego **Descartar**.
6. En **Grupos de opciones**, toca **Nuevo grupo de opciones**: nombre «Adicionales», máximo 2, opción «Tocineta» con precio extra `4.000`. Guarda.
7. Abre la **Spritz Burguer**, toca **Adicionales** en «Grupos de opciones que se piden» y guarda. En el celular, al tocar la hamburguesa debe aparecer «Adicionales» con «Tocineta + $4.000».

### 0.10 — Pantalla mínima para la demo de sincronización ✅

La app ya no muestra la página de inicio con "Conectado al hub". Al abrirla se empareja el equipo, se entra con el PIN y se toman pedidos reales, que se sincronizan con el hub. Es la pantalla que usa la prueba de aceptación de la Fase 0.

**En el hub:**
- WebSocket de sincronización en `/api/sync/ws`:
  - latido cada 5 s;
  - mensajes de hasta 1 MB;
  - cierra la conexión que no saluda en 10 s.
- `GET /api/catalog` (solo con un equipo emparejado): mesas, estaciones y la carta vigentes, con los minutos de inactividad de la sesión.
- La instancia del hub se guarda en el archivo `hub-instance` de la carpeta de datos. Si el hub se reinstala, los equipos lo notan y reenvían lo suyo.

**En la app** (`apps/pos/src/floor`):
- **Emparejar:**
  - el primer equipo (la caja) se aprueba con el PIN del administrador;
  - los demás escriben el código que muestra la caja en **Aprobar un equipo**.
- **Entrar con PIN:** el PIN lo comprueba el hub, así que hace falta conexión para entrar, pero no para trabajar después. La sesión se cierra en el equipo tras 30 minutos sin uso (configurable) y lo explica al pedir el PIN.
- **Salón:** las 25 mesas del piloto, con su estado, su total y "sin confirmar" si algo no ha llegado al hub.
- **Pedido:**
  - tocar productos y **Enviar**;
  - copa o botella y término de la carne en el panel lateral;
  - Deshacer al agregar y al quitar;
  - una comanda por estación (cocina o barra).
- **Barra superior:** estado de la conexión, cuántas acciones faltan por confirmar y el interruptor **Simular corte**, que corta la conexión con el hub como si se cayera el Wi-Fi.
- **Persistir antes de mostrar:** cada toque se guarda en el equipo (IndexedDB) antes de verse. Sin conexión, el aviso dice "Guardado: llega a cocina cuando vuelva la conexión", no "Enviado".
- Cada evento va firmado con el secreto de la sesión (ADR-008).

Revisado por `revisor-codigo`, `qa-pruebas`, `revisor-ux` y `auditor-dinero`. Se corrigieron, entre otros:
- al arrancar podían quedar dos conexiones abiertas y cada pendiente se enviaba en dos lotes;
- **Enviar** justo después de tocar un producto dejaba ese producto sin enviar;
- un fallo al agregar el primer producto dejaba un pedido vacío en la mesa;
- un grupo obligatorio se daba por cumplido con una opción de otro producto, y se podía cobrar sin el extra;
- el recorte silencioso de opciones de más cobraba distinto de lo que mostraba el botón;
- con cada latido del hub la pantalla releía todos los pedidos;
- la pantalla de "equipo rechazado" prometía que lo pendiente llegaría al hub, y no es así;
- "Simular corte" no cortaba la entrada con PIN.

**Pruebas** (245 unitarias en `apps/pos`, 296 en el hub):
- **Hub:** el WebSocket de punta a punta (emparejar dos equipos, entrar con PIN, un pedido firmado que llega confirmado y el otro equipo lo recibe), mensajes de más de 1 MB, conexiones que se cortan o no saludan, equipos revocados estando conectados, y el catálogo.
- **App:**
  - el almacén de IndexedDB se porta igual que el de memoria con el que se probó la sincronización;
  - dos equipos sin conexión crean pedidos y, al volver, ven lo mismo sin duplicados, contra un hub que exige la firma;
  - hub caído a mitad de un lote, hub reiniciado, token inválido o revocado, reloj del hub desfasado dos horas y la sesión que vence por falta de uso;
  - el armado de ítems y comandas, con el precio del botón igual al que queda guardado;
  - la proyección de mesas.

**Queda pendiente:**
- **Pruebas e2e:** por pedido tuyo se dejan para el final. Falta escribir el escenario 14 con dos navegadores. `tests/e2e/hub-status.spec.ts` y `hub-connection.spec.ts` revisaban la página de inicio que ya no existe: quedan apartadas hasta reescribirlas sobre el indicador nuevo.
- Los mensajes del hub solo se descartan si no tienen `type`; validar cada tipo con su esquema llega cuando el hub deje de ser solo de la red local.
- Si se sale sin conexión, la sesión queda abierta en el hub hasta que otra persona entre en ese equipo. No es grave: el secreto ya se borró del equipo.
- Dos pestañas de la app en el mismo equipo comparten la base y pueden desordenar la vista local. El hub no duplica nada.
- Un producto cuyo impuesto esté archivado no aparece en la carta, y por ahora no hay aviso.
- No hay búsqueda en la carta de la demo; las categorías bastan. La búsqueda tolerante de los bocetos llega con la toma de pedido de la Fase 1.
- No se piden los comensales: el pedido se abre con 0.

**Cómo probarlo con un celular y la caja:**

1. Si el hub está abierto, ciérralo con **Ctrl+C** en su terminal.
2. Compila la app y arranca el hub:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

   Debes ver `Hub running` y una dirección como `http://192.168…:4000`.
3. En la caja (o en tu computador), abre esa dirección. Debes ver **Escribe tu PIN**. Los equipos ya no se emparejan: cada uno entra directamente ([ADR-019](DECISIONES.md#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros)).
4. Toca **Caja, administración o reportes: entrar con correo**. Escribe el usuario `admin` y la contraseña que mostró el hub la primera vez que arrancó (si arrancó sin ventana, están en `apps/hub/data/admin-pin.txt`) y toca **Entrar**. Si pide **«Pon tu contraseña nueva»**, escribe una de al menos 10 caracteres.
5. Debes ver **Salón** con las mesas libres y, arriba, **Solo red local**. Si no hay mesas, carga las del piloto con `pnpm seed` (con el hub cerrado) y vuelve al paso 2: el seed muestra los PIN de los meseros de ejemplo.
6. En **Personal y roles**, si no tienes un mesero, toca **Persona nueva**, ponle un nombre, el rol **Mesero** y «Con su PIN», y toca **Guardar**. Debes ver su PIN en grande: anótalo y toca **Ya lo anoté**.
7. En el celular, conectado al mismo Wi-Fi, abre la misma dirección. Debes ver **Escribe tu PIN**. Escribe el PIN del mesero. Debes ver el mismo salón.
8. En el celular, toca **Simular corte**. Arriba debe aparecer **Sin conexión** en rojo.
9. Toca la mesa 5, agrega dos productos y toca **Enviar**. Debes ver «Guardado (2): llega a cocina cuando vuelva la conexión», la mesa 5 en ámbar con «sin confirmar» y, arriba, **4 sin confirmar** (abrir el pedido, los dos productos y el envío).
10. En la caja, mientras tanto, toma un pedido en la mesa 6. La mesa 5 debe seguir libre en la caja.
11. En el celular, toca otra vez **Simular corte** para volver. En pocos segundos debe desaparecer «sin confirmar». Las dos pantallas deben mostrar las mesas 5 y 6 ocupadas con los mismos totales, sin pedidos repetidos.
12. Recarga la página en el celular: todo debe seguir igual, sin pedir el PIN otra vez.

### 0.9 — Design system y bocetos de las 5 pantallas ✅

**Aprobados por el dueño el 24-oct-2026.**

**Dirección visual elegida: neutra** (24-oct-2026): gris claro, letra del sistema, azul en la acción principal y sin logo. Las direcciones con la marca de La Spritzzería quedan como opción para cuando cada restaurante configure la suya (Fase 1).

**Direcciones visuales con la marca de La Spritzzería** (tomada de su carta web, `la-spritzzeria-menu/DESIGN.md`: paleta Bagno, League Gothic y Alegreya Sans, y el logo). Se eligen en `/mockups` y cambian todas las pantallas:
- **Bagno:** el mundo de la carta. Suelo de arena, marino que escribe y actúa, toldo a rayas bajo la barra, logo en su insignia, títulos, números de mesa y precios en League Gothic. En modo oscuro pasa a Noche.
- **Taller:** como el panel de administración de la carta. Gris neutro, letra del sistema y el naranja de marca solo en la acción principal. Respeta la decisión del dueño de que las herramientas internas se vean como herramienta.
- **Noche en la terraza:** Bagno oscuro siempre, para el bar de noche y la cocina.
- **Neutra:** la base sin marca que vería otro restaurante.

El significado de los colores de estado no cambia con la marca: verde libre, ámbar en proceso, rojo demora. El ámbar de estado es mostaza, para que no se confunda con el naranja Aperol. Las cuatro cumplen contraste AA en claro y oscuro, y la prueba las mide todas. Las fuentes van empaquetadas en la app (funciona sin internet) y solo se descargan si se elige una marca que las use.

**Design system** (`apps/pos/src/styles.css` y `apps/pos/src/ui`), según la sección 5 del brief:
- **Colores con significado fijo:** verde = libre o listo, ámbar = en proceso, rojo = demora o alerta, azul = acción principal, gris = lo demás. Siempre con ícono y texto, nunca solo color.
- **Contraste y tamaños:** contraste AA en claro y en oscuro, que una prueba automática mide en cada cambio. Botones de al menos 48 px.
- **Modo oscuro:** sigue al sistema, se puede elegir y se recuerda. Se aplica antes de pintar para que no haya destello blanco.
- **Componentes:**
  - botón;
  - etiqueta de estado;
  - opciones que se eligen tocando;
  - **panel lateral** (sube desde abajo en el celular y sale por la derecha en tablet y caja);
  - **avisos con Deshacer** (hasta tres a la vez);
  - **teclado PIN** de 4 dígitos;
  - **indicador de conexión** y de impresoras;
  - **búsqueda tolerante** («hamburgesa» encuentra la Spritz Burguer; «quatro formagi», la Quattro Formaggi).

**Bocetos navegables** en `/mockups`, con la carta real (98 productos) y los cálculos de dinero reales de `packages/core`:
- **Plano de mesas:** estados con color, ícono y texto, y tiempo y saldo en cada mesa. Plano o lista. En tablet y caja, las cuentas abiertas al lado.
- **Toma de pedido:**
  - tocar mesa → tocar producto → Enviar, en 3 toques;
  - el mismo producto suma a su línea;
  - copa o botella, sabor y término con un toque en el panel lateral;
  - deshacer lo agregado o quitado;
  - anular lo ya enviado, con motivo y confirmación;
  - botón «Cuenta».
- **Cocina y barra (KDS):** tarjetas por mesa y estación, tiempo desde el envío (a tiempo, atención a los 10 min, demora a los 20). Tocar un ítem lo marca listo; «Todo listo» deja la mesa «Lista para servir» en el plano.
- **Precuenta y división:** propina sugerida sobre la base sin INC, en partes iguales o por ítems (con ítems compartidos). Cada cuenta tiene su propina y su botón para cobrarla.
- **Cobro:**
  - efectivo con redondeo a $100 y cambio;
  - propina en efectivo sugerida redondeada y editable (tu decisión), con «deja el cambio de propina»;
  - tarjeta con número de aprobación;
  - pagos parciales por cuenta;
  - confirmación antes de registrar;
  - atajos F2, F3, Enter y Esc;
  - la mesa se cierra sola al quedar en $0.

Revisado por `revisor-ux`, `revisor-codigo`, `auditor-dinero` y `qa-pruebas`. Se corrigieron, entre otros:
- escribir notas hacía perder el foco en cada letra;
- el teclado del PIN se trababa con dos errores iguales seguidos;
- Enter sobre «Cancelar» registraba el pago;
- no había forma de pedir la cuenta desde el celular;
- quitar una cuenta en la división hacía caer la pantalla;
- dividir usaba el total en vez del saldo;
- el tiempo de una comanda se reiniciaba al enviar otra;
- la propina en efectivo daba totales imposibles de pagar con billetes.

**Pruebas:** 95 unitarias en `apps/pos` (contraste AA, búsqueda, formatos, y división y cobro con pruebas de propiedades). Hay además unas 185 pruebas de navegador en `tests/e2e/mockups.spec.ts`, cada una en celular y en caja. En su última corrida pasaron 370 de 371; la única falla era un error real (dos paneles abiertos), que ya quedó corregido. Por pedido tuyo, la corrida completa de las pruebas e2e se deja para el final.

**Decisiones abiertas para cuando revises:**
- «Por cobrar» va en gris; el revisor de UX propone ámbar.
- Modo oscuro automático de noche, o solo siguiendo al sistema.
- Sonido al enviar una comanda.

**Ojo para la Fase 1:** los datos de los bocetos viven en memoria y se simplifican, porque los ítems se borran y los pagos no son eventos. No son el modelo: allí todo es un evento (ADR-005). Las reglas de término y sabor de la carta (`WITH_DONENESS`, `WITH_FLAVOR`) deben pasar a la configuración del catálogo.

**Cómo verlo en tu celular y tu tablet:**

1. En la terminal, compila la app y arranca el hub:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

   Debes ver `Hub running` y una dirección como `http://192.168…:4000`.
2. En el celular, conectado al mismo Wi-Fi, abre esa dirección agregando `/mockups`. Debes ver **Bocetos del POS** con seis tarjetas.
3. Prueba el flujo del mesero: **Plano de mesas** → toca una mesa libre → toca un producto → **Enviar**. Debes volver al plano con la mesa en «En preparación».
4. Abre **Cocina y barra**, toca **Todo listo** en esa mesa y vuelve al plano: la mesa debe decir «Listo para servir».
5. En la tablet, abre **Precuenta y división** → **Partes iguales** → **Cobrar** en la cuenta 1 → **Cobrar** → **Confirmar**. Debes volver a la precuenta con «Ya pagado».
6. Toca el ícono de la luna arriba a la derecha: todo debe pasar a modo oscuro y quedarse así al recargar.

### 0.8 — Seed con la carta de La Spritzzería ✅

Comando `pnpm seed` (código en `apps/hub/src/seed`). Lee [la carta](datos/carta-la-spritzzeria.yaml) y carga en la base del hub:
- el restaurante «La Spritzzería» (sede Envigado), con la configuración del piloto (esquema `RestaurantConfig` en `packages/core/src/config.ts`);
- un salón con **25 mesas** en cuadrícula: es provisional, el plano real se dibuja con el editor (Fase 1);
- las estaciones **Cocina** y **Barra**: la comida va a cocina y las bebidas a barra;
- el impuesto **INC 8 %**, **(validar)** con el contador;
- **15 categorías y 98 productos** (los 100 platos de la carta). Según ADR-011:
  - copa y botella del Ramón Bilbao son un solo producto con dos opciones;
  - el sabor del Té Hatsu y de la Soda Hatsu es obligatorio y sin costo;
  - la hamburguesa y la Tagliata llevan el término de la carne;
- **personal de ejemplo**: Gerente, Caja, Mesero 1 a 3, Cocina y Barra, cada uno con su PIN. Son cuentas para el piloto: el restaurante pone luego los nombres reales. `pnpm seed --no-staff` no las crea.

**Reglas al volver a correrlo:**
- da siempre el mismo resultado: cada registro tiene un identificador estable y lo que ya está igual no se toca;
- solo cambia lo que cambió en la carta;
- lo que ya no está en la carta, o quedó «no disponible», se archiva (nunca se borra);
- lo que cambió una persona (con el futuro editor) se respeta;
- el impuesto se crea una sola vez: si el contador lo cambia, el seed no lo devuelve;
- cada persona conserva su PIN; quien se archive no vuelve;
- todo va en una sola transacción: si algo falla o se corta, no queda nada a medias.

Revisado por `revisor-codigo`, `qa-pruebas` (unas 50 pruebas: repetir el seed, varios hubs, cambios en la carta, procesos cortados a mitad y un pedido real con lo sembrado) y `auditor-dinero` (ningún precio se pierde ni cambia; sin decimales). Corregido, entre otros:
- los PIN se podían perder si la carga fallaba a mitad;
- un plato renombrado o quitado de la carta quedaba activo y duplicado;
- un plato «no disponible» se cargaba como vendible;
- volver a correr el seed devolvía el impuesto al 8 % aunque se hubiera cambiado;
- un sabor repetido en la carta hacía que cada corrida cambiara la base;
- la configuración aceptaba una propina sugerida por encima del 10 % (tope legal, **(validar)** con el contador) y un desglose fiscal que aún no existe.

**Queda para otras tareas:**
- `CatalogChanged` en cada cambio del catálogo, antes de validar precios copiados (`price_mismatch`, Fase 1);
- que el hub exija elegir la variante en un producto con copa y botella (Fase 1, ver [DINERO.md](DINERO.md#precio-copiado));
- los modificadores reales con precio (quitar ingredientes, adicionales), que el restaurante enviará antes de la Fase 1;
- el plano real del salón y los nombres reales del personal.

**Cómo probarlo a mano:**

1. Cierra el hub si está abierto (Ctrl+C en su ventana). El seed necesita la base solo para él.
2. Carga los datos:

```bash
pnpm seed
```

   Debes ver `Loaded La Spritzzería's data into …`, una línea por tabla (por ejemplo `products  98 new, 0 changed, 0 unchanged`) y, al final, `New PINs and passwords:` con un PIN de 4 dígitos para cada persona. Anótalos.

3. Vuelve a correr el mismo comando. Ahora todas las líneas deben decir `0 new, 0 changed` y al final `No new staff was created: everyone keeps their PIN.`
4. Si quieres probarlo sin tocar tu hub, usa una carpeta aparte: `DATA_DIR=/tmp/hub-piloto pnpm seed`.

### 0.7 — Autenticación con PIN, roles y permisos ✅

Según [ADR-008](DECISIONES.md#adr-008--inicio-de-sesión-solo-con-pin-generado-por-el-sistema) y [SYNC.md](SYNC.md#seguridad):
- **Permisos y roles** (`packages/core/src/access`): las 24 claves de permiso, los 6 roles de fábrica con la matriz de [MODELO_DATOS.md](MODELO_DATOS.md#permisos) y qué permiso pide cada tipo de evento. Pagos y cierres solo desde un dispositivo de caja.
- **Acceso en el hub** (`apps/hub/src/access`):
  - PIN de **4 dígitos** (decisión del dueño) generados al azar, únicos entre usuarios activos, guardados solo como HMAC con la clave del hub.
  - Emparejar un equipo con un código de un solo uso (5 minutos), aprobado con el PIN del administrador desde la caja.
  - Sesión con PIN; espera creciente tras errores (hasta 60 s) y aviso al administrador.
  - Comprobante de supervisor para un evento exacto.
  - Revocar un equipo.
  - API HTTP: `/api/pairings`, `/api/pair`, `/api/sessions`, `/api/sessions/close`, `/api/authorizations` y `/api/devices/:id/revoke`.
- **En cada evento**, el hub de sincronización comprueba la sesión, la firma del evento, el permiso del rol al recibirlo (o el comprobante) y el tipo de equipo.
- **Al instalar**, el hub crea el restaurante, los roles y el usuario «Administrador», y muestra su PIN una sola vez.

Criterios cumplidos, con pruebas que recorren el hub completo: un dispositivo revocado es rechazado (no lee el salón y lo nuevo que envía no entra); un mesero no puede anular sin autorización; cada autorización deja registro de quién la dio (`authorized_by_id` en el evento y el comprobante usado).

Revisado por `revisor-codigo` y `qa-pruebas` (unas 140 pruebas nuevas: la matriz completa de roles por evento, carreras de comprobantes, fuerza bruta, reinicios del hub y entradas raras a la API). Corregido, entre otros:
- **Grave:** un empleado podía alternar su propio PIN con PIN ajenos para que la espera nunca empezara y probar los diez mil PIN en minutos. Ahora un acierto no borra los fallos.
- Desde cualquier equipo de la red, cambiando de IP, se podía probar el PIN del administrador para emparejar. Ahora solo desde la caja.
- Un comprobante de supervisor servía para otro contenido del mismo evento (otro ítem, otro valor de descuento). Ahora está atado a la huella del evento exacto.
- En un celular compartido, alguien podía crear eventos a nombre del mesero anterior con su sesión ya cerrada. Ahora cada evento va firmado.
- Un mesero podía abaratar un ítem ya enviado cambiando sus modificadores. Ahora eso pide autorización.
- El trabajo hecho sin conexión antes de que archivaran a un usuario se perdía. Ahora va a cuarentena.
- El PIN del administrador podía quedar escrito en un archivo de log. Ahora, si no hay ventana, va a un archivo aparte para borrar.

Agrega la migración 2 (comprobante atado al contenido; hoy parte de la migración 1) y la dependencia `@noble/hashes` (SHA-256 en JavaScript puro, porque por HTTP el navegador no ofrece el suyo).

**Queda para otras tareas:**
- pantallas de PIN, emparejamiento con QR y administración de usuarios (0.9 y 0.10; mientras tanto, los usuarios se crean desde el código y el seed de la 0.8);
- conectar la API y la firma de eventos en la app, y la sala de sincronización por WebSocket en el hub (0.10);
- auditoría como eventos `AccionAuditada` y aviso de intentos en la pantalla de caja (Fase 1).

**Cómo probarlo a mano:**

1. Corre las pruebas:

```bash
pnpm --filter @pos/hub test
```

   Debes ver `Tests 206 passed` en verde.

2. Para ver el arranque de un hub recién instalado sin tocar los datos del tuyo (por ejemplo, los resultados de los celulares de la tarea 0.1), detén el hub si está abierto y arranca uno con una carpeta de datos aparte:

```bash
DATA_DIR=/tmp/hub-nuevo pnpm --filter @pos/hub start
```

   En la ventana debes ver `Admin (to sign in at the register):` con `Username:` (`admin`) y `Password:`, y `Hub running`. Desde la 1.15 el administrador entra con usuario y contraseña, sin PIN.

3. Detén ese hub con Ctrl+C y repite el mismo comando. Esta vez **no** debe aparecer la contraseña: se muestra una sola vez.

### 0.6 — Motor de sincronización ✅

Paquete `packages/sync`, según [SYNC.md](SYNC.md):
- **Hub** (`HubSync`): valida, detecta duplicados por id y contenido, aplica el evento a los pedidos que toca, decide rechazo, conflicto o aceptación según si el dispositivo estaba al día, numera, calcula el día operativo y guarda, un evento por transacción. `FloorSync` atiende las conexiones y difunde lo aceptado. Almacén en memoria y sobre SQLite (`@pos/sync/sqlite`).
- **Dispositivo** (`SyncClient`): guarda cada evento como pendiente, envía lotes de 100 (uno a la vez), aplica lo confirmado, avanza el cursor solo de forma contigua (pide lo que falte ante un hueco), rechaza en cascada lo que dependía de un rechazo y, si el hub se restauró, reenvía todo.
- **Conexión** (`ConnectionManager`): reconecta al instante al volver a la pantalla, abandona intentos colgados a los 4 s, descarta canales mudos (3 s tras volver, 15 s sin latidos) y reintenta con espera de 1 a 5 s.

Escenarios probados con red simulada (el hub sobre SQLite real): pedidos sin conexión en dos dispositivos, ítems al mismo pedido, misma mesa (un solo conflicto, también al reenviar), respuesta perdida, hub caído a mitad de un lote y antes de responder, reloj desfasado 5 horas, rechazo en cascada, hueco en lo recibido, hub restaurado de un respaldo, dispositivo con datos borrados, 150 eventos pendientes y dispositivo revocado (cuarentena). Además: casos borde del protocolo (mensajes fuera de orden, `pull` de varias páginas, cortes con un lote en vuelo) y una prueba de propiedades que genera cientos de historias al azar con cortes, pérdidas, duplicados y caídas del hub, y exige que al final todos vean lo mismo y nada se pierda.

Revisado por `revisor-codigo` y `qa-pruebas`; corregido, entre otros:
- al reenviar a un hub restaurado de un respaldo, el hub tomaba como distintos los eventos que el respaldo ya tenía y **se perdía un ítem**;
- un evento rechazado que se reenviaba dos veces, o uno malformado sin id, hacía fallar al hub a mitad del lote;
- un evento enorme o muy anidado podía agotar la memoria del hub;
- al cortarse y volver la conexión muy rápido, el dispositivo podía quedar con un lote que nunca se respondía;
- el dispositivo no corregía su reloj con la hora del hub;
- un dispositivo revocado seguía recibiendo los pedidos del salón;
- los eventos del mismo dispositivo contaban como "no conocidos", lo que convertía en conflicto errores que debían rechazarse.

**Queda para otras tareas:** sesiones, tokens y revocación reales (0.7); WebSocket real en el hub con límite de tamaño, almacén IndexedDB con índices y prueba Playwright con dos navegadores (0.10); foto inicial, conflictos como eventos, pedido de rescate, `affects`, bloqueo de mesas, filtros por tipo de dispositivo y proyecciones guardadas en la base para que el hub arranque rápido con años de datos (Fase 1). Ver el detalle en [SYNC.md](SYNC.md).

**Cómo probarlo a mano:** ejecuta `pnpm --filter @pos/sync test`. Debes ver todas las pruebas en verde.

### 0.5 — Núcleo de dominio: dinero y eventos del pedido ✅

En `packages/core`, el mismo código para celular, hub y nube:
- **Dinero** (`src/money/`): redondeo, reparto por mayor residuo, línea, descuentos, desglose fiscal, propina sobre la base, redondeo del efectivo y efectivo esperado de caja, tal como los define [DINERO.md](DINERO.md).
- **Eventos del pedido** (`src/events/`): los 31 tipos de la versión 1 con su esquema Zod; `validateNewEvent` devuelve los errores en español y nunca lanza.
- **Reductor** (`src/order/`): `applyEvent` aplica cada evento al estado del pedido y devuelve un `issue` cuando no puede (por ejemplo `negative_balance` o `order_split`); `orderTotals` calcula bruto, anulado, descuentos, neto, pagado y saldo.

Pruebas: los ejemplos de DINERO.md, cada regla del reductor y pruebas de propiedades (miles de casos al azar) que exigen que las partes sumen el total, que ninguna línea quede negativa y que con cualquier secuencia de eventos el reductor no falle, sea determinista y nunca deje saldo negativo. La prueba de propiedades encontró un error real (quitar un ítem sin enviar en un pedido ya pagado dejaba saldo negativo), ya corregido. Cobertura exigida: 90 % (actual: 98,8 %).

Revisado por `revisor-codigo`, `qa-pruebas` y `auditor-dinero`; corregido, entre otros: un ajuste de redondeo sin límite que permitía cerrar un pedido sin cobrar, anular un pago ya reembolsado (se devolvía dos veces), unir pedidos perdiendo descuentos, copias de ítems movidos que no coincidían con el original, eventos aplicados dos veces y acciones de cocina bloqueadas con la mesa ya pagada. Los esquemas ahora son estrictos (un campo de más se rechaza).

**Queda para la Fase 1** (con caja y turnos): diferencia de arqueo por medio, efectivo esperado de otros medios, fondo de propinas con saldo entre días e informes cruzados (por medio = por mesero = documentos DIAN).

**Cómo probarlo a mano:** ejecuta `pnpm --filter @pos/core test`. Debes ver todas las pruebas en verde y la tabla de cobertura sin el mensaje `ERROR: Coverage`.

### 0.4 — Base de datos y migraciones ✅

Paquete `packages/db`: migración inicial con las tablas de la Fase 0 de [MODELO_DATOS.md](MODELO_DATOS.md), sobre el SQLite incluido en Node ([ADR-012](DECISIONES.md#adr-012--base-del-hub-sqlite-incluido-en-node-tablas-estrictas-y-migraciones-en-código)). El hub abre la base y aplica las migraciones al arrancar.

Lo que hace cumplir la propia base:
- montos y tarifas enteros y dentro de rango (un decimal o un negativo se rechazan);
- eventos que no se pueden editar ni borrar;
- un PIN único entre usuarios activos;
- claves foráneas activas.

- el catálogo no se borra (se archiva) y archivar un usuario libera su PIN;
- un `INSERT OR REPLACE` tampoco puede reescribir eventos, y la secuencia es contigua;
- un solo hub por carpeta de datos (apertura exclusiva).

Las pruebas además exigen que toda tabla esté clasificada en una categoría y que las de catálogo tengan las columnas comunes. Incluyen un proceso que muere a mitad de una transacción: al reabrir no queda nada a medias.

**Queda para la 0.6:** la cola de salida y el cursor viven en IndexedDB del dispositivo (no en esta base); la unicidad del número de pedido del día se aplica al asignarlo.

**Cómo probarlo a mano:**

1. Ejecuta `pnpm --filter @pos/db test`. Debes ver todas las pruebas en verde.
2. Inicia el hub (`pnpm --filter @pos/app build && pnpm --filter @pos/hub start`). La primera vez debe decir `Database updated to version 1.`; las siguientes, `Database at version 1.`
3. La base queda en `apps/hub/data/pos.sqlite`.

### 0.3 — Documentos vivos ✅

- [DECISIONES.md](DECISIONES.md): ADR-001 a ADR-011, con alternativas descartadas y lo que queda **(validar)** con el contador o el proveedor DIAN.
- [MODELO_DATOS.md](MODELO_DATOS.md): entidades por fase, tipos (todo entero), una sola tabla de eventos, catálogo de eventos v1, matriz de permisos por rol y configuración del restaurante.
- [SYNC.md](SYNC.md): protocolo dispositivo ↔ hub (modo normal conectado, sin conexión como respaldo), rechazos, cuarentena y conflictos, seguridad de sesiones y PIN, fallas, y 14 escenarios de aceptación para la 0.6.
- [DINERO.md](DINERO.md): fórmulas exactas de descuentos, desglose fiscal, propina, división, pagos, efectivo, caja y fondo de propinas, con la lista de pruebas para la 0.5.

Revisado dos veces por `revisor-codigo` y `auditor-dinero`; sus hallazgos están incorporados.

**Decisiones del dueño en esta tarea:** propina sugerida sobre la base sin INC; propinas en un fondo común; efectivo redondeado a $100; propinas de tarjeta pagadas desde caja o acumuladas según el día; sin conexión es solo un respaldo.

**Pendiente de validar con el contador y el proveedor DIAN** (no bloquea la Fase 0): ver "Pendiente de validar" en ADR-004.

**Cómo revisarlo:** abre los cuatro documentos en GitHub (cuando el repositorio esté subido) o en el editor; los diagramas se ven en GitHub.

### 0.2 — Monorepo, herramientas y CI ✅

Monorepo pnpm + Turborepo con `apps/pos`, `apps/hub` y `packages/core`; Biome, TypeScript estricto, Vitest, Playwright y GitHub Actions (`.github/workflows/ci.yml`).

**Cómo probarlo a mano:**

1. En la carpeta del proyecto, ejecuta `pnpm install` y luego `pnpm check`. Debes ver `Tasks: 6 successful, 6 total` al final.
2. Ejecuta `pnpm test:e2e`. Debes ver `62 passed` y `2 skipped`.
3. Ejecuta `pnpm --filter @pos/app build && pnpm --filter @pos/hub start`. Debes ver `Hub running` y una o más direcciones `http://192.168…:4000`.
4. Abre esa dirección en el navegador del computador. Debes ver "POS" y el indicador verde **✓ Conectado al hub**.
5. Detén el hub con `Ctrl+C`. En unos 3 segundos el indicador cambia a rojo **✕ Sin conexión con el hub**.

Las pruebas e2e compilan la app en `.e2e/app` y guardan datos en `.e2e/data`, para no tocar un hub de desarrollo que esté sirviendo a celulares reales.

El CI de GitHub corre cuando el repositorio se suba a GitHub (pendiente: se verificará en la primera corrida).
