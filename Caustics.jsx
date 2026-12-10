import * as THREE from 'three/webgpu'
import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import { useControls } from 'leva'
import {
  uniform, uv, positionWorld, dFdx, dFdy, abs, max, min, vec2, vec3, float, select, sqrt, sin, cos, atan,
  exp, normalize, dot, refract, varying, Discard, round, Fn, time,
} from 'three/tsl'
import { shared } from '../shared.js'
import { INNER_PROFILE, SCALE } from './Pint.jsx'
import { COUNTER } from './Floor.jsx'

// Cáusticas por trazado de luz en GPU (método "photon mesh" de glasslight):
// cada vértice de una grilla es un rayo del sol real (la directionalLight). El vertex shader lo refracta
// por la cerveza (entra por pared o superficie, sale por pared o fondo) con Fresnel, absorción por canal
// y dispersión (IOR por canal), y lo apoya en la mesada. La energía por píxel = área de origen / área de
// llegada (derivadas de pantalla). Un mesh por canal R/G/B, mezcla aditiva.
// shortcut: sin desenfoque por tamaño angular del sol ni rebotes internos (TIR se descarta); render a textura + blur si hace falta.

// perfil interno en unidades de mundo
const PROF = INNER_PROFILE.map(([r, y]) => [r * SCALE, y * SCALE])
const Y_BOTTOM = PROF[0][1]
const Y_TOP = PROF[PROF.length - 1][1]
const R_MAX = Math.max(...PROF.map((p) => p[0]))

// radio y pendiente dr/dy del perfil (lineal por tramos, desenrollado en nodos)
function radiusAt(y) {
  let r = float(PROF[0][0]), k = float(0)
  for (let i = 1; i < PROF.length; i++) {
    const [r0, y0] = PROF[i - 1], [r1, y1] = PROF[i]
    const ki = (r1 - r0) / Math.max(1e-6, y1 - y0)
    const c = y.greaterThan(y0)
    r = select(c, y.sub(y0).mul(ki).add(r0), r)
    k = select(c, float(ki), k)
  }
  return { r, k }
}
// intersección con la pared de radio variable: raíz near/far del círculo, refinada con r(y)
function hitWall(o, d, c, far) {
  const px = o.x.sub(c.x), pz = o.z.sub(c.z)
  const a = max(d.x.mul(d.x).add(d.z.mul(d.z)), 1e-6)
  const b = px.mul(d.x).add(pz.mul(d.z))
  const pp = px.mul(px).add(pz.mul(pz))
  let r = float(R_MAX), t, disc
  for (let it = 0; it < 3; it++) {
    disc = b.mul(b).sub(a.mul(pp.sub(r.mul(r))))
    const s = sqrt(max(disc, 0))
    t = b.negate().add(far ? s : s.negate()).div(a)
    r = radiusAt(o.y.add(d.y.mul(t))).r
  }
  return { t, ok: disc.greaterThanEqual(0) }
}
// dieléctrico no polarizado (fresnelU de glasslight)
function fresnel(ci, eta) {
  const st2 = eta.mul(eta).mul(float(1).sub(ci.mul(ci)))
  const ct = sqrt(max(float(1).sub(st2), 0))
  const rs = eta.mul(ci).sub(ct).div(eta.mul(ci).add(ct))
  const rp = ci.sub(eta.mul(ct)).div(ci.add(eta.mul(ct)))
  return select(st2.greaterThanEqual(1), float(1), rs.mul(rs).add(rp.mul(rp)).mul(0.5))
}
function wallNormal(p, c, u) {
  const dx = p.x.sub(c.x), dz = p.z.sub(c.z)
  const rr = max(sqrt(dx.mul(dx).add(dz.mul(dz))), 1e-4)
  const th = atan(dz, dx)
  // ondulación del vidrio soplado + gotas (uWavy de glasslight) + olas del líquido → filamentos vivos
  const w = sin(th.mul(23).add(p.y.mul(7))).mul(0.025)
    .add(sin(th.mul(61).sub(p.y.mul(19)).add(time.mul(0.7))).mul(0.012)).mul(u.wavy)
    .add(sin(th.mul(9).add(time.mul(3))).mul(u.wave))
  const nx = dx.div(rr), nz = dz.div(rr), ct = cos(w), st = sin(w)
  return normalize(vec3(nx.mul(ct).sub(nz.mul(st)), radiusAt(p.y).k.negate(), nz.mul(ct).add(nx.mul(st))))
}

function makeMaterial(ch, u) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  const n = u.ior.add(u.dispersion.mul(ch - 1)) // R < G < B
  const sigma = [u.sigma.x, u.sigma.y, u.sigma.z][ch]
  const d = u.dir, c = u.center, top = u.top

  // origen del rayo en el plano del haz
  const s = uv().x.mul(2).sub(1).mul(R_MAX + 0.01)
  const tv = uv().y.mul(2).sub(1).mul(u.halfV)
  const o = u.mid.add(u.e1.mul(s)).add(u.e2.mul(tv)).sub(d.mul(5))

  // --- entrada: superficie o pared
  const tTop = top.sub(o.y).div(min(d.y, -1e-5))
  const pTop = o.add(d.mul(tTop))
  const topR = radiusAt(top).r
  const viaTop = d.y.lessThan(0).and(vec2(pTop.x.sub(c.x), pTop.z.sub(c.z)).length().lessThan(topR))
  const nTop = normalize(vec3(sin(pTop.x.mul(31).add(time.mul(4))).mul(u.wave).mul(-3), 1, sin(pTop.z.mul(27).sub(time.mul(3.4))).mul(u.wave).mul(-3)))
  const hw = hitWall(o, d, c, false)
  const pWall = o.add(d.mul(hw.t))
  const wallOk = hw.ok.and(pWall.y.greaterThan(Y_BOTTOM)).and(pWall.y.lessThan(top))
  const p1 = select(viaTop, pTop, pWall)
  const n1 = select(viaTop, nTop, wallNormal(pWall, c, u))
  const ci1 = max(dot(n1, d).negate(), 0)
  const F1 = select(viaTop, float(1).sub(float(1).sub(fresnel(ci1, float(1).div(n))).mul(exp(u.foam.mul(-25)))), fresnel(ci1, float(1).div(n)))
  const dIn = refract(d, n1, float(1).div(n))
  const ok1 = viaTop.or(wallOk).and(dot(dIn, dIn).greaterThan(0.5))

  // --- salida: pared opuesta o fondo
  const o2 = p1.add(dIn.mul(1e-4))
  const hw2 = hitWall(o2, dIn, c, true)
  const tb = float(Y_BOTTOM).sub(o2.y).div(min(dIn.y, -1e-5))
  const viaBottom = dIn.y.lessThan(0).and(hw2.ok.not().or(tb.lessThan(hw2.t)))
  const len = select(viaBottom, tb, hw2.t)
  const q = o2.add(dIn.mul(len))
  const n2 = select(viaBottom, vec3(0, -1, 0), wallNormal(q, c, u))
  const dOut = refract(dIn, n2.negate(), n)
  const F2 = fresnel(max(dot(n2, dIn), 0), n)
  const ok = ok1.and(viaBottom.or(hw2.ok.and(q.y.lessThan(top)))).and(dot(dOut, dOut).greaterThan(0.5)).and(dOut.y.lessThan(-1e-4))

  // --- a la mesada (y = 0); el fondo de vidrio grueso sólo desplaza el rayo (planos paralelos)
  const land = q.xz.add(dOut.xz.mul(q.y.negate().div(min(dOut.y, -1e-4))))
  const scaled = c.xz.add(land.sub(c.xz).mul(u.scale))
  // 0.92: dos caras de vidrio fino que el rayo también cruza
  const trans = float(1).sub(F1).mul(float(1).sub(F2)).mul(exp(sigma.mul(len).negate())).mul(0.92)
  const pid = select(viaTop, float(0), float(2)).add(select(viaBottom, float(1), float(0)))

  m.positionNode = select(ok, vec3(scaled.x, 0.002, scaled.y), vec3(c.x, -10, c.z))
  const vPid = varying(select(ok, pid, float(10)))
  const vTrans = varying(trans)
  const vSrc = varying(vec2(s, tv))

  // energía = área del haz de origen / área en la mesada; un pid fraccionario = triángulo entre caminos distintos
  m.colorNode = Fn(() => {
    Discard(abs(vPid.sub(round(vPid))).greaterThan(0.01).or(vPid.greaterThan(5)))
    // la luz sólo cae sobre el tablero de la barra
    Discard(abs(positionWorld.x.sub(COUNTER.cx)).greaterThan(COUNTER.w / 2).or(abs(positionWorld.z.sub(COUNTER.cz)).greaterThan(COUNTER.d / 2)))
    const sa = abs(dFdx(vSrc).x.mul(dFdy(vSrc).y).sub(dFdx(vSrc).y.mul(dFdy(vSrc).x)))
    const p = positionWorld.xz
    const la = abs(dFdx(p).x.mul(dFdy(p).y).sub(dFdx(p).y.mul(dFdy(p).x)))
    const E = min(sa.div(max(la, 1e-10)), u.maxE)
    const mask = vec3(ch === 0 ? 1 : 0, ch === 1 ? 1 : 0, ch === 2 ? 1 : 0)
    return mask.mul(u.sun).mul(E).mul(vTrans).mul(u.gain)
  })()
  m.polygonOffset = true
  m.polygonOffsetFactor = -2
  return m
}

export function Caustics() {
  const C = useControls('Cáusticas', {
    enabled: { value: true, label: 'activar' },
    resolution: { value: 512, options: { '128': 128, '192': 192, '256': 256, '384': 384, '512': 512, '1024': 1024 }, label: 'resolución (rayos)' },
    gain: { value: 1.34, min: 0, max: 3, label: 'intensidad' },
    maxE: { value: 57, min: 2, max: 120, label: 'brillo máx foco' },
    scale: { value: 0.42, min: 0.3, max: 2.5, label: 'escala' },
    ior: { value: 1.31, min: 1.1, max: 1.6, step: 0.001, label: 'IOR cerveza' },
    dispersion: { value: 0.0045, min: 0, max: 0.04, step: 0.0005, label: 'dispersión' },
    absorption: { value: 0.49, min: 0.05, max: 2, label: 'transparencia (dist)' },
    wavy: { value: 0.76, min: 0, max: 4, label: 'ondulación vidrio' },
    waves: { value: 3.35, min: 0, max: 5, label: 'olas líquido' },
  }, { collapsed: true })

  const u = useMemo(() => ({
    dir: uniform(new THREE.Vector3(0, -1, 0)), e1: uniform(new THREE.Vector3()), e2: uniform(new THREE.Vector3()),
    mid: uniform(new THREE.Vector3()), center: uniform(new THREE.Vector3()), halfV: uniform(1), top: uniform(1),
    sun: uniform(new THREE.Color()), gain: uniform(0.35), maxE: uniform(25), scale: uniform(1),
    ior: uniform(1.333), dispersion: uniform(0.0045), sigma: uniform(new THREE.Vector3(1, 1, 1)),
    wavy: uniform(1), wave: uniform(0), foam: uniform(0),
  }), [])
  const materials = useMemo(() => [0, 1, 2].map((ch) => makeMaterial(ch, u)), [u])
  const geometry = useMemo(() => new THREE.PlaneGeometry(1, 1, C.resolution - 1, C.resolution - 1), [C.resolution])

  useEffect(() => () => geometry.dispose(), [geometry])
  const tmp = useMemo(() => ({ tp: new THREE.Vector3(), d: new THREE.Vector3(), up: new THREE.Vector3(0, 1, 0) }), [])

  useFrame(() => {
    const light = shared.sunLight
    const ps = shared.pint
    const on = C.enabled && light && ps.visible && !ps.falling && ps.surface > Y_BOTTOM + 0.02
    materials.forEach((m) => { m.visible = !!on })
    if (!on) return
    // dirección real del sol de la escena (posición de la luz → su target)
    light.target.getWorldPosition(tmp.tp)
    const d = tmp.d.copy(tmp.tp).sub(light.position).normalize()
    u.dir.value.copy(d)
    u.e1.value.crossVectors(d, tmp.up).normalize()
    u.e2.value.crossVectors(u.e1.value, d).normalize()
    const top = Math.min(ps.surface, Y_TOP)
    u.top.value = top
    u.center.value.set(ps.pos.x, 0, ps.pos.z)
    u.mid.value.set(ps.pos.x, top * 0.5, ps.pos.z)
    u.halfV.value = top * 0.5 + R_MAX + 0.05
    u.sun.value.copy(light.color).multiplyScalar(light.intensity)
    u.gain.value = C.gain
    u.maxE.value = C.maxE
    u.scale.value = C.scale
    u.ior.value = C.ior
    u.dispersion.value = C.dispersion
    u.wavy.value = C.wavy
    u.wave.value = Math.min(0.02 + (ps.waveAmp || 0) * 2, 0.15) * 0.3 * C.waves
    u.foam.value = ps.foam || 0
    const beer = shared.causticColor.value // absorción por canal a partir del color de la cerveza
    u.sigma.value.set(beer.r, beer.g, beer.b).max(tmp.tp.setScalar(0.02))
    u.sigma.value.set(-Math.log(u.sigma.value.x), -Math.log(u.sigma.value.y), -Math.log(u.sigma.value.z)).divideScalar(C.absorption)
  })

  return materials.map((m, i) => <mesh key={i} geometry={geometry} material={m} frustumCulled={false} renderOrder={3} />)
}
