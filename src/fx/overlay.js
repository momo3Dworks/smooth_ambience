import * as THREE from 'three/webgpu'
import { pass, positionView, smoothstep, float } from 'three/tsl'
import { flag } from '../quality.js'

// Los efectos aditivos (haz de luz, cáusticas, polvo) se dibujan en un pase aparte, sin MRT, para no ensuciar
// los buffers de normales/velocidad que leen SSGI y TRAA. Como ese pase no comparte depth buffer con la escena,
// cada material se ocluye a mano contra la profundidad del pase principal.
export const OVERLAY_LAYER = 2
export const passes = { scene: null, viewZ: null }

export function createScenePass(scene, camera) {
  passes.scene = pass(scene, camera)
  passes.viewZ = passes.scene.getViewZNode()
  return passes.scene
}
// 1 si el fragmento está delante de la escena; `soft` metros de transición (partículas suaves)
export const depthFade = (soft = 0.02, bias = 0.03) => flag('nofade') ? float(1) : smoothstep(-bias, soft - bias * 0.5, positionView.z.sub(passes.viewZ))

export function overlayLayers() {
  const l = new THREE.Layers()
  l.set(OVERLAY_LAYER)
  return l
}
