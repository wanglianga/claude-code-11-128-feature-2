// End-to-end checks for translating paddles. Runs against a local preview.
// Usage:
//   LD_LIBRARY_PATH=... NODE_PATH=... node e2e/paddle.mjs http://127.0.0.1:4173
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
let pw
try { pw = require('playwright') } catch { pw = require('/tmp/npm-cache/_npx/playwright-root/node_modules/playwright') }
const chromium = pw.chromium
const EXE = process.env.CHROME_BIN
const base = process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:4173'
const results = []
function check(name, ok, detail = '') { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`) }

const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-crash-reporter'] })
const page = await browser.newContext({ viewport: { width: 1440, height: 900 } }).then((c) => c.newPage())
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(m.text()) })

await page.goto(base, { waitUntil: 'networkidle' })
await page.evaluate(async () => { indexedDB.deleteDatabase('marble-lab') })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForTimeout(700)

async function d2s(x, y) {
  return page.evaluate(([dx, dy]) => {
    const c = document.querySelector('.stage-card canvas')
    const r = c.getBoundingClientRect()
    const W = 960, H = 600
    const s = Math.min(r.width / W, r.height / H)
    const ox = (r.width - W * s) / 2, oy = (r.height - H * s) / 2
    return { x: r.left + ox + dx * s, y: r.top + oy + dy * s }
  }, [x, y])
}
async function drag(fx, fy, tx, ty) {
  const a = await d2s(fx, fy), b = await d2s(tx, ty)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 10 })
  await page.mouse.up()
  await page.waitForTimeout(200)
}

// --- 1. Oncoming paddle level: sped-up reflection then exit.
await page.locator('.level-tab', { hasText: '迎向平移挡板' }).click()
await page.waitForTimeout(200)
check('paddle seed tab present', (await page.locator('.level-tab', { hasText: '迎向平移挡板' }).count()) === 1)
await page.locator('button', { hasText: '发射' }).first().click()
await page.waitForTimeout(2200)
const pill1 = await page.locator('.toolbar .phase-pill').first().textContent()
check('oncoming paddle level wins', pill1?.includes('成功') ?? false, pill1 ?? '')
const firstContact = await page.locator('.contact-list .contact').first().textContent()
// v=200, oncoming w=-100 -> outgoing world velocity 200 - 2*300 = -400.
check('reflection sped up to -400 in world frame', (firstContact ?? '').includes('-400'), firstContact ?? '')

// --- 2. Shuttle level: near slow paddle is hit before the far shuttling one.
await page.locator('.level-tab', { hasText: '往返平移挡板' }).click()
await page.waitForTimeout(200)
await page.locator('button', { hasText: '发射' }).first().click()
await page.waitForTimeout(2600)
const pill2 = await page.locator('.toolbar .phase-pill').first().textContent()
check('shuttle level wins', pill2?.includes('成功') ?? false, pill2 ?? '')
const shuttleFirst = await page.locator('.contact-list .contact').first().textContent()
check('near slow paddle contacted first', (shuttleFirst ?? '').includes('近处慢挡板'), shuttleFirst ?? '')

// --- 3. Editor flow: empty level -> add segment -> make it a paddle -> keyframes.
await page.locator('.card').filter({ hasText: '关卡' }).locator('button', { hasText: '空白关卡' }).click()
await page.waitForTimeout(300)
await page.locator('.card').filter({ hasText: '关卡' }).locator('.tool', { hasText: '新线段' }).click()
await drag(300, 260, 300, 340)
await page.mouse.click((await d2s(300, 300)).x, (await d2s(300, 300)).y)
await page.waitForTimeout(200)
check('segment selected', (await page.locator('.card').filter({ hasText: '选中：线段' }).count()) >= 1)
await page.locator('.card').filter({ hasText: '平移挡板' }).locator('button', { hasText: '设为平移挡板' }).click()
await page.waitForTimeout(200)
const kfRows = await page.locator('.kf-row').count()
check('paddle track starts with two keyframes', kfRows === 2, `${kfRows} rows`)
// Append another keyframe and give it a distinct anchor position.
await page.locator('.card').filter({ hasText: '平移挡板' }).locator('button', { hasText: '追加关键时刻' }).click()
await page.waitForTimeout(150)
check('third keyframe appended', (await page.locator('.kf-row').count()) === 3)
// Edit the last keyframe's anchor A x field to move the paddle.
const lastRow = page.locator('.kf-row').last()
const axInput = lastRow.locator('input').nth(1) // after the time field: A.x
await axInput.fill('180'); await axInput.press('Enter')
await page.waitForTimeout(200)
const kfText = await page.locator('.card').filter({ hasText: '平移挡板' }).textContent()
check('velocity label reflects the edited track', (kfText ?? '').includes('unit/s'))

// --- 4. Independent preview: editing during a shot keeps the frozen table.
await page.locator('button', { hasText: '发射' }).first().click()
await page.waitForTimeout(300)
await page.locator('button', { hasText: '暂停' }).first().click().catch(() => {})
const frozenPill = await page.locator('.frozen-pill').count()
check('frozen table pill shown while a shot is active', frozenPill >= 1)

check('no console/page errors', errors.length === 0, errors.slice(0, 2).join(' | '))
await browser.close()
const fails = results.filter((r) => !r.ok)
console.log(`\n${results.length - fails.length}/${results.length} checks passed`)
process.exit(fails.length ? 1 : 0)
