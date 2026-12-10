import * as THREE from 'three/webgpu'
import { fbm3, vnoise3, mulberry32 } from '../lib/noiseCpu.js'

// Corredor de entrada: un túnel que serpentea desde fuera hasta la pared +z de la cueva y desemboca en lo alto de
// la rampa natural del suelo. Aquí sólo hay matemática (sin dependencias de layout.js, que también lo usa para
// abrir el hueco en la pared): el eje, la superficie del túnel y dónde brotan los cristales pequeños.
//   s = metros a lo largo del eje, 0 en el fondo ciego, LENGTH en la boca que da a la cueva
const AXIS = new THREE.CatmullRomCurve3([
  [-1.4, 2.72, 28.0], [-0.7, 2.66, 25.2], [1.0, 2.6, 22.4], [2.4, 2.54, 19.4], [2.2, 2.46, 16.4], [0.5, 2.38, 13.4], [-0.6, 2.32, 10.6], [-0.5, 2.3, 8.3],
].map(([x, y, z]) => new THREE.Vector3(x, y, z)), false, 'centripetal')
export const LENGTH = AXIS.getLength()
export const RX = 1.3, RY = 1.4, FLOOR_DROP = 1.15 // semiejes de la sección y altura del eje sobre el suelo
const UP = new THREE.Vector3(0, 1, 0)

export function axisAt(s, out = new THREE.Vector3()) { return AXIS.getPointAt(Math.min(1, Math.max(0, s / LENGTH)), out) }
export function tangentAt(s, out = new THREE.Vector3()) { return AXIS.getTangentAt(Math.min(1, Math.max(0, s / LENGTH)), out) }

const _c = new THREE.Vector3(), _t = new THREE.Vector3(), _side = new THREE.Vector3()
// punto de la superficie del túnel; theta = 0 pared derecha, PI/2 techo, -PI/2 suelo
export function tubePoint(s, theta, out = new THREE.Vector3()) {
  axisAt(s, _c); tangentAt(s, _t)
  _side.crossVectors(UP, _t).normalize()
  const cx = Math.cos(theta), sy = Math.sin(theta)
  const px = _c.x + _side.x * cx * RX, py = _c.y + sy * RY, pz = _c.z + _side.z * cx * RX
  let r = 1 + 0.22 * fbm3(px * 0.55, py * 0.55, pz * 0.55, 4) + 0.09 * vnoise3(px * 1.9, py * 1.9, pz * 1.9) + 0.03 * vnoise3(px * 6, py * 6, pz * 6)
  r *= 0.12 + 0.88 * Math.min(1, s / 1.8) ** 0.7 // el fondo se cierra
  const m = Math.max(0, (s - (LENGTH - 3)) / 3)
  r *= 1 + 0.45 * m // la boca se abre hacia la pared de la cueva
  out.set(_c.x + _side.x * cx * RX * r, _c.y + sy * RY * r, _c.z + _side.z * cx * RX * r)
  const fy = _c.y - FLOOR_DROP + 0.05 * vnoise3(out.x * 1.3, 0.5, out.z * 1.3) + 0.015 * vnoise3(out.x * 5, 0.5, out.z * 5)
  if (out.y < fy) out.y = fy // suelo aplanado
  return out
}
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _p = new THREE.Vector3()
// normal de la superficie hacia el interior del túnel
export function tubeNormal(s, theta, out = new THREE.Vector3()) {
  tubePoint(s, theta, _p)
  tubePoint(s + 0.04, theta, _a).sub(_p); tubePoint(s, theta + 0.03, _b).sub(_p)
  out.crossVectors(_a, _b).normalize()
  if (out.dot(_a.copy(axisAt(s, _c)).sub(_p)) < 0) out.negate()
  return out
}

// distancia normalizada al eje (≈1 en la superficie): para abrir el hueco en la pared de la cueva
const SAMPLES = Array.from({ length: Math.ceil(LENGTH / 0.2) + 1 }, (_, i) => axisAt(i * 0.2))
export function corridorNorm(x, y, z) {
  let best = 1e9
  for (const c of SAMPLES) {
    const d = Math.hypot(Math.hypot(x - c.x, z - c.z) / RX, (y - c.y) / RY)
    if (d < best) best = d
  }
  return best
}

// metros de eje del punto más cercano del túnel
export function axisParam(x, y, z) {
  let best = 1e9, bi = 0
  for (let i = 0; i < SAMPLES.length; i++) { const c = SAMPLES[i], d = (x - c.x) ** 2 + (y - c.y) ** 2 + (z - c.z) ** 2; if (d < best) { best = d; bi = i } }
  return Math.min(LENGTH, bi * 0.2)
}

// --- cristales pequeños: brotan en grupos por paredes, techo y bordes del suelo
export const HERO = { s: LENGTH - 9.2, theta: 0.12 } // el grupo del plano macro, en la pared derecha a la altura de los ojos
export const CORRIDOR_CRYSTALS = (() => {
  const rng = mulberry32(4242), R = (a, b) => a + (b - a) * rng()
  const list = []
  const group = (s0, th0, n, size, spread, palette) => {
    const lean = new THREE.Vector3(R(-1, 1), R(-0.2, 1), R(-1, 1)).multiplyScalar(0.35)
    for (let k = 0; k < n; k++) {
      const s = s0 + R(-spread, spread), th = th0 + R(-spread, spread) / RX
      const origin = tubePoint(s, th), nrm = tubeNormal(s, th)
      const axis = nrm.clone().add(lean).add(new THREE.Vector3(R(-1, 1), R(-1, 1), R(-1, 1)).multiplyScalar(0.45)).normalize()
      const big = k === 0 ? 1.35 : R(0.45, 1)
      const H = size * big * R(0.8, 1.2)
      list.push({
        origin: origin.addScaledVector(nrm, -0.015), axis, H, radius: H * R(0.16, 0.24) + 0.008,
        palette: rng() < 0.7 ? palette : Math.floor(rng() * 9),
        glow: 1 - 0.65 * Math.min(1, Math.max(0, (s - (LENGTH - 8)) / 6.5)), // hacia la cueva ya hay luz: brillan menos
      })
    }
  }
  group(HERO.s, HERO.theta, 9, 0.24, 0.2, 6)
  group(HERO.s + 0.55, HERO.theta + 0.35, 4, 0.13, 0.12, 2)
  group(HERO.s - 0.6, HERO.theta - 0.3, 4, 0.14, 0.12, 0)
  for (let g = 0; g < 17; g++) {
    const s0 = R(2.2, LENGTH - 1.6)
    let th0 = R(-0.75, Math.PI + 0.75) // todo menos el centro del suelo
    if (Math.abs(s0 - HERO.s) < 1.6 && Math.cos(th0) > 0.3) th0 = Math.PI - th0 // la pared del plano macro, despejada
    group(s0, th0, 2 + Math.floor(rng() * 4), R(0.1, 0.22), R(0.08, 0.2), Math.floor(rng() * 9))
  }
  return list
})()
