import * as THREE from 'three/webgpu'
import { vec3, float, time, texture, positionWorld, vec2, smoothstep, uv, length, mix, uniform } from 'three/tsl'
import { EasyFire, AdvectionMethod } from 'threejs-easyfire'
import { FIRE_POS } from './layout.js'
import { makeRockMaterial } from '../materials/rock.js'
import { noiseTextures } from '../lib/noiseTex.js'
import { vnoise3, mulberry32 } from '../lib/noiseCpu.js'
import { quality, params } from '../quality.js'

export const FIRE_LAYER = 10

// Fogata: piedras, leños carbonizados con brasas, y el fuego volumétrico de threejs-easyfire (fluido euleriano en
// compute shaders + raymarching). La resolución de las rejillas y los pasos de raymarching salen del nivel de calidad.
export function createCampfire({ renderer }) {
  const group = new THREE.Group()
  group.position.copy(FIRE_POS)
  const rng = mulberry32(5)
  const { rock } = noiseTextures()

  // piedras en anillo
  const stoneMat = makeRockMaterial({ wet: 0.05, wallFlow: false })
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + rng() * 0.3, s = 0.13 + rng() * 0.08
    const g = new THREE.IcosahedronGeometry(1, 2)
    const p = g.attributes.position
    for (let k = 0; k < p.count; k++) {
      const n = 1 + 0.28 * vnoise3(p.getX(k) * 1.6 + i * 9, p.getY(k) * 1.6, p.getZ(k) * 1.6)
      p.setXYZ(k, p.getX(k) * n, p.getY(k) * n * 0.7, p.getZ(k) * n)
    }
    g.computeVertexNormals()
    const m = new THREE.Mesh(g, stoneMat)
    m.scale.setScalar(s)
    m.position.set(Math.cos(a) * 0.52, s * 0.4, Math.sin(a) * 0.52)
    m.rotation.y = rng() * 6
    m.castShadow = m.receiveShadow = true
    group.add(m)
  }

  // leños: carbón con grietas incandescentes
  const logMat = new THREE.MeshBasicNodeMaterial()
  const bark = texture(rock, vec2(uv().x.mul(2), uv().y.mul(0.6)))
  const heat = smoothstep(0.75, 0.1, positionWorld.y.sub(FIRE_POS.y)) // más brasa abajo
  const pulse = texture(rock, uv().mul(1.5).add(vec2(0, time.mul(0.02)))).a
  logMat.colorNode = mix(vec3(0.02, 0.012, 0.008), vec3(0.16, 0.07, 0.03), bark.b).mul(heat.mul(0.8).add(0.35))
    .add(vec3(1, 0.22, 0.025).mul(smoothstep(0.5, 0.28, bark.b)).mul(heat).mul(pulse.mul(1.6).add(0.4)).mul(2.6))
  const logs = new THREE.Group()
  const logGeo = new THREE.CylinderGeometry(0.05, 0.065, 0.72, 9, 5)
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3
    const m = new THREE.Mesh(logGeo, logMat)
    m.position.set(Math.cos(a) * 0.2, 0.2, Math.sin(a) * 0.2)
    m.rotation.set(0, -a, 1.02, 'YXZ') // tipi: inclinados hacia el centro
    m.castShadow = true
    logs.add(m)
  }
  for (let i = 0; i < 2; i++) {
    const m = new THREE.Mesh(logGeo, logMat)
    m.position.set(0.05 - i * 0.12, 0.07, -0.08 + i * 0.2)
    m.rotation.set(Math.PI / 2, 0, 0.5 + i * 1.9)
    logs.add(m)
  }
  group.add(logs)

  // lecho de brasas
  const emberMat = new THREE.MeshBasicNodeMaterial()
  const en = texture(rock, uv().mul(2.2).add(vec2(time.mul(0.013), time.mul(-0.009))))
  const glow = smoothstep(0.5, 0.0, length(uv().sub(0.5)))
  emberMat.colorNode = mix(vec3(0.02, 0.012, 0.01), vec3(1, 0.27, 0.035).mul(4.5), smoothstep(0.42, 0.75, en.b.mul(0.7).add(en.a.mul(0.3))).mul(glow))
  const embers = new THREE.Mesh(new THREE.CircleGeometry(0.44, 24), emberMat)
  embers.rotation.x = -Math.PI / 2
  embers.position.y = 0.012
  group.add(embers)

  // sustituto emisivo del fuego para las capturas del entorno (el volumen no entra en los cubemaps)
  const proxyColor = uniform(new THREE.Color(1, 0.42, 0.1).multiplyScalar(9))
  const proxy = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicNodeMaterial())
  proxy.material.colorNode = proxyColor
  proxy.scale.set(0.2, 0.42, 0.2)
  proxy.position.y = 0.5
  proxy.visible = false
  group.add(proxy)

  // --- EasyFire
  // el fuego nace de una nube compacta de vértices en la base del tipi (no se dibuja)
  const emitter = new THREE.Group()
  for (const [r, y, d] of [[0.2, 0.1, 2], [0.13, 0.22, 1], [0.07, 0.34, 1]]) {
    const e = new THREE.Mesh(new THREE.IcosahedronGeometry(r, d))
    e.scale.y = 0.5; e.position.y = y; e.visible = false
    emitter.add(e)
  }
  group.add(emitter)
  const f = quality.fire
  const box = new THREE.Vector3(1.5, 2.25, 1.5)
  const R = (v, k) => new THREE.Vector3(Math.round(v.x * k), Math.round(v.y * k), Math.round(v.z * k))
  const scale = +(params.get('fireRes') ?? 1)
  const fire = new EasyFire(renderer, {
    dyeAdvectionMethod: params.get('adv') === 'mac' ? AdvectionMethod.MacCormack : AdvectionMethod.SemiLagrangian,
    renderLayer: FIRE_LAYER,
    size: {
      boundingBox: box,
      renderResolution: R(new THREE.Vector3(48, 72, 48), f.render * scale),
      physicsResolution: R(new THREE.Vector3(30, 45, 30), f.phys * scale),
    },
    steps: +(params.get('fireSteps') ?? f.steps),
    burnableMeshes: [{ geometriesInsideOf: emitter, maxCount: 1, id: 'logs' }],
    noise: { size: 48, frecuency: 30 },
    vertexEmissionWorldRadius: 0.035,
    pressureIterations: 4,
    blurStrength: 0,
    collisions: { disabled: params.has('nocol') },
    debug: { renderVolumeBox: params.has('firebox'), noise: params.has('firenoise') },
  })
  fire.position.set(0, box.y / 2 - 0.05, 0)
  group.add(fire)
  // VolumeNodeMaterial es un modelo de luz volumétrica: el volumen sólo emite lo que le llega de las luces de su
  // capa. Una luz blanca sin atenuación, sólo en esa capa, hace de 'ganancia' del fuego.
  const volLight = new THREE.PointLight(0xffffff, +(params.get('fireGain') ?? 1), 0, 0)
  volLight.layers.set(FIRE_LAYER)
  volLight.position.set(0, 1, 0)
  group.add(volLight)
  emitter.add(fire.getFireFor('logs', { emitMultiplier: +(params.get('emit') ?? 40), tintFactor: 0 }))

  // aspecto del fuego; se aplica cuando ya existe su pase de render
  function applyLook() {
    const P = (k, d) => +(params.get(k) ?? d)
    fire.applySettingsSnapshot({
      resolution: P('fireScale', 0.75), steps: +(params.get('fireSteps') ?? f.steps), blurStrength: P('blur', 1),
      vorticityConfinementStrength: P('vort', 16), simulationSpeed: P('speed', 1.5),
      temperature: P('temp', 12), fireDensity: P('dens', 0.25),
      turbulenceFrecuency: 6.81, turbulenceDecay: 0.76, turbulence: P('turb', 0.6),
      friction: 0.9, angularVelocityMultiplier: 1.36, collisionMargin: 0.059,
      densityDissipation: P('diss', 0.5), cooling: P('cool', 0.42), velocityDamping: 0.25,
      buoyancy: P('buoy', 2.0), smokeWeight: 0.15, pressureIterations: 4, curlNoiseMultiplier: P('curl', 8),
      colorBase: '#000000', colorTier1: '#ff1e00', colorTier2: '#ff7b00', colorTier3: '#fff1c8', colorSpecial: '#006eff',
      colorRadianceMultiplier: P('rad', 78.39),
      tier1Stop: { from: 0.01, to: 0.27 }, tier2Stop: { from: 0.34, to: 0.8675 }, tier3Stop: { from: 0.96, to: 1 },
      temperatureAtMaxColor: P('tmax', 3), specialColorMultiplier: 5.5,
    })
  }
  return { group, fire, proxy, logs, volLight, applyLook }
}
