import * as THREE from 'three/webgpu'
import { fbmTile, vnoise3 } from './noiseCpu.js'

// Textura tileable RGBA8: RG = normal (derivada de la altura), B = altura fbm, A = ruido fino independiente.
function build(size, period, seed, bump) {
  const h = new Float32Array(size * size)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x / size) * period, v = (y / size) * period
    const f = fbmTile(u, v, period, 6, seed)
    const r = 1 - Math.abs(fbmTile(u * 2, v * 2, period * 2, 4, seed + 31))
    h[y * size + x] = 0.5 + 0.5 * f * 0.75 + (r * r - 0.5) * 0.25
  }
  const data = new Uint8Array(size * size * 4)
  const at = (x, y) => h[((y + size) % size) * size + ((x + size) % size)]
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = (at(x + 1, y) - at(x - 1, y)) * bump, dy = (at(x, y + 1) - at(x, y - 1)) * bump
    const l = Math.hypot(dx, dy, 1), i = (y * size + x) * 4
    data[i] = (-dx / l * 0.5 + 0.5) * 255
    data[i + 1] = (-dy / l * 0.5 + 0.5) * 255
    data[i + 2] = Math.min(255, Math.max(0, h[y * size + x] * 255))
    data[i + 3] = (vnoise3((x / size) * period * 8, (y / size) * period * 8, seed + 77, period * 8) * 0.5 + 0.5) * 255
  }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.anisotropy = 4
  t.needsUpdate = true
  return t
}

let cache
export function noiseTextures() {
  cache ??= { rock: build(512, 6, 3, 14), flow: build(256, 5, 41, 9) }
  return cache
}
