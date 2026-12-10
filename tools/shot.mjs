// Arnés de pruebas: abre la escena en Chrome headless con WebGPU, saca capturas y mide fps.
//   node tools/shot.mjs out.png "?q=medium&cam=..." [esperaMs] [ancho] [alto]
import { chromium } from 'playwright-core'
const [out = 'shot.png', query = '', wait = '4000', w = '1280', h = '720'] = process.argv.slice(2)
const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
})
const page = await browser.newPage({ viewport: { width: +w, height: +h } })
const logs = []
page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text().slice(0, 1500)}`) })
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}\n${(e.stack || '').slice(0, 600)}`))
await page.goto(`http://localhost:${process.env.PORT || 5173}/${query}`)
try { await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 }) } catch { logs.push('TIMEOUT esperando __ready') }
if (process.env.EVAL) await page.evaluate(process.env.EVAL)
await page.waitForTimeout(+wait)
const info = await page.evaluate(async () => ({ fps: window.__fps, stats: window.__stats, gpu: await navigator.gpu?.requestAdapter().then((a) => `${a.info.vendor} ${a.info.architecture} ${a.info.device} ${a.info.description}`) }))
await page.screenshot({ path: out })
console.log(JSON.stringify(info))
console.log([...new Set(logs)].slice(0, 25).join('\n'))
await browser.close()
