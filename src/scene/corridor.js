import * as THREE from 'three/webgpu'
import { LENGTH, tubePoint, axisAt, axisParam, CORRIDOR_CRYSTALS, HERO } from './corridorPath.js'
import { surfaceRadius, CENTER } from './layout.js'
import { CRYSTALS, CLUSTER_COUNT } from './crystalData.js'

// Atributos por vértice del corredor (se calculan a partir de la posición, valga la malla generada o la de Blender):
//   cAlong: metros a lo largo del eje (coordenada de los canales de agua)
//   cDark:  oclusión de la luz indirecta: 1 en la boca, casi 0 en el fondo (el corredor es oscuro)
//   cGlow:  resplandor que los cristales pequeños dejan en la roca que tienen alrededor
//   cWet:   agua extra garantizada en una pared
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
export function setCorridorAttributes(g) {
  const pos = g.attributes.position, n = pos.count
  const along = new Float32Array(n), dark = new Float32Array(n), glow = new Float32Array(n * 3), wet = new Float32Array(n)
  const p = new THREE.Vector3(), hero = tubePoint(HERO.s, HERO.theta), small = CRYSTALS.slice(CLUSTER_COUNT)
  for (let k = 0; k < n; k++) {
    p.fromBufferAttribute(pos, k)
    const s = axisParam(p.x, p.y, p.z)
    along[k] = s
    dark[k] = 0.1 + 0.9 * ss(LENGTH - 9, LENGTH - 0.5, s)
    wet[k] = ss(1.5, 0.5, p.distanceTo(hero)) * 0.9
    let r = 0, gg = 0, b = 0
    for (const cr of small) {
      const d2 = p.distanceToSquared(cr.origin)
      if (d2 > 1.7) continue
      const w = cr.glowK * cr.H * 0.032 / (d2 + 0.012) * (1 - d2 / 1.7)
      r += cr.color.r * w; gg += cr.color.g * w; b += cr.color.b * w
    }
    glow.set([Math.min(r, 0.3), Math.min(gg, 0.3), Math.min(b, 0.3)], k * 3)
  }
  g.setAttribute('cAlong', new THREE.BufferAttribute(along, 1))
  g.setAttribute('cDark', new THREE.BufferAttribute(dark, 1))
  g.setAttribute('cGlow', new THREE.BufferAttribute(glow, 3))
  g.setAttribute('cWet', new THREE.BufferAttribute(wet, 1))
  return g
}

// Malla generada (respaldo si no se usa el modelo de Blender). cCut = cuánto se sale el vértice de la sala
// (negativo = flota en su aire); el material descarta por fragmento lo que queda más de 25 cm dentro.
export function buildCorridorGeometry() {
  const RINGS = Math.ceil(LENGTH / 0.09), SEGS = 84
  const pos = new Float32Array((RINGS + 1) * SEGS * 3), cut = new Float32Array((RINGS + 1) * SEGS)
  const p = new THREE.Vector3(), c = new THREE.Vector3(), o = new THREE.Vector3()
  for (let j = 0; j <= RINGS; j++) {
    const s = (j / RINGS) * LENGTH
    for (let i = 0; i < SEGS; i++) {
      const k = j * SEGS + i
      tubePoint(s, (i / SEGS) * Math.PI * 2, p)
      pos.set([p.x, p.y, p.z], k * 3)
      o.copy(p).sub(CENTER)
      const l = o.length()
      cut[k] = l - surfaceRadius(o.x / l, o.y / l, o.z / l)
    }
  }
  const idx = []
  for (let j = 0; j < RINGS; j++) for (let i = 0; i < SEGS; i++) {
    const a = j * SEGS + i, b = j * SEGS + ((i + 1) % SEGS), d = a + SEGS, e = b + SEGS
    idx.push(a, b, d, b, e, d)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  // las normales deben mirar al interior
  const n = g.attributes.normal, mid = Math.floor(RINGS / 2) * SEGS
  axisAt(LENGTH / 2, c)
  if ((c.x - pos[mid * 3]) * n.getX(mid) + (c.y - pos[mid * 3 + 1]) * n.getY(mid) + (c.z - pos[mid * 3 + 2]) * n.getZ(mid) < 0) {
    const ix = g.index.array
    for (let i = 0; i < ix.length; i += 3) { const t = ix[i]; ix[i] = ix[i + 2]; ix[i + 2] = t }
    g.computeVertexNormals()
  }
  g.setAttribute('cCut', new THREE.BufferAttribute(cut, 1))
  g.computeBoundingSphere()
  return setCorridorAttributes(g)
}
export { CORRIDOR_CRYSTALS }
