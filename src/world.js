import * as THREE from 'three/webgpu'
import { createCave } from './scene/cave.js'
import { createLights, SKY_POS } from './scene/lights.js'
import { createMound, createCrystals } from './scene/crystals.js'
import { createPuddles } from './scene/puddles.js'
import { createDrips } from './scene/drips.js'
import { createFairy } from './scene/fairy.js'
import { createCampfire } from './scene/campfire.js'
import { createCaustics } from './fx/caustics.js'
import { createGI } from './fx/gi.js'
import { createFog } from './fx/fog.js'
import { createPipeline } from './fx/pipeline.js'
import { createScenePass } from './fx/overlay.js'
import { createCameraRig } from './cameraRig.js'
import { audio } from './audio.js'
import { crystalUniforms } from './materials/crystal.js'
import { params, flag, quality, qualityName, phased, tierOf } from './quality.js'

export function createWorld({ renderer, scene, camera }) {
  createScenePass(scene, camera) // antes que los materiales: los efectos aditivos leen su profundidad
  const root = new THREE.Group()
  const cave = createCave()
  const lights = createLights()
  const mound = createMound()
  const campfire = createCampfire({ renderer })
  root.add(cave.group, lights.group, mound, campfire.group)
  scene.background = new THREE.Color(0x000000)

  const gi = createGI({ renderer, scene })
  const hidden = [] // lo que no debe verse en las capturas de sondas/entorno
  let post = null, rig = null, fog = null, fairy = null, puddles = null, drips = null, caustics = null
  let t = 0, frames = 0, acc = 0
  const WARMUP = 100
  const fireGain = 0.35, size = new THREE.Vector2(), fireLight = new THREE.Vector3()
  let frameNo = 0, phase = null, skyDirty = false, shotKey = null
  const hud = document.getElementById('hud'), loader = document.getElementById('loader')
  const say = (s) => { loader.textContent = s }

  async function init() {
    const cam = params.get('cam')?.split(',').map(Number)
    if (cam) { camera.position.set(cam[0], cam[1], cam[2]); camera.lookAt(cam[3] ?? 0, cam[4] ?? 0.8, cam[5] ?? 0) }
    await cave.ready // modelo de la cueva y el corredor
    scene.updateMatrixWorld(true)
    lights.update(0)
    lights.fire.intensity = 40

    // 1. rejilla de sondas: luz directa + rebotes (con el sustituto emisivo del fuego visible)
    campfire.proxy.visible = true
    if (!flag('nogi')) await gi.bakeGrid(2, (p) => say(`horneando luz global ${(p * 100).toFixed(0)}%`))
    // 2. entorno de la cueva (PMREM) + columna de irradiancia
    say('capturando el entorno…')
    const pmrem = await gi.initEnvironment()
    campfire.proxy.visible = false
    scene.environment = pmrem.texture
    scene.environmentIntensity = 1
    gi.column.intensity = 0.35
    renderer.contextNode = gi.column.irradianceContext

    // 3. lo que depende del entorno
    const crystals = createCrystals({ envTexture: pmrem.texture, column: gi.column })
    puddles = createPuddles({ renderer })
    drips = createDrips({ onImpact: (pi, x, z, strength, radius) => {
      puddles.addDrop(pi, x, z, strength, radius)
      if (strength < -0.3) audio.drip(x, z) // sólo la gota principal suena
    } })
    root.add(crystals, puddles.group, drips.mesh)
    hidden.push(crystals, puddles.group, drips.mesh)
    if (!flag('nofairy')) {
      fairy = createFairy({ onTouch: (p) => audio.chime(p.x, p.y, p.z) })
      root.add(fairy.group)
      hidden.push(fairy.group)
    }

    if (!flag('nocaustics')) {
      caustics = createCaustics({ renderer, lights: [
        // cielo: 9 muestras espectrales y dispersión exagerada → la luz blanca se abre en colores sobre el suelo
        { lightPos: SKY_POS, color: new THREE.Color(0xc4d8ff), gain: 1.6, maxE: 45, res: quality.causticRes, count: 16, bands: 9, dispersionScale: 3.2 },
        { lightPos: fireLight, color: new THREE.Color(0xff7b2e), gain: fireGain, maxE: 30, res: Math.round(quality.causticRes * 0.6), count: 12 },
        ...(fairy ? [{ lightPos: crystalUniforms.fairyPos, color: crystalUniforms.fairyColor, gain: 5, maxE: 22, res: 48, count: 16, point: true, dispersionScale: 2 }] : []),
      ] })
      root.add(caustics.decal)
    }

    say('encendiendo la fogata…')
    await campfire.fire.initialize()
    campfire.fire.keyLightPosition = SKY_POS
    if (!flag('nofog')) fog = createFog({ renderer, camera })
    post = createPipeline({
      renderer, scene, camera, fogNode: fog?.node,
      fireNode: flag('nofire') ? null : (depth) => campfire.fire.getRenderPass(scene, camera, depth),
    })
    if (!flag('nofire')) campfire.applyLook()
    post.setScale(renderScale)
    rig = createCameraRig({ camera, post, domElement: renderer.domElement })
    rig.update(0)

    window.__ready = true
    window.__world = { root, gi, post, campfire, lights, crystalUniforms, puddles, fog, fairy, get caustics() { return caustics } }
    window.__cam = camera.position; window.__camera = camera
    window.addEventListener('keydown', (e) => { if (e.key === 'p') gi.toggleHelpers() })
  }

  function frame(dt) {
    // Los primeros frames compilan shaders y hacen los últimos horneados (sombras, cáusticas): se dibujan con la
    // pantalla de carga aún puesta y el reloj parado, para que la intro empiece ya fluida.
    if (frameNo < WARMUP) dt = 0
    else if (frameNo === WARMUP) loader.classList.add('done')
    t += dt
    window.__t = t
    lights.update(t)
    rig.update(t)
    camera.updateMatrixWorld()
    audio.update(camera, t)
    // fase de calidad: medium durante la intro del corredor, high al cortar a la cueva
    const ph = phased ? (rig.state.intro ? 'medium' : 'high') : qualityName
    if (ph !== phase) {
      phase = ph
      const tier = tierOf(ph)
      if (post.gi && tier.ssgi) { post.gi.sliceCount.value = tier.ssgiSlices; post.gi.stepCount.value = tier.ssgiSteps }
      api.onPhase?.(tier)
    }
    // plano en curso (para la resolución dinámica, que aprende por plano)
    const sk = rig.state.free ? 'free' : (rig.state.intro ? 'i' : 's') + rig.state.shot
    if (sk !== shotKey) { shotKey = sk; api.onShot?.(sk) }
    drips.update(dt, t)
    puddles.update(dt)
    campfire.fire.update?.(dt)
    fog?.update(dt, t, lights.state.flicker)
    crystalUniforms.time.value = t
    fairy?.update(dt, t, camera)
    if (caustics) {
      caustics.sets[1].strength.value = fireGain * lights.state.flicker
      // la llama se mueve: su luz se vuelve a trazar cada 6 frames desde donde está ahora (el vaivén, exagerado ×3)
      fireLight.copy(lights.fire.position).sub(lights.fireBase).multiplyScalar(3).add(lights.fireBase)
      // un cristal cambia de color tras el toque del hada: el cielo se vuelve a trazar, una muestra espectral por frame
      if (fairy && t - fairy.lastTouch < 1.6) skyDirty = true
      if (frameNo < 4 || frameNo === 60) caustics.bake()
      else {
        if (skyDirty && frameNo % 3 !== 0 && caustics.bakeStep(0) && t - fairy.lastTouch >= 1.6) skyDirty = false
        if (frameNo % 6 === 2) caustics.bake(1)
        else if (fairy && frameNo % 6 === 5) caustics.bake(2)
      }
    }
    lights.updateShadows(frameNo)
    frameNo++
    crystalUniforms.fireColor.value.set(0xff7b2e).multiplyScalar(5 * lights.state.flicker)

    // capturas del entorno: sin cristales ni agua, con el sustituto emisivo del fuego
    // (las tareas periódicas van en frames distintos: sombra del fuego en 0, entorno en 1, cáusticas en 2, de cada 3)
    if (frameNo % 3 === 2 && !flag('noenv')) { // frameNo ya se incrementó: es el frame siguiente al de la sombra
      for (const o of hidden) o.visible = false
      campfire.proxy.visible = true
      gi.update()
      campfire.proxy.visible = false
      for (const o of hidden) o.visible = true
    }

    post.render()
    if (frameNo <= WARMUP) return
    frames++; acc += dt
    if (acc > 1) {
      window.__fps = frames / acc
      const px = renderer.getDrawingBufferSize(size)
      hud.textContent = `${window.__fps.toFixed(0)} fps · ${phase} · ${post.inner.x}×${post.inner.y} → ${px.x}×${px.y}`
      api.onFps?.(window.__fps)
      frames = 0; acc = 0
    }
  }
  let renderScale = 1
  const api = { root, init, frame, onFps: null, onPhase: null, onShot: null, dispose() {},
    // resolución interna / resolución de salida (el FSR reescala la diferencia)
    setRenderScale(s) { renderScale = s; post?.setScale(s) } }
  return api
}
