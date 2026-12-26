// Verifica la app compilada en Edge real (o CHANNEL=chrome). Uso: npm run e2e
// Con SHOTS=<carpeta> guarda capturas de pantalla.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const shots = process.env.SHOTS
const server = await preview({ preview: { port: 0 } })
const url = server.resolvedUrls.local[0]
const FAKE_MIC = ['--use-fake-device-for-media-stream']

const number = (text) => Number(text.replace('−', '-').replace(/\./g, '').replace(',', '.').match(/-?[\d.]+/)?.[0])
const text = (page, id) => page.locator(`#${id}`).innerText()
const shot = (page, name) => (shots ? page.screenshot({ path: `${shots}/${name}.png` }) : null)

async function scenario(name, { args = [], context = {} }, body) {
  const browser = await chromium.launch({ channel: process.env.CHANNEL ?? 'msedge', args })
  try {
    const page = await (await browser.newContext(context)).newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    await page.goto(url)
    await body(page)
    assert.deepEqual(errors, [], 'errores en la consola')
    console.log(`ok    ${name}`)
  } catch (error) {
    process.exitCode = 1
    console.log(`FALLA ${name}\n${error.stack}`)
  } finally {
    await browser.close()
  }
}

await Promise.all([
  scenario('tono: frecuencia, nivel, pausa, picos y FFT', { context: { viewport: { width: 1280, height: 760 } } }, async (page) => {
    await shot(page, 'inicio')
    const height = await page.locator('#plot').evaluate((c) => c.clientHeight)
    await page.click('#tone')
    assert.equal(await page.locator('#plot').evaluate((c) => c.clientHeight), height, 'la gráfica cambia de alto al iniciar')
    for (const hz of [1000, 100, 9870]) {
      await page.fill('#tone-hz', String(hz))
      await page.waitForTimeout(1500)
      assert.ok(Math.abs(number(await text(page, 'dominant-hz')) - hz) < 1, `${hz}: ${await text(page, 'dominant-hz')}`)
      assert.ok(Math.abs(number(await text(page, 'dominant-db')) + 6.02) < 0.15, await text(page, 'dominant-db'))
    }
    await page.focus('#plot')
    await page.keyboard.press('ArrowRight')
    assert.match(await text(page, 'cursor-hz'), /1,00 kHz/)
    await page.keyboard.press('PageUp')
    assert.match(await text(page, 'cursor-hz'), /2,00 kHz/)
    await shot(page, 'tono-claro')
    await page.click('#pause')
    await page.waitForTimeout(100)
    const frozen = await page.locator('#plot').evaluate((c) => c.toDataURL())
    await page.fill('#tone-hz', '300')
    await page.waitForTimeout(500)
    assert.equal(await page.locator('#plot').evaluate((c) => c.toDataURL()), frozen, 'la pausa no congela')
    await page.click('#pause')
    await page.selectOption('#fft-size', '16384')
    await page.waitForTimeout(1500)
    assert.ok(Math.abs(number(await text(page, 'dominant-hz')) - 300) < 0.5)
    await page.click('#tone')
    await page.waitForFunction(() => document.querySelector('#dominant-hz').textContent === '—', null, { timeout: 2000 })
  }),
  scenario('micrófono simulado', { args: FAKE_MIC, context: { permissions: ['microphone'], colorScheme: 'dark', viewport: { width: 1280, height: 760 } } }, async (page) => {
    await page.selectOption('#peak-mode', 'hold')
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#dominant-hz').textContent.includes('Hz'), null, { timeout: 8000 })
    assert.match(await text(page, 'status'), /Micrófono a [\d,]+ kHz$/)
    await page.waitForTimeout(1200)
    await shot(page, 'mic-oscuro')
    await page.click('#mic')
    assert.equal(await text(page, 'status'), 'Detenido')
  }),
  scenario('permiso denegado, y la app sigue funcionando', { args: [...FAKE_MIC, '--deny-permission-prompts'] }, async (page) => {
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#message').textContent.includes('no tiene permiso'))
    await shot(page, 'denegado')
    await page.click('#tone')
    await page.waitForFunction(() => document.querySelector('#dominant-hz').textContent.includes('Hz'))
  }),
  scenario('micrófono desconectado y sin micrófono', { args: FAKE_MIC, context: { permissions: ['microphone'] } }, async (page) => {
    await page.evaluate(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async (c) => (window.stream = await original(c))
    })
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Micrófono a'))
    await page.evaluate(() => window.stream.getTracks()[0].dispatchEvent(new Event('ended')))
    assert.match(await text(page, 'message'), /Se perdió la conexión/)
    assert.equal(await page.evaluate(() => window.stream.getTracks()[0].readyState), 'ended', 'micrófono sin liberar')
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotFoundError') }
    })
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#message').textContent.includes('ningún micrófono'))
  }),
  scenario('móvil sin desbordamiento', { context: { viewport: { width: 375, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true } }, async (page) => {
    await page.tap('#tone')
    await page.waitForTimeout(1200)
    await page.locator('#plot').tap({ position: { x: 200, y: 100 } })
    assert.match(await text(page, 'cursor-hz'), /Hz/)
    assert.ok(await page.evaluate(() => Math.abs(plot.width - plot.clientWidth * devicePixelRatio) <= 2), 'canvas borroso')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'desborda a lo ancho')
    if (shots) await page.screenshot({ path: `${shots}/movil.png`, fullPage: true })
  }),
])
await server.close()
process.exit()
