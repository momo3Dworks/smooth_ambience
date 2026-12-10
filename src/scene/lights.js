import * as THREE from 'three/webgpu'
import { vec3, vec4, float, positionWorld, positionLocal, normalView, positionView, uv, time, texture, mrt, smoothstep, abs, dot, normalize, pow, uniform, vec2 } from 'three/tsl'
import { CENTER, FIRE_POS, SKY_AIM, BEAM_U, SKY_POS as LAYOUT_SKY_POS } from './layout.js'
import { noiseTextures } from '../lib/noiseTex.js'
import { quality } from '../quality.js'
import { OVERLAY_LAYER, depthFade } from '../fx/overlay.js'

export const SKY_POS = LAYOUT_SKY_POS
export const SKY_TARGET = SKY_AIM

export function createLights() {
  const group = new THREE.Group()

  // --- luz fría que entra por el pozo del techo y cae sobre los cristales
  const sky = new THREE.SpotLight(0xc4d8ff, 5.5, 0, 0.125, 0.55, 0)
  sky.position.copy(SKY_POS)
  sky.target.position.copy(SKY_TARGET)
  sky.castShadow = true
  sky.shadow.mapSize.setScalar(quality.shadow)
  sky.shadow.camera.near = 3
  sky.shadow.camera.far = 22
  sky.shadow.bias = -0.0006
  sky.shadow.normalBias = 0.02
  sky.shadow.radius = 3
  group.add(sky, sky.target)

  // el cielo visible al fondo del pozo: es lo que destella dentro de los cristales
  const disc = new THREE.Mesh(new THREE.CircleGeometry(2.2, 24), new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide }))
  disc.material.colorNode = vec3(0.62, 0.78, 1).mul(38)
  disc.position.copy(SKY_AIM).addScaledVector(BEAM_U, 16.4)
  disc.lookAt(SKY_AIM)
  group.add(disc)

  // --- haz de luz volumétrico falso: un cono aditivo con polvo en suspensión
  const dir = SKY_TARGET.clone().sub(SKY_POS)
  const len = dir.length() + 1.2
  const coneGeo = new THREE.CylinderGeometry(0.05, 1.95, len, 48, 1, true)
  coneGeo.translate(0, -len / 2, 0)
  const beamMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })
  const { flow } = noiseTextures()
  const dust = texture(flow, vec2(positionWorld.x.add(positionWorld.z).mul(0.35), positionWorld.y.mul(0.16).add(time.mul(0.012)))).b
  const rim = pow(abs(dot(normalize(normalView), normalize(positionView).negate())), 3) // se desvanece en el borde del cono
  const along = smoothstep(0.0, 0.3, uv().y).mul(smoothstep(0.62, 0.5, uv().y)).mul(smoothstep(-0.2, 1.2, positionWorld.y)) // nace en el techo, muere en el suelo
  const beamStrength = uniform(0.07)
  beamMat.colorNode = vec3(0.6, 0.76, 1).mul(rim).mul(along).mul(dust.mul(0.9).add(0.35)).mul(beamStrength).mul(depthFade(0.5))
  const beam = new THREE.Mesh(coneGeo, beamMat)
  beam.position.copy(SKY_POS)
  beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir.normalize())
  beam.layers.set(OVERLAY_LAYER)
  beam.name = 'beam'
  group.add(beam)

  // --- luz de la fogata: parpadea con ruido de varias frecuencias
  const fire = new THREE.PointLight(0xff8a3c, 40, 0, 2)
  fire.position.copy(FIRE_POS).add(new THREE.Vector3(0, 0.8, 0))
  fire.castShadow = true
  fire.shadow.mapSize.setScalar(quality.shadow / 2)
  fire.shadow.camera.near = 0.15
  fire.shadow.camera.far = 24
  fire.shadow.bias = -0.003
  fire.shadow.normalBias = 0.04
  fire.shadow.radius = 5
  group.add(fire)

  const base = fire.position.clone()
  const state = { flicker: 1 }
  function update(t) {
    const f = 0.82 + 0.1 * Math.sin(t * 11.3) * Math.sin(t * 2.7 + 1) + 0.09 * Math.sin(t * 23.1 + Math.sin(t * 5.1) * 2) + 0.07 * Math.sin(t * 4.3 + 2)
    state.flicker = f
    fire.intensity = 40 * f
    fire.position.set(base.x + Math.sin(t * 7.1) * 0.035, base.y + Math.sin(t * 9.7 + 1) * 0.045 + (f - 0.82) * 0.25, base.z + Math.cos(t * 6.3) * 0.035)
  }
  // sombras: la del cielo es estática (se dibuja unas pocas veces al arrancar); la del fuego, un frame de cada dos
  function updateShadows(frameNo) {
    sky.shadow.autoUpdate = false
    fire.shadow.autoUpdate = false
    if (frameNo < 5 || frameNo === 90) sky.shadow.needsUpdate = true
    if (frameNo % 2 === 0) fire.shadow.needsUpdate = true
  }
  return { group, sky, fire, beam, disc, update, updateShadows, state, beamStrength, fireBase: base }
}
