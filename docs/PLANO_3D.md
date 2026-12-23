# El plano del salón en 3D: alternativas y prototipo

**Fecha:** 23-dic-2026 · **Estado:** propuesta; falta que el dueño elija. Al elegir se escribe el ADR y se lleva al salón y al panel. El plano de producción no ha cambiado.

## Qué se comparó

| | 1. 3D de verdad (Three.js) | 2. Isométrico en SVG | 3. Perspectiva con CSS 3D | 4. Muebles 3D prerenderizados |
|---|---|---|---|---|
| **Realismo** | Alto: luz, sombras, madera y perspectiva | Medio-bajo: cajas de colores, sin luz ni sombra | Bajo: planos inclinados, sin luz ni sombra | Alto en cada mueble, pero la luz y el tamaño no cambian con el plano |
| **Descarga** | 150 KB comprimidos (598 KB sin comprimir), en un archivo aparte (medido) | Unos pocos KB (código propio) | Unos pocos KB | Depende de las imágenes: cada mueble por ángulo, tamaño y modo claro u oscuro |
| **Rendimiento** | Bueno si hay tarjeta gráfica: solo dibuja cuando algo cambia | Bueno: cada silla son tres figuras más en la página | Dudoso: cada cara de cada mueble es un elemento | Bueno |
| **Sin internet** | Sí, empaquetado | Sí | Sí | Sí, con las imágenes empaquetadas |
| **Desarrollo** | Medio (el prototipo ya resuelve lo difícil) | Bajo | Medio, para un resultado pobre | Alto: hay que producir y mantener las imágenes |
| **Accesibilidad** | La de hoy: cada mesa es un botón de la página encima del dibujo | La misma | La perspectiva deforma textos y blancos, salvo que se pongan encima | La misma que la 1 |
| **Licencias** | Three.js es MIT; muebles y texturas hechos con código | Ninguna | Ninguna | Hay modelos libres (Kenney, CC0) |
| **Cualquier restaurante** | Sí: cada mesa se construye con sus medidas | Sí | Sí | Mal: una mesa de 2,40 m necesita su propia imagen |
| **Editor** | El de hoy, sin cambiar los datos | El de hoy | El de hoy | El de hoy, más un catálogo de muebles |

El prototipo trae la 1, la 2 y el plano de hoy. La 3 y la 4 se evaluaron sin construirlas.

**Recomendación: la 1, con Three.js directo.** Es la única que se ve realista y se adapta a las medidas de cualquier plano. React Three Fiber, la opción habitual con React, sumaría 58 KB comprimidos y no hace falta: la escena se dibuja desde un solo archivo.

## Fuentes

- Three.js usa WebGL 2, y ya no WebGL 1 desde la versión r163: [WebGLRenderer](https://threejs.org/docs/pages/WebGLRenderer.html). Versión probada: 0.188.0, licencia MIT ([npm](https://www.npmjs.com/package/three)).
- WebGL 2 está en Chrome para Android y en Safari de iOS; 97 % de uso mundial: [Can I use](https://caniuse.com/webgl2).
- Dibujar solo cuando algo cambia ahorra batería: [React Three Fiber, rendimiento](https://r3f.docs.pmnd.rs/advanced/scaling-performance).
- React Three Fiber 9 es la que corresponde a React 19: [instalación](https://r3f.docs.pmnd.rs/getting-started/installation).
- El navegador puede negar el 3D si el equipo es lento (`failIfMajorPerformanceCaveat`): [MDN, getContext](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/getContext). En la prueba no lo negó sin tarjeta gráfica, así que el prototipo también lo mide por su cuenta.
- CSS 3D: [MDN, transform-style](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/transform-style).
- Los modelos de Kenney son de dominio público (CC0) y permiten uso comercial: [Kenney, soporte](https://kenney.nl/support).

## El prototipo

`/mockups/floor-plan-3d` (código en `apps/pos/src/mockups/FloorPlan3D.tsx` y `mockups/floor3d/`). Dos salones:

- **Salón cargado hoy:** lo que carga `pnpm seed` para La Spritzzería, 25 mesas cuadradas en cuadrícula de 5 × 5. **El plano real del local no está en el repositorio.**
- **Salón dibujado (inventado):** las mismas 25 mesas con paredes, barra, puerta, plantas, varias formas y dos pisos. Muestra lo que gana un plano bien dibujado; no es el local real.

Cómo cumple lo que el plano no puede perder:

- **Mesas:** cada una es un botón de la página sobre el dibujo, con los textos de siempre para el lector de pantalla. En el boceto, tocarla abre un panel con lo que dice; en Faro abriría el pedido.
- **Nada se tapa:** la pared de adelante se recorta sola para no esconder mesas. Si las mesas no caben con 48 px, el plano se agranda y se desliza.
- **Girar es de a un cuarto de vuelta.** Desde las esquinas, los blancos de 48 px de mesas vecinas se encimaban.
- **El estado** va en la etiqueta (color, ícono y texto si cabe), en las sillas y en el piso. Las figuras sentadas son las personas de la mesa.
- **Carga aparte:** primero sale el plano 2D y el 3D lo reemplaza al estar listo. Si el equipo no puede, queda el 2D con un aviso.

### Lo que se midió (23-dic-2026, en el Mac, con Chromium)

| Prueba | Resultado |
|---|---|
| Blancos menores de 48 px, mesas o etiquetas encimadas | Ninguno, en 3 planos × 4 giros × 4 pantallas (1280, 820, 375 y 360 px) |
| Pedidos a internet | Ninguno |
| Dibujos en 2 s sin tocar nada | 0 |
| Preparar un dibujo, con el procesador 6 veces más lento | 20 a 31 ms (sin contar la tarjeta gráfica) |
| Abrir con el procesador 6 veces más lento | Plano 2D a los 0,9 s; 3D a los 1,5 s |
| Sin tarjeta gráfica, o con WebGL apagado | Queda el plano 2D con el aviso |

### Lo que falta saber

- **No se ha probado en un celular Android de gama media ni en el PC de caja.** Frenar el procesador no imita una tarjeta gráfica lenta. Hay que hacerlo antes de llevarlo a producción.
- **En un celular, un salón ancho no cabe entero:** se ve algo más de la mitad y se desliza. El salón de hoy (5 × 5) queda casi completo.
- **En pantallas pequeñas suelen caber solo el número y el ícono,** como hoy; el resto está en la lista o al acercar.
- **El hub entrega los archivos sin comprimir:** son 598 KB por la red del local la primera vez.

## Si se elige el 3D

1. Escribir el ADR (el 025, si sigue libre) y unir `main`, que trae el estado «Sin productos».
2. Llevar la escena a `src/floor` y usarla en el Salón y en el panel, con «3D», «Plano» y «Lista».
3. Dejar el editor en 2D, que es más preciso para mover y medir, con un botón para ver el resultado en 3D.
4. Dibujar en el editor el plano real de La Spritzzería, con sus medidas.
5. Probar en un Android de gama media y en el PC de caja.
