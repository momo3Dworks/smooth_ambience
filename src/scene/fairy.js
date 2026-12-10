import * as THREE from 'three/webgpu'
import { uv, vec3, float, length, smoothstep, exp, pow, abs, uniform } from 'three/tsl'
import { CRYSTALS as ALL_CRYSTALS, CLUSTER_COUNT, VEC4_PER_CRYSTAL } from './crystalData.js'
import { crystalData, crystalFx, crystalUniforms } from '../materials/crystal.js'
import { FIRE_POS } from './layout.js'
import { FX_LAYER, inFront } from '../fx/overlay.js'

// Un hada: una mota de luz con alas que juega entre los cristales y de vez en cuando se va a la fogata.
// Vuela con un muelle amortiguado hacia un objetivo que se mueve (órbitas, picados), esquiva los cristales y,
// al tocar uno, lanza un pulso mágico que lo recorre y le cambia el tinte (ver materials/crystal.js).
const CRYSTALS = ALL_CRYSTALS.slice(0, CLUSTER_COUNT) // el hada sólo juega con los del cluster
const TRAIL = 56
const rnd = (a, b) => a + (b - a) * Math.random()

export function createFairy({ onTouch } = {}) {
  const group = new THREE.Group()
  group.name = 'fairy'
  const hue = { h: 0.52 }
  const color = uniform(new THREE.Color().setHSL(hue.h, 0.8, 0.6))
  const additive = { transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending }

  // cuerpo: núcleo casi blanco + halo del color de su magia
  const glowMat = new THREE.SpriteNodeMaterial(additive)
  const pulse = uniform(1)
  {
    const d = length(uv().sub(0.5)).mul(2)
    const core = exp(d.mul(d).mul(-160)), halo = exp(d.mul(d).mul(-9)).mul(0.22), far = pow(smoothstep(1, 0, d), 3).mul(0.05)
    glowMat.colorNode = vec3(1, 0.97, 0.9).mul(core.mul(2.2)).add(color.mul(halo.add(far).mul(pulse)).mul(1.5)).mul(inFront(0.1))
  }
  const glow = new THREE.Sprite(glowMat)
  glow.scale.setScalar(0.5)
  glow.layers.set(FX_LAYER)

  // alas: cuatro láminas translúcidas que baten
  const wingMat = new THREE.MeshBasicNodeMaterial({ ...additive, side: THREE.DoubleSide })
  {
    const u = uv(), x = u.x, y = u.y.sub(0.5)
    const shape = smoothstep(0.5, 0.28, abs(y).div(x.mul(float(1).sub(x)).mul(2.4).add(0.02)).mul(0.5)).mul(smoothstep(0, 0.08, x))
    const veins = float(0.88).add(pow(abs(y.mul(6).add(x.mul(3))).fract().sub(0.5).abs().mul(2), 3).mul(0.2))
    wingMat.colorNode = color.mul(0.55).add(vec3(0.25)).mul(shape).mul(veins).mul(float(1.1).sub(x.mul(0.7))).mul(inFront(0.025))
  }
  const wings = new THREE.Group()
  const wingGeo = new THREE.PlaneGeometry(1, 1).translate(0.5, 0, 0) // bisagra en x = 0
  const wingDefs = [[1, 0.13, 0.085, 0.5], [-1, 0.13, 0.085, 0.5], [1, 0.085, 0.06, -0.55], [-1, 0.085, 0.06, -0.55]]
  const wingMeshes = wingDefs.map(([side, len, wide, tilt]) => {
    const pivot = new THREE.Group(), m = new THREE.Mesh(wingGeo, wingMat)
    m.scale.set(len, wide, 1)
    m.rotation.z = tilt
    m.layers.set(FX_LAYER)
    pivot.add(m)
    pivot.scale.x = side
    wings.add(pivot)
    return pivot
  })

  // estela de polvo de hada
  const dustMat = new THREE.MeshBasicNodeMaterial(additive)
  {
    const d = length(uv().sub(0.5)).mul(2)
    dustMat.colorNode = color.mul(0.8).add(vec3(0.3)).mul(exp(d.mul(d).mul(-14))).mul(smoothstep(1, 0.6, d)).mul(1.6).mul(inFront(0.03))
  }
  const dust = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), dustMat, TRAIL)
  dust.frustumCulled = false
  dust.layers.set(FX_LAYER)
  const motes = Array.from({ length: TRAIL }, () => ({ p: new THREE.Vector3(0, -50, 0), v: new THREE.Vector3(), life: 0, max: 1, size: 0.03 }))
  let moteI = 0, emit = 0

  // luz real sobre la roca y el agua
  const light = new THREE.PointLight(0xffffff, 0, 3.2, 2)
  group.add(glow, wings, light)

  // --- vuelo
  const pos = new THREE.Vector3(1.2, 1.9, 1.0), vel = new THREE.Vector3(), goal = new THREE.Vector3()
  const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3(), q = new THREE.Quaternion(), M = new THREE.Matrix4(), S = new THREE.Vector3()
  const tips = CRYSTALS.map((c) => c.origin.clone().addScaledVector(c.axis, c.H * 0.92))
  const st = { mode: 'visit', target: 0, phase: 0, dur: 2, visits: 0, until: 3, spin: 1, touched: false, burst: 0 }
  const pick = () => {
    let i
    do i = Math.floor(Math.random() * CRYSTALS.length); while (i === st.target || CRYSTALS[i].H < 0.35)
    Object.assign(st, { mode: 'visit', target: i, phase: 0, dur: rnd(1.6, 2.8), spin: Math.random() < 0.5 ? -1 : 1, touched: false })
  }
  pick()

  function touch(i, time) {
    const c = CRYSTALS[i]
    const local = tmp.copy(pos).sub(c.origin).applyQuaternion(q.copy(c.quat).invert())
    const cur = crystalData.array[i * VEC4_PER_CRYSTAL + 4]
    crystalFx.array[i * 2 + 1].set(cur.x, cur.y, cur.z, 0) // el tinte que tenía
    crystalFx.array[i * 2].set(local.x, local.y, local.z, time)
    hue.h = (hue.h + rnd(0.17, 0.45)) % 1 // cada toque, otro tono
    const tint = new THREE.Color().setHSL(hue.h, rnd(0.55, 0.85), rnd(0.62, 0.74))
    cur.set(tint.r, tint.g, tint.b, cur.w)
    color.value.setHSL(hue.h, 0.85, 0.6)
    st.burst = 1
    api.lastTouch = time
    for (let k = 0; k < 14; k++) spawn(0.9)
    onTouch?.(pos)
  }
  function spawn(speed) {
    const m = motes[moteI = (moteI + 1) % TRAIL]
    m.p.copy(pos)
    m.v.set(rnd(-1, 1), rnd(-0.6, 1), rnd(-1, 1)).multiplyScalar(speed * rnd(0.2, 1)).addScaledVector(vel, 0.15)
    m.life = m.max = rnd(0.5, 1.3)
    m.size = rnd(0.018, 0.045)
  }

  function update(dt, time, camera) {
    st.phase += dt
    if (st.mode === 'visit') {
      const c = CRYSTALS[st.target], tip = tips[st.target], k = st.phase / st.dur
      if (k < 1) { // lo ronda en espiral, cada vez más cerca
        const a = st.phase * 3.4 * st.spin + st.target, r = c.radius + 0.42 - 0.2 * k
        goal.set(tip.x + Math.cos(a) * r, tip.y + 0.12 + 0.25 * Math.sin(st.phase * 2.3) - c.H * 0.3 * k, tip.z + Math.sin(a) * r)
      } else { // y se lanza a tocarlo
        goal.copy(c.origin).addScaledVector(c.axis, c.H * 0.62)
        if (!st.touched && (pos.distanceTo(goal) < c.radius + 0.07 || k > 1.9)) { st.touched = true; touch(st.target, time); st.until = st.phase + rnd(0.25, 0.6) }
        if (st.touched) {
          goal.copy(tip).addScaledVector(c.axis, 0.45)
          if (st.phase > st.until) { if (++st.visits >= 3 + Math.floor(Math.random() * 3)) { st.visits = 0; Object.assign(st, { mode: 'fire', phase: 0, dur: rnd(6, 9), spin: -st.spin }) } else pick() }
        }
      }
    } else { // juega alrededor de la fogata, a distancia prudente de la llama
      const a = st.phase * 1.9 * st.spin, r = 0.95 + 0.3 * Math.sin(st.phase * 1.3)
      goal.set(FIRE_POS.x + Math.cos(a) * r, 0.75 + 0.45 * Math.sin(st.phase * 2.7) + 0.35 * Math.sin(st.phase * 0.9), FIRE_POS.z + Math.sin(a) * r)
      if (st.phase > st.dur) pick()
    }

    // muelle hacia el objetivo + aleteo errático
    const far = pos.distanceTo(goal)
    tmp.copy(goal).sub(pos).multiplyScalar(far > 1.5 ? 9 : 16).addScaledVector(vel, far > 1.5 ? -3.2 : -5.5)
    tmp.x += Math.sin(time * 7.3) * 1.6 + Math.sin(time * 3.1 + 2) * 1.1
    tmp.y += Math.sin(time * 9.1 + 1) * 2.2
    tmp.z += Math.cos(time * 6.7) * 1.6 + Math.sin(time * 2.3) * 1.1
    // no atraviesa los cristales (salvo el que va a tocar)
    CRYSTALS.forEach((c, i) => {
      if (st.mode === 'visit' && i === st.target && st.phase > st.dur) return
      const h = THREE.MathUtils.clamp(tmp2.copy(pos).sub(c.origin).dot(c.axis), 0, c.H)
      tmp2.copy(c.origin).addScaledVector(c.axis, h).sub(pos).negate()
      const d = tmp2.length(), keep = c.radius * 1.15 + 0.12
      if (d < keep) tmp.addScaledVector(tmp2, (keep - d) * 260 / (d || 1))
    })
    vel.addScaledVector(tmp, dt)
    if (vel.length() > 4.2) vel.setLength(4.2)
    pos.addScaledVector(vel, dt)
    pos.y = Math.max(pos.y, 0.3)
    group.position.copy(pos)

    // aspecto
    st.burst = Math.max(0, st.burst - dt * 1.6)
    const tw = 0.85 + 0.15 * Math.sin(time * 23) + st.burst * 1.6
    pulse.value = tw
    glow.scale.setScalar(0.5 + st.burst * 0.6)
    light.color.copy(color.value)
    light.intensity = 1.1 * tw
    crystalUniforms.fairyPos.value.copy(pos)
    crystalUniforms.fairyColor.value.copy(color.value).multiplyScalar(0.16 * tw)
    wings.quaternion.copy(camera.quaternion)
    wings.rotateZ(THREE.MathUtils.clamp(-vel.dot(tmp.set(1, 0, 0).applyQuaternion(camera.quaternion)) * 0.18, -0.6, 0.6)) // se ladea al girar
    const flap = Math.sin(time * 58)
    wingMeshes.forEach((w, i) => { w.rotation.y = 0.25 + 0.85 * (0.5 + 0.5 * (i < 2 ? flap : -flap)) })

    // polvo: cae despacio, se apaga
    emit += dt * (26 + vel.length() * 10)
    while (emit > 1) { emit -= 1; spawn(0.22) }
    motes.forEach((m, i) => {
      m.life -= dt
      if (m.life > 0) { m.v.y -= 0.5 * dt; m.v.multiplyScalar(1 - 1.6 * dt); m.p.addScaledVector(m.v, dt) }
      const k = Math.max(0, m.life / m.max)
      M.compose(m.p, camera.quaternion, S.setScalar(m.life > 0 ? m.size * (0.3 + k) * (0.7 + 0.3 * Math.sin(time * 30 + i)) : 0))
      dust.setMatrixAt(i, M)
    })
    dust.instanceMatrix.needsUpdate = true
  }
  // la estela vive en el mundo, no cuelga del hada
  const root = new THREE.Group()
  root.add(group, dust)
  const api = { group: root, update, pos, lastTouch: -100 }
  return api
}
