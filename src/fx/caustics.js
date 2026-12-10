import * as THREE from 'three/webgpu'
import {
  Fn, If, float, vec2, vec3, int, uniform, uv, instanceIndex, positionWorld, dFdx, dFdy, abs, max, min, select, exp, log,
  normalize, dot, cross, refract, reflect, varying, varyingProperty, Discard, round, length, smoothstep, pow, clamp,
} from 'three/tsl'
import { readCrystal, enterHit, exitHit, qrot, qconj, crystalUniforms, crystalFx } from '../materials/crystal.js'
import { CRYSTALS } from '../scene/crystalData.js'
import { FLAT_RADIUS } from '../scene/layout.js'
import { OVERLAY_LAYER, passes } from './overlay.js'
import { cameraWorldMatrix, positionView } from 'three/tsl'
import { texture, vec4, mx_noise_float, sin } from 'three/tsl'

// Cáusticas por trazado de luz en GPU ("photon mesh", adaptado de Caustics.jsx):
// cada vértice de una rejilla es un rayo de una luz real de la escena. El vertex shader lo refracta a través del
// cristal (poliedro analítico: entra por una cara, sale por otra, con una reflexión interna total si hace falta),
// aplica Fresnel, absorción por canal (el color del cristal tiñe la luz) y dispersión (un IOR por canal), y lo
// apoya en el suelo. La energía por píxel = área del haz de origen / área de llegada (derivadas de pantalla).
// Una rejilla instanciada por cristal y un mesh por muestra espectral con mezcla aditiva: cada longitud de onda
// tiene su IOR y su color, y la suma de todas da blanco. Con 3 muestras sólo se separan R, G y B; con 9 el cristal
// abre la luz blanca en un arcoíris continuo, como un prisma.
// Reaccionan a la luz: el fuego se vuelve a trazar cada pocos frames desde la posición viva de la llama, el hada
// es una tercera luz que se traza mientras vuela, y el color de cada cristal sigue al pulso mágico.
// Los fotones se acumulan en una textura cenital del suelo (cámara ortográfica): así la densidad de muestreo no
// depende de la cámara y se puede filtrar. Un decal aditivo la proyecta después sobre el suelo.

const FLOOR_Y = 0.006
const fresnel = (ci, eta) => {
  const st2 = eta.mul(eta).mul(float(1).sub(ci.mul(ci)))
  const ct = max(float(1).sub(st2), 0).sqrt()
  const rs = eta.mul(ci).sub(ct).div(eta.mul(ci).add(ct))
  const rp = ci.sub(eta.mul(ct)).div(ci.add(eta.mul(ct)))
  return select(st2.greaterThanEqual(1), float(1), rs.mul(rs).add(rp.mul(rp)).mul(0.5))
}

// muestras espectrales: k = 0 rojo … 1 violeta; pesos RGB normalizados para que la suma sea blanca
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
function spectrum(n) {
  const out = Array.from({ length: n }, (_, i) => {
    const k = n === 1 ? 0.5 : i / (n - 1)
    return { off: k * 2 - 1, w: [sm(0.62, 0.22, k) + 0.3 * sm(0.82, 1, k), Math.max(0, 1 - Math.abs(k - 0.48) * 2.7), sm(0.42, 0.8, k)] }
  })
  for (let c = 0; c < 3; c++) { const sum = out.reduce((a, o) => a + o.w[c], 0); for (const o of out) o.w[c] /= sum }
  return out
}

function makeMaterial(sp, u) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending })
  const ior = crystalUniforms.ior.add(crystalUniforms.dispersion.mul(sp.off * u.dispersionScale))

  const c = readCrystal(int(instanceIndex))
  const qi = qconj(c.q)
  const toL = (v) => qrot(qi, v), toW = (v) => qrot(c.q, v)

  // rejilla de rayos: plano perpendicular a la luz que cubre la silueta del cristal
  const axisW = toW(vec3(0, 1, 0))
  const midW = c.origin.add(axisW.mul(c.H.mul(0.56)))
  const d0 = normalize(midW.sub(u.lightPos))
  const e1 = normalize(cross(d0, axisW)), e2 = cross(e1, d0)
  const s = uv().x.mul(2).sub(1).mul(c.radius.mul(1.5))
  const tv = uv().y.mul(2).sub(1).mul(c.H.mul(0.64).add(c.radius))
  const g = midW.add(e1.mul(s)).add(e2.mul(tv))
  const dW = normalize(g.sub(u.lightPos))
  const oL = toL(g.sub(dW.mul(3)).sub(c.origin)).toVar(), dL = toL(dW).toVar()

  const vPid = varyingProperty('float', 'cPid'), vTrans = varyingProperty('vec3', 'cTrans')
  const vSrc = varying(vec2(s, tv))

  m.positionNode = Fn(() => {
    // la misma ondulación y estrías de la superficie que usa el material: es lo que concentra la luz en filamentos
    const bend = (n, p) => normalize(n.add(vec3(
      mx_noise_float(p.mul(5.5).add(c.seed)), mx_noise_float(p.mul(5.5).add(c.seed.add(17))).add(sin(p.y.mul(140)).mul(0.5)), mx_noise_float(p.mul(5.5).add(c.seed.add(41))),
    ).mul(u.wobble)))
    // entrada
    const hin = enterHit(c.planes, oL, dL)
    const hout0 = exitHit(c.planes, oL, dL)
    const ok = hin.t.lessThan(hout0.t).and(hin.t.greaterThan(0)).and(hin.idx.lessThan(11.5)).toVar()
    const p1 = oL.add(dL.mul(hin.t)).toVar()
    const n1 = bend(hin.n, p1).toVar()
    const F1 = fresnel(max(dot(n1, dL).negate(), 0), float(1).div(ior))
    const dIn = refract(dL, n1, float(1).div(ior)).toVar()
    // primer tramo interior
    const o2 = p1.sub(hin.n.mul(2e-4)).toVar()
    const h2 = exitHit(c.planes, o2, dIn)
    const q = o2.add(dIn.mul(h2.t)).toVar()
    const dOut = refract(dIn, bend(h2.n, q).negate(), ior).toVar()
    const len = h2.t.toVar()
    const F2 = fresnel(max(dot(h2.n, dIn), 0), ior).toVar()
    const pid = hin.idx.add(h2.idx.mul(13)).toVar()
    ok.assign(ok.and(h2.idx.lessThan(11.5)))
    // reflexión interna total: un rebote más
    If(dot(dOut, dOut).lessThan(0.5), () => {
      const dIn2 = reflect(dIn, h2.n).toVar()
      const o3 = q.sub(h2.n.mul(2e-4)).toVar()
      const h3 = exitHit(c.planes, o3, dIn2)
      q.assign(o3.add(dIn2.mul(h3.t)))
      dOut.assign(refract(dIn2, bend(h3.n, q).negate(), ior))
      len.addAssign(h3.t)
      F2.assign(fresnel(max(dot(h3.n, dIn2), 0), ior))
      pid.addAssign(h3.idx.add(1).mul(169))
      ok.assign(ok.and(h3.idx.lessThan(11.5)))
    })
    const qW = toW(q).add(c.origin).toVar()
    const oW = toW(dOut).toVar()
    ok.assign(ok.and(dot(dOut, dOut).greaterThan(0.5)).and(oW.y.lessThan(-0.03)))
    const land = qW.xz.add(oW.xz.mul(qW.y.sub(FLOOR_Y).div(max(oW.y.negate(), 0.03))))
    // el tinte sigue al pulso mágico del hada: del color anterior al nuevo en lo que tarda el frente en recorrerlo
    const fx0 = crystalFx.element(int(instanceIndex).mul(2)), fx1 = crystalFx.element(int(instanceIndex).mul(2).add(1))
    const tint = fx1.xyz.add(c.color.sub(fx1.xyz).mul(smoothstep(0.0, 1.4, crystalUniforms.time.sub(fx0.w))))
    const sig = log(max(tint, vec3(0.02))).negate().mul(crystalUniforms.absorption).div(c.radius.mul(5))
    // luz puntual cercana (el hada): la irradiancia cae con la distancia al cristal
    const near = u.point ? float(1).div(dot(midW.sub(u.lightPos), midW.sub(u.lightPos)).add(0.2)) : float(1)
    const trans = exp(sig.mul(len).negate()).mul(float(1).sub(F1).mul(float(1).sub(F2))).mul(near)
    vPid.assign(select(ok, pid, float(9000)))
    vTrans.assign(trans)
    return select(ok, vec3(land.x, FLOOR_Y, land.y), vec3(0, -40, 0))
  })()

  m.colorNode = Fn(() => {
    // un pid fraccionario = triángulo entre dos caminos distintos del rayo
    Discard(abs(vPid.sub(round(vPid))).greaterThan(0.01).or(vPid.greaterThan(8000)))
    const sa = abs(dFdx(vSrc).x.mul(dFdy(vSrc).y).sub(dFdx(vSrc).y.mul(dFdy(vSrc).x)))
    const p = positionWorld.xz
    const la = abs(dFdx(p).x.mul(dFdy(p).y).sub(dFdx(p).y.mul(dFdy(p).x)))
    const E = min(sa.div(max(la, 1e-9)), u.maxE)
    return vec3(sp.w[0], sp.w[1], sp.w[2]).mul(u.color).mul(E).mul(vTrans).mul(u.gain)
  })()
  return m
}

const R = FLAT_RADIUS + 0.7 // semilado de la zona del suelo que recibe cáusticas

export function createCaustics({ renderer, lights, size = 1024 }) {
  const cam = new THREE.OrthographicCamera(-R, R, R, -R, 0.1, 20)
  cam.position.set(0, 10, 0)
  cam.up.set(0, 0, -1)
  cam.lookAt(0, 0, 0)
  cam.updateMatrixWorld()

  // una textura de fotones por luz. Luces y cristales son estáticos: se trazan una vez y el decal sólo las
  // modula (el parpadeo del fuego es una ganancia), así que el coste por frame es el de un quad.
  const sets = lights.map(({ lightPos, color, gain = 1, maxE = 40, res = 96, count = 14, dispersionScale = 1, wobble = 0.07, bands = 3, point = false }) => {
    const asU = (v) => v.isNode ? v : uniform(v)
    const u = { lightPos: asU(lightPos), color: asU(color), gain: uniform(1), maxE: uniform(maxE), wobble: uniform(wobble), dispersionScale, point }
    const scene = new THREE.Scene(), meshes = []
    scene.background = new THREE.Color(0x000000)
    const geometry = new THREE.PlaneGeometry(1, 1, res - 1, res - 1)
    for (const sp of spectrum(bands)) {
      const mesh = new THREE.InstancedMesh(geometry, makeMaterial(sp, u), Math.min(count, CRYSTALS.length))
      mesh.frustumCulled = false
      scene.add(mesh)
      meshes.push(mesh)
    }
    const mkRT = () => new THREE.RenderTarget(size, size, { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false })
    return { u, scene, meshes, rt: mkRT(), back: null, mkRT, step: 0, tex: null, strength: uniform(gain) }
  })

  // decal: las texturas de fotones sobre el suelo, con un filtro de 9 muestras para quitar el grano
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending })
  m.colorNode = Fn(() => {
    // Decal en espacio de pantalla: el plano sólo marca qué píxeles mirar. El punto que recibe la luz es el de la
    // escena real en ese píxel (mismo rayo de vista, profundidad del pase principal), y sólo cuenta si está a la
    // altura del suelo y es roca: cristales y agua escriben
    // albedo negro en el MRT, así que nunca reciben cáusticas aunque estén a esa altura.
    const hitW = cameraWorldMatrix.mul(vec4(positionView.mul(passes.meshViewZ.div(positionView.z)), 1)).xyz
    const dy = hitW.y.sub(FLOOR_Y)
    const rockD = passes.meshDiffuse.rgb
    const onFloor = smoothstep(-0.035, -0.015, dy).mul(smoothstep(0.05, 0.02, dy)).mul(smoothstep(0.012, 0.03, max(rockD.r, max(rockD.g, rockD.b))))
    const p = hitW.xz
    const uvc = vec2(p.x.div(2 * R).add(0.5), p.y.div(2 * R).add(0.5))
    const e = 1.4 / size
    const sum = vec3(0).toVar()
    for (const set of sets) {
      const tex = set.tex = texture(set.rt.texture)
      for (const [dx, dy, w] of [[0, 0, 4], [1, 0, 2], [-1, 0, 2], [0, 1, 2], [0, -1, 2], [1, 1, 1], [-1, 1, 1], [1, -1, 1], [-1, -1, 1]]) {
        sum.addAssign(tex.sample(uvc.add(vec2(dx * e, dy * e))).rgb.mul(set.strength).mul(w / 16))
      }
    }
    const range = smoothstep(FLAT_RADIUS + 0.5, FLAT_RADIUS - 0.5, length(p))
    return sum.mul(range).mul(onFloor)
  })()
  const decal = new THREE.Mesh(new THREE.PlaneGeometry(2 * R, 2 * R), m)
  decal.rotation.x = -Math.PI / 2
  decal.position.y = FLOOR_Y
  decal.layers.set(OVERLAY_LAYER)

  // sin argumento se trazan todas; con índice, sólo esa luz
  function bake(only = -1) {
    const prev = renderer.getRenderTarget()
    sets.forEach((set, i) => { if (only < 0 || only === i) { renderer.setRenderTarget(set.rt); renderer.render(set.scene, cam) } })
    renderer.setRenderTarget(prev)
  }
  // Trazado repartido: una muestra espectral por llamada sobre una textura trasera, que se intercambia con la visible
  // al completar la vuelta. Así volver a trazar el cielo (9 muestras) nunca cuesta más que una por frame.
  function bakeStep(i) {
    const set = sets[i]
    set.back ??= set.mkRT()
    const prev = renderer.getRenderTarget(), auto = renderer.autoClear
    set.meshes.forEach((m, k) => { m.visible = k === set.step })
    renderer.autoClear = set.step === 0
    renderer.setRenderTarget(set.back)
    renderer.render(set.scene, cam)
    renderer.setRenderTarget(prev)
    renderer.autoClear = auto
    set.meshes.forEach((m) => { m.visible = true })
    if (++set.step < set.meshes.length) return false
    set.step = 0
    const front = set.back; set.back = set.rt; set.rt = front
    set.tex.value = front.texture
    return true
  }
  return { decal, bake, bakeStep, sets }
}
