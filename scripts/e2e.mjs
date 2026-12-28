// Verifica la app compilada en Edge real (o CHANNEL=chrome). Uso: npm run e2e
// Con SITE=<dirección> revisa un sitio ya publicado en vez de dist/.
// Con ONLY=<texto> ejecuta solo los escenarios cuyo nombre lo contiene.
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
/** Texto visible, con los espacios duros como normales. */
const plain = async (locator) => (await locator.innerText()).replaceAll('\u00a0', ' ')
const text = (page, id) => plain(page.locator(`#${id}`))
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

/** Hace algo con la ventana de ajustes abierta, y la cierra para que no tape las gráficas. */
async function configure(page, action) {
  await page.evaluate(() => document.querySelector('#settings').show())
  const result = await action()
  await page.evaluate(() => document.querySelector('#settings').close())
  return result
}
const choose = (page, id, value) => configure(page, () => page.selectOption(id, value))

const scenarios = []
const scenario = (...args) => args[0].includes(process.env.ONLY ?? '') && scenarios.push(args)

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

async function run(name, { args = [], context = {}, tone = false, splash = false, panel = true }, body) {
  const browser = await chromium.launch({ channel: process.env.CHANNEL ?? 'msedge', args })
  try {
    const page = await (await browser.newContext(context)).newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
    if (tone) await page.addInitScript(installTone)
    if (!splash) await page.addInitScript(() => sessionStorage.setItem('splash', 'seen'))
    // Casi todos los escenarios usan las listas del panel lateral, que por defecto está cerrado.
    if (panel) await page.addInitScript(() => localStorage.setItem('panel', '1'))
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
    await choose(page, '#fft-size', '16384')
    await page.waitForTimeout(1500)
    assert.ok(Math.abs(number(await text(page, 'dominant-hz')) - 300) < 0.5)
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#dominant-hz').textContent === '—', null, { timeout: 2000 })
})
scenario('micrófono simulado', { args: FAKE_MIC, context: { permissions: ['microphone'], colorScheme: 'dark', viewport: { width: 1280, height: 760 } } }, async (page) => {
    await choose(page, '#peak-mode', 'hold')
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
scenario('aviso cuando deja de llegar audio', { tone: true }, async (page) => {
    await page.evaluate(() => {
      const Original = window.AudioContext
      window.contexts = []
      window.AudioContext = class extends Original {
        constructor(...args) { super(...args); window.contexts.push(this) }
      }
    })
    await startTone(page)
    const waitStatus = (start) =>
      page.waitForFunction((start) => document.querySelector('#status').textContent.startsWith(start), start, { timeout: 6000 })
    await page.evaluate(() => Promise.all(window.contexts.map((context) => context.suspend())))
    await waitStatus('No llega audio')
    assert.match(await text(page, 'notice'), /^No llega audio/)
    // En pausa manda la pausa; al reanudar sin audio, vuelve el aviso.
    await page.evaluate(() => document.querySelector('#pause').click())
    assert.equal(await text(page, 'status'), 'En pausa')
    await page.evaluate(() => document.querySelector('#pause').click())
    assert.match(await text(page, 'status'), /^No llega audio/)
    await page.evaluate(() => Promise.all(window.contexts.map((context) => context.resume())))
    await waitStatus('Micrófono a')
    assert.equal(await page.locator('#notice').textContent(), '')
})
scenario('entrada: elegir micrófono', { args: FAKE_MIC, context: { permissions: ['microphone'], viewport: { width: 1280, height: 760 } } }, async (page) => {
    const running = () => page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Micrófono a'))
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('wambos-rta-input')))
    const chosen = () => page.locator('#input-device').evaluate((s) => s.selectedOptions[0].text)
    await page.click('#mic')
    await running()
    await page.waitForFunction(() => document.querySelectorAll('#input-device option').length > 2)
    const names = await page.locator('#input-device option').allTextContents()
    assert.equal(names[0], 'Predeterminado del sistema')
    // Cambiar mientras mide reinicia la captura con el nuevo.
    await configure(page, () => page.selectOption('#input-device', { label: names[2] }))
    await page.waitForFunction((name) => document.querySelector('#input-info').textContent === `En uso: ${name}.`, names[2])
    await configure(page, () => shot(page, 'entrada'))
    await page.click('#pause')
    assert.ok(await page.locator('#input-device').isDisabled(), 'en pausa borraría la gráfica')
    await page.reload()
    assert.equal(await chosen(), names[2])

    // Con otro identificador pero el mismo nombre, lo encuentra y lo actualiza.
    const { id } = await saved()
    await page.evaluate((label) => localStorage.setItem('wambos-rta-input', JSON.stringify({ id: 'viejo', label, channel: 0 })), names[2])
    await page.reload()
    await page.click('#mic')
    await running()
    assert.equal((await saved()).id, id)
    assert.match(await page.locator('#input-info').textContent(), new RegExp(names[2]))

    // Si no está conectado lo dice, en vez de medir con otro.
    await page.evaluate(() => localStorage.setItem('wambos-rta-input', JSON.stringify({ id: 'viejo', label: 'Interfaz USB', channel: 2 })))
    await page.reload()
    await page.click('#mic')
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('El micrófono elegido no está conectado'))
    assert.equal(await chosen(), 'Interfaz USB (no conectado)')
    await choose(page, '#input-device', '')
    await page.click('#mic')
    await running()
})
scenario('entrada: elegir canal', { context: { viewport: { width: 1280, height: 760 } } }, async (page) => {
    // Interfaz estéreo con el micrófono solo en el canal 2.
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        const context = new AudioContext()
        const output = context.createMediaStreamDestination()
        const merger = new ChannelMergerNode(context, { numberOfInputs: 2 })
        const oscillator = new OscillatorNode(context, { frequency: 1000 })
        oscillator.connect(new GainNode(context, { gain: 0.5 })).connect(merger, 0, 1)
        merger.connect(output)
        oscillator.start()
        return output.stream
      }
    })
    const level = async () => (await page.waitForTimeout(1200), number(await text(page, 'dominant-db')))
    await startTone(page)
    assert.deepEqual(await page.locator('#input-channel option').allTextContents(), ['Mezcla de 1 y 2', 'Canal 1', 'Canal 2'])
    assert.ok(Math.abs((await level()) + 12.04) < 0.15, `mezcla: ${await text(page, 'dominant-db')}`)
    await choose(page, '#input-channel', '2')
    assert.ok(Math.abs((await level()) + 6.02) < 0.15, `canal 2: ${await text(page, 'dominant-db')}`)
    await choose(page, '#input-channel', '1')
    await page.waitForFunction(() => document.querySelector('#dominant-hz').textContent === '—', null, { timeout: 5000 })
    await choose(page, '#input-channel', '2')
    // Se recuerda al volver a iniciar.
    await page.click('#mic')
    assert.ok(await page.locator('#input-channel').isDisabled())
    await startTone(page)
    assert.equal(await page.inputValue('#input-channel'), '2')
    assert.ok(Math.abs((await level()) + 6.02) < 0.15)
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
    await choose(page, '#duration', '10')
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
    assert.match(await plain(first), /A las \d+:\d\d:\d\d: −(6|7),\d dBFS/)
    // Repetir el clic selecciona la marca en vez de duplicarla.
    await page.locator('#spectrogram').click({ position: { x: xOf(1000, gram.width), y: older } })
    assert.equal(await page.locator('#marks li').count(), 1)
    await page.keyboard.type('Tono <b>1</b>')
    // Marca en el espectro, por teclado y con el botón.
    const plot = await box('#plot')
    await page.locator('#plot').click({ position: { x: xOf(200, plot.width), y: 90 } })
    assert.match(await plain(page.locator('#marks li').nth(1)), /(19|20)\d,\d Hz/)
    await page.click('#mark-dominant')
    assert.match(await plain(page.locator('#marks li').nth(2)), /5,00 kHz/)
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
      await choose(page, '#view', view)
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
    await choose(page, '#spectrum-mode', 'bands')
    await choose(page, '#duration', '10')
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
    assert.match(await plain(page.locator('#marks li')), /1,00 kHz|1000,0 Hz/)
    assert.match(await plain(page.locator('#marks li')), /Banda al marcar: −(6,0|6,1|5,9)/)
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
    await choose(page, '#weighting', w)
    await page.waitForTimeout(200)
    for (const id of ['total', 'dominant-db']) {
      const shown = await text(page, id)
      assert.ok(shown.endsWith(` ${unit}`) && Math.abs(number(shown) - expected) < 0.25, `${w} ${id}: ${shown}`)
    }
    images.add(await image('#plot')).add(await image('#spectrogram'))
    await choose(page, '#spectrum-mode', 'bands')
    await page.mouse.move(box.x + x, box.y + 100)
    const band = await text(page, 'cursor-db')
    assert.ok(band.endsWith(` ${unit}`) && Math.abs(number(band) - expected) < 0.4, `banda ${w}: ${band}`)
    await choose(page, '#spectrum-mode', 'fft')
  }
  assert.equal(images.size, 6, 'las gráficas deben cambiar con cada ponderación')
  await choose(page, '#weighting', 'A')
  await page.waitForTimeout(200)
  await page.click('#mark-dominant')  // la curva puede quedar hasta 1,4 dB por debajo entre dos bins
  await choose(page, '#weighting', 'C')
  await page.waitForTimeout(200)
  assert.match(await plain(page.locator('#marks li')), /Ahora −[67],\d dBFS\(C\)[^]*Al marcar: −25,\d dBFS\(A\)/)
  await shotFull(page, 'ponderacion')
  await page.reload()
  assert.equal(await page.inputValue('#weighting'), 'C')
  assert.match(await plain(page.locator('#marks li')), /Al marcar: −25,\d dBFS\(A\)/)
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
  // El nivel sube con el suavizado: se marca cuando ya se ha asentado.
  await page.waitForFunction(() => /^−(6,0|5,9)/.test(document.querySelector('#dominant-db').textContent))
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
    await choose(page, '#spectrum-mode', mode)
    for (const w of ['Z', 'A']) {
      await choose(page, '#weighting', w)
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
  await choose(page, '#spectrum-mode', 'fft')
  await choose(page, '#weighting', 'Z')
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
  await choose(page, '#fft-size', '16384')
  assert.match(await text(page, 'reference-info'), /«Sin ecualizar» se midió con FFT de 4096/)

  // Hasta seis.
  await startTone(page)
  await page.click('#pause')
  for (let i = 3; i <= 6; i++) await page.click('#reference-save')
  assert.ok(await page.locator('#reference-save').isDisabled(), 'máximo de seis')
  await shotFull(page, 'referencias-seis')
  page.once('dialog', (d) => d.dismiss())
  await page.click('#reference-clear')
  assert.equal(await page.locator('#references li').count(), 6, 'cancelar no quita nada')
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

  // Quitar todas: solo sale si hay varias, y no vuelven al recargar.
  assert.ok(await page.locator('#reference-clear').isHidden(), 'con una basta su botón')
  await startTone(page)
  await page.click('#pause')
  await page.click('#reference-save')
  await page.locator('#reference-clear').press('Enter')
  assert.equal(await page.locator('#references li').count(), 0)
  assert.ok(await page.locator('#reference-clear').isHidden())
  assert.equal(await focused(page), 'reference-toggle', 'el foco no se pierde')
  await page.reload()
  assert.equal(await page.locator('#references li').count(), 0)
})
scenario('ajuste de colores al empezar y 10 s por defecto', { args: FAKE_MIC, context: { permissions: ['microphone'], viewport: { width: 1280, height: 760 } } }, async (page) => {
  const values = async () => [await page.inputValue('#sensitivity'), await page.inputValue('#span')]
  const changed = () => page.waitForFunction(() => document.querySelector('#sensitivity').value !== '100' || document.querySelector('#span').value !== '80', null, { timeout: 15000 })
  assert.equal(await page.inputValue('#duration'), '10')
  assert.deepEqual(await values(), ['100', '80'])
  await page.click('#mic')
  await changed()
  await page.waitForTimeout(300)
  await shot(page, 'colores-al-empezar')
  // Solo una vez: lo que se elija después se respeta, también al reiniciar el micrófono.
  await configure(page, () => page.locator('#sensitivity').fill('77'))
  const chosen = await values()
  await page.click('#mic')
  await page.click('#mic')
  await page.waitForTimeout(4000)
  assert.deepEqual(await values(), chosen)
  // Al abrir de nuevo se repite, salvo que antes se toque un control.
  await page.reload()
  await page.click('#mic')
  await page.waitForFunction(() => document.querySelector('#sensitivity').value !== '77', null, { timeout: 15000 })
  await page.reload()
  await configure(page, () => page.locator('#span').fill('33'))
  const manual = await values()
  await page.click('#mic')
  await page.waitForTimeout(4000)
  assert.deepEqual(await values(), manual)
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
    await choose(page, '#view', 'spectrum')
    assert.ok(await height('#spectrum-box') > 400, 'cada vista tiene su altura')
    assert.ok(await page.locator('#reset-size').evaluate((e) => e.hidden))

    await page.reload()
    assert.ok(await page.locator('#spectrogram-box').isHidden(), 'la vista se conserva')
    await choose(page, '#view', 'both')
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
    const set = async (id, value) => { await configure(page, () => page.locator(id).fill(String(value))); await page.waitForTimeout(100); return light() }
    const [low, high] = [await set('#sensitivity', 50), await set('#sensitivity', 110)]
    assert.ok(high > low * 1.05, `más sensibilidad debe dar más color: ${low} → ${high}`)
    const [narrow, wide] = [await set('#span', 25), await set('#span', 100)]
    assert.ok(narrow > wide, 'menos rango debe dar más contraste')
    await configure(page, () => page.click('#auto-color'))
    const values = [await page.inputValue('#sensitivity'), await page.inputValue('#span')]
    assert.notDeepEqual(values, ['110', '100'])
    await page.waitForTimeout(100)
    await shotFull(page, 'tamano')
    await page.locator('#spectrogram-box .resizer').dblclick()
    assert.equal(await height('#spectrogram-box'), before[1])
    await configure(page, () => page.click('#reset-size'))
    assert.equal(await height('#spectrum-box'), before[0])
    await page.reload()
    assert.deepEqual([await page.inputValue('#sensitivity'), await page.inputValue('#span')], values)
    assert.equal(await height('#spectrum-box'), before[0])
})
scenario('tema oscuro por defecto y elección guardada', { context: { colorScheme: 'light' } }, async (page) => {
    const theme = () => page.evaluate(() => [document.documentElement.dataset.theme, document.querySelector('#theme').value])
    assert.deepEqual(await theme(), ['dark', 'dark'])
    for (const [choice, applied] of [['auto', 'light'], ['light', 'light'], ['dark', 'dark']]) {
      await choose(page, '#theme', choice)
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
  const alone = await save('imagen-sin-referencia')
  assert.ok(alone.trace > 100 && alone.reference === 0, JSON.stringify(alone))
  await page.click('#reference-save') // en pausa coincide con la medida y la tapa
  const both = await save('imagen-pc')
  assert.ok(both.reference > 100 && both.bright > 20, JSON.stringify(both))
  await choose(page, '#view', 'spectrogram')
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
  await choose(page, '#view', 'spectrogram')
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
    .filter((b) => b.textContent.trim() && (b.scrollHeight > b.clientHeight || b.scrollWidth > b.clientWidth)).map((b) => b.textContent))
  assert.deepEqual(cut, [], 'botones con el texto cortado')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'desborda a lo ancho')
})
scenario('móvil sin desbordamiento', { tone: true, context: { viewport: { width: 375, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true } }, async (page) => {
    await page.tap('#mic')
    await page.waitForTimeout(1200)
    await page.locator('#plot').tap({ position: { x: 200, y: 100 } })
    assert.match(await text(page, 'cursor-hz'), /Hz/)
    assert.ok((await configure(page, () => page.locator('#view').boundingBox())).width > 150, 'selector de vista cortado')
    for (const width of [375, 360]) {
      await page.setViewportSize({ width, height: 760 })
      const [logo, title] = await Promise.all(['.logo', 'h1'].map((s) => page.locator(`header ${s}`).boundingBox()))
      assert.ok(title.x - logo.x - logo.width < 12, 'el nombre va junto al logo')
    }
    await page.setViewportSize({ width: 375, height: 760 })
    await page.waitForTimeout(200)
    assert.ok(await page.evaluate(() => Math.abs(plot.width - plot.clientWidth * devicePixelRatio) <= 2), 'canvas borroso')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'desborda a lo ancho')
    if (shots) await page.screenshot({ path: `${shots}/movil.png`, fullPage: true })
})

const focused = (page) => page.evaluate(() => document.activeElement.id || document.activeElement.getAttribute('aria-label'))
scenario('accesibilidad: recuperar marcas y conservar el foco', { context: { viewport: { width: 1280, height: 1000 } } }, async (page) => {
  const ids = () => page.locator('#marks .badge').allInnerTexts()
  await page.focus('#plot')
  for (let i = 1; i <= 3; i++) {
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Enter')
    assert.match(await page.locator('#announcer').textContent(), new RegExp(`^Marca ${i} añadida: `))
  }
  await page.locator('#marks input').nth(1).fill('Segunda')
  const before = await plain(page.locator('#marks li').nth(1))
  await page.getByRole('button', { name: 'Quitar la marca 2', exact: true }).press('Enter')
  assert.deepEqual(await ids(), ['1', '3'])
  assert.equal(await focused(page), 'Quitar la marca 3')
  assert.equal(await page.locator('#announcer').textContent(), 'Marca 2 quitada')
  await page.getByRole('button', { name: 'Recuperar marca 2' }).press('Enter')
  assert.deepEqual(await ids(), ['1', '2', '3'], 'vuelve a su sitio')
  assert.equal(await plain(page.locator('#marks li').nth(1)), before)
  assert.equal(await page.locator('#marks input').nth(1).inputValue(), 'Segunda')
  assert.equal(await focused(page), 'Quitar la marca 2')
  assert.ok(await page.locator('#marks-undo').isHidden())

  // Una marca nueva no ocupa el número de una quitada.
  await page.getByRole('button', { name: 'Quitar la marca 3', exact: true }).click()
  await page.focus('#plot')
  await page.keyboard.press('Enter')
  assert.deepEqual(await ids(), ['1', '2', '4'])
  await page.click('#marks-undo')
  assert.deepEqual(await ids(), ['1', '2', '3', '4'])

  // Al quitar la última, el foco pasa a recuperarla; se recuperan todas, de la última a la primera.
  for (let i = 0; i < 4; i++) await page.locator('#marks li button').first().press('Enter')
  assert.equal(await focused(page), 'marks-undo')
  for (let i = 0; i < 4; i++) await page.click('#marks-undo')
  assert.deepEqual(await ids(), ['1', '2', '3', '4'])
  await page.reload()
  assert.deepEqual(await ids(), ['1', '2', '3', '4'], 'lo recuperado se guarda')

  page.on('dialog', (d) => d.accept())
  await page.locator('#marks-clear').press('Enter')
  assert.equal(await focused(page), 'marks-toggle')
  assert.ok(await page.locator('#marks-undo').isHidden())
})
scenario('accesibilidad: teclado en el espectrograma, referencias y error de imagen', { tone: true, context: { viewport: { width: 1280, height: 1000 } } }, async (page) => {
  await choose(page, '#duration', '10')
  await startTone(page)
  await page.waitForTimeout(2500)
  await page.click('#pause')
  const detail = () => text(page, 'cursor-db')
  await page.focus('#spectrogram')
  await page.keyboard.press('ArrowDown')
  assert.match(await detail(), /hace 0,0 s$/)
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowDown')
  assert.match(await detail(), /dBFS, hace 1,0 s$/)
  assert.equal(await text(page, 'cursor-hz'), '1,00 kHz', 'bajar no cambia la frecuencia')
  await page.keyboard.press('ArrowRight')
  assert.equal(await text(page, 'cursor-hz'), '1,03 kHz')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.press('ArrowUp')
  assert.match(await page.locator('#spectrogram').getAttribute('aria-valuetext'), /kHz, .*hace 0,9\ss$/)
  await page.keyboard.press('Enter')
  assert.match(await plain(page.locator('#marks li')), /A las \d+:\d\d:\d\d: −\d/)
  // En el espectro, el cursor deja de tener momento.
  await page.focus('#plot')
  assert.doesNotMatch(await detail(), /hace/)
  await page.keyboard.press('Enter')
  assert.match(await plain(page.locator('#marks li').nth(1)), /Al marcar: −/)

  for (let i = 1; i <= 2; i++) {
    await page.click('#reference-save')
    assert.equal(await page.locator('#announcer').textContent(), `Referencia ${i} guardada`)
  }

  // Dos fallos distintos: sin PNG y con excepción. El siguiente intento correcto quita el aviso.
  for (const failure of ['done(null)', 'throw new Error()']) {
    await page.evaluate((code) => {
      window.toBlob ??= HTMLCanvasElement.prototype.toBlob
      HTMLCanvasElement.prototype.toBlob = new Function('done', code)
    }, failure)
    await page.click('#save-image')
    await page.locator('#status.error').waitFor({ timeout: 3000 })
    assert.match(await text(page, 'status'), /^No se pudo guardar la imagen\. Vuelve a intentarlo/)
  }
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.toBlob })
  await Promise.all([page.waitForEvent('download'), page.click('#save-image')])
  assert.equal(await text(page, 'status'), 'En pausa')
  assert.equal(await page.locator('#status.error').count(), 0)

  // Con el micrófono detenido «Guardar referencia» no admite el foco.
  await page.click('#mic')
  page.on('dialog', (d) => d.accept())
  await page.locator('#references .remove').first().press('Enter')
  assert.equal(await focused(page), 'Quitar Referencia 2')
  await page.locator('#references .remove').press('Enter')
  assert.equal(await focused(page), 'reference-toggle')
})
scenario('accesibilidad: un nombre largo no desborda', { tone: true, context: { viewport: { width: 1280, height: 900 } } }, async (page) => {
  await startTone(page)
  await page.waitForTimeout(800)
  await page.click('#pause')
  await page.click('#reference-save')
  await page.fill('#references [type=text]', 'M'.repeat(40))
  for (const width of [1280, 1000, 700, 641, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await page.focus('#spectrogram')
    await page.keyboard.press('Escape')
    const top = () => page.locator('#plot').evaluate((c) => c.getBoundingClientRect().y + scrollY)
    const empty = await top()
    await page.focus('#plot')
    await page.keyboard.press('ArrowRight')
    assert.match(await page.locator('#cursor-db').textContent(), /vs\. M{40}\)$/)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `desborda a ${width} px`)
    if (width > 640) assert.equal(await top(), empty, `el cursor mueve la gráfica a ${width} px`)
    await shotFull(page, `nombre-largo-${width}`)
  }
})

scenario('logo al abrir y en la cabecera', { splash: true, context: { viewport: { width: 1280, height: 760 } } }, async (page) => {
  const splash = page.locator('#splash')
  // Tiempos según el propio navegador: no dependen de lo que tarde la prueba.
  const timing = await splash.evaluate((e) => [e, e.firstElementChild].map((n) => {
    const { delay, duration } = n.getAnimations()[0].effect.getComputedTiming()
    return [delay, duration]
  }))
  assert.deepEqual(timing, [[2000, 500], [0, 500]])
  const at = (ms) => splash.evaluate((e, ms) => {
    const all = e.getAnimations({ subtree: true })
    for (const a of all) { a.pause(); a.currentTime = ms }
    return [getComputedStyle(e).opacity, getComputedStyle(e.firstElementChild).opacity].map(Number)
  }, ms)
  assert.deepEqual(await at(0), [1, 0])
  const [, entering] = await at(250)
  assert.ok(entering > 0.2 && entering < 0.9, `entrada: ${entering}`)
  assert.deepEqual(await at(1250), [1, 1])
  await shot(page, 'logo-inicio')
  const [leaving] = await at(2250)
  assert.ok(leaving > 0.2 && leaving < 0.9, `salida: ${leaving}`)
  await splash.evaluate((e) => e.getAnimations({ subtree: true }).forEach((a) => a.play()))
  await splash.waitFor({ state: 'detached', timeout: 3000 })
  const logo = await page.locator('header .logo').boundingBox()
  assert.ok(logo.x < 40 && logo.y < 40 && logo.width > 25, JSON.stringify(logo))
  await shot(page, 'logo-cabecera')
  await page.reload()
  assert.equal(await splash.count(), 0, 'no se repite al recargar')
  // Al abrirla de nuevo sale otra vez, y un toque lo adelanta.
  await page.evaluate(() => sessionStorage.clear())
  await page.reload()
  const from = Date.now()
  await splash.click()
  await splash.waitFor({ state: 'detached', timeout: 3000 })
  assert.ok(Date.now() - from < 1800, 'un clic debe adelantar el final')
})
scenario('ajustes guardados, salto al contenido y campos', { tone: true, context: { viewport: { width: 1280, height: 900 } } }, async (page) => {
  const chosen = { 'peak-mode': 'off', 'fft-size': '16384', duration: '60', view: 'spectrogram', weighting: 'A', 'spectrum-mode': 'bands' }
  for (const [id, value] of Object.entries(chosen)) await choose(page, `#${id}`, value)
  await configure(page, () => page.locator('#smoothing').fill('400'))
  await page.reload()
  for (const [id, value] of Object.entries(chosen)) assert.equal(await page.inputValue(`#${id}`), value, id)
  assert.equal(await text(page, 'smoothing-value'), '400 ms')
  assert.ok(await page.locator('#peak-reset').isDisabled())
  assert.ok(await page.locator('#plot').isHidden() && await page.locator('#spectrogram').isVisible())
  await choose(page, '#view', 'both')
  await choose(page, '#spectrum-mode', 'fft')
  await startTone(page) // con la FFT y la ponderación recuperadas
  assert.ok(Math.abs(number(await text(page, 'dominant-hz')) - 1000) < 0.5)
  await page.click('#mark-dominant')
  assert.deepEqual(await page.locator('#marks input').evaluate((e) => [e.name, e.autocomplete]), ['mark-1', 'off'])
  assert.match(await page.locator('#marks .mark-hz').textContent(), /\d\u00a0k?Hz$/)

  const background = () => page.locator('#mic').evaluate((e) => getComputedStyle(e).backgroundColor)
  await page.mouse.move(5, 5)
  const rest = await background()
  await page.hover('#mic')
  assert.notEqual(await background(), rest, 'el botón principal debe reaccionar al puntero')

  await page.reload()
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.className), 'skip')
  await shot(page, 'saltar')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  assert.equal(await focused(page), 'mic')
})
scenario('listas minimizables y botón de detener en rojo', { tone: true, context: { viewport: { width: 1280, height: 1000 } } }, async (page) => {
  const color = () => page.locator('#mic').evaluate((e) => getComputedStyle(e).backgroundColor)
  const red = { dark: 'rgb(217, 58, 48)', light: 'rgb(179, 38, 30)' }
  const idle = await color()
  await startTone(page)
  await page.mouse.move(5, 5)
  assert.equal(await text(page, 'mic'), 'Detener micrófono')
  for (const theme of ['light', 'dark']) {
    await choose(page, '#theme', theme)
    assert.equal(await color(), red[theme])
    await shotFull(page, `detener-${theme}`)
  }
  await page.click('#pause')
  assert.equal(await color(), red.dark, 'en pausa aún se puede detener')
  await page.click('#mark-dominant')
  await page.click('#reference-save')

  for (const id of ['marks', 'reference']) {
    const toggle = page.locator(`#${id}-toggle`)
    assert.match(await toggle.innerText(), /\(1\)$/)
    await toggle.press('Enter')
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.ok(await page.locator(`#${id}-body`).isHidden())
  }
  await shotFull(page, 'minimizadas')
  // Minimizada se puede seguir marcando, y la cuenta sube.
  await page.focus('#plot')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('PageUp')
  await page.keyboard.press('Enter')
  assert.equal(await text(page, 'marks-count'), '(2)')
  assert.ok(await page.locator('#marks-body').isHidden())
  // Pulsar una marca en la gráfica abre la lista para editar su nombre.
  const { width } = await page.locator('#plot').boundingBox()
  await page.locator('#plot').click({ position: { x: 42 + (Math.log(50) / Math.log(1000)) * (width - 56), y: 60 } })
  assert.equal(await focused(page), 'Nombre de la marca 1')
  // Recuperar una marca también la abre.
  await page.locator('#marks li button').first().click()
  await page.click('#marks-toggle')
  await page.click('#marks-undo')
  assert.equal(await focused(page), 'Quitar la marca 1')

  await page.click('#marks-toggle')
  await page.click('#mic')
  await page.mouse.move(5, 5)
  assert.equal(await color(), idle, 'detenido vuelve a su color')
  await page.reload()
  assert.ok(await page.locator('#marks-body').isHidden() && await page.locator('#reference-body').isHidden(), 'se recuerda')
  await page.click('#reference-toggle')
  assert.ok(await page.locator('#references li').isVisible())
})
scenario('ventana de configuración', { tone: true, panel: false, context: { viewport: { width: 1280, height: 760 } } }, async (page) => {
  const dialog = page.locator('#settings')
  const toggle = page.locator('#settings-toggle')
  assert.ok(await dialog.isHidden(), 'cerrada al empezar')
  await startTone(page)
  await toggle.press('Enter')
  assert.ok(await dialog.isVisible())
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await focused(page), 'settings-close')
  assert.equal(await page.locator('#settings select, #settings input').count(), 12)
  assert.equal(await page.locator('#panel :is(select, input)').count(), 0, 'el panel queda solo para las listas')
  await page.waitForTimeout(500)
  await shot(page, 'configuracion')
  // Sigue abierta mientras se usa la gráfica.
  await page.locator('#plot').click({ position: { x: 300, y: 100 } })
  assert.equal(await text(page, 'marks-count'), '(1)')
  assert.ok(await dialog.isVisible())
  await page.focus('#smoothing')
  await page.keyboard.press('Escape')
  assert.ok(await dialog.isHidden())
  // El evento «close» llega un instante después de ocultarse.
  await page.locator('#settings-toggle[aria-expanded=false]').waitFor({ timeout: 2000 })
  assert.equal(await focused(page), 'settings-toggle', 'el foco vuelve al botón')
  await toggle.click()
  await page.click('#settings-close')
  assert.ok(await dialog.isHidden())

  // Convive con el panel, y no queda encima de una gráfica maximizada.
  await page.click('#panel-toggle')
  await toggle.click()
  await shot(page, 'configuracion-y-panel')
  await page.click('#spectrum-box .maximize')
  await page.waitForTimeout(500)
  assert.ok(await page.evaluate(() => document.elementFromPoint(innerWidth - 100, 200).id === 'plot'))
  await page.click('#spectrum-box .maximize')
  await page.waitForFunction(() => document.fullscreenElement === null)

  for (const [width, height] of [[800, 760], [375, 700], [320, 568]]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(200)
    const box = await dialog.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height, `${width}: ${JSON.stringify(box)}`)
    assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth), `desborda la ventana a ${width} px`)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `desborda la página a ${width} px`)
    if (width < 641) {
      assert.deepEqual(box, { x: 0, y: 0, width, height }, 'en el móvil ocupa toda la pantalla')
      assert.ok(await page.evaluate(() => document.querySelector('main').inert))
    }
    await shot(page, `configuracion-${width}`)
  }
})
scenario('iniciar el micrófono con una gráfica maximizada', { tone: true, context: { viewport: { width: 390, height: 760 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true } }, async (page) => {
  const maximized = () => page.evaluate(() => document.documentElement.hasAttribute('data-maximized'))
  await page.locator('#spectrum-box .maximize').tap()
  await page.waitForFunction(() => document.fullscreenElement !== null)
  await page.evaluate(() => {
    const allow = navigator.mediaDevices.getUserMedia
    window.allow = allow
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('', 'NotAllowedError') }
  })
  await page.locator('#mic').tap()
  await page.locator('#notice', { hasText: 'no tiene permiso' }).waitFor()
  assert.ok(await maximized(), 'un error no la restaura')
  await shot(page, 'aviso-maximizada')
  // Como en Android: pedir permiso saca de la pantalla completa.
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      await document.exitFullscreen()
      await new Promise((done) => setTimeout(done, 300))
      return window.allow()
    }
  })
  await startTone(page)
  assert.equal(await page.evaluate(() => document.fullscreenElement), null)
  assert.ok(await maximized(), 'pedir permiso no la restaura')
  assert.ok(await page.locator('#notice').isHidden())
  await page.locator('#spectrum-box .maximize').tap()
  assert.equal(await maximized(), false)

  // Configuración a toda pantalla: se cierra con la X y devuelve el foco.
  await page.locator('#settings-toggle').tap()
  await page.setViewportSize({ width: 740, height: 360 }) // teléfono en horizontal
  await page.waitForTimeout(200)
  assert.deepEqual(await page.locator('#settings').boundingBox(), { x: 0, y: 0, width: 740, height: 360 })
  await page.locator('#settings').evaluate((d) => (d.scrollTop = 200))
  assert.ok(await page.locator('#settings').evaluate((d) => d.scrollTop) > 100)
  const x = await page.locator('#settings-close').boundingBox()
  assert.ok(x.y >= 12 && x.y < 40, `la X debe seguir a la vista: ${x.y}`)
  await page.waitForTimeout(200)
  await shot(page, 'configuracion-desplazada')
  await page.locator('#settings-close').tap()
  await page.locator('#settings-toggle[aria-expanded=false]').waitFor()
  assert.equal(await focused(page), 'settings-toggle')
  assert.equal(await page.locator('[inert]').count(), 0)
})
scenario('panel lateral de marcas y referencias', { tone: true, panel: false, context: { viewport: { width: 1280, height: 760 } } }, async (page) => {
  const panel = page.locator('#panel')
  const toggle = page.locator('#panel-toggle')
  const fits = () => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth)
  assert.ok(await panel.isHidden(), 'cerrado por defecto')
  assert.ok(await page.locator('#mic').isVisible())
  assert.ok(await fits(), 'cerrado, todo cabe sin desplazar la página')
  assert.equal((await page.locator('#spectrum-box').boundingBox()).width, 1248, 'cerrado, las gráficas usan todo el ancho')
  await startTone(page)
  await page.waitForTimeout(1500)
  await shot(page, 'panel-cerrado')
  const wide = (await page.locator('#plot').boundingBox()).width

  await toggle.press('Enter')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  const [plot, side] = [await page.locator('#spectrum-box').boundingBox(), await panel.boundingBox()]
  assert.ok(side.x >= plot.x + plot.width && plot.width < wide, 'el panel va a la derecha, sin tapar la gráfica')
  await page.click('#pause')
  for (let i = 0; i < 3; i++) await page.click('#reference-save')
  for (let i = 0; i < 8; i++) await page.click('#mark-dominant')
  assert.ok(await fits(), 'una lista larga se desplaza dentro del panel')
  assert.ok(await page.locator('.panel-body').evaluate((e) => e.scrollWidth <= e.clientWidth), 'desborda el panel a lo ancho')
  await shot(page, 'panel-listas')
  await page.locator('.panel-body').evaluate((e) => (e.scrollTop = 0))
  await shot(page, 'panel-abierto')
  await page.reload()
  assert.ok(await panel.isVisible(), 'se recuerda abierto')
  await toggle.click()
  await page.reload()
  assert.ok(await panel.isHidden(), 'se recuerda cerrado')

  // Pulsar una marca en la gráfica abre el panel para editar su nombre.
  const { width } = await page.locator('#plot').boundingBox()
  await page.locator('#plot').click({ position: { x: 42 + (Math.log(50) / Math.log(1000)) * (width - 56), y: 60 } })
  assert.match(await focused(page), /^Nombre de la marca/)
  await toggle.click()

  // Sin sitio a la derecha, el contenido va debajo aunque se dejara cerrado.
  await page.setViewportSize({ width: 800, height: 760 })
  assert.ok(await toggle.isHidden() && await panel.isVisible())
  assert.ok((await panel.boundingBox()).y > (await page.locator('#mic').boundingBox()).y)
  await shotFull(page, 'panel-estrecho')
})
scenario('maximizar en el ordenador', { tone: true, context: { viewport: { width: 1280, height: 760 } } }, async (page) => {
  const button = page.locator('#spectrum-box .maximize')
  const native = () => page.evaluate(() => document.fullscreenElement !== null)
  const height = (id) => page.locator(id).evaluate((e) => e.offsetHeight)
  await startTone(page)
  await page.focus('#spectrum-box .resizer')
  await page.keyboard.press('ArrowUp')
  const before = await height('#spectrum-box')
  await button.click()
  await page.waitForFunction(() => document.fullscreenElement !== null)
  await page.waitForTimeout(300)
  assert.equal(await button.getAttribute('aria-label'), 'Restaurar espectro')
  const [stage, tall, size] = [
    await page.locator('.stage').boundingBox(), await height('#spectrum-box'),
    await page.evaluate(() => [innerWidth, innerHeight]),
  ]
  assert.deepEqual([stage.x, stage.y, stage.width, stage.height], [0, 0, ...size])
  assert.ok(tall > size[1] - 120, `altura: ${tall}`)
  assert.ok(await page.locator('#spectrogram').isHidden(), 'solo una a la vez')
  await shot(page, 'maximizado')
  // Se puede marcar; pulsar la marca no lleva al panel, que está tapado.
  const position = { x: 300, y: 100 }
  await page.locator('#plot').click({ position })
  await page.locator('#plot').click({ position })
  assert.equal(await page.locator('#marks li').count(), 1)
  assert.equal(await focused(page), 'plot')
  await page.locator('.actions').getByRole('button', { name: 'Marcar frecuencia dominante' }).click()
  assert.equal(await page.locator('#marks li').count(), 2)
  await shot(page, 'maximizado-marca')
  assert.ok(await page.locator('#auto-color-maximized').isHidden(), 'solo con el espectrograma')
  await page.evaluate(() => document.exitFullscreen()) // como Escape en un navegador real
  await page.waitForFunction(() => !document.documentElement.hasAttribute('data-maximized'))
  assert.equal(await height('#spectrum-box'), before, 'recupera la altura elegida')
  assert.ok(await page.locator('#mark-maximized').isHidden() && await page.locator('#auto-color-maximized').isHidden())
  assert.equal(await page.locator('[inert]').count(), 0)

  await button.click()
  await page.waitForFunction(() => document.fullscreenElement !== null)
  await button.click()
  await page.waitForFunction(() => document.fullscreenElement === null)
  assert.equal(await button.getAttribute('aria-label'), 'Maximizar espectro')
  await page.click('#spectrogram-box .maximize')
  await page.waitForTimeout(500)
  assert.ok(await page.locator('#plot').isHidden() && await height('#spectrogram-box') > size[1] - 120)
  const colors = async () => [await page.inputValue('#sensitivity'), await page.inputValue('#span')]
  const set = (value) => page.evaluate((v) => {
    const slider = document.querySelector('#sensitivity')
    slider.value = v
    slider.dispatchEvent(new Event('input', { bubbles: true }))
  }, value)
  await set('60')
  const changed = await colors()
  await page.locator('.actions').getByRole('button', { name: 'Ajustar colores' }).click()
  assert.notDeepEqual(await colors(), changed, 'ajusta los colores')
  await page.locator('#spectrogram').hover({ position: { x: 700, y: 60 } })
  await page.waitForTimeout(300)
  await shot(page, 'maximizado-espectrograma')
  const cut = await page.locator('#cursor-db').evaluate((e) => [e.textContent, e.scrollWidth, e.clientWidth])
  assert.ok(cut[1] <= cut[2], `detalle del cursor recortado: ${cut}`)
  await page.click('#spectrogram-box .maximize')
  await page.waitForFunction(() => document.fullscreenElement === null)
  assert.equal(await native(), false)
})
scenario('maximizar en el iPhone, sin pantalla completa nativa', { tone: true, context: { viewport: { width: 390, height: 760 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true } }, async (page) => {
  await page.evaluate(() => { Element.prototype.requestFullscreen = undefined })
  const cdp = await page.context().newCDPSession(page)
  const insets = (top, left, bottom) => cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, left, bottom, right: left } })
  await insets(0, 0, 34) // instalada, la página empieza bajo la barra de estado
  assert.equal(await page.evaluate(() => document.querySelector('#top-edge').offsetHeight), 12, 'WebKit descarta las franjas de 10 px o menos')
  await insets(59, 0, 34)
  // La franja opaca cubre la barra de estado y el logo empieza por debajo de ella.
  const edge = () => page.evaluate(() => {
    // Lo que mira WebKit para no desenfocar: el elemento en el centro del borde, 4 px hacia dentro.
    const found = document.elementFromPoint(innerWidth / 2, 4)
    const { position, backgroundColor, opacity } = getComputedStyle(found)
    const { width, height } = found.getBoundingClientRect()
    return { id: found.id, position, opacity, height, wide: width === innerWidth, same: backgroundColor === getComputedStyle(document.body).backgroundColor }
  })
  const solid = { id: 'top-edge', position: 'fixed', opacity: '1', wide: true, same: true }
  const strip = await edge()
  assert.deepEqual(strip, { ...solid, height: 71 })
  assert.ok((await page.locator('.logo').boundingBox()).y >= strip.height)
  await shot(page, 'iphone-arriba')
  await startTone(page)
  await page.evaluate(() => scrollTo(0, 60))
  await shot(page, 'iphone-desplazado')
  assert.deepEqual(await edge(), { ...solid, height: 71 }, 'también al desplazar')
  await page.locator('#spectrum-box .maximize').tap()
  await page.waitForTimeout(500)
  await shot(page, 'iphone-maximizado')
  assert.deepEqual(await edge(), { ...solid, height: 71 }, 'también maximizada')
  const inside = async (width, height, more = ['#spectrum-box']) => {
    for (const id of [...more, '#mic', '#pause', '#save-image', '#mark-maximized']) {
      const b = await page.locator(id).boundingBox()
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= width && b.y + b.height <= height && b.height >= 40, `${id}: ${JSON.stringify(b)}`)
    }
  }
  await inside(390, 726)
  await page.setViewportSize({ width: 844, height: 390 })
  await insets(0, 59, 21)
  await page.waitForTimeout(500)
  await inside(785, 369)
  await shot(page, 'iphone-horizontal')
  // Las lecturas no se meten bajo los botones, tampoco con el que añade el espectrograma.
  await page.locator('#spectrum-box .maximize').tap()
  await page.locator('#spectrogram-box .maximize').tap()
  for (const [width, height, left] of [[844, 390, 59], [667, 375, 0], [568, 320, 0]]) {
    await insets(0, left, 0)
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(300)
    await shot(page, `iphone-horizontal-${width}`)
    await inside(width - left, height, ['#spectrogram-box', '#auto-color-maximized'])
    const [end, start] = await page.evaluate(() => {
      const range = document.createRange()
      range.selectNodeContents(document.querySelector('.dominant dd'))
      return [range.getBoundingClientRect().right, document.querySelector('#mic').getBoundingClientRect().left]
    })
    assert.ok(end <= start, `${width}: ${end} > ${start}`)
  }
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 })
    await page.waitForTimeout(300)
    await shot(page, `espectrograma-maximizado-${width}`)
    await inside(width, 700, ['#spectrogram-box', '#auto-color-maximized'])
  }
  await page.locator('#spectrogram-box .maximize').tap()
  await page.locator('#spectrum-box .maximize').tap()
  await page.locator('#spectrum-box .maximize').tap()
  assert.ok(await page.locator('.readouts').isVisible())
})
scenario('campos sin zoom en pantallas táctiles', { context: { viewport: { width: 375, height: 760 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true } }, async (page) => {
  await page.locator('#plot').tap({ position: { x: 200, y: 100 } })
  const small = await page.evaluate(() => [...document.querySelectorAll('select, input[type=text]')]
    .filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).map((e) => e.id || e.name))
  assert.deepEqual(small, [])
  await choose(page, '#theme', 'auto')
  await choose(page, '#fft-size', '16384')
  await shotFull(page, 'tactil')
})
scenario('espectrograma fluido', { tone: true, context: { viewport: { width: 1280, height: 1000 } } }, async (page) => {
  // El círculo de una marca baja con la imagen: su altura en cada dibujo mide el movimiento.
  await page.evaluate(() => {
    const { arc } = CanvasRenderingContext2D.prototype
    window.track = []
    CanvasRenderingContext2D.prototype.arc = function (x, y, ...rest) {
      if (this.canvas.id === 'spectrogram') window.track.push([performance.now(), y])
      return arc.call(this, x, y, ...rest)
    }
  })
  await choose(page, '#duration', '10')
  await startTone(page)
  await page.waitForTimeout(1500)
  const { width } = await page.locator('#spectrogram').boundingBox()
  await page.locator('#spectrogram').click({ position: { x: width / 2, y: 40 } })
  await page.mouse.move(5, 5)
  await page.evaluate(() => { window.track.length = 0 })
  await page.waitForTimeout(3000)
  const track = await page.evaluate(() => window.track)
  const rate = (track.length - 1) / ((track.at(-1)[0] - track[0][0]) / 1000)
  const speed = (track.at(-1)[1] - track[0][1]) / (track.at(-1)[0] - track[0][0])
  const off = track.map(([t, y]) => Math.abs(y - track[0][1] - speed * (t - track[0][0])))
  if (process.env.TIMES) console.log(`      ${rate.toFixed(1)} dibujos/s, desvío máximo ${Math.max(...off).toFixed(2)} px`)
  assert.ok(track.every(([, y], i) => i === 0 || y >= track[i - 1][1]), 'retrocede')
  assert.ok(Math.max(...off) < 2, `avanza a tirones: ${Math.max(...off)} px`)
  await page.click('#pause')
  await page.waitForTimeout(200)
  const drawn = await page.evaluate(() => window.track.length)
  await page.waitForTimeout(400)
  assert.equal(await page.evaluate(() => window.track.length), drawn, 'en pausa no debe seguir dibujando')
})

// Más navegadores a la vez compiten por el procesador y falsean los tiempos del audio.
const next = async () => {
  while (scenarios.length) await run(...scenarios.shift())
}
await Promise.all([next(), next(), next(), next()])
await server?.close()
process.exit()
