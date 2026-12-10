import * as THREE from 'three/webgpu'
import { CLUSTER_FOCUS, PUDDLES, FIRE_POS, DRIPPERS, WATER_LEVEL, floorY } from './scene/layout.js'
import { params } from './quality.js'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { ui } from './ui/store.js'
import { LENGTH, axisAt } from './scene/corridorPath.js'

// Cámara: órbita lenta alrededor del cluster con cortes a otros ángulos. El foco de la profundidad de campo es
// siempre el cluster, salvo en algunos planos que empiezan enfocando otra cosa (un charco, las llamas, una
// estalactita) y hacen un cambio de foco hacia los cristales. Encima va un pulso de cámara en mano muy leve.
const V = (x, y, z) => new THREE.Vector3(x, y, z)
const F = CLUSTER_FOCUS
const ease = (t) => t * t * (3 - 2 * t)
const orbit = (r, h, a0, da, look = F) => ({
  pos: (k, o) => o.set(Math.cos(a0 + da * k) * r, h, Math.sin(a0 + da * k) * r),
  look: (k, o) => o.copy(look),
})
const dolly = (a, b, la, lb = la) => ({
  pos: (k, o) => o.lerpVectors(a, b, ease(k)),
  look: (k, o) => o.lerpVectors(la, lb, ease(k)),
})
const p0 = PUDDLES[0], p2 = PUDDLES[2]
const fireDir = V(FIRE_POS.x, 0, FIRE_POS.z).normalize()

// focus: [desde, hasta, k de inicio del cambio, k de fin]; range = tramo nítido en metros (menor = más desenfoque)
export const SHOTS = [
  { dur: 17, fov: 34, range: 2.4, bokeh: 2.2, ...orbit(5.5, 2.0, 2.05, 0.45) },
  { dur: 10, fov: 27, range: 0.9, bokeh: 3.0, ...orbit(2.75, 0.8, 2.5, 0.26, V(0, 1.0, 0)) },
  // a ras de agua: empieza enfocando las ondas del charco y pasa a los cristales
  { dur: 12, fov: 30, range: 0.8, bokeh: 3.2,
    ...dolly(V(p0.x * 1.62, 0.16, p0.z * 1.62), V(p0.x * 1.55 + 0.35, 0.22, p0.z * 1.55 - 0.3), V(0, 0.75, 0)),
    focus: [V(p0.x * 1.05, WATER_LEVEL, p0.z * 1.05), F, 0.38, 0.62] },
  // macro: sube por el cristal grande
  { dur: 10, fov: 25, range: 0.8, bokeh: 3.0, ...dolly(V(2.0, 0.7, 1.7), V(1.75, 1.7, 2.0), V(0, 0.85, 0), V(0, 1.5, 0)),
    focus: [V(0.15, 1.2, 0.15), V(0.15, 1.2, 0.15), 0, 1] },
  // a través de las llamas
  { dur: 11, fov: 30, range: 1.3, bokeh: 3.0,
    ...dolly(V(FIRE_POS.x + fireDir.x * 1.5 + 0.25, 0.62, FIRE_POS.z + fireDir.z * 1.5 + 0.8), V(FIRE_POS.x + fireDir.x * 1.5 - 0.3, 0.7, FIRE_POS.z + fireDir.z * 1.5 - 0.7), V(0, 0.9, 0)),
    focus: [V(FIRE_POS.x, 0.5, FIRE_POS.z), F, 0.3, 0.55] },
  // picado: las cáusticas en el suelo
  { dur: 11, fov: 36, range: 2.0, bokeh: 2.0, ...dolly(V(-2.3, 4.3, 2.6), V(-1.5, 4.0, 3.2), V(0.15, 0.35, -0.1)) },
  // las ondas: rasante sobre el charco donde gotean tres estalactitas; sus anillos se cruzan con el fuego reflejado
  { dur: 13, fov: 30, range: 1.6, bokeh: 2.6,
    ...dolly(V(-5.5, 0.3, -1.9), V(-5.2, 0.36, -2.9), V(-1.6, 0.4, -0.9), V(-1.2, 0.6, -0.6)),
    focus: [V(p2.x + 0.4, WATER_LEVEL, p2.z + 0.7), F, 0.55, 0.82] },
  { dur: 15, fov: 32, range: 1.8, bokeh: 2.4, ...orbit(4.2, 1.9, 4.2, 0.4) },
]

// --- intro: sólo al cargar la página. Se entra andando por el corredor y se sale por la boca bajando la rampa
// hasta ver el cluster.
const lerp = (a, b, k) => a + (b - a) * k
const S0 = 2.8, K = 0.78 // hasta K se recorre el túnel; después, la rampa
const mouth = axisAt(LENGTH), arrive = V(-0.45, 1.72, 6.1)
export const INTRO = [
  { dur: 20, fov: 40, range: 3.2, bokeh: 1.8, walk: true,
    pos: (k, o) => k < K ? axisAt(lerp(S0, LENGTH, k / K), o) : o.lerpVectors(mouth, arrive, ease((k - K) / (1 - K)) * 0.5 + (k - K) / (1 - K) * 0.5),
    look: (k, o) => axisAt(Math.min(LENGTH, lerp(S0, LENGTH, Math.min(1, k / K)) + 3), o).lerp(F, ease(Math.min(1, Math.max(0, (k - 0.62) / 0.3)))),
    focus: [mouth, F, 0.35, 0.6] },
]

export function createCameraRig({ camera, post, domElement }) {
  const total = SHOTS.reduce((s, x) => s + x.dur, 0)
  const lock = params.has('shot') ? +params.get('shot') : -1
  const free = params.has('cam')
  // ?intro=N fija un plano de la intro (pruebas); ?nointro, ?shot y ?cam la saltan
  const lockIntro = params.has('intro') ? +params.get('intro') : -1
  const introDur = lock >= 0 || params.has('nointro') ? 0 : INTRO.reduce((s, x) => s + x.dur, 0)
  const pos = V(0, 0, 0), look = V(0, 0, 0), fp = V(0, 0, 0), tmp = V(0, 0, 0), fwd = V(0, 0, 0)
  const state = { shot: -1 }

  // --- cámara libre: órbita con el ratón alrededor del cluster. Los límites la mantienen dentro de la cueva:
  // distancia 1.7–5.8 m (las paredes están a ~8), sin bajar del suelo, techo de altura por debajo de las
  // estalactitas, y un radio de exclusión alrededor de la fogata.
  const controls = new OrbitControls(camera, domElement)
  controls.enabled = false
  controls.enablePan = false
  controls.enableDamping = true
  controls.dampingFactor = 0.06
  controls.rotateSpeed = 0.55
  controls.zoomSpeed = 0.7
  controls.minDistance = 1.7
  controls.maxDistance = 5.8
  controls.minPolarAngle = 0.3
  controls.maxPolarAngle = 1.66
  controls.target.copy(F)
  // las puntas de las estalactitas más bajas están a 4.1 m: por encima de 3.7 m la cámara no sube. Mirando
  // desde arriba el zoom se acorta solo; el radio pedido por el usuario se guarda aparte para recuperarlo al bajar.
  const MAX_Y = 3.7, FIRE_CLEAR = 1.25
  let wasFree = false, wantR = 4, appliedR = 4
  function constrain() {
    const p = camera.position
    const off = tmp.copy(p).sub(F)
    const r = off.length()
    wantR = Math.min(controls.maxDistance, Math.max(controls.minDistance, wantR * (r / appliedR))) // lo que haya cambiado la rueda
    appliedR = off.y > 0 ? Math.min(wantR, (MAX_Y - F.y) * r / off.y) : wantR
    p.copy(F).addScaledVector(off, appliedR / r)
    p.y = Math.max(p.y, floorY(p.x, p.z) + 0.25)
    const fx = p.x - FIRE_POS.x, fz = p.z - FIRE_POS.z, fd = Math.hypot(fx, fz)
    if (fd < FIRE_CLEAR && p.y < 2.4) { p.x = FIRE_POS.x + (fx / (fd || 1)) * FIRE_CLEAR; p.z = FIRE_POS.z + (fz / (fd || 1)) * FIRE_CLEAR }
  }
  function updateFree() {
    if (!wasFree) { // entra desde el plano actual: misma posición, llevada a los límites
      const off = tmp.copy(camera.position).sub(F)
      off.setLength(Math.min(controls.maxDistance, Math.max(controls.minDistance, off.length())))
      camera.position.copy(F).add(off)
      wantR = appliedR = off.length()
      if (camera.fov !== 34) { camera.fov = 34; camera.updateProjectionMatrix() }
    }
    controls.update()
    constrain()
    appliedR = camera.position.distanceTo(F)
    camera.lookAt(F)
    post.focus.value = camera.position.distanceTo(F)
    post.focalLength.value = 1.8
    post.bokeh.value = 2.4
  }

  function update(time) {
    if (free) { state.intro = false; state.free = true; post.focus.value = camera.position.distanceTo(F); return }
    const freeCam = ui.get().freeCam
    controls.enabled = freeCam
    if (freeCam) { state.intro = false; state.free = true; updateFree(); wasFree = true; return }
    wasFree = false; state.free = false
    let t, i = 0, list = SHOTS
    if (lockIntro >= 0) { list = INTRO; i = lockIntro % INTRO.length; t = time % INTRO[i].dur }
    else if (time < introDur) { list = INTRO; t = time; while (t >= INTRO[i].dur) { t -= INTRO[i].dur; i++ } }
    else if (lock >= 0) { i = lock % SHOTS.length; t = time % SHOTS[i].dur }
    else { t = (time - introDur) % total; while (t >= SHOTS[i].dur) { t -= SHOTS[i].dur; i++ } }
    const s = list[i], k = t / s.dur
    state.shot = i
    s.pos(k, pos); s.look(k, look)

    // cámara en mano: deriva lenta (respiración) + temblor fino, ambos muy pequeños
    const n = (f, ph) => Math.sin(time * f + ph) * 0.6 + Math.sin(time * f * 2.3 + ph * 1.7) * 0.3 + Math.sin(time * f * 5.1 + ph * 0.6) * 0.1
    pos.x += n(0.53, 1) * 0.012; pos.y += n(0.61, 2.4) * 0.01; pos.z += n(0.47, 4.1) * 0.012
    if (s.walk) { pos.y += Math.sin(time * 10.4) * 0.016 + 0.06; pos.x += Math.sin(time * 5.2) * 0.012 } // pasos
    camera.position.copy(pos)
    camera.lookAt(look)
    camera.rotateX(n(0.71, 0.3) * 0.0028 + n(6.3, 1.1) * 0.00035)
    camera.rotateY(n(0.63, 5.2) * 0.0032 + n(5.7, 2.2) * 0.00035)
    camera.rotateZ(n(0.37, 3.3) * 0.0022)
    if (camera.fov !== s.fov) { camera.fov = s.fov; camera.updateProjectionMatrix() }

    // foco: distancia a lo largo del eje de la cámara
    if (s.focus) fp.lerpVectors(s.focus[0], s.focus[1], ease(Math.min(1, Math.max(0, (k - s.focus[2]) / Math.max(1e-3, s.focus[3] - s.focus[2])))))
    else fp.copy(F)
    state.intro = list === INTRO
    camera.getWorldDirection(fwd)
    post.focus.value = Math.max(0.3, tmp.copy(fp).sub(camera.position).dot(fwd))
    post.focalLength.value = s.range
    post.bokeh.value = s.bokeh
  }
  return { update, state }
}
