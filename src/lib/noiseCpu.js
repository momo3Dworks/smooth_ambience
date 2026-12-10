// Ruido en CPU para la forma de la cueva y las texturas de ruido tileables.
export function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hash3(x, y, z) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647 - 1274126177)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}
const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10)
const lerp = (a, b, t) => a + (b - a) * t

// ruido de valor 3D en [-1, 1]; `period` > 0 lo hace tileable en x e y
export function vnoise3(x, y, z, period = 0) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z)
  const u = fade(x - xi), v = fade(y - yi), w = fade(z - zi)
  const P = period ? (i) => ((i % period) + period) % period : (i) => i
  const x0 = P(xi), x1 = P(xi + 1), y0 = P(yi), y1 = P(yi + 1)
  const a = lerp(lerp(hash3(x0, y0, zi), hash3(x1, y0, zi), u), lerp(hash3(x0, y1, zi), hash3(x1, y1, zi), u), v)
  const b = lerp(lerp(hash3(x0, y0, zi + 1), hash3(x1, y0, zi + 1), u), lerp(hash3(x0, y1, zi + 1), hash3(x1, y1, zi + 1), u), v)
  return lerp(a, b, w) * 2 - 1
}

export function fbm3(x, y, z, oct = 4, lac = 2.03, gain = 0.5) {
  let s = 0, a = 0.5, n = 0
  for (let i = 0; i < oct; i++) { s += a * vnoise3(x, y, z); n += a; x *= lac; y *= lac; z *= lac; a *= gain }
  return s / n
}
export function ridged3(x, y, z, oct = 4) {
  let s = 0, a = 0.5, n = 0
  for (let i = 0; i < oct; i++) { const v = 1 - Math.abs(vnoise3(x, y, z)); s += a * v * v; n += a; x *= 2.07; y *= 2.07; z *= 2.07; a *= 0.5 }
  return s / n
}
// fbm 2D tileable (periodo base `p`)
export function fbmTile(x, y, p, oct = 5, seed = 0) {
  let s = 0, a = 0.5, n = 0
  for (let i = 0; i < oct; i++) { s += a * vnoise3(x, y, seed + i * 7.3, p); n += a; x *= 2; y *= 2; p *= 2; a *= 0.5 }
  return s / n
}
export const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
