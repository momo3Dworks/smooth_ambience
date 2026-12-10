import * as THREE from 'three/webgpu'
import {
  pass, mrt, output, normalView, diffuseColor, velocity, add, vec4, vec3, float, packNormalToRGB, unpackRGBToNormal, sample,
  uniform, screenUV, length, smoothstep, time, fract, sin, dot, vec2, mix,
} from 'three/tsl'
import { ssgi } from 'three/addons/tsl/display/SSGINode.js'
import { traa } from 'three/addons/tsl/display/TRAANode.js'
import { temporalReproject } from 'three/addons/tsl/display/TemporalReprojectNode.js'
import { recurrentDenoise } from 'three/addons/tsl/display/RecurrentDenoiseNode.js'
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { fsr1 } from 'three/addons/tsl/display/FSR1Node.js'
import { texture } from 'three/tsl'
import { quality, flag } from '../quality.js'
import { passes, overlayLayers, fxLayers, fxOcclude, fairyRT, FX_LAYER } from './overlay.js'

// scenePass (MRT) → SSGI (AO + GI en espacio de pantalla, como webgpu_postprocessing_ssgi_ballpool)
//   → + fuego volumétrico → TRAA → profundidad de campo → bloom → viñeta/grano → tonemapping
//   → FSR 1 (reescalado EASU + nitidez RCAS) hasta la resolución del canvas
// Todo lo anterior al FSR trabaja a la resolución INTERNA (la que mueve la resolución dinámica); el canvas está
// siempre a la resolución de salida. Los nodos de post-proceso toman su tamaño del "canvas" del renderer, así que
// durante el pipeline el renderer informa del tamaño interno y la salida va a una textura.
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

  let composite = color, gi = null, denoiser = null
  if (quality.ssgi && !flag('nossgi')) {
    gi = ssgi(color, depth, sceneNormal, camera)
    gi.sliceCount.value = quality.ssgiSlices
    gi.stepCount.value = quality.ssgiSteps
    gi.radius.value = 6
    gi.giIntensity.value = 14
    gi.aoIntensity.value = 1.6
    gi.thickness.value = 0.6
    // A media resolución: el SSGI era un tercio del frame. El denoiser trabaja a resolución completa guiado por
    // profundidad, normales y albedo, así que reconstruye los bordes; ?ssgifull lo deja a resolución completa.
    gi.resolutionScale = flag('ssgifull') ? 1 : 0.5
    // Denoiser del GI (esquema tipo ReBLUR de three): 1) reproyección temporal con vectores de movimiento y
    // recorte de varianza, que acumula hasta 32 frames; 2) desenfoque espacial recurrente guiado por profundidad,
    // normales y albedo (no cruza bordes ni cambios de material). La salida del paso 2 es la historia del paso 1,
    // así que cada frame parte de una imagen ya limpia. El AO sigue directo: su ruido lo resuelve el TRAA.
    let giColor = gi.getGINode()
    if (!flag('nodenoise')) {
      const reproj = temporalReproject(giColor, depth, normalTex, vel, camera, { mode: 'diffuse' })
      denoiser = recurrentDenoise(reproj, camera, { depth, normal: normalTex, diffuse, raw: giColor, mode: 'diffuse' })
      denoiser.alphaSource = 'none'
      reproj.setHistoryTexture(denoiser)
      giColor = denoiser
    }
    composite = vec4(add(color.rgb.mul(gi.getAONode()), diffuse.rgb.mul(giColor.rgb)), color.a)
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
  fxCamera.layers.set(FX_LAYER)
  const bufSize = new THREE.Vector2()
  // el hada sin oclusión, a media resolución, para la refracción de los cristales
  const renderFairyBehind = () => {
    renderer.getDrawingBufferSize(bufSize)
    const w = Math.max(4, bufSize.x >> 1), h = Math.max(4, bufSize.y >> 1)
    if (fairyRT.width !== w || fairyRT.height !== h) fairyRT.setSize(w, h)
    const rt = renderer.getRenderTarget()
    fxOcclude.value = 0
    renderer.setRenderTarget(fairyRT)
    renderer.render(scene, fxCamera)
    renderer.setRenderTarget(rt)
    fxOcclude.value = 1
  }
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

  // --- reescalado
  const mainTarget = renderer.getCanvasTarget()
  const lowRT = new THREE.RenderTarget(4, 4, { depthBuffer: false })
  const upscale = new THREE.RenderPipeline(renderer)
  upscale.outputColorTransform = false // lowRT ya está tonemapeado y en sRGB: FSR trabaja en espacio perceptual
  const lowTex = texture(lowRT.texture)
  upscale.outputNode = flag('nofsr') ? lowTex : fsr1(lowTex, 0.35)
  const outSize = new THREE.Vector2(), inner = new THREE.Vector2(4, 4)
  let scale = 1
  const fit = () => {
    mainTarget.getDrawingBufferSize(outSize)
    const w = Math.max(8, Math.round(outSize.x * scale)), h = Math.max(8, Math.round(outSize.y * scale))
    if (w === inner.x && h === inner.y) return
    inner.set(w, h)
    lowRT.setSize(w, h)
  }
  const innerSize = (target) => target.copy(inner)
  function render() {
    fit()
    renderer.getDrawingBufferSize = innerSize // los nodos de post-proceso se dimensionan con esto
    renderer.setOutputRenderTarget(lowRT)
    syncFx(); renderFairyBehind(); pipeline.render()
    renderer.setOutputRenderTarget(null)
    delete renderer.getDrawingBufferSize
    upscale.render()
  }
  // escala interna respecto a la salida (1 = nativa)
  const setScale = (s) => { scale = Math.min(1, Math.max(0.2, s)) }
  return { pipeline, scenePass, focus, focalLength, bokeh, gi, denoiser, render, setScale, inner }
}
