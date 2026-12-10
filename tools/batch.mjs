// Hoja de contactos: varias variantes de parámetros en una sola imagen (para afinar el fuego, etc.).
//   node tools/batch.mjs out.png "<query base>" espera clipX,clipY,clipW,clipH "var1" "var2" ...
import { chromium } from 'playwright-core'
const [out, base, wait, clipS, ...vars] = process.argv.slice(2)
const [x, y, width, height] = clipS.split(',').map(Number)
const launch = () => chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit'] })
const shots = []
for (const v of vars) {
  const browser = await launch()
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } })
  const errs = []
  page.on('pageerror', (e) => errs.push(e.message))
  await page.goto(`http://localhost:5173/${base}&${v}`)
  try { await page.waitForFunction(() => window.__ready === true, null, { timeout: 90000 }) } catch { errs.push('timeout') }
  await page.waitForTimeout(+wait)
  const fps = await page.evaluate(() => window.__fps)
  const buf = await page.screenshot({ clip: { x, y, width, height } })
  shots.push({ v, fps, img: buf.toString('base64') })
  console.log(v, 'fps', fps?.toFixed(0), errs.join('|'))
  await browser.close()
}
const browser = await launch()
const page = await browser.newPage({ viewport: { width: Math.min(shots.length, 4) * (width + 4), height: Math.ceil(shots.length / 4) * (height + 22) } })
await page.setContent(`<body style="margin:0;background:#111;display:flex;flex-wrap:wrap;font:11px monospace;color:#ccc">${shots.map((s) => `<div style="width:${width + 4}px"><img src="data:image/png;base64,${s.img}" style="display:block"><div style="height:18px;overflow:hidden">${s.v} · ${s.fps?.toFixed(0)}fps</div></div>`).join('')}</body>`)
await page.screenshot({ path: out })
await browser.close()
