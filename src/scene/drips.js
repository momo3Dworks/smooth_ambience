import * as THREE from 'three/webgpu'
import { DRIPPERS, WATER_LEVEL } from './layout.js'
import { mulberry32 } from '../lib/noiseCpu.js'

// Gotas: se forman en la punta de la estalactita, caen con gravedad y al tocar el charco inyectan un impulso en la
// simulación de ondas (más un rebote, la gotita del chorro de Worthington) y salpican unas gotitas balísticas.
const G = 9.81, SPLASH = 3
export function createDrips({ onImpact }) {
  const rng = mulberry32(99)
  const n = DRIPPERS.length * (1 + SPLASH)
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0xdfeeff, metalness: 1, roughness: 0.04 })
  const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 8), mat, n)
  mesh.frustumCulled = false
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  const drops = DRIPPERS.map((s, i) => ({ s, phase: 0, t: -rng() * 2.5, period: 1.3 + rng() * 2.4, y: 0, vy: 0, rebound: -1, splash: Array.from({ length: SPLASH }, () => ({ life: 0, p: new THREE.Vector3(), v: new THREE.Vector3() })) }))
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3()
  const hide = (i) => { m4.makeScale(0, 0, 0); mesh.setMatrixAt(i, m4) }
  const lastImpact = { t: -10, pos: new THREE.Vector3() }

  function update(dt, time) {
    drops.forEach((d, di) => {
      const base = di * (1 + SPLASH), tip = d.s.tip
      d.t += dt
      if (d.phase === 0) { // la gota engorda colgando de la punta
        const k = Math.max(0, Math.min(1, d.t / d.period))
        const r = 0.004 + 0.012 * k * k
        pos.set(tip.x, tip.y - r * 0.9, tip.z); sc.set(r, r * (1 + 0.5 * k), r)
        m4.compose(pos, q, sc); mesh.setMatrixAt(base, m4)
        if (d.t >= d.period) { d.phase = 1; d.y = tip.y - 0.02; d.vy = 0 }
      } else { // caída libre
        d.vy -= G * dt; d.y += d.vy * dt
        const stretch = 1 + Math.min(1.2, -d.vy * 0.12)
        pos.set(tip.x, d.y, tip.z); sc.set(0.012 / Math.sqrt(stretch), 0.013 * stretch, 0.012 / Math.sqrt(stretch))
        m4.compose(pos, q, sc); mesh.setMatrixAt(base, m4)
        if (d.y <= WATER_LEVEL) {
          onImpact(d.s.puddle, tip.x, tip.z, -0.55 - rng() * 0.2, 2.3)
          d.rebound = 0.13
          lastImpact.t = time; lastImpact.pos.set(tip.x, WATER_LEVEL, tip.z)
          for (const sp of d.splash) {
            const a = rng() * Math.PI * 2, h = 0.25 + rng() * 0.3
            sp.life = 1; sp.p.set(tip.x, WATER_LEVEL, tip.z); sp.v.set(Math.cos(a) * h, 1.0 + rng() * 0.9, Math.sin(a) * h)
          }
          d.phase = 0; d.t = -0.1 - rng() * 0.8; d.period = 1.3 + rng() * 2.4
        }
      }
      if (d.rebound > 0 && (d.rebound -= dt) <= 0) onImpact(d.s.puddle, tip.x, tip.z, 0.3, 1.6)
      d.splash.forEach((sp, k) => {
        if (sp.life <= 0) return hide(base + 1 + k)
        sp.v.y -= G * dt; sp.p.addScaledVector(sp.v, dt)
        if (sp.p.y < WATER_LEVEL && sp.v.y < 0) { sp.life = 0; onImpact(d.s.puddle, sp.p.x, sp.p.z, -0.1, 1.2); return hide(base + 1 + k) }
        sc.setScalar(0.005); m4.compose(sp.p, q, sc); mesh.setMatrixAt(base + 1 + k, m4)
      })
    })
    mesh.instanceMatrix.needsUpdate = true
  }
  return { mesh, update, lastImpact }
}
