# Amazing Cave Crystals

Cueva procedural con un cluster de cristales de cuarzo, en React Three Fiber sobre `WebGPURenderer` (three r187, TSL).
No usa ningún asset: geometría, texturas de ruido y shaders se generan al arrancar.

**Demo en vivo (Vercel):** https://smoothambience.vercel.app/ — requiere Chrome o Edge con WebGPU.

```sh
npm install
npm run dev      # http://localhost:5173  (Chrome/Edge con WebGPU)
```

## Qué hay

| Pedido | Dónde | Cómo |
| --- | --- | --- |
| R3F + WebGPU | [src/App.jsx](src/App.jsx), [src/Experience.jsx](src/Experience.jsx) | `Canvas` con `gl` asíncrono (`WebGPURenderer`); el `RenderPipeline` toma el render con `useFrame(…, 1)` |
| Cueva, estalactitas | [src/scene/layout.js](src/scene/layout.js) | Superficie radial con fbm/ridged en CPU, suelo con charcos tallados, pozo de luz en el techo |
| Agua por los muros | [src/materials/rock.js](src/materials/rock.js) | Triplanar + canales verticales con normales animadas en dos capas y roughness propia |
| Cristales | [src/materials/crystal.js](src/materials/crystal.js), [src/scene/crystalData.js](src/scene/crystalData.js) | Trazado de rayos interno analítico (13 planos por cristal): transmisión, distorsión, aberración cromática, fracturas con irisación, velos, estrías |
| Cáusticas | [src/fx/caustics.js](src/fx/caustics.js) | Photon mesh adaptado de `Caustics.jsx`: los rayos de las luces reales se refractan por cada cristal y se acumulan en una textura cenital |
| Charcos y ondas | [src/scene/puddles.js](src/scene/puddles.js), [src/scene/drips.js](src/scene/drips.js) | Ecuación de onda 2D en GPU (ping-pong): los anillos de varias gotas interfieren de verdad |
| Fogata | [src/scene/campfire.js](src/scene/campfire.js) | `threejs-easyfire` (fluido euleriano en compute + raymarching) |
| GI | [src/fx/gi.js](src/fx/gi.js), [src/fx/pipeline.js](src/fx/pipeline.js) | `LightProbeGrid` horneada con rebotes + PMREM vivo por slices + columna de irradiancia + SSGI |
| Cámara | [src/cameraRig.js](src/cameraRig.js) | 8 planos: órbitas lentas, cortes, cambios de foco, pulso de cámara en mano |

### Iluminación global (tres capas + SSGI)

1. **`LightProbeGrid`** (three, la versión WebGPU de `webgl_lightprobes`): rejilla 10×5×9 de sondas SH L2 horneada al
   cargar, repartida en frames, con 2 rebotes. Da la difusa indirecta que cambia con la posición.
2. **`SlicedPMREMGenerator`** (three-advanced-techniques / environment-lighting): el PMREM de la propia cueva,
   regenerado una cara por frame. Es el especular de la roca mojada y los charcos, y lo que refractan los cristales.
3. **`IrradianceProbeColumn`**: tres sondas SH en el eje del cluster, vivas (siguen el parpadeo del fuego). Sustituyen
   la difusa del entorno (`renderer.contextNode`) e iluminan los velos interiores de los cristales.
4. **SSGI + TRAA** en el post-proceso, como `webgpu_postprocessing_ssgi_ballpool`.

Tecla **`p`**: muestra las sondas (rejilla y columna).

### Cristales y el análisis de webgi-jewelry

El diamante de esa página usa el `DiamondPlugin` de WebGi: captura las normales de la gema en un cubemap y, en el
fragment shader, hace rebotar el rayo dentro (`rayBounces: 5`, `refractiveIndex: 2.4`, `dispersion: 0.012`) contra una
esfera aplastada, con reflexión interna total, un IOR por canal y absorción. Aquí se usa la misma idea, pero como un
cristal de cuarzo es un poliedro convexo, la intersección es exacta y analítica (prisma hexagonal de caras desiguales
+ terminación de 6 caras), sin cubemap de normales. La misma lista de planos construye la malla, traza el interior y
traza las cáusticas.

## Rendimiento

Medido en esta máquina (GPU Nvidia Turing, Chrome headless):

- **Cáusticas**: eran lo más caro al trazarse cada frame. Luces y cristales son estáticos, así que se trazan una vez
  y el decal sólo las modula (el parpadeo del fuego es una ganancia). Coste por frame: un quad.
- **Sombras**: la del haz del cielo es estática (se dibuja al arrancar); la del fuego, un frame de cada dos.
- **Fuego** (punto dulce): rejilla de render 48×72×48, física 30×45×30, 16 pasos de raymarching, advección
  semi-lagrangiana, pase al 75 % con blur. Subir resolución apenas se nota tras el bloom y el DOF.
- **Resolución de render**: el coste restante es casi todo por píxel, así que cada nivel tiene un presupuesto de
  megapíxeles y se calibra solo durante los primeros segundos según los fps reales, luego se bloquea.
  En `medium` a 1920×1080 se asienta en ~1333×750 a 60+ fps.

Parámetros de URL:

- `?q=low|medium|high|ultra` nivel de calidad (por defecto `medium`); `?dpr=0.8` fija la escala de render
- `?shot=N` bloquea un plano de cámara; `?cam=x,y,z,tx,ty,tz` cámara fija
- `?nossgi ?nodof ?notraa ?nobloom ?nofire ?nocaustics ?nogi ?noenv` apagan efectos (para medir)
- Fuego: `?fireRes=1.5 ?fireSteps=24 ?adv=mac` (MacCormack) y `?dens ?cool ?buoy ?turb ?tmax…` para el aspecto

`tools/` tiene el arnés de pruebas (Chrome headless con WebGPU, necesita el dev server): `shot.mjs` (captura + fps),
`batch.mjs` (hoja de contactos de variantes), `shots.mjs` (todos los planos).

## Referencias

- GLSL de referencia para TSL: `.claude/skills/shader-art-coding` ([gokayfem/shader-skills](https://github.com/gokayfem/shader-skills))
- [three-advanced-techniques / environment-lighting](https://github.com/marcofugaro/three-advanced-techniques/tree/main/rendering/environment-lighting)
- [LightProbeGrid](https://threejs.org/docs/#LightProbeGrid), ejemplos `webgpu_postprocessing_ssgi_ballpool` y `webgl_lightprobes`
- [threejs-easyfire](https://github.com/bandinopla/threejs-easyfire)

## Limitaciones conocidas

- La cueva es una superficie radial vista desde su centro: muy cerca de las paredes el suelo forma losas facetadas.
  Las cámaras no pasan por ahí.
- Los charcos reflejan el PMREM (capturado sin cristales), no hay SSR: se ve el fuego reflejado, no los cristales.
- Las cáusticas sólo caen sobre el suelo plano alrededor del cluster, no sobre paredes ni sobre el montículo.
- En cada corte de cámara el TRAA tarda unos frames en converger (se ve como un fundido muy corto).

## Interfaz, cámara libre, sonido, niebla y hada

- **UI** ([src/ui/](src/ui/)): firma arriba a la izquierda (los enlaces aparecen al pasar el ratón por el nombre) y, abajo a la derecha, los botones de sonido y de cámara libre.
- **Cámara libre** ([src/cameraRig.js](src/cameraRig.js)): `OrbitControls` alrededor del cluster, sin paneo. Zoom entre 1.7 y 5.8 m, altura máxima 3.7 m (las estalactitas más bajas llegan a 4.1 m; mirando desde arriba el zoom se acorta solo), nunca por debajo del suelo ni dentro de la fogata.
- **Sonido** ([src/audio.js](src/audio.js)): Web Audio, arranca con el botón. Cueva de fondo, fogata con audio de proximidad (volumen, paneo y pasa-bajos por distancia), `crystals1/2` cruzándose en vaivén estéreo cerca del cluster, gotas y campanita del hada sintetizadas, reverb de cueva generada.
- **Niebla de suelo** ([src/fx/fog.js](src/fx/fog.js)): raymarching a media resolución en el post. Sólo en bancos (máscara que evita charcos, fogata y cluster); el cursor abre un hueco que se rellena en unos segundos. `?nofog` la quita.
- **Hada** ([src/scene/fairy.js](src/scene/fairy.js)): ronda los cristales, los toca (pulso mágico que recorre el cristal y le cambia el tinte, en [src/materials/crystal.js](src/materials/crystal.js)) y se escapa a la fogata. `?nofairy` la quita.

## Corredor de entrada e intro

- **Corredor** ([src/scene/corridorPath.js](src/scene/corridorPath.js), [src/scene/corridor.js](src/scene/corridor.js)): túnel de ~21 m que serpentea hasta la pared +z de la cueva y desemboca en lo alto de la rampa del suelo. La pared de la cueva se abre donde la corta el túnel. Usa la misma roca mojada, con los canales de agua repartidos a lo largo del eje.
- **Cristales pequeños**: ~80 cristales en grupos por paredes y techo; son los mismos poliedros y el mismo material que los del cluster (se añaden detrás en `CRYSTALS`, a partir de `CLUSTER_COUNT`). Como el corredor está a oscuras tienen un resplandor propio, que además se hornea por vértice en la roca de alrededor.
- **Intro** ([src/cameraRig.js](src/cameraRig.js), `INTRO`): sólo al cargar la página. Un único plano: caminata por el corredor y salida por la boca bajando la rampa hacia el cluster. Después empieza el bucle normal. `?nointro` la salta.
- **Unión corredor/cueva**: la cueva y el corredor se cargan de un modelo retocado a mano en Blender (src/models/cave_corridor.glb, sólo posiciones y normales), con la unión modelada. Los atributos del corredor (oscuridad, resplandor de los cristales, agua) se recalculan sobre esa malla al cargar. Para volver a editarlo: tools/export-glb.mjs exporta la geometría, se retoca sin mover ni renombrar los objetos cave y corridor, y se sustituye el archivo. Con ?procedural se usa la geometría generada por código, que recorta el hueco por fragmento con un campo continuo (cCut).
- **Calidad por fases**: sin `?q`, el corredor va en medium y al cortar a la cueva sube a high (presupuesto de resolución y cortes del SSGI; el resto se compila una vez en high). Con `?q=` queda fija.
- **Denoiser del GI** ([src/fx/pipeline.js](src/fx/pipeline.js)): `TemporalReprojectNode` + `RecurrentDenoiseNode` de three (esquema tipo ReBLUR) sobre la salida del SSGI, guiado por profundidad, normales y albedo. `?nodenoise` lo quita para comparar.

## Últimos cambios

- **Cristales**: bisel analítico en las aristas (recoge reflejos y destellos), fantasma de crecimiento interior, aristas del fondo visibles a través de las caras, el haz del cielo ilumina el interior sólo por donde pasa, los velos esmerilan el fondo refractado y el hada deja su propio destello. Parámetros en crystalUniforms (bevel, phantom).
- **Cáusticas espectrales y vivas**: la luz del cielo se traza con 9 longitudes de onda (cada una con su IOR), así el cristal la abre en arcoíris sobre el suelo. La del fuego se vuelve a trazar cada 6 frames desde la posición de la llama, el hada es una tercera luz, y el color sigue al pulso mágico (retrazado repartido: una longitud de onda por frame).
- **Haz cenital volumétrico**: integración por rayo dentro del cono con polvo en dos escalas y oclusión por profundidad, más motas de polvo en GPU que sólo se encienden al cruzar la luz (?nomotes las quita).
- **Modelo comprimido**: src/models/cave_corridor.glb va con Draco (6,6 MB → 0,45 MB); el decodificador está en public/draco. No tiene texturas, así que KTX2 no aplica. Para regenerarlo: blender -b --python tools/compress-glb.py -- exports/cave_corridor_custom.glb src/models/cave_corridor.glb
- **Planos de cámara**: el de las llamas y el rasante del charco se recolocaron (la cámara quedaba detrás de la pared).
- **Ritmo**: SSGI a media resolución (?ssgifull lo devuelve), tareas periódicas en frames distintos (sombra del fuego, entorno, cáusticas), pantalla de carga hasta terminar de compilar, y resolución dinámica continua que aprende por plano y cambia en los cortes (se guarda en localStorage, clave acc.dpr.v2).
- **Reescalado FSR 1**: la escena se dibuja a una resolución interna (la que mueve la resolución dinámica) y un pase final de three (FSR1Node: EASU + nitidez RCAS) la lleva a la resolución nativa del canvas, con tope de 4 MP. El HUD muestra interna → salida. ?nofsr deja el reescalado bilineal para comparar. El objetivo de ritmo es TARGET en src/Experience.jsx (50): entre 47 y 58 fps no se toca la resolución; por encima se sube, por debajo se baja.
- **Haz cenital**: el cono-guía se prolonga bajo el suelo y la integración arranca donde el rayo toca la escena, así no se ve su borde inferior desde ningún ángulo.
