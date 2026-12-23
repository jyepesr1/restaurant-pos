# Decisiones de arquitectura

Cada decisión dice qué se decidió, por qué, qué alternativas se descartaron y qué evidencia la respalda. Las decisiones que dependen del contador o de un proveedor quedan marcadas **(validar)**.

---

## ADR-001 · Los dispositivos abren la app por la IP del hub, con HTTP y sin instalar nada

**Fecha:** 23-oct-2026 · **Estado:** aceptada · **Tarea:** Fase 0.1

### Decisión

- Meseros, caja y KDS abren la app en el navegador con la dirección del hub en la red local (`http://<IP del hub>:4000`). No se instala nada en los dispositivos.
- El primer acceso es con un QR que muestra la caja; después, un acceso directo en la pantalla de inicio.
- Condiciones en cada restaurante: **IP fija del hub** (reserva en el router) y **Wi-Fi solo para el personal**, porque con HTTP el tráfico va sin cifrar.
- La caja corre en el mismo PC del hub (`localhost`), que el navegador sí considera seguro.

### Por qué

El dueño pidió explícitamente que nadie tenga que instalar nada y que sea rápido de usar. La app del navegador por IP cumple con eso y la prueba en celulares reales confirmó que lo esencial funciona.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| App nativa (Capacitor) | Exige instalar en cada equipo. Queda como opción futura solo si el piloto la pide (avisos con el celular bloqueado). |
| HTTPS con certificado real + DNS local | Exige configurar el DNS del router en cada restaurante; sin internet el nombre no resuelve. |
| Opción de Chrome "tratar origen como seguro" | Solo Chrome, equipo por equipo; no sirve para producción. |

### Evidencia (prueba del 23-oct-2026, hub en el Mac, mismo Wi-Fi)

Herramienta: pantalla **Diagnóstico del dispositivo** (`/diagnostics`).

| | Android Mesero 1 (Chrome 155) | iPhone Caja (Safari 27.0.1) |
|---|---|---|
| Abre por IP y funciona | ✅ | ✅ |
| Datos locales (IndexedDB) | ✅ | ✅ |
| Tiempo de respuesta | 27 ms típico, 430 ms máx. | 11–17 ms |
| Vibración | ✅ | ✕ (Safari no la permite) |
| Notificaciones, pantalla encendida, instalar | ✕ (esperado por HTTP) | ✕ (esperado por HTTP) |
| Almacenamiento persistente (`navigator.storage.persist`) | ✕ (requiere HTTPS) | ✕ (requiere HTTPS) |
| Conexión con la página oculta (pantalla bloqueada, según quien probó) | **Se corta ~5 s después de ocultarse**, siempre (5 de 5: 4,8–5,2 s); al volver llega además otro cierre | Se corta; Safari avisa el cierre **al volver** |
| Página descartada por el navegador | No, ni tras 12 min bloqueado | No, ni tras 17 min bloqueado |
| Reconexión al volver | 2–4 s con la versión vieja (un caso de 30 s); **la versión corregida no se ha probado en Android** | 24 ms; 1,4 s cuando el cierre llegó justo después de volver |
| Reloj del equipo frente al hub | **~59 s atrasado** (¹) | No medido |

(¹) No está en el archivo de resultados: sale de comparar la hora en que el hub registró la carga de la página (registro del hub) con la hora del evento «carga» según el celular. La herramienta todavía no mide el desfase sola.

Notas sobre la prueba:
- Las versiones salen del navegador: el user agent de Chrome siempre dice «Android 10» y el de Safari congela la versión de iOS, así que no son la versión real del sistema.
- La herramienta registra que la página se ocultó, no si fue por bloquear la pantalla o por cambiar de app; según quien probó, fue bloqueando la pantalla.
- El Android usó la primera versión de la herramienta (no se recargó la página); el iPhone, una versión intermedia. El comportamiento de los navegadores medido es válido; los tiempos de reconexión del Android son anteriores a la corrección.
- Las pruebas automáticas recompilaban la app en la misma carpeta que servía el hub; ya usan su propia carpeta (`.e2e/`).

### Consecuencias para el diseño

1. **La conexión se pierde cada vez que se bloquea la pantalla**, en Android y en iPhone. La app no puede depender de estar conectada en segundo plano: al volver a la pantalla debe reconectar **de inmediato** (también si el cierre llega justo después de volver) y ponerse al día desde su último número de evento. Objetivo: menos de 1 s (cumplido en iPhone; falta confirmarlo en Android).
2. **Nunca ordenar por el reloj del dispositivo.** El orden de los eventos lo da el número de secuencia del hub; la hora del dispositivo es solo informativa.
3. **El navegador no descartó la página** en bloqueos largos, así que el estado en memoria suele sobrevivir; igual todo se persiste en IndexedDB antes de mostrarse como hecho.
4. **Los datos locales no son permanentes.** Sin HTTPS no se puede pedir almacenamiento persistente, así que el navegador puede borrar IndexedDB si le falta espacio, y Safari borra los datos de sitios que no se abren en varios días. Por eso **el hub es la fuente de verdad** y el celular solo guarda una copia de trabajo: cada evento se muestra como hecho al guardarse en el celular, pero se sigue reenviando al hub hasta que este lo confirme, y el celular avisa si tiene eventos sin confirmar.
5. **Sin avisos con el celular bloqueado** (sin notificaciones del sistema por HTTP). El aviso de "pedido listo" funciona solo con la app abierta; en iPhone, sin vibración.
6. **Sin service worker** (requiere HTTPS): si el hub está caído y el usuario cierra la app o el navegador la descarta, no vuelve a abrir hasta que el hub responda. Se acepta: lo normal es estar conectado al hub, y el modo sin conexión es solo un respaldo para caídas de la red (aclaración del dueño).
7. **Pendiente:** confirmar en Android la reconexión de menos de 1 s con la versión corregida, y repetir con el hub en el PC de caja (Windows 11) cuando exista el instalador del hub (Fase 1); la prueba con el hub en el Mac ya valida la parte del navegador.

---

## ADR-002 · Monorepo TypeScript con la lógica de negocio compartida

**Fecha:** 23-oct-2026 · **Estado:** aceptada · **Tarea:** Fase 0.2

### Decisión

- Un solo repositorio con pnpm workspaces y Turborepo. TypeScript estricto en todo (Node 24 LTS, TypeScript 7).
- `apps/pos` (app del navegador para meseros, caja y KDS), `apps/hub` (servidor local), `packages/core` (lógica de negocio pura, sin dependencias de navegador ni de Node).
- Los paquetes se crean en la tarea que los necesita (`ui`, `sync`, `db`, `printing`, `dian`, `payments`, `apps/cloud`), no antes.
- Herramientas: Biome (lint y formato), Vitest (unitarias), Playwright (de punta a punta, perfiles celular Android y caja), GitHub Actions.

### Por qué

La misma función que aplica un evento al estado de un pedido debe correr idéntica en el celular (para mostrarlo al instante), en el hub (autoridad) y en la nube (reportes). Un solo lenguaje y un solo paquete `core` lo garantizan.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Hub en Go o Rust | Un binario más robusto, pero duplica la lógica de negocio en dos lenguajes. |
| Nx | Más pesado que Turborepo para este tamaño. |
| ESLint + Prettier | Dos herramientas y más lentas; Biome hace ambas cosas. |

---

## ADR-003 · El hub es un servicio de Windows en el PC de caja

**Fecha:** 23-oct-2026 · **Estado:** aceptada · **Tarea:** Fase 0 (instalador en Fase 1)

### Decisión

- El hub es un proceso Node (Fastify + WebSocket + SQLite) instalado como **servicio de Windows** en el PC de caja del restaurante (Windows 11 en el piloto). Arranca con el equipo y no depende de ninguna ventana abierta.
- La caja usa la misma app en Chrome o Edge en modo aplicación sobre `localhost`.
- El cajón monedero se abre con un comando ESC/POS a la impresora; las impresoras USB se usan por la cola de Windows en modo RAW.
- Requisitos del equipo: sin suspensión, Windows Update fuera del horario de servicio y, **recomendado antes del piloto, una UPS** para el PC de caja, el router y las impresoras (hoy no hay).

### Por qué

Si el hub cae, el salón se detiene (no imprimen comandas ni llega nada al KDS). Un servicio sobrevive a que cierren la ventana y arranca solo.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Electron | Si el cajero cierra la ventana, se cae el salón. Se revisa solo si un periférico lo exige. |
| Tauri | Su backend es Rust; correr Node exige un proceso aparte, sin beneficio. |
| Mini-PC dedicado | Más robusto, pero el dueño eligió usar el PC de caja actual. |

### Riesgo abierto

Un corte de luz sin UPS apaga todo el salón. SQLite en modo WAL protege la base, pero no la operación.

### Cómo se instala (tarea 1.13, 8-nov-2026)

- **Un instalador `.exe` (NSIS)** que se arma en macOS o Linux con `pnpm --filter @pos/hub installer`. Lleva la app compilada, el hub en un solo archivo (esbuild) y el **Node oficial para Windows**, con su versión y su huella SHA-256 fijadas en `apps/hub/installer/build.ts`. `node:sqlite` viene en Node, así que no hay módulos nativos que compilar.
- **El servicio lo maneja WinSW 2.12** (`faro-hub.exe` con `faro-hub.xml`): arranca con Windows sin que nadie inicie sesión, se reinicia solo si se cae (a los 5, 10 y 30 s) y guarda registros rotativos en `ProgramData\Faro\logs`. Para detenerlo manda Ctrl+C, que Node recibe como SIGINT: el hub termina lo que imprime y cierra la base.
- **Programa en `Program Files\Faro` y datos en `ProgramData\Faro\data`.** La carpeta de datos queda solo para Windows (SYSTEM) y los administradores, porque guarda la llave de los PIN y la credencial de la nube. Desinstalar no la borra; instalar encima es la actualización.
- **El firewall** deja entrar al puerto 4000 solo desde la red local, en cualquier perfil de red: el Wi-Fi del local suele quedar marcado como público.
- **La caja abre Faro en Edge con `--app`** (una ventana sin barra de direcciones), desde el escritorio y, si se elige, al iniciar sesión. Cerrar esa ventana no apaga el hub.
- **Datos de otro PC de caja:** el instalador puede traer la carpeta de datos de otro equipo (la base, la llave de los PIN, la identidad del hub, la conexión a la nube y las fotos), nunca los archivos con PIN o contraseñas. El equipo viejo no debe volver a abrir Faro con esos datos.
- **Decisiones del dueño para el piloto:** el instalador **no lleva firma digital** (Windows muestra «Windows protegió su PC» una vez; la firma se compra antes de vender a otros restaurantes) y **las versiones nuevas se instalan a mano** con el instalador nuevo, después del cierre. Actualizar solo desde la nube queda para después.
- **Impresoras USB** por la cola de Windows en modo RAW, desde PowerShell con la API de impresión de Windows (sin módulos nativos). Si la impresora está apagada, Windows guarda el trabajo y lo imprime al volver: Faro lo cuenta como impreso y no usa la de respaldo.
- **El cajón monedero** se abre solo al cobrar en efectivo, con un pulso ESC/POS a la impresora donde está conectado. Abrirlo sin venta, con registro, queda para una tarea aparte.

| Alternativa | Por qué no |
|---|---|
| node-windows o NSSM | node-windows también usa WinSW por dentro, con más piezas; NSSM no tiene versiones nuevas desde 2017. |
| Inno Setup o MSI (WiX) | Solo se arman en Windows; NSIS se arma desde el Mac donde se desarrolla. |
| Node empaquetado en un solo `.exe` (SEA) | Sigue en desarrollo activo en Node 24 y agrega un paso de armado; el Node oficial al lado del archivo es más simple. |

---

## ADR-004 · Dinero en pesos enteros; decimales solo dentro del cálculo fiscal

**Fecha:** 23-oct-2026 · **Estado:** aceptada · **(validar)** con contador y proveedor DIAN

### Decisión

- **Todo monto operativo es un entero de pesos**: precios, totales, descuentos en valor, pagos, propinas, base de caja, arqueos y reportes. Nunca `number` con fracciones.
- **Porcentajes en puntos básicos enteros** (1 % = 100; 8 % = 800): tarifas de impuesto, descuentos y propina sugerida.
- **Repartos por mayor residuo**: al dividir una cuenta, un ítem compartido o prorratear un descuento, las partes suman exactamente el total ($100.000 ÷ 3 = 33.334 + 33.333 + 33.333).
- Los precios de carta **incluyen el impuesto** (INC en el piloto, confirmado en la carta de La Spritzzería).
- El desglose fiscal (base gravable e impuesto, que la DIAN pide con 2 decimales) se calcula **solo al generar el documento electrónico**, con enteros escalados en **centésimas de peso**, y no cambia lo que paga el cliente.
- Tarifas, reglas de redondeo y qué entra en la base son configurables, nunca cableadas. La propina va fuera de la base gravable.

### Por qué

El peso colombiano no usa centavos en la operación; los flotantes generan descuadres. El desglose de un precio con impuesto incluido sí produce fracciones, así que se aísla en el módulo fiscal.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Centavos en todo el sistema | Nadie ve ni cobra centavos; complica toda la operación por un cálculo que solo necesita el documento DIAN. |
| `number` con decimales o librería decimal en todo | Riesgo de flotantes y de redondeos inconsistentes entre pantallas y reportes. |

### Reglas de cálculo

Las fórmulas exactas, con ejemplos y la lista de pruebas de la tarea 0.5, están en [DINERO.md](DINERO.md). Resumen:

| Tema | Regla |
|---|---|
| Desglose fiscal | En centésimas, por línea neta: `base = redondeo(neto × 100 × 10000 / (10000 + tarifa))`, `impuesto = neto × 100 − base`. El impuesto del ítem se copia al venderlo. |
| Descuentos | En pesos con impuesto incluido, fijados al aplicarse; el del pedido se reparte por mayor residuo sobre el neto de las líneas; ninguna línea queda negativa. |
| División | Montos fijos en el evento, calculados sobre el saldo; lo agregado después va a "sin asignar". |
| Propina sugerida | 10 % sobre la base sin INC, neta de descuentos, con un solo redondeo (decisión del dueño). Va a un fondo común. |
| Efectivo | El pago que deja el saldo en 0 se redondea a $100 (al más cercano; la mitad a favor del cliente); la diferencia queda en `rounding_adjustment` (decisión del dueño). |
| Redondeo | A la mitad hacia arriba, configurable. Todo con enteros y `BigInt`, un solo redondeo por cálculo. |

### Pendiente de validar

Con el contador y el proveedor DIAN: granularidad del desglose (línea o documento); si el impuesto calculado como diferencia (que a veces difiere en 1 centésima de base × tarifa) es aceptado; trato fiscal de cortesías y descuentos al pedido; cómo va un ítem compartido (1/3 de botella) en el documento; si la propina aparece en el documento y su tope legal; cómo se informa el redondeo del efectivo.

---

## ADR-005 · Los pedidos son eventos que solo se agregan; nada se borra

**Fecha:** 23-oct-2026 · **Estado:** aceptada

### Decisión

- Todo cambio de un pedido (abrir, agregar, enviar a cocina, anular, mover, descontar, cobrar, cerrar, reabrir) es un **evento** que se agrega a la tabla `events` y nunca se edita ni se borra.
- El estado actual del pedido, sus ítems, cuentas y pagos es una **proyección**: se calcula aplicando los eventos en orden con una función pura de `packages/core`, y se puede reconstruir en cualquier momento.
- Cada evento lleva usuario, dispositivo, hora del dispositivo y, si aplica, quién lo autorizó y el motivo. Así la auditoría sale sola.
- Las entidades transaccionales (pagos, movimientos de caja e inventario, documentos fiscales) tampoco se borran: se anulan con otro registro.
- El catálogo y la configuración no se borran: se archivan (`active = false`).
- Los eventos tienen versión de esquema; cuando un esquema cambie se agrega una conversión de la versión vieja a la nueva, nunca se reescriben eventos guardados.

### Por qué

Cumple a la vez la trazabilidad total del brief, la sincronización sin pérdida (dos dispositivos pueden agregar eventos al mismo pedido sin pisarse) y reportes que siempre cuadran (todos salen de los mismos eventos).

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Tablas editables + bitácora aparte | La bitácora y el estado pueden divergir; sincronizar ediciones concurrentes obliga a elegir un ganador y perder cambios. |
| CRDT (Yjs, Automerge) | Resuelven texto colaborativo, no reglas de dinero (no se puede "fusionar" un pago duplicado). |

---

## ADR-006 · IDs ULID del dispositivo; el orden lo da la secuencia del hub

**Fecha:** 23-oct-2026 · **Estado:** aceptada · **Evidencia:** ADR-001 (reloj del Android ~59 s atrasado)

### Decisión

- Todo registro sincronizable tiene un ID **ULID** generado en el dispositivo que lo crea (`packages/core`, forma canónica en mayúsculas). Funciona sin conexión y sin colisiones.
- El **hub asigna un número de secuencia** a cada evento que acepta, consecutivo por restaurante. Ese número es el orden oficial.
- La hora del dispositivo nunca ordena. La hora oficial de recepción es la del hub (`received_at`); para el día operativo de un evento que llega tarde se usa la hora del dispositivo corregida con el desfase que conoce el hub, acotada a una ventana de 12 h ([SYNC.md](SYNC.md#sobre-del-evento)).
- Los números visibles para las personas (número de comanda, de pedido del día) los asigna el hub al aceptar el evento y viajan en sus `assignments`. Un dispositivo sin hub muestra un número provisional (`P` + iniciales del dispositivo + contador local, p. ej. `P-AM1-3`) que se reemplaza al confirmar.
- **Los consecutivos DIAN solo los asigna la caja dueña de la resolución**, nunca un celular.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| UUID v4 | Sin componente de tiempo: peores índices y depuración. (El ULID tampoco ordena entre dispositivos; para eso está la secuencia del hub.) |
| UUID v7 | Equivalente a ULID; ULID ya estaba en el brief y se lee mejor. |
| Ordenar por hora del dispositivo | Los relojes de los celulares no son confiables (medido). |

---

## ADR-007 · Sincronización propia, con el mismo protocolo en dos niveles

**Fecha:** 23-oct-2026 · **Estado:** aceptada; enmendada el 4-nov-2026 ([el dinero de lo guardado como conflicto](#enmienda-de-adr-007-del-4-nov-2026-el-dinero-de-lo-guardado-como-conflicto-tarea-17b)) · **Detalle:** [SYNC.md](SYNC.md)

### Decisión

- Mismo mecanismo entre **dispositivo ↔ hub** (Fase 0) y **hub ↔ nube** (Fase 2): cola local de salida, envío idempotente por ID, secuencia asignada por quien recibe y lectura de lo nuevo desde el último número conocido.
- El hub es la autoridad del salón y funciona sin nube. Desde [ADR-016](#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local) (26-oct-2026), **la base oficial es la nube**: el hub conserva el orden del salón y sube cada evento apenas lo acepta.
- Conflictos: los eventos que no se contradicen se conservan todos; los que no se pueden fusionar solos no se descartan, se **marcan para que los resuelva una persona** en caja.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| PowerSync, ElectricSQL, Zero, Replicache | Suponen un servidor central en la nube; aquí la autoridad es el hub local y debe operar sin internet. |
| CRDT | Ver ADR-005. |

---

## ADR-008 · Inicio de sesión solo con PIN generado por el sistema

**Fecha:** 23-oct-2026 · **Estado:** reemplazada en parte por [ADR-013](#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña) (24-oct-2026): ya no se empareja cada equipo y admin, cajero y reportes entran con usuario y contraseña. Sigue vigente lo demás: PIN generados al azar y únicos, verificación en el hub, espera creciente, sesiones, firma de eventos y comprobantes de supervisor.

### Decisión

- El usuario entra **solo con su PIN** de **4 dígitos** (decisión del dueño del 24-oct-2026: un toque menos; se le ofrecieron 6). Con diez mil combinaciones, lo que protege es que **solo un dispositivo emparejado puede probar PIN**, la espera creciente y el aviso al administrador; los PIN triviales (`0000`, `1234`, `9876`) no se generan.
- Como el PIN identifica a la persona, debe ser único en el restaurante. Para que un PIN repetido no delate el de otro, **el sistema genera los PIN al azar**; el administrador no los escoge.
- El PIN se verifica **en el hub**, que abre una sesión. El hub guarda solo una huella del PIN con clave secreta (HMAC-SHA256), en tablas que **solo existen en el hub** y nunca se sincronizan. Con un millón de combinaciones, un hash lento no protege a quien tenga la base y la clave; lo que protege es que la clave no salga del hub y que el respaldo se cifre.
- La clave HMAC vive en la carpeta de datos del hub y va dentro del respaldo (que se protege como dato sensible); sin ella, restaurar el hub obliga a regenerar todos los PIN.
- Unicidad entre usuarios activos; al desactivar un usuario su PIN se libera. El administrador regenera el PIN de quien lo olvide.
- Espera creciente tras intentos fallidos **por dispositivo** (dos errores sin espera; luego 2, 4, 8… s hasta 60 s), también para el PIN de supervisor; para aprobar un emparejamiento, por IP. Por restaurante no se bloquea, para que un celular no deje sin acceso a todo el local: con 20 fallos en 10 minutos se avisa al administrador. La auditoría guarda conteos, nunca el PIN escrito.
- Un PIN que no existe y uno que existe pero no tiene el permiso dan **la misma respuesta**: así nadie descubre que un PIN es de alguien del restaurante.
- El hub **no confía** en el usuario, dispositivo ni restaurante que diga el evento: los compara con la sesión y el token, y si no cuadran rechaza el evento.
- Cada dispositivo se empareja con un QR de un solo uso (vence en 5 min, aprobado con PIN de administrador) y recibe un **token propio y revocable**.
- Autorización de supervisor en el momento: el gerente escribe su PIN en el dispositivo del mesero sin cerrarle la sesión; el hub emite un **comprobante de un solo uso** para ese evento exacto (su huella SHA-256) y esa sesión, y el evento lo lleva. El supervisor debe tener el permiso y no puede autorizarse a sí mismo.
- Cada evento va firmado (HMAC) con un secreto de sesión que el hub deriva de su clave: nadie crea eventos a nombre de otro con un `session_id` viejo. Las operaciones con hash corren en JavaScript puro (`@noble/hashes`) porque por HTTP el navegador no ofrece `crypto.subtle`.
- Aprobar un emparejamiento se hace desde un equipo ya emparejado (la caja); solo el primero de un hub nuevo se aprueba sin token.
- Sin conexión con el hub no hay inicio de sesión nuevo ni autorizaciones: el dispositivo conserva la sesión abierta y las acciones que piden supervisor esperan a que vuelva la red.
- Riesgo aceptado: con HTTP (ADR-001) el PIN viaja sin cifrar por el Wi-Fi; por eso debe ser una red solo del personal.
- Al instalar, el hub crea el usuario «Administrador» y muestra su PIN **una sola vez** en la ventana del hub. Si la salida no es una ventana (servicio de Windows con log a archivo), lo deja en `admin-pin.txt` en la carpeta de datos, solo legible por el hub, para leerlo y borrarlo.
- Riesgo conocido: si alguien reemplaza el archivo de la clave por otra clave válida, el hub no lo detecta; ningún PIN funciona y hay que regenerarlos como si se hubiera perdido.

**Implementación (tarea 0.7):** permisos y roles de fábrica en `packages/core/src/access`; emparejamiento, PIN, sesiones, comprobantes y revocación en `apps/hub/src/access` (API HTTP del hub); el hub de sincronización los consulta en cada evento a través de `AccessControl`.

Detalle del protocolo en [SYNC.md](SYNC.md#seguridad).

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Tocar el nombre o la foto y luego el PIN | Más seguro y permite PIN repetidos; el dueño prefirió un toque menos. |
| Verificar el PIN en el celular | Un PIN de 6 dígitos (un millón de combinaciones) se adivina en minutos si su hash está en el teléfono. |
| PIN de 6 dígitos | Cien veces más difícil de adivinar; el dueño prefirió 4 por rapidez. Se puede revisar si el piloto muestra intentos sospechosos. |

---

## ADR-009 · Nube en Cloudflare (desde la Fase 2)

**Fecha:** 23-oct-2026 · **Estado:** reemplazada por [ADR-016](#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local) (26-oct-2026)

### Decisión

- La nube corre en **Cloudflare Workers** con un **Durable Object con SQLite por restaurante**: el mismo dialecto SQL que el hub, WebSocket para dashboards en vivo, y webhooks (Bold) y tareas programadas incluidos.
- La nube recibe los eventos del hub con el protocolo de ADR-007.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Postgres administrado + API Node | Estándar y portable, pero otro dialecto SQL distinto al del hub; el dueño eligió Cloudflare. |

### Riesgo abierto

Más amarre a un proveedor. Los reportes comparativos entre sedes (Fase 5) necesitarán otra capa de datos.

---

## ADR-010 · Idioma: código y commits en inglés; interfaz y documentación en español

**Fecha:** 23-oct-2026, cambiada el 26-oct-2026 y el 2-nov-2026 · **Estado:** aceptada

**Decisión del dueño (26-oct-2026):** el código va en inglés. Reemplaza la regla anterior («dominio en español, técnica en inglés»).

- **En inglés:** identificadores, nombres de archivos y carpetas, paquetes (`@pos/cloud`) y scripts (`reset-admin`, `test-printer`, `migrate`), tipos de evento y sus campos (`ItemVoided`, `business_day`), tablas y columnas de SQLite y Postgres (en plural: `orders`, `order_items`), roles de Postgres (`faro_data`), rutas de la API (`/api/register/pre-bill`), códigos de error de máquina (`invalid_code`), claves de configuración, de IndexedDB y de localStorage, los tokens de color de `apps/pos/src/styles.css` y sus clases de Tailwind (`--background`, `bg-surface`, `text-muted`, la clase `.dark`, `data-brand`; renombrados el 29-oct-2026 sin cambiar ningún color), comentarios, títulos de las pruebas y mensajes de commit.
- **En español:** todo lo que ve el personal del restaurante: textos de pantallas, lo que se imprime (comanda, precuenta, cierre Z), los mensajes (`message`) que la API muestra al usuario, los encabezados del CSV, y los avisos de la app. También la documentación (`docs/`, `CLAUDE.md`) y la conversación.
- **También en inglés (2-nov-2026):** la salida del hub y de los scripts (`pnpm seed`, `reset-admin`, `admin`, `migrate`, `test-printer`), los logs del hub, de la nube y de la consola del navegador, y los archivos con PIN y contraseñas (`admin-pin.txt`, `pins-….txt`, `reset-….txt`). Los mensajes que la API muestra en pantalla siguen en español.
- **Un solo nombre por término:** la tabla de `docs/GLOSARIO.md` fija el inglés de cada término del dominio (pedido → `order`, mesa → `table`, caja → `register`, turno → `shift`, precuenta → `preBill`, cuenta → `check`, cobro → `checkout`…), con inglés de producto POS estándar (Toast, Square).
- **Se quedan como están, a propósito:** el archivo de la carta del piloto (`docs/datos/carta-la-spritzzeria.yaml`) y sus claves, porque es un formato exportado; y el secreto `TOKEN_ADMIN` del Worker.

**Por qué:** el producto se venderá a otros restaurantes (ADR-014) y el código lo pueden mantener personas que no hablan español; las herramientas y librerías ya están en inglés, y la mezcla de idiomas en un mismo nombre (`useSala`, `tieneSyncActivo`) confundía. Lo que ve el restaurante sigue en español porque los clientes son de Colombia.

**Cómo se hizo:** una reescritura sin cambiar lógica, por fases y con un commit en cada una (core, printing, db y sync, hub, pos, nube, e2e, docs), con `pnpm check` en verde y el mismo número de pruebas. Como no había ventas reales, las bases se crearon de nuevo: SQLite quedó con una sola migración 1 en inglés y Neon se recreó con la migración 1 de la nube.

---

## ADR-011 · Reglas de operación acordadas para el piloto

**Fecha:** 23-oct-2026 · **Estado:** aceptada

Reglas de negocio confirmadas por el dueño; todas quedan configurables por restaurante.

Dos de ellas cambian lo que dice el brief:
- §4.5 pedía registrar la propina "por mesero": ahora va a un **fondo común**.
- §2 pide cobrar en efectivo "sin internet", y eso se mantiene, porque el hub funciona sin internet. Lo que no se puede es cobrar **sin el hub**, que corre en el mismo PC de la caja.

| Regla | Cómo queda |
|---|---|
| Quién cierra mesas | **Solo el cajero** (permiso `close_table`). |
| Quién registra pagos | **Solo el cajero**, en efectivo y con datáfono. El mesero lleva el efectivo o el voucher a caja de inmediato. Los meseros no manejan saldo propio. |
| Bloqueo de mesa por mesero | Opcional por restaurante. La mesa queda asignada a quien la abrió; los demás meseros la ven sin poder modificarla. **Reasignan el cajero y el gerente.** Toda reasignación queda auditada. |
| Día operativo | Configurable; por defecto de 6:00 a. m. a 5:59 a. m. (una venta a la 1 a. m. cuenta para el día anterior). El piloto a veces cierra pasada la medianoche. |
| Propinas | Se suman en un **fondo común** del día; el equipo decide cómo repartirlas (también van para cocina y caja). Las de tarjeta se pueden pagar en efectivo desde la caja (queda como salida) o acumular, según el día. |
| Propina sugerida | 10 % sobre la base sin INC. |
| Redondeo del efectivo | A $100, con el ajuste registrado. |
| Ventas por mesero (reportes) | A quien agregó cada ítem, aunque la mesa se reasigne después (valor por defecto; configurable). |
| Modo normal | Conectado al hub por la red local. Sin conexión es solo un respaldo: se toman pedidos, pero no se cobra, no se autoriza ni se edita el catálogo hasta que vuelva la red. |
| Estaciones del piloto | Cocina y barra. |
| Cursos (entrada, fuerte, postre; retener y marchar) | **Apagados por defecto** (25-oct-2026): en Colombia casi no se usan. Se prenden por restaurante en «Cocina e impresoras» (`courses_enabled`). |
| Anular lo enviado (tarea 1.5) | Con motivo de una lista (error del mesero, el cliente cambió, demora, producto dañado o mal hecho) u otro escrito, y si la cocina ya lo hizo (merma). Quien no tiene el permiso lo pide con el **PIN del cajero o del administrador en el mismo celular** (comprobante del ADR-008); desde la caja, sin PIN extra. La cocina recibe «ANULAR». Cancelar el pedido entero, igual, con su permiso. |
| Unir mesas (tarea 1.5) | Es **juntar mesas para un grupo grande**: un solo pedido ocupa varias mesas y el plano las muestra unidas (`TablesMerged` en el pedido). No es juntar dos cuentas (fila siguiente). |
| Juntar dos cuentas | «Juntar con otra mesa» (`OrdersMerged`, 10-nov-2026): desde el pedido de una mesa se elige otra mesa ocupada. **Queda el pedido de la mesa donde está el mesero**, con su mesero; los productos del otro pasan a él y el otro se cancela, así que **su mesa queda libre** (si era un grupo de mesas unidas, quedan libres todas). No se puede deshacer: el panel lo dice antes de confirmar. Las **dos notas del pedido se juntan** («cumpleaños · Mesa 5: alérgico al maní»): la del otro no se pierde: el núcleo exige que la nota junta empiece por la del destino y termine en la del origen, así que tampoco se pisa una nota que otro celular cambió mientras tanto (la unión se rechaza y se vuelve a intentar). **A cocina no sale papel**: la pantalla de cocina ya muestra los platos con la mesa nueva, y lo nuevo que se envíe lleva las dos notas. Las **personas se suman** (2 + 4 = 6, para el gasto por persona). Pasan también las líneas anuladas del todo, como anuladas, para que las ventas conserven su bruto y su anulado. Una precuenta impresa del destino queda vieja. Un descuento al pedido del destino no cubre lo que llega ([DINERO.md](DINERO.md#descuentos)). Si el otro pedido tiene **cambios sin enviar** a cocina, el botón dice «Enviar y juntar»: primero sale su «CAMBIO» a nombre de su mesa y luego se juntan (el dueño, 10-nov-2026: cualquier mesero puede mandar esos cambios al juntar). No se puede si el otro pedido tiene pagos, descuentos o cuenta dividida, ni si esta cuenta está dividida. Pide conexión con la caja. |
| Juntar con la mesa de otro mesero (cierre de la Fase 1) | Decisión del dueño: **se puede sin pedir nada**, y al otro mesero le llega un aviso en su celular («Tu mesa 5 se juntó con la 7 de Ana»). La lista de mesas para juntar va **por zona** y la opción no sale si no hay otra mesa ocupada. Si la caja no confirma en 10 s, el celular lo explica (sin conexión con la caja no se junta). Con `table_lock_by_waiter` prendido, juntar con la mesa de otro mesero sí queda bloqueado (gana el bloqueo). |
| Mesa sucia y reservada (cierre de la Fase 1) | Se marcan **a mano** desde una mesa libre: «Marcar sucia» / «Ya está limpia», «Reservar» (con una nota opcional: para quién y a qué hora) / «Quitar reserva». Son eventos del agregado `table` (`TableMarkedDirty`, `TableCleaned`, `TableReserved`, `TableReservationCanceled`). Sentar a alguien en la mesa quita la marca. No se marca sucia sola al cerrar la cuenta: (validar) con el dueño si la quiere automática. |
| Mover una sola unidad (cierre de la Fase 1) | Al pasar productos a otra mesa se elige cuántas unidades de cada línea (2 de 3 cervezas): la línea se separa primero (`ItemSplit`) y luego se mueve la parte. Si se pasa todo, el pedido de origen queda vacío y la pantalla lo dice (su mesa queda libre); no se cierra solo. |
| Nota del pedido | Además de la nota de cada plato, una nota para todo el pedido (alergias, celebraciones) que sale en cada comanda y en la pantalla de cocina (`OrderNoteChanged`, 25-oct-2026). |
| Productos con opciones | Un solo producto con opciones (Ramón Bilbao copa o botella con su precio; Té Hatsu con sabor obligatorio sin costo). |
| Modificadores | Término de la carne, quitar ingredientes, adicionales con precio y notas libres. La lista real con precios se pide antes de la Fase 1. |
| Propina en efectivo | Se sugiere redondeada a $100 para poder pagarla con billetes; el cajero la puede cambiar y el cambio que deja el cliente pasa a propina. Con tarjeta, exacta (24-oct-2026, [DINERO.md](DINERO.md#propina-sugerida)). |
| Turno de caja (tarea 1.6) | Para cobrar, el cajero **abre la caja con la base** en efectivo (`ShiftOpened`); por ahora la caja es el equipo donde se abre. |
| Cierre de caja (tarea 1.7) | **Arqueo ciego**: el cajero cuenta billetes y monedas sin ver lo esperado; el conteo queda guardado (`CashCountRecorded`) y solo después ve el sobrante o el faltante. Puede volver a contar (cada conteo queda). **Desde $1.000** de diferencia escribe por qué (`register_variance_threshold`, configurable). Si hay mesas abiertas, **avisa y deja cerrar**: lo que se cobre después cae en el próximo turno. El hub calcula el esperado con sus propios eventos y no acepta un cierre que no cuadre con él (26-oct-2026). |
| Movimientos de efectivo | **Entradas** y **salidas** con motivo, y **pago de propinas** con a quién se entregaron (nunca más que el saldo del fondo). Desde el cierre de pendientes de la Fase 1 (dic-2026): **retiro parcial** a la caja fuerte durante el turno, **anular o corregir** un movimiento equivocado (el original queda, `CashMovementVoided`) y **abrir el cajón sin venta** con motivo (`CashDrawerOpened`). |
| Conciliación en el cierre (tarea 1.8) | Con el conteo del efectivo, el cajero escribe **el total del cierre de Bold** (sin el número de transacciones) y **lo que llegó por cada app** (Nequi, Daviplata, Bre-B, transferencia y los medios propios), también a ciegas. La caja muestra por medio si cuadra, sobra o falta; desde el umbral pide justificación. Hay **un turno por día**, así que el cierre de Bold del día se compara con el turno. La conciliación pago por pago (importar el reporte de Bold) espera un archivo de ejemplo real (26-oct-2026). |
| Medios de pago | Del piloto: efectivo, tarjeta, Nequi, Daviplata, Bre-B y transferencia; sin bonos. Cada restaurante prende o apaga los de fábrica en «Caja y pagos» (`payment_methods`; el efectivo siempre está) y **crea los suyos con nombre** (Sodexo, QR del banco: `custom_methods`, el pago va con `method: 'other'` y `custom_method_id`). La tarjeta se cobra como **crédito o débito** (`cardTerminal.card_type`). |
| Tarjeta | Se registra **solo con el monto**: el cajero no escribe el número de aprobación (queda opcional en `PaymentRecorded`). Como los datáfonos de un mismo proveedor entregan **un solo cierre unificado** (Bold), al cobrar no se pregunta en cuál se pasó la tarjeta: solo se elige el proveedor si el restaurante tiene de varios (Bold y Redeban). En el cierre (tarea 1.8) se compara el total de la tarjeta con el cierre del datáfono; emparejar pago por pago (monto y hora) y por proveedor queda para cuando se importe su reporte (26-oct-2026). |
| Propina al cobrar | La sugerida (10 %) aparece **ya marcada** y se ve su porcentaje. Se cambia con «Sin propina», «5 %» o con otro valor **en pesos o en porcentaje**; también desde la precuenta, y la elegida pasa al papel y al cobro. El porcentaje sugerido del restaurante se cambia en «Caja y pagos». «El cliente entrega» y el cambio son solo del efectivo: con los medios digitales se cobra lo justo. |
| Precuenta con impuesto | La precuenta **discrimina el impuesto**: base sin impuestos y cada impuesto con su tarifa (INC 8 %), con el mismo desglose del documento DIAN redondeado a pesos — (validar) con el contador. |
| Dividir la cuenta | **En partes iguales** y **por productos** (un producto que toman varias cuentas se reparte entre ellas). Desde el cierre de pendientes de la Fase 1 (dic-2026): **por monto libre**, **por partes** de un producto (2 de 3 partes de una botella) y **por las personas del pedido** ([DINERO.md#división-de-la-cuenta](DINERO.md#división-de-la-cuenta)). |
| Precuenta | Se ve en pantalla y, si se eligió, sale por una impresora (de red hoy; la USB de la caja llega con el instalador, 1.13). Pedirla marca la mesa «Pidió la cuenta». |
| Cerrar la mesa | **Se cierra sola** cuando un pago deja el saldo en 0. |
| Reportes (tarea 1.9) | Se ve **un día operativo o un rango** (Hoy, Ayer, Últimos 7 días, Rango; hasta 93 días). Solo quien tiene «Ver todos los reportes»; **el mesero no ve nada por ahora**. Se descarga en **CSV para Excel**. Las fórmulas están en [KPIS.md](KPIS.md) (26-oct-2026). |
| Mesa reabierta en los reportes | Lo ya reportado de un día **no cambia nunca**: si una mesa cerrada el 24 se reabre y se cierra el 25, la diferencia (lo agregado o corregido) aparece el 25. Como en contabilidad y en la factura electrónica (nota crédito ese día) (26-oct-2026). |
| Cierre Z (tarea 1.9) | Sale **solo al cerrar la caja**, en la impresora de precuentas (si hay una elegida), con el cuadre, lo cobrado por medio, las ventas del día y lo anulado; se **reimprime desde Reportes** marcado como reimpresión (26-oct-2026). |

---

## ADR-012 · Base del hub: SQLite incluido en Node, tablas estrictas y migraciones en código

**Fecha:** 24-oct-2026 · **Estado:** aceptada · **Tarea:** Fase 0.4

### Decisión

- El hub usa **`node:sqlite`**, el SQLite que trae Node 24 (versión 3.50), detrás de una interfaz mínima (`SqliteDatabase` en `packages/db`). Lo cumple también `better-sqlite3`, así que cambiar de motor es un cambio de un archivo.
- **Todas las tablas son `STRICT`**: SQLite rechaza un número con decimales en una columna `INTEGER`. Junto con los `CHECK` de rango (precio entre 0 y $100.000.000, tarifa entre 0 y 10.000 puntos básicos, cantidad de 1 a 999), la regla de los pesos enteros (ADR-004) también la hace cumplir la base.
- **Las tablas de eventos no se pueden editar, borrar ni reemplazar**: disparadores abortan `UPDATE`, `DELETE` e `INSERT OR REPLACE` (este último no dispara los de borrado en SQLite), y la secuencia de eventos debe ser contigua (ADR-005).
- **El catálogo no se borra**: las tablas versionadas rechazan `DELETE`; se archiva con `active = 0`. Archivar un usuario libera su PIN.
- Restricciones de coherencia fiscal: un impuesto `exempt` no puede tener tarifa.
- **Migraciones en TypeScript con el SQL en texto**, numeradas y aplicadas al arrancar el hub, cada una en su transacción. El runner guarda la huella de cada migración y se niega a arrancar si una ya aplicada cambió. Una base más nueva que la aplicación no se abre. Las migraciones que reconstruyen tablas apagan las claves foráneas y verifican las referencias antes de confirmar.
- Configuración de la base: modo WAL (verificado al abrir), `synchronous = FULL` (sin UPS, no perder la última transacción confirmada), claves foráneas activas. El hub la abre **en exclusiva**: un segundo hub sobre la misma carpeta de datos no arranca. Una sola conexión por proceso, porque `node:sqlite` es síncrono. El costo de `FULL` (una escritura a disco por evento) se mide en la 0.6.
- La base vive en la carpeta de datos del hub (`pos.sqlite`).
- Las consultas se escriben en SQL con funciones tipadas en cada paquete; un generador de consultas (Kysely o Drizzle) se reconsidera si en la 0.6 el SQL a mano se vuelve repetitivo.

### Por qué

`node:sqlite` no necesita compilar un módulo nativo, lo que simplifica el instalador para Windows (Fase 1). El mismo SQL sirve en la nube (Durable Objects usa SQLite, ADR-009).

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| `better-sqlite3` | Maduro y rápido, pero es un módulo nativo que hay que compilar o distribuir por plataforma. Queda como plan B detrás de la misma interfaz. |
| Archivos `.sql` para las migraciones | No funcionan donde no hay sistema de archivos (la nube). |
| ORM (Prisma) | Pesado para el hub y oculta el SQL que queremos controlar. |

### Riesgo abierto

`node:sqlite` todavía figura como experimental en Node 24: su API podría cambiar. Lo mitiga la interfaz `SqliteDatabase` y las pruebas del esquema.

---

## ADR-013 · Acceso por rol: meseros con PIN desde la IP, caja con usuario y contraseña

**Fecha:** 24-oct-2026 · **Estado:** aceptada (se implementa en la tarea 1.3b) · Reemplaza en parte el [ADR-008](#adr-008--inicio-de-sesión-solo-con-pin-generado-por-el-sistema)

Decisión del dueño del 24-oct-2026: el mesero no debe pasar por emparejar su celular, y la caja entra como cualquier sistema administrativo.

### Decisión

- **Los permisos de cada rol los decide el restaurante** (decisión del dueño): en la pantalla **Personal y roles** el administrador crea roles y marca sus permisos. Siempre queda al menos una persona activa, con usuario y contraseña, que puede administrar el personal.
- **Roles de fábrica: Administrador, Cajero, Reportes y Mesero**, solo como punto de partida (la matriz está en [MODELO_DATOS.md](MODELO_DATOS.md#permisos)). No se renombran ni se archivan, porque el hub los reconoce por su nombre; sus permisos sí se cambian. Se quitan Gerente y Cocina como roles de fábrica: en un hub que ya los tenía quedan como roles propios del restaurante, con su gente, y Contador pasa a llamarse Reportes.
- **Mesero**: abre la IP del hub en su celular y escribe su **PIN de 4 dígitos**. Entra directo a la zona de pedidos. No hay emparejamiento: con el primer PIN correcto el hub registra ese navegador como equipo de mesero y le da un token propio y revocable, para que los eventos sigan llevando dispositivo, firma y revocación (ADR-005, ADR-008).
- **Administrador, Cajero y Reportes**: entran con **usuario y contraseña** desde cualquier equipo de la red (el PC de caja, una tablet o el celular del dueño dentro del local). Cada uno ve lo de su rol. El cajero también toma pedidos y además cobra y maneja la caja. Reportes solo ve informes. El administrador ve todo y administra personal, carta, plano y equipos.
- **Lo delicado pide contraseña**: quien tenga permisos de cobro, caja, carta, reportes o administración (`PASSWORD_PERMISSIONS` en `packages/core`) no puede entrar solo con un PIN, aunque el rol se lo dé. El hub lo exige al entrar y al guardar personas y roles. Un PIN de 4 dígitos se adivina más fácil que una contraseña.
- `manage_users` **equivale a poder todo**: quien lo tiene puede darse cualquier rol. Se da solo a personas de toda confianza; la pantalla lo dice.
- **Equipos**: con contraseña, el equipo pasa a ser de caja solo si esa persona puede cobrar (`CHECKOUT_PERMISSIONS`). Cada equipo registrado aparece en **Personal y roles → Equipos**, con su último uso, para **retirarlo** si se pierde. El emparejamiento por código queda en el hub sin uso: la pantalla de cocina la convierte el administrador desde el propio equipo (tarea 1.4, ADR-015).
- **PIN de autorización**: el administrador y el cajero tienen además un PIN de 4 dígitos que **no abre sesión**. Solo sirve para autorizar en el celular del mesero (anular lo enviado, descuentos) con el comprobante de un solo uso del ADR-008. Todos los PIN del restaurante, de entrada y de autorización, son únicos y los genera el sistema.
- **Contraseñas**: mínimo 8 caracteres. El hub guarda solo una huella lenta con sal (scrypt, N = 2^15), en tablas que solo existen en el hub y nunca se sincronizan; no dependen de la clave de los PIN. Espera creciente por IP (o por equipo) y por usuario; la de usuario tiene un tope de 10 s, para que nadie pueda dejar afuera al administrador probando su usuario. Un usuario que no existe, uno archivado y una contraseña errada tardan lo mismo y dan la misma respuesta. Aviso al administrador como con el PIN. El administrador cambia la contraseña de quien la olvide en Personal y roles; si la olvida el propio administrador, `pnpm reset-admin` en el PC del hub le da una nueva. Al instalar, el hub muestra **una sola vez** el usuario del administrador, su contraseña y su PIN para autorizar.
- **Multirestaurante**: usuarios, roles, PIN y contraseñas son **por restaurante** (`restaurant_id`). El nombre de usuario es único dentro del restaurante, no en todo el sistema. El hub atiende una sola sede, así que su pantalla de entrada no pide escoger restaurante. Cómo se identifica el restaurante al entrar a la nube: ver la enmienda del 29-oct-2026, abajo.
- La pantalla de cocina (KDS) ya no tiene rol propio: cómo se identifica lo decide el [ADR-015](#adr-015--comandas-impresas-por-estación-pantalla-de-cocina-opcional-y-entrega-por-el-mesero) (tarea 1.4).

### Riesgo aceptado

Sin emparejamiento, cualquier celular conectado al Wi-Fi puede intentar PIN de mesero (que solo da permisos de pedidos). Lo frenan la espera creciente por IP y por navegador y el aviso al administrador, pero cambiar de IP la reinicia. Por eso el **Wi-Fi del personal debe estar separado del de los clientes**: pasa de recomendación a condición de instalación (ADR-001). Si el piloto muestra intentos sospechosos, se puede volver a emparejar solo los celulares de meseros o pasar a PIN de 6 dígitos.

Riesgo conocido: comprobar una contraseña (scrypt, unos 50 ms) detiene al hub mientras tanto. La espera por IP y por usuario lo limita, pero muchos intentos desde muchas IP del Wi-Fi lo harían lento. Se pasa a scrypt asíncrono si el piloto lo muestra (docs/ROADMAP.md, 1.3b).

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Emparejar cada celular una vez y luego PIN (lo de la 0.7) | Más seguro, pero el dueño no quiere ese paso para los meseros. |
| Mesero entra sin PIN | No quedaría quién tomó o cambió cada pedido, y cualquiera en el Wi-Fi podría pedir. |
| Mesero toca su nombre y entra | Un mesero podría actuar a nombre de otro. |
| Autorizar con usuario y contraseña en el celular del mesero | Más lento en hora pico que un PIN. |
| Permisos fijos por rol, elegidos ahora | El dueño quiere asignarlos él, rol por rol, y el sistema es para varios restaurantes con costumbres distintas. |
| Entrar a la caja solo desde el PC del hub | El dueño quiere ver reportes desde su celular dentro del local. |

---

### Enmienda del 29-oct-2026: entrar desde fuera del local ([ADR-017](#adr-017--panel-del-dueño-en-la-nube-en-vivo-y-con-acciones-a-distancia))

- **Por qué se enmienda:** el dueño decidió que al panel de la nube entren los mismos usuarios del local. Por eso deja de ser cierto que las huellas de contraseña «nunca se sincronizan».
- **Qué sube a la nube:**
  - solo la huella scrypt de las personas **activas** con usuario y contraseña cuyo rol tiene el permiso `remote_access` («Entrar desde fuera del local»);
  - los PIN, las credenciales de los dispositivos y la clave de los PIN nunca salen del hub.
- **Qué hace la nube con ella:**
  - la usa solo para comprobar la entrada al panel;
  - la reemplaza cuando cambia la contraseña;
  - la borra cuando a la persona le quitan el permiso o la archivan; con eso, sus sesiones del panel mueren.
- **Riesgo aceptado:** si alguien robara la base de la nube, podría intentar adivinar esas contraseñas fuera de línea. scrypt N = 2^15 lo hace lento, y son pocas personas.
- **Para mitigarlo:**
  - la base de Neon solo la lee el rol de la API, con seguridad por fila;
  - la entrada al panel tiene límite de intentos.
- **El restaurante al entrar a la nube:** se identifica con un nombre corto (`slug`, como `la-spritzzeria`), que el panel recuerda en el celular.

## ADR-014 · Faro: nombre, identidad y estilo del producto

**Fecha:** 25-oct-2026 · **Estado:** aceptada; la marca por restaurante, la letra y el estilo los cambió el [ADR-024](#adr-024--un-solo-look--feel-se-quita-la-marca-por-restaurante) · **Tarea:** 1.3c

### Decisión

- El producto se llama **Faro** (decisión del dueño, entre Sobremesa, Faro y Pido): lo que no se apaga y guía, como el servicio que sigue sin internet. Es un producto para muchos restaurantes; La Spritzzería es el primer cliente. **(validar)** registro de marca (SIC) y dominio antes de usarlo en público.
- **Estilo: el de los POS modernos del mercado, con el máximo cuidado.** Las referencias del dueño son RestroBit y Tasty Station:
  - barra lateral con secciones según el rol;
  - modo claro y oscuro;
  - la carta como cuadrícula de tarjetas con foto y «+»;
  - el pedido en un panel a la derecha con su total;
  - estados en tarjetas de color;
  - el plano con sillas.
- **Color de Faro: verde azulado** (`#0f766e`), una sola letra (Figtree, empaquetada) y superficies claras y frías. Los colores de estado no cambian con ninguna marca: verde libre, ámbar en proceso, rojo demora.
- **Marca del restaurante, opcional.**
  - Cada restaurante puede verse con su marca en todos sus equipos. Sin elegir, se ve como Faro.
  - Se guarda en la configuración del restaurante (`brand`), llega con la carta y la cambia el administrador en **Marca del restaurante**.
  - Por ahora las marcas son conjuntos preparados en la app (Faro y La Spritzzería). Una marca a la medida de cada cliente (sus colores y su logo) se arma desde el panel de la nube (Fase 2).
- **Fotos de los productos, opcionales.**
  - El administrador las sube desde la carta.
  - El equipo las achica (unos 800 px) antes de subirlas.
  - El hub las guarda en su carpeta de datos, con la huella del contenido como nombre, y las sirve sin token, con caché permanente. Funcionan sin internet.
  - Sin foto, la tarjeta muestra el ícono de su estación (plato o copa).
  - Las fotos viven fuera de SQLite, en `data/photos/` del hub: **el respaldo del hub y la sincronización con la nube (Fase 2) deben incluir esa carpeta**. Como cada hub atiende un solo restaurante, la carpeta no se separa por restaurante; si un hub llegara a atender varios, se guardaría en `photos/<restaurant_id>/`.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Un mundo visual propio (carta náutica, riel de comandas) | El dueño prefiere que se vea como los POS que sus clientes ya conocen. |
| Tasty como nombre | Es el nombre de un diseño publicado (Tasty Station), una marca de recetas muy conocida y una palabra común en inglés: difícil de registrar. |
| Naranja como color del producto | Se confundiría con el naranja de La Spritzzería, que viste el suyo encima. |
| Fotos obligatorias | La mayoría de restaurantes no tiene fotos de toda su carta el primer día. |

---

## ADR-015 · Comandas impresas por estación, pantalla de cocina opcional y entrega por el mesero

**Fecha:** 25-oct-2026 · **Estado:** aceptada · **Tarea:** 1.4

Decisiones del dueño del 25-oct-2026. En La Spritzzería la cocina no tiene pantalla ni equipos: trabaja con la comanda en papel.

### Decisión

- **Cada estación decide cómo recibe** (cocina, barra, las que cree el restaurante): impresora, pantalla o las dos. Se configura en **Cocina e impresoras**, sin programar. Una estación sin ninguna de las dos no recibe nada y la pantalla lo advierte.
- **Comandas impresas**:
  - impresoras térmicas ESC/POS de **red** (cable al router, puerto 9100), de 58 u 80 mm;
  - al aceptar un envío, el hub guarda en **la misma transacción** un trabajo por impresora de la estación: si se va la luz justo después, la comanda igual sale al volver;
  - la comanda lleva número del día, mesa o canal, mesero, hora, y los productos por curso con las opciones resaltadas y las notas; el número de pedido solo sin mesa (ver la enmienda del 2-nov-2026);
  - también salen las comandas de **reimpresión**, **modificación** y **anulación** cuando existan esos eventos;
  - **cola con reintentos** (espera creciente hasta 30 s, sin rendirse); a los 3 fallos seguidos la comanda pasa a la **impresora de respaldo** si hay una, y todos los equipos ven la alerta «La impresora de Barra no responde»;
  - la caja puede descartar un trabajo atascado (queda registrado, no se borra).
- **Las impresoras USB** (la de la caja de La Spritzzería) son para recibos y cajón (tareas 1.6 y 1.7) y se conectan por la cola de Windows con el instalador (1.13). La comanda por USB queda para entonces.
- **Número de comanda**: lo asigna el hub al aceptar el envío, consecutivo por día operativo, uno por estación (`assignments.ticket_numbers`). La reimpresión, la modificación y la anulación muestran el número de la comanda original.
- **Pantalla de cocina (KDS), opcional**:
  - el **administrador** entra con su contraseña en la tablet o el PC de cocina y la **convierte en pantalla** de una o varias estaciones; desde ahí queda abierta siempre, sin PIN;
  - lo que marca queda a nombre de esa pantalla (un usuario técnico por pantalla, que no aparece en Personal ni puede entrar con PIN o contraseña) y solo puede marcar listo y agotados;
  - el cocinero solo toca **«Listo»** (un toque por comanda); lo marcado por error se recupera;
  - se retira como cualquier equipo, en **Personal y roles → Equipos**, o desde la propia tablet (cierre de la Fase 1): «Ajustes → Dejar de ser pantalla» con el correo y la contraseña de alguien que administre equipos. El equipo vuelve a ser caja si esa persona puede cobrar, si no, celular de mesero, y el usuario técnico de la pantalla se archiva;
  - desde el cierre de la Fase 1 la pantalla tiene su botón **«Agotados»** (los productos de sus estaciones, enteros o por variante, con Deshacer) y su modo claro u oscuro;
  - el **timbre** de la impresora suena al llegar una comanda si se prende para esa impresora en «Cocina e impresoras» (`printer_beep_ids`, `ESC B`); el celular solo vibra al enviar (decisión del dueño).
- **Sin pantalla en la estación, el mesero marca «Entregado»** al llevar el plato (uno a uno o «Todo entregado»). Puede pasar directo de enviado a entregado (ya lo permitía el reductor).
- **Vista «Pedidos en cocina» en la caja**: lo enviado que falta entregar, por estación, con el tiempo desde el envío y su color (a tiempo sin color, solo con borde; ámbar desde `kitchen_yellow_min`, rojo desde `kitchen_red_min`; por defecto 10 y 20 minutos). «A tiempo» no va en verde (decisión del dueño, 25-oct-2026): en cocina el verde es solo «Listo para llevar». Quien tenga el permiso de marcar puede tocar «Listo» si cocina avisa. Si un plato queda listo, el mesero de la mesa recibe un aviso en su celular.

### Por qué

El brief pide impresoras por estación y KDS, pero en el piloto la cocina no tiene equipos. Marcar «Entregado» es algo que el mesero ya hace al llevar el plato; así el dueño ve en la caja qué se demora sin pedirle nada a la cocina.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Pantalla con código de emparejamiento | El dueño prefiere que el administrador la convierta con su contraseña. |
| Cada cocinero entra con su PIN | En la cocina no hay equipos ni tiempo para entrar y salir. |
| «Empezar» y «Listo» en la pantalla | Un toque más por comanda; el piloto no necesita saber qué está en preparación. |
| La caja marca listo y el mesero entrega | Un paso más en hora pico; queda posible pero no es el flujo normal. |
| Generar la comanda fuera de la transacción del evento | Un corte entre las dos dejaría un pedido enviado que nunca se imprimió. |

### Enmienda del 2-nov-2026: la comanda solo lleva lo que usa la cocina

- **Por qué:** al ver una comanda de ejemplo, el dueño notó que la cocina recibía datos que solo sirven en sala.
- **Ya no se imprime:**
  - **el número de pedido cuando el pedido tiene mesa** («Pedido 9»): la mesa y el número de comanda bastan. Sin mesa (para llevar, domicilio, barra) se sigue imprimiendo, porque identifica al cliente;
  - **las personas de la mesa** («3 pers.»);
  - **para quién es cada plato** («P1», «P2»): se sigue viendo en la pantalla del pedido.
- La precuenta no cambia.

### Enmienda del 10-nov-2026: los cambios después del primer envío esperan a «Enviar», y las notas se leen mejor

- **Por qué:** en un servicio con impresora real, el dueño notó que, después de la primera comanda, cada nota de un plato o del pedido salía en papel apenas la escribía; no podía juntar varias antes de mandarlas. Además, las notas en papel salían en letra pequeña sobre fondo negro y se perdían.
- **Cambia:**
  - una nota (o un cambio de opciones) de un plato que ya está en cocina, y la nota del pedido cambiada con platos en cocina, **quedan pendientes en el pedido**. La pantalla las marca «Cambio sin enviar» y el botón dice «Enviar» con «N cambios» debajo (o «Enviar 3» con «+ 1 cambio» si también hay productos nuevos);
  - al tocarlo sale el evento nuevo `ChangesSent`: **una comanda «CAMBIO» por cada comanda original**, con todos los platos cambiados de esa comanda; la nota del pedido va en ella o, en la estación que no tiene platos cambiados, en una «NOTA NUEVA». La estación que acaba de recibir una comanda nueva con la nota no la recibe otra vez;
  - **las anulaciones, el cambio de mesa y mover productos siguen saliendo al instante** (decisión del dueño): la cocina debe dejar de preparar ya o llevar el plato a otro lado;
  - un pedido con cambios sin enviar no se puede unir a otro (unir no imprime y el cambio no llegaría nunca); `ChangesSent` sí vale con el pedido ya cerrado;
  - en papel, «NOTA:» y «NOTA DEL PEDIDO:» van **en MAYÚSCULAS, en negrita y a doble alto, con las letras un poco separadas** (2 puntos más por letra: 27 letras por línea en 58 mm, 41 en 80 mm), sin fondo negro. El dueño eligió doble alto en vez de letra grande (doble alto y ancho) para no gastar el doble de papel, y después pidió mayúsculas y un poco más de ancho: las impresoras solo agrandan al doble, así que se separan las letras (`ESC SP`). Una mayúscula que la tabla de caracteres no tiene sale sin tilde (È en pc850);
  - la pantalla de cocina ya mostraba las notas en un recuadro con borde, sin fondo negro: no cambia. Desde el cierre de la Fase 1 muestra la nota **como se envió**: una nota cambiada aparece en la pantalla al tocar «Enviar», igual que en papel.
- **Alternativa descartada:** que las anulaciones también esperen a «Enviar»: si el mesero olvida enviar, la cocina sigue preparando algo anulado.
- **Al actualizar:** hacerlo sin pedidos abiertos con notas cambiadas después del envío (los cambios viejos aparecerían como pendientes). La nube guarda el evento nuevo aunque su Worker sea anterior (acepta cualquier tipo al subir); publicarlo hace que el panel en vivo lo entienda.
- **Límite resuelto (cierre de la Fase 1):** la «NOTA NUEVA» se decidía con los envíos del propio pedido, y una estación que solo tenía platos traídos de otra mesa (mover o unir) no la recibía en papel. Ahora cuenta también la estación de los platos traídos.

---

## ADR-016 · Nube primero: Postgres en Neon como base oficial y el PC de caja como puente local

**Fecha:** 26-oct-2026 · **Estado:** aceptada · **Reemplaza:** [ADR-009](#adr-009--nube-en-cloudflare-desde-la-fase-2) · **Cambia:** [ADR-007](#adr-007--sincronización-propia-con-el-mismo-protocolo-en-dos-niveles) (quién es la base oficial) · **Detalle:** [SYNC.md](SYNC.md)

Decisión del dueño del 26-oct-2026. Faro debe funcionar **principalmente en línea**, con los datos en una base en la nube con respaldos. El modo sin internet es el respaldo, para que el restaurante no se detenga si se cae la conexión.

### Decisión

- **La base oficial es Postgres en Neon**, con respaldos y restauración a un momento dado. Hay una sola base para todos los restaurantes, separada por `restaurant_id` y con seguridad por fila. La región se elige al implementar **(validar)**: la de Estados Unidos (este) o la de São Paulo, según la latencia desde Colombia.
- **La API de la nube corre en Cloudflare Workers** y se conecta a Neon (con Hyperdrive). Antes de escribirla, `investigador-integraciones` resume la documentación oficial de Neon y Hyperdrive en `docs/integraciones/` **(validar)**.
- **El PC de caja sigue siendo el puente local (el hub).** Los celulares, la cocina y las impresoras siguen conectados a él por la red del local (ADR-001 y ADR-015). Hay dos razones:
  - el navegador de un celular no puede imprimir en una impresora de red: sin algo en el local, si se cae internet no salen comandas;
  - con el hub en el local, sin internet el restaurante sigue completo: pedidos, comandas, cobros y cierre de caja.
- **Una sola forma de trabajar, con o sin internet:**
  - el hub acepta y guarda cada evento al instante;
  - lo sube a la nube enseguida (con internet, en uno o dos segundos);
  - si no hay internet, lo deja en su cola local y lo sube **en orden y sin duplicar** apenas vuelva la conexión.
  
  No hay un «modo en línea» y un «modo sin conexión» que se cambien en pleno servicio: así el mesero no espera a internet y el corte no cambia las reglas.
- **Quién manda:**
  - **La nube** es la base oficial y la copia que vale para respaldos, reportes de varios días o sedes, y lo que se vea desde fuera del local. También es la autoridad de la carta, la configuración y el personal: con internet, la caja los edita en la nube y el hub los baja. Así quedó en la tarea 1.11b ([ADR-021](#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)).
  - **El hub** conserva el orden del salón: la secuencia de los eventos, la numeración del día y las reglas de mesas, permisos y caja. Todos los equipos del local pasan por él, así que no hay dos autoridades en el mismo salón.
  - La nube **no rechaza** un evento que el hub ya aceptó: lo guarda con su secuencia y, si encuentra algo raro, lo marca como conflicto para que lo revise una persona (ADR-007).
- **Sin internet:**
  - el salón opera completo;
  - **no se edita la carta, el personal ni la configuración**, porque la autoridad es la nube;
  - la caja muestra cuántos cambios faltan por subir;
  - el cierre de caja se hace igual, sale el cierre Z y avisa si quedan cambios por subir.
- **Respaldos y PC nuevo:**
  - el SQLite del hub deja de ser la única copia: queda como copia de trabajo y cola de subida;
  - si se daña o se cambia el PC de caja, un hub nuevo baja de la nube la carta, la configuración, el personal y los pedidos abiertos.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Solo nube, sin nada en el local | Sin internet los celulares guardan pedidos, pero la cocina no los recibe ni salen comandas: el restaurante se detiene. |
| Cloudflare Durable Objects con SQLite por restaurante (ADR-009) | Más amarre a un proveedor y difícil para reportes entre sedes; el dueño prefiere Postgres estándar con respaldos. |
| Con internet, confirmar cada evento en la nube antes de mostrarlo | Dos modos distintos según la conexión: cada acción espera a internet, y un corte en pleno servicio cambia el comportamiento. |
| PowerSync, ElectricSQL u otro motor de sincronización sobre Postgres | Suponen que cada dispositivo habla con la nube; no resuelven imprimir en el local sin internet, y ya hay un protocolo propio probado (ADR-007). Se puede reconsiderar para el panel web. |

### Consecuencias

- **ADR-009 queda reemplazada.** Se mantienen:
  - ADR-003: el hub es un servicio de Windows en el PC de caja;
  - ADR-007: el mismo protocolo, con cola de salida y envío idempotente, ahora hub → nube;
  - ADR-012: SQLite en el hub, como copia local y cola.
- **Dos dialectos de SQL**: SQLite en el hub y Postgres en la nube. El esquema de la nube se escribe aparte (los eventos como `jsonb`). La lógica de negocio sigue en `@pos/core` (TypeScript), no en SQL, así que los cálculos son los mismos en los dos lados.
- **Nuevas tareas antes del instalador del hub** (ver [ROADMAP.md](ROADMAP.md)): la base y la API en la nube, la subida hub → nube con la carta bajando de la nube, y restaurar un hub desde la nube.
- **Multirestaurante desde el principio:** cada evento, registro y credencial lleva `restaurant_id`. Cada hub se registra en la nube con una credencial propia de su restaurante y su sede.
- **(validar)** Costo mensual de Neon y de Workers por restaurante, y la región.

## ADR-017 · Panel del dueño en la nube, en vivo y con acciones a distancia

**Fecha:** 29-oct-2026 · **Estado:** aceptada · **Amplía:** [ADR-016](#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local)

Decisión del dueño del 29-oct-2026. Quiere ver en vivo lo que pasa en el restaurante desde fuera del local, y hacer algunas cosas desde allí, ya en el piloto.

### Decisión

- **Un panel web en la nube**, pensado primero para el celular. Mientras dure el piloto se abre en la dirección del Worker (`faro-api.johanyepes.workers.dev`), y pasa al dominio propio cuando exista.
- **Entran los mismos usuarios del local** (decisión del dueño del 29-oct-2026), con el usuario y la contraseña que usan en la caja. No hay cuentas aparte:
  - entra quien tenga el permiso nuevo **«Entrar desde fuera del local»** (`remote_access`);
  - el rol Administrador lo trae por defecto, y el administrador se lo puede dar a otro rol (un gerente o un contador). Así el dueño invita a otros sin pasar por Faro;
  - dentro del panel, cada persona ve y hace solo lo que le permiten sus permisos de siempre (por ejemplo, «Ver todos los reportes»);
  - el acceso es por restaurante: el usuario es único dentro de su restaurante, así que al entrar se identifica también el restaurante.
- **En vivo:** el panel se actualiza unos segundos después de cada cambio del local. Los eventos ya llegan a la nube en uno o dos segundos (1.11). Muestra:
  - **Salón:** plano con las mesas ocupadas, cuánto llevan, su total y su pedido.
  - **Tablero del día**, en vivo: ventas, ticket promedio, comensales, propinas, mesas abiertas y lo que va de la jornada, comparado con el mismo día de la semana anterior.
  - **Todos los reportes de la caja, también en vivo:** ventas, medios de pago, meseros, productos, anulaciones y cancelaciones, caja y cierres Z. Sirven para hoy o para cualquier período, y se pueden exportar. Usan las mismas fórmulas de [KPIS.md](KPIS.md), calculadas desde los eventos de la nube: el panel y la caja dan el mismo número.
  - **Cocina:** lo enviado sin entregar, por estación, con su demora (ámbar y rojo como en la caja).
  - **Caja y alertas:** caja abierta o cerrada, efectivo esperado, y cada anulación, descuento o cortesía, con quién la hizo y por qué.
- **Si el local pierde internet,** el panel muestra lo último que recibió y dice desde qué hora no llega nada. No inventa un estado.
- **Acciones a distancia:**
  - agotar o desagotar un producto;
  - autorizar o rechazar lo que necesita supervisor (anulaciones, descuentos, cortesías);
  - cerrar sesiones o bloquear un usuario;
  - editar la carta y los precios (con la 1.11b).
- **Quién manda en las acciones:** el panel no cambia el salón por su cuenta. Le pide la acción al hub, que la valida con sus reglas y permisos y la registra como evento con usuario, dispositivo y hora. Las acciones funcionan solo mientras el local tiene internet, y el panel dice si se aplicó o no.
- **Avisos en el celular** (sin abrir el panel): en una tarea posterior.

### Por definir al implementar

- ~~Cómo llega lo nuevo al panel~~: resuelto en la enmienda del 2-nov-2026 (abajo). ~~El camino nube → hub para las acciones~~: resuelto en el [ADR-020](#adr-020--acciones-a-distancia-desde-el-panel-el-camino-nube--hub) (tarea 1.11d).
- Dónde se publica el panel y con qué dirección. Va junto con el dominio propio pendiente de la 1.10.
- El costo adicional por restaurante **(validar)**.

### Consecuencias

- Hay una entrada a la nube con usuario y contraseña, aparte de la del hub. Las cuentas del panel se crean por restaurante.
- Las tareas 1.11c (ver) y 1.11d (acciones) van antes de la 1.11b. Esta reutiliza el camino nube → hub de la 1.11d para bajar la carta.

### Enmienda del 2-nov-2026: cómo llega lo nuevo al panel (tarea 1.11c-2)

- **Se resuelve «WebSocket o consultas»:** las dos cosas.
  - **Aviso al instante:** un **Durable Object** por sede (`PanelLive`) mantiene abiertas las conexiones WebSocket de los paneles, con la API de hibernación. Cuando la nube guarda eventos, una instantánea o el local vuelve después de estar callado, le avisa al objeto y este manda «cambió» a los paneles. El panel vuelve a pedir los datos a la API, que lee Postgres con su seguridad por fila: **el aviso nunca lleva datos del restaurante**.
  - **Respaldo:** el panel sigue consultando cada 60 s con el aviso vivo y cada 15 s sin él.
  - **Ritmo:** como mucho una relectura cada 3 s en Salón y Cocina, y cada 10 s en Hoy, Caja, Alertas y Reportes.
- **«Sin noticias del restaurante desde…»** aparece a los **2 minutos** sin señal del PC de caja (el latido es cada 30 s). Mientras tanto el panel muestra lo último que recibió y congela las demoras a esa hora.
- **Alertas** (decisión del dueño): anulaciones de productos, pedidos cancelados, descuentos y cortesías, pagos anulados y devoluciones, cuentas reabiertas, y descuadres de caja en efectivo y en cada medio con el umbral de la caja. Se ven hasta 14 días atrás.
- **Quién ve qué:** con solo «Entrar desde fuera del local» se ven Salón y Cocina, y el pedido completo de cada mesa (también pagos y descuentos). Hoy, Caja, Alertas y Reportes piden «Ver todos los reportes».
- **Requisito:** plan Workers Paid de Cloudflare (la cuenta ya lo tiene). Con Durable Objects de SQLite y la hibernación, el costo extra por restaurante es de centavos al mes.
- **Límite aceptado:** un pedido abierto hace más de 31 días sin ningún movimiento no aparece en el Salón (`LIVE_WINDOW_DAYS`). Si llega a hacer falta, se resuelve con una tabla derivada en Postgres.

---

## Enmienda de ADR-007 del 4-nov-2026: el dinero de lo guardado como conflicto (tarea 1.7b)

**Contexto:** un equipo que no estaba al día (sin red, o con la pantalla vieja) manda un pago, una anulación de pago o una devolución a un pedido que otra caja ya cerró. El hub lo **guarda como conflicto** ([ADR-007](#adr-007--sincronización-propia-con-el-mismo-protocolo-en-dos-niveles)): no cambia el pedido, pero hasta ahora la caja y los reportes lo seguían contando, y el cajero veía «Pago registrado». El efectivo esperado quedaba mal y nadie se enteraba de que había dinero que devolver.

### Decisión

- **El hub marca su veredicto en el evento:** `unapplied: true` cuando lo guarda como conflicto que su pedido no aplica (`item_not_found`, `item_already_sent`, `item_already_voided`, `order_closed`). Viaja con el evento al equipo y a la nube; en el hub es la columna `events.unapplied`. Lo que se aplica aunque tenga conflicto (`duplicate_table`, `price_mismatch`) no lo lleva. Detalle en [SYNC.md](SYNC.md#la-marca-unapplied-tarea-17b).
- **Nada cuenta lo no aplicado:** el reductor lo salta; la caja (hub, equipo de caja y nube) y los reportes dejan su dinero fuera de lo esperado, de los medios y de las propinas, y lo muestran **aparte** ([DINERO.md](DINERO.md#movimientos-no-aplicados-tarea-17b)). Las anulaciones de producto y cancelaciones no aplicadas dejan de listarse.
- **Cierre de caja** (decisiones del dueño, 4-nov-2026):
  - renglón aparte «Movimientos no aplicados» (medio y monto) y **se exige justificación**, con la misma regla que un descuadre grande y sin PIN de supervisor extra; el hub rechaza el cierre sin ella (`missing_justification`);
  - **no se deja cerrar** mientras ese equipo tenga movimientos de dinero del turno sin confirmar por el hub: «Esperando a que el PC de caja confirme N movimientos»;
  - el **cierre Z impreso no cambia**.
- **Avisos** (decisión del dueño):
  - **al cajero en su equipo**, con un aviso que no se quita solo y dice qué hacer con el dinero, hasta tocar «Entendido» (sobrevive a cerrar la app); el cobro no dice «Pago registrado» ni cierra la mesa solo;
  - **al dueño en el panel**, con una alerta propia, «Dinero no aplicado», con monto, mesa y quién ([PANEL.md](PANEL.md#alertas)).
- Decidido por Claude: las alertas del panel son **solo de dinero** (pagos, pagos anulados, devoluciones); una anulación de producto, una cancelación o un descuento no aplicados simplemente dejan de contarse, y el equipo que los mandó avisa.
- **Sin rejuzgar el pasado:** un evento guardado antes de la marca sigue contando como antes; no se rellena desde la tabla `conflicts`. Así los cierres y Z ya guardados se reimprimen igual. Las alertas conservan, por 14 días, el respaldo que reconoce esos eventos viejos volviendo a aplicar su pedido.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Que cada lector vuelva a aplicar el pedido para saber qué no se aplicó | Cuesta en cada reporte y cada cierre, y la nube y el hub podrían juzgar distinto si les faltan eventos del pedido. El veredicto es del hub, que lo tomó con todo a la vista. |
| Rechazar el pago en lugar de guardarlo | El equipo sin red ya pudo haber recibido el dinero: un rechazo lo borra de la cuenta sin dejar rastro de que hubo que devolverlo. Guardado y marcado, queda la constancia y el aviso. |
| Ponerlo en el cierre Z impreso | El dueño no lo eligió: el Z queda como estaba; el renglón va en la pantalla del cierre y en el panel. |
| Rellenar la marca en los eventos viejos desde `conflicts` | Cambiaría lo que suman cierres ya impresos. |

### Consecuencias

- **Publicación en orden:** primero la nube, después el hub y al final **recargar cada equipo** ([PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md)). La app sube a la versión 0.11.
- **Riesgo aceptado:** una app vieja en caché sigue contando el dinero no aplicado; el hub rechaza su cierre (`expected_mismatch`) y no avisa al cajero. Se mitiga recargando los equipos al actualizar.
- **Riesgo aceptado:** un hub restaurado de un respaldo vuelve a juzgar lo que los equipos reenvían y el veredicto puede cambiar; la nube conserva la primera copia y la otra va a `divergent_events` para revisión.

---

## ADR-018 · Los datos de cada restaurante viven en la nube: un PC de caja nuevo se instala entrando con la cuenta

**Fecha:** 13-dic-2026 · **Estado:** aceptada · **Tarea:** 1.12 · **Amplía:** [ADR-016](#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local) · **Cambia:** [ADR-013](#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña) (cómo se identifica a quien administra)

Decisión del dueño del 13-dic-2026. Faro es **multirestaurante**: todos los datos de un restaurante deben estar en la nube. Al instalar el hub e iniciar sesión, Faro reconoce a qué restaurante pertenece el usuario y baja sus datos. Lo pidió al ver que la guía de instalación del piloto pasaba la carpeta de datos del Mac al PC de Windows con una memoria USB.

### Decisión

- **La nube es la fuente de todos los datos del restaurante**, no solo de los eventos:
  - la carta (productos, variantes, opciones y precios);
  - el plano (zonas, mesas y elementos);
  - la configuración (medios de pago, propina, redondeo, umbrales, día operativo);
  - las estaciones, las impresoras y los datáfonos;
  - el personal y los roles.

  El hub guarda una copia de trabajo para operar sin internet ([ADR-016](#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local)). Esto adelanta la parte de la tarea 1.11b que lleva esos datos a la nube.
- **Quien administra entra con su correo.** El correo es único en todo Faro y está asociado a uno o varios restaurantes (y sus sedes). Así el usuario ya dice de qué restaurante es. El resto del personal sigue como en [ADR-013](#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña): meseros con PIN y caja con usuario y contraseña, únicos dentro de su restaurante.
- **Los PIN de los meseros también van a la nube**, protegidos igual que las contraseñas (huella que no se puede leer). En un PC de caja nuevo cada mesero entra con su PIN de siempre.
- **Instalar un PC de caja:**
  1. el instalador ya no pregunta «Traer los datos de otro PC de caja»;
  2. al abrir Faro por primera vez, pide **correo y contraseña** de alguien con permiso para administrar equipos;
  3. si esa cuenta tiene varios restaurantes o sedes, se elige cuál;
  4. la nube registra el hub de esa sede (reemplaza el código de un solo uso de la tarea 1.10) y le baja todo;
  5. los pedidos abiertos y el turno de caja abierto se reconstruyen con los eventos guardados en la nube;
  6. un restaurante nuevo, sin datos en la nube, empieza vacío y se configura en la caja.
- **Una caja por sede:** si la sede ya tenía un hub registrado, el nuevo lo reemplaza y el anterior queda revocado. Así no hay dos cajas pisándose los datos.
- **Las impresoras** bajan con sus direcciones, pero las direcciones son del local: si en el PC nuevo no responden, la caja lo avisa para corregirlas.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Copiar la carpeta de datos de otro PC (memoria USB) | Depende de tener el PC viejo a mano y de una copia que solo está en el local. Con muchos restaurantes no escala. |
| Código del restaurante + usuario para entrar | Un dato más que recordar; el dueño prefiere que el usuario ya diga de qué restaurante es. |
| No guardar los PIN en la nube y reasignarlos | Cada cambio de PC obligaría a repartir PIN nuevos a todos los meseros. |
| Instalar el piloto ya con la memoria y migrar después | El dueño prefiere que el piloto arranque desde el primer día con el flujo definitivo. |

### Consecuencias

- **Cuentas con correo:** hace falta una cuenta global por persona administradora, con su correo, ligada a uno o varios restaurantes y sedes. Cómo se crea la primera y cómo se recupera la contraseña quedó decidido abajo, en «Cómo quedó».
- **Hay que revisar quién manda sobre la carta y el personal** cuando se editan en la caja con internet: se editan en la nube y bajan al hub (camino nube → hub de ADR-017). Sin internet no se editan ([ADR-016](#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local)).
- **El piloto se instala con este flujo.** Primero se suben a la nube los datos que hoy tiene el hub del Mac; después se instala el PC de Windows entrando con la cuenta.
- La guía [PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md) cambia la sección 1 cuando esté la tarea 1.12.

### Cómo quedó (tarea 1.12, 13-dic-2026)

Decisiones del dueño del mismo día, preguntadas al implementar:

| Pregunta | Decisión |
|---|---|
| ¿Cómo se crea la primera cuenta de un restaurante? | **La crea Faro** con el comando de administración (`admin account <correo> "<nombre>"`). Sale una contraseña temporal, que se ve una sola vez; al entrar por primera vez, la persona pone la suya. |
| ¿Cómo se recupera la contraseña de la cuenta? | **La restablece Faro** con el mismo comando (`admin reset-password <correo>`): otra contraseña temporal. El enlace por correo queda para cuando haya dominio propio y envío de correos. |
| ¿La contraseña de la cuenta y la del usuario de la caja son la misma? | **Separadas.** La cuenta sirve para instalar PC de caja (y más adelante el panel). En la caja cada uno entra con su usuario. En un restaurante nuevo, el administrador de la caja nace con el mismo nombre, un usuario sacado del correo (`ana.gomez@…` → `ana.gomez`) y la misma contraseña; después cada una cambia por su lado. |
| ¿Qué historia baja un PC nuevo? | **Lo que la operación necesita sin internet**, palabras del dueño: «los reportes, historial de ventas y eso que no es para la operación pueden consultarse por internet». Baja todos los eventos de los pedidos abiertos, los del turno de caja abierto (desde el día en que se abrió) y los de ayer y hoy. Los reportes de días anteriores se ven en el panel del dueño, y la pantalla de Reportes de la caja lo avisa. |

**Quién escribe los datos.** *(Reemplazado el 18-dic-2026 por el [ADR-021](#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano): la nube es la dueña de esos datos, la caja edita a través de ella y la copia `copy` se retiró. Queda abajo lo que se decidió entonces.)* Se eligió **ampliar las instantáneas** y no hacer todavía de la nube la autoridad de la edición (eso sigue en la tarea 1.11b). El hub sigue siendo el que edita la carta, el plano y el personal, y sube a la nube una **copia completa de la sede** (instantánea `copy`) cada vez que cambia: todas las filas de esas tablas, con sus versiones e historial del catálogo, y las credenciales solo como verificadores `scrypt`. Como hay una sola caja por sede, hay un solo escritor y no hay nada que mezclar. Hacer de la nube la autoridad habría exigido que la caja no pudiera editar sin internet y llevar a la nube toda la validación de la edición (personal, roles, carta). Era mucho más trabajo y más riesgo para el piloto, sin ganar nada mientras haya una caja por sede.

**PIN portables.** Antes el PIN se guardaba como HMAC con la clave del PC (`pin-key`), así que otro PC no podía comprobarlo. Ahora es un verificador `scrypt` determinista con una sal por restaurante (`restaurants.pin_salt`): se puede buscar a la persona por su PIN y viaja en la copia. Al arrancar, el hub convierte los PIN viejos (prueba los 10 000 posibles con la clave) y desde entonces perder `pin-key` ya no invalida los PIN.

**Riesgos aceptados (revisión del 13-dic-2026).**
- **Los PIN se pueden adivinar con su verificador.** Un PIN de 4 dígitos se adivina en unos 8 minutos con su verificador, y el PIN de un supervisor autoriza anulaciones y descuentos. Los verificadores solo están en el PC de caja y en la copia de la nube, que solo lee el hub de esa sede. Además, un PIN solo sirve desde un equipo que ya entró en el local. Si se exige más, la solución es no subir los PIN de quien autoriza y pedirles otro paso en el PC nuevo. **El dueño aceptó este riesgo el 17-dic-2026 y dejó los PIN en 4 dígitos.** Se le ofrecieron 6 dígitos para quien autoriza, o para todos.
- **La contraseña del administrador de un restaurante nuevo es la de la cuenta** (decisión del dueño). Su verificador queda en ese PC y en su copia: quien robe el PC puede intentar adivinar la contraseña de la cuenta sin conexión. Por eso conviene una contraseña larga. Si se cambia en la caja, deja de ser la misma.
- **Calcular un PIN tarda.** scrypt bloquea el hub unas decenas de milisegundos por PIN. Cada PIN se calcula una vez por arranque y queda en memoria, así que la hora pico no traba la sincronización.

**El turno de caja abierto (decisión del dueño, 13-dic-2026): la caja nueva lo sigue.**
- **Qué pasaba:** el turno queda atado al equipo de caja donde se abrió. Como los equipos no viajan al PC nuevo, nadie podía cobrar en ese turno ni cerrarlo.
- **Cómo queda:** con el evento `ShiftRegisterChanged`, quien tenga el permiso de cerrar caja lo sigue desde la caja nueva. Cobra y cierra con lo que ya tiene, y el cierre Z da lo mismo que en el PC viejo.
- **Cuándo lo acepta el hub:** solo si la caja anterior ya no está en uso aquí, para que no queden dos cajones con un mismo arqueo.
- **Alternativas descartadas:**
  - solo arquear y cerrar en la nueva: obliga a abrir otro turno en medio del servicio;
  - exigir cerrar la caja antes del cambio: no sirve si el PC se dañó.
- **De paso:** una tableta de caja dañada se resuelve igual, retirándola en **Personal y roles → Equipos**.

**Lo que baja.** La auditoría de dinero encontró que bajar solo los días recientes deja cuentas incompletas:
- un pago anulado hoy que se cobró la semana pasada;
- el primer cierre de una cuenta reabierta;
- un turno abierto ayer y cerrado en la madrugada de hoy.

Por eso la bajada se completa: cada turno que toca la ventana baja desde su apertura, y cada pedido baja entero.

**Corte en cada paso.**
1. Antes de registrarse en la nube, el hub guarda qué eligió la persona (`setup-pending.json`, etapa `claim`). Si el PC se apaga sin saber si la nube lo registró, al volver la persona entra otra vez con su correo y el hub repite el mismo registro: la nube lo acepta con otra sesión de la misma cuenta, para el mismo hub y la misma sede.
2. Registrado, sigue la etapa `download`, que continúa sin volver a entrar.
3. Un restaurante nuevo se crea con su administrador en una sola transacción.
4. Restablecer la contraseña de una cuenta anula sus sesiones abiertas.
5. Las rutas de instalación solo aceptan el encabezado `Host` de este PC, contra páginas que se hagan pasar por él (DNS rebinding).

**Cómo se registra el hub nuevo.**
- La cuenta entra (`POST /v1/accounts/sign-in`) y recibe un ticket de 30 minutos. Con él elige restaurante y sede, y registra el hub (`POST /v1/hubs/claim`). El código de un solo uso de la tarea 1.10 sigue existiendo, pero ya no hace falta para instalar.
- Si la sede ya tiene un PC de caja, la caja pide confirmar el reemplazo. El anterior queda revocado y su credencial deja de servir.
- **La secuencia sigue donde la dejó el PC anterior:** el hub nuevo arranca desde la última secuencia que la nube tiene seguida del anterior (`start_sequence`). Los eventos bajados conservan sus secuencias originales. Lo que el PC viejo no alcanzó a subir no llega al nuevo; la pantalla de reemplazo lo dice.
- Si la instalación se corta después de registrar el hub, el siguiente arranque ofrece «Seguir bajando los datos» sin volver a entrar (`setup-pending.json`). La importación va en una sola transacción: nunca queda a medias.
- Los equipos (celulares, cocina) no viajan: cada uno vuelve a entrar en el PC nuevo. Las fotos de la carta todavía no suben a la nube (pendiente en el ROADMAP).
- Al terminar, la caja prueba cada impresora de red. Las que no responden aparecen en el resumen, con qué revisar.

**Solo desde el propio PC.** El modo instalación solo existe con `FARO_SETUP=cloud`, que pone el servicio de Windows. Atiende la instalación únicamente desde el mismo PC (127.0.0.1): un celular de la red ve que la caja todavía no está instalada. En desarrollo y en las pruebas, una carpeta vacía sigue creando un restaurante local, como antes.

---

## ADR-019 · Una sola forma de entrar: correo para todos menos los meseros

**Fecha:** 17-dic-2026 · **Estado:** aceptada · **Cambia:** [ADR-008](#adr-008--inicio-de-sesión-solo-con-pin-generado-por-el-sistema) y [ADR-013](#adr-013--acceso-por-rol-meseros-con-pin-desde-la-ip-caja-con-usuario-y-contraseña) (quién usa PIN y quién contraseña), [ADR-017](#adr-017--panel-del-dueño-en-la-nube-en-vivo-y-con-acciones-a-distancia) (cómo se entra al panel) y [ADR-018](#adr-018--los-datos-de-cada-restaurante-viven-en-la-nube-un-pc-de-caja-nuevo-se-instala-entrando-con-la-cuenta) (la contraseña de la cuenta y la de la caja dejan de estar separadas)

Decisión del dueño del 17-dic-2026. Una persona tiene **una sola forma de entrar a Faro**, igual en la caja, en el panel web y al instalar un PC de caja. Los PIN quedan solo para los meseros y para autorizar en el salón. El administrador del sistema **no es** el administrador en sitio.

### Decisión

- **Con correo y contraseña entran todos menos los meseros:** administración del sistema, caja y reportes. Es la cuenta de Faro con correo del ADR-018, única en todo Faro, y la misma contraseña sirve en la caja, en el panel y al instalar un PC.
  - **En la caja funciona sin internet:** el PC de caja guarda la huella de la contraseña de cada persona de su restaurante (no se puede leer) y la baja de la nube cuando cambia.
  - **La fuente de la contraseña es la nube.** Cambiarla pide internet. Cuando cambia, el PC de caja baja la huella nueva y cierra las sesiones abiertas de esa persona.
  - **Mínimo 10 caracteres.**
  - **La caja puede usar un correo compartido** (por ejemplo `caja@turestaurante.co`): decisión del dueño, para no pedirle correo a cada cajero que rota. Se acepta que entonces no se sabe qué cajero cobró, como hoy con el usuario «Caja».
- **Dos papeles distintos:**
  - **Administrador del sistema** (dueño o quien configura): entra con correo. Maneja la carta, el personal, las impresoras, caja y pagos, la instalación de PC y el panel. **No tiene PIN** y no autoriza en el salón.
  - **Supervisor** (el administrador en sitio, jefe de salón): entra con **PIN**, toma pedidos como un mesero y **autoriza con su PIN** anulaciones de lo enviado, descuentos, cortesías, cancelar un pedido y pasar una mesa a otro mesero. **No configura nada.**
  - **Solo el supervisor autoriza con PIN.** Si no hay supervisor en el turno, el cajero lo hace desde la caja con su propia sesión, no con PIN.
  - Reglas que hace cumplir el hub:
    - quien tiene permisos de configurar o de caja entra con correo y no tiene PIN;
    - quien entra con PIN no puede tener esos permisos;
    - un PIN solo autoriza las acciones de la lista.
- **Reportes** (por ejemplo el contador) entra con correo y, por defecto, también al panel web.
- **Personas que trabajan en varios restaurantes:** una sola cuenta y una sola contraseña, con un rol en cada restaurante. En el panel eligen el restaurante. Al instalar un PC solo ven los restaurantes donde pueden administrar equipos.
- **Crear a alguien sin internet:** quien administra el personal le pone correo y una contraseña temporal, y la persona entra de inmediato en esa caja. Al volver el internet:
  - si el correo no tenía cuenta, se crea con esa contraseña, que debe cambiar;
  - si ya tenía cuenta, entra una vez con su contraseña de siempre para ligarla. La caja no puede ligar una cuenta existente solo con escribir el correo, porque si pudiera, un administrador de un restaurante podría quedarse con la huella de la contraseña de alguien que usa Faro en otro.
- **Contraseña olvidada:**
  - con internet, quien administra el personal le da una contraseña temporal que debe cambiar;
  - **sin internet, una contraseña temporal que sirve solo en ese PC** hasta que vuelva la conexión; después vale la de Faro. Así nadie queda por fuera en pleno servicio;
  - si la persona trabaja en otro restaurante, solo Faro la restablece (`admin reset-password`), hasta que haya envío de correos.
  - Una contraseña temporal puesta sin internet deja entrar, y se pide cambiarla cuando haya red.
- **Instalar un PC de caja** pide una cuenta que pueda administrar equipos en ese restaurante (o la del dueño creada por Faro). Un cajero no puede instalar ni reemplazar la caja.
- **Los usuarios que ya existen** (en el piloto: el administrador, «Caja» y «Reportes») **se migran, no se borran**: sus ids están en los eventos, los cierres y los reportes. Quien administra les pone correo en Personal y roles. Mientras quede alguien activo sin correo, la caja sigue aceptando su usuario y contraseña de antes; cuando todos tengan correo, deja de aceptarlos. Al ligar la cuenta del dueño, **la contraseña local del administrador deja de valer** y vale la de Faro.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Correo solo para administración y dueño | El dueño quiere una sola forma de entrar para todos menos los meseros. |
| El mismo administrador con correo y PIN | Mezcla configurar con autorizar en el salón; el dueño los quiere separados. |
| El cajero también autoriza con PIN | Mezcla los dos papeles. Sin supervisor, el cajero autoriza desde la caja con su sesión. |
| Un correo por cajero | Más trazable, pero el dueño prefiere un correo de caja compartido porque los cajeros rotan. |
| Sin internet no se restablece nada | Puede dejar a un cajero sin entrar en pleno servicio. |
| Ligar una cuenta existente solo con su correo | Dejaría a un administrador de un restaurante quedarse con la huella de la contraseña de alguien que usa Faro en otro. |

### Consecuencias

- **Camino nube → hub nuevo** para las contraseñas: la caja baja las huellas de su restaurante cuando cambian, y sube a la nube las personas nuevas (antes de la 1.11d).
- **La contraseña viaja del celular al PC de caja sin cifrar dentro del local** (ADR-001). Hoy ya pasa con la de la caja, pero ahora esa contraseña también abre el panel y otros restaurantes. **Riesgo aceptado:** por eso el Wi-Fi del personal debe estar separado del de los clientes ([PUESTA_EN_MARCHA.md](PUESTA_EN_MARCHA.md)).
- **Quien robe un PC de caja** puede intentar adivinar sin conexión las contraseñas de su gente, que también sirven en el panel. Se mitiga con el mínimo de 10 caracteres y una huella lenta.
- **Roles de fábrica:** «Administrador» pasa a llamarse **«Administrador del sistema»**; aparece **«Supervisor»**; siguen «Caja», «Reportes» y «Mesero». El hub reconoce los roles de fábrica por una clave y no por el nombre.
- Migraciones nuevas: la 0004 del hub (correo, PIN opcional, clave del rol) y la 4 de la nube (membresías por restaurante, permisos de cada persona para el panel).
- **Orden de publicación:** primero la nube, después el hub y al final recargar cada equipo. Mientras tanto la nube acepta lo viejo.

### Cómo quedó (tarea 1.15, 17-dic-2026)

**Decididas por el dueño el 18-dic-2026** (antes «validar con el dueño»):
- **El rol se sigue llamando «Cajero»** (el ADR dice «Caja», que en el piloto es el nombre de la persona con el correo compartido).
- **El Cajero de fábrica conserva cortesías y cancelar un pedido**, para que sin supervisor en el turno los haga desde la caja con su sesión. Solo en restaurantes nuevos: en un hub existente los permisos de sus roles no cambian.
- **Mientras alguien tenga una contraseña temporal, solo puede cambiarla.** «Con internet» quiere decir que la última petición del PC de caja a la nube tuvo una respuesta buena (`reachable`), no que la subida diga «subiendo». Con internet, el hub (no solo la app) responde a cualquier otra acción de esa sesión con `must_change_password` (403) y pone en revisión sus eventos, hasta que la cambie; cerrar la sesión, cambiarla y ligar su cuenta sí se permiten. Sin internet deja trabajar y se la pide cuando vuelva la red. Quien está por confirmar su cuenta no queda bloqueado: solo su contraseña de Faro la liga.

Decisiones tomadas al implementar, por la opción más segura, **(validar con el dueño)**:
- **La contraseña temporal la escribe quien administra el personal** (10 caracteres o más), como «le pone correo y una contraseña temporal»; el sistema no la inventa.
- **Una temporal puesta sin internet**, al volver la red, pasa a ser la de Faro si la cuenta es solo de ese restaurante (y pide cambiarla); si la cuenta está en otro restaurante, se olvida y vale la de Faro.
- **Quien está por confirmar** sigue entrando en esa caja con su temporal; solo su contraseña de Faro liga la cuenta.
- **Al fallar la entrada en la caja**, el hub le pregunta a la nube en segundo plano y responde el fallo sin esperar: así ningún fallo delata qué correos existen. Quien cambió su contraseña en el panel y la usa en la caja antes de que baje entra al segundo intento.
- **El dueño creado por Faro** entra al panel cuando su cuenta queda ligada a una persona del restaurante: se le pone su correo en Personal y roles y entra una vez en la caja con su contraseña de Faro. Hasta entonces sigue el usuario de antes.
- **Autoriza con PIN quien entra con PIN y tiene el permiso, como el Supervisor:** un rol propio del restaurante con alguno de esos permisos también autoriza. Está bien así porque quien entra con PIN no puede tener permisos de configurar ni de caja, y un PIN solo autoriza las cinco acciones de la lista.
- **Emparejar la pantalla de cocina** se aprueba con la sesión abierta de quien administra equipos, ya no con PIN.
- **Una sesión del panel abierta con la cuenta queda en la sede donde se abrió.**
- **Un hub creado sin la nube** (desarrollo) nace con el usuario `admin` y su contraseña, sin PIN; se migra poniéndole correo.
- **Quien está por confirmar** ve en la caja «Liga tu cuenta de Faro»: escribe su contraseña de Faro (`POST /api/account/confirm`) o sigue con la temporal en ese PC.
- **La contraseña de `pnpm reset-admin` se queda en el PC de caja** (`local_override_kind = 'recovery'`, migración 0005): nunca sube a la nube, y al volver la red vale la de Faro. Solo la temporal que da quien administra el personal sin internet sube como la de Faro. Las temporales que ya existían antes de la 0005 no tienen origen conocido y quedan como `recovery`: quien la recibió de Personal entra con su contraseña de Faro al volver la red.
- **Una sesión abierta con una temporal de ese PC** (`sessions.local_override`) se cierra cuando esa temporal se olvida, la nube la rechaza o vence, salvo la sesión donde la persona acaba de probar su contraseña de Faro (al cambiarla o ligar su cuenta). Nunca probó la contraseña de Faro.
- **Quien todavía entra con un usuario de antes** cambia su contraseña en la caja sin internet, como antes: esa contraseña es del PC de caja.
- **Una persona archivada o pasada a PIN deja de recibir su huella** en ese restaurante: la nube deja de mandarla cuando todas las instantáneas `members` del restaurante llegaron después de que se confirmó la cuenta y ninguna la trae con ese correo. Una instantánea de antes de la confirmación no dice nada de ella: mientras tanto la cuenta sigue protegida. Lo mismo cuenta para el restablecimiento: una membresía vieja en otro restaurante no lo bloquea, pero una recién confirmada sí, y un acceso que dio Faro allí también, aunque esté por confirmar. Cada restaurante se juzga con su propio contexto de seguridad por fila. Solo un restaurante que nunca tuvo instantánea `members` (hubs de antes de la 1.15) manda todas las huellas confirmadas.
- **Al revocar el último PC de caja de una sede** se borran sus `restaurant_members` y mueren las sesiones del panel abiertas allí con la cuenta: nadie entra al panel ni instala un PC por lo que dijo ese hub. El acceso que dio Faro sigue. Su instantánea `members` queda vacía y con la fecha de la revocación: el PC nuevo no recibe huellas hasta mandar la suya.
- **El panel y la instalación comparan también el correo** de la cuenta con el de la persona en la instantánea.
- **En el panel sigue la entrada con restaurante y usuario** como opción secundaria mientras dure la transición.

**Cierre de la Fase 1 (19-dic-2026):**
- **Huellas y protección son dos reglas.** Quién recibe huellas en un PC de caja (`ACTIVE_LINK`) solo cuenta las instantáneas de sedes con un PC activo.
- **Una sede que todavía no subió su primera lista de personal** protege la cuenta de quien confirmó ahí (`PROTECTING_LINK`): otro restaurante no puede restablecerle la contraseña. No le da huella hasta que llegue la lista.
- **Al cambiar el sello de las cuentas**, el hub vuelve a subir su lista aunque no haya cambiado.
- **Las sesiones de antes de la 0005** abiertas con la contraseña de recuperación quedan marcadas por la migración 0011 del hub.

**Migraciones:** la 0004 del hub (`user_credentials` con correo, PIN opcional, `account_link`, `must_change_password`, `local_override`, `cloud_password_at`; `roles.system_key`), la 0005 del hub (`local_override_kind` y `sessions.local_override`) y la 4 de la nube (membresías, `restaurant_members`, `panel_sessions.account_id` y `location_id`, instantánea `members`).

---

## ADR-020 · Acciones a distancia desde el panel: el camino nube → hub

**Fecha:** 18-dic-2026 · **Estado:** aceptada · **Tarea:** 1.11d · **Cierra:** lo que el [ADR-017](#adr-017--panel-del-dueño-en-la-nube-en-vivo-y-con-acciones-a-distancia) dejó «por definir» (cómo llegan las acciones del panel al PC de caja) · **Usa:** [ADR-019](#adr-019--una-sola-forma-de-entrar-correo-para-todos-menos-los-meseros) (quién autoriza)

Decisiones del dueño del 18-dic-2026, con la investigación oficial de Cloudflare en [cloudflare-nube-a-hub.md](integraciones/cloudflare-nube-a-hub.md).

### Decisiones del dueño (18-dic-2026)

- **Autorizar a distancia** lo que hoy pide el PIN de un supervisor lo puede hacer quien tenga el permiso nuevo **«Autorizar a distancia»** (`authorize_remotely`). De fábrica lo tiene el Administrador del sistema, y cada restaurante puede dárselo a otro rol. El mesero ve «Pedir autorización a distancia» junto al PIN.
- **La solicitud vence a los 5 minutos.** El mesero también puede cancelarla antes.
- **Bloquear a una persona** cierra al instante todas sus sesiones y no la deja entrar, ni con PIN ni con correo, en ese restaurante hasta que alguien la desbloquee. Es reversible, distinto de archivar, y queda registrado quién la bloqueó, cuándo y por qué.
- **Confirmación:** bloquear y cerrar sesiones piden un «¿Seguro?». Autorizar y agotar van directo. No se vuelve a pedir la contraseña.
- **Del ADR-017:** el hub valida cada acción con sus reglas y permisos, y la registra con usuario, dispositivo y hora. Las acciones solo funcionan mientras el local tiene internet, y el panel dice si se aplicaron o no.

### Decisión: el camino nube → hub

- **WebSocket saliente del hub a un Durable Object por sede** (`HubChannel`, `apps/cloud/src/hub-channel.ts`), con la API de hibernación. El hub solo necesita salida por el 443: no hay puertos que abrir en el router del restaurante.
  - El hub abre `GET /v1/hubs/channel` con `Authorization: Bearer <credencial>`, la misma de `POST /v1/events`. **El Worker valida la credencial antes de pasar al objeto**, y le pasa el id del hub en `x-faro-hub-id`. El objeto lo guarda en el adjunto del socket (`serializeAttachment`) y en la etiqueta `hub:<id>`, así no revalida después de hibernar.
  - Un PC de caja por sede (ADR-018): un socket nuevo cierra los viejos con **4409**.
  - **Latido sin despertar al objeto:** el hub manda el texto `ping` cada 30 s y `setWebSocketAutoResponse` responde `pong`. Sin `pong` en 10 s, el hub cierra y reconecta. El objeto no tiene `setTimeout`, `setInterval` ni alarmas: así hiberna entre latidos y no cobra duración. «Conectado» es un socket cuyo último latido tiene menos de 90 s (`getWebSocketAutoResponseTimestamp`).
  - **Reconexión del hub** a los 1, 2, 5, 10, 30 y 60 s (y luego cada 60 s), con azar. Es obligatoria: Cloudflare corta los WebSocket al publicar código o en actualizaciones del runtime.
- **Comandos con id, ack y resultado** (`packages/core/src/remote/protocol.ts`), generales para que la 1.11b baje la carta por el mismo camino:
  - un comando es `{ id, kind, data, by, issued_at, expires_at }`; vale 2 minutos;
  - el objeto lo guarda en su almacenamiento **con el hub al que se mandó** antes de enviarlo. El hub lo guarda en su base y responde `ack`; solo ese ack lo borra del objeto;
  - si el hub reconecta, manda `hello` y el objeto le reenvía lo suyo que no confirmó y no ha vencido. Otro PC nunca recibe comandos que no eran suyos;
  - el resultado (aplicado o rechazado con el motivo del hub) vuelve por HTTP (`POST /v1/hubs/commands/results`), con reintentos hasta que la nube lo tiene. La nube guarda el resultado y avisa a los paneles por el aviso en vivo que ya existía (`PanelLive`, motivo `actions`);
  - un comando sin respuesta pasado su tiempo (más 15 s) se ve en el panel como «venció». Se calcula al leer, sin temporizador.
- **Revocar un hub cierra su socket** con **4403** y descarta sus comandos pendientes. Registrar un PC nuevo para la sede cierra los sockets de los otros y descarta sus pendientes.
- **Sin conexión, el panel lo dice antes de intentar** («El local no tiene conexión: no se puede aplicar ahora», 409 `hub_offline`) y no guarda ni manda nada: ninguna acción queda a medias.

**Por qué una clase nueva (`HubChannel`) y no `PanelLive`:**
- `PanelLive` despierta con cada mensaje de los paneles abiertos. Si el hub viviera en el mismo objeto, un panel muy activo lo mantendría despierto más de los 300 s de `max_delay`, y al publicar código se cortaría el socket del hub (sección 4 de la investigación). Separados, el objeto del hub hiberna entre latidos y casi nunca se corta.
- Tienen permisos distintos: `PanelLive` nunca lleva datos del restaurante (solo «cambió»), y `HubChannel` lleva comandos. Separarlos evita que un error mande un comando a un panel o un aviso de panel al hub.
- El costo es el mismo: los dos hibernan, y un objeto más por sede cuesta centavos al mes.

### Decisión: las acciones

El hub decide con sus propias reglas (`apps/hub/src/remote/actions.ts`). La copia de los permisos en la nube puede estar atrasada, así que el hub exige siempre `remote_access` y además el permiso de cada acción:

| Acción | `kind` | Permiso | Qué hace el hub |
|---|---|---|---|
| Agotar o desagotar un producto o variante | `product_availability` | `mark_product_sold_out` | Emite `ProductSoldOut` o `ProductAvailable` con la persona del panel y el equipo «Panel en la nube» de la sede |
| Cerrar las sesiones de una persona | `close_sessions` | `manage_users` | Cierra todas sus sesiones en la sede y los equipos salen al instante (`sessions_closed`) |
| Bloquear | `block_user` | `manage_users` | Guarda quién, cuándo y el motivo (`users.blocked_*`, obligatorio, hasta 200 letras), cierra sus sesiones y no la deja entrar con PIN ni con correo |
| Desbloquear | `unblock_user` | `manage_users` | Borra el bloqueo |
| Responder una solicitud | `authorization_decision` | `authorize_remotely` | Aprueba o rechaza (abajo) |

- **Nadie se bloquea ni se cierra las sesiones a sí mismo**, y siempre queda alguien que puede administrar el personal.
- **Bloquear no es archivar:** la persona conserva su rol, su PIN y su cuenta. Sale de las instantáneas que dan acceso al panel (`remote_users`, `members`), así que su sesión del panel también muere. En Personal y roles, de la caja y del panel, se ve «Bloqueada: motivo», con quién y cuándo. Desde la caja se bloquea y desbloquea igual (`POST /api/staff/people/block` y `/unblock`).
- **Los eventos de alguien bloqueado:** los hechos después del bloqueo se rechazan (`user_blocked`); los de antes que lleguen tarde quedan en cuarentena para revisar.
- **Un comando que el PC no terminó** (se apagó en medio): si la nube lo reenvía, se termina; si ya venció, al arrancar queda «interrumpido» y el panel dice que revisen en el local. El trabajo de cada comando y su resultado van en una sola transacción.

### Decisión: autorizar a distancia

1. En el equipo, donde se pide el PIN, aparece **«Pedir autorización a distancia»**. El equipo arma el evento (sin firmar) y lo manda al hub (`POST /api/authorizations/remote`).
2. **El hub no le cree al equipo qué pide:**
   - valida el evento;
   - comprueba que sea de esa sesión, esa persona y ese equipo;
   - saca la acción de `permissionFor` (una cortesía es `comp` aunque sea un `DiscountApplied`) y la huella del contenido;
   - lo describe para el panel desde **su propio pedido**: mesa, número del día, producto, cantidad, monto (precio por unidad con modificadores × cantidad; el neto del pedido al cancelarlo; la suma de un descuento) y, al pasar una mesa, «Pasa a …». Al **quitar** un descuento o una cortesía (`DiscountRemoved`, desde el cierre de pendientes de la Fase 1), el monto es lo que la cuenta vuelve a cobrar y el detalle dice «Quitar el descuento…» o «Quitar la cortesía…».
3. Sin el canal abierto, el hub responde 503 y el equipo dice que pida el PIN.
4. El hub sube la solicitud a la nube (`POST /v1/hubs/authorization-requests`), y cada cambio de estado también. El panel la muestra arriba de todas las pestañas, con un contador, solo a quien tiene `authorize_remotely`. Quien la pidió no puede autorizarla.
5. «Autorizar» o «Rechazar» baja como comando. El hub, si la solicitud sigue pendiente, la persona tiene el permiso y no está bloqueada, crea **la misma fila de `authorizations` que da un PIN**, con `remote_request_id`. Se emite solo una aprobación por evento.
6. El equipo espera con una cuenta regresiva (pregunta cada 3 s y oye el aviso `remote_authorization` del hub). Aprobada, firma el mismo evento con la aprobación y lo manda, como con un PIN. Para el dinero (descuentos, cortesías) y para pasar la mesa, el equipo muestra el cambio como hecho solo cuando el hub lo confirma (`recordRemotelyAuthorizedConfirmed`): si el pedido cambió entretanto, el hub lo rechaza y el equipo lo dice.
7. **El reductor lo acepta igual que un PIN**, con estas condiciones:
   - el mismo evento, contenido, sesión y acción;
   - el pedido sin cambios desde que se pidió (`order_sequence`): lo que vio el panel es lo que se aplica;
   - la hora del evento dentro de la ventana de la solicitud;
   - quien decidió todavía tiene `authorize_remotely`;
   - se usa una sola vez.
   
   `acceptance.authorized_by_id` queda con quien autorizó a distancia.
8. **Vence a los 5 minutos** (temporizador del hub y revisión al leer). El mesero puede cancelarla antes; cerrar la ventana mientras espera también la cancela.
9. **Dinero:** no cambia ningún cálculo. El descuento y la cortesía se calculan en el equipo como siempre ([DINERO.md](DINERO.md)). El monto del resumen usa las mismas funciones de `@pos/core` y solo se muestra.

**Descuentos, cortesías y pasar una mesa:** la autorización a distancia es general y funciona para las cinco acciones del ADR-019 en el hub, la nube y el panel, con pruebas de cada una. **En el equipo solo está conectada para anular lo enviado y cancelar un pedido**, porque hoy la app no tiene pantallas para aplicar un descuento, una cortesía ni pasar una mesa. Cuando se construyan, basta llamar `requestRemoteAuthorization` con su evento y usar `AskRemotely` junto al PIN (decisión del coordinador durante la tarea).

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Long-polling del hub al Worker | Una petición en curso no deja hibernar al objeto y se cobra la duración. Unos 10 millones de peticiones al mes para 100 hubs, y un 524 posible a los 125 s. |
| Server-Sent Events | Solo va de la nube al hub: la respuesta necesita otro `POST`. Un stream abierto tampoco deja hibernar, y lo que se pierde al cortarse no se recupera. |
| Reusar `PanelLive` para el hub | Los paneles lo mantienen despierto y un despliegue cortaría el socket del hub. Además, mezcla avisos sin datos con comandos. |
| Latido o temporizador de vencimiento dentro del objeto | No dejaría hibernar: el costo pasaría de centavos a cientos de dólares al mes para 100 sedes. |
| Que el equipo mande el resumen y la huella | Un equipo podría pedir aprobación para una cosa y mostrar otra en el panel. El hub lo saca del evento y de su pedido. |
| El paquete `ws` en el hub | El `WebSocket` de Node 24 (undici) acepta la cabecera `Authorization` y el latido es de texto. Una dependencia menos en el archivo único del instalador. |
| Pedir la contraseña otra vez para bloquear | El dueño prefiere un «¿Seguro?»: la sesión del panel ya pidió la contraseña. |

### Por validar

- Cuánto tarda el borde de Cloudflare en cerrar un WebSocket sin tráfico. La documentación no lo dice; el latido de 30 s debería alcanzar. **(validar en producción)**
- Si los `ping` de la auto-respuesta cuentan como mensajes facturables. **(medir en el tablero de Cloudflare tras una semana)**
- La latencia real del hub al borde desde Colombia, con el objetivo de 1 a 2 s. **(medir en el piloto)**
- El corte y la reconexión del hub durante un `wrangler deploy` con el hub conectado. **(probar en el primer despliegue)**
- Decisiones tomadas al implementar, por la opción más segura **(validar con el dueño)**:
  - un comando vale 2 minutos;
  - el panel muestra los resultados de los últimos 10 minutos;
  - desbloquear va sin «¿Seguro?», porque no daña a nadie y se deshace bloqueando otra vez;
  - un cambio en el pedido mientras se espera invalida la aprobación, y hay que pedirla de nuevo.

### Revisión de Codex (18-dic-2026)

Lo que cambió tras la segunda revisión:

- **Solo el hub activo recibe comandos.** El Worker pregunta a Postgres cuál es el PC de caja activo de la sede y se lo pasa al Durable Object en cada `send` y `status`. Cualquier otro socket se cierra con 4403 y pierde sus pendientes, aunque el aviso de revocación no le haya llegado (una llamada que falló, o una conexión validada justo antes de revocar). En el hub, el canal se cierra en cuanto la subida de eventos oye el 401, y no aplica un comando sin credencial.
- **Bloquear cierra también el panel de inmediato.** Cuando la nube recibe las instantáneas `members` o `remote_users` sin «Entrar desde fuera del local» para alguien (bloqueado, archivado o sin el permiso), revoca sus sesiones del panel en ese momento y cierra sus sockets. Desbloquear no revive una cookie vieja: hay que volver a entrar.
- **El bloqueo queda en las sesiones que cerró** (`sessions.closed_by_block`). Lo hecho sin conexión antes del bloqueo y que llega tarde va a revisión, aunque la persona ya esté desbloqueada.
- **Permisos efectivos y configurados.** Bloqueada, la persona no tiene permisos efectivos. Las reglas de Personal y roles (quien entra con PIN no puede tener un permiso que exige correo) miran los permisos de su rol.
- **Agotar es idempotente.** El evento `ProductSoldOut` o `ProductAvailable` lleva el id del comando. Si el PC se apaga entre el evento y el resultado, el reenvío o el arranque lo dan por aplicado, sin un segundo evento.
- **El resumen llega hasta el tope de un pedido** (`ORDER_TOTAL_LIMIT`), no hasta mil millones. Se valida antes de guardar la solicitud. Una fila vieja que no pasa se aparta sin frenar las colas. Quitar un descuento o quitar adicionales de algo enviado no se piden a distancia: el panel no los mostraría como son.
- **Texto que Postgres no guarda** (NUL, medio par sustituto) en resultados y solicitudes es un 400. El hub aparta ese registro en vez de reintentarlo siempre.
- **En el equipo**, la acción aprobada solo se da por hecha cuando el hub acepta el evento. Si lo rechaza (el pedido cambió), dice que hay que pedir la autorización de nuevo. Sin conexión, la solicitud sigue en pantalla con su cuenta regresiva y no se cancela.
- **En el panel:**
  - un 403 esconde lo que se había leído y vuelve a preguntar los permisos de la sesión;
  - un agotado ya aplicado espera a que la carta lo muestre («Actualizando…», hasta 2 minutos) en vez de ofrecer el estado viejo.

### Consecuencias

- Migraciones nuevas: la **0006 del hub** (`users.blocked_at`, `blocked_by` y `blocked_reason`; `sessions.closed_by_block`; `remote_commands`; `remote_authorizations`; `authorizations.remote_request_id`) y la **5 de la nube** (`remote_commands`, `authorization_requests`, con seguridad por fila). En `wrangler.jsonc`, la migración `v2` del Durable Object (`new_sqlite_classes: ["HubChannel"]`).
- **Orden de publicación:**
  1. la migración 5 de la nube;
  2. el Worker, con `HubChannel`;
  3. el hub (instalador con la 0006);
  4. recargar cada equipo.
  
  Un hub viejo sigue subiendo eventos sin abrir el canal: el panel dice que el local no tiene conexión para las acciones.
- La 1.11b reusa el canal: un `kind` nuevo para «la carta cambió» y el mismo ack y resultado.

## ADR-021 · La nube es la dueña de la carta, la configuración, el personal y el plano

**Fecha:** 18-dic-2026 · **Estado:** aceptada · **Tarea:** 1.11b · **Cumple:** lo que el [ADR-016](#adr-016--nube-primero-postgres-en-neon-como-base-oficial-y-el-pc-de-caja-como-puente-local) dejó dicho (con internet, la caja edita en la nube y el hub baja) · **Reemplaza:** «Quién escribe los datos» del [ADR-018](#adr-018--los-datos-de-cada-restaurante-viven-en-la-nube-un-pc-de-caja-nuevo-se-instala-entrando-con-la-cuenta) · **Usa:** el canal nube → hub del [ADR-020](#adr-020--acciones-a-distancia-desde-el-panel-el-camino-nube--hub)

### Decisiones del dueño (18-dic-2026)

- **La caja sigue editando, pero con internet.** La caja y el panel editan lo mismo y todo pasa por la nube, que guarda una sola versión.
  - Sin internet no se edita, y la pantalla lo explica. **Agotar sí funciona sin internet**, porque es un evento.
  - Si dos personas editan lo mismo a la vez, la segunda ve **«Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.»** con lo nuevo.
- **Desde el panel se edita todo:** la carta y los precios; el personal y los roles; la configuración; el plano, las impresoras y los datáfonos. (Lo que ya llegó al panel está en «Consecuencias».)
- **Una carta por restaurante**, que vale en todas sus sedes. Cada sede agota por su cuenta. **El plano, las impresoras y los datáfonos son de cada sede.**

### Decisión

**Los registros en Postgres.** Migración **8** de la nube (`apps/cloud/src/migrations.ts`), con seguridad por fila por restaurante (rol `faro_data`, `inRestaurant()`):
- `records`: una fila por registro (`restaurant_id`, `entity`, `id`), con su `location_id` (nulo para lo del restaurante: la carta, el personal, la configuración), su `version` y su contenido en `jsonb`. El contenido son las mismas columnas que tiene la tabla del hub.
- `record_counters`: el contador de versiones de cada restaurante. Cada cambio toma el siguiente número.
- `record_changes`: el historial append-only de cada cambio, con antes, después, quién, de dónde (`panel`, `hub`, `copy`, `system`) y cuándo. De ahí sale la revisión del precio copiado (`price_mismatch`), como en `apps/hub/src/prices.ts`.
- `photos`: el manifiesto de las fotos de la carta (ver «Fotos»).

**Las reglas, una sola vez.** Las validaciones que tenía el hub (`catalog-editing.ts`, `access/staff.ts`, `printing`, las reglas de roles del ADR-019) pasaron a `@pos/core` (`packages/core/src/records`). Cada operación (`catalog.changes`, `catalog.photo`, `settings.*`, `staff.role`, `staff.person`) tiene su esquema, su permiso (los mismos de siempre) y su forma de aplicarse sobre un `RecordSet`. La nube y el hub corren el mismo código.

**Editar.** `POST /v1/panel/edits` (el panel) y `POST /v1/hubs/edits` (la caja, a través de su hub) reciben `{operation, data, after}`:
1. La nube toma el contador del restaurante con un bloqueo (`SELECT … FOR UPDATE`): las ediciones de un restaurante van de a una.
2. Carga los registros y corre la operación.
3. **Concurrencia optimista:** con `after` (la última versión que tenía quien edita), un registro que se escribe y cambió después es un **409 «Otra persona guardó antes. Revisa lo que cambió y toca Guardar de nuevo.»**, con los registros como están ahora. No se guarda nada.
4. Guarda cada registro con la versión siguiente y su historial, y avisa a los hubs.

**Bajar a los hubs.** Al guardar, la nube manda el comando `records_changed` (`{version}`) por `HubChannel` a cada sede del restaurante. Es solo un aviso: el panel no lo puede mandar.
- El hub baja lo que le falta (`GET /v1/hubs/records?after=<cursor>`, por páginas), al arrancar, al abrir el canal, con el aviso y cada 5 minutos.
- **Todas las páginas se aplican juntas** en una transacción con las llaves foráneas diferidas: una mesa puede llegar antes que su zona.
- Cada registro bajado guarda su versión de la nube (`cloud_records`, migración **0009** del hub). El hub conserva sus propias versiones del catálogo y su historial para los equipos y la revisión del precio.
- Un registro que el hub no puede aplicar se aparta y se informa; no frena los demás.
- Si cambia el rol de una persona, se archiva o cambia cómo entra, sus sesiones se cierran.
- **Sin internet, el hub sigue sirviendo** la carta, el plano y el personal con lo último que bajó. **Un hub que vuelve después de días** baja todo lo que le falta en la misma bajada.
- La nube solo le da a cada hub los registros del restaurante y los de su sede (`location_id` nulo o el suyo).

**La caja edita a través de la nube.** Las pantallas de la caja siguen iguales.
- El hub primero corre la operación en su base **sin guardar** (prueba en seco). Así responde él mismo lo que las reglas rechazan, y el conflicto con la versión que cargó la pantalla (`base_version`).
- Si pasa, la reenvía a la nube. Lo que la nube guardó se aplica en el hub antes de responder.
- **Sin internet, nada se guarda**: el hub responde 503 `offline` con «Sin internet no se puede editar…», y las pantallas quedan en solo lectura con ese aviso.
- Cada pantalla manda con su **siguiente** guardado la versión que cargó, una sola vez. Un guardado sin recargar no se revisa, para que una pantalla nunca choque con su propio guardado anterior.
- Un hub sin cuenta en la nube (desarrollo, pruebas) sigue editando solo, como antes.

**El panel edita.** Sección **Más → Editar** del panel (`apps/pos/src/panel/PanelEdit.tsx`). La carta y los precios, el plano y la marca usan los **mismos editores de la caja**: leen y guardan por una «fuente» (`floor/editing.tsx`), que en la caja es el hub y en el panel la nube. El panel arma el catálogo de edición con los registros de la nube igual que el hub.

**La copia `copy` se retira.**
- El hub ya no la sube como instantánea, así que deja de crecer con `catalog_changes` y se cierra el pendiente «la copia pasa de 4 MB» de la 1.12.
- Un PC nuevo (1.12) baja `GET /v1/hubs/copy`, que la nube **arma con los registros**: huella `records-<versión>`, una línea base del historial de precios y `history_since` para la revisión del precio.
- **Un hub viejo** que todavía la manda (`PUT /v1/snapshots/copy`) no se rompe: la nube la convierte en registros.
- Un PC que escribió sin la nube (una versión vieja, el `seed`) sube su copia **una vez**, sin el historial, y la nube la mezcla.

**Al pasar los datos (migración 8).** Cada copia que tiene la nube se vuelve registros: hoy La Spritzzería y Faro Pruebas. No se pierde nada.
- Un registro se reemplaza solo si el de la copia es más nuevo (`updated_at`) o si el que había vino de otra copia.
- **Dos sedes del mismo restaurante con cartas distintas:** la carta queda como la **unión** de las dos, y en un registro que tienen las dos gana el que se cambió de último. El plano, las impresoras y los datáfonos quedan en su sede. Hoy ningún restaurante tiene dos sedes con copia, así que no pasa; si pasara, el dueño revisa la carta unida en el panel.
- **El Cajero de fábrica** (`system_key = 'cashier'`) recibe los permisos que trae una instalación nueva. Solo recibe los que su rol nunca tuvo: uno que el restaurante le quitó a mano queda archivado y no vuelve (decisión del dueño).

**PIN y contraseñas.**
- **Se guardan solo como verificadores `scrypt`**, en el formato del hub (`apps/hub/src/access/secrets.ts`): el PIN es scrypt de `restaurante:PIN` con la sal del restaurante, a costo 15, así el hub lo reconoce como suyo.
- **La nube calcula el verificador del PIN** (en el Worker). scrypt a costo 15 son unas decenas de milisegundos de CPU por PIN. El plan pago de Workers (que la cuenta ya tiene) permite 30 s por solicitud, y una edición calcula uno o dos. No hizo falta calcularlo en el navegador del panel: así el PIN tampoco viaja más que en la solicitud TLS de quien edita.
- Un PIN nuevo sale una sola vez en la respuesta y no se guarda en claro.
- Las personas con correo: el registro no guarda su contraseña, que es la de su cuenta de Faro.
  - A los hubs la nube les entrega el verificador de la cuenta, porque la base del hub lo exige.
  - Una cuenta por confirmar (`pending`) queda así, con su verificador temporal.
- El panel nunca ve verificadores (`withoutSecrets`).

**Fotos en R2** (investigación en [cloudflare-fotos.md](integraciones/cloudflare-fotos.md)).
- Un bucket **privado**, `faro-photos` (binding `PHOTOS` en `wrangler.jsonc`), con llaves `restaurants/<restaurante>/photos/<nombre>`. El nombre es la huella del contenido, así que una foto nunca cambia.
- El manifiesto va en Postgres (`photos`). El Worker sirve cada foto con `ETag`, 304 si no cambió, y `Cache-Control: private, max-age=31536000, immutable`. **Nunca lista el bucket.**
- **Ver una foto pide sesión:** una sesión del panel de ese restaurante o la credencial de un hub de ese restaurante. Las fotos son de la carta, que es pública en el local, pero así nadie recorre las fotos de otro restaurante adivinando nombres, y no hace falta un dominio público para R2.
- El panel y la caja suben las fotos nuevas. Las que ya tenía el hub suben **una vez**, y un PC nuevo baja las que le faltan.

### Alternativas descartadas

- **Seguir con el hub como autoridad y la copia** (lo del ADR-018): no deja editar desde el panel, la copia crecía sin tope y con dos sedes habría dos escritores.
- **Editar sin internet y mezclar después:** el dueño prefirió una sola versión. Mezclar cambios de la carta o del personal hechos en dos lados pide reglas de conflicto por campo y sorpresas para quien edita.
- **Bloqueo pesimista** (quien abre un editor lo bloquea): con el panel en el celular, un editor abierto y olvidado bloquearía a la caja.
- **Calcular el PIN en el navegador del panel:** el Worker alcanza con el plan pago, y así hay una sola implementación.
- **Fotos públicas en R2 con dominio propio:** más simple de servir, pero se pueden recorrer.

### Lo que queda por validar

- **Medir en Cloudflare real** el CPU de scrypt por edición y el tiempo de una bajada grande (una carta de cientos de productos y días de cambios).
- **Que dos sedes con cartas distintas se unan** está probado con datos de prueba. Con datos reales, revisar la carta unida antes de abrir la segunda sede.
- **El panel todavía no edita** el personal y los roles, las impresoras ni los datáfonos (en la caja sí, a través de la nube). Están en el ROADMAP.
- **Un guardado sin recargar no se revisa**: si una pantalla de la caja se queda abierta mucho tiempo después de guardar, su siguiente guardado pisa lo que otro cambió en otro registro de esa pantalla. Las pantallas de carta, plano, personal y caja recargan después de cada guardado; la de cocina no siempre. Un guardado que **falla** (sin internet, rechazado o con conflicto) sí conserva la versión: el siguiente intento se revisa.
- **La unión de dos cartas** se decide registro por registro: puede quedar un producto con variantes de las dos sedes, o un impuesto con la tarifa de una sola. ~~No se valida la carta unida con las reglas después de unirla~~: desde el cierre de pendientes de dinero de la Fase 1, después de unir (migración 8 y cada copia que sube un hub) la nube revisa **toda la carta** con las reglas del editor (`reviewMenu` de `@pos/core`):
  - corrige sola lo que tiene una sola respuesta: un producto con variantes queda con el precio de la variante activa más barata (ese precio solo se muestra: se cobra la variante), y un grupo de opciones enlazado dos veces al mismo producto deja un solo enlace. Lo guarda como `system`, con la hora de la revisión, para que una copia vieja no vuelva a traer el error;
  - anota en el registro del Worker (o de la migración) lo demás: un registro que el editor rechazaría y uno activo que apunta a algo archivado o que no existe (archivarlo lo sacaría de la carta sin que nadie lo decida);
  - anota también cuando **dos sedes traen otro precio o tarifa** para el mismo registro (impuesto, producto, variante u opción): queda el cambiado de último y se avisa cuál era el otro;
  - `admin review-menu [restaurante]` hace la misma revisión cuando se quiera (antes de abrir la segunda sede) y lista lo que hay que corregir a mano en el editor.
- **Lo que trae la copia de un hub viejo** ~~no pasa por las reglas de la carta~~: desde el mismo cierre, cada registro activo de la carta que trae la copia pasa por las reglas del editor antes de guardarse (el esquema, exento sin tarifa, mínimo y máximo de un grupo), y lo que apunta a algo que no está ni en la nube ni válido en la copia tampoco entra. Lo rechazado no entra (la nube conserva el suyo) y queda en el registro del Worker; la respuesta al hub sigue siendo 204. Un registro archivado siempre entra: archivar nunca daña la carta. La migración 8 sí trae todo tal cual (cada sede lo tenía así) y luego revisa.

### Revisión del 18-dic-2026 (Codex, QA, dinero y UX)

Lo que cambió del diseño:
- **Unir copias:** la copia del mismo PC reemplaza lo que ese PC mandó antes. Frente a una edición (panel o caja) o a la copia de otro PC, gana el cambio más reciente por `updated_at`; entre copias sin hora (o con la misma), la que llegó de último. Ninguna hora cuenta como posterior a la de la nube (un PC con el reloj adelantado no gana para siempre).
- **Un registro que el hub no puede aplicar** no queda como bajado: se intenta otra vez al final de la misma bajada (puede depender de otro, como reactivar a alguien cuyo PIN tomó otra persona: la credencial va antes que la persona) y, si sigue sin poder, el cursor queda antes de él y se baja otra vez.
- **Una mesa que el panel archivó mientras tiene un pedido abierto en el hub** (la nube no lo vio, el hub estaba sin internet) espera en el hub hasta que se cierre el pedido. La nube decide si una mesa está ocupada con la misma regla del hub (`occupiesTable`).
- **Credenciales:** el hub baja el verificador de la cuenta de Faro solo de quien sigue activo en el restaurante (la misma regla de los miembros, ADR-019), con «debe cambiar la contraseña» en la misma escritura. Un correo sin cuenta del restaurante (archivado, o el correo pasó a otra persona) baja con un verificador que no coincide con ninguna contraseña. Si a alguien le cambian el correo, el PC borra lo que tenía del anterior (contraseña temporal de este PC). Un PC nuevo conserva quién estaba bloqueado en su sede.
- **Conflictos en las credenciales:** cambiar el PIN o la contraseña de alguien le da versión a la persona, así que otra pantalla que la tenía abierta ve el conflicto.
- **Guardar de nuevo antes de que termine la bajada** no choca con el guardado propio: el hub le dice a la nube qué versiones ya tiene (`known`).
- **Configuración de una nube más nueva:** el hub deja fuera, con aviso, las llaves que no conoce y los valores que no puede leer (`lenientConfig`), y sigue cobrando con su valor por defecto. En la nube, una configuración guardada inválida tampoco tumba una edición.
- **Quien edita la carta también cambia precios** en la nube, como en la caja.
- **Pantallas:** al chocar, el borrador abierto (producto, grupo o zona del plano) conserva lo que la persona cambió y toma lo demás de lo guardado. Sin internet el lienzo del plano no deja mover, y «Nuevo producto», «Nuevo grupo», «Nueva zona» y «Agregar impresora» quedan apagados; el aviso sale encima del botón Guardar. «Descartar» sigue funcionando sin internet, y en Personal también bloquear, desbloquear y la contraseña temporal de este PC (son locales).

### Consecuencias

- **Migraciones:** la **8** de la nube (registros, contador, historial, fotos, el paso de las copias y los permisos del Cajero) y la **0009** del hub (`cloud_records`). Ahora las dos aceptan números salteados: las 6 y 7 de la nube y las 0007 y 0008 del hub son de otras tareas.
- **Orden de publicación:**
  1. crear el bucket R2;
  2. la migración 8 de la nube;
  3. el Worker;
  4. el hub (instalador con la 0009);
  5. recargar los equipos.
  
  Un hub viejo sigue editando solo y subiendo su copia: la nube la convierte en registros. Lo que se edite en el panel no le llega hasta que se actualice.

## ADR-022 · Inventario: vive en la nube y se descuenta de los eventos del pedido

**Fecha:** 22-dic-2026 · **Estado:** aceptada (construidas la 2.1, la 2.2 y la 2.3; faltan la 2.4 a la 2.6) · **Tareas:** 2.1 a 2.6 · **Usa:** los registros de la nube del [ADR-021](#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)

### Decisiones del dueño (22-dic-2026)

- **Alcance completo:** insumos, recetas y sub-recetas, descuento automático, mermas, bodegas y traslados, conteo físico, costo y margen por plato, y entradas desde la factura XML del proveedor.
- **Los insumos se descuentan al enviar a cocina**, no al cobrar.
- **Una anulación después de enviar depende del motivo:** si el plato se preparó, sus insumos quedan como merma; si no, vuelven.
- **Costo promedio ponderado** (validar con el contador).
- **Sin existencias se avisa y se deja vender.** El inventario puede quedar en negativo; agotar un plato sigue siendo a mano.

### Decisión

**Todo en la nube.** El PC de caja no guarda inventario ni lo necesita para vender. La nube ya recibe cada evento del pedido, así que calcula el consumo sola. Sin internet el salón sigue igual y el consumo se registra cuando suben los eventos.

**Insumos, recetas y bodegas son registros** (`records`, ADR-021): misma edición, concurrencia e historial que la carta.
- Los insumos y las recetas son del restaurante; las bodegas y las existencias, de cada sede.
- **No bajan a los hubs.** La nube los deja fuera de `GET /v1/hubs/records`: un hub viejo no conoce esas entidades.
- Cada estación descuenta de una bodega (por defecto, la única de la sede).

**Una receta es de un producto, una variante, una opción (modificador) o una sub-receta.**
- La receta de la variante reemplaza la del producto. La de una opción suma o quita insumos.
- Una receta no puede contenerse a sí misma, ni a través de otras.
- Un producto sin receta no descuenta nada, y el reporte lo dice.

**Las existencias son un libro de movimientos** (`stock_movements`), solo de agregar: consumo, devolución, merma, compra, traslado, consumo interno y ajuste por conteo. Nada se borra: un error se corrige con otro movimiento.
- El consumo sale de `ItemsSent` y usa **la receta vigente a la hora del envío**.
- Un cambio de opciones después de enviar mueve solo la diferencia.
- En una anulación manda `already_prepared` del evento, que ya existe. El motivo solo pone el valor inicial del interruptor de la pantalla, y cada restaurante decide qué motivo cuenta como preparado.
- Cada movimiento lleva el evento que lo causó y no se repite aunque el evento llegue dos veces.
- Mover un plato de mesa o dividir una línea no toca el inventario.

**Costo.** Las cantidades van en milésimas de la unidad base. El valor de las existencias va en **centésimas de peso**, porque el costo de unos gramos es menor que un peso. Es una valoración, no dinero que se cobra: la regla de pesos enteros sigue igual para todo lo que se cobra. Lo que ve el usuario se redondea una vez por plato o por total.
- Cada compra recalcula el promedio; las salidas usan el promedio del momento en que se registran.
- Un evento que llega tarde no recalcula lo anterior.
- Con existencias en cero o negativas, el promedio pasa a ser el costo de la siguiente compra.
- Las fórmulas exactas y sus pruebas van en `DINERO.md` antes de programar la 2.2.

**Conteo físico a ciegas**, como el arqueo de caja: quien cuenta no ve lo que Faro espera. La diferencia se compara con las existencias a la hora en que se contó, no a la de guardar.

**Se activa por restaurante.** Mientras no se active, no se calcula nada. Al activarlo se hace un conteo inicial, y desde ahí se descuenta; las ventas anteriores no cuentan.

### Alternativas descartadas

- **Calcularlo en el hub:** permitiría ver existencias sin internet, pero duplica en cada PC algo que nadie necesita para vender, y con dos sedes no se podría consolidar.
- **Un evento de inventario por cada plato desde la caja:** repetiría lo que ya dice el pedido, y podrían no coincidir.
- **Guardar solo la existencia actual:** no explicaría de dónde sale una diferencia.

### Lo que queda por validar

- **Contador:** el promedio ponderado y el tratamiento de las cortesías y el consumo interno.
- **Dueño:** qué motivos cuentan como preparado (propuesta: «Producto dañado o mal hecho» y «Demora», sí; «Error del mesero» y «El cliente cambió», según el estado del plato en cocina, como hoy).
- **Dueño:** quién registra mermas, compras y conteos. Propuesta: un permiso «Administrar inventario» y otro «Registrar mermas y conteos».
- **Registrar una merma sin internet** no se podrá en la primera versión.

### Lo que se precisó al construir la 2.1 y la 2.2

- **Primer conteo y «Corrección del costo».** El primero se registra una sola vez por insumo y bodega. La segunda es un movimiento nuevo: sin él, un costo mal escrito solo se arreglaría con la siguiente compra.
- **Existencias en negativo y llega una compra:** lo que faltaba se revalora al costo nuevo, así que el valor del movimiento puede ser distinto de lo que costó. El libro guarda los dos.
- **La merma de una receta es sobre lo comprado:** con 20 %, 100 g limpios gastan 125 g.
- **La existencia mínima es del insumo**, no de cada bodega: se compara con lo que hay en toda la sede. Con 0 no avisa nunca.
- **Una estación sin bodega asignada** usa la primera que se creó, según la hora de la nube.
- **La receta de una opción se suma a la del plato**, y no se valida contra cada plato que la ofrece. Si «Sin queso» quita más queso del que lleva el plato, la 2.3 debe dejar ese insumo en cero, nunca devolver existencias.
- **Apagar y volver a activar** pone una fecha nueva en `enabled_at`: las ventas de mientras estuvo apagado no se descuentan.
- **La libra es de 500 g**, la comercial de Colombia. Por confirmar con el dueño.
- **Sin existencias, el costo es el último que alguien registró**, no el de la última bodega que se movió.
- **Un precio nuevo del proveedor entra con la siguiente compra.** La corrección del costo es solo para uno mal escrito: cambia el valor de lo que ya hay. Hasta que existan las compras (2.4), la pantalla no las promete: pide dejar el costo como está.
- **Por decidir en la 2.4: si un traslado cuenta como «último costo».** Hoy lo fijan el primer conteo, la corrección del costo y la compra (`WITH_COST` en `apps/cloud/src/inventory.ts`, que mueve `cost_sequence`). Un traslado lleva a la otra bodega un costo que ya se conocía; si contara, un traslado de hoy taparía un costo escrito ayer en otra bodega.
- **Cada sede tiene su bodega** desde que se activa el inventario, también las que se creen después.
- **El movimiento lleva la unidad que vio la pantalla**, y la cuenta de movimientos es por restaurante, para no revelar cuánto mueven los demás.
- **Un registro es de su sede para siempre:** otra sede no puede escribirlo aunque conozca su `id`. Es una regla de todos los registros de la nube (ADR-021), no solo del inventario.
- **«Registrar mermas y conteos»**, el segundo permiso propuesto, se crea con la 2.4: hoy no hay nada que hacer con él.
- **Un permiso nuevo llega a hubs que no lo conocen.** El 0.15 lo guarda y lo ignora. Desde esta versión, la caja dice qué permisos conoce al guardar un rol, para que la nube conserve los demás; por eso **la nube se publica antes que el PC de caja**.

### Lo que se precisó al construir la 2.3

**Se calcula después de recibir los eventos, con una nota durable.** Recibir un lote solo agrega en `stock_queue` qué pedidos hay que mirar, en la misma transacción que guarda los eventos. Después de responderle al PC de caja, la nube lee esas notas, registra los movimientos y borra las notas en otra transacción (`apps/cloud/src/consumption.ts`).
- **Por qué no en la misma transacción:** un error del cálculo rechazaría los eventos. Además, un PC que vuelve de estar sin internet sube hasta 500 por lote y espera 15 s; el cálculo toma el turno del restaurante y lo haría esperar.
- **Por qué no solo «después», sin nota:** Cloudflare puede cortar lo que sigue a la respuesta (da hasta 30 s). La nota queda en la base hasta que el movimiento se guarda. La nube tampoco deja abierta la conexión más de 25 s por un aviso o un descuento que no responde (`apps/cloud/src/after.ts`).
- **Si solo falla la nota, las ventas entran igual.** La nota va en un `SAVEPOINT`; al fallar, la fila del PC de caja guarda desde qué número quedaron pedidos sin anotar (`hubs.stock_missed_from`) y el siguiente descuento los anota. Si ni eso se puede escribir, la base está fallando: el lote se rechaza y el PC lo reenvía.
- **Con el inventario apagado** no hay ni una consulta más por lote: lo dice la misma instrucción que ya actualizaba el PC de caja.
- **Cuándo se intenta:** al terminar cada subida, cuando el PC de caja pregunta si está al día (como mucho cada 5 minutos) y al abrir **Inventario** en el panel. Va de a 100 pedidos por transacción y deja de empezar otras a los 20 s.
- **Qué se anota:** los pedidos con un evento que mueve existencias o que conecta pedidos (dividir una línea, mover, juntar), y los que reciben algo anterior a uno de esos, porque puede ser lo que faltaba. También la reapertura que llega después de lo que permitió: quitar o cambiar un plato ya cobrado.
- **Dos PC de caja con el mismo pedido.** Mientras los dos guardan a la vez, ninguno ve lo del otro, y el que termina primero podría calcular sin lo que faltaba. Por eso, si la sede tiene más de un PC de caja sin revocar, se anotan **todos** los eventos de pedidos: el último en guardar siempre deja su nota y se vuelve a calcular. **Queda un caso:** que el segundo PC se registre y suba eventos de ese pedido en los milisegundos en que el primero está guardando el suyo. Se corrige con el siguiente evento del pedido. Revocar un PC viejo al reemplazarlo evita trabajo de más.
- **Si un pedido falla,** los demás siguen. Ese espera 1, 2, 4… minutos, hasta 6 horas, y no se abandona. El panel dice cuántos faltan. En la nota queda solo el código del error.

**No se suma «lo que hace este evento»: se calcula todo el pedido y se registra la diferencia.** Con todos los eventos del pedido y el mismo reductor de siempre salen los movimientos que debería tener; se comparan con los que ya tiene. Por eso repetir, reintentar o recibir los eventos en desorden no duplica ni pierde nada. Si algo de antes llega tarde, se agrega un movimiento que corrige; nunca se cambia uno guardado.

**La receta es la de la hora del envío.** Se reconstruye deshaciendo, desde `record_changes`, los cambios posteriores a esa hora. Lo mismo con la bodega de la estación. Qué hora manda está en [DINERO.md](DINERO.md#consumo-devolución-y-merma-de-un-pedido): la del equipo corregida por la caja, si es creíble; si no, la de la caja; y nunca una posterior a cuando la nube guardó el evento.
- **Si el atrasado es el reloj del PC de caja,** la nube no puede distinguirlo de una venta hecha sin internet antes de activar. Lo que tenga hora de después de activar se descuenta con la receta de esa hora. Lo que tenga hora de antes no se descuenta, pero **lo dice en el panel** durante 7 días, con cuántos pedidos son y qué revisar ([regla](DINERO.md#consumo-devolución-y-merma-de-un-pedido)).
- **La unidad de un insumo no cambia si alguna receta lo llevó alguna vez.** Una venta sin subir usa la receta de su hora, escrita en la unidad de entonces: 250 gramos no pueden volverse 250 unidades. Se escogió impedir el cambio, y no dejar la venta pendiente, porque es más simple y no necesita que nadie la resuelva después; se archiva el insumo y se crea otro.

**La bodega de una línea queda fija** desde su primer movimiento: lo que vuelve, vuelve a donde salió. Si esa bodega está archivada, vuelve a la que la estación usa hoy: una bodega archivada no se mueve. Lo que falta por registrar se compara por la bodega a donde iría, no por la archivada; por eso volver a calcular sin nada nuevo no registra nada, aunque la estación cambie de bodega.

**Lo que se cobra sin enviarlo a cocina se descuenta al cerrar la cuenta.** Una gaseosa que se entrega y se cobra sin pasar por cocina también sale de la bodega. Se usa la receta de esa hora y la bodega de la estación de su categoría, una sola vez; si la cuenta se reabre, solo se mueve la diferencia. Si después llega que sí se había enviado, manda el envío, con su hora y su bodega. Lo que ya hubiera vuelto o sido merma pasa a esa misma bodega, también en las líneas que salieron de dividirla. Sin estación en su categoría se usa la primera, en el mismo orden de la caja: posición y nombre, byte por byte como SQLite («Barra» va antes que «Ático»). Decisión del dueño (22-dic-2026).

**Un pedido se arma solo con eventos de los PC de caja de su sede,** como en los reportes: otra sede no puede mover sus existencias.

**Lo anulado ya preparado** se registra como merma y, a la vez, sale de consumo: las existencias no cambian, porque se habían descontado al enviar. El historial muestra solo la merma y lo explica. Si después se sabe que no se había preparado, el par contrario sale completo, como corrección.

**Un pedido cancelado no dice si se preparó.** Decide el estado de cada plato en cocina: listo o servido es merma; lo demás vuelve. Decisión del dueño (22-dic-2026).

**Cambiar opciones después de enviar** mueve la diferencia cuando el mesero hace el cambio, no cuando lo envía a cocina. Lo que se quita es merma si cocina ya había marcado el plato listo o servido; si no, vuelve a la bodega. Es la misma regla del pedido cancelado, y la decidió el dueño (22-dic-2026). Antes volvía siempre.

**Cortesías, descuentos, devoluciones de dinero y reabrir** no mueven inventario: el plato salió igual. La tabla completa está en [MODELO_DATOS.md](MODELO_DATOS.md#qué-hace-cada-evento-con-las-existencias).

**Apagar y volver a activar.** Lo que estaba por descontar al apagar se olvida. Al activar de nuevo, los platos enviados antes no descuentan ni devuelven, y lo registrado en el período anterior queda como estaba. **Lo que ya se descontó en un período anterior no se vuelve a tomar**, aunque la cuenta se reabra y se envíe: lo dice el libro, que conserva su consumo. Se cuenta por unidades, también al dividir la línea, y no con un sí o no por línea: el panel avisa solo si quedan unidades que nadie descontó, sea cual sea el evento que descontó las demás. A qué período pertenece un movimiento lo dice cuándo lo guardó la nube (`saved_at`), no la hora del evento, que puede venir de un reloj atrasado. De una línea cobrada antes solo salen las unidades nuevas.

**El primer conteo se puede hacer después de vender.** Un plato puede gastar un insumo que nadie ha contado: el panel lo muestra «Sin contar · vendidos 500 g», sin llamarlo negativo. Al escribir cuánto hay, ese número es lo que hay **ahora**; las ventas de antes no se restan otra vez.

**«Contar lo que hay» calcula la diferencia en la nube.** Antes la persona restaba a mano lo contado de lo que veía, y una venta en medio dejaba mal la cuenta. Ahora escribe lo que contó; la nube resta con la existencia de ese momento y, si no es la que veía, no guarda y la muestra primero. «Hay menos o hay más» queda para daños, consumo interno y errores. La persona ve la existencia al contar: el conteo a ciegas es de la 2.4.
- **Un conteo descuenta primero lo pendiente.** Las ventas que la nube ya recibió y no ha descontado (también las que quedaron sin anotar) se descuentan antes de comparar, dentro del mismo turno del restaurante. Si alguna no se puede, responde 409 `stock_pending` con cuántos pedidos faltan. Un ajuste no espera: suma o resta, y el orden da igual.
- **Un pedido que falla siempre no bloquea los conteos.** Después de **5 intentos fallidos** (`STUCK_ATTEMPTS`; con las esperas de 1, 2, 4 y 8 minutos, unos 15 minutos) el conteo y el primer conteo se permiten. Antes de guardar, el formulario dice cuántos pedidos hay sin descontar y que, si se descuentan después, se restarán de lo contado. La nube no guarda si la pantalla no lo había dicho, o si ahora hay más: responde 409 `stock_stuck`. Se escogió 5 porque una falla pasajera de la base se resuelve antes, y nadie espera más de un cuarto de hora para contar. Mientras haya un pedido con menos intentos, sigue el 409 `stock_pending`. También si la nube no ha podido anotar los pedidos (`stock_missed_from`): ahí no se sabe cuántos son, y la causa es la base, no un pedido.
- **Límite:** si al contar había ventas sin subir, se restan cuando lleguen. El formulario lo dice, y el panel avisa si no hay noticias de la caja. El conteo con hora es de la 2.4.

**Vender no da conflicto al ajustar a mano.** «Otra persona registró un movimiento» solo sale si lo hizo alguien.

**Lo que no se cubre:** lo que vuelve a un **insumo** archivado se registra en ese insumo; no hay otro que lo reemplace.

**Publicación:** la migración 14 va antes que el Worker, porque recibir eventos escribe en `stock_queue` y lee `hubs.stock_missed_from`. El PC de caja 0.15 sirve sin cambios.

## ADR-023 · Facturación electrónica: la emite la nube con un proveedor intercambiable

**Fecha:** 22-dic-2026 · **Estado:** propuesta (falta elegir el proveedor y validar con el contador) · **Tareas:** 2.7 a 2.12 · **Investigación:** [proveedores](integraciones/dian-proveedores.md) y [qué lleva cada documento](integraciones/dian-documentos-venta.md)

### Decisiones del dueño (22-dic-2026)

- **Faro contrata un solo proveedor** para todos los restaurantes, cada uno con su NIT.
- **La Spritzzería sigue facturando con Vendty** hasta que Faro emita documentos aceptados.
- **La Spritzzería lleva su contabilidad en Siigo.** El dueño preguntó si también sirve para facturar.
  - **Para facturar, no:** Siigo declara que no desarrolla el documento equivalente POS, y cada empresa paga y usa su propia cuenta ([investigación](integraciones/siigo.md)).
  - **Para la contabilidad, sí:** Faro enviaría un comprobante con el resumen de cada día o cierre, sin importar quién emita. Falta que lo aprueben el contador y Siigo.

### Propuesta

**Proveedor recomendado: Alegra Proveedor Electrónico (la API); alternativa: The Factory HKA.** Los dos están habilitados por la DIAN (corte 30-nov-2026), emiten el documento equivalente POS y dejan que Faro lleve el consecutivo. La elección espera las dos cotizaciones.

**Para no esperar, se propone empezar con Invopop:** se abre en línea, tiene pruebas gratis y emite por medio de Alegra. Emite factura electrónica a consumidor final en lugar de tiquete POS, y cuesta más por documento ([comparación](integraciones/dian-registro-en-linea.md)). Por aprobar por el dueño y validar con el contador.

Alegra también vende un POS: es un riesgo comercial, y por eso el proveedor debe poder cambiarse.

**`packages/dian` separa a Faro del proveedor.** Faro arma su propio documento y un adaptador lo traduce. Hay un proveedor simulado (acepta, rechaza, tarda o no responde) para construir y probar sin contrato. Las llaves del proveedor viven solo en la nube.

**Qué se emite.** Al quedar pagada una cuenta sale un documento equivalente POS a consumidor final, o una factura si el cliente la pide con sus datos. Una cuenta dividida emite uno por parte. Reabrir, devolver o anular emite la nota que corresponde; un documento emitido nunca se edita ni se borra.

**El cobro nunca espera a la factura.** El pago se guarda primero; el documento sigue su propio camino: pendiente, enviado, aceptado o rechazado.

**Numeración.**
- **Con internet numera la nube**, por caja y resolución, dentro de una transacción: un número no se repite ni se salta. Pedir el mismo documento dos veces devuelve el mismo número.
- **Sin internet numera el PC de caja**, con una numeración aparte para contingencia. Imprime el documento sin CUDE ni QR y lo sube al volver.
- Esto cambiaría lo previsto en `MODELO_DATOS.md`, donde siempre numera el hub.

**Los impuestos** salen del desglose fiscal que ya existe en `DINERO.md`; los reportes suman documentos emitidos y no recalculan. La propina va fuera de la base.

**Nada tributario queda fijo en el código:** plazos, textos, resoluciones y tarifas son configurables.

### Alternativas descartadas

- **Conectarse directo a la DIAN:** exige habilitarse como proveedor o software propio por cada restaurante, firmar y mantener el estándar.
- **Que el hub hable con el proveedor:** pondría las llaves de Faro en cada PC de caja.
- **Esperar la aprobación para cobrar:** una DIAN lenta detendría la caja.

### Lo que queda por validar

- **Proveedor:** precio, propina en el documento POS, tiempo de respuesta, fecha de la venta en una transmisión tardía y numeración de contingencia. Mensajes listos en [solicitudes-proveedores.md](integraciones/solicitudes-proveedores.md).
- **Contador:** contingencia (el plazo leído en la norma es de 48 horas después de superada la falla), propina, resoluciones y el paso desde Vendty.
- **Qué imprime la caja si el proveedor tarda** pero sí hay internet. Depende de su tiempo de respuesta.

---

## ADR-024 · Un solo look & feel: se quita la marca por restaurante

**Fecha:** 22-dic-2026 · **Estado:** aceptada (decisión del dueño) · **Tarea:** 2.17 · **Reemplaza:** la marca opcional y la letra del [ADR-014](#adr-014--faro-nombre-identidad-y-estilo-del-producto), y la edición de la marca en el panel del [ADR-021](#adr-021--la-nube-es-la-dueña-de-la-carta-la-configuración-el-personal-y-el-plano)

### Decisión

- **Todos los restaurantes ven Faro igual.** Ninguna pantalla de la caja ni del panel deja cambiar colores, letra o logo. Lo que identifica al restaurante es su nombre.
- **El estilo sale de una imagen de referencia del dueño** (un POS claro y sobrio), con los colores de Faro:
  - superficies blancas sobre un gris muy tenue, líneas finas y casi sin sombras;
  - una sola letra, **Inter**, empaquetada para funcionar sin internet;
  - pestañas de texto subrayadas, con cuántos hay en cada una;
  - pedidos en tarjetas de color pastel con su estado en una etiqueta sólida;
  - productos con foto redonda, y medios de pago como botones con ícono.
- **Aprobado por el dueño sobre capturas:** la fila de «Pedidos abiertos» arriba de la carta, solo en el computador de la caja, y los productos en filas en el celular.
- **No cambia:** el verde azulado `#0f766e`, el significado de los colores de estado, el modo claro u oscuro según cada equipo, los permisos, los flujos, ni lo que sale impreso.

### Datos que ya existen

- **No se borra nada ni hay migración.** Lo que un restaurante había elegido (`brand` en su configuración) queda guardado, y ya nadie lo lee.
- **La nube sigue aceptando `settings.brand`** y la llave `brand`, porque un PC de caja con la versión 0.15 todavía las manda. Se pueden quitar cuando no quede ninguno con esa versión.
- **Un PC de caja con la 0.15 sigue viéndose como antes**, con su marca y su pantalla para cambiarla, hasta que se actualice.
- **El hub nuevo** no manda `brand` con la carta y ya no tiene `POST /api/restaurant/brand`. El `Me` del panel tampoco la trae.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Dejar la marca escondida, por si acaso | Cada pantalla nueva habría que diseñarla y probarla en cada marca, en claro y en oscuro, sin que nadie la use. |
| Copiar también los colores de la referencia | El dueño pidió conservar los de Faro. |
| Borrar `brand` de los datos con una migración | No molesta guardado, y borrarlo rompería a los PC de caja con la 0.15. |

## ADR-025 · El plano del salón en 3D, dibujado con Three.js sobre los datos de siempre

**Fecha:** 23-dic-2026 · **Estado:** aceptada (decisión del dueño sobre un prototipo) · **Tarea:** 2.18 · **Comparación y mediciones:** [PLANO_3D](PLANO_3D.md)

### Decisión

- **El Salón y el panel tienen tres vistas: «3D», «Plano» y «Lista».** En pantallas anchas se abre en 3D; en el celular, en la lista, como antes. Lo que cada quien elige en la caja o en su celular se recuerda en ese equipo.
- **El 3D sale de los datos que ya existen:** zonas, mesas y elementos del editor, en centímetros. No hay campos nuevos, migraciones ni nada hecho a mano para un restaurante.
- **Se usa Three.js directo** (MIT), en un archivo aparte que se pide solo al abrir la vista 3D. Muebles y texturas se hacen con código: no hay modelos ni licencias que cuidar, y no se pide nada a internet.
- **El dibujo es decoración.** Cada mesa es un botón de la página puesto encima, de 48 px o más y con los mismos textos para el lector de pantalla. Si no caben sin encimarse, el plano se agranda lo que haga falta y se desliza.
- **La etiqueta dice lo que cabe, por importancia:** nombre y estado siempre; luego tiempo y personas, demora, total, unión y mesero. Las mesas libres le dejan su espacio a las ocupadas. En el celular suele caber solo el tiempo; al acercar sale el resto.
- **Se gira de a un cuarto de vuelta.** Desde las esquinas los botones de mesas vecinas se encimaban.
- **Solo se dibuja cuando algo cambia** en lo que se ve. Que pase un minuto o suba un total cambia la etiqueta, no el dibujo.
- **La escena se conserva al salir del Salón,** para que al volver de un pedido el 3D aparezca de una vez, con el mismo giro y acercamiento.
- **El plano en 2D es el respaldo:** se ve mientras carga el 3D y se queda si el equipo no tiene tarjeta gráfica, tarda más de 150 ms en un dibujo o no recibe el archivo.
- **El editor sigue en 2D,** que es más preciso para mover y medir, con un botón «Ver en 3D» para mirar el resultado antes de guardar.

### Consecuencias

- **La primera vez, cada equipo baja 598 KB más por la red del local** (152 KB desde el panel, que los manda comprimidos). El hub entrega los archivos sin comprimir.
- **Un plano sin paredes ni barra se ve en 3D como mesas sobre un piso.** Para que ayude a ubicarse, cada restaurante debe dibujarlos en el editor.
- **Falta medirlo en un Android de gama media y en el PC de caja del piloto.** Si va lento, «Plano» queda a un toque y se recuerda.

### Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Isométrico en SVG | Muy liviano, pero sin luz ni sombras: se ve mucho menos realista. |
| Perspectiva con CSS 3D | Tampoco tiene luz ni sombras, y cada cara de cada mueble es un elemento de la página. |
| Imágenes de muebles ya dibujados en 3D | Cada medida de mesa, ángulo y modo claro u oscuro necesita su imagen. |
| React Three Fiber sobre Three.js | Suma 58 KB comprimidos y no hace falta para una sola escena. |
| Editar directamente en 3D | Arrastrar con perspectiva es menos preciso que en 2D. |
