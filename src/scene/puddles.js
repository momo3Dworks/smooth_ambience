import * as THREE from 'three/webgpu'
import {
  Fn, If, Loop, float, vec2, vec3, vec4, int, uniform, uniformArray, uv, texture, floor, fract, clamp, length, atan, sin, exp,
  smoothstep, mix, select, normalize, positionWorld, positionView, cameraViewMatrix, time, screenUV, viewportSharedTexture,
  viewportDepthTexture, perspectiveDepthToViewZ, cameraNear, cameraFar, max, abs,
} from 'three/tsl'
import { PUDDLES, WATER_LEVEL } from './layout.js'
import { noiseTextures } from '../lib/noiseTex.js'
import { quality, flag } from '../quality.js'

// Charcos con ondas simuladas de verdad: ecuación de onda 2D en un campo de alturas (ping-pong en GPU).
// Cada gota inyecta un impulso; los anillos de varias gotas se superponen e interfieren por sí solos, rebotan
// parcialmente en la orilla y se amortiguan. Un atlas 2×2: una baldosa por charco.
const TILE = quality.ripple, SIZE = TILE * 2
const MAX_DROPS = 8
const HALF = (p) => p.r * 1.25 // semilado del quad de cada charco
const SHORE = 0.8 // distancia normalizada a la que el suelo corta el nivel del agua
const C2 = 0.07 // (velocidad de onda)² en texels²/paso
const STEP_HZ = 120

export function createPuddles({ renderer }) {
  const opts = { type: THREE.HalfFloatType, depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter }
  let a = new THREE.RenderTarget(SIZE, SIZE, opts), b = new THREE.RenderTarget(SIZE, SIZE, opts)
  const state = texture(a.texture) // lo que lee el paso de simulación
  const display = texture(a.texture) // lo que leen los materiales
  const drops = uniformArray(Array.from({ length: MAX_DROPS }, () => new THREE.Vector4()), 'vec4')
  const texel = 1 / SIZE

  // forma irregular de la orilla, igual que puddleDist() del layout
  const shoreDist = (tileIdx, local) => {
    let r = float(PUDDLES[0].r), seed = float(PUDDLES[0].seed)
    for (let i = 1; i < 4; i++) { r = select(tileIdx.equal(i), float(PUDDLES[i].r), r); seed = select(tileIdx.equal(i), float(PUDDLES[i].seed), seed) }
    const d = vec2(local.x, local.y.negate()).mul(r.mul(1.25)) // v crece hacia -z
    const ang = atan(d.y, d.x)
    const rr = r.mul(float(1).add(sin(ang.mul(3).add(seed)).mul(0.16)).add(sin(ang.mul(5).sub(seed.mul(2))).mul(0.09)).add(sin(ang.mul(9).add(seed.mul(5))).mul(0.05)))
    return length(d).div(rr)
  }

  const sim = new THREE.NodeMaterial()
  sim.fragmentNode = Fn(() => {
    const U = uv()
    const tile = floor(U.mul(2))
    const lo = tile.mul(0.5).add(texel * 0.5), hi = tile.mul(0.5).add(0.5 - texel * 0.5)
    const S = (ox, oy) => state.sample(clamp(U.add(vec2(ox * texel, oy * texel)), lo, hi))
    const c = S(0, 0)
    // laplaciano de 9 puntos (isótropo: los anillos salen redondos)
    const lap = S(-1, 0).r.add(S(1, 0).r).add(S(0, -1).r).add(S(0, 1).r).mul(0.2)
      .add(S(-1, -1).r.add(S(1, -1).r).add(S(-1, 1).r).add(S(1, 1).r).mul(0.05)).sub(c.r)
    const local = fract(U.mul(2)).mul(2).sub(1)
    const water = smoothstep(SHORE + 0.06, SHORE - 0.1, shoreDist(tile.x.add(tile.y.mul(2)), local))
    const vel = c.g.add(lap.mul(C2 * 5)).mul(mix(float(0.86), float(0.9978), water)).toVar()
    const h = c.r.add(vel).mul(mix(float(0.9), float(0.9997), water)).toVar()
    Loop(MAX_DROPS, ({ i }) => {
      const d = drops.element(i)
      If(d.w.notEqual(0), () => {
        const q = U.sub(d.xy).div(texel).div(d.z)
        const r2 = q.dot(q)
        // cráter con reborde: desplaza el agua hacia fuera conservando (casi) el volumen
        h.addAssign(d.w.mul(float(1).sub(r2.mul(0.5))).mul(exp(r2.mul(-0.5))).mul(water))
      })
    })
    return vec4(h, vel, 0, 1)
  })()
  const quad = new THREE.QuadMesh(sim)

  // --- material del agua
  const { flow } = noiseTextures()
  const group = new THREE.Group()
  PUDDLES.forEach((p, i) => {
    const hs = HALF(p)
    const m = new THREE.MeshPhysicalNodeMaterial({ transparent: true, metalness: 0, ior: 1.33 })
    const off = vec2((i % 2) * 0.5, Math.floor(i / 2) * 0.5)
    const A = uv().mul(0.5).add(off)
    const e = texel * 1.25
    const H = (o) => display.sample(A.add(o)).r
    const hx = H(vec2(e, 0)).sub(H(vec2(-e, 0))), hv = H(vec2(0, e)).sub(H(vec2(0, -e)))
    // micro-oleaje ambiental: dos capas de normales que se arrastran despacio (corriente de aire de la cueva)
    const w = positionWorld.xz
    const n1 = texture(flow, w.mul(0.55).add(vec2(time.mul(0.012), time.mul(0.007)))).xy.mul(2).sub(1)
    const n2 = texture(flow, w.mul(1.3).add(vec2(time.mul(-0.016), time.mul(0.011)))).xy.mul(2).sub(1)
    const micro = n1.add(n2.mul(0.6)).mul(0.012)
    const slope = vec2(hx.negate(), hv).mul(3.0).add(micro)
    const nW = normalize(vec3(slope.x, 1, slope.y))
    m.normalNode = nW.transformDirection(cameraViewMatrix)

    // roughness propia: película mineral/polvo flotando en parches que derivan; las ondas la rompen
    const film = texture(flow, w.mul(0.22).add(vec2(time.mul(0.004), 0))).b
    m.roughnessNode = float(0.015).add(smoothstep(0.52, 0.78, film).mul(0.16)).mul(float(1).sub(clamp(abs(hx).add(abs(hv)).mul(6), 0, 0.8)))

    // refracción del fondo: el fondo real, desplazado por la normal, absorbido según la profundidad de agua
    const sceneZ = (uvn) => perspectiveDepthToViewZ(viewportDepthTexture(uvn), cameraNear, cameraFar)
    const depthAt = (uvn) => positionView.z.sub(sceneZ(uvn))
    const d0 = depthAt(screenUV)
    const distort = slope.mul(0.45).mul(clamp(d0.mul(6), 0, 1))
    const uvR = screenUV.add(distort)
    const dR = depthAt(uvR)
    const uvF = select(dR.greaterThan(0), uvR, screenUV) // no refractar lo que está delante del agua
    const dF = max(select(dR.greaterThan(0), dR, d0), 0)
    const bed = viewportSharedTexture(uvF).rgb
    m.colorNode = vec3(0.008, 0.012, 0.014)
    m.emissiveNode = bed.mul(exp(dF.mul(vec3(5.5, 3.2, 2.6)).negate())).mul(0.92)
    m.opacityNode = smoothstep(0.0, 0.02, d0)
    if (flag('ripdebug')) m.emissiveNode = vec3(H(vec2(0, 0)).mul(4).add(0.5))

    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(hs * 2, hs * 2), m)
    mesh.rotation.x = -Math.PI / 2
    mesh.position.set(p.x, WATER_LEVEL, p.z)
    mesh.receiveShadow = true
    mesh.renderOrder = -1 // antes que los cristales en el pase transparente
    group.add(mesh)
  })

  // --- inyección de gotas y paso fijo
  const pending = []
  function addDrop(pi, x, z, strength = -0.5, radius = 2.4) {
    const p = PUDDLES[pi], hs = HALF(p)
    const u = (x - p.x) / (2 * hs) + 0.5, v = -(z - p.z) / (2 * hs) + 0.5
    pending.push([(pi % 2) * 0.5 + u * 0.5, Math.floor(pi / 2) * 0.5 + v * 0.5, radius * (TILE / 256), strength])
  }
  let acc = 0
  function update(dt) {
    acc = Math.min(acc + dt, 4 / STEP_HZ)
    const rt = renderer.getRenderTarget()
    while (acc >= 1 / STEP_HZ) {
      acc -= 1 / STEP_HZ
      for (let i = 0; i < MAX_DROPS; i++) {
        const d = pending.shift()
        drops.array[i].set(...(d ?? [0, 0, 1, 0]))
      }
      state.value = a.texture
      renderer.setRenderTarget(b)
      quad.render(renderer)
      ;[a, b] = [b, a]
    }
    renderer.setRenderTarget(rt)
    display.value = a.texture
  }
  return { group, addDrop, update }
}
