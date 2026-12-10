# Amazing Cave Crystals

Cueva procedural con un cluster de cristales de cuarzo, en React Three Fiber sobre `WebGPURenderer` (three r187, TSL).
No usa ningún asset: geometría, texturas de ruido y shaders se generan al arrancar.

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
