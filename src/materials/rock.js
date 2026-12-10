import * as THREE from 'three/webgpu'
import {
  texture, positionWorld, normalWorldGeometry, cameraViewMatrix, vec2, vec3, float, abs, pow, mix, smoothstep, max, min,
  normalize, atan, time, uniform, sin, clamp, length, Fn, attribute, cross, step,
} from 'three/tsl'
import { noiseTextures } from '../lib/noiseTex.js'
import { PUDDLES, WATER_LEVEL } from '../scene/layout.js'

// Roca de cueva mojada. Todo procedural con dos texturas de ruido tileables:
//  - triplanar para albedo/normal/roughness de la roca
//  - agua que corre por los muros: canales verticales (máscara estática) por los que baja una lámina con
//    normales animadas en dos capas y roughness propia; el agua oscurece y satura la roca
// El fbm y las máscaras siguen las recetas de shader-skills (noise.glsl / water.glsl), llevadas a TSL con texturas.

export const rockUniforms = {
  flowSpeed: uniform(0.32),
  wetness: uniform(1),
}

const unpack = (s) => s.xy.mul(2).sub(1)

export function makeRockMaterial({ wet = 0, wallFlow = true, corridor = false, cut = null, doubleSide = false } = {}) {
  const { rock, flow } = noiseTextures()
  const m = new THREE.MeshStandardNodeMaterial({ metalness: 0 })

  const P = positionWorld
  const N = normalWorldGeometry
  const w = pow(abs(N), vec3(4))
  const tw = w.div(w.x.add(w.y).add(w.z))

  // --- triplanar de la roca a dos escalas
  const tri = (scale) => {
    const p = P.mul(scale)
    const sx = texture(rock, p.zy), sy = texture(rock, p.xz), sz = texture(rock, p.xy)
    const nx = unpack(sx), ny = unpack(sy), nz = unpack(sz)
    const n = vec3(0, nx.y, nx.x).mul(tw.x).add(vec3(ny.x, 0, ny.y).mul(tw.y)).add(vec3(nz.x, nz.y, 0).mul(tw.z))
    const h = sx.b.mul(tw.x).add(sy.b.mul(tw.y)).add(sz.b.mul(tw.z))
    const f = sx.a.mul(tw.x).add(sy.a.mul(tw.y)).add(sz.a.mul(tw.z))
    return { n, h, f }
  }
  const A = tri(0.22), B = tri(1.15)
  const rockN = A.n.mul(1.1).add(B.n.mul(0.75))
  const height = A.h.mul(0.65).add(B.h.mul(0.35))

  // --- máscara de humedad
  const wallness = smoothstep(0.75, 0.25, abs(N.y)) // paredes
  // en la cueva los canales se reparten por el ángulo alrededor del centro; en el corredor, por los metros de eje
  const ang = corridor ? attribute('cAlong', 'float').div(9) : atan(P.z, P.x)
  // canales: ruido muy estirado en vertical, serpenteando un poco
  const chanUV = vec2(ang.mul(2.2).add(sin(P.y.mul(0.9)).mul(0.05)), P.y.mul(0.035))
  const chan = texture(flow, chanUV).b
  const streak = corridor ? max(smoothstep(0.4, 0.54, chan), attribute('cWet', 'float')).mul(wallness)
    : wallFlow ? smoothstep(0.46, 0.6, chan).mul(wallness) : float(0)
  // suelo húmedo alrededor de los charcos y en las zonas bajas
  let damp = float(0)
  for (const p of PUDDLES) {
    damp = max(damp, smoothstep(p.r * 1.9, p.r * 0.95, length(P.xz.sub(vec2(p.x, p.z)))))
  }
  damp = damp.mul(smoothstep(0.5, 0.9, N.y)).mul(smoothstep(0.45, -0.02, P.y.sub(WATER_LEVEL)))
  const cavity = smoothstep(0.55, 0.3, height) // el agua se queda en los huecos
  const wetMask = clamp(max(max(streak, damp.mul(cavity.mul(0.6).add(0.4))), float(wet)).mul(rockUniforms.wetness), 0, 1)

  // --- lámina que corre (sólo en los canales)
  const t = time.mul(rockUniforms.flowSpeed)
  const fuv = vec2(ang.mul(7.0), P.y.mul(0.55))
  const f1 = texture(flow, fuv.add(vec2(0, t)))
  const f2 = texture(flow, fuv.mul(vec2(1.9, 1.4)).add(vec2(0.37, t.mul(1.7))))
  const fn = unpack(f1).add(unpack(f2).mul(0.7))
  const tangent = corridor ? normalize(cross(N, vec3(0, 1, 0))) : normalize(vec3(P.z.negate(), 0, P.x))
  const flowN = tangent.mul(fn.x).add(vec3(0, 1, 0).mul(fn.y)).mul(streak).mul(1.15)
  const rivulet = smoothstep(0.52, 0.8, f1.b.mul(0.6).add(f2.b.mul(0.4))).mul(streak) // hilos más gruesos de agua

  // --- albedo
  const strata = sin(P.y.mul(2.6).add(A.h.mul(5))).mul(0.5).add(0.5)
  let col = mix(vec3(0.24, 0.225, 0.21), vec3(0.42, 0.39, 0.36), height)
  col = mix(col, vec3(0.36, 0.27, 0.19), strata.mul(0.3).mul(B.f)) // vetas ocres
  col = mix(col, vec3(0.42, 0.4, 0.36), smoothstep(0.72, 0.9, B.h).mul(0.5)) // depósitos de calcita
  col = mix(col, vec3(0.1, 0.13, 0.09), smoothstep(0.6, 0.95, A.f).mul(streak).mul(0.5)) // algo de verdín en los canales
  col = col.mul(mix(float(1), float(0.5), wetMask)) // la roca mojada es más oscura
  m.colorNode = col

  // --- roughness y normal
  const dryRough = mix(float(0.95), float(0.7), B.h)
  const wetRough = mix(float(0.3), float(0.1), max(rivulet, damp.mul(cavity)))
  m.roughnessNode = mix(dryRough, wetRough, wetMask)

  const nWorld = normalize(N.add(rockN.mul(mix(float(0.85), float(0.3), wetMask))).add(flowN))
  m.normalNode = nWorld.transformDirection(cameraViewMatrix)
  if (cut !== null) { // hueco de la unión corredor/cueva (atributo cCut por vértice)
    m.alphaTest = 0.5
    m.opacityNode = step(cut, attribute('cCut', 'float'))
  }
  if (doubleSide) {
    // Cueva y corredor son láminas sin grosor. Al salir del túnel la cámara ve por detrás los salientes de la pared
    // de la cueva: con una sola cara se veía el vacío a través de ellos. A doble cara se leen como roca maciza.
    // Las sombras siguen proyectándose con la cara trasera, como antes, para no añadir acné.
    m.side = THREE.DoubleSide
    m.shadowSide = THREE.BackSide
  }
  if (corridor) {
    m.aoNode = attribute('cDark', 'float')
    // el resplandor de los cristales en la roca; sobre el agua que corre se rompe en brillos que bajan con ella
    const glow = attribute('cGlow', 'vec3')
    m.emissiveNode = glow.mul(col.mul(3.2).add(0.06)).add(glow.mul(rivulet.mul(1.6).add(streak.mul(abs(fn.x)).mul(0.9))))
    m.envMapIntensity = 0.04
  }
  return m
}
