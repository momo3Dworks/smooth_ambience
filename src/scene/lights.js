import * as THREE from 'three/webgpu'
import { Fn, vec3, vec4, float, positionWorld, positionView, uv, time, texture, smoothstep, dot, pow, uniform, vec2, length, min, max, fract, sin, cos, step, cameraPosition, screenCoordinate, instanceIndex, varying } from 'three/tsl'
import { CENTER, FIRE_POS, SKY_AIM, BEAM_U, SKY_POS as LAYOUT_SKY_POS } from './layout.js'
import { noiseTextures } from '../lib/noiseTex.js'
import { quality, flag } from '../quality.js'
import { OVERLAY_LAYER, depthFade, passes } from '../fx/overlay.js'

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

  // --- haz de luz volumétrico: el cono sólo marca los píxeles; en cada uno se integra la luz dispersada a lo largo
  // del rayo de vista (desde la cara trasera del cono hacia la cámara), con el perfil radial del haz, polvo en
  // suspensión que deriva (dos escalas de ruido) y oclusión contra la profundidad de la escena en cada muestra.
  const dir = SKY_TARGET.clone().sub(SKY_POS)
  const len = dir.length() + 1.2
  dir.normalize()
  const TAN = 1.9 / len
  // el cono-guía se prolonga 8 m bajo el suelo y va un 4 % holgado: su borde inferior nunca queda a la vista
  const geoLen = len + 8
  const coneGeo = new THREE.CylinderGeometry(0.06, (geoLen * TAN + 0.05) * 1.04, geoLen, 48, 1, true)
  coneGeo.translate(0, -geoLen / 2, 0)
  const beamMat = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.BackSide })
  const { flow } = noiseTextures()
  const beamStrength = uniform(0.07)
  const apex = vec3(SKY_POS.x, SKY_POS.y, SKY_POS.z), axis = vec3(dir.x, dir.y, dir.z)
  // perfil del haz en un punto del mundo: 1 en el eje, 0 fuera; nace en el techo y muere en el suelo
  const beamProfile = (p) => {
    const v = p.sub(apex), h = dot(v, axis), r = length(v.sub(axis.mul(h)))
    return smoothstep(1.0, 0.2, r.div(h.mul(TAN).add(0.05))).mul(smoothstep(len * 0.04, len * 0.3, h)).mul(smoothstep(-0.15, 0.9, p.y))
  }
  beamMat.colorNode = Fn(() => {
    const toFrag = positionWorld.sub(cameraPosition)
    const tB = length(toFrag), rd = toFrag.div(tB)
    // el tramo a integrar acaba donde el rayo toca la escena (o en la cara trasera del cono si no hay nada antes)
    const tEnd = min(tB, tB.mul(passes.meshViewZ.div(positionView.z))).toVar()
    const span = min(tEnd, 5.5), N = quality.beamSteps
    const jit = fract(sin(dot(screenCoordinate.xy, vec2(12.9898, 78.233)).add(time.mul(7.13))).mul(43758.5453))
    const sum = float(0).toVar()
    for (let k = 0; k < N; k++) {
      const t = tEnd.sub(span.mul(jit.add(k).div(N)))
      const p = cameraPosition.add(rd.mul(t))
      // la muestra sólo cuenta si está delante de la escena (profundidad de vista proporcional a t)
      const vis = smoothstep(0.0, 0.08, positionView.z.mul(t.div(tB)).sub(passes.meshViewZ))
      const dust = texture(flow, vec2(p.x.add(p.z).mul(0.35), p.y.mul(0.16).add(time.mul(0.012)))).level(1).b
        .mul(texture(flow, vec2(p.x.mul(0.9).sub(p.z.mul(0.7)).add(time.mul(0.017)), p.y.mul(0.55).sub(time.mul(0.021)))).level(1).b.mul(1.3).add(0.35))
      sum.addAssign(beamProfile(p).mul(vis).mul(dust.mul(1.5).add(0.3)).mul(step(0.0, t)))
    }
    // dispersión hacia delante: el haz se ve más denso mirando hacia la luz
    const phase = pow(max(dot(rd, axis.negate()), 0), 4).mul(0.9).add(0.75)
    return vec3(0.6, 0.76, 1).mul(sum).mul(span.div(N)).mul(phase).mul(beamStrength).mul(1.7)
  })()
  const beam = new THREE.Mesh(coneGeo, beamMat)
  beam.position.copy(SKY_POS)
  beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, -1, 0), dir)
  beam.layers.set(OVERLAY_LAYER)
  beam.name = 'beam'
  group.add(beam)

  // --- motas de polvo que cruzan el haz: flotan por toda la columna de aire y sólo se encienden mientras están
  // dentro de la luz. Todo en GPU: la posición sale del índice de instancia y del tiempo.
  const MOTES = quality.motes
  const moteMat = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending })
  const id = float(instanceIndex)
  const h1 = fract(sin(id.mul(12.9898)).mul(43758.5453)), h2 = fract(sin(id.mul(78.233)).mul(24634.6345)), h3 = fract(sin(id.mul(39.425)).mul(31721.133)), h4 = fract(sin(id.mul(93.17)).mul(15731.743))
  const hgt = h1.pow(0.7).mul(len * 0.62).add(len * 0.36) // más motas abajo, donde el haz es ancho
  const ang = h2.mul(6.283).add(time.mul(h4.sub(0.5).mul(0.05)))
  const rad = h3.sqrt().mul(hgt.mul(TAN).mul(1.25).add(0.1))
  const side = new THREE.Vector3(1, 0, 0).cross(dir).normalize(), up2 = dir.clone().cross(side)
  const drift = vec3(sin(time.mul(0.11).add(h1.mul(40))), sin(time.mul(0.083).add(h2.mul(40))).mul(0.5), cos(time.mul(0.097).add(h3.mul(40)))).mul(0.3)
  const fall = fract(h4.add(time.mul(0.004).mul(h2.add(0.5)))).sub(0.5).mul(1.2) // caen muy despacio
  const moteP = apex.add(axis.mul(hgt.add(fall))).add(vec3(side.x, side.y, side.z).mul(cos(ang).mul(rad))).add(vec3(up2.x, up2.y, up2.z).mul(sin(ang).mul(rad))).add(drift)
  const moteLit = varying(beamProfile(moteP).mul(sin(time.mul(h4.mul(2).add(0.7)).add(h1.mul(60))).mul(0.45).add(0.55)))
  moteMat.positionNode = moteP
  moteMat.scaleNode = h2.mul(0.014).add(0.007)
  const fall2 = length(uv().sub(0.5)).mul(2)
  moteMat.colorNode = vec3(0.75, 0.86, 1).mul(moteLit).mul(smoothstep(1.0, 0.1, fall2)).mul(beamStrength.mul(22)).mul(depthFade(0.1))
  const motes = new THREE.Sprite(moteMat)
  motes.count = MOTES
  motes.frustumCulled = false
  motes.layers.set(OVERLAY_LAYER)
  motes.name = 'motes'
  if (!flag('nomotes')) group.add(motes)

  // --- luz de la fogata: parpadea con ruido de varias frecuencias
  const fire = new THREE.PointLight(0xff8a3c, 40, 0, 2)
  fire.position.copy(FIRE_POS).add(new THREE.Vector3(0, 0.8, 0))
  fire.castShadow = true
  fire.shadow.mapSize.setScalar(quality.shadow / 2)
  fire.shadow.camera.near = 0.15
  fire.shadow.camera.far = 36 // llega hasta el fondo del corredor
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
  // sombras: la del cielo es estática (se dibuja unas pocas veces al arrancar); la del fuego, un frame de cada tres
  function updateShadows(frameNo) {
    sky.shadow.autoUpdate = false
    fire.shadow.autoUpdate = false
    if (frameNo < 5 || frameNo === 90) sky.shadow.needsUpdate = true
    if (frameNo % 3 === 0) fire.shadow.needsUpdate = true
  }
  return { group, sky, fire, beam, motes, disc, update, updateShadows, state, beamStrength, fireBase: base }
}
