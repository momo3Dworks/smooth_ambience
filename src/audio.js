import caveUrl from './sounds/cave_1.mp3'
import fireUrl from './sounds/campfire.mp3'
import crystals1Url from './sounds/crystals1.mp3'
import crystals2Url from './sounds/crystals2.mp3'
import { FIRE_POS, CLUSTER_FOCUS } from './scene/layout.js'

// Diseño sonoro (Web Audio):
//  - cueva: cama de ambiente constante
//  - fogata: audio de proximidad. Volumen por distancia (ley inversa), paneo estéreo según dónde queda respecto a
//    la cámara y un pasa-bajos que la apaga al alejarse (el aire y la roca se comen los agudos)
//  - cristales: dos capas que sólo suenan cerca del cluster y se cruzan en vaivén, cada una paseándose por el
//    estéreo con su propio ritmo
//  - gotas: un "plink" sintetizado por cada impacto real en un charco, situado en el estéreo y con distancia
//  - reverb de cueva (impulso generado) para fogata, cristales y gotas
// Todo se suaviza con setTargetAtTime, así los cortes de cámara no dan saltos de volumen.
const smooth = (x, a, b) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
const FIRE = { x: FIRE_POS.x, y: 0.5, z: FIRE_POS.z }

let ctx = null, master = null, nodes = null, loading = null

function impulse(seconds, decay) {
  const n = Math.floor(ctx.sampleRate * seconds), buf = ctx.createBuffer(2, n, ctx.sampleRate)
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c)
    let lp = 0
    for (let i = 0; i < n; i++) {
      const t = i / n
      lp += (Math.random() * 2 - 1 - lp) * (0.55 - 0.4 * t) // la cola se va oscureciendo
      d[i] = lp * Math.pow(1 - t, decay)
    }
  }
  return buf
}

async function build() {
  ctx = new (window.AudioContext || window.webkitAudioContext)()
  master = ctx.createGain()
  master.gain.value = 0
  master.connect(ctx.destination)
  const reverb = ctx.createConvolver()
  reverb.buffer = impulse(3.2, 2.6)
  const wet = ctx.createGain()
  wet.gain.value = 0.55
  reverb.connect(wet).connect(master)

  const load = async (url) => ctx.decodeAudioData(await (await fetch(url)).arrayBuffer())
  const [cave, fire, c1, c2] = await Promise.all([caveUrl, fireUrl, crystals1Url, crystals2Url].map(load))
  const loop = (buffer) => { const s = ctx.createBufferSource(); s.buffer = buffer; s.loop = true; s.start(0, Math.random() * buffer.duration); return s }
  const chain = (src, send = 0) => {
    const gain = ctx.createGain(), pan = ctx.createStereoPanner()
    gain.gain.value = 0
    src.connect(gain).connect(pan).connect(master)
    if (send) { const s = ctx.createGain(); s.gain.value = send; pan.connect(s).connect(reverb) }
    return { gain, pan }
  }

  const caveGain = ctx.createGain()
  caveGain.gain.value = 0.55
  loop(cave).connect(caveGain).connect(master)

  const fireLP = ctx.createBiquadFilter()
  fireLP.type = 'lowpass'
  const fireSrc = loop(fire)
  fireSrc.connect(fireLP)
  const fireCh = chain(fireLP, 0.25)

  nodes = { reverb, fireLP, fire: fireCh, c1: chain(loop(c1), 0.5), c2: chain(loop(c2), 0.5) }
}

const set = (param, v, tc = 0.25) => param.setTargetAtTime(v, ctx.currentTime, tc)

export const audio = {
  // hay que llamarlo desde un gesto del usuario (los navegadores bloquean el audio automático)
  async setEnabled(on) {
    if (on && !ctx) await (loading ??= build())
    if (!ctx) return
    if (on) await ctx.resume()
    set(master.gain, on ? 0.9 : 0, 0.4)
  },

  update(camera, t) {
    if (!nodes) return
    const e = camera.matrixWorld.elements // columnas: derecha (0..2), arriba, -frente, posición (12..14)
    const cx = e[12], cy = e[13], cz = e[14]
    const side = (x, y, z) => { // -1 izquierda … 1 derecha, respecto a la cámara
      const dx = x - cx, dy = y - cy, dz = z - cz, d = Math.hypot(dx, dy, dz) || 1
      return { pan: (dx * e[0] + dy * e[1] + dz * e[2]) / d, d }
    }
    // fogata: ley inversa con distancia de referencia 1.2 m
    const f = side(FIRE.x, FIRE.y, FIRE.z)
    set(nodes.fire.gain.gain, Math.min(1.1, 1.2 / (1.2 + 1.5 * Math.max(0, f.d - 1.2))) * 1.1)
    set(nodes.fire.pan.pan, f.pan * Math.min(1, f.d / 1.5) * 0.9)
    set(nodes.fireLP.frequency, 16000 * Math.pow(0.86, f.d) + 700)

    // cristales: presencia por cercanía, cruce en vaivén y paseo estéreo
    const c = side(CLUSTER_FOCUS.x, CLUSTER_FOCUS.y, CLUSTER_FOCUS.z)
    const near = smooth(c.d, 6.2, 2.2)
    const sway = 0.5 + 0.5 * Math.sin(t * 0.21) * Math.cos(t * 0.047)
    set(nodes.c1.gain.gain, near * Math.cos(sway * Math.PI / 2) * 0.6, 0.5) // cruce de potencia constante
    set(nodes.c2.gain.gain, near * Math.sin(sway * Math.PI / 2) * 0.6, 0.5)
    set(nodes.c1.pan.pan, 0.75 * Math.sin(t * 0.17) + c.pan * 0.2)
    set(nodes.c2.pan.pan, -0.75 * Math.sin(t * 0.13 + 1.3) + c.pan * 0.2)
    this._side = side
  },

  // el hada toca un cristal: campanita de cristal (parciales inarmónicos, cola larga de cueva)
  chime(x, y, z) {
    if (!nodes || ctx.state !== 'running' || !this._side) return
    const { pan, d } = this._side(x, y, z)
    const g = Math.min(1, 2.5 / (1 + d)) * 0.09, now = ctx.currentTime
    const base = [1318.5, 1568, 1760, 2093, 2349.3][Math.floor(Math.random() * 5)]
    const p = ctx.createStereoPanner(), send = ctx.createGain()
    p.pan.value = pan * 0.8
    send.gain.value = 1.6
    p.connect(master)
    p.connect(send).connect(nodes.reverb)
    ;[[1, 1, 1.6], [2.76, 0.45, 0.9], [5.4, 0.22, 0.45], [1.5, 0.3, 1.2]].forEach(([ratio, amp, dur]) => {
      const osc = ctx.createOscillator(), env = ctx.createGain()
      osc.frequency.value = base * ratio
      env.gain.setValueAtTime(0, now)
      env.gain.linearRampToValueAtTime(g * amp, now + 0.006)
      env.gain.exponentialRampToValueAtTime(0.0001, now + dur)
      osc.connect(env).connect(p)
      osc.start(now); osc.stop(now + dur + 0.05)
    })
  },

  // gota cayendo en un charco: chirrido corto ascendente (la burbuja que se cierra) con algo de cola de cueva
  drip(x, z, strength = 1) {
    if (!nodes || ctx.state !== 'running' || !this._side) return
    const { pan, d } = this._side(x, -0.05, z)
    const g = Math.min(1, 1.5 / (1 + d)) * 0.16 * strength
    if (g < 0.004) return
    const now = ctx.currentTime, f0 = 700 + Math.random() * 500
    const osc = ctx.createOscillator(), env = ctx.createGain(), p = ctx.createStereoPanner(), send = ctx.createGain()
    osc.frequency.setValueAtTime(f0, now)
    osc.frequency.exponentialRampToValueAtTime(f0 * (1.9 + Math.random() * 0.6), now + 0.07)
    env.gain.setValueAtTime(0, now)
    env.gain.linearRampToValueAtTime(g, now + 0.004)
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.13)
    p.pan.value = pan * 0.9
    send.gain.value = 1.4
    osc.connect(env).connect(p).connect(master)
    p.connect(send).connect(nodes.reverb)
    osc.start(now); osc.stop(now + 0.15)
  },
}
