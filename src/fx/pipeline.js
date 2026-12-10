import * as THREE from 'three/webgpu'
import {
  pass, mrt, output, normalView, diffuseColor, velocity, add, vec4, vec3, float, packNormalToRGB, unpackRGBToNormal, sample,
  uniform, screenUV, length, smoothstep, time, fract, sin, dot, vec2, mix,
} from 'three/tsl'
import { ssgi } from 'three/addons/tsl/display/SSGINode.js'
import { traa } from 'three/addons/tsl/display/TRAANode.js'
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { quality, flag } from '../quality.js'
import { passes, overlayLayers, fxLayers } from './overlay.js'

// scenePass (MRT) → SSGI (AO + GI en espacio de pantalla, como webgpu_postprocessing_ssgi_ballpool)
//   → + fuego volumétrico → TRAA → profundidad de campo → bloom → viñeta/grano → tonemapping
export function createPipeline({ renderer, scene, camera, fireNode, fogNode }) {
  const pipeline = new THREE.RenderPipeline(renderer)

  const scenePass = passes.scene
  const color = scenePass.getTextureNode('output')
  const diffuse = scenePass.getTextureNode('diffuseColor')
  const depth = scenePass.getTextureNode('depth')
  const normalTex = scenePass.getTextureNode('normal')
  const vel = scenePass.getTextureNode('velocity')
  scenePass.getTexture('diffuseColor').type = THREE.UnsignedByteType
  scenePass.getTexture('normal').type = THREE.UnsignedByteType
  const sceneNormal = sample((uv) => unpackRGBToNormal(normalTex.sample(uv)))

  let composite = color, gi = null
  if (quality.ssgi && !flag('nossgi')) {
    gi = ssgi(color, depth, sceneNormal, camera)
    gi.sliceCount.value = quality.ssgiSlices
    gi.stepCount.value = quality.ssgiSteps
    gi.radius.value = 6
    gi.giIntensity.value = 14
    gi.aoIntensity.value = 1.6
    gi.thickness.value = 0.6
    composite = vec4(add(color.rgb.mul(gi.getAONode()), diffuse.rgb.mul(gi.getGINode().rgb)), color.a)
  }

  // efectos aditivos (haz, cáusticas): pase propio, sólo su capa
  const overlayPass = pass(scene, camera, { depthBuffer: false })
  overlayPass.setLayers(overlayLayers())
  composite = vec4(composite.rgb.add(overlayPass.rgb), composite.a)

  // niebla de suelo: rgb = luz dispersada, a = transmitancia
  if (fogNode) composite = vec4(composite.rgb.mul(fogNode.a).add(fogNode.rgb), composite.a)

  const fire = fireNode ? fireNode(depth) : null
  if (fire) composite = vec4(composite.rgb.add(fire.rgb), composite.a)

  let img = flag('notraa') ? composite : traa(composite, depth, vel, camera)

  // profundidad de campo: el foco lo mueve la cámara (siempre el cluster, con cambios de foco puntuales)
  const focus = uniform(6), focalLength = uniform(2.2), bokeh = uniform(2.4)
  if (!flag('nodof')) img = dof(img, scenePass.getViewZNode(), focus, focalLength, bokeh)

  let out = img.rgb
  // hada y polvo: tras TRAA y DOF, con una cámara gemela sin el jitter del TRAA (si no, temblaría medio píxel)
  const fxCamera = camera.clone()
  const fxPass = pass(scene, fxCamera, { depthBuffer: false })
  fxPass.setLayers(fxLayers())
  out = out.add(fxPass.rgb)
  const syncFx = () => {
    fxCamera.position.copy(camera.position); fxCamera.quaternion.copy(camera.quaternion)
    fxCamera.fov = camera.fov; fxCamera.aspect = camera.aspect; fxCamera.near = camera.near; fxCamera.far = camera.far
    fxCamera.updateProjectionMatrix(); fxCamera.updateMatrixWorld()
  }
  const bloomPass = bloom(img, 0.42, 0.55, 0.92)
  if (!flag('nobloom')) out = out.add(bloomPass.rgb)
  if (fire && !flag('nobloom')) out = out.add(bloom(fire, 0.55, 0.35, 0.02).rgb) // el fuego florece aparte

  // viñeta y grano de película muy sutil
  const d = length(screenUV.sub(0.5))
  out = out.mul(mix(float(1), float(0.42), smoothstep(0.3, 0.85, d)))
  const grain = fract(sin(dot(screenUV.add(fract(time)), vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5)
  out = out.add(out.add(0.004).mul(grain).mul(0.09))

  pipeline.outputNode = vec4(out, 1)
  return { pipeline, scenePass, focus, focalLength, bokeh, gi, render: () => { syncFx(); pipeline.render() } }
}
