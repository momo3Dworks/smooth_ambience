import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, float, vec2, vec3, vec4, uniform, uv, texture, clamp, length, dot, exp, smoothstep, mix, max, min, abs, select,
  fract, screenUV, screenCoordinate, Break, rtt,
} from 'three/tsl'
import { PUDDLES, FIRE_POS, puddleDist, floorY } from '../scene/layout.js'
import { fbm3 } from '../lib/noiseCpu.js'
import { noiseTextures } from '../lib/noiseTex.js'
import { quality } from '../quality.js'
import { passes } from './overlay.js'

// Niebla baja de suelo, raymarched en un pase de pantalla (estilo "ground fog" de los remakes de Ocarina of Time):
// densa y pegada al terreno, pero sólo en bancos sueltos. Tres piezas:
//  1. máscara estática (CPU): dónde hay banco (ruido umbralizado, lejos de charcos y fogata) + altura del suelo,
//     para que la niebla siga el relieve y las rocas asomen por encima
//  2. estela (GPU, ping-pong): el cursor proyectado en el suelo abre un hueco y empuja la niebla; el hueco se
//     difumina y se rellena solo en unos segundos
//  3. el marcheo: cada píxel recorre la losa de niebla entre la cámara y la profundidad de la escena, con ruido
//     que deriva en dos escalas, iluminado por la fogata (parpadeo incluido) y el haz del cielo
const EXT = 7.5 // la máscara y la estela cubren [-EXT, EXT] en x/z
const MASK = 160, TRAIL = 256
const Y0 = -0.3, Y1 = 0.95 // losa que se marchea
const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

function buildMask() {
  const data = new Uint16Array(MASK * MASK * 4), H = THREE.DataUtils.toHalfFloat
  for (let j = 0; j < MASK; j++) for (let i = 0; i < MASK; i++) {
    const x = ((i + 0.5) / MASK * 2 - 1) * EXT, z = ((j + 0.5) / MASK * 2 - 1) * EXT, rho = Math.hypot(x, z)
    let m = ss(-0.1, 0.1, fbm3(x * 0.2 + 11.3, 0.7, z * 0.2 - 4.1, 3)) // bancos: sólo donde el ruido pasa el umbral
    for (const p of PUDDLES) m *= ss(1.25, 2.0, puddleDist(p, x, z)) // los charcos quedan despejados
    m *= ss(1.3, 2.8, Math.hypot(x - FIRE_POS.x, z - FIRE_POS.z)) // el calor de la fogata la disipa
    m *= ss(1.7, 3.1, rho) * ss(6.9, 5.4, rho) // ni sobre el cluster ni trepando por las paredes
    const k = (j * MASK + i) * 4
    data[k] = H(m); data[k + 1] = H(floorY(x, z)); data[k + 3] = H(1)
  }
  const t = new THREE.DataTexture(data, MASK, MASK, THREE.RGBAFormat, THREE.HalfFloatType)
  t.magFilter = t.minFilter = THREE.LinearFilter
  t.needsUpdate = true
  return t
}

export function createFog({ renderer, camera }) {
  const { flow } = noiseTextures()
  const maskTex = buildMask()

  // --- estela del cursor: R = hueco (0..1), GB = empuje acumulado (m)
  const mk = () => new THREE.RenderTarget(TRAIL, TRAIL, { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter })
  let a = mk(), b = mk()
  const prev = texture(a.texture), seg = uniform(new THREE.Vector4()), push = uniform(new THREE.Vector3()), decay = uniform(new THREE.Vector2(1, 1))
  const simMat = new THREE.NodeMaterial()
  simMat.fragmentNode = Fn(() => {
    const e = 1 / TRAIL, u = uv()
    const c = prev.sample(u)
    const blur = prev.sample(u.add(vec2(e, 0))).add(prev.sample(u.sub(vec2(e, 0)))).add(prev.sample(u.add(vec2(0, e)))).add(prev.sample(u.sub(vec2(0, e)))).mul(0.25)
    const s = mix(c, blur, 0.35) // el hueco se abre un poco y se cierra desde los bordes
    const p = u.mul(2).sub(1).mul(EXT)
    const pa = p.sub(seg.xy), ba = seg.zw.sub(seg.xy)
    const d = length(pa.sub(ba.mul(clamp(dot(pa, ba).div(max(dot(ba, ba), 1e-6)), 0, 1)))) // distancia al trazo del cursor
    const g = exp(d.mul(d).div(-0.2)).mul(push.z)
    return vec4(min(s.r.mul(decay.x).add(g), 1), clamp(s.gb.mul(decay.y).add(push.xy.mul(g)), -1.5, 1.5), 1)
  })()
  const quad = new THREE.QuadMesh(simMat)
  const trail = texture(a.texture)

  // --- cursor → punto del suelo
  const ndc = new THREE.Vector2(), ray = new THREE.Raycaster(), plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.15)
  const hit = new THREE.Vector3(), last = new THREE.Vector2(1e9, 1e9)
  let moved = false
  window.addEventListener('pointermove', (e) => { ndc.set((e.clientX / window.innerWidth) * 2 - 1, 1 - (e.clientY / window.innerHeight) * 2); moved = true })

  // --- marcheo
  const projInv = uniform(camera.projectionMatrixInverse), camWorld = uniform(camera.matrixWorld), camPos = uniform(camera.position)
  const t = uniform(0), frame = uniform(0), fireLight = uniform(new THREE.Color()), density = uniform(5.5)
  const STEPS = quality.fogSteps ?? 10

  const fogNode = Fn(() => {
    const far = projInv.mul(vec4(screenUV.x.mul(2).sub(1), float(1).sub(screenUV.y.mul(2)), 1, 1))
    const pv = far.xyz.div(far.w)
    const dir = camWorld.mul(vec4(pv.div(pv.z.negate()), 0)).xyz // por unidad de profundidad de vista
    const dy = select(abs(dir.y).lessThan(1e-4), float(1e-4), dir.y)
    const tA = float(Y0).sub(camPos.y).div(dy), tB = float(Y1).sub(camPos.y).div(dy)
    const tn = max(min(tA, tB), 0.05), tf = min(min(max(tA, tB), passes.viewZ.negate()), 18)
    const span = tf.sub(tn)
    const T = float(1).toVar(), C = vec3(0).toVar()
    If(span.greaterThan(0.002), () => {
      const jit = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy.add(frame.mul(5.588238)), vec2(0.06711056, 0.00583715)))))
      const dt = span.div(STEPS), ds = dt.mul(length(dir))
      Loop(STEPS, ({ i }) => {
        const p = camPos.add(dir.mul(tn.add(dt.mul(float(i).add(jit)))))
        const muv = p.xz.div(EXT * 2).add(0.5)
        const m = texture(maskTex, muv).level(0), tr = trail.sample(muv).level(0)
        const gate = m.x.mul(float(1).sub(tr.x.mul(0.96)))
        If(gate.greaterThan(0.004), () => {
        const w = p.xz.sub(tr.yz.mul(0.7)) // la estela arrastra el ruido: remolino detrás del cursor
        const n1 = texture(flow, w.mul(0.15).add(vec2(t.mul(0.011), t.mul(0.006)))).level(0).z
        const n2 = texture(flow, w.mul(0.46).add(vec2(p.y.mul(0.5).sub(t.mul(0.021)), t.mul(0.014)))).level(0).z
        const top = clamp(n1.sub(0.22).mul(1.35), 0.06, 0.7) // altura del banco: ondula entre casi nada y 0.7 m
        const h = p.y.sub(m.y)
        const body = smoothstep(top, top.mul(0.2), h).mul(smoothstep(-0.1, 0.0, h))
        const wisps = clamp(n1.mul(0.5).add(n2.mul(1.25)).sub(0.72).mul(5), 0, 1)
        const inMap = smoothstep(0.5, 0.47, max(abs(muv.x.sub(0.5)), abs(muv.y.sub(0.5))))
        const dens = gate.mul(inMap).mul(body).mul(wisps)
        const al = float(1).sub(exp(dens.mul(density).mul(ds).negate()))
        // luz: fogata (ley inversa suavizada), claro del cielo sobre el cluster y un ambiente mínimo
        const fd = p.sub(vec3(FIRE_POS.x, 0.7, FIRE_POS.z))
        const light = fireLight.div(dot(fd, fd).mul(0.3).add(1))
          .add(vec3(0.42, 0.56, 0.9).mul(0.15).mul(exp(dot(p.xz, p.xz).div(-14))))
          .add(vec3(0.026, 0.032, 0.042))
          .mul(mix(0.35, 1.0, clamp(h.div(top), 0, 1))) // el fondo del banco recibe menos luz
        C.addAssign(light.mul(al).mul(T))
        T.mulAssign(float(1).sub(al))
        })
        If(T.lessThan(0.02), () => { Break() })
      })
    })
    return vec4(C, T)
  })()

  const fireCol = new THREE.Color(1.0, 0.4, 0.13)
  function update(dt, time, flicker) {
    t.value = time
    frame.value = (frame.value + 1) % 64
    fireLight.value.copy(fireCol).multiplyScalar(0.7 * flicker)
    let strength = 0
    if (moved) {
      moved = false
      ray.setFromCamera(ndc, camera)
      if (ray.ray.intersectPlane(plane, hit) && Math.hypot(hit.x, hit.z) < EXT) {
        const from = Math.hypot(hit.x - last.x, hit.z - last.y) > 1.5 ? hit : null // salto (corte de cámara): sin trazo
        seg.value.set(from ? hit.x : last.x, from ? hit.z : last.y, hit.x, hit.z)
        const vx = (seg.value.z - seg.value.x) / Math.max(dt, 1e-3), vz = (seg.value.w - seg.value.y) / Math.max(dt, 1e-3)
        const sp = Math.hypot(vx, vz), k = Math.min(1, 6 / (sp || 1)) * 0.035 // empuje limitado a 6 m/s
        push.value.set(vx * k, vz * k, 0)
        strength = 0.22 + Math.min(0.5, sp * 0.08)
        last.set(hit.x, hit.z)
      }
    }
    push.value.z = strength
    decay.value.set(Math.exp(-dt / 3.2), Math.exp(-dt / 1.8))
    const rt = renderer.getRenderTarget()
    prev.value = a.texture
    renderer.setRenderTarget(b)
    quad.render(renderer)
    renderer.setRenderTarget(rt)
    ;[a, b] = [b, a]
    trail.value = a.texture
  }
  const node = rtt(fogNode, null, null, { resolutionScale: 0.5 }).sample(screenUV)
  return { node, update, density }
}
