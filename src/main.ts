import { AudioEngine, BLOCK_SIZE, type EngineState } from './audio/engine'
import { ERROR_TEXT } from './audio/errors'
import { BAND_COUNT, BAND_NAMES, ThirdOctaveBands, bandAt, bandCenter } from './dsp/bands'
import { findDominant } from './dsp/dominant'
import { SpectrogramHistory } from './dsp/history'
import { SpectrumPipeline } from './dsp/pipeline'
import { ColumnMap, MAX_HZ, MIN_HZ, levelAt } from './dsp/scale'
import { binWeights, isWeighting, weightingDb, type Weighting } from './dsp/weighting'
import { formatBand, formatDate, formatDb, formatDifference, formatExactHz, formatHz, formatSeconds } from './format'
import { MarkList, markOrigin, type Mark } from './marks'
import { PlotResizer } from './resizer'
import { loadNumber, saveNumber } from './settings'
import { renderSnapshot } from './snapshot'
import { marksToCsv, saveFile } from './export'
import { setupPwa } from './pwa'
import { keepAwake } from './wake-lock'
import { ReferenceRecorder, curveAt, parseReference, serializeReference, type Reference } from './reference'
import { SpectrogramView } from './spectrogram-view'
import { SpectrumView } from './spectrum-view'

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const ui = {
  status: byId('status'),
  message: byId('message'),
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
  marks: byId('marks'),
  marksHelp: byId('marks-help'),
  referenceSave: byId<HTMLButtonElement>('reference-save'),
  referenceToggle: byId<HTMLButtonElement>('reference-toggle'),
  referenceClear: byId<HTMLButtonElement>('reference-clear'),
  referenceInfo: byId('reference-info'),
  marksExport: byId<HTMLButtonElement>('marks-export'),
  marksClear: byId<HTMLButtonElement>('marks-clear'),
  markDominant: byId<HTMLButtonElement>('mark-dominant'),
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
const IDLE_MESSAGE = ui.message.textContent

let state: EngineState = { kind: 'idle' }
let pipeline: SpectrumPipeline | null = null
let paused = false
let weighting: Weighting = 'Z'
/** Ponderación por bin de la FFT actual. */
let weights: Float32Array = new Float32Array(1)
let history: SpectrogramHistory | null = null
let bands: ThirdOctaveBands | null = null
const REFERENCE_SECONDS = 3
let reference: Reference | null = null
let referenceVisible = true
let recorder: ReferenceRecorder | null = null
let recordedSeconds = 0
let historyMap: ColumnMap | null = null
const curveRow = new Float32Array(HISTORY_COLUMNS)
const historyRow = new Float32Array(HISTORY_COLUMNS)

// --- Dibujo: un cuadro solo cuando hay algo nuevo ---

let frame = 0
let lastReadout = -Infinity
const dominant = { hz: 0, db: 0 }

function requestDraw(): void {
  if (frame === 0) frame = requestAnimationFrame(draw)
}

function draw(now: number): void {
  frame = 0
  drawViews()
  if (now - lastReadout >= READOUT_INTERVAL_MS) {
    lastReadout = now
    updateReadouts()
  }
}

const bandMode = () => ui.spectrumMode.value === 'bands'

function drawSpectrum(): void {
  view.bandMode = bandMode()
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
  ui.dominantHz.textContent = found ? formatExactHz(dominant.hz) : '—'
  ui.dominantDb.textContent = found ? formatDb(dominant.db, weighting) : ''

  ui.total.textContent = pipeline?.hasData ? formatDb(pipeline.totalDb(weights), weighting) : '—'
  ui.markDominant.disabled = !found

  const hz = view.cursorHz
  ui.cursorHz.textContent = hz === null ? '—' : cursorName(hz)
  ui.cursorDb.textContent = cursorDetail()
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
    const difference = referenceDifference(view.cursorHz!)
    return formatDb(level, weighting) + (difference === null ? '' : ` (${formatDifference(difference)} vs. referencia)`)
  }
  return `${formatDb(level, weighting)}, hace ${formatSeconds(spectrogram.secondsAgo(spectrogram.cursorDepth))}`
}

const view = new SpectrumView(ui.canvas, () => {
  // Cambiar el tamaño borra el canvas: se redibuja antes de que se vea vacío.
  drawSpectrum()
})
const spectrogram = new SpectrogramView(ui.spectrogram, () => spectrogram.draw(history, marks.items))
const marks = new MarkList(ui.marks, () => {
  renderMarks()
  refreshNow()
})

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
    if (paused || !pipeline) return
    if (gap) pipeline.discardPending()
    bands?.push(samples)
    const before = pipeline.spectra
    pipeline.push(samples)
    // Bloque y avance miden lo mismo: sale como mucho un espectro por bloque.
    if (pipeline.spectra !== before && history && historyMap) {
      historyMap.reduce(pipeline.instant, historyRow)
      history.push(historyRow, Date.now())
      recordReference()
    }
    requestDraw()
  },
)

function statusText(): string {
  switch (state.kind) {
    case 'idle':
      return 'Detenido'
    case 'starting':
      return 'Esperando el micrófono…'
    case 'error':
      return 'No se pudo capturar audio'
    case 'running': {
      if (paused) return 'En pausa'
      const rate = `${(state.sampleRate / 1000).toLocaleString('es')} kHz`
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

function renderState(): void {
  keepAwake(state.kind === 'running' && !paused)
  ui.status.textContent = statusText()
  ui.mic.textContent = isActive() ? 'Detener micrófono' : 'Iniciar micrófono'
  ui.pause.disabled = state.kind !== 'running'
  ui.pause.textContent = paused ? 'Reanudar' : 'Pausar'
  // Cambiar la FFT exige audio nuevo y borraría la gráfica congelada.
  ui.fftSize.disabled = paused
  renderReference()
  ui.autoColor.disabled = state.kind !== 'running'
  ui.message.hidden = state.kind === 'running'
  ui.message.textContent =
    state.kind === 'error'
      ? ERROR_TEXT[state.code]
      : state.kind === 'starting'
        ? 'Permite el uso del micrófono cuando el navegador lo pida.'
        : IDLE_MESSAGE
}

ui.mic.addEventListener('click', () => {
  if (isActive()) engine.stop()
  else void engine.start()
})
ui.pause.addEventListener('click', () => {
  paused = !paused
  cancelRecording()
  if (!paused) pipeline?.discardPending()
  renderState()
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) engine.resume()
})
document.addEventListener('pointerdown', () => engine.resume())

// --- Controles ---

ui.peakMode.addEventListener('change', () => {
  if (pipeline) pipeline.peakFallDbPerSecond = peakFall()
  if (bands) bands.peakFallDbPerSecond = peakFall()
  ui.peakReset.disabled = ui.peakMode.value === 'off'
  requestDraw()
})
ui.peakReset.addEventListener('click', () => {
  pipeline?.resetPeaks()
  bands?.resetPeaks()
  requestDraw()
})
ui.smoothing.addEventListener('input', () => {
  const ms = Number(ui.smoothing.value)
  ui.smoothingValue.textContent = ms === 0 ? 'No' : `${ms} ms`
  pipeline?.setSmoothing(ms / 1000)
  bands?.setSmoothing(ms / 1000)
})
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
ui.weighting.selectedIndex = loadNumber('weighting', 0, 2) ?? ui.weighting.selectedIndex
ui.weighting.addEventListener('change', () => {
  saveNumber('weighting', ui.weighting.selectedIndex)
  applyWeighting()
})
applyWeighting()

ui.spectrumMode.selectedIndex = loadNumber('spectrum-mode', 0, 1) ?? 0
ui.spectrumMode.addEventListener('change', () => {
  saveNumber('spectrum-mode', ui.spectrumMode.selectedIndex)
  renderReference()
  setCursor(null)
})
ui.duration.addEventListener('change', () => {
  spectrogram.setDuration(Number(ui.duration.value))
  requestDraw()
})

// La sensibilidad es el nivel más débil con color, sin signo: 100 → −100 dBFS.
const colorSliders = [ui.sensitivity, ui.span]

function applyColors(): void {
  const sensitivity = Number(ui.sensitivity.value)
  const span = Number(ui.span.value)
  ui.sensitivityValue.textContent = `−${sensitivity} dBFS`
  ui.spanValue.textContent = `${span} dB`
  spectrogram.setColorRange(-sensitivity, span)
  requestDraw()
}

function saveColors(): void {
  for (const slider of colorSliders) saveNumber(slider.id, Number(slider.value))
}

for (const slider of colorSliders) {
  const saved = loadNumber(slider.id, Number(slider.min), Number(slider.max))
  if (saved !== null) slider.value = String(saved)
  slider.addEventListener('input', applyColors)
  slider.addEventListener('change', saveColors)
}
applyColors()

ui.autoColor.addEventListener('click', () => {
  const range = spectrogram.visibleRange()
  if (!range) return
  // El propio control limita los valores a su mínimo y máximo.
  ui.sensitivity.value = String(Math.round(-range[0]))
  ui.span.value = String(Math.round(range[1] + Number(ui.sensitivity.value)))
  applyColors()
  saveColors()
})

const showResetSize = () => (ui.resetSize.hidden = !resizers.some((resizer) => resizer.customized))
const resizers = [ui.spectrumBox, ui.spectrogramBox].map((box) => new PlotResizer(box, showResetSize))

function applyHeights(): void {
  for (const resizer of resizers) resizer.setView(ui.view.value)
  showResetSize()
}
applyHeights()
ui.resetSize.addEventListener('click', () => {
  for (const resizer of resizers) resizer.reset()
  ui.view.focus()
})
ui.view.addEventListener('change', () => {
  const choice = ui.view.value
  ui.spectrumBox.hidden = choice === 'spectrogram'
  ui.spectrogramBox.hidden = ui.spectrogramControls.hidden = choice === 'spectrum'
  ;(ui.spectrumBox.hidden ? ui.spectrogramBox : ui.spectrumBox).append(ui.message)
  applyHeights()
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

function onKey(event: KeyboardEvent): void {
  let hz = view.cursorHz
  if (event.key in KEY_OCTAVES && event.currentTarget === ui.canvas && bandMode()) {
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
  setCursor(hz, hz === null ? null : spectrogram.cursorDepth)
}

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
    if (near) marks.focus(near)
    else addMarkAtCursor()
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

function storedReference(): Reference | null {
  try {
    return parseReference(localStorage.getItem('reference'), HISTORY_COLUMNS)
  } catch {
    return null // almacenamiento bloqueado
  }
}

function setReference(next: Reference | null): void {
  reference = next
  referenceVisible = true
  try {
    if (next) localStorage.setItem('reference', serializeReference(next))
    else localStorage.removeItem('reference')
  } catch {
    // Sin almacenamiento, dura hasta recargar.
  }
  showReference()
}

function showReference(): void {
  view.setReference(referenceVisible ? reference : null)
  renderReference()
  refreshNow()
}

/**
 * Lo que sube o baja la medida actual respecto a la referencia visible. En la
 * curva se comparan las dos en las mismas columnas: con resoluciones distintas,
 * un pico estrecho daría una diferencia falsa.
 */
function referenceDifference(hz: number): number | null {
  if (!reference || !referenceVisible || !pipeline?.hasData || !bands || !historyMap) return null
  let difference: number
  if (bandMode()) difference = bands.level[bandAt(hz)] - reference.bands[bandAt(hz)]
  else {
    historyMap.reduce(pipeline.level, curveRow)
    difference = curveAt(curveRow, hz) - curveAt(reference.curve, hz)
  }
  return Number.isFinite(difference) ? difference : null
}

/** Añade a la referencia lo que se está dibujando ahora. */
function addToRecording(): void {
  if (!recorder || !pipeline?.hasData || !historyMap || !bands) return
  historyMap.reduce(pipeline.level, curveRow)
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
  setReference(done)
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
  ui.saveImage.disabled = state.kind !== 'running' && reference === null
  ui.referenceSave.disabled = state.kind !== 'running' || recorder !== null
  ui.referenceSave.textContent = recorder ? 'Promediando 3 s…' : reference ? 'Sustituir referencia' : 'Guardar referencia'
  ui.referenceToggle.hidden = ui.referenceClear.hidden = reference === null
  ui.referenceToggle.textContent = referenceVisible ? 'Ocultar' : 'Mostrar'
  ui.referenceInfo.classList.toggle('visible', reference !== null && referenceVisible)
  if (!reference) {
    ui.referenceInfo.textContent = 'Guarda la medida actual para compararla con las siguientes, por ejemplo antes y después de ecualizar.'
    return
  }
  const when = formatDate(reference.time)
  const size = Number(ui.fftSize.value)
  const mismatch =
    size !== reference.fftSize && !bandMode()
      ? ` Se midió con FFT de ${reference.fftSize}; usa ese tamaño para que las curvas sean comparables.`
      : ''
  ui.referenceInfo.textContent = `Medida del ${when}.${mismatch}`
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
ui.referenceToggle.addEventListener('click', () => {
  referenceVisible = !referenceVisible
  showReference()
})
ui.referenceClear.addEventListener('click', () => {
  setReference(null)
  ui.referenceSave.focus()
})
reference = storedReference()
showReference()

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
  if (reference && referenceVisible) details.push(`Referencia: ${formatDate(reference.time)}`)
  details.push('Niveles relativos en dBFS, sin calibrar.')
  const blob = await renderSnapshot({
    title: 'Espectro',
    date: time.toLocaleString('es', { dateStyle: 'long', timeStyle: 'medium' }),
    // Con espacios duros, cada dato pasa entero a la línea siguiente.
    details: details.map((text) => text.replaceAll(' ', '\u00a0').replaceAll('\u00a0·\u00a0', '\u00a0· ')),
    plots: [ui.canvas, ui.spectrogram].filter((canvas) => canvas.clientWidth > 0),
    marks: marks.items.map((mark) => ({
      id: mark.id,
      text: [mark.name, formatHz(mark.hz), markOrigin(mark)].filter(Boolean).join(' · '),
    })),
  })
  if (!blob) {
    ui.status.textContent = 'No se pudo crear la imagen'
    return
  }
  const stamp = time.toLocaleString('sv').replace(' ', '-').replaceAll(':', '')
  await saveFile(new File([blob], `espectro-${stamp}.png`, { type: 'image/png' }))
}

ui.saveImage.addEventListener('click', () => void saveImage())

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
  ui.marksClear.hidden = marks.items.length < 2
  ui.marksExport.hidden = marks.items.length === 0
  ui.marksHelp.hidden = marks.items.length > 0
}

ui.markDominant.addEventListener('click', () => {
  if (pipeline) marks.add({ hz: dominant.hz, db: dominant.db, band: false, weighting, when: null, row: null })
})
ui.marksExport.addEventListener('click', () => {
  // Fecha local en formato AAAA-MM-DD.
  const name = `marcas-${new Date().toLocaleDateString('sv')}.csv`
  void saveFile(new File([marksToCsv(marks.items)], name, { type: 'text/csv' }))
})
ui.marksClear.addEventListener('click', () => {
  if (!confirm(`¿Quitar las ${marks.items.length} marcas?`)) return
  marks.clear()
  ui.markDominant.focus()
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
