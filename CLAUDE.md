# Faro: POS para restaurantes (Colombia)

**Faro** es un POS para restaurantes de servicio a la mesa, pensado para venderse a muchos restaurantes (ADR-014). Documentos:

- `docs/BRIEF.md`: brief completo del proyecto.
- `docs/DECISIONES.md`: decisiones de arquitectura y de negocio (ADR), con alternativas y evidencia.
- `docs/MODELO_DATOS.md`: entidades, tipos, eventos del pedido y categorías de sincronización.
- `docs/SYNC.md`: protocolo de sincronización dispositivo ↔ hub ↔ nube.
- `docs/DINERO.md`: fórmulas exactas de todo cálculo de dinero y las pruebas que deben cubrirlas.
- `docs/KPIS.md`: fórmulas de los reportes (ventas, medios, meseros, productos, anulaciones, cierre Z).
- `docs/ROADMAP.md`: estado de cada tarea y cómo probarla a mano.
- `docs/PUESTA_EN_MARCHA.md`: pasos para dejar Faro funcionando en un restaurante, del PC de caja al panel del dueño.
- `docs/GLOSARIO.md`: el nombre en inglés de cada término del dominio, para el código.
- `docs/PLANO_3D.md`: las alternativas que se compararon para el plano en 3D, con fuentes y mediciones.
- `apps/pos/PRODUCT.md` y `apps/pos/DESIGN.md`: qué es el producto para quien diseña, y su sistema visual.

**Arquitectura** ([ADR-016](docs/DECISIONES.md#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local)): la base oficial es **Postgres en Neon** (API en Cloudflare Workers). El PC de caja (el hub, SQLite) es el **puente local**: atiende a los equipos y las impresoras del local, sube cada evento a la nube al instante y, sin internet, lo encola y lo sube al volver.

Antes de cambiar el modelo, la sincronización o una regla de negocio, leer el ADR correspondiente; si la decisión cambia, actualizar el ADR.

Restaurante piloto (primer cliente): **La Spritzzería** (Envigado). Su carta real está en `docs/datos/carta-la-spritzzeria.yaml`. Todos los restaurantes ven Faro con el mismo look & feel: no hay marca por restaurante (ADR-024).

## Convenciones

- **Idioma** ([ADR-010](docs/DECISIONES.md#adr-010--idioma-código-y-commits-en-inglés-interfaz-y-documentación-en-español)): el **código y los mensajes de commit van en inglés**: identificadores, archivos, tablas y columnas, rutas de la API, tipos de evento (`ItemVoided`, `OrderOpened`), comentarios y títulos de las pruebas. Cada término del dominio tiene un solo nombre en inglés, fijado en `docs/GLOSARIO.md` (pedido → `order`, mesa → `table`, caja → `register`, turno → `shift`, precuenta → `preBill`…). La **interfaz, lo que se imprime, los mensajes al usuario, la documentación y la conversación van en español**.
- **Dinero**: pesos enteros en todo el sistema. Los decimales solo existen dentro del cálculo fiscal DIAN, con aritmética exacta. Repartos por mayor residuo. Toda fórmula sigue `docs/DINERO.md`.
- **IDs**: ULID generados en el dispositivo.
- **Nada se borra** en entidades transaccionales: se anula con motivo, usuario y dispositivo.
- **Todo cambio de un pedido es un evento** append-only con usuario, dispositivo y hora.
- **Persistir antes de mostrar**: una operación se muestra como hecha solo después de guardarse localmente.
- **Nada tributario cableado**: tarifas, redondeos y reglas DIAN son configurables y quedan marcados para validar con contador.
- El usuario no es desarrollador de despliegue: todo lo que deba hacer él va en pasos numerados con lo que debe ver en pantalla.

## Flujo de trabajo

Los subagentes del proyecto están en `.claude/agents/`.

| Subagente | Cuándo usarlo |
|---|---|
| `revisor-codigo` | Al terminar **cada** tarea, antes del commit. Revisa los cambios buscando errores, seguridad y desorden. Solo lectura. |
| `qa-pruebas` | Al terminar **cada** tarea, antes del commit. Escribe y ejecuta pruebas (Vitest, Playwright, cortes de red y caída del hub) y devuelve solo lo que falló. |
| `auditor-dinero` | Cuando una tarea toque dinero: totales, impuestos, descuentos, divisiones, propinas, redondeos, caja o conciliación de datáfonos. Solo lectura. |
| `revisor-ux` | Cuando una tarea agregue o cambie pantallas o componentes de interfaz. Revisa contra la sección 5 del brief. Solo lectura. |
| `investigador-integraciones` | Antes de escribir código de integración con Bold, Redeban, el proveedor DIAN u otro servicio externo. Resume la documentación oficial en `docs/integraciones/`. |

### Regla al terminar cada tarea

1. Pasar el trabajo por `revisor-codigo` y `qa-pruebas`, en paralelo.
2. Si la tarea toca dinero, pasarlo también por `auditor-dinero`. Si toca pantallas, por `revisor-ux`.
3. Corregir lo que encuentren (o dejar registrado en `docs/ROADMAP.md` por qué no se corrige).
4. Confirmar que `pnpm check` pasa.
5. Hacer un commit con un mensaje claro en inglés: qué cambió y por qué.
6. Actualizar `docs/ROADMAP.md` con el estado de la tarea y cómo probarla manualmente.

No hacer push ni abrir PR sin que el usuario lo pida.

## Estructura

Monorepo con pnpm workspaces y Turborepo. TypeScript estricto en todo.

| Carpeta | Qué contiene |
|---|---|
| `apps/pos` (`@pos/app`) | App React + Vite + Tailwind que usan meseros, caja y KDS en el navegador. `src/ui`: design system de Faro (un solo look & feel, ADR-024; tokens en `styles.css`; logo, botones, panel lateral, avisos con Deshacer en `toasts.tsx`, teclado PIN, búsqueda tolerante). `src/panel` (entrada `panel.html`, compila a `dist-panel`): el panel del dueño en la nube, contrato en `docs/PANEL.md`; `PanelActions.tsx`: las acciones a distancia (solicitudes de autorización, agotar, cerrar sesiones y bloquear, ADR-020); `PanelEdit.tsx` y `editing.ts`: «Más → Editar», la carta, el plano y las reglas de caja editadas en la nube con los editores de la caja (ADR-021); `PanelInventory.tsx`: insumos, recetas y bodegas (ADR-022). `src/mockups`: bocetos navegables de la tarea 0.9 (datos en memoria, no son el modelo de la Fase 1). `src/floor`: la app de operación (entrar con PIN o con usuario y contraseña, plano de mesas, pedido, «Pedidos en cocina» y la pantalla de cocina, la cuenta (precuenta, dividir y cobrar), la caja y los reportes, editor de la carta y del plano, personal y roles, cocina e impresoras, caja y pagos) sobre IndexedDB (Dexie) y la sincronización con el hub (`Floor` en `engine.ts`). `plan3d`: el plano del salón en 3D con Three.js, en un archivo aparte (ADR-025). `editing.tsx`: de dónde leen y guardan los editores (el hub en la caja, la nube en el panel); `EditLock.tsx`: los editores en solo lectura sin internet (tarea 1.11b) |
| `apps/hub` (`@pos/hub`) | Servidor local (Fastify) que corre en el PC de caja: sirve la app y la API en la red local. En `src/access`: entrar con PIN o con correo y contraseña sin emparejar (ADR-019), sesiones, comprobantes de supervisor, revocación, y personal y roles dinámicos (`staff.ts`) (ADR-008 y ADR-013). `src/sync.ts`: WebSocket de eventos; `src/catalog.ts` y `src/catalog-editing.ts`: leer y editar la carta; `src/prices.ts`: historial del catálogo y revisión del precio copiado (`price_mismatch`). `src/printing` (con `held-money.ts`: el dinero en cuarentena de un pedido, que frena lo demás hasta resolverlo): comandas por estación y precuentas, cola de impresión con reintentos y respaldo, API de impresoras, pantallas de cocina, medios de pago y datáfonos, e impresora de prueba (ADR-015). `src/reports`: el informe de un período y el cierre Z impreso al cerrar la caja (`docs/KPIS.md`). `src/setup`: la instalación de un PC de caja nuevo con la cuenta de Faro (entrar, elegir sede, bajar la copia y los eventos de la nube, ADR-018); `src/cloud/copy.ts`: la copia de la sede que sube a la nube; `src/cloud/channel.ts` y `remote-reporter.ts`: el canal nube → hub (WebSocket al Durable Object de la sede) y los resultados que suben; `src/remote`: las acciones del panel en el local (agotar, cerrar sesiones, bloquear y autorizar a distancia, ADR-020); `src/cloud/records.ts`: la bajada de los registros de la nube (carta, configuración, personal, plano) y la edición a través de la nube, y `src/records`: correr las reglas de edición en el hub (ADR-021). `installer/`: el instalador de Windows (NSIS), el servicio (WinSW) y el hub en un solo archivo (esbuild), tarea 1.13 |
| `apps/cloud` (`@pos/cloud`) | La nube (ADR-016): API en Cloudflare Workers (`src/worker.ts`, `wrangler.jsonc`) sobre Postgres en Neon por Hyperdrive con `pg`. `src/migrations.ts`: esquema Postgres con seguridad por fila por restaurante (rol `faro_data`); `src/cloud.ts`: restaurantes, registro de hubs con código de un solo uso, credenciales y recepción de eventos sin duplicar; `src/members.ts`: las cuentas de las personas vistas desde cada PC de caja (ADR-019); `src/api.ts`: rutas HTTP; `src/accounts.ts`: cuentas con correo y su acceso a restaurantes y sedes; `src/copies.ts` y `src/bootstrap.ts`: la copia de cada sede y lo que baja un PC de caja nuevo; `src/snapshots.ts`, `src/reports.ts` y `src/panel.ts`: instantáneas del hub, reportes con el mismo código del hub y entrada y rutas del panel del dueño (que el Worker sirve con Static Assets); `src/hub-channel.ts` y `src/remote.ts`: el Durable Object `HubChannel` por sede (el canal nube → hub) y los comandos y solicitudes de autorización del panel (ADR-020); `src/records.ts`, `src/copy-import.ts` y `src/photos.ts`: los registros de la nube como dueña de la carta, la configuración, el personal y el plano (edición con concurrencia optimista, bajada a los hubs, la copia de antes convertida en registros) y las fotos en R2 (ADR-021). `src/stock-queue.ts` y `src/consumption.ts`: qué pedidos faltan por descontar (se anota al recibir los eventos) y el descuento de sus insumos, que se calcula después de responder (ADR-022, 2.3); `src/after.ts`: lo que sigue a la respuesta, con un límite de tiempo. `src/sign-in-failures.ts`: los intentos fallidos de entrar que suben los PC de caja, para el panel. Las migraciones de la nube son la 1 a la 5, la 8 (registros y fotos, 1.11b), la 9 (`report_days`, 1.11c-3), la 10 (`sign_in_failures`), la 12 (`faro_settings`, el WhatsApp de soporte), la 13 (el inventario) y la 14 (lo que gastan los pedidos y `stock_queue`); la 6, la 7 y la 11 no existen. `src/inventory.ts`: el libro de existencias (`stock_movements`) y lo que lee el panel; sus registros no bajan a los hubs (ADR-022). Las pruebas corren contra PGlite (Postgres embebido). Investigación oficial en `docs/integraciones/neon-cloudflare.md` |
| `packages/core` (`@pos/core`) | Lógica de negocio compartida, sin dependencias de navegador ni de Node: dinero (`src/money`), esquemas de eventos (`src/events`), reductor del pedido (`src/order`) permisos, roles y firma de eventos (`src/access`), el protocolo de los comandos nube → hub (`src/remote`) las reglas de edición de la carta, la configuración y el personal que usan la nube y el hub, y las del inventario, solo de la nube (`src/records`), y existencias, promedio, costo, margen y lo que gasta un pedido (`src/inventory`, ADR-022) |
| `packages/sync` (`@pos/sync`) | Sincronización dispositivo ↔ hub: `HubSync` y `FloorSync` (hub), `SyncClient` y `ConnectionManager` (dispositivo), almacén del hub sobre SQLite en `@pos/sync/sqlite` |
| `packages/printing` (`@pos/printing`) | La comanda, la precuenta y el cierre Z en papel: líneas al ancho de la impresora (58/80 mm), tildes por tabla de caracteres y bytes ESC/POS; también lee ESC/POS como texto para las pruebas |
| `packages/db` (`@pos/db`) | Esquema SQLite, migraciones y la interfaz `SqliteDatabase`; `@pos/db/node` abre la base con `node:sqlite` (solo Node) |
| `tests/e2e` | Pruebas Playwright de punta a punta (celular Android y caja) |
| `docs/` | Brief, decisiones, roadmap, modelo de datos y datos del piloto |

Los paquetes internos se consumen como código fuente TypeScript (`exports` apunta a `src/index.ts`); no se compilan por separado. Paquetes nuevos (`ui`, `dian`, `payments`) se crean en la tarea que los necesita, no antes.

## Comandos

Requiere Node 24 (`.nvmrc`) y pnpm por corepack (`corepack enable pnpm`). En una terminal nueva: `nvm use 24` antes de cualquier comando.

| Comando | Qué hace |
|---|---|
| `pnpm install` | Instala dependencias |
| `pnpm dev` | Levanta hub (puerto 4000) y app (Vite) en modo desarrollo |
| `pnpm --filter @pos/app build && pnpm --filter @pos/hub start` | Compila la app y la sirve desde el hub, como en el restaurante. Imprime las IP para abrir desde el celular |
| `pnpm check` | Lint y formato (Biome), tipos y pruebas unitarias. Debe pasar antes de cada commit |
| `pnpm format` | Corrige formato y orden de imports |
| `pnpm test` | Pruebas unitarias (Vitest) de todos los paquetes; en `@pos/core` exige 90 % de cobertura |
| `pnpm test:e2e` | Pruebas Playwright; compila la app y levanta el hub en el puerto 4100 |
| `pnpm seed` | Carga en la base del hub los datos de La Spritzzería (carta, salón, personal de ejemplo: Caja y Reportes con correo de ejemplo y contraseña temporal, un Supervisor y tres meseros con PIN). Con el hub cerrado; se puede repetir sin duplicar. `--no-staff` omite las cuentas de ejemplo |
| `pnpm --filter @pos/hub test-printer [puerto]` | Una impresora de red de mentira (puerto 9100 por defecto) que muestra en la ventana cada comanda que recibe. Para probar sin papel |
| `pnpm --filter @pos/cloud migrate` | Crea o pone al día las tablas de la base de Neon. Pide la cadena de conexión del rol dueño sin mostrarla (o la toma de `DATABASE_URL`) |
| `CLOUD_URL=… pnpm --filter @pos/cloud admin restaurant \| code \| revoke <hub>` | Administración de la nube: sube a la nube el restaurante del hub de este equipo, da un código para registrar su PC de caja o revoca uno. Pide el token de administración sin mostrarlo |
| `CLOUD_URL=… pnpm --filter @pos/cloud admin new-restaurant "<nombre>" \| account <correo> "<nombre>" [restaurante] \| reset-password <correo>` | Cuentas de Faro (ADR-018): crea un restaurante vacío, la cuenta con correo de su dueño (muestra una vez la contraseña temporal) o una contraseña temporal nueva si la olvidó |
| `CLOUD_URL=… pnpm --filter @pos/cloud admin support-whatsapp "<número>" \| none` | Pone (o quita con `none`) el WhatsApp de soporte de Faro: el botón «Escribir a Faro por WhatsApp» donde las pantallas dicen «avisa a Faro». Pide el token de administración sin mostrarlo |
| `pnpm --filter @pos/cloud run deploy` | Publica el Worker `faro-api` en Cloudflare con wrangler (lleva `run` porque `pnpm deploy` es otro comando de pnpm) |
| `cd apps/cloud && npx wrangler@4.149.0 r2 bucket create faro-photos` | Crea, una sola vez, el bucket privado de R2 de las fotos de la carta (binding `PHOTOS`, tarea 1.11b) |
| `pnpm --filter @pos/hub installer` | Arma el instalador de Windows del hub (`apps/hub/installer/dist/Faro-PC-de-caja-<versión>.exe`, ADR-003). Requiere `makensis` (`brew install makensis`); baja Node para Windows y WinSW con su huella fijada |
| `FARO_SETUP=cloud` | Al arrancar el hub sin restaurante, abre la instalación con la cuenta de Faro (tarea 1.12): entrar con el correo, elegir la sede y bajar sus datos de la nube. El instalador de Windows lo pone solo |
| `pnpm test-register` | Un PC de caja de pruebas en el Mac (puerto 4200, datos en `~/Library/Application Support/Faro/test-register`), que se instala desde la nube con la cuenta de Faro como uno nuevo; para el restaurante «Faro Pruebas», no para el piloto. `pnpm --filter @pos/hub test-register seed` le carga la carta, el plano y el personal de ejemplo (con la caja cerrada). Ver `docs/PUESTA_EN_MARCHA.md` |
| `pnpm reset-admin` | Da una contraseña nueva al administrador (si la olvidó) y la muestra una vez. Con el hub cerrado. Si el administrador ya entra con correo, su contraseña es la de Faro: se restablece con `admin reset-password` |

Biome no formatea los archivos Markdown (están excluidos en `biome.json`).

Base de datos: los cambios de esquema van en una migración **nueva** en `packages/db/src/migrations/` (nunca se edita una publicada; hoy hay diez: `0001_initial.ts`, `0002_event_verdict.ts`, `0003_cloud_setup.ts`, `0004_email_sign_in.ts`, `0005_local_recovery.ts`, `0006_remote_actions.ts`, `0008_sign_in_failures.ts`, `0009_cloud_records.ts`, `0010_tip_pool_carried.ts` y `0011_phase1_closing.ts`; la 0007 no existe: el que aplica las migraciones acepta números salteados, y una que llegue con un número libre se aplica una vez, aunque ya estén las siguientes), con la tabla agregada a su categoría en `packages/db/src/schema.ts`. Las tablas van en plural y en inglés (`orders`, `order_items`, `dining_tables`). Toda tabla es `STRICT`.

Las dependencias que ejecutan scripts al instalarse deben aprobarse con `pnpm approve-builds <paquete>`; quedan en `allowBuilds` de `pnpm-workspace.yaml`.
