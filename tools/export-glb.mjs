// Exporta la geometría de roca (cueva, corredor, estalactitas/estalagmitas) a un GLB sin texturas para retocarla
// en Blender. Necesita el servidor de desarrollo en marcha:  node tools/export-glb.mjs [salida.glb]
import { chromium } from 'playwright-core'
import { writeFileSync } from 'node:fs'
const out = process.argv[2] || 'exports/cave_corridor.glb'
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'] })
const page = await browser.newPage()
page.on('console', (m) => m.type() === 'error' && console.log('[page]', m.text().slice(0, 300)))
await page.goto(`http://localhost:${process.env.PORT || 5173}/?q=low&nointro&nofairy&nofog&procedural`)
await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 })
const res = await page.evaluate(async () => {
  const { GLTFExporter } = await import('/node_modules/three/examples/jsm/exporters/GLTFExporter.js')
  const names = ['cave', 'corridor', 'spikes'], meshes = []
  window.__world.root.traverse((o) => { if (o.isMesh && names.includes(o.name)) meshes.push(o) })
  const buf = await new Promise((ok, ko) => new GLTFExporter().parse(meshes, ok, ko, { binary: true }))
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return { b64: btoa(s), info: meshes.map((m) => `${m.name}: ${m.geometry.attributes.position.count} vértices, ${m.geometry.index.count / 3} triángulos`) }
})
writeFileSync(out, Buffer.from(res.b64, 'base64'))
console.log(res.info.join('\n'))
console.log('→', out)
await browser.close()
