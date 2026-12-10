import * as THREE from 'three/webgpu'
import { pass, positionView, smoothstep, float, uniform, mix, screenUV, perspectiveDepthToViewZ, cameraNear, cameraFar, mrt, output, normalView, diffuseColor, velocity, packNormalToRGB } from 'three/tsl'
import { flag } from '../quality.js'

// Los efectos aditivos (haz de luz, cáusticas, polvo) se dibujan en un pase aparte, sin MRT, para no ensuciar
// los buffers de normales/velocidad que leen SSGI y TRAA. Como ese pase no comparte depth buffer con la escena,
// cada material se ocluye a mano contra la profundidad del pase principal.
export const OVERLAY_LAYER = 2
// Lo que se mueve rápido y es fino (el hada y su polvo) va en otra capa, compuesta DESPUÉS del TRAA y de la
// profundidad de campo: esos dos filtros sólo conocen la profundidad/velocidad de la escena sólida, así que
// emborronaban el hada según lo que tuviera detrás (nítida sobre un cristal, desenfocada sobre la pared).
export const FX_LAYER = 3
export const passes = { scene: null, viewZ: null, meshViewZ: null, diffuse: null, meshDiffuse: null }

export function createScenePass(scene, camera) {
  passes.scene = pass(scene, camera)
  passes.scene.setMRT(mrt({ output, diffuseColor, normal: packNormalToRGB(normalView), velocity }))
  passes.viewZ = passes.scene.getViewZNode()
  passes.diffuse = passes.scene.getTextureNode('diffuseColor') // albedo: negro en cristales y agua
  // OJO: dentro del material de una malla, una textura de pase sin uv explícito se muestrea con las UV de la
  // malla, no con las de pantalla. Todo lo que compare contra la escena desde una malla debe usar estos nodos.
  passes.meshViewZ = perspectiveDepthToViewZ(passes.scene.getTextureNode('depth').sample(screenUV), cameraNear, cameraFar)
  passes.meshDiffuse = passes.diffuse.sample(screenUV)
  return passes.scene
}
// 1 si el fragmento está delante de la escena; `soft` metros de transición (partículas suaves)
export const depthFade = (soft = 0.02, bias = 0.03) => flag('nofade') ? float(1) : smoothstep(-bias, soft - bias * 0.5, positionView.z.sub(passes.meshViewZ))

// El hada se dibuja dos veces por frame. (1) Sin oclusión en fairyRT: los cristales muestrean esa textura con sus
// rayos refractados, así el hada se ve distorsionada A TRAVÉS de un cristal cuando pasa por detrás. (2) Con
// oclusión en el pase FX: la imagen directa, nítida, cuando está delante. fxOcclude elige el modo.
export const fxOcclude = uniform(1)
export const fairyRT = new THREE.RenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false })

// oclusión estricta: 0 detrás de la escena, 1 a partir de "soft" metros por delante (sin tolerancia por detrás)
export const inFront = (soft = 0.03) => mix(float(1), smoothstep(0, soft, positionView.z.sub(passes.meshViewZ)), fxOcclude)

export function fxLayers() {
  const l = new THREE.Layers()
  l.set(FX_LAYER)
  return l
}
export function overlayLayers() {
  const l = new THREE.Layers()
  l.set(OVERLAY_LAYER)
  return l
}
