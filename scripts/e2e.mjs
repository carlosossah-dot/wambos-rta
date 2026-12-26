// Verifica la app compilada en Edge real (o CHANNEL=chrome). Uso: npm run e2e
// Con SITE=<dirección> revisa un sitio ya publicado en vez de dist/.
// Con SHOTS=<carpeta> guarda capturas de pantalla.
import assert from 'node:assert/strict'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname } from 'node:path'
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
  let gain
  navigator.mediaDevices.getUserMedia = async () => {
    const context = new AudioContext()
    const output = context.createMediaStreamDestination()
    oscillator = new OscillatorNode(context, { frequency: 1000 })
    gain = new GainNode(context, { gain: 0.5 })
    oscillator.connect(gain).connect(output)
    oscillator.start()
    return output.stream
  }
  window.setGain = (value) => gain.gain.setValueAtTime(value, 0)
  window.setTone = (hz) => oscillator.frequency.setValueAtTime(hz, 0)
}
const setTone = (page, hz) => page.evaluate((hz) => window.setTone(hz), hz)

/** Inicia la captura y espera a que llegue señal: el arranque del audio varía según la carga. */
async function startTone(page) {
  const from = Date.now()
  await page.click('#mic')
  await page.waitForFunction(() => document.querySelector('#dominant-hz').textContent.includes('Hz'), null, { timeout: 15000 })
  if (process.env.TIMES) console.log(`      señal en ${Date.now() - from} ms`)
}

const scenarios = []
const scenario = (...args) => scenarios.push(args)

/** Servidor propio de dist/, que se puede apagar o hacer que publique otra versión. */
/** Versión del service worker ya compactado: 12 cifras hexadecimales entre comillas. */
const VERSION = /(?<=[`'"])[0-9a-f]{12}(?=[`'"])/

async function serveDist() {
  assert.match(await readFile(new URL('../dist/sw.js', import.meta.url), 'utf8'), VERSION)
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }
  const state = { suffix: '' }
  const http = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://x').pathname.replace(/\/$/, '/index.html')
    try {
      const body = await readFile(new URL(`../dist${path}`, import.meta.url))
      response.setHeader('content-type', types[extname(path)] ?? 'application/octet-stream')
      response.end(path === '/sw.js' ? body.toString().replace(VERSION, `$&${state.suffix}`) : body)
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise((done) => http.listen(0, 'localhost', done))
  return {
    url: `http://localhost:${http.address().port}/`,
    publish: () => (state.suffix += 'x'),
    stop: () => new Promise((done) => { http.close(done); http.closeAllConnections() }),
  }
}

async function run(name, { args = [], context = {}, tone = false }, body) {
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

scenario('tono: frecuencia, nivel, pausa, picos y FFT', { tone: true, context: { viewport: { width: 1280, height: 760 } } }, async (page) => {
    await shot(page, 'inicio')
    const height = await page.locator('#plot').evaluate((c) => c.clientHeight)
    await startTone(page)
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
})
scenario('micrófono simulado', { args: FAKE_MIC, context: { permissions: ['microphone'], colorScheme: 'dark', viewport: { width: 1280, height: 760 } } }, async (page) => {
    await page.selectOption('#peak-mode', 'hold')
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#dominant-hz').textContent.includes('Hz'), null, { timeout: 8000 })
    assert.match(await text(page, 'status'), /Micrófono a [\d,]+ kHz$/)
    await page.waitForTimeout(1200)
    await shot(page, 'mic-oscuro')
    await page.click('#mic')
    assert.match(await text(page, 'status'), /^Detenido/)
})
scenario('permiso denegado, y la app sigue funcionando', { args: [...FAKE_MIC, '--deny-permission-prompts'] }, async (page) => {
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('no tiene permiso'))
    await shot(page, 'denegado')
    await page.evaluate(installTone)
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#dominant-hz').textContent.includes('Hz'))
})
scenario('micrófono desconectado y sin micrófono', { args: FAKE_MIC, context: { permissions: ['microphone'] } }, async (page) => {
    await page.evaluate(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      navigator.mediaDevices.getUserMedia = async (c) => (window.stream = await original(c))
    })
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Micrófono a'))
    await page.evaluate(() => window.stream.getTracks()[0].dispatchEvent(new Event('ended')))
    assert.match(await text(page, 'status'), /Se perdió la conexión/)
    assert.equal(await page.evaluate(() => window.stream.getTracks()[0].readyState), 'ended', 'micrófono sin liberar')
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotFoundError') }
    })
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('ningún micrófono'))
})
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
    await startTone(page)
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
    await page.evaluate(() => scrollTo(0, 0)) // el botón de marcar pudo desplazar la página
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
})
scenario('bandas de 1/3 de octava y etiqueta fija', { tone: true, context: { viewport: { width: 1280, height: 1000 } } }, async (page) => {
    await page.selectOption('#spectrum-mode', 'bands')
    await page.selectOption('#duration', '10')
    await startTone(page)
    await page.waitForTimeout(1500)
    const box = await page.locator('#plot').boundingBox()
    const xOf = (hz) => 42 + (Math.log(hz / 20) / Math.log(1000)) * (box.width - 56)
    const hover = async (hz) => {
      await page.mouse.move(box.x + xOf(hz), box.y + 100)
      return [await text(page, 'cursor-hz'), number(await text(page, 'cursor-db'))]
    }
    const [name, level] = await hover(1050)
    assert.equal(name, 'Banda 1 kHz')
    assert.ok(Math.abs(level + 6.02) < 0.2, `banda de 1 kHz: ${level}`)
    const [next, nextLevel] = await hover(1250)
    assert.equal(next, 'Banda 1,25 kHz')
    assert.ok(Math.abs(nextLevel + 24.1) < 1, `banda vecina: ${nextLevel}`)
    await page.mouse.click(box.x + xOf(1050), box.y + 100)
    await page.mouse.click(box.x + xOf(950), box.y + 100) // misma banda: no duplica
    assert.equal(await page.locator('#marks li').count(), 1)
    assert.match(await page.locator('#marks li').innerText(), /1,00 kHz|1000,0 Hz/)
    assert.match(await page.locator('#marks li').innerText(), /Banda al marcar: −(6,0|6,1|5,9)/)
    await page.focus('#plot')
    await page.keyboard.press('ArrowRight')
    assert.equal(await text(page, 'cursor-hz'), 'Banda 1,25 kHz')

    // La etiqueta de una marca del espectrograma no baja; el círculo, sí.
    const gram = page.locator('#spectrogram')
    await page.waitForTimeout(1500) // que ya haya sonido a esa altura
    await gram.click({ position: { x: xOf(200), y: 40 } })
    await page.mouse.move(5, 5)
    const markRows = () => gram.evaluate((c, x) => {
      const r = c.width / c.clientWidth
      const at = (dx) => c.getContext('2d').getImageData(Math.round((x + dx) * r), 0, 1, c.height).data
      const rows = (d) => [...Array(c.height).keys()].filter((y) => Math.abs(d[y * 4] - 220) + Math.abs(d[y * 4 + 1] - 184) + Math.abs(d[y * 4 + 2] - 250) < 60)
      return { badge: rows(at(-6.5)).filter((y) => y < 42 * r), ring: Math.max(...rows(at(-5))) }
    }, xOf(200))
    await page.waitForTimeout(500)
    const first = await markRows()
    await page.waitForTimeout(2500)
    const later = await markRows()
    assert.ok(first.badge.length > 8, 'falta la etiqueta')
    assert.deepEqual(later.badge, first.badge, 'la etiqueta se movió')
    assert.ok(later.ring > first.ring + 8, `el círculo debe bajar: ${first.ring} → ${later.ring}`)
    // Pulsar la etiqueta selecciona la marca en vez de crear otra.
    await gram.click({ position: { x: xOf(200), y: 33 } })
    assert.equal(await page.locator('#marks li').count(), 2)
    await shotFull(page, 'bandas')
    await page.reload()
    assert.equal(await page.inputValue('#spectrum-mode'), 'bands')
})
scenario('ponderaciones A, C y Z', { tone: true, context: { viewport: { width: 1280, height: 1000 } } }, async (page) => {
  await startTone(page)
  await setTone(page, 100)
  await page.waitForTimeout(2500)
  await page.click('#pause') // también debe funcionar en pausa
  const box = await page.locator('#plot').boundingBox()
  const x = 42 + (Math.log(100 / 20) / Math.log(1000)) * (box.width - 56)
  const image = (id) => page.locator(id).evaluate((c) => c.toDataURL())
  const images = new Set()
  for (const [w, expected, unit] of [['A', -25.2, 'dBFS(A)'], ['C', -6.3, 'dBFS(C)'], ['Z', -6.0, 'dBFS']]) {
    await page.selectOption('#weighting', w)
    await page.waitForTimeout(200)
    for (const id of ['total', 'dominant-db']) {
      const shown = await text(page, id)
      assert.ok(shown.endsWith(` ${unit}`) && Math.abs(number(shown) - expected) < 0.25, `${w} ${id}: ${shown}`)
    }
    images.add(await image('#plot')).add(await image('#spectrogram'))
    await page.selectOption('#spectrum-mode', 'bands')
    await page.mouse.move(box.x + x, box.y + 100)
    const band = await text(page, 'cursor-db')
    assert.ok(band.endsWith(` ${unit}`) && Math.abs(number(band) - expected) < 0.4, `banda ${w}: ${band}`)
    await page.selectOption('#spectrum-mode', 'fft')
  }
  assert.equal(images.size, 6, 'las gráficas deben cambiar con cada ponderación')
  await page.selectOption('#weighting', 'A')
  await page.waitForTimeout(200)
  await page.click('#mark-dominant')  // la curva puede quedar hasta 1,4 dB por debajo entre dos bins
  await page.selectOption('#weighting', 'C')
  await page.waitForTimeout(200)
  assert.match(await page.locator('#marks li').innerText(), /Ahora −[67],\d dBFS\(C\)[^]*Al marcar: −25,\d dBFS\(A\)/)
  await shotFull(page, 'ponderacion')
  await page.reload()
  assert.equal(await page.inputValue('#weighting'), 'C')
  assert.match(await page.locator('#marks li').innerText(), /Al marcar: −25,\d dBFS\(A\)/)
})
scenario('instalable, sin conexión y con pantalla encendida', { tone: true }, async (page) => {
  // En local se apaga el servidor de verdad; en un sitio publicado se corta la red.
  const own = process.env.SITE ? null : await serveDist()
  await page.addInitScript(() => {
    window.locks = 0
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
      window.locks++
      return { released: false, release: async () => { window.locks-- } }
    } } })
  })
  await page.goto(own?.url ?? url)
  await page.locator('#offline-ready').waitFor({ timeout: 15000 })
  assert.ok(await page.locator('#update').isHidden(), 'la primera instalación no es una actualización')
  const cdp = await page.context().newCDPSession(page)
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
  assert.deepEqual(installabilityErrors.map((e) => e.errorId).filter((id) => id !== 'in-incognito'), [])
  if (own) await own.stop()
  else await page.context().setOffline(true)
  await page.reload()
  await startTone(page)
  assert.ok(Math.abs(number(await text(page, 'dominant-hz')) - 1000) < 1)
  const locks = () => page.evaluate(() => window.locks)
  assert.equal(await locks(), 1, 'pantalla encendida al medir')
  await page.click('#pause')
  assert.equal(await locks(), 0, 'la pausa libera la pantalla')
  await page.click('#pause')
  await page.waitForTimeout(50)
  await page.click('#mic')
  await page.waitForTimeout(50)
  assert.equal(await locks(), 0, 'al detener se libera la pantalla')
})
if (!process.env.SITE) scenario('actualización y exportación', { tone: true }, async (page) => {
  const own = await serveDist()
  await page.goto(own.url)
  await page.locator('#offline-ready').waitFor({ timeout: 15000 })
  await startTone(page)
  await page.click('#mark-dominant')
  await page.fill('#marks input', 'Prueba')
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#marks-export')])
  assert.match(download.suggestedFilename(), /^marcas-\d{4}-\d\d-\d\d\.csv$/)
  assert.match(await readFile(await download.path(), 'utf8'), /1;"Prueba";(1000|999),\d;-(6|5),\d;dBFS;Frecuencia;/)

  own.publish()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.locator('#update').waitFor({ timeout: 10000 })
  assert.match(await text(page, 'status'), /Micrófono a/, 'el aviso no debe interrumpir la medida')
  await Promise.all([page.waitForEvent('load'), page.click('#update-apply')])
  await page.locator('#offline-ready').waitFor()
  assert.ok(await page.locator('#update').isHidden())
  const caches = await page.evaluate(() => window.caches.keys())
  assert.ok(caches.length === 1 && caches[0].endsWith('x'), `cachés: ${caches}`)
  assert.equal(await page.inputValue('#marks input'), 'Prueba')
  await own.stop()
})
scenario('curva de referencia', { tone: true, context: { viewport: { width: 1280, height: 1100 } } }, async (page) => {
  assert.ok(await page.locator('#reference-save').isDisabled())
  await startTone(page)
  await page.waitForTimeout(800)
  await page.click('#reference-save')
  assert.match(await text(page, 'reference-save'), /Promediando/)
  await page.locator('#references li').waitFor({ timeout: 10000 })
  await page.evaluate(() => window.setGain(0.25)) // la mitad: −6,02 dB
  await page.waitForTimeout(1500)
  const box = await page.locator('#plot').boundingBox()
  const x = box.x + 42 + (Math.log(50) / Math.log(1000)) * (box.width - 56)
  const difference = async (name = 'Referencia 1') => {
    await page.mouse.move(5, 5)
    await page.mouse.move(x, box.y + 100)
    return number((await text(page, 'cursor-db')).match(new RegExp(`\\((.*) vs\\. ${name}\\)`))?.[1] ?? '')
  }
  // Píxeles del color de la referencia, para saber si está dibujada.
  const drawn = (...rgb) => page.locator('#plot').evaluate((c, [r = 255, g = 95, b = 162]) => {
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
    let count = 0
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < 30) count++
    return count
  }, rgb)
  for (const mode of ['fft', 'bands']) {
    await page.selectOption('#spectrum-mode', mode)
    for (const w of ['Z', 'A']) {
      await page.selectOption('#weighting', w)
      const d = await difference()
      assert.ok(Math.abs(d + 6.02) < 0.2, `${mode} ${w}: ${d}`)
    }
    assert.ok(await drawn() > 100, `falta la referencia en ${mode}`)
    await shotFull(page, `referencia-${mode}`)
  }
  await page.locator('#references [type=checkbox]').uncheck()
  await page.waitForTimeout(100)
  assert.equal(await drawn(), 0, 'debe ocultarse')
  assert.doesNotMatch(await text(page, 'cursor-db'), /vs\./)
  await page.locator('#references [type=checkbox]').check()
  await page.fill('#references [type=text]', 'Sin ecualizar')

  // Segunda referencia, en pausa: se guarda al momento, con otro color, y pasa a ser la comparada.
  await page.selectOption('#spectrum-mode', 'fft')
  await page.selectOption('#weighting', 'Z')
  await page.click('#pause')
  await page.click('#reference-save')
  assert.equal(await page.locator('#references li').count(), 2)
  assert.ok(Math.abs(await difference('Referencia 2')) < 0.3)
  assert.ok(await drawn() > 100 && await drawn(116, 170, 255) > 100, 'deben verse las dos')
  await shotFull(page, 'referencias')
  await page.locator('#references .compare').first().click()
  assert.ok(Math.abs(await difference('Sin ecualizar') + 6.02) < 0.2)
  // Ocultar la comparada pasa a la otra.
  await page.locator('#references [type=checkbox]').first().uncheck()
  assert.ok(Math.abs(await difference('Referencia 2')) < 0.3)
  await page.locator('#references .compare').first().click() // vuelve a mostrarla

  // Todo se conserva al recargar y se ve sin capturar.
  await page.reload()
  await page.waitForTimeout(200)
  assert.ok(await drawn() > 100 && await drawn(116, 170, 255) > 100, 'deben conservarse al recargar')
  assert.equal(await page.locator('#references [type=text]').first().inputValue(), 'Sin ecualizar')
  assert.equal(await page.locator('#references .compare').first().getAttribute('aria-pressed'), 'true')
  // Detenida, nada tapa las referencias ni mueve las gráficas.
  const covering = () => page.locator('#plot').evaluate((c) => {
    const b = c.getBoundingClientRect()
    return document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === c && b.y + scrollY
  })
  const stopped = await covering()
  assert.ok(stopped, 'hay algo encima de la gráfica')
  await startTone(page)
  assert.equal(await covering(), stopped, 'iniciar no debe mover la gráfica')
  await page.click('#mic')
  await page.selectOption('#fft-size', '16384')
  assert.match(await text(page, 'reference-info'), /«Sin ecualizar» se midió con FFT de 4096/)

  // Hasta seis.
  await startTone(page)
  await page.click('#pause')
  for (let i = 3; i <= 6; i++) await page.click('#reference-save')
  assert.ok(await page.locator('#reference-save').isDisabled(), 'máximo de seis')
  await shotFull(page, 'referencias-seis')
  page.on('dialog', (d) => d.accept())
  await page.locator('#references .remove').first().click()
  assert.equal(await page.locator('#references li').count(), 5)
  assert.ok(await page.locator('#reference-save').isEnabled())
  await page.waitForTimeout(100)
  assert.equal(await drawn(), 0)

  // La referencia única de la versión anterior pasa a la lista.
  await page.evaluate(() => {
    const { items: [{ curve, bands, fftSize, time }] } = JSON.parse(localStorage.getItem('references'))
    localStorage.removeItem('references')
    localStorage.setItem('reference', JSON.stringify({ curve, bands, fftSize, time }))
  })
  await page.reload()
  assert.equal(await page.locator('#references li').count(), 1)
  assert.equal(await page.evaluate(() => localStorage.getItem('reference')), null)
  await page.reload()
  assert.equal(await page.locator('#references li').count(), 1)
})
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
})
scenario('tema oscuro por defecto y elección guardada', { context: { colorScheme: 'light' } }, async (page) => {
    const theme = () => page.evaluate(() => [document.documentElement.dataset.theme, document.querySelector('#theme').value])
    assert.deepEqual(await theme(), ['dark', 'dark'])
    for (const [choice, applied] of [['auto', 'light'], ['light', 'light'], ['dark', 'dark']]) {
      await page.selectOption('#theme', choice)
      await page.reload()
      assert.deepEqual(await theme(), [applied, choice])
    }
    assert.equal(await page.locator('#tone, #tone-hz').count(), 0)
})
/** Tamaño y colores presentes en un PNG, leído por el propio navegador. */
const inspectPng = (page, base64) => page.evaluate(async (data) => {
  const image = new Image()
  image.src = `data:image/png;base64,${data}`
  await image.decode()
  const c = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
  const ctx = c.getContext('2d')
  ctx.drawImage(image, 0, 0)
  const d = ctx.getImageData(0, 0, c.width, c.height).data
  const count = (r, g, b) => { let n = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < 30) n++; return n }
  return { width: c.width, height: c.height, trace: count(63, 211, 186), reference: count(255, 95, 162), bright: count(255, 250, 214) }
}, base64)
scenario('guardar imagen en el ordenador', { tone: true, context: { viewport: { width: 1280, height: 1000 } } }, async (page) => {
  assert.ok(await page.locator('#save-image').isDisabled())
  await startTone(page)
  await page.click('#mark-dominant')
  await page.fill('#marks input', 'Zumbido de prueba')
  await page.waitForTimeout(500)
  await page.click('#pause')
  const save = async (name) => {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#save-image')])
    assert.match(download.suggestedFilename(), /^wambos-rta-\d{4}-\d\d-\d\d-\d{6}\.png$/)
    if (shots) await copyFile(await download.path(), `${shots}/${name}.png`)
    return inspectPng(page, await readFile(await download.path(), 'base64'))
  }
  const plain = await save('imagen-sin-referencia')
  assert.ok(plain.trace > 100 && plain.reference === 0, JSON.stringify(plain))
  await page.click('#reference-save') // en pausa coincide con la medida y la tapa
  const both = await save('imagen-pc')
  assert.ok(both.reference > 100 && both.bright > 20, JSON.stringify(both))
  await page.selectOption('#view', 'spectrogram')
  const one = await save('imagen-espectrograma')
  assert.ok(one.reference < both.reference / 10 && one.bright > 20, JSON.stringify(one))
  assert.equal(one.width, both.width)
})
scenario('compartir imagen en el móvil', { tone: true, context: { viewport: { width: 390, height: 700 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true } }, async (page) => {
  await page.evaluate(() => {
    navigator.canShare = () => true
    navigator.share = async ({ files: [file] }) => {
      const bytes = new Uint8Array(await file.arrayBuffer())
      let text = ''
      for (const b of bytes) text += String.fromCharCode(b)
      window.shared = { name: file.name, type: file.type, active: navigator.userActivation.isActive, data: btoa(text) }
    }
  })
  await startTone(page)
  await page.locator('#mark-dominant').tap()
  await page.locator('#save-image').tap()
  await page.waitForFunction(() => window.shared)
  const { data, ...file } = await page.evaluate(() => window.shared)
  assert.match(file.name, /\.png$/)
  assert.deepEqual([file.type, file.active], ['image/png', true])
  const image = await inspectPng(page, data)
  assert.ok(image.width >= 1000 && image.trace > 100, JSON.stringify(image))
  if (shots) await writeFile(`${shots}/imagen-movil.png`, data, 'base64')
})
scenario('referencia en el móvil', { tone: true, context: { viewport: { width: 390, height: 700 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true } }, async (page) => {
  await page.selectOption('#view', 'spectrogram')
  await startTone(page)
  // En el móvil, iniciar y detener tampoco mueve las gráficas.
  const top = () => page.locator('#spectrogram').evaluate((c) => Math.round(c.getBoundingClientRect().y + scrollY))
  const running = await top()
  await page.locator('#mic').tap()
  assert.match(await text(page, 'status'), /^Detenido/)
  assert.equal(await top(), running)
  await shotFull(page, 'detenido-movil')
  await startTone(page)
  await page.locator('#reference-save').tap()
  await page.locator('#references li').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200) // desplazamiento suave
  const box = await page.locator('#spectrum-box').boundingBox()
  assert.ok(box && box.y >= 0 && box.y + box.height <= 700, `la gráfica debe quedar a la vista: ${JSON.stringify(box)}`)
  await page.locator('#plot').tap({ position: { x: 200, y: 150 } })
  await page.waitForTimeout(200)
  assert.match(await text(page, 'cursor-db'), /vs\. Referencia 1/)
  assert.match(await text(page, 'version'), /^Versión del \d/)
  await shot(page, 'referencia-movil')
  await shotFull(page, 'referencia-movil-entera')
  const cut = await page.evaluate(() => [...document.querySelectorAll('button')]
    .filter((b) => b.scrollHeight > b.clientHeight || b.scrollWidth > b.clientWidth).map((b) => b.textContent))
  assert.deepEqual(cut, [], 'botones con el texto cortado')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'desborda a lo ancho')
})
scenario('móvil sin desbordamiento', { tone: true, context: { viewport: { width: 375, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true } }, async (page) => {
    await page.tap('#mic')
    await page.waitForTimeout(1200)
    await page.locator('#plot').tap({ position: { x: 200, y: 100 } })
    assert.match(await text(page, 'cursor-hz'), /Hz/)
    assert.ok((await page.locator('#view').boundingBox()).width > 150, 'selector de vista cortado')
    assert.ok(await page.evaluate(() => Math.abs(plot.width - plot.clientWidth * devicePixelRatio) <= 2), 'canvas borroso')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'desborda a lo ancho')
    if (shots) await page.screenshot({ path: `${shots}/movil.png`, fullPage: true })
})

// Más navegadores a la vez compiten por el procesador y falsean los tiempos del audio.
const next = async () => {
  while (scenarios.length) await run(...scenarios.shift())
}
await Promise.all([next(), next(), next(), next()])
await server?.close()
process.exit()
