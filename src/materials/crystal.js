import * as THREE from 'three/webgpu'
import {
  Fn, Loop, If, Break, float, vec2, vec3, vec4, int, attribute, uniformArray, uniform, positionWorld, cameraPosition, normalLocal,
  dot, cross, normalize, reflect, refract, max, min, exp, pow, abs, sqrt, mix, smoothstep, sin, cos, fract, log, length, clamp,
  mx_noise_float, pmremTexture, viewportSharedTexture, cameraProjectionMatrix, cameraViewMatrix, mrt, varying, select, step,
} from 'three/tsl'
import { SIDE, BOTTOM, VEC4_PER_CRYSTAL, crystalVec4s, CRYSTALS } from '../scene/crystalData.js'
import { SKY_POS, SKY_TARGET } from '../scene/lights.js'
import { FIRE_POS } from '../scene/layout.js'
import { quality } from '../quality.js'
import { fairyRT } from '../fx/overlay.js'
import { texture } from 'three/tsl'

// Material de los cristales. Misma idea que el DiamondPlugin de WebGi (rayos que rebotan dentro de la gema con
// reflexión interna total, dispersión por canal y absorción), pero aquí la geometría interior es exacta: cada
// cristal es un poliedro convexo de 13 planos y el rayo se interseca analíticamente en espacio local.
//  - transmisión: lo que sale del cristal se lee del fondo real (viewportSharedTexture, con distorsión) y del PMREM
//    vivo de la cueva; aberración cromática = un IOR por canal
//  - interior: fracturas planas con irisación, velos lechosos hacia la base, estrías de crecimiento en las caras
//  - color: absorción de Beer-Lambert por canal según la distancia recorrida dentro
//  - aristas: bisel analítico (distancia al plano vecino) que recoge reflejos y destellos; las aristas del fondo se
//    ven a través de las caras como líneas de luz
//  - fantasma: un cristal más pequeño dentro (fase de crecimiento anterior), velado y a parches
//  - el haz del cielo ilumina el interior sólo por donde pasa; los velos esmerilan el fondo que se ve a través

export const crystalData = uniformArray(crystalVec4s(), 'vec4')
// pulso mágico del hada, 2 vec4 por cristal: [punto de contacto (local), instante] [tinte anterior, brillo propio (0 en el cluster, >0 en los pequeños del corredor)]
export const crystalFx = uniformArray(CRYSTALS.flatMap((c) => [new THREE.Vector4(0, 0, 0, -100), new THREE.Vector4(c.color.r, c.color.g, c.color.b, c.glowK ?? 0)]), 'vec4')
export const crystalUniforms = {
  time: uniform(0),
  fairyPos: uniform(new THREE.Vector3(0, -50, 0)),
  fairyColor: uniform(new THREE.Color(0, 0, 0)),
  ior: uniform(1.55),
  dispersion: uniform(0.022),
  absorption: uniform(1.15),
  veil: uniform(0.4),
  sparkle: uniform(26),
  cracks: uniform(1.0),
  skyColor: uniform(new THREE.Color(0xc4d8ff).multiplyScalar(2.2)),
  fireColor: uniform(new THREE.Color(0xff7b2e).multiplyScalar(5)),
  envBoost: uniform(1.6),
  bevel: uniform(0.022),
  phantom: uniform(0.26),
}

export const qrot = (q, v) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2))
export const qconj = (q) => vec4(q.xyz.negate(), q.w)

// lee los parámetros del cristal `id` (nodo int)
export function readCrystal(id) {
  const b = id.mul(VEC4_PER_CRYSTAL)
  const c0 = crystalData.element(b).toVar(), q = crystalData.element(b.add(1)).toVar()
  const c2 = crystalData.element(b.add(2)).toVar(), c3 = crystalData.element(b.add(3)).toVar(), c4 = crystalData.element(b.add(4)).toVar()
  const sT = c3.w, cT = sqrt(float(1).sub(sT.mul(sT))).toVar()
  const d = [c2.x, c2.y, c2.z, c3.x, c3.y, c3.z], H = c2.w
  const planes = []
  for (let i = 0; i < 6; i++) {
    const [ca, sa] = SIDE[i]
    planes.push({ n: vec3(ca, 0, sa), d: d[i] })
    planes.push({ n: vec3(cT.mul(ca), sT, cT.mul(sa)).toVar(), d: cT.mul(d[i]).add(sT.mul(H)).toVar() })
  }
  planes.push({ n: vec3(0, -1, 0), d: float(BOTTOM) })
  return { origin: c0.xyz, seed: c0.w, q, H, color: c4.xyz, radius: c4.w, planes }
}

// primer plano por el que el rayo (o, dir) sale del poliedro
export function exitHit(planes, o, dir) {
  const t = float(1e6).toVar(), n = vec3(0, 1, 0).toVar(), idx = float(0).toVar()
  planes.forEach((p, k) => {
    const dn = dot(p.n, dir).toVar()
    If(dn.greaterThan(1e-5), () => {
      const ti = p.d.sub(dot(p.n, o)).div(dn).toVar()
      If(ti.lessThan(t), () => { t.assign(ti); n.assign(p.n); idx.assign(k) })
    })
  })
  return { t, n, idx }
}
// último plano por el que un rayo exterior entra
export function enterHit(planes, o, dir) {
  const t = float(-1e6).toVar(), n = vec3(0, 1, 0).toVar(), idx = float(0).toVar()
  planes.forEach((p, k) => {
    const dn = dot(p.n, dir).toVar()
    If(dn.lessThan(-1e-5), () => {
      const ti = p.d.sub(dot(p.n, o)).div(dn).toVar()
      If(ti.greaterThan(t), () => { t.assign(ti); n.assign(p.n); idx.assign(k) })
    })
  })
  return { t, n, idx }
}

const tint0 = (col) => normalize(col.add(0.05)).mul(1.6)
const schlick = (cosT, f0) => f0.add(float(1).sub(f0).mul(pow(clamp(float(1).sub(cosT), 0, 1), 5)))
const hash1 = (x) => fract(sin(x).mul(43758.5453))

export function makeCrystalMaterial({ envTexture, column }) {
  const U = crystalUniforms
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true })
  const vId = varying(attribute('cId', 'float'))
  const env = (dirW, rough = 0) => pmremTexture(envTexture, dirW, float(rough)).rgb.mul(U.envBoost)

  m.colorNode = Fn(() => {
    const c = readCrystal(int(vId.add(0.5)))
    const qi = qconj(c.q).toVar()
    const toL = (v) => qrot(qi, v), toW = (v) => qrot(c.q, v)
    const pW = positionWorld
    const vW = normalize(pW.sub(cameraPosition)).toVar()
    const pL = toL(pW.sub(c.origin)).toVar()
    const vL = toL(vW).toVar()
    const nG = toL(normalLocal).toVar() // normal exacta de la cara

    // pulso mágico: un frente esférico sale del punto que tocó el hada y recorre el cristal; por delante queda el
    // tinte viejo, por detrás el nuevo, y el propio frente brilla y chisporrotea
    const fxB = int(vId.add(0.5)).mul(2)
    const fx0 = crystalFx.element(fxB).toVar(), fx1 = crystalFx.element(fxB.add(1)).toVar()
    // los del corredor están a oscuras: reciben mucha menos luz de la sala y, a cambio, tienen un resplandor propio
    const own = fx1.w, lit = float(1).sub(own.mul(0.4))
    const ownGlow = tint0(c.color).mul(own).mul(sin(U.time.mul(0.9).add(c.seed)).mul(0.25).add(0.75)).mul(0.1)
    const age = U.time.sub(fx0.w).toVar(), front = age.mul(1.35), fxD = length(pL.sub(fx0.xyz)).toVar()
    const passed = smoothstep(front, front.sub(0.35), fxD).toVar()
    const tint = mix(fx1.xyz, c.color, passed).toVar()
    const band = exp(pow(fxD.sub(front).div(0.13), 2).negate()).mul(exp(age.mul(0.55).negate()))
    const shimmer = mx_noise_float(pL.mul(34).add(vec3(0, U.time.mul(2.5), 0))).mul(0.5).add(0.6)
    const hot = normalize(c.color.add(0.05)).mul(1.7) // el tinte nuevo, saturado
    const magic = hot.mul(band.mul(2.6).mul(shimmer).add(passed.mul(exp(age.mul(0.9).negate())).mul(0.55))).toVar()
    const fv = U.fairyPos.sub(pW)
    const fairyL = U.fairyColor.div(dot(fv, fv).mul(7).add(0.12)).toVar() // el hada baña lo que tiene cerca

    // estrías de crecimiento (horizontales en las caras del prisma) y una ligera ondulación de la superficie
    const prism = smoothstep(0.3, 0.05, abs(nG.y))
    const stria = sin(pL.y.mul(140).add(mx_noise_float(pL.mul(vec3(3, 30, 3)).add(c.seed)).mul(6))).mul(0.014).mul(prism)
      .mul(smoothstep(-0.1, 0.5, mx_noise_float(pL.mul(vec3(2, 7, 2)).add(c.seed.mul(1.3)))))
    const wob = vec3(
      mx_noise_float(pL.mul(5.5).add(c.seed)), mx_noise_float(pL.mul(5.5).add(c.seed.add(17))), mx_noise_float(pL.mul(5.5).add(c.seed.add(41))),
    ).mul(0.028)
    const n0 = normalize(nG.add(vec3(0, stria, 0)).add(wob)).toVar()
    // bisel: cerca de una arista la normal gira hacia la cara vecina (chaflán). Es lo que hace brillar el contorno
    // de cada cara; el ancho varía un poco a lo largo de la arista, como un canto ligeramente mellado.
    const bS = float(1e3).toVar(), bN = vec3(0, 1, 0).toVar()
    c.planes.slice(0, 12).forEach((p) => {
      const sK = p.d.sub(dot(p.n, pL)).add(step(0.99, dot(p.n, nG)).mul(1e3)).toVar()
      If(sK.lessThan(bS), () => { bS.assign(sK); bN.assign(p.n) })
    })
    const bevW = c.radius.mul(U.bevel).mul(mx_noise_float(pL.mul(11).add(c.seed.mul(2))).mul(0.45).add(1))
    const bev = smoothstep(bevW, bevW.mul(0.12), bS).toVar()
    n0.assign(normalize(mix(n0, normalize(nG.add(bN)), bev.mul(0.88))))

    const toSky = normalize(vec3(SKY_POS.x, SKY_POS.y, SKY_POS.z).sub(pW)).toVar()
    const beamAxis = normalize(vec3(SKY_POS.x - SKY_TARGET.x, SKY_POS.y - SKY_TARGET.y, SKY_POS.z - SKY_TARGET.z))
    const inBeam = smoothstep(0.9905, 0.9955, dot(toSky, beamAxis)).toVar()
    const f0 = pow(U.ior.sub(1).div(U.ior.add(1)), 2)
    const cosI = max(dot(n0, vL).negate(), 0)
    const F = schlick(cosI, f0).toVar()
    // las fuentes de luz vistas directamente (reflejadas en una cara o refractadas a través del cristal): son los
    // destellos que se encienden y apagan al moverse la cámara. El PMREM las emborrona, así que van analíticas.
    const firePos = vec3(FIRE_POS.x, FIRE_POS.y + 0.55, FIRE_POS.z)
    const toFire = firePos.sub(pW).toVar()
    const fireAtt = float(1).div(dot(toFire, toFire).add(0.5)).toVar()
    const fireDirN = normalize(toFire).toVar()
    const fairyDirN = normalize(fv).toVar(), fairyAtt = float(1).div(dot(fv, fv).mul(2).add(0.2)).toVar()
    const lobes = (d) => U.skyColor.mul(inBeam).mul(pow(max(dot(d, toSky), 0), 900)).mul(U.sparkle)
      .add(U.fireColor.mul(fireAtt).mul(pow(max(dot(d, fireDirN), 0), 70)).mul(U.sparkle.mul(0.35)))
      .add(U.fairyColor.mul(fairyAtt).mul(pow(max(dot(d, fairyDirN), 0), 260)).mul(U.sparkle.mul(1.4)))
    const rW = toW(reflect(vL, n0)).toVar()
    const reflection = env(rW, 0.03).add(lobes(rW))

    // absorción por canal: la distancia de referencia escala con el tamaño del cristal
    const sigma = log(max(tint, vec3(0.02))).negate().mul(U.absorption).div(c.radius.mul(5)).toVar()

    // luz que hay dentro para los velos: la columna de sondas + el haz del cielo + la fogata
    const fd = pW.sub(vec3(FIRE_POS.x, FIRE_POS.y + 0.5, FIRE_POS.z))
    const innerBase = column.getIrradianceAt(pW, toW(n0)).mul(0.6)
      .add(U.fireColor.div(dot(fd, fd).add(1))).add(fairyL.mul(3)).add(magic.mul(2)).toVar()

    // fracturas: dos planos por cristal, orientación y posición a partir de la semilla
    const crackN = [0, 1].map((k) => {
      const a = hash1(c.seed.mul(1.7 + k * 3.1)).mul(6.283), e = hash1(c.seed.mul(5.3 + k * 2.3)).mul(1.1).sub(0.55)
      return normalize(vec3(cos(a).mul(cos(e)), sin(e).add(k === 0 ? 0.9 : -0.2), sin(a).mul(cos(e)))).toVar()
    })
    const crackD = [0, 1].map((k) => crackN[k].y.mul(c.H.mul(hash1(c.seed.mul(9.1 + k * 4.7)).mul(0.6).add(0.2))).toVar())

    const dir = refract(vL, n0, float(1).div(U.ior)).toVar()
    const o = pL.sub(nG.mul(2e-4)).toVar()
    const through = vec3(1).toVar()
    const acc = vec3(0).toVar()

    Loop(quality.bounces, ({ i }) => {
      const hit = exitHit(c.planes, o, dir)
      const t = hit.t, n = hit.n
      const p1 = o.add(dir.mul(t)).toVar()

      // --- velos e inclusiones a lo largo del tramo (más densos hacia la base, casi nada en la punta)
      const mid = o.add(dir.mul(t.mul(0.5))).toVar()
      const hN = clamp(mid.y.div(c.H), 0, 1)
      // el haz del cielo dentro del cristal: se evalúa en el punto medio del tramo, así se ve por dónde lo atraviesa
      const midW = toW(mid).add(c.origin)
      const beamMid = smoothstep(0.9905, 0.9955, dot(normalize(vec3(SKY_POS.x, SKY_POS.y, SKY_POS.z).sub(midW)), beamAxis))
      const inner = innerBase.add(U.skyColor.mul(beamMid).mul(2.0)).toVar()
      const wisps = smoothstep(0.05, 0.75, mx_noise_float(mid.mul(vec3(9, 3.5, 9)).add(c.seed.mul(3))).mul(0.5).add(0.5)
        .mul(mx_noise_float(mid.mul(24).add(c.seed)).mul(0.35).add(0.75)))
      const dens = wisps.mul(mix(float(2.4), float(0.12), smoothstep(0.0, 0.75, hN))).add(0.05).mul(U.veil)
      const tau = dens.mul(t).mul(float(1.6).div(c.radius.mul(10)))
      const sc = float(1).sub(exp(tau.negate()))
      acc.addAssign(through.mul(sc).mul(inner).mul(mix(vec3(1), tint, 0.5)).mul(0.5))
      through.mulAssign(float(1).sub(sc.mul(0.85)))

      // --- fracturas internas: espejitos parciales con irisación de película delgada
      for (let k = 0; k < 2; k++) {
        const sa = dot(crackN[k], o).sub(crackD[k]), sb = dot(crackN[k], p1).sub(crackD[k])
        If(sa.mul(sb).lessThan(0), () => {
          const pc = o.add(dir.mul(t.mul(sa.div(sa.sub(sb))))).toVar()
          const nz = mx_noise_float(pc.mul(11).add(c.seed.mul(2 + k))).toVar()
          const mask = smoothstep(-0.05, 0.45, nz).mul(smoothstep(0.02, 0.25, pc.y.div(c.H))).mul(U.cracks)
          const cd = abs(dot(crackN[k], dir))
          const Fc = pow(float(1).sub(cd), 3).mul(0.75).add(0.1).mul(mask).toVar()
          const film = cos(vec3(0, 2.1, 4.2).add(cd.mul(9)).add(nz.mul(7))).mul(0.5).add(0.5)
          const glint = env(toW(reflect(dir, crackN[k])), 0.1).add(inner.mul(0.25))
          acc.addAssign(through.mul(Fc).mul(glint).mul(mix(vec3(1), film.mul(1.5), 0.65)))
          through.mulAssign(float(1).sub(Fc.mul(0.6)))
        })
      }

      If(i.equal(0), () => {
        // fantasma de crecimiento: el mismo poliedro a escala, velado a parches y más visible de canto
        const ph = hash1(c.seed.mul(3.7)).mul(0.2).add(0.5)
        const inP = c.planes.map((p) => ({ n: p.n, d: p.d.mul(ph) }))
        const hi = enterHit(inP, o, dir), ho = exitHit(inP, o, dir)
        If(hi.t.greaterThan(0).and(hi.t.lessThan(ho.t)).and(hi.t.lessThan(t)), () => {
          const pp = o.add(dir.mul(hi.t)).toVar()
          const pm = smoothstep(-0.25, 0.55, mx_noise_float(pp.mul(7).add(c.seed.mul(5))))
            .mul(smoothstep(0.08, 0.5, pp.y.div(c.H.mul(ph))))
            .mul(pow(float(1).sub(abs(dot(hi.n, dir))), 2).mul(0.8).add(0.2)).mul(U.phantom).toVar()
          acc.addAssign(through.mul(pm).mul(inner).mul(mix(vec3(1), tint, 0.4)))
          through.mulAssign(float(1).sub(pm.mul(0.55)))
        })
        // aristas del fondo vistas a través del cristal: una línea que recoge la luz de dentro
        const eS = float(1e3).toVar()
        c.planes.slice(0, 12).forEach((p) => { eS.assign(min(eS, p.d.sub(dot(p.n, p1)).add(step(0.99, dot(p.n, n)).mul(1e3)))) })
        const line = smoothstep(c.radius.mul(0.02), 0, eS).mul(0.3).toVar()
        acc.addAssign(through.mul(line).mul(inner.mul(0.22).add(lobes(toW(reflect(dir, n))).mul(0.5))))
        through.mulAssign(float(1).sub(line.mul(0.6)))
      })

      through.mulAssign(exp(sigma.mul(t).negate()))

      // la base enterrada: roca clara y lechosa, el rayo muere ahí
      If(n.y.lessThan(-0.9), () => {
        acc.addAssign(through.mul(inner).mul(vec3(0.35, 0.33, 0.3)))
        through.assign(vec3(0))
        Break()
      })

      // --- salida: reflexión interna total o refracción con dispersión
      const nIn = n.negate()
      const dG = refract(dir, nIn, U.ior).toVar()
      If(dot(dG, dG).greaterThan(0.5), () => {
        const Fr = schlick(dot(dir, n), f0).toVar()
        const dR = refract(dir, nIn, U.ior.sub(U.dispersion))
        const dB = refract(dir, nIn, U.ior.add(U.dispersion))
        const wG = toW(dG).toVar()
        const wR = toW(select(dot(dR, dR).greaterThan(0.5), dR, dG)).toVar()
        const wB = toW(select(dot(dB, dB).greaterThan(0.5), dB, dG)).toVar()
        const rad = env(wG).toVar()
        If(i.equal(0), () => { rad.assign(vec3(env(wR).r, rad.g, env(wB).b)) })
        rad.addAssign(vec3(lobes(wR).r, lobes(wG).g, lobes(wB).b))
        // primera salida mirando hacia delante: se ve el fondo real, desplazado por la refracción (un uv por canal)
        If(i.equal(0).and(dot(wG, vW).greaterThan(0.35)), () => {
          const exitW = toW(p1).add(c.origin).toVar()
          const proj = (w) => {
            const clip = cameraProjectionMatrix.mul(cameraViewMatrix).mul(vec4(exitW.add(w.mul(1.4)), 1))
            return clip.xy.div(clip.w).mul(vec2(0.5, -0.5)).add(0.5)
          }
          const uR = proj(wR), uG = proj(wG).toVar(), uB = proj(wB)
          const edge = min(min(uG.x, uG.y), min(float(1).sub(uG.x), float(1).sub(uG.y)))
          const back = vec3(viewportSharedTexture(uR).r, viewportSharedTexture(uG).g, viewportSharedTexture(uB).b).toVar()
          // donde el tramo cruza velos densos el fondo se ve esmerilado (4 muestras en cruz)
          const fr = sc.mul(0.022)
          const frost = viewportSharedTexture(uG.add(vec2(fr, 0))).rgb.add(viewportSharedTexture(uG.sub(vec2(fr, 0))).rgb)
            .add(viewportSharedTexture(uG.add(vec2(0, fr.mul(1.78)))).rgb).add(viewportSharedTexture(uG.sub(vec2(0, fr.mul(1.78)))).rgb).mul(0.25)
          back.assign(mix(back, frost, clamp(sc.mul(2.2), 0, 1)))
          rad.assign(mix(rad, back, smoothstep(0.0, 0.06, edge).mul(0.85)))
          // el hada, si está detrás de este punto del cristal: su imagen refractada, con la misma aberración cromática
          const behind = smoothstep(-0.05, 0.12, length(U.fairyPos.sub(cameraPosition)).sub(length(pW.sub(cameraPosition))))
          const fT = texture(fairyRT.texture)
          rad.addAssign(vec3(fT.sample(uR).r, fT.sample(uG).g, fT.sample(uB).b).mul(behind).mul(smoothstep(0.0, 0.04, edge)).mul(1.5))
        })
        acc.addAssign(through.mul(float(1).sub(Fr)).mul(rad))
        through.mulAssign(Fr)
      })
      If(max(through.x, max(through.y, through.z)).lessThan(0.015), () => { Break() })
      dir.assign(reflect(dir, n))
      o.assign(p1.sub(n.mul(2e-4)))
    })
    // energía que sigue rebotando dentro: se aproxima con el entorno difuso
    acc.addAssign(through.mul(env(toW(dir), 0.35)).mul(0.6))

    return vec4(reflection.mul(F).add(acc.mul(float(1).sub(F))).mul(lit).add(ownGlow.mul(pow(float(1).sub(cosI), 2).mul(1.6).add(0.3)).add(acc.mul(own).mul(0.8))).add(magic).add(fairyL.mul(F.add(0.15))), 1)
  })()

  m.mrtNode = mrt({ diffuseColor: vec4(0, 0, 0, 1) })
  return m
}
