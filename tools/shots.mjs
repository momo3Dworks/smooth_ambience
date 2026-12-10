// Hoja de contactos de todos los planos de cámara:  node tools/shots.mjs out.png [esperaMs]
import { chromium } from 'playwright-core'
const [out = 'shots.png', wait = '6000', n = '8'] = process.argv.slice(2)
const imgs = []
for (let i = 0; i < +n; i++) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-gpu', '--use-angle=d3d11', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } })
  const errs = []
  page.on('pageerror', (e) => errs.push(e.message))
  await page.goto(`http://localhost:5173/?shot=${i}&dpr=1`)
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 120000 }).catch(() => errs.push('timeout'))
  await page.waitForTimeout(+wait)
  console.log(i, 'fps', await page.evaluate(() => window.__fps?.toFixed(0)), errs.join('|'))
  imgs.push((await page.screenshot({ type: 'jpeg', quality: 80 })).toString('base64'))
  await browser.close()
}
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1920, height: Math.ceil(imgs.length / 4) * 270 } })
await page.setContent(`<body style="margin:0;background:#000;display:flex;flex-wrap:wrap">${imgs.map((b) => `<img src="data:image/jpeg;base64,${b}" style="width:480px;height:270px">`).join('')}</body>`)
await page.screenshot({ path: out })
await browser.close()
