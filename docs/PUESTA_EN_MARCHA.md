# Puesta en marcha de un restaurante

Pasos para dejar Faro funcionando en el local, en orden, con lo que se debe ver en pantalla. Recoge lo que hoy está repartido en las secciones «Cómo probarlo» del [ROADMAP](ROADMAP.md).

**Para quién es hoy:** el piloto, **La Spritzzería**. El PC de caja es un Windows con el **instalador de Faro** (tarea 1.13): Faro corre como un servicio de Windows, arranca solo al prender el PC y no depende de ninguna ventana abierta.

**Lo que no cubre todavía:**
- **Otro restaurante:** se instala igual, con su cuenta (paso 1.2), y empieza vacío: su carta y su plano se arman a mano en la caja; cargarlos de un archivo necesita una tarea propia.
- **Desde el panel no se hace** lo siguiente, que sigue en la caja: bloquear personas desde el editor, dar contraseñas temporales y administrar los equipos y las pantallas de cocina. La carta, los precios, el plano, las impresoras, los datáfonos, el personal, los roles, la marca, la propina y el cierre de caja sí se editan desde el panel (paso 8).

## Qué se necesita

- **El PC de caja:** Windows 10 u 11 de 64 bits, prendido todo el servicio.
- **El instalador de Faro:** un archivo como `Faro-PC-de-caja-0.15.exe`, que te doy yo (por ejemplo en una memoria USB).
- **El router del local,** con un **Wi-Fi solo para el personal**. La app viaja sin cifrar dentro del local ([ADR-001](DECISIONES.md#adr-001--los-dispositivos-abren-la-app-por-la-ip-del-hub-con-http-y-sin-instalar-nada)), así que los clientes no deben estar en esa red.
- **Las impresoras** (Jaltech de 80 mm), conectadas por cable de red al router: una para cocina y otra para barra. La de precuentas puede ser una de esas o una tercera.
- **Los celulares de los meseros:** Android con Chrome o iPhone con Safari. No se instala nada.
- **Un gestor de contraseñas** para guardar:
  - la contraseña del administrador;
  - la contraseña de tu **cuenta de Faro** (tu correo), con la que se instala el PC de caja;
  - el **token de administración de Faro**: solo lo usa el dueño, para crear restaurantes y cuentas en la nube.

## 1. Instalar Faro en el PC de caja (una sola vez)

Los datos de cada restaurante viven en la nube ([ADR-018](DECISIONES.md#adr-018--los-datos-de-cada-restaurante-viven-en-la-nube-un-pc-de-caja-nuevo-se-instala-entrando-con-la-cuenta)). Un PC de caja se instala entrando con el **correo de quien administra el restaurante**, y baja de la nube la carta, el plano, el personal con sus mismos PIN y contraseñas, la configuración, las impresoras y las cuentas de las mesas abiertas. No se pasa nada con una memoria USB.

### 1.1 Solo el piloto: subir a la nube los datos del Mac

Hazlo antes de instalar el PC de Windows. El Mac ya está conectado a la nube; con la versión nueva sube también la copia completa del restaurante.

1. En el Mac, cierra Faro si está abierto: **Ctrl+C** en su ventana.
2. En una terminal, en la carpeta `restaurant-pos` (`nvm use 24` primero):

```bash
pnpm install
```

3. Compila la app y abre Faro:

```bash
pnpm --filter @pos/app build && pnpm --filter @pos/hub start
```

   Debes ver «Database updated to version 11.» y «Hub running.».
4. En la caja del Mac, entra como administrador y abre **Copia en la nube**. Debes ver:
   - **«Nube al día»** y «Por subir: 0 cambios»;
   - **Datos para un PC nuevo: «Sí: puedes instalar otro PC de caja con tu cuenta de Faro»**. Si dice «Todavía no…», espera unos minutos con internet y vuelve a abrir la pantalla.
5. Cierra Faro en el Mac (**Ctrl+C**) y **no lo vuelvas a abrir**: desde ahora la caja es el PC de Windows. Lo que el Mac guarde después ya no llega al PC nuevo.

### 1.2 Crear tu cuenta de Faro (una vez por persona)

La cuenta es tu correo, único en todo Faro. Desde la tarea 1.15 es **la única forma de entrar** para todos menos los meseros y el supervisor: la misma contraseña abre la caja (también sin internet), el panel del dueño y la instalación de un PC de caja. Mínimo 10 caracteres.

1. **Solo para un restaurante nuevo** (no para La Spritzzería, que ya está en la nube), créalo en la nube:

```bash
CLOUD_URL=https://faro-api.johanyepes.workers.dev pnpm --filter @pos/cloud admin new-restaurant "Nombre del restaurante"
```

   Pega el token de administración (no se ve al pegarlo) y presiona Enter. Debes ver «Done: "…" was created in the cloud (id …)». Copia ese id.
2. Crea la cuenta. Para La Spritzzería, en el Mac, sin id (toma el restaurante del Mac):

```bash
CLOUD_URL=https://faro-api.johanyepes.workers.dev pnpm --filter @pos/cloud admin account tu@correo.com "Tu nombre"
```

   Para un restaurante nuevo, agrega su id al final. Pega el token. Debes ver «Done: the account … was created» y una **contraseña temporal** como `ab3k-9xpq-m2rt`. Anótala: no se vuelve a mostrar, y la cambias al entrar la primera vez.
3. **Si olvidas la contraseña de la cuenta:**

```bash
CLOUD_URL=https://faro-api.johanyepes.workers.dev pnpm --filter @pos/cloud admin reset-password tu@correo.com
```

   Debes ver una contraseña temporal nueva; la de antes deja de servir.

### 1.3 Instalar el PC de caja

1. Copia el instalador (`Faro-PC-de-caja-0.15.exe`) al escritorio del PC de Windows y ábrelo con doble clic.
2. Windows dice **«Windows protegió su PC»**: toca **Más información** y luego **Ejecutar de todas formas**. Sale porque el instalador aún no tiene firma digital; es normal.
3. Windows pregunta **«¿Quieres permitir que esta aplicación haga cambios en el dispositivo?»**: toca **Sí**.
4. En **«Faro 0.15 para el PC de caja»**, toca **Siguiente**.
5. En los componentes, deja todo marcado y toca **Instalar**:
   - **Que el PC no se duerma:** si el PC se duerme, los celulares pierden la caja y la cocina deja de imprimir;
   - **Abrir Faro al iniciar sesión:** la caja aparece sola al entrar a Windows.
6. Espera la barra. Sale un mensaje: **«Ahora abre Faro en este PC y entra con el correo y la contraseña de tu cuenta de Faro…»**. Toca **Aceptar**.
7. Toca **Finalizar** con «Abrir Faro» marcado. Faro se abre en su propia ventana. Debes ver **«Instalar este PC de caja»**.
8. Escribe tu **correo** y la **contraseña temporal** y toca **Entrar**. Debes ver **«Pon tu contraseña»**: escribe la tuya dos veces (mínimo 10 caracteres) y toca **Guardar y seguir**.
9. Debes ver **«Hola, tu nombre»** con el restaurante y sus sedes. En La Spritzzería, la sede **Envigado** ya viene marcada, con «PC de caja actual: …» (el Mac). Toca **Instalar aquí**.
10. Sale **«Esa sede ya tiene un PC de caja»**, con el nombre del Mac y cuándo se conectó. Toca **Reemplazar ese PC de caja**. Desde ahí el Mac queda desconectado de la nube.
11. Espera **«Bajando La Spritzzería…»** (menos de un minuto). Si se corta el internet, sale **«La instalación quedó a medias»**: revisa el internet y toca **Seguir bajando los datos**. Debes ver **«Listo: este PC de caja quedó instalado»**, con cuántos productos, mesas, personas e impresoras bajaron.
    - Si dice que **una impresora no responde**, revisa que esté prendida y con su cable en el router. Si cambió de dirección, corrígela en **Cocina e impresoras** (paso 5, «Las impresoras»).
    - En un restaurante nuevo sale **«Entras a la caja con:»** y tu correo: tu contraseña es la de tu cuenta de Faro.
    - **«En este PC los reportes van desde el …»**: los días anteriores se ven en el panel del dueño (paso 8).
12. Toca **Entrar**. Debes ver la pantalla de entrar a Faro. Toca **Caja, administración o reportes: entrar con correo** y entra con tu correo y la contraseña de tu cuenta de Faro. Si en el Mac todavía entrabas con tu usuario de antes, entra con ese usuario y su contraseña (son los mismos que en el Mac) y pásalo a correo en «Solo el piloto: pasar a entrar con correo» (paso 5).
13. **Si la caja quedó abierta en el PC anterior,** abre **Caja**. Debes ver «Hay un turno abierto desde…» con su base. Toca **Seguir este turno aquí**: cobras y cierras con lo que ya tenía, y el cierre de caja da lo mismo.

**En un restaurante nuevo**, en el paso 9 dice que el restaurante todavía no tiene datos: escribe el nombre de la sede (por ejemplo «Principal») y toca **Instalar aquí**. En **«Listo»** sale **«Entras a la caja con:»** con tu **correo**; la contraseña es la misma de tu cuenta de Faro. El administrador no tiene PIN: para autorizar anulaciones y descuentos en el salón, crea un **Supervisor** en Personal y roles (él entra con PIN). La carta y el plano se arman en la caja o en el panel.

**Si la instalación se corta** (se fue el internet después del paso 10), al volver a abrir Faro sale **«La instalación quedó a medias»**: toca **Seguir bajando los datos**.

En el escritorio queda el ícono **Faro**, y en el menú Inicio la carpeta **Faro**, con **Nueva contraseña del administrador** y **Registros de Faro**.

## 2. Preparar la red del local (una sola vez)

1. **Dale una IP fija al PC de caja.** Entra a la configuración del router y busca «Reserva de DHCP» o «IP fija». Asígnale una IP al PC de caja, por ejemplo `192.168.1.20`. Si la IP cambia, los celulares dejan de encontrar la caja.
2. **Revisa la red de cada impresora.**
   1. Apágala.
   2. Mantén presionado el botón de avance de papel (FEED) y préndela sin soltarlo.
   3. Suéltalo cuando empiece a imprimir. Debes ver una hoja con **IP Address**, por ejemplo `192.168.1.87`. Anótala.
3. Compara: los tres primeros números de cada impresora deben coincidir con los del PC de caja (`192.168.1`). Si no coinciden, hay que cambiar la IP de la impresora con el programa de Jaltech: pídeme esos pasos aparte.

## 3. La dirección para los celulares

El servicio de Faro no tiene ventana propia: la dirección para los celulares sale dentro de Faro. En Faro, como administrador: **Personal y roles → Equipos**. Debes ver **«Para conectar un celular»** con una dirección como `http://192.168.1.20:4000`. Si sale más de una, usa la que empieza igual que la de las impresoras (paso 2).

Si cambia, revisa la reserva de IP del paso 2.

## 4. Si prendes, apagas o reinicias el PC

Faro arranca solo con Windows, aunque nadie inicie sesión: los celulares se conectan apenas el PC termina de prender. Cerrar la ventana de Faro en la caja **no** apaga Faro: el salón sigue funcionando y se vuelve a abrir con el ícono **Faro** del escritorio.

## 5. Configurar Faro en la caja

En el PC de caja abre Faro (el ícono **Faro** del escritorio) y entra con tu **correo y la contraseña de tu cuenta de Faro**. Debes ver el salón y el menú a la izquierda.

Con los datos bajados de la nube (paso 1.3), todo lo de este paso ya está hecho: solo revísalo. Lo nuevo es la impresora USB de la caja y el cajón monedero (pasos 9 y 10).

**Editar necesita internet.** La carta, el plano, el personal, las impresoras y la caja se guardan en la nube, que los manda a todos los PC de caja del restaurante (tarea 1.11b). Sin internet, estas pantallas se ven pero no dejan guardar: dicen **«Sin internet no se puede editar…»**. Vender, mandar comandas y **agotar** sí funcionan sin internet. Si alguien más cambió lo mismo mientras tanto (por ejemplo, desde el panel), al guardar sale **«Esto cambió, revisa antes de guardar»** con lo nuevo: revísalo y guarda otra vez.

### Personal y roles

1. **Personal y roles → Personas → Persona nueva**, una por cada persona real:
   - los **meseros**, con el rol Mesero y «Con su PIN». Al guardar sale su PIN en grande: dáselo a esa persona y toca **Ya lo anoté**;
   - el **supervisor** (el jefe de salón que autoriza anulaciones, descuentos, cortesías, cancelar un pedido y pasar una mesa), con el rol Supervisor y «Con su PIN». Es el único que autoriza con PIN; si no hay supervisor en el turno, el cajero lo hace desde la caja;
   - quien **cobra**, con el rol Cajero y «Con su correo», con una **contraseña temporal** de al menos 10 caracteres. Puede ser un correo compartido de caja (por ejemplo `caja@turestaurante.co`). Al entrar la primera vez le pide una contraseña nueva;
   - el **contador**, con el rol Reportes y su correo: entra también al panel.
2. Archiva las cuentas de ejemplo (**Caja**, **Reportes**, **Supervisor**, **Mesero 1, 2 y 3**): ábrela y toca **Archivar**.
3. En **Roles → Administrador del sistema**, revisa que esté marcado **«Entrar desde fuera del local»**. Es lo que deja entrar al panel del dueño (paso 8). Reportes lo trae también.
4. **Quien olvide su contraseña:** ábrela y toca **Restablecer contraseña**. Con internet queda como su contraseña de Faro (debe cambiarla al entrar); sin internet sirve solo en esta caja hasta que vuelva la red. Si esa persona trabaja también en otro restaurante, solo Faro se la restablece (paso 1.2.3).

#### Solo el piloto: pasar a entrar con correo (tarea 1.15)

El administrador, «Caja» y «Reportes» del piloto entraban con usuario. Siguen entrando así mientras alguno no tenga correo. Para pasarlos:

1. Entra a la caja con tu usuario y contraseña de siempre.
2. En **Personal y roles**, abre tu persona (el administrador), elige **«Con su correo»**, escribe **el correo de tu cuenta de Faro** y una contraseña temporal cualquiera de 10 caracteres, y guarda. Debes ver «Debe entrar una vez con su contraseña de Faro».
3. Sal y entra con tu correo y **tu contraseña de Faro** (no la temporal). La primera vez dice «Correo o contraseña incorrectos»: espera dos segundos y vuelve a intentar. Debes entrar. Desde ahí tu persona dice «Lista» y la contraseña vieja de la caja ya no sirve.
4. Haz lo mismo con «Caja» y «Reportes», con sus correos. Si su correo no tenía cuenta, se crea con la temporal y al entrar les pide una nueva.
5. Crea al **Supervisor** con su PIN (paso 1). El administrador ya no tiene PIN para autorizar.

### El salón y la carta

4. **Plano del salón:** revisa que las zonas y las mesas sean las del local. Para mover una mesa, toca **Editar plano**, arrástrala y toca **Guardar**.
5. **Carta:** revisa precios y productos. La carta trae el **INC del 8 %**: **validar con el contador** antes de cobrar de verdad.

### Las impresoras

6. **Cocina e impresoras → Agregar impresora.**
   1. Escribe «Cocina» y toca la estación **Cocina**.
   2. Deja «Cable de red» y escribe la IP que anotaste en el paso 2.
   3. Deja el puerto 9100 y 80 mm.
   4. Toca **Guardar**. Debe salir en la lista con «Lista».
7. Toca **Imprimir prueba**. Debe salir una hoja «PRUEBA DE IMPRESIÓN», con la regla de números en una sola línea y las tildes y eñes bien. Si salen símbolos raros, toca **Editar**, elige **Con tildes de Windows**, guarda y prueba otra vez.
8. Repite los pasos 6 y 7 con la de barra («Barra», estación **Barra**). En **Si no responde, imprimir en**, elige la otra como respaldo.
9. **La impresora USB de la caja** (precuentas y cierre de caja). Primero instala su driver en Windows, con el programa de Jaltech, y revisa que aparezca en **Configuración → Bluetooth y dispositivos → Impresoras y escáneres**. Después, en Faro:
   1. **Cocina e impresoras → Agregar impresora.** Escribe «Caja» y no marques ninguna estación.
   2. En **Conexión**, toca **USB**. Debe salir la lista **«Impresora en Windows»**: toca la de la caja.
   3. Toca **Guardar** y luego **Imprimir prueba**. Debe salir la hoja «PRUEBA DE IMPRESIÓN».

   Si no aparece en la lista, instala el driver y toca **Buscar de nuevo**.

   Si la impresora está apagada o sin cable, Windows guarda lo que se mandó y lo imprime al volver: no pasa a la de respaldo.

### Caja y pagos

10. **Caja y pagos:**
   - **Medios de pago:** marca los que salen al cobrar (el efectivo siempre está). En **Medios propios** se agregan otros con su nombre: Sodexo, QR Bancolombia, Rappi…;
   - **Propina sugerida:** el porcentaje que sale en la precuenta, sobre la base sin impuestos. Es voluntaria: quien cobra la quita o la cambia;
   - **Justificar desde:** la diferencia de caja a partir de la cual se pide escribir por qué;
   - **Impresora de precuentas:** elige la de la caja (paso 9). Ahí también sale el cierre de caja;
   - **Cajón monedero:** elige **«Conectado a Caja»** y toca **Probar el cajón**: debe abrirse. Desde ahí se abre solo al cobrar o devolver en efectivo y al registrar una entrada o salida de caja; con tarjeta, no;
   - **Datáfonos:** agrega cada uno (por ejemplo Bold), para cuadrarlo al cerrar la caja.
11. **Marca del restaurante** (opcional): elige **La Spritzzería** para ver su marca en todos los equipos, o deja la de Faro. Los colores de estado (verde libre, ámbar en proceso, rojo demora) no cambian.

## 6. Conectar los celulares

1. Conecta el celular al **Wi-Fi del personal**.
2. Abre la dirección del paso 3, por ejemplo `http://192.168.1.20:4000`. Debes ver el teclado del PIN.
3. El mesero escribe su PIN. Debe ver el salón.
4. **Primera vez en un celular nuevo (opcional):** abre la misma dirección agregando `/diagnostics` y sigue los pasos de la pantalla. Revisa que la conexión con la caja aguante al bloquear la pantalla.

Quien cobra desde un celular o tablet toca «Caja, administración o reportes: entrar con correo» y entra con su correo y su contraseña. No hay que emparejar nada. Ese equipo queda como caja y aparece en **Personal y roles → Equipos**, donde se puede retirar.

## 7. Revisar la conexión con la nube

El PC de caja quedó conectado a la nube al instalarlo con tu cuenta (paso 1.3): no hay que escribir ningún código. En la caja, como administrador, abre **Copia en la nube**. Debes ver **«Nube al día»** en la barra de arriba y **Datos para un PC nuevo: «Sí…»**.

Desde ahí la caja sube cada cambio sola. Sin internet, el salón sigue igual: la barra dice «N cambios por subir · sin internet», en gris, y los sube al volver.

## 8. Entrar al panel del dueño

1. En tu celular, con datos móviles o cualquier internet, abre:

```
https://faro-api.johanyepes.workers.dev/r/la-spritzzeria
```

   Debes ver **«Tu restaurante desde cualquier lugar»**, con el restaurante ya escrito.
2. Escribe tu **correo y la contraseña de tu cuenta de Faro** (los mismos de la caja) y toca **Entrar**. Si administras varios restaurantes, eliges cuál y lo cambias arriba cuando quieras. Debes ver **Hoy**, con las ventas del día comparadas con el mismo día de la semana pasada a esta hora.
3. En **Reportes** están los mismos informes de la caja, de **cualquier período**: «Este mes», «Mes pasado», «Este año» u «Otras fechas». La primera vez que pides un período largo puede decir unos segundos «Preparando el reporte: X de Y días…»; después sale al instante. Con más de 31 días, las anulaciones y los descuentos salen en totales (el detalle uno por uno, en períodos de hasta 31 días).

El panel se actualiza solo, en segundos, cuando algo cambia en el local (Salón, Cocina, Caja y Alertas). Si el local lleva más de 2 minutos sin enviar datos, dice «Sin noticias del restaurante desde las…».

**Editar desde el panel** (tarea 1.11b):
1. En el panel, toca **Más → Editar**. Debes ver las pestañas **Carta y precios**, **Plano**, **Caja** y **Marca** (según los permisos de tu rol).
2. En **Carta y precios**, abre un producto, cambia el precio y toca **Guardar**. Debes ver «Guardaste …».
3. En unos segundos el precio nuevo sale en la caja y en los celulares. Si el PC de caja está sin internet, lo recibe al volver.

La carta es una sola para todas las sedes del restaurante; el plano, las impresoras y los datáfonos son de cada sede.

## 9. Prueba antes del primer servicio

Hazla con una mesa de prueba, de principio a fin:

1. En la caja, entra con un usuario que cobre y abre la caja en **Caja**, con la base de efectivo.
2. Desde un celular, abre una mesa, pide un plato y una bebida, y toca **Enviar**. La comanda del plato debe salir en la cocina y la de la bebida en la barra.
3. En la caja, cobra la mesa. Debe salir la precuenta si la pides, y la mesa debe quedar libre.
4. En tu celular, en el panel, las ventas de **Hoy** deben subir en menos de 20 s.
5. En la caja, toca **Cerrar la caja**, cuenta el efectivo y cierra. Debe salir el papel **«CIERRE DE CAJA»**.
6. **Prueba sin internet:** desconecta el internet del router (no el Wi-Fi). Toma otro pedido: la comanda debe salir igual y la barra debe decir «1 cambio por subir · sin internet». Vuelve a conectar: en menos de 30 s debe decir «Nube al día».

## Cada día

**Al abrir:**
1. Prende el PC de caja. Faro arranca solo.
2. Si marcaste «Abrir Faro al iniciar sesión», la ventana de Faro se abre sola al entrar a Windows. Si no, abre el ícono **Faro** del escritorio.
3. Abre la caja con la base de efectivo.

**Al cerrar:** cierra la caja (sale el cierre impreso). Si la barra no dice «Nube al día», deja el PC prendido unos minutos más con internet para que termine de subir. Después puedes apagar el PC.

**Cuando haya una versión nueva de Faro:** te doy el instalador nuevo. Después del cierre de caja:
1. Ábrelo en el PC de caja, igual que la primera vez (pasos 1 a 3 de la sección 1).
2. Toca **Siguiente** e **Instalar**. No pregunta por los datos: los conserva. Faro se detiene unos segundos y vuelve a arrancar.
3. **Recarga Faro en cada equipo** (la caja, cada celular y cada tablet, también la pantalla de cocina): desliza hacia abajo en el celular, o pulsa **F5** en el PC. Así cada equipo toma la versión nueva. Uno que no se recargue puede sumar mal la caja: por ejemplo, contar un pago que el PC de caja no aplicó y no dejar cerrar la caja.

   Debes ver la pantalla de Faro como siempre. Si un equipo muestra el botón «Recargar la app», tócalo.

## Si algo falla

| Lo que pasa | Qué hacer |
|---|---|
| Se olvidó la contraseña del administrador | En el PC de caja, después del cierre: menú Inicio → **Faro → Nueva contraseña del administrador**; en la ventana de Windows que pide permiso, toca **Sí**. Faro se detiene unos segundos y la ventana muestra la contraseña nueva una sola vez (`Password: …`): guárdala y pulsa una tecla para cerrar |
| Un celular no abre la caja | Revisa que esté en el Wi-Fi del personal y que la dirección sea la del paso 3. Si la IP del PC cambió, falta la reserva del paso 2 |
| Ningún equipo abre Faro, ni la caja | En el PC de caja, menú Inicio → escribe **Servicios** → busca **Faro (PC de caja)**. Debe decir «En ejecución»; si no, clic derecho → **Iniciar**. Si no arranca, reinicia el PC y, si sigue igual, mándame los archivos de menú Inicio → **Faro → Registros de Faro** |
| Al instalar sale «Windows protegió su PC» | Es porque el instalador no tiene firma digital. Toca **Más información → Ejecutar de todas formas** |
| Al instalar dice «Faro quedó instalado pero no responde todavía» | Reinicia el PC. Si sigue igual, mándame los archivos de menú Inicio → **Faro → Registros de Faro** |
| Al instalar dice «No apareció la contraseña del administrador» | Cuando Faro funcione, menú Inicio → **Faro → Nueva contraseña del administrador** |
| La impresora USB no sale en la lista | Instala su driver en Windows y revisa que aparezca en **Configuración → Bluetooth y dispositivos → Impresoras y escáneres**. Luego, en Faro, toca **Buscar de nuevo** |
| Sale en ámbar «Windows ya no muestra…» | La impresora guardada ya no está en Windows (se desinstaló o cambió de nombre). Revisa el cable y el driver, o elige otra de la lista |
| «Probar el cajón» no lo abre | Revisa el cable del cajón al puerto de atrás de la impresora y que la impresora esté encendida. Si la impresora está apagada, el cajón no se abre después: hay que abrirlo con la llave |
| En **Equipos** no sale «Para conectar un celular» o dice «No pudimos leer la dirección» | Toca **Intentar de nuevo**. Si sigue, la dirección es la IP fija del paso 2 con `:4000` al final |
| Arriba sale en rojo «Barra no imprime» (o Cocina) | Revisa el cable de red y que la impresora tenga papel. Al volver, la comanda sale sola; mientras tanto va a la de respaldo |
| Al guardar en la carta, el plano o el personal sale «Sin internet no se puede editar» | El PC de caja no tiene internet. La caja sigue vendiendo con lo último; edita cuando vuelva la conexión, o desde el panel en otro lugar con internet |
| Al guardar sale «Esto cambió, revisa antes de guardar» | Alguien cambió lo mismo (en otra caja o en el panel) desde que abriste la pantalla. La pantalla ya muestra lo nuevo: revisa y guarda otra vez |
| La barra dice «N cambios por subir · sin internet» | No es urgente: el salón sigue normal y los cambios suben solos al volver el internet |
| La barra dice en rojo «La nube no acepta esta caja» | Otro PC de caja reemplazó a este en la sede (paso 1.3), o Faro lo desconectó. Si este debe ser la caja y la sede **no tiene otro PC conectado**, pide a Faro un código (`admin code`) y escríbelo en **Copia en la nube**: sube lo pendiente sin duplicar. Si la sede ya tiene otro PC, el código no sirve («Esta sede ya tiene otro PC de caja conectado»): instala este PC de nuevo con tu cuenta de Faro (paso 1.3), que reemplaza al otro |
| En Reportes de la caja: «Estos totales solo cuentan desde el…» | Es un PC instalado desde la nube y no pudo pedir a la nube los días de antes (sin internet, o la nube todavía los está sumando). Revisa el internet y toca **Intentar de nuevo**, o mira ese período en el panel del dueño |
| La barra dice en rojo «N cambios sin subir · avisa a Faro» | La nube rechazó un cambio. Todo sigue guardado en el PC. Abre **Copia en la nube** y toca **Escribir a Faro por WhatsApp** (si no sale el botón, avisa a Faro por el medio de siempre) |
| El panel dice «Usuario o contraseña incorrectos» | Revisa el usuario de la caja y que su rol tenga «Entrar desde fuera del local». Tras varios intentos fallidos pide esperar unos segundos |
| El panel dice «Sin noticias del restaurante» | El PC de caja está apagado o el local no tiene internet |
| Un equipo muestra en rojo «No se aplicó…» con «Entendido» | Otro equipo ya había cerrado esa cuenta. Haz lo que dice el aviso con el dinero (por ejemplo, si ya recibiste ese pago, devuélvelo al cliente) y toca «Entendido»; si hay varios, sale el siguiente («1 de 3»). Al cerrar la caja sale en «Movimientos no aplicados» y hay que escribir qué pasó |
| Al cerrar la caja dice «Esperando a que el PC de caja confirme N movimientos» | El equipo de caja tiene pagos o movimientos que el PC de caja aún no recibió. Revisa que esté conectado al Wi-Fi y que el PC de caja esté encendido; en cuanto los confirme, sigue el cierre. Si a los 20 segundos sigue igual, dice «Todavía no confirma»: mira el contador «sin confirmar» arriba y, si no baja, avisa al dueño |

## Un PC de caja de pruebas en el Mac

Para probar Faro en el Mac como si fuera un PC de caja, sin instalador y sin tocar el piloto. Usa el restaurante **«Faro Pruebas»** de la nube (slug `faro-pruebas`, creado el 18-dic-2026), que es solo para pruebas: nada de lo que se haga ahí aparece en el panel ni en los reportes de La Spritzzería.

**No lo instales en La Spritzzería:** cada sede tiene un solo PC de caja, y si el Mac se instala en Envigado, desconecta el PC de Windows de la nube.

**Abrirlo** (en la carpeta `restaurant-pos`, con `nvm use 24` primero):

```bash
pnpm test-register
```

Compila la app y abre la caja de pruebas en http://127.0.0.1:4200 (en los celulares, la dirección que muestra la terminal). Usa el puerto 4200, así que puede estar abierta junto a `pnpm dev`. Sus datos quedan en `~/Library/Application Support/Faro/test-register`. Se cierra con **Ctrl+C**; no arranca sola al prender el Mac.

**La primera vez** (ya hecho el 18-dic-2026):

1. Abre http://127.0.0.1:4200. Debes ver **«Instalar este PC de caja»**.
2. Entra con tu correo y tu contraseña de Faro. Si tu cuenta administra varios restaurantes, elige **Faro Pruebas**.
3. Escribe el nombre de la sede (**Pruebas**) y toca **Instalar aquí**. Debes ver **«Listo: este PC de caja quedó instalado»**.
4. Cierra la caja (**Ctrl+C**) y carga la carta, el plano y el personal de ejemplo de La Spritzzería:

```bash
pnpm --filter @pos/hub test-register seed
```

   Muestra los PIN de los meseros y del supervisor y las contraseñas temporales de Caja y Reportes: anótalos.
5. Vuelve a abrirla con `pnpm test-register`. Debes ver **«Escribe tu PIN»**.

**Empezar de cero:** cierra la caja, borra la carpeta `~/Library/Application Support/Faro/test-register` y repite «La primera vez». Sale «Esa sede ya tiene un PC de caja» con el Mac anterior: toca **Reemplazar ese PC de caja**.

**Sin impresora:** en otra terminal, `pnpm --filter @pos/hub test-printer` abre una impresora de mentira en el puerto 9100; agrégala en **Cocina e impresoras** con la IP `127.0.0.1`.

## Publicar la Fase 1 completa (diciembre de 2026)

**Pasos 1 a 4 hechos el 22-dic-2026.** Faltan los del local (5 a 7).

Lleva de una vez todo lo que estaba sin publicar: las acciones desde el panel (1.11d), la carta en la nube (1.11b), los reportes de cualquier período (1.11c-3) y el cierre de pendientes. Se hace **una sola vez**, con la caja cerrada y **en este orden**. Cada comando va en una terminal en la carpeta `restaurant-pos`, con `nvm use 24` primero. Si un paso falla, no sigas con el siguiente.

1. **Crear el lugar de las fotos en Cloudflare** (un bucket privado de R2):

```bash
cd apps/cloud && npx wrangler@4.149.0 r2 bucket create faro-photos && cd ../..
```

   Debes ver que creó el bucket `faro-photos`. Si dice que ya existe, sigue.
2. **Poner al día la base de la nube:**

```bash
pnpm --filter @pos/cloud migrate
```

   Pide la cadena de conexión del rol dueño sin mostrarla. Debes ver «Done: applied migrations 5, 8, 9, 10, 12. The database is at version 12.» (la 6, la 7 y la 11 no existen). Tarda unos 5 minutos: pasa la carta y su historial fila por fila.
3. **Publicar el Worker**, con el panel:

```bash
pnpm --filter @pos/cloud run deploy
```

   Debes ver que publicó `faro-api` y, entre los bindings, `PHOTOS` con `faro-photos`.
4. **Rehacer los resúmenes de los reportes** de cada restaurante (La Spritzzería y Faro Pruebas). Cambia `<restaurante>` por su id:

```bash
CLOUD_URL=https://faro-api.johanyepes.workers.dev pnpm --filter @pos/cloud admin rebuild-reports <restaurante>
```

   Pide el token de administración sin mostrarlo. Debes ver «Done: the reports of every period are up to date.».
5. **Solo el piloto, antes de instalar el PC de Windows:** la caja de La Spritzzería es hoy el Faro del Mac y su copia todavía no está en la nube. Haz primero el [paso 1.1](#11-solo-el-piloto-subir-a-la-nube-los-datos-del-mac) y sigue solo cuando diga que ya puedes instalar otro PC de caja. Después instala el PC de Windows con el paso 1.3.

   **En un PC de caja que ya tiene Faro**, actualízalo con el instalador nuevo, `Faro-PC-de-caja-0.15.exe` (sección «Cada día → Cuando haya una versión nueva»). Al arrancar, sube una vez sus fotos y queda igual a la nube. En los registros de Faro debes ver «Database updated to version 11.».
6. **Recargar todos los equipos a la vez** (F5, o deslizar hacia abajo en el celular). Un equipo con la app vieja no conoce los cambios nuevos y puede sumar mal.
7. **Revisar:** en el panel, **Más → Editar → Carta y precios** debe mostrar la carta del restaurante con sus fotos.

## El WhatsApp de soporte de Faro

Donde una pantalla dice «avisa a Faro» (la barra de la caja con «N cambios sin subir», **Copia en la nube** cuando la nube rechaza un cambio o ya no acepta el PC, el cierre de caja, la entrada al panel y la instalación de un PC de caja) aparece el botón **«Escribir a Faro por WhatsApp»**, que abre un chat con el mensaje «Hola, necesito ayuda con Faro.». El número no está escrito en Faro: se pone en la nube, y mientras no tenga uno las pantallas solo dicen «avisa a Faro», sin botón.

Lo hago yo (o tú con estos pasos), en una terminal en la carpeta `restaurant-pos`, con `nvm use 24` primero:

1. Escribe (con el número de soporte, con el indicativo del país; un celular colombiano también va sin el 57):

```bash
CLOUD_URL=https://faro-api.johanyepes.workers.dev pnpm --filter @pos/cloud admin support-whatsapp "+57 300 123 4567"
```

2. Pide el token de administración sin mostrarlo: pégalo y pulsa Enter. Debes ver «Done: the screens show «Escribir a Faro por WhatsApp» to +573001234567…». Si el número está mal escrito, dice «The cloud responded with 400: Escribe el número con el indicativo del país…».
3. En el panel, la entrada lo muestra al momento cuando hace falta. Los PC de caja lo reciben en su siguiente conversación con la nube (unos segundos con internet) y lo guardan: sin internet siguen mostrando el último.
4. Para quitarlo: el mismo comando con `none` en vez del número. Debes ver «Done: no WhatsApp number; the screens only say «avisa a Faro».».

## Pendiente para esta guía

- **El número de soporte** de Faro: ponerlo con `admin support-whatsapp` (sección anterior) **(validar con el dueño cuál)**.
- **Planes de pago antes de clientes reales:** Workers Paid (USD 5 al mes; la cuenta ya lo tiene desde el 2-nov-2026), porque el panel usa más CPU de la que permite el plan gratuito y necesita Durable Objects para el aviso en vivo; y Neon Launch, con 7 días para restaurar.
- **Firma digital del instalador:** antes de vender a otros restaurantes, para que Windows no muestre «Windows protegió su PC».
- **Actualizar sin el archivo:** hoy cada versión nueva es un instalador que hay que llevar al PC; que se actualice solo desde la nube queda para después.
