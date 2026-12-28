import { announce } from './announce'
import { AudioEngine, BLOCK_SIZE, type EngineState } from './audio/engine'
import { ERROR_TEXT } from './audio/errors'
import { InputPicker } from './input-picker'
import { setupCollapsible } from './collapsible'
import { BAND_COUNT, BAND_NAMES, ThirdOctaveBands, bandAt, bandCenter } from './dsp/bands'
import { findDominant } from './dsp/dominant'
import { SpectrogramHistory } from './dsp/history'
import { SpectrumPipeline } from './dsp/pipeline'
import { ColumnMap, MAX_HZ, MIN_HZ, levelAt } from './dsp/scale'
import { binWeights, isWeighting, weightingDb, type Weighting } from './dsp/weighting'
import { formatBand, formatDate, formatDb, formatDifference, formatExactHz, formatHz, formatSeconds, setText } from './format'
import { MarkList, markOrigin, type Mark } from './marks'
import { setupPanel } from './panel'
import { setupMaximize } from './maximize'
import { PlotResizer } from './resizer'
import { loadNumber, rememberChoice, saveNumber } from './settings'
import { renderSnapshot } from './snapshot'
import { marksToCsv, saveFile } from './export'
import { setupPwa } from './pwa'
import { keepAwake } from './wake-lock'
import { ReferenceRecorder, curveAt } from './reference'
import { MAX_REFERENCES, ReferenceList, referenceName, type SavedReference } from './reference-list'
import { setupSettingsWindow } from './settings-window'
import { setupSplash } from './splash'
import { SpectrogramView } from './spectrogram-view'
import { SpectrumView } from './spectrum-view'

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
setupSplash(byId('splash'))
const ui = {
  status: byId('status'),
  notice: byId('notice'),
  canvas: byId<HTMLCanvasElement>('plot'),
  spectrogram: byId<HTMLCanvasElement>('spectrogram'),
  spectrumBox: byId('spectrum-box'),
  spectrogramBox: byId('spectrogram-box'),
  spectrogramControls: byId('spectrogram-controls'),
  view: byId<HTMLSelectElement>('view'),
  duration: byId<HTMLSelectElement>('duration'),
  resetSize: byId<HTMLButtonElement>('reset-size'),
  sensitivity: byId<HTMLInputElement>('sensitivity'),
  sensitivityValue: byId('sensitivity-value'),
  span: byId<HTMLInputElement>('span'),
  spanValue: byId('span-value'),
  autoColor: byId<HTMLButtonElement>('auto-color'),
  autoColorMaximized: byId<HTMLButtonElement>('auto-color-maximized'),
  marks: byId('marks'),
  marksHelp: byId('marks-help'),
  referenceSave: byId<HTMLButtonElement>('reference-save'),
  referenceClear: byId<HTMLButtonElement>('reference-clear'),
  references: byId('references'),
  referenceInfo: byId('reference-info'),
  marksExport: byId<HTMLButtonElement>('marks-export'),
  marksToggle: byId('marks-toggle'),
  marksCount: byId('marks-count'),
  referenceCount: byId('reference-count'),
  marksUndo: byId<HTMLButtonElement>('marks-undo'),
  marksClear: byId<HTMLButtonElement>('marks-clear'),
  markDominant: byId<HTMLButtonElement>('mark-dominant'),
  markMaximized: byId<HTMLButtonElement>('mark-maximized'),
  mic: byId<HTMLButtonElement>('mic'),
  pause: byId<HTMLButtonElement>('pause'),
  total: byId('total'),
  weighting: byId<HTMLSelectElement>('weighting'),
  spectrumMode: byId<HTMLSelectElement>('spectrum-mode'),
  saveImage: byId<HTMLButtonElement>('save-image'),
  peakMode: byId<HTMLSelectElement>('peak-mode'),
  peakReset: byId<HTMLButtonElement>('peak-reset'),
  smoothing: byId<HTMLInputElement>('smoothing'),
  smoothingValue: byId('smoothing-value'),
  fftSize: byId<HTMLSelectElement>('fft-size'),
  theme: byId<HTMLSelectElement>('theme'),
  dominantHz: byId('dominant-hz'),
  dominantDb: byId('dominant-db'),
  cursorHz: byId('cursor-hz'),
  cursorDb: byId('cursor-db'),
}

const PEAK_FALL_DB_PER_SECOND = 12
/** Por debajo de esto no se anuncia frecuencia dominante: suele ser ruido de fondo. */
const DOMINANT_THRESHOLD_DB = -100
/** Los números cambian más despacio que la gráfica, para poder leerlos. */
const READOUT_INTERVAL_MS = 120
/** Columnas de frecuencia que guarda el espectrograma, sea cual sea el ancho de la ventana. */
const HISTORY_COLUMNS = 1200
const HISTORY_SECONDS = 60

let state: EngineState = { kind: 'idle' }
let pipeline: SpectrumPipeline | null = null
let paused = false
let weighting: Weighting = 'Z'
/** Ponderación por bin de la FFT actual. */
let weights: Float32Array = new Float32Array(1)
let history: SpectrogramHistory | null = null
let bands: ThirdOctaveBands | null = null
const REFERENCE_SECONDS = 3
let recorder: ReferenceRecorder | null = null
let recordedSeconds = 0
let historyMap: ColumnMap | null = null
/** Al abrir la app, los colores se ajustan solos una vez, cuando ya hay algo de sonido que medir. */
const AUTO_COLOR_SECONDS = 2
let autoColorPending = true
const curveRow = new Float32Array(HISTORY_COLUMNS)
const historyRow = new Float32Array(HISTORY_COLUMNS)

// --- Dibujo: el espectro, solo cuando hay algo nuevo; el espectrograma se desplaza en cada cuadro ---

/** Si en este tiempo no llega audio, se deja de animar. */
const STALL_MS = 500
/** Y si no llega en este otro, se avisa: el sistema pudo suspender la captura. */
const STALL_NOTICE_MS = 2000
let stalled = false
let frame = 0
let lastBlock = -Infinity
/** Qué hay que rehacer en el próximo cuadro: todo, o solo lo que depende del audio nuevo. */
let allStale = true
let audioStale = false
let lastReadout = -Infinity
const dominant = { hz: 0, db: 0 }

function requestFrame(): void {
  if (frame === 0) frame = requestAnimationFrame(draw)
}

function requestDraw(): void {
  allStale = true
  requestFrame()
}

function draw(now: number): void {
  frame = 0
  const live = state.kind === 'running' && !paused && now - lastBlock < STALL_MS
  const moved = live && spectrogram.advance(now)
  if (!live) spectrogram.hold()
  const fresh = allStale || audioStale
  if (fresh) drawSpectrum()
  if (allStale || moved) spectrogram.draw(history, marks.items)
  allStale = audioStale = false
  if (live && !ui.spectrogramBox.hidden) requestFrame()
  if (fresh && now - lastReadout >= READOUT_INTERVAL_MS) {
    lastReadout = now
    updateReadouts()
  }
}

const bandMode = () => ui.spectrumMode.value === 'bands'

function drawSpectrum(): void {
  view.bandMode = bandMode()
  view.hidden = ui.spectrumBox.hidden === true
  view.draw(pipeline, bandMode() ? bands : null, ui.peakMode.value !== 'off', marks.items)
}

function drawViews(): void {
  drawSpectrum()
  spectrogram.draw(history, marks.items)
}

/** Dibuja y actualiza los números sin esperar al intervalo. */
function refreshNow(): void {
  lastReadout = -Infinity
  requestDraw()
}

function updateReadouts(): void {
  const found =
    pipeline?.hasData &&
    findDominant(pipeline.level, pipeline.sampleRate, pipeline.fftSize, DOMINANT_THRESHOLD_DB, dominant, weights)
  setText(ui.dominantHz, found ? formatExactHz(dominant.hz) : '—')
  setText(ui.dominantDb, found ? formatDb(dominant.db, weighting) : '')

  setText(ui.total, pipeline?.hasData ? formatDb(pipeline.totalDb(weights), weighting) : '—')
  ui.markDominant.disabled = ui.markMaximized.disabled = !found

  const hz = view.cursorHz
  setText(ui.cursorHz, hz === null ? '—' : cursorName(hz))
  setText(ui.cursorDb, cursorDetail())
  marks.updateLevels(bandMode() ? 'Banda ahora ' : 'Ahora ', weighting, (hz) => (bandMode() ? bandLevel(hz) : pointLevel(hz)))
}

function pointLevel(hz: number): number | null {
  if (!pipeline?.hasData) return null
  const level = levelAt(pipeline.level, hz, pipeline.sampleRate, pipeline.fftSize)
  return level === null ? null : level + weightingDb(weighting, hz)
}

function bandLevel(hz: number): number | null {
  const band = bandAt(hz)
  const level = bands?.hasData ? bands.level[band] : -Infinity
  return level === -Infinity ? null : level + weightingDb(weighting, bandCenter(band))
}

/** El cursor señala una banda entera, no una frecuencia. */
const cursorOnBand = () => bandMode() && spectrogram.cursorDepth === null

function cursorName(hz: number): string {
  return cursorOnBand() ? `Banda ${formatBand(BAND_NAMES[bandAt(hz)])}` : formatHz(hz)
}

/** Nivel bajo el cursor; en el espectrograma, el que había en ese momento. */
function cursorLevel(): number | null {
  if (view.cursorHz === null) return null
  if (spectrogram.cursorDepth !== null) {
    const row = spectrogram.depthToRow(spectrogram.cursorDepth)
    return row === null ? null : spectrogram.levelAt(view.cursorHz, row)
  }
  if (bandMode()) return bandLevel(view.cursorHz)
  return pipeline?.hasData ? (view.cursorLevel() ?? null) : null
}

function cursorDetail(): string {
  const level = cursorLevel()
  if (level === null) return ''
  if (spectrogram.cursorDepth === null) {
    const compared = references.active
    const difference = compared && referenceDifference(compared, view.cursorHz!)
    if (compared === null || difference === null) return formatDb(level, weighting)
    return `${formatDb(level, weighting)} (${formatDifference(difference)} vs. ${referenceName(compared)})`
  }
  return `${formatDb(level, weighting)}, hace ${formatSeconds(spectrogram.secondsAgo(spectrogram.cursorDepth))}`
}

const view = new SpectrumView(ui.canvas, () => {
  // Cambiar el tamaño borra el canvas: se redibuja antes de que se vea vacío.
  drawSpectrum()
})
const spectrogram = new SpectrogramView(ui.spectrogram, () => spectrogram.draw(history, marks.items))
const references = new ReferenceList(ui.references, HISTORY_COLUMNS, () => showReferences())
const marks = new MarkList(ui.marks, () => {
  renderMarks()
  refreshNow()
})

setupCollapsible(byId('reference-toggle'), byId('reference-body'))
const marksSection = setupCollapsible(ui.marksToggle, byId('marks-body'))
const panel = setupPanel(byId('panel-toggle'))
setupSettingsWindow(
  byId<HTMLDialogElement>('settings'), byId('settings-toggle'), byId('settings-close'),
  [...document.querySelectorAll<HTMLElement>('.skip, header, #update, main, footer')],
)
const maximized = setupMaximize(
  [ui.spectrumBox, ui.spectrogramBox],
  [...document.querySelectorAll<HTMLElement>('.skip, header, #settings, #update, #panel, footer')],
  () => state.kind === 'starting',
)
/** Cuántas hay, para saberlo también con la lista minimizada. */
const countText = (count: number) => (count === 0 ? '' : `(${count})`)

// --- Audio ---

function createPipeline(sampleRate: number): void {
  cancelRecording()
  pipeline = new SpectrumPipeline({
    fftSize: Number(ui.fftSize.value),
    hop: BLOCK_SIZE,
    sampleRate,
    smoothingSeconds: Number(ui.smoothing.value) / 1000,
    peakFallDbPerSecond: peakFall(),
  })
  weights = binWeights(weighting, sampleRate, pipeline.fftSize)
  historyMap = new ColumnMap(HISTORY_COLUMNS, sampleRate, pipeline.fftSize)
}

function peakFall(): number {
  return ui.peakMode.value === 'hold' ? 0 : PEAK_FALL_DB_PER_SECOND
}

const engine = new AudioEngine(
  (next) => {
    state = next
    cancelRecording()
    paused = false
    stalled = false
    lastBlock = performance.now()
    marks.detachRows()
    if (next.kind === 'running') {
      createPipeline(next.sampleRate)
      bands = new ThirdOctaveBands(next.sampleRate)
      bands.setSmoothing(Number(ui.smoothing.value) / 1000)
      bands.peakFallDbPerSecond = peakFall()
      history = new SpectrogramHistory(HISTORY_COLUMNS, HISTORY_SECONDS, BLOCK_SIZE / next.sampleRate)
    } else {
      pipeline = history = bands = null
    }
    renderState()
    refreshNow()
  },
  (samples, gap) => {
    lastBlock = performance.now()
    const recovered = stalled
    if (recovered) {
      stalled = false
      renderState()
    }
    if (paused || !pipeline) return
    if (gap || recovered) discardPending()
    bands?.push(samples)
    const before = pipeline.spectra
    pipeline.push(samples)
    // Bloque y avance miden lo mismo: sale como mucho un espectro por bloque.
    if (pipeline.spectra !== before && history && historyMap) {
      historyMap.reduce(pipeline.power, historyRow)
      history.push(historyRow, Date.now())
      recordReference()
      if (autoColorPending && history.count * history.rowSeconds >= AUTO_COLOR_SECONDS && adjustColors()) autoColorPending = false
    }
    audioStale = true
    requestFrame()
  },
  (count) => input.setChannels(count),
)

const input = new InputPicker(
  { device: byId<HTMLSelectElement>('input-device'), channel: byId<HTMLSelectElement>('input-channel'), info: byId('input-info') },
  () => {
    if (isActive()) void engine.start(input.choice)
  },
  () => {
    cancelRecording() // una referencia no promedia dos canales
    engine.setChannel(input.choice.channel)
  },
)

/** Lo que llega ahora no sigue a lo anterior: ni la FFT ni los filtros deben mezclarlo. */
function discardPending(): void {
  pipeline?.discardPending()
  bands?.discardPending()
}

setInterval(() => {
  if (stalled || state.kind !== 'running' || performance.now() - lastBlock < STALL_NOTICE_MS) return
  stalled = true
  renderState()
}, 500)

const hasProblem = () => state.kind === 'error' || (stalled && !paused)

function statusText(): string {
  switch (state.kind) {
    case 'idle':
      return 'Detenido. Inicia el micrófono para medir.'
    case 'starting':
      return 'Permite el uso del micrófono si el navegador lo pide.'
    case 'error':
      return ERROR_TEXT[state.code]
    case 'running': {
      if (paused) return 'En pausa'
      if (stalled) return 'No llega audio del micrófono. Toca la página para reanudarlo; si sigue igual, detenlo y vuelve a iniciarlo.'
      const rate = `${(state.sampleRate / 1000).toLocaleString('es')}\u00a0kHz`
      const filters = state.activeFilters.length
        ? `. El navegador mantiene activos estos filtros, que alteran la medida: ${state.activeFilters.join(', ')}`
        : ''
      return `Micrófono a ${rate}${filters}`
    }
  }
}

function isActive(): boolean {
  return state.kind === 'running' || state.kind === 'starting'
}

function showStatus(text: string, error: boolean): void {
  ui.status.textContent = text
  ui.status.classList.toggle('error', error)
  // Con una gráfica maximizada la cabecera queda tapada: el aviso sale junto a ella.
  ui.notice.textContent = error ? text : ''
}

function renderState(): void {
  keepAwake(state.kind === 'running' && !paused)
  showStatus(statusText(), hasProblem())
  ui.mic.textContent = isActive() ? 'Detener micrófono' : 'Iniciar micrófono'
  ui.mic.classList.toggle('stop', isActive())
  ui.pause.disabled = state.kind !== 'running'
  ui.pause.textContent = paused ? 'Reanudar' : 'Pausar'
  // Cambiar la FFT exige audio nuevo y borraría la gráfica congelada.
  ui.fftSize.disabled = paused
  input.setState(state, paused)
  renderReference()
  ui.autoColor.disabled = ui.autoColorMaximized.disabled = state.kind !== 'running'
}

ui.mic.addEventListener('click', () => {
  if (isActive()) engine.stop()
  else void engine.start(input.choice)
})
ui.pause.addEventListener('click', () => {
  paused = !paused
  cancelRecording()
  if (!paused) discardPending()
  renderState()
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) engine.resume()
})
document.addEventListener('pointerdown', () => engine.resume())

// --- Controles ---

for (const select of [ui.peakMode, ui.fftSize, ui.duration, ui.view, ui.weighting, ui.spectrumMode]) rememberChoice(select)

const showPeakReset = () => (ui.peakReset.disabled = ui.peakMode.value === 'off')
showPeakReset()
ui.peakMode.addEventListener('change', () => {
  if (pipeline) pipeline.peakFallDbPerSecond = peakFall()
  if (bands) bands.peakFallDbPerSecond = peakFall()
  showPeakReset()
  requestDraw()
})
ui.peakReset.addEventListener('click', () => {
  pipeline?.resetPeaks()
  bands?.resetPeaks()
  requestDraw()
})

function applySmoothing(): void {
  const ms = Number(ui.smoothing.value)
  ui.smoothingValue.textContent = ms === 0 ? 'No' : `${ms}\u00a0ms`
  pipeline?.setSmoothing(ms / 1000)
  bands?.setSmoothing(ms / 1000)
}
ui.smoothing.value = String(loadNumber('smoothing', 0, 1000) ?? ui.smoothing.value)
ui.smoothing.addEventListener('input', applySmoothing)
ui.smoothing.addEventListener('change', () => saveNumber('smoothing', Number(ui.smoothing.value)))
applySmoothing()

ui.fftSize.addEventListener('change', () => {
  if (pipeline) createPipeline(pipeline.sampleRate)
  renderReference()
})

function applyWeighting(): void {
  weighting = isWeighting(ui.weighting.value) ? ui.weighting.value : 'Z'
  if (pipeline) weights = binWeights(weighting, pipeline.sampleRate, pipeline.fftSize)
  view.setWeighting(weighting)
  spectrogram.setWeighting(weighting)
  refreshNow()
}
ui.weighting.addEventListener('change', applyWeighting)
applyWeighting()

ui.spectrumMode.addEventListener('change', () => {
  renderReference()
  setCursor(null)
})

function applyDuration(): void {
  spectrogram.setDuration(Number(ui.duration.value))
  requestDraw()
}
ui.duration.addEventListener('change', applyDuration)
applyDuration()

// La sensibilidad es el nivel más débil con color, sin signo: 100 → −100 dBFS.
const colorSliders = [ui.sensitivity, ui.span]

function applyColors(): void {
  const sensitivity = Number(ui.sensitivity.value)
  const span = Number(ui.span.value)
  ui.sensitivityValue.textContent = `−${sensitivity}\u00a0dBFS`
  ui.spanValue.textContent = `${span}\u00a0dB`
  spectrogram.setColorRange(-sensitivity, span)
  requestDraw()
}

function saveColors(): void {
  for (const slider of colorSliders) saveNumber(slider.id, Number(slider.value))
}

for (const slider of colorSliders) {
  const saved = loadNumber(slider.id, Number(slider.min), Number(slider.max))
  if (saved !== null) slider.value = String(saved)
  slider.addEventListener('input', () => {
    autoColorPending = false // manda lo que elija la persona
    applyColors()
  })
  slider.addEventListener('change', saveColors)
}
applyColors()

/** Ajusta los colores a lo que se ve. Dice si había señal para hacerlo. */
function adjustColors(): boolean {
  const range = spectrogram.visibleRange()
  if (!range) return false
  // El propio control limita los valores a su mínimo y máximo.
  ui.sensitivity.value = String(Math.round(-range[0]))
  ui.span.value = String(Math.round(range[1] + Number(ui.sensitivity.value)))
  applyColors()
  saveColors()
  return true
}
// El segundo sale junto al espectrograma maximizado, que tapa la configuración.
for (const button of [ui.autoColor, ui.autoColorMaximized]) {
  button.addEventListener('click', () => {
    if (adjustColors()) autoColorPending = false
  })
}

const showResetSize = () => (ui.resetSize.hidden = !resizers.some((resizer) => resizer.customized))
const resizers = [ui.spectrumBox, ui.spectrogramBox].map((box) => new PlotResizer(box, showResetSize))

function applyView(): void {
  const choice = ui.view.value
  ui.spectrumBox.hidden = choice === 'spectrogram'
  ui.spectrogramBox.hidden = ui.spectrogramControls.hidden = choice === 'spectrum'
  for (const resizer of resizers) resizer.setView(ui.view.value)
  showResetSize()
}
applyView()
ui.resetSize.addEventListener('click', () => {
  for (const resizer of resizers) resizer.reset()
  ui.view.focus()
})
ui.view.addEventListener('change', () => {
  applyView()
  setCursor(null)
})

// --- Cursor, compartido por las dos gráficas ---

/** `depth` es la altura en el espectrograma; null si el cursor solo indica frecuencia. */
function setCursor(hz: number | null, depth: number | null = null): void {
  view.cursorHz = spectrogram.cursorHz = hz
  spectrogram.cursorDepth = depth
  drawViews()
  updateReadouts()
  const text = hz === null ? 'Sin cursor' : [cursorName(hz), cursorDetail()].filter(Boolean).join(', ')
  for (const canvas of [ui.canvas, ui.spectrogram]) {
    if (hz !== null) canvas.setAttribute('aria-valuenow', hz.toFixed(1))
    canvas.setAttribute('aria-valuetext', text)
  }
}

const KEY_OCTAVES: Record<string, number> = {
  ArrowLeft: -1 / 24, ArrowDown: -1 / 24, ArrowRight: 1 / 24, ArrowUp: 1 / 24, PageDown: -1, PageUp: 1,
}

/** Parte de la altura del espectrograma que avanza el cursor con cada pulsación. */
const KEY_DEPTH = 0.01

function onKey(event: KeyboardEvent): void {
  let hz = view.cursorHz
  let depth = event.currentTarget === ui.spectrogram ? spectrogram.cursorDepth : null
  if (event.currentTarget === ui.spectrogram && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    // Lo más reciente está arriba. La primera pulsación pone el cursor en «ahora».
    const step = event.key === 'ArrowDown' ? KEY_DEPTH : -KEY_DEPTH
    depth = depth === null ? 0 : Math.min(1, Math.max(0, depth + step))
    hz ??= 1000
  } else if (event.key in KEY_OCTAVES && event.currentTarget === ui.canvas && bandMode()) {
    // De banda en banda; una octava son tres.
    const step = Math.sign(KEY_OCTAVES[event.key]) * (event.key.startsWith('Page') ? 3 : 1)
    hz = hz === null ? 1000 : bandCenter(Math.min(BAND_COUNT - 1, Math.max(0, bandAt(hz) + step)))
  } else if (event.key in KEY_OCTAVES) {
    hz = hz === null ? 1000 : Math.min(MAX_HZ, Math.max(MIN_HZ, hz * 2 ** KEY_OCTAVES[event.key]))
  } else if (event.key === 'Home') hz = MIN_HZ
  else if (event.key === 'End') hz = MAX_HZ
  else if (event.key === 'Escape') hz = null
  else if (event.key === 'Enter' && hz !== null) {
    if (!event.repeat) addMarkAtCursor()
    event.preventDefault()
    return
  } else return
  event.preventDefault()
  setCursor(hz, hz === null ? null : depth)
}
// En el espectro el cursor no tiene momento: se descarta el que traiga del espectrograma.
ui.canvas.addEventListener('focus', () => {
  if (spectrogram.cursorDepth !== null) setCursor(view.cursorHz)
})

/** Distancia en píxeles que separa un clic de un arrastre, y una marca de otra. */
const CLICK_SLOP = 6

for (const canvas of [ui.canvas, ui.spectrogram]) {
  let pressed: { x: number; y: number } | null = null
  const follow = (event: PointerEvent) =>
    setCursor(pointHz(canvas, event.offsetX), canvas === ui.spectrogram ? spectrogram.yToDepth(event.offsetY) : null)
  canvas.addEventListener('pointerdown', (event) => {
    pressed = event.button === 0 ? { x: event.offsetX, y: event.offsetY } : null
    follow(event)
  })
  canvas.addEventListener('pointermove', (event) => {
    if (pressed && Math.hypot(event.offsetX - pressed.x, event.offsetY - pressed.y) > CLICK_SLOP) pressed = null
    follow(event)
  })
  canvas.addEventListener('pointerup', (event) => {
    if (!pressed) return
    pressed = null
    const near = markNear(canvas, event.offsetX, event.offsetY)
    if (near) {
      if (maximized.active) return // su nombre se edita en el panel, que está tapado
      panel.open()
      marksSection.expand() // minimizada no se podría editar su nombre
      marks.focus(near)
    } else addMarkAtCursor()
  })
  canvas.addEventListener('pointercancel', () => (pressed = null))
  canvas.addEventListener('pointerleave', (event) => {
    pressed = null
    // En pantallas táctiles el cursor se queda donde se levantó el dedo.
    if (event.pointerType === 'mouse') setCursor(null)
  })
  canvas.addEventListener('keydown', onKey)
}

function pointHz(canvas: HTMLCanvasElement, x: number): number {
  return canvas === ui.canvas ? view.xToHz(x) : spectrogram.xToHz(x)
}

// --- Referencia ---

function showReferences(): void {
  view.setReferences(references.visible, references.active)
  renderReference()
  refreshNow()
}

/**
 * Lo que sube o baja la medida actual respecto a una referencia. En la
 * curva se comparan las dos en las mismas columnas: con resoluciones distintas,
 * un pico estrecho daría una diferencia falsa.
 */
function referenceDifference(reference: SavedReference, hz: number): number | null {
  if (!pipeline?.hasData || !bands || !historyMap) return null
  let difference: number
  if (bandMode()) difference = bands.level[bandAt(hz)] - reference.bands[bandAt(hz)]
  else {
    historyMap.reduce(pipeline.average, curveRow)
    difference = curveAt(curveRow, hz) - curveAt(reference.curve, hz)
  }
  return Number.isFinite(difference) ? difference : null
}

/** Añade a la referencia lo que se está dibujando ahora. */
function addToRecording(): void {
  if (!recorder || !pipeline?.hasData || !historyMap || !bands) return
  historyMap.reduce(pipeline.average, curveRow)
  recorder.add(curveRow, bands.level)
}

function recordReference(): void {
  if (!recorder || !pipeline) return
  addToRecording()
  recordedSeconds += BLOCK_SIZE / pipeline.sampleRate
  if (recordedSeconds >= REFERENCE_SECONDS) finishRecording()
}

function finishRecording(): void {
  if (!recorder || !pipeline) return
  const done = recorder.finish(pipeline.fftSize, Date.now())
  recorder = null
  references.add(done)
  if (references.active) announce(`${referenceName(references.active)} guardada`)
  revealSpectrum()
}

/** En el móvil el botón queda lejos de la gráfica: se lleva la vista hasta la referencia. */
function revealSpectrum(): void {
  if (ui.view.value === 'spectrogram') {
    ui.view.value = 'both'
    ui.view.dispatchEvent(new Event('change'))
  }
  const { top, bottom } = ui.spectrumBox.getBoundingClientRect()
  if (top < 0 || bottom > innerHeight) {
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    ui.spectrumBox.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' })
  }
}

function cancelRecording(): void {
  if (!recorder) return
  recorder = null
  renderReference()
}

function renderReference(): void {
  ui.referenceCount.textContent = countText(references.items.length)
  ui.referenceClear.hidden = references.items.length < 2
  ui.saveImage.disabled = state.kind !== 'running' && references.items.length === 0
  ui.referenceSave.disabled = state.kind !== 'running' || recorder !== null || references.full
  ui.referenceSave.textContent = recorder ? 'Promediando 3 s…' : 'Guardar referencia'
  const size = Number(ui.fftSize.value)
  const other = references.visible.find((item) => item.fftSize !== size)
  if (references.items.length === 0) {
    ui.referenceInfo.textContent = 'Guarda la medida actual para compararla con las siguientes, por ejemplo antes y después de ecualizar.'
  } else if (other && !bandMode()) {
    ui.referenceInfo.textContent = `«${referenceName(other)}» se midió con FFT de ${other.fftSize}; usa ese tamaño para que las curvas sean comparables.`
  } else if (references.full) {
    ui.referenceInfo.textContent = `Ya hay ${MAX_REFERENCES} referencias, el máximo. Quita alguna para guardar otra.`
  } else {
    ui.referenceInfo.textContent = 'La casilla muestra u oculta cada curva. El cursor da la diferencia con la que elijas en «Comparar».'
  }
}

ui.referenceSave.addEventListener('click', () => {
  if (!pipeline?.hasData) return
  recorder = new ReferenceRecorder(HISTORY_COLUMNS)
  recordedSeconds = 0
  if (paused) {
    // Congelada no hay nada que promediar: se guarda lo que se ve.
    addToRecording()
    finishRecording()
  } else renderReference()
})
ui.referenceClear.addEventListener('click', () => {
  if (!confirm(`¿Quitar las ${references.items.length} referencias? No se pueden recuperar.`)) return
  references.clear()
  announce('Referencias quitadas')
  byId('reference-toggle').focus()
})
showReferences()

// --- Imagen ---

const optionText = (select: HTMLSelectElement) => select.selectedOptions[0].text

async function saveImage(): Promise<void> {
  drawViews()
  updateReadouts()
  // En pausa cuenta el momento de la medida, no el de guardar la imagen.
  const time = new Date(history?.timeOf(history.count - 1) ?? Date.now())
  const details = []
  if (pipeline?.hasData) {
    details.push(`Frecuencia dominante: ${ui.dominantHz.textContent} ${ui.dominantDb.textContent} · Nivel total: ${ui.total.textContent}`)
  }
  details.push(
    `${optionText(ui.spectrumMode)} · Ponderación ${weighting} · Suavizado ${ui.smoothingValue.textContent} · FFT ${ui.fftSize.value}`,
  )
  details.push('Niveles relativos en dBFS, sin calibrar.')
  // Los nombres pueden ser largos: estas líneas se parten por cualquier espacio.
  const compared = references.visible.map((item) => `Referencia: ${referenceName(item)} (${formatDate(item.time)})`)
  const blob = await renderSnapshot({
    title: 'Wambos RTA',
    date: time.toLocaleString('es', { dateStyle: 'long', timeStyle: 'medium' }),
    // Con espacios duros, cada dato pasa entero a la línea siguiente.
    details: [...details.map((text) => text.replaceAll(' ', '\u00a0').replaceAll('\u00a0·\u00a0', '\u00a0· ')), ...compared],
    plots: [ui.canvas, ui.spectrogram].filter((canvas) => canvas.clientWidth > 0),
    marks: marks.items.map((mark) => ({
      id: mark.id,
      text: [mark.name, formatHz(mark.hz), markOrigin(mark)].filter(Boolean).join(' · '),
    })),
  })
  if (!blob) throw new Error('El navegador no generó el PNG')
  const stamp = time.toLocaleString('sv').replace(' ', '-').replaceAll(':', '')
  await saveFile(new File([blob], `wambos-rta-${stamp}.png`, { type: 'image/png' }))
}

ui.saveImage.addEventListener('click', () => {
  showStatus(statusText(), hasProblem()) // quita el aviso de un intento anterior
  saveImage().catch(() => {
    showStatus('No se pudo guardar la imagen. Vuelve a intentarlo o reduce la altura de las gráficas.', true)
  })
})

// --- Marcas ---

function addMarkAtCursor(): void {
  if (view.cursorHz === null) return
  const band = cursorOnBand()
  const hz = band ? Math.min(MAX_HZ, Math.max(MIN_HZ, bandCenter(bandAt(view.cursorHz)))) : view.cursorHz
  const depth = spectrogram.cursorDepth
  const row = depth === null ? null : spectrogram.depthToRow(depth)
  const time = row === null ? null : (history?.timeOf(row) ?? null)
  const when = time === null ? null : new Date(time).toLocaleTimeString('es')
  marks.add({ hz, db: cursorLevel(), band, weighting, when, row })
}

/** Marca que ya está bajo el puntero: un clic ahí la selecciona en vez de duplicarla. */
function markNear(canvas: HTMLCanvasElement, x: number, y: number): Mark | undefined {
  // En bandas, cualquier punto de la barra vale por toda la banda.
  if (canvas === ui.canvas && bandMode()) {
    return marks.items.find((mark) => mark.band && bandAt(mark.hz) === bandAt(pointHz(canvas, x)))
  }
  return marks.items.find((mark) => {
    if (mark.hz < pointHz(canvas, x - CLICK_SLOP) || mark.hz > pointHz(canvas, x + CLICK_SLOP)) return false
    if (canvas === ui.canvas || mark.when === null || spectrogram.isBadgeRow(y)) return true
    const markY = mark.row === null ? null : spectrogram.rowToY(mark.row)
    return markY !== null && Math.abs(markY - y) <= CLICK_SLOP
  })
}

function renderMarks(): void {
  ui.marksCount.textContent = countText(marks.items.length)
  ui.marksClear.hidden = marks.items.length < 2
  ui.marksExport.hidden = marks.items.length === 0
  ui.marksHelp.hidden = marks.items.length > 0
  const last = marks.removed.at(-1)
  ui.marksUndo.hidden = !last
  if (last) ui.marksUndo.textContent = `Recuperar marca ${last.id}`
}

// El segundo sale junto a la gráfica maximizada, que tapa el panel.
for (const button of [ui.markDominant, ui.markMaximized]) {
  button.addEventListener('click', () => {
    if (pipeline) marks.add({ hz: dominant.hz, db: dominant.db, band: false, weighting, when: null, row: null })
  })
}
ui.marksExport.addEventListener('click', () => {
  // Fecha local en formato AAAA-MM-DD.
  const name = `marcas-${new Date().toLocaleDateString('sv')}.csv`
  void saveFile(new File([marksToCsv(marks.items)], name, { type: 'text/csv' }))
})
ui.marksClear.addEventListener('click', () => {
  if (!confirm(`¿Quitar las ${marks.items.length} marcas?`)) return
  marks.clear()
  ui.marksToggle.focus()
})
ui.marksUndo.addEventListener('click', () => {
  marksSection.expand()
  marks.restore()
})

// --- Tema ---

const systemDark = matchMedia('(prefers-color-scheme: dark)')

function applyTheme(): void {
  const choice = ui.theme.value
  document.documentElement.dataset.theme = choice === 'auto' ? (systemDark.matches ? 'dark' : 'light') : choice
  // En la app instalada, la barra del sistema toma este color.
  document
    .querySelector('meta[name="theme-color"]')!
    .setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())
  view.refreshTheme()
  spectrogram.refreshTheme()
  requestDraw()
}

function storedTheme(): string | null {
  try {
    return localStorage.getItem('theme')
  } catch {
    return null // almacenamiento bloqueado
  }
}

const saved = storedTheme()
if (saved === 'light' || saved === 'auto') ui.theme.value = saved
ui.theme.addEventListener('change', () => {
  try {
    localStorage.setItem('theme', ui.theme.value)
  } catch {
    // Sin almacenamiento, la elección dura hasta recargar.
  }
  applyTheme()
})
systemDark.addEventListener('change', applyTheme)
applyTheme()
// Las gráficas dibujan sus textos: se rehacen cuando la letra está lista.
void document.fonts.ready.then(applyTheme)

byId('version').textContent = `Versión del ${formatDate(__BUILD_TIME__)}.`
setupPwa({
  onOfflineReady: () => (byId('offline-ready').hidden = false),
  onUpdate: (apply) => {
    byId('update').hidden = false
    byId('update-apply').onclick = apply
  },
  onInstallable: (install) => {
    byId(install ? 'install' : 'install-ios').hidden = false
    if (install) byId('install').onclick = () => void install()
  },
  onInstalled: () => (byId('install').hidden = true),
})
renderMarks()
renderState()
