// Verifica la app compilada en Edge real (o CHANNEL=chrome). Uso: npm run e2e
// Con SITE=<dirección> revisa un sitio ya publicado en vez de dist/.
// Con SHOTS=<carpeta> guarda capturas de pantalla.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

const shots = process.env.SHOTS
const server = process.env.SITE ? null : await preview({ preview: { port: 0 } })
const url = process.env.SITE ?? server.resolvedUrls.local[0]
const FAKE_MIC = ['--use-fake-device-for-media-stream']

const number = (text) => Number(text.replace('−', '-').replace(/\./g, '').replace(',', '.').match(/-?[\d.]+/)?.[0])
const text = (page, id) => page.locator(`#${id}`).innerText()
const shotFull = (page, name) => (shots ? page.screenshot({ path: `${shots}/${name}.png`, fullPage: true }) : null)
const shot = (page, name) => (shots ? page.screenshot({ path: `${shots}/${name}.png` }) : null)

/** Sustituye el micrófono por un tono puro de amplitud 0,5 (−6,02 dBFS). */
function installTone() {
  let oscillator
  navigator.mediaDevices.getUserMedia = async () => {
    const context = new AudioContext()
    const output = context.createMediaStreamDestination()
    oscillator = new OscillatorNode(context, { frequency: 1000 })
    oscillator.connect(new GainNode(context, { gain: 0.5 })).connect(output)
    oscillator.start()
    return output.stream
  }
  window.setTone = (hz) => oscillator.frequency.setValueAtTime(hz, 0)
}
const setTone = (page, hz) => page.evaluate((hz) => window.setTone(hz), hz)

async function scenario(name, { args = [], context = {}, tone = false }, body) {
  const browser = await chromium.launch({ channel: process.env.CHANNEL ?? 'msedge', args })
  try {
    const page = await (await browser.newContext(context)).newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    if (tone) await page.addInitScript(installTone)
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
  scenario('tono: frecuencia, nivel, pausa, picos y FFT', { tone: true, context: { viewport: { width: 1280, height: 760 } } }, async (page) => {
    await shot(page, 'inicio')
    const height = await page.locator('#plot').evaluate((c) => c.clientHeight)
    await page.click('#mic')
    assert.equal(await page.locator('#plot').evaluate((c) => c.clientHeight), height, 'la gráfica cambia de alto al iniciar')
    for (const hz of [1000, 100, 9870]) {
      await setTone(page, hz)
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
    await setTone(page, 300)
    await page.waitForTimeout(500)
    assert.equal(await page.locator('#plot').evaluate((c) => c.toDataURL()), frozen, 'la pausa no congela')
    await page.click('#pause')
    await page.selectOption('#fft-size', '16384')
    await page.waitForTimeout(1500)
    assert.ok(Math.abs(number(await text(page, 'dominant-hz')) - 300) < 0.5)
    await page.click('#mic')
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
    await page.evaluate(installTone)
    await page.click('#mic')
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
  scenario('espectrograma y marcas', { tone: true, context: { viewport: { width: 1280, height: 1000 } } }, async (page) => {
    const box = async (id) => page.locator(id).boundingBox()
    // Posición de una frecuencia y brillo del espectrograma en ese punto.
    const xOf = (hz, width) => 42 + (Math.log(hz / 20) / Math.log(1000)) * (width - 56)
    const brightness = (hz, y) => page.locator('#spectrogram').evaluate((c, [x, y]) => {
      const r = c.width / c.clientWidth
      const d = c.getContext('2d').getImageData(Math.round(x * r) - 2, Math.round(y * r), 5, 1).data
      let max = 0
      for (let i = 0; i < d.length; i += 4) max = Math.max(max, d[i] + d[i + 1] + d[i + 2])
      return max
    }, [xOf(hz, gram.width), y])
    let gram = await box('#spectrogram')
    await page.selectOption('#duration', '10')
    await page.click('#mic')
    await page.waitForTimeout(2500)
    await setTone(page, 5000)
    await page.waitForTimeout(2000)
    await page.click('#pause')
    gram = await box('#spectrogram')
    const plotHeight = gram.height - 48
    const recent = 22 + plotHeight * 0.08
    const older = 22 + plotHeight * 0.32
    assert.ok(await brightness(5000, recent) > 400 && await brightness(1000, recent) < 200, 'lo reciente debe ser 5 kHz')
    assert.ok(await brightness(1000, older) > 400 && await brightness(5000, older) < 200, 'lo anterior debe ser 1 kHz')

    // Marca en el espectrograma, en pausa: conserva frecuencia, nivel y hora.
    await page.locator('#spectrogram').click({ position: { x: xOf(1000, gram.width), y: older } })
    const first = page.locator('#marks li').nth(0)
    assert.match(await first.innerText(), /A las \d+:\d\d:\d\d: −(6|7),\d dBFS/)
    // Repetir el clic selecciona la marca en vez de duplicarla.
    await page.locator('#spectrogram').click({ position: { x: xOf(1000, gram.width), y: older } })
    assert.equal(await page.locator('#marks li').count(), 1)
    await page.keyboard.type('Tono <b>1</b>')
    // Marca en el espectro, por teclado y con el botón.
    const plot = await box('#plot')
    await page.locator('#plot').click({ position: { x: xOf(200, plot.width), y: 90 } })
    assert.match(await page.locator('#marks li').nth(1).innerText(), /(19|20)\d,\d Hz/)
    await page.click('#mark-dominant')
    assert.match(await page.locator('#marks li').nth(2).innerText(), /5,00 kHz/)
    await page.focus('#plot')
    await page.keyboard.press('Home')
    await page.keyboard.press('Enter')
    assert.equal(await page.locator('#marks li').count(), 4)
    assert.deepEqual(await box('#spectrogram'), gram, 'añadir marcas mueve las gráficas')
    // Arrastrar mueve el cursor sin marcar.
    await page.mouse.move(plot.x + 300, plot.y + 80)
    await page.mouse.down()
    await page.mouse.move(plot.x + 400, plot.y + 80, { steps: 4 })
    await page.mouse.up()
    assert.equal(await page.locator('#marks li').count(), 4)
    await page.mouse.move(plot.x + xOf(600, plot.width), gram.y + older)
    await shotFull(page, 'marcas')
    await page.locator('#marks li button').nth(3).click()

    for (const [view, spectrum, spectrogram] of [['spectrogram', false, true], ['spectrum', true, false], ['both', true, true]]) {
      await page.selectOption('#view', view)
      assert.equal(await page.locator('#plot').isVisible(), spectrum)
      assert.equal(await page.locator('#spectrogram').isVisible(), spectrogram)
    }
    await page.waitForTimeout(100)
    assert.ok(await brightness(1000, older) > 400, 'al volver a mostrarlo se conserva la historia')

    await page.reload()
    assert.equal(await page.locator('#marks li').count(), 3)
    assert.equal(await page.locator('#marks input').first().inputValue(), 'Tono <b>1</b>')
    page.on('dialog', (d) => d.accept())
    await page.click('#marks-clear')
    assert.equal(await page.locator('#marks li').count(), 0)
  }),
  scenario('altura de las gráficas y sensibilidad', { args: FAKE_MIC, context: { permissions: ['microphone'], viewport: { width: 1280, height: 1000 } } }, async (page) => {
    const height = (id) => page.locator(id).evaluate((e) => e.offsetHeight)
    const drag = async (id, dy) => {
      const b = await page.locator(`${id} .resizer`).boundingBox()
      await page.mouse.move(b.x + b.width / 2, b.y + 7)
      await page.mouse.down()
      await page.mouse.move(b.x + b.width / 2, b.y + 7 + dy, { steps: 5 })
      await page.mouse.up()
    }
    const before = [await height('#spectrum-box'), await height('#spectrogram-box')]
    await drag('#spectrum-box', -80)
    await drag('#spectrogram-box', 120)
    assert.deepEqual([await height('#spectrum-box'), await height('#spectrogram-box')], [before[0] - 80, before[1] + 120])
    await page.focus('#spectrum-box .resizer')
    await page.keyboard.press('ArrowDown')
    assert.equal(await height('#spectrum-box'), before[0] - 60)
    await drag('#spectrum-box', -900)
    assert.equal(await height('#spectrum-box'), 150, 'altura mínima')
    await page.selectOption('#view', 'spectrum')
    assert.ok(await height('#spectrum-box') > 400, 'cada vista tiene su altura')
    assert.ok(await page.locator('#reset-size').isHidden())

    await page.reload()
    assert.deepEqual([await height('#spectrum-box'), await height('#spectrogram-box')], [150, before[1] + 120])
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#dominant-hz').textContent.includes('Hz'), null, { timeout: 8000 })
    await page.waitForTimeout(2500)
    await page.click('#pause')
    await page.waitForTimeout(100)
    const light = () => page.locator('#spectrogram').evaluate((c) => {
      const d = c.getContext('2d').getImageData(c.width / 4, 30, c.width / 2, c.height - 70).data
      let sum = 0
      for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]
      return sum
    })
    const set = async (id, value) => { await page.locator(id).fill(String(value)); await page.waitForTimeout(100); return light() }
    const [low, high] = [await set('#sensitivity', 50), await set('#sensitivity', 110)]
    assert.ok(high > low * 1.05, `más sensibilidad debe dar más color: ${low} → ${high}`)
    const [narrow, wide] = [await set('#span', 25), await set('#span', 100)]
    assert.ok(narrow > wide, 'menos rango debe dar más contraste')
    await page.click('#auto-color')
    const values = [await page.inputValue('#sensitivity'), await page.inputValue('#span')]
    assert.notDeepEqual(values, ['110', '100'])
    await page.waitForTimeout(100)
    await shotFull(page, 'tamano')
    await page.locator('#spectrogram-box .resizer').dblclick()
    assert.equal(await height('#spectrogram-box'), before[1])
    await page.click('#reset-size')
    assert.equal(await height('#spectrum-box'), before[0])
    await page.reload()
    assert.deepEqual([await page.inputValue('#sensitivity'), await page.inputValue('#span')], values)
    assert.equal(await height('#spectrum-box'), before[0])
  }),
  scenario('tema oscuro por defecto y elección guardada', { context: { colorScheme: 'light' } }, async (page) => {
    const theme = () => page.evaluate(() => [document.documentElement.dataset.theme, document.querySelector('#theme').value])
    assert.deepEqual(await theme(), ['dark', 'dark'])
    for (const [choice, applied] of [['auto', 'light'], ['light', 'light'], ['dark', 'dark']]) {
      await page.selectOption('#theme', choice)
      await page.reload()
      assert.deepEqual(await theme(), [applied, choice])
    }
    assert.equal(await page.locator('#tone, #tone-hz').count(), 0)
  }),
  scenario('móvil sin desbordamiento', { tone: true, context: { viewport: { width: 375, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true } }, async (page) => {
    await page.tap('#mic')
    await page.waitForTimeout(1200)
    await page.locator('#plot').tap({ position: { x: 200, y: 100 } })
    assert.match(await text(page, 'cursor-hz'), /Hz/)
    assert.ok((await page.locator('#view').boundingBox()).width > 150, 'selector de vista cortado')
    assert.ok(await page.evaluate(() => Math.abs(plot.width - plot.clientWidth * devicePixelRatio) <= 2), 'canvas borroso')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'desborda a lo ancho')
    if (shots) await page.screenshot({ path: `${shots}/movil.png`, fullPage: true })
  }),
])
await server?.close()
process.exit()
