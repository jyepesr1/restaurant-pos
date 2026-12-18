# Cloudflare: camino nube → hub (tarea 1.11d)

Investigación para mandar acciones desde el panel al PC de caja (hub) en 1 o 2 segundos. Todo lo de aquí viene de documentación oficial enlazada; lo que no está documentado se dice y pasa a «Por validar».

## 1. Estado y fecha de consulta

- Fecha de consulta: 18-dic-2026.
- Durable Objects (DO) con la API de hibernación: disponible, sin marca de beta en las páginas leídas. Las páginas de actualización de código datan de oct-2026: el [aviso del 30-oct-2026](https://developers.cloudflare.com/changelog/post/2026-10-30-durable-objects-deferred-code-updates/) dice que los DO ahora **difieren las actualizaciones de código por defecto**.
- `apps/cloud/wrangler.jsonc` usa `compatibility_date` 2026-10-26, posterior al 2026-04-07 que el [ejemplo oficial](https://developers.cloudflare.com/durable-objects/examples/websocket-hibernation-server/) cita para `web_socket_auto_reply_to_close` (el runtime responde solo al cierre).

## 2. Requisitos previos

- Plan Workers Paid (ya lo usa `faro-api`). El DO por sede `PanelLive` ya existe; el hub se puede conectar al mismo objeto (por sede) o a otro nuevo.
- El hub solo necesita salida HTTPS (443). No hay que abrir puertos ni IP pública: la conexión la inicia el hub.
- Node 24 en el PC de caja (ver sección 7).

## 3. Ambientes

- Producción: el Worker `faro-api` (URL base del proyecto, ya definida en `apps/cloud`). Cloudflare documenta que `wrangler tail` retrasa los logs de peticiones convertidas en WebSocket hasta que se cierra el socket ([problemas conocidos](https://developers.cloudflare.com/durable-objects/platform/known-issues/)): depurar con logs propios.
- Sandbox: No documentado como ambiente aparte para DO; usar un Worker de pruebas propio.

## 4. Opción A: WebSocket saliente del hub a un DO con hibernación

### Cómo funciona (documentado)

- El hub hace `GET` con `Upgrade: websocket`; el Worker revisa el encabezado y reenvía con `stub.fetch(request)`; el DO crea `WebSocketPair`, llama `this.ctx.acceptWebSocket(server)` y responde 101 ([ejemplo oficial](https://developers.cloudflare.com/durable-objects/examples/websocket-hibernation-server/)).
- Un mensaje que llega con el objeto hibernando lo reinicializa (corre el `constructor`) y se entrega a `webSocketMessage` ([guía de WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).
- Para enviar al hub desde el DO (nube → hub): `ctx.getWebSockets(tag)` devuelve los sockets conectados, filtrables por etiqueta; cada etiqueta máx. 256 caracteres y máx. 10 por socket ([API de estado](https://developers.cloudflare.com/durable-objects/api/state/)). `PanelLive` ya usa etiquetas de sesión.
- `serializeAttachment` guarda hasta 16 384 bytes por conexión y sobrevive a la hibernación; se pierde si cualquiera cierra la conexión ([guía](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).
- La hibernación solo aplica cuando el DO actúa como **servidor** WebSocket; los WebSocket salientes del DO no hibernan ([guía](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)). Nuestro caso (hub cliente, DO servidor) sí aplica.

### Ping/pong y auto-respuesta

- Los ping de protocolo reciben pong automático, no interrumpen la hibernación y no llaman a `webSocketMessage` ([guía](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).
- `setWebSocketAutoResponse(new WebSocketRequestResponsePair(req, res))`: una sola pareja para todos los sockets; responde sin despertar al objeto; petición y respuesta de máx. 2 048 caracteres cada una ([API de estado](https://developers.cloudflare.com/durable-objects/api/state/)). `PanelLive` ya usa `'ping'`/`'pong'`.
- Facturación: «Los mensajes manejados por `setWebSocketAutoResponse` no cobran tiempo de reloj» y los ping de protocolo entrantes no se cobran ([precios DO](https://developers.cloudflare.com/durable-objects/platform/pricing/)). La página de precios no dice si el mensaje de texto `ping` de la auto-respuesta cuenta como mensaje entrante (1/20 de petición); en los cálculos de abajo se supone que sí (el peor caso).
- El DO no puede iniciar pings de protocolo hacia el hub según lo leído: «Server-initiated pings: no guidance». Quien debe vigilar la conexión es el hub (sección 7).
- Cloudflare cierra un WebSocket sin datos en ninguna dirección por un tiempo no especificado (clientes Enterprise lo pueden cambiar) y recomienda un keepalive ([Network: WebSockets](https://developers.cloudflare.com/network/websockets/)). **El valor del tiempo no está documentado** en esa página: el hub debe enviar tráfico periódico (por ejemplo el latido de 30 s del SYNC) y validar en pruebas.

### Límites

| Límite | Valor documentado | Fuente |
|---|---|---|
| Conexiones WebSocket con hibernación por DO | 32 768 (CPU y memoria pueden bajarlo) | [API de estado](https://developers.cloudflare.com/durable-objects/api/state/) |
| Tamaño de mensaje recibido | 32 MiB; mayor cierra con código 1009 | [Límites DO](https://developers.cloudflare.com/durable-objects/platform/limits/), [WebSockets en Workers](https://developers.cloudflare.com/workers/runtime-apis/websockets/) |
| Duración máxima de la conexión | No documentada (no hay tope fijo; las conexiones pueden caer en actualizaciones o fallos y el cliente debe reconectar) | [Límites DO](https://developers.cloudflare.com/durable-objects/platform/limits/), [WebSockets en Workers](https://developers.cloudflare.com/workers/runtime-apis/websockets/) |
| Peticiones por segundo por objeto | Límite blando de 1 000 | [Límites DO](https://developers.cloudflare.com/durable-objects/platform/limits/) |
| CPU por petición o mensaje | 30 s por defecto, hasta 5 min con `limits.cpu_ms`; cada mensaje reinicia el presupuesto | [Límites DO](https://developers.cloudflare.com/durable-objects/platform/limits/) |
| Hibernación | Tras 10 s de inactividad si no hay temporizadores, E/S pendiente ni peticiones en curso | [Ciclo de vida](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/) |

Implicación: `setTimeout`, `setInterval`, alarmas y peticiones entrantes **impiden hibernar** ([guía](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)). Para esperar la respuesta del hub a una acción (ack) no se debe usar un temporizador largo dentro del DO sin pensar en el costo.

### Costo (Workers Paid)

Fuente: [precios DO](https://developers.cloudflare.com/durable-objects/platform/pricing/) y [precios Workers](https://developers.cloudflare.com/workers/platform/pricing/).

- Mínimo 5 USD/mes por cuenta.
- DO: 1 millón de peticiones incluidas, luego 0,15 USD por millón. Cuentan peticiones HTTP, sesiones RPC, mensajes WebSocket y alarmas. Abrir el WebSocket es una petición; los mensajes entrantes se facturan 20:1 (100 mensajes = 5 peticiones); los salientes no se cobran.
- Duración: 400 000 GB-s incluidos, luego 12,50 USD por millón de GB-s, sobre 128 MB por objeto. Los objetos aptos para hibernar no cobran duración. Con `accept()` normal se cobra todo el tiempo conectado; con la API de hibernación no.
- Workers: 10 M de peticiones incluidas, luego 0,30 USD por millón; 30 M de ms de CPU incluidos, luego 0,02 USD por millón de ms. Los mensajes de un WebSocket enrutado por el Worker no cuentan como peticiones (la conexión cuenta una).
- Ejemplos oficiales: 100 objetos con un WebSocket cada uno y un mensaje por segundo, sin hibernación: 419,30 USD/mes; el ejemplo con hibernación (100 objetos, 50 sockets, un mensaje por minuto, ~1 s de JS activo por minuto): 20,65 USD/mes.

**Estimación para 100 restaurantes con el hub conectado 24/7 (mis supuestos, no de Cloudflare):**

- Latido con texto `ping` cada 30 s por hub, contado como mensaje entrante: 100 × 86 400 × 30 / 30 = 8,64 M mensajes/mes ÷ 20 = 432 000 peticiones. Dentro del millón incluido.
- Aperturas y reconexiones: despreciables (unas decenas de miles como mucho).
- Acciones del panel (≈ 20 por restaurante y día, 2 mensajes cada una): 100 × 20 × 2 × 30 = 120 000 mensajes ÷ 20 = 6 000 peticiones.
- Duración: cada despertar cuesta como mínimo ~10 s activos × 0,125 GB = 1,25 GB-s (suponiendo que se cobra la espera previa a hibernar; la página no lo aclara). 100 × 20 × 30 = 60 000 despertares × 1,25 = 75 000 GB-s, dentro de los 400 000 incluidos. Incluso con 200 acciones/día serían 750 000 GB-s, unos 4,4 USD de excedente.
- Total estimado: los 5 USD mínimos de la cuenta más 0 a ~5 USD de uso de este camino. Los paneles abiertos de los dueños (ya existentes) suman aparte.
- Si se dejara un `setInterval` o una alarma de latido en el DO, no hibernaría y el costo pasaría al orden de los ejemplos sin hibernación (cientos de USD): **evitarlo**.

### Publicar una versión nueva del Worker

- Por defecto la estrategia es `deferred` con `max_delay` de 300 s: un DO activo sigue con el código anterior hasta que hiberna o llega el `max_delay` ([actualizaciones de código](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)).
- Las conexiones aceptadas con la API de hibernación **siguen conectadas** si el objeto adopta el código nuevo tras hibernar. Una actualización forzada (se llega al `max_delay` antes de hibernar, o la estrategia es `immediate`) **desconecta** los WebSocket del objeto en ejecución ([guía](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).
- Un DO con un hub conectado que manda un latido cada 30 s hiberna entre latidos (auto-respuesta no lo despierta), así que normalmente adoptaría el código nuevo sin cortar el socket. Un panel abierto con mensajes frecuentes podría mantener al objeto activo más de 300 s y sufrir el corte.
- Cloudflare no garantiza que el objeto conserve el código durante todo el `max_delay`; puede reiniciarse antes, por ejemplo en una actualización del runtime ([actualizaciones de código](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/)).
- Los reinicios de servidores de Cloudflare al publicar código terminan WebSockets ([Network: WebSockets](https://developers.cloudflare.com/network/websockets/)); en actualizaciones del runtime, las conexiones existentes tienen «hasta 20 minutos para terminar» ([límites Workers](https://developers.cloudflare.com/workers/platform/limits/)). Cloudflare indica diseñar clientes que reconecten y restauren el estado ([WebSockets en Workers](https://developers.cloudflare.com/workers/runtime-apis/websockets/)).
- Conclusión: **la reconexión automática del hub es obligatoria**, aunque la mayoría de los despliegues no corte el socket.

### Autenticar en el upgrade

- Cloudflare pone la autenticación en el Worker, no en el DO: «el Worker maneja autenticación, validación y formato de respuesta» ([reglas de DO](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)). El ejemplo oficial no valida ningún token; el patrón es validar antes de `stub.fetch(request)` y rechazar con 401/403.
- Los navegadores no pueden poner `Authorization` en el upgrade ([Agents: autenticación](https://developers.cloudflare.com/agents/runtime/routing/authentication/)). El hub **no es navegador**: con `ws` o con el `WebSocket` de undici sí puede enviar encabezados (sección 7). Las credenciales actuales del hub (las de `POST /v1/events`) se pueden reutilizar en el mismo encabezado.
- No documentado: cómo expira una conexión ya abierta si se revoca la credencial. La revocación debe cerrar el socket desde el DO (`ws.close`) o validar en cada mensaje; hay que diseñarlo.
- Guardar la identidad ya verificada en `serializeAttachment` para no revalidar tras hibernar ([guía](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)).

## 5. Alternativas

### Long-polling al Worker

- Duración de una petición HTTP en un Worker: «no hay límite duro» mientras el cliente siga conectado; la CPU en Paid es 30 s por defecto, hasta 5 min, y esperar red no cuenta como CPU ([límites Workers](https://developers.cloudflare.com/workers/platform/limits/)). Es decir, esperar es barato en CPU.
- Pero un proxy de Cloudflare devuelve error 524 si el origen no da respuesta en 125 s ([error 524](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/)); esa página habla del origen, no del Worker. Para un Worker propio no está documentado el tope práctico: usar ciclos de 20 a 30 s.
- Si la petición espera dentro de un DO, la petición entrante en curso impide hibernar ([guía](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)) y se cobra duración mientras espera. No hay ahorro de hibernación como en el WebSocket.
- Latencia: después de cada respuesta hay una nueva petición; entre ambas un comando podría esperar, salvo que el DO lo encole (necesita almacenamiento).
- Costo: un ciclo de 25 s por hub son ~10,4 M peticiones/mes para 100 hubs (supuesto mío), alrededor del límite de 10 M incluidos de Workers más las peticiones DO (cada una es una petición DO si pasa por el objeto).

### Server-Sent Events (SSE)

- La documentación de Cloudflare de Agents no indica límite de duración de SSE, no habla de facturación, y pone SSE como adecuado para «respuestas en streaming, notificaciones», de servidor a cliente solamente ([Agents: HTTP y SSE](https://developers.cloudflare.com/agents/api-reference/http-sse/)). La respuesta del hub tendría que ir por un `POST` aparte.
- Un stream termina cuando el cliente se desconecta y pierde lo que no recibió ([misma fuente](https://developers.cloudflare.com/agents/api-reference/http-sse/)).
- Los reportes de SSE cortado a ~100 s vienen de foros de la comunidad, no de documentación oficial, y no se usan como fuente. Hay que probar con latidos de comentario SSE.
- Una respuesta en streaming y un DO esperando ocupan al objeto sin hibernar, igual que el long-polling.

### Recomendación oficial para «servidor detrás de NAT que recibe comandos»

No encontré en la documentación leída una recomendación de Cloudflare con ese enunciado exacto. Lo más cercano: WebSockets para «apps interactivas», SSE para «notificaciones» ([Agents](https://developers.cloudflare.com/agents/api-reference/http-sse/)), y Durable Objects como «punto único de coordinación» ([WebSockets en Workers](https://developers.cloudflare.com/workers/runtime-apis/websockets/)). Cloudflare Tunnel es para exponer un servidor al exterior (no lo investigué: no encaja con «acciones del panel» sin que el hub tenga inbound; tema aparte).

## 6. Comparación

| | WebSocket + DO hibernación | Long-polling | SSE |
|---|---|---|---|
| Latencia nube→hub | Inmediata | Inmediata si hay petición abierta | Inmediata |
| Respuesta del hub | Mismo socket | `POST` aparte | `POST` aparte |
| Hiberna el DO | Sí | No (petición en curso) | No (stream en curso) |
| Reconexión | Sí, necesaria | Sí, cada ciclo | Sí |
| Corte al publicar | Raro si hiberna; posible | Posible | Posible |
| Costo 100 hubs | ~5 USD base + poco | Más peticiones y duración | Más duración |

## 7. Lado Node

Fuente oficial de Node ([globales, v24](https://nodejs.org/docs/latest-v24.x/api/globals.html)): `WebSocket` es global, «implementación compatible con el navegador», ya no experimental desde v22.4.0, desactivable con `--no-experimental-websocket`. **La documentación de Node no describe** encabezados personalizados, ping/pong ni reconexión. Lo que sigue viene de la documentación de undici (el motor del `WebSocket` de Node: la relación no la dice la página de globales de Node, solo la de `fetch`) y del paquete `ws`:

- `WebSocket` nativo (undici): el constructor acepta un objeto con `protocols`, `dispatcher` y `headers`; es una extensión de undici, no existe en navegadores ([undici WebSocket](https://github.com/nodejs/undici/blob/main/docs/docs/api/WebSocket.md)). El ping es una función aparte `ping(websocket, payload)`; la documentación no describe pong automático ni evento de pong. Una conexión cerrada no se reutiliza: hay que crear otra, y no trae reconexión.
- Paquete `ws`: `autoPong` por defecto `true`, `ping()` y eventos `ping`/`pong`, `terminate()`, `maxPayload` (100 MiB por defecto), `handshakeTimeout`, `perMessageDeflate` (activo por defecto en cliente); acepta opciones de `http.request()` y `finishRequest` para encabezados ([ws API](https://github.com/websockets/ws/blob/master/doc/ws.md)). La documentación no lista una opción `headers` explícita en esa página: confirmar al implementar. Su README trae el patrón de latido (cliente que llama `terminate()` si no llega ping a tiempo) ([ws README](https://github.com/websockets/ws/blob/master/README.md)); **no trae reconexión**, que se escribe a mano.
- La reconexión es responsabilidad nuestra con cualquiera de los dos. Cloudflare pide clientes que reconecten y restauren estado ([WebSockets en Workers](https://developers.cloudflare.com/workers/runtime-apis/websockets/)).
- Comparado con `ws`: `ws` documenta mejor el ping de protocolo y el latido; el nativo evita una dependencia. Como el hub es un archivo único con esbuild, agregar `ws` es viable (no verificado si el paquete usa módulos nativos opcionales: README dice que `bufferutil` y `utf-8-validate` son opcionales).

## 8. Recomendación

**WebSocket saliente del hub a un DO con la API de hibernación** (la opción A), con estas decisiones:

1. El hub abre el socket a una ruta del Worker; el Worker valida la credencial del hub (la misma de `POST /v1/events`) y reenvía al DO de la sede (puede ser `PanelLive` o un objeto nuevo para separar tráfico de hubs y paneles).
2. Latido: el hub envía `ping` de texto cada 30 s para usar la auto-respuesta. El hub vigila: si no llega `pong` en ~10 s, cierra y reconecta con espera exponencial más azar.
3. Nada de `setTimeout`/`setInterval`/alarmas en el DO que lo mantengan despierto.
4. Cada comando lleva un ID; el hub responde con un ack con el mismo ID («aplicada» o «rechazada» y por qué); el DO guarda en almacenamiento los comandos sin confirmar para reenviarlos si el hub reconecta, y expiran.
5. Respaldo: si no hay socket, el panel muestra «PC de caja sin conexión»; el latido existente de 30 s puede devolver comandos pendientes como camino lento.
6. Usar `ws` o el `WebSocket` nativo: ambos requieren escribir la reconexión. El nativo con `headers` de undici sirve si basta el ping de protocolo desde el hub; `ws` si se quiere control del ping/pong. Decidir en un prototipo.

### Riesgos y por validar

- Valor real del tiempo de inactividad que cierra el WebSocket en el borde: no documentado. Probar con latidos de 30 s.
- Si los mensajes de auto-respuesta cuentan como peticiones DO (1/20): no aclarado en precios. Medir en el panel de Cloudflare tras una semana.
- Si el DO está ocupado con paneles (mensajes frecuentes) puede no hibernar y tardar en adoptar el código nuevo; al llegar a `max_delay` (300 s) los sockets del hub se cortan. Mitigar con reconexión y, si se quiere, `max_delay` más largo (0 a 86 400 s).
- Revocación de un hub con socket abierto: no documentado; diseñar el cierre desde el DO.
- Que el cliente de undici maneje bien el pong automático y el tamaño del mensaje: no documentado.
- Latencia real hub–borde de Cloudflare en Colombia: no medida. Validar con el objetivo de 1 a 2 s.
- Probar el corte y la reconexión durante un `wrangler deploy` con un hub conectado.

## 9. Preguntas abiertas para Cloudflare

1. ¿Cuál es el tiempo exacto de inactividad que cierra un WebSocket en plan Workers Paid?
2. ¿Los mensajes de texto manejados por `setWebSocketAutoResponse` se cuentan como mensajes entrantes (1/20 de petición)?
3. ¿Se cobra duración durante los 10 s de espera antes de hibernar?
4. ¿Hay un tope de duración de una conexión WebSocket hibernable y cuánto dura un DO sin eventos antes de que el borde corte el socket?
5. ¿Cómo se avisa a un DO con sockets abiertos que va a adoptar código nuevo (para cerrarlos limpiamente)?

## 10. Enlaces

- [Use WebSockets (DO)](https://developers.cloudflare.com/durable-objects/best-practices/websockets/)
- [Ejemplo WebSocket con hibernación](https://developers.cloudflare.com/durable-objects/examples/websocket-hibernation-server/)
- [Durable Object State (API)](https://developers.cloudflare.com/durable-objects/api/state/)
- [Límites de DO](https://developers.cloudflare.com/durable-objects/platform/limits/)
- [Precios de DO](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Ciclo de vida de un DO](https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/)
- [Actualizaciones de código de DO](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/) y [aviso 30-oct-2026](https://developers.cloudflare.com/changelog/post/2026-10-30-durable-objects-deferred-code-updates/)
- [Problemas conocidos de DO](https://developers.cloudflare.com/durable-objects/platform/known-issues/)
- [Reglas de DO](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- [Límites de Workers](https://developers.cloudflare.com/workers/platform/limits/) y [precios de Workers](https://developers.cloudflare.com/workers/platform/pricing/)
- [WebSockets en Workers](https://developers.cloudflare.com/workers/runtime-apis/websockets/) y [Network: WebSockets](https://developers.cloudflare.com/network/websockets/)
- [Agents: HTTP y SSE](https://developers.cloudflare.com/agents/api-reference/http-sse/) y [Agents: autenticación](https://developers.cloudflare.com/agents/runtime/routing/authentication/)
- [Error 524](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/)
- [Node 24: globales](https://nodejs.org/docs/latest-v24.x/api/globals.html)
- [undici WebSocket](https://github.com/nodejs/undici/blob/main/docs/docs/api/WebSocket.md), [ws README](https://github.com/websockets/ws/blob/master/README.md), [ws API](https://github.com/websockets/ws/blob/master/doc/ws.md)
