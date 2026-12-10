import * as THREE from 'three/webgpu'
import { fbm3, ridged3, vnoise3, smoothstep, mulberry32 } from '../lib/noiseCpu.js'
import { corridorNorm } from './corridorPath.js'

// Disposición de la cueva. Todo en metros, el cluster de cristales está en el origen.
export const CENTER = new THREE.Vector3(0, 2.4, 0) // centro de la forma estrellada de la cueva
export const FIRE_POS = new THREE.Vector3(4.0, 0, -0.7)
export const CLUSTER_FOCUS = new THREE.Vector3(0, 0.85, 0)
export const WATER_LEVEL = -0.05
// el haz del cielo: entra inclinado por un pozo del techo y cruza el cluster de lado (así proyecta cáusticas)
export const SKY_AIM = new THREE.Vector3(0, 0.9, 0)
export const BEAM_U = new THREE.Vector3(0.5, 1, -0.28).normalize() // del cluster hacia la luz
export const SKY_POS = SKY_AIM.clone().addScaledVector(BEAM_U, 15)
// el pozo se talla radialmente desde el centro de la cueva, hacia donde el haz cruza el techo
export const SHAFT_DIR = SKY_AIM.clone().addScaledVector(BEAM_U, 7.6).sub(CENTER).normalize()
export const FLAT_RADIUS = 2.5 // suelo plano alrededor del cluster (ahí caen las cáusticas)

export const PUDDLES = [
  { x: -2.95, z: 2.7, r: 1.25, seed: 1.3 },
  { x: 2.7, z: 3.5, r: 1.05, seed: 4.1 },
  { x: -4.7, z: -2.3, r: 1.5, seed: 7.7 },
  { x: 1.1, z: -4.5, r: 1.15, seed: 9.2 },
]

// distancia normalizada al borde irregular de un charco (1 = orilla)
export function puddleDist(p, x, z) {
  const dx = x - p.x, dz = z - p.z
  const a = Math.atan2(dz, dx)
  const rr = p.r * (1 + 0.16 * Math.sin(a * 3 + p.seed) + 0.09 * Math.sin(a * 5 - p.seed * 2) + 0.05 * Math.sin(a * 9 + p.seed * 5))
  return Math.hypot(dx, dz) / rr
}

export function floorY(x, z) {
  const rho = Math.hypot(x, z)
  let near = 1e9, dip = 0
  for (const p of PUDDLES) {
    const d = puddleDist(p, x, z)
    near = Math.min(near, d)
    dip = Math.min(dip, -0.26 * smoothstep(1.0, 0.3, d) + 0.035 * smoothstep(1.5, 1.05, d) * smoothstep(0.95, 1.05, d))
  }
  const bumps = (fbm3(x * 0.32, 0, z * 0.32, 4) * 0.55 + ridged3(x * 0.8, 3, z * 0.8, 3) * 0.12)
    * smoothstep(FLAT_RADIUS, 5.2, rho) * smoothstep(1.0, 2.0, near)
    // la cueva es una superficie radial vista desde su centro: lejos, un bache alto taparía el suelo de detrás
    * (1 - 0.8 * smoothstep(4.6, 7.2, rho))
  const fine = vnoise3(x * 3.1, 0, z * 3.1) * 0.012 * smoothstep(FLAT_RADIUS - 0.3, FLAT_RADIUS + 0.6, rho)
  const rise = Math.pow(smoothstep(6.3, 10, rho), 2) * 1.6
  return bumps + fine + rise + dip
}

// radio de la pared en una dirección (sin el suelo)
function wallRadius(dx, dy, dz) {
  const r0 = 1 / Math.sqrt((dx / 10) ** 2 + (dy / (dy > 0 ? 5.6 : 4)) ** 2 + (dz / 9) ** 2)
  const n = fbm3(dx * 2.1 + 5, dy * 2.1, dz * 2.1, 5) * 0.34 + (ridged3(dx * 4.5, dy * 4.5 + 2, dz * 4.5, 4) - 0.45) * 0.16
    + vnoise3(dx * 19, dy * 19, dz * 19) * 0.012
  const a = dx * SHAFT_DIR.x + dy * SHAFT_DIR.y + dz * SHAFT_DIR.z
  return r0 * (1 + n) + 10 * smoothstep(0.984, 0.9955, a)
}

// distancia del centro a la superficie (pared, techo o suelo) en la dirección d
export function surfaceRadius(dx, dy, dz) {
  const r = wallRadius(dx, dy, dz)
  if (dy < -0.02) {
    let t = CENTER.y / -dy
    for (let i = 0; i < 3; i++) {
      t = Math.min(t, r)
      t = (CENTER.y - floorY(CENTER.x + dx * t, CENTER.z + dz * t)) / -dy
    }
    return Math.min(r, t)
  }
  return r
}

export function inside(x, y, z) {
  const dx = x - CENTER.x, dy = y - CENTER.y, dz = z - CENTER.z
  const l = Math.hypot(dx, dy, dz) || 1e-6
  return l < surfaceRadius(dx / l, dy / l, dz / l)
}

// altura del techo sobre (x, z)
export function ceilingY(x, z) {
  let lo = CENTER.y, hi = 30
  if (!inside(x, lo, z)) return lo
  for (let i = 0; i < 26; i++) {
    const m = (lo + hi) / 2
    if (inside(x, m, z)) lo = m; else hi = m
  }
  return lo
}

export function buildCaveGeometry(wSeg = 400, hSeg = 260) {
  const g = new THREE.SphereGeometry(1, wSeg, hSeg)
  const pos = g.attributes.position
  for (let i = 0; i < pos.count; i++) {
    const dx = pos.getX(i), dy = pos.getY(i), dz = pos.getZ(i)
    const r = surfaceRadius(dx, dy, dz)
    pos.setXYZ(i, CENTER.x + dx * r, CENTER.y + dy * r, CENTER.z + dz * r)
  }
  // se mira desde dentro: se invierte el winding para que las normales apunten al interior
  const idx = g.index.array
  for (let i = 0; i < idx.length; i += 3) { const t = idx[i]; idx[i] = idx[i + 2]; idx[i + 2] = t }
  g.deleteAttribute('uv')
  g.computeVertexNormals()
  // la costura y los polos de la esfera duplican vértices: se promedian sus normales
  const nrm = g.attributes.normal, map = new Map()
  for (let i = 0; i < pos.count; i++) {
    const k = `${pos.getX(i).toFixed(3)},${pos.getY(i).toFixed(3)},${pos.getZ(i).toFixed(3)}`
    let e = map.get(k)
    if (!e) map.set(k, (e = { n: new THREE.Vector3(), ids: [] }))
    e.n.x += nrm.getX(i); e.n.y += nrm.getY(i); e.n.z += nrm.getZ(i); e.ids.push(i)
  }
  for (const e of map.values()) if (e.ids.length > 1) { e.n.normalize(); for (const i of e.ids) nrm.setXYZ(i, e.n.x, e.n.y, e.n.z) }
  // boca del corredor: cada vértice guarda su distancia normalizada al eje del túnel y el material descarta los
  // fragmentos de dentro. Al interpolarse un campo continuo, el borde del hueco es una curva limpia y no el
  // diente de sierra de los triángulos.
  const cut = new Float32Array(pos.count)
  for (let i = 0; i < pos.count; i++) cut[i] = pos.getZ(i) > 6.5 && Math.abs(pos.getX(i)) < 4 ? Math.min(3, corridorNorm(pos.getX(i), pos.getY(i), pos.getZ(i))) : 3
  g.setAttribute('cCut', new THREE.BufferAttribute(cut, 1))
  g.computeBoundingSphere()
  return g
}

// --- estalactitas y estalagmitas -------------------------------------------------------------------------------
const rng = mulberry32(20261209)
const shaftAxisDist = (x, y, z) => {
  const px = x - CENTER.x, py = y - CENTER.y, pz = z - CENTER.z
  const t = px * SHAFT_DIR.x + py * SHAFT_DIR.y + pz * SHAFT_DIR.z
  return Math.hypot(px - SHAFT_DIR.x * t, py - SHAFT_DIR.y * t, pz - SHAFT_DIR.z * t)
}

// por donde pasa la cámara no puede haber columnas: anillos de las órbitas y puntos de los planos fijos
const CAM_RINGS = [2.75, 4.2, 5.5]
const CAM_SPOTS = [[PUDDLES[0].x * 1.6, PUDDLES[0].z * 1.6], [6.3, -0.4], [-6.4, -3.0], [1.9, 1.85]]
// la cámara libre orbita hasta 5.8 m del cluster: dentro de ese radio no hay estalagmitas
const nearCamera = (x, z) => Math.hypot(x, z) < 6.3 || CAM_RINGS.some((r) => Math.abs(Math.hypot(x, z) - r) < 0.6) || CAM_SPOTS.some(([cx, cz]) => Math.hypot(x - cx, z - cz) < 1.5)

export const STALACTITES = [] // { x, z, top, len, rad, tip: Vector3, puddle: index | -1 }
export const DRIPPERS = [] // las que gotean sobre un charco
;(function place() {
  // dos o tres goteras por charco: sus ondas se cruzan
  PUDDLES.forEach((p, pi) => {
    const n = pi % 2 === 0 ? 3 : 2
    for (let k = 0; k < n; k++) {
      const a = p.seed + k * (Math.PI * 2 / n) + 0.6, d = p.r * (0.25 + 0.2 * rng())
      const x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d
      const top = ceilingY(x, z)
      const len = Math.min(top - 2.6, 0.9 + rng() * 1.3)
      const s = { x, z, top, len, rad: 0.07 + len * 0.055, puddle: pi }
      s.tip = new THREE.Vector3(x, top - len, z)
      STALACTITES.push(s); DRIPPERS.push(s)
    }
  })
  let tries = 0
  while (STALACTITES.length < 95 && tries++ < 4000) {
    const a = rng() * Math.PI * 2, rho = 0.6 + Math.sqrt(rng()) * 8.2
    const x = Math.cos(a) * rho, z = Math.sin(a) * rho
    const top = ceilingY(x, z)
    if (top > 9 || top < 3.2 || shaftAxisDist(x, top, z) < 1.7) continue
    if (STALACTITES.some((s) => Math.hypot(s.x - x, s.z - z) < 0.42)) continue
    if (Math.hypot(x + 1.9, z - 2.9) < 1.5) continue // el plano picado pasa por aquí arriba
    // racimos: más densidad donde el ruido lo indica
    if (vnoise3(x * 0.5, 7, z * 0.5) < -0.15 && rng() < 0.8) continue
    const big = rng() < 0.16
    const len = Math.min(top - 2.2, (big ? 1.4 + rng() * 1.6 : 0.25 + rng() * 0.9))
    if (len < 0.2) continue
    const s = { x, z, top, len, rad: (big ? 0.1 : 0.05) + len * (0.05 + rng() * 0.04), puddle: -1 }
    s.tip = new THREE.Vector3(x, top - len, z)
    STALACTITES.push(s)
  }
})()

export const STALAGMITES = []
;(function place() {
  let tries = 0
  while (STALAGMITES.length < 30 && tries++ < 6000) {
    const a = rng() * Math.PI * 2, rho = 3.4 + Math.sqrt(rng()) * 5.2
    const x = Math.cos(a) * rho, z = Math.sin(a) * rho
    if (PUDDLES.some((p) => puddleDist(p, x, z) < 1.35)) continue
    if (Math.hypot(x - FIRE_POS.x, z - FIRE_POS.z) < 1.7 || nearCamera(x, z)) continue
    if (STALAGMITES.some((s) => Math.hypot(s.x - x, s.z - z) < 0.6)) continue
    const big = rng() < 0.25
    const len = big ? 0.9 + rng() * 1.1 : 0.2 + rng() * 0.5
    STALAGMITES.push({ x, z, base: floorY(x, z), len, rad: 0.1 + len * (0.11 + rng() * 0.06) })
  }
  // la rampa por la que la cámara baja del corredor queda despejada (se filtra después para no alterar el resto)
  for (let i = STALAGMITES.length - 1; i >= 0; i--) if (STALAGMITES[i].z > 5.2 && Math.abs(STALAGMITES[i].x + 0.45) < 1.5) STALAGMITES.splice(i, 1)
})()

function spike(x, yBase, z, len, rad, dir, seed) {
  const RS = 14, HS = 14, pos = [], idx = []
  const embed = 0.35
  for (let j = 0; j <= HS; j++) {
    const t = j / HS
    const prof = Math.pow(1 - t, 1.35) * 0.93 + 0.07 * (1 - t) // más gruesa en la base
    const y = yBase - dir * embed + dir * (len + embed) * t
    const bx = vnoise3(seed, t * 2.2, 1.7) * rad * 0.5 * t, bz = vnoise3(seed + 9, t * 2.2, 4.1) * rad * 0.5 * t
    for (let i = 0; i < RS; i++) {
      const a = (i / RS) * Math.PI * 2
      const rr = rad * prof * (1 + 0.2 * vnoise3(seed + Math.cos(a) * 1.1, t * 4, Math.sin(a) * 1.1) + 0.05 * Math.sin(t * 30 + seed)) * (j === HS ? 0.25 : 1)
      pos.push(x + bx + Math.cos(a) * rr, y, z + bz + Math.sin(a) * rr)
    }
  }
  for (let j = 0; j < HS; j++) for (let i = 0; i < RS; i++) {
    const a = j * RS + i, b = j * RS + ((i + 1) % RS), c = a + RS, d = b + RS
    if (dir < 0) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d)
  }
  const tip = pos.length / 3
  pos.push(x + vnoise3(seed, 2.2, 1.7) * rad * 0.5, yBase + dir * (len + 0.012), z + vnoise3(seed + 9, 2.2, 4.1) * rad * 0.5)
  for (let i = 0; i < RS; i++) {
    const a = HS * RS + i, b = HS * RS + ((i + 1) % RS)
    if (dir < 0) idx.push(a, b, tip); else idx.push(a, tip, b)
  }
  return { pos, idx }
}

export function buildSpikesGeometry() {
  const pos = [], idx = []
  const add = (s) => { const o = pos.length / 3; for (const v of s.pos) pos.push(v); for (const i of s.idx) idx.push(i + o) }
  STALACTITES.forEach((s, i) => {
    const sp = spike(s.x, s.top, s.z, s.len, s.rad, -1, i * 3.7)
    // la punta real (con el pandeo) es de donde cae la gota
    s.tip.set(sp.pos[sp.pos.length - 3], sp.pos[sp.pos.length - 2], sp.pos[sp.pos.length - 1])
    add(sp)
  })
  STALAGMITES.forEach((s, i) => add(spike(s.x, s.base, s.z, s.len, s.rad, 1, 500 + i * 2.3)))
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  g.computeBoundingSphere()
  return g
}
