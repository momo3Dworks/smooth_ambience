import * as THREE from 'three/webgpu'
import { mulberry32 } from '../lib/noiseCpu.js'
import { CORRIDOR_CRYSTALS } from './corridorPath.js'

// Cada cristal es un poliedro convexo analítico (hábito del cuarzo): prisma hexagonal de caras desiguales +
// terminación piramidal de 6 caras. 13 planos en espacio local (eje c = +Y). La misma lista de planos se usa
// para construir la malla (CPU), para el trazado interno del material y para las cáusticas.
export const BOTTOM = 0.15 // el prisma se hunde esto en la roca
export const SIDE = Array.from({ length: 6 }, (_, i) => [Math.cos((i * Math.PI) / 3), Math.sin((i * Math.PI) / 3)])
export const VEC4_PER_CRYSTAL = 5

const PALETTE = [
  [0.93, 0.96, 1.0], // cuarzo hialino
  [0.93, 0.96, 1.0],
  [0.66, 0.46, 0.96], // amatista
  [0.52, 0.36, 0.92],
  [1.0, 0.8, 0.42], // citrino
  [1.0, 0.66, 0.74], // cuarzo rosa
  [0.5, 0.88, 0.95], // aguamarina
  [0.42, 0.92, 0.72], // verde menta
  [0.78, 0.66, 0.56], // ahumado
]

export function planesOf(c) {
  const out = []
  for (let i = 0; i < 6; i++) {
    const [ca, sa] = SIDE[i]
    out.push({ n: new THREE.Vector3(ca, 0, sa), d: c.d[i] })
    out.push({ n: new THREE.Vector3(ca * c.cT, c.sT, sa * c.cT), d: c.cT * c.d[i] + c.sT * c.H })
  }
  out.push({ n: new THREE.Vector3(0, -1, 0), d: BOTTOM })
  return out
}

function clip(poly, n, d) {
  const out = []
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length]
    const da = n.dot(a) - d, db = n.dot(b) - d
    if (da <= 0) out.push(a)
    if (da * db < 0) out.push(a.clone().lerp(b, da / (da - db)))
  }
  return out
}

// caras del poliedro: cada plano se recorta contra todos los demás
function facesOf(planes) {
  const faces = []
  planes.forEach((p, i) => {
    const u = new THREE.Vector3().crossVectors(Math.abs(p.n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), p.n).normalize()
    const v = new THREE.Vector3().crossVectors(p.n, u)
    const c = p.n.clone().multiplyScalar(p.d), S = 40
    let poly = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([a, b]) => c.clone().addScaledVector(u, a * S).addScaledVector(v, b * S))
    planes.forEach((q, j) => { if (j !== i && poly.length) poly = clip(poly, q.n, q.d) })
    if (poly.length >= 3) faces.push({ n: p.n, poly })
  })
  return faces
}

function makeCrystals() {
  const rng = mulberry32(7331)
  const R = (a, b) => a + (b - a) * rng()
  const list = []
  const moundY = (r) => 0.3 * Math.max(0, 1 - (r / 1.1) ** 2)
  const add = (n, tilt, H, rad, rho, palette) => {
    for (let k = 0; k < n; k++) {
      const az = (k / n) * Math.PI * 2 + R(-0.5, 0.5), r = R(rho[0], rho[1])
      const tl = R(tilt[0], tilt[1])
      // inclinado hacia afuera del centro, con algo de desorden
      const axis = new THREE.Vector3(Math.sin(tl) * Math.cos(az + R(-0.4, 0.4)), Math.cos(tl), Math.sin(tl) * Math.sin(az + R(-0.4, 0.4))).normalize()
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis)
        .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), R(0, Math.PI)))
      const radius = R(rad[0], rad[1]), th = R(0.62, 0.84)
      const origin = new THREE.Vector3(Math.cos(az) * r, moundY(r) - 0.02, Math.sin(az) * r)
      const col = PALETTE[palette ?? Math.floor(rng() * PALETTE.length)]
      list.push({
        origin, quat, axis, radius, H: R(H[0], H[1]), sT: Math.sin(th), cT: Math.cos(th),
        d: Array.from({ length: 6 }, () => radius * R(0.78, 1.2)),
        color: new THREE.Color(col[0], col[1], col[2]), seed: R(1, 90),
      })
    }
  }
  add(1, [0.02, 0.08], [1.75, 1.95], [0.2, 0.23], [0, 0.06], 0) // el gran cristal central, transparente
  add(5, [0.16, 0.42], [1.0, 1.55], [0.13, 0.19], [0.2, 0.38])
  add(8, [0.4, 0.85], [0.5, 0.95], [0.08, 0.125], [0.35, 0.62])
  add(11, [0.6, 1.15], [0.16, 0.42], [0.04, 0.075], [0.45, 0.95])
  return list
}

export const CRYSTALS = makeCrystals()
export const CLUSTER_COUNT = CRYSTALS.length // a partir de aquí, los pequeños del corredor
{
  const rng = mulberry32(977), R = (a, b) => a + (b - a) * rng()
  for (const c of CORRIDOR_CRYSTALS) {
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), c.axis)
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), R(0, Math.PI)))
    const th = R(0.62, 0.84), col = PALETTE[c.palette]
    CRYSTALS.push({
      origin: c.origin, quat, axis: c.axis, radius: c.radius, H: c.H, sT: Math.sin(th), cT: Math.cos(th),
      d: Array.from({ length: 6 }, () => c.radius * R(0.78, 1.2)),
      color: new THREE.Color(col[0], col[1], col[2]), seed: R(1, 90), glowK: c.glow,
    })
  }
}

export function buildCrystalGeometry() {
  const pos = [], nrm = [], ids = []
  const v = new THREE.Vector3(), n = new THREE.Vector3()
  CRYSTALS.forEach((c, id) => {
    for (const f of facesOf(planesOf(c))) {
      if (f.n.y < -0.9) continue // la base queda enterrada
      n.copy(f.n).applyQuaternion(c.quat)
      for (let i = 1; i < f.poly.length - 1; i++) {
        for (const p of [f.poly[0], f.poly[i], f.poly[i + 1]]) {
          v.copy(p).applyQuaternion(c.quat).add(c.origin)
          pos.push(v.x, v.y, v.z); nrm.push(n.x, n.y, n.z); ids.push(id)
        }
      }
    }
  })
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3))
  g.setAttribute('cId', new THREE.Float32BufferAttribute(ids, 1))
  g.computeBoundingSphere()
  return g
}

// 5 vec4 por cristal: [origen, seed] [cuaternión] [d0 d1 d2, H] [d3 d4 d5, sinT] [color, radio]
export function crystalVec4s() {
  const out = []
  for (const c of CRYSTALS) {
    out.push(
      new THREE.Vector4(c.origin.x, c.origin.y, c.origin.z, c.seed),
      new THREE.Vector4(c.quat.x, c.quat.y, c.quat.z, c.quat.w),
      new THREE.Vector4(c.d[0], c.d[1], c.d[2], c.H),
      new THREE.Vector4(c.d[3], c.d[4], c.d[5], c.sT),
      new THREE.Vector4(c.color.r, c.color.g, c.color.b, c.radius),
    )
  }
  return out
}
