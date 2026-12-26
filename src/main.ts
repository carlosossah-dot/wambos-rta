import { AudioEngine, BLOCK_SIZE, type EngineState } from './audio/engine'
import { ERROR_TEXT } from './audio/errors'
import { findDominant } from './dsp/dominant'
import { SpectrumPipeline } from './dsp/pipeline'
import { MAX_HZ, MIN_HZ } from './dsp/scale'
import { formatDb, formatExactHz, formatHz } from './format'
import { SpectrumView } from './spectrum-view'

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const ui = {
  status: byId('status'),
  message: byId('message'),
  canvas: byId<HTMLCanvasElement>('plot'),
  mic: byId<HTMLButtonElement>('mic'),
  tone: byId<HTMLButtonElement>('tone'),
  toneHz: byId<HTMLInputElement>('tone-hz'),
  pause: byId<HTMLButtonElement>('pause'),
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
const IDLE_MESSAGE = ui.message.textContent

let state: EngineState = { kind: 'idle' }
let pipeline: SpectrumPipeline | null = null
let paused = false

// --- Dibujo: un cuadro solo cuando hay algo nuevo ---

let frame = 0
let lastReadout = -Infinity
const dominant = { hz: 0, db: 0 }

function requestDraw(): void {
  if (frame === 0) frame = requestAnimationFrame(draw)
}

function draw(now: number): void {
  frame = 0
  view.draw(pipeline, ui.peakMode.value !== 'off')
  if (now - lastReadout >= READOUT_INTERVAL_MS) {
    lastReadout = now
    updateReadouts()
  }
}

/** Dibuja y actualiza los números sin esperar al intervalo. */
function refreshNow(): void {
  lastReadout = -Infinity
  requestDraw()
}

function updateReadouts(): void {
  const found =
    pipeline?.hasData &&
    findDominant(pipeline.level, pipeline.sampleRate, pipeline.fftSize, DOMINANT_THRESHOLD_DB, dominant)
  ui.dominantHz.textContent = found ? formatExactHz(dominant.hz) : '—'
  ui.dominantDb.textContent = found ? formatDb(dominant.db) : ''

  const hz = view.cursorHz
  const level = view.cursorLevel()
  ui.cursorHz.textContent = hz === null ? '—' : formatHz(hz)
  ui.cursorDb.textContent = level === null ? '' : formatDb(level)
}

const view = new SpectrumView(ui.canvas, () => {
  // Cambiar el tamaño borra el canvas: se redibuja antes de que se vea vacío.
  view.draw(pipeline, ui.peakMode.value !== 'off')
})

// --- Audio ---

function createPipeline(sampleRate: number): void {
  pipeline = new SpectrumPipeline({
    fftSize: Number(ui.fftSize.value),
    hop: BLOCK_SIZE,
    sampleRate,
    smoothingSeconds: Number(ui.smoothing.value) / 1000,
    peakFallDbPerSecond: peakFall(),
  })
}

function peakFall(): number {
  return ui.peakMode.value === 'hold' ? 0 : PEAK_FALL_DB_PER_SECOND
}

const engine = new AudioEngine(
  (next) => {
    state = next
    paused = false
    if (next.kind === 'running') createPipeline(next.sampleRate)
    else pipeline = null
    renderState()
    refreshNow()
  },
  (samples, gap) => {
    if (paused || !pipeline) return
    if (gap) pipeline.discardPending()
    pipeline.push(samples)
    requestDraw()
  },
)

function statusText(): string {
  switch (state.kind) {
    case 'idle':
      return 'Detenido'
    case 'starting':
      return state.source === 'mic' ? 'Esperando el micrófono…' : 'Iniciando…'
    case 'error':
      return 'No se pudo capturar audio'
    case 'running': {
      if (paused) return 'En pausa'
      const rate = `${(state.sampleRate / 1000).toLocaleString('es')} kHz`
      if (state.source === 'tone') return `Tono de prueba a ${rate}, sin sonido en los altavoces`
      const filters = state.activeFilters.length
        ? `. El navegador mantiene activos estos filtros, que alteran la medida: ${state.activeFilters.join(', ')}`
        : ''
      return `Micrófono a ${rate}${filters}`
    }
  }
}

function renderState(): void {
  const source = state.kind === 'running' || state.kind === 'starting' ? state.source : null
  ui.status.textContent = statusText()
  ui.mic.textContent = source === 'mic' ? 'Detener micrófono' : 'Iniciar micrófono'
  ui.tone.textContent = source === 'tone' ? 'Detener tono' : 'Probar con un tono'
  ui.pause.disabled = state.kind !== 'running'
  ui.pause.textContent = paused ? 'Reanudar' : 'Pausar'
  // Cambiar la FFT exige audio nuevo y borraría la gráfica congelada.
  ui.fftSize.disabled = paused
  ui.message.hidden = state.kind === 'running'
  ui.message.textContent =
    state.kind === 'error'
      ? ERROR_TEXT[state.code]
      : state.kind === 'starting' && state.source === 'mic'
        ? 'Permite el uso del micrófono cuando el navegador lo pida.'
        : IDLE_MESSAGE
}

function toggle(source: 'mic' | 'tone'): void {
  const active = (state.kind === 'running' || state.kind === 'starting') && state.source === source
  if (active) engine.stop()
  else void engine.start(source)
}

ui.mic.addEventListener('click', () => toggle('mic'))
ui.tone.addEventListener('click', () => toggle('tone'))
ui.toneHz.addEventListener('input', () => {
  const hz = ui.toneHz.valueAsNumber
  if (hz >= MIN_HZ && hz <= MAX_HZ) engine.setToneFrequency(hz)
})
ui.toneHz.addEventListener('change', () => {
  const hz = Math.min(MAX_HZ, Math.max(MIN_HZ, ui.toneHz.valueAsNumber || 1000))
  ui.toneHz.value = String(hz)
  engine.setToneFrequency(hz)
})
ui.pause.addEventListener('click', () => {
  paused = !paused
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
  ui.peakReset.disabled = ui.peakMode.value === 'off'
  requestDraw()
})
ui.peakReset.addEventListener('click', () => {
  pipeline?.resetPeaks()
  requestDraw()
})
ui.smoothing.addEventListener('input', () => {
  const ms = Number(ui.smoothing.value)
  ui.smoothingValue.textContent = ms === 0 ? 'No' : `${ms} ms`
  pipeline?.setSmoothing(ms / 1000)
})
ui.fftSize.addEventListener('change', () => {
  if (pipeline) createPipeline(pipeline.sampleRate)
})

// --- Cursor ---

function setCursor(hz: number | null): void {
  view.cursorHz = hz
  view.draw(pipeline, ui.peakMode.value !== 'off')
  updateReadouts()
  if (hz !== null) ui.canvas.setAttribute('aria-valuenow', hz.toFixed(1))
  const level = view.cursorLevel()
  ui.canvas.setAttribute(
    'aria-valuetext',
    hz === null ? 'Sin cursor' : level === null ? formatHz(hz) : `${formatHz(hz)}, ${formatDb(level)}`,
  )
}

const followPointer = (event: PointerEvent) => setCursor(view.xToHz(event.offsetX))
ui.canvas.addEventListener('pointerdown', followPointer)
ui.canvas.addEventListener('pointermove', followPointer)
ui.canvas.addEventListener('pointerleave', (event) => {
  // En pantallas táctiles el cursor se queda donde se levantó el dedo.
  if (event.pointerType === 'mouse') setCursor(null)
})
ui.canvas.addEventListener('keydown', (event) => {
  const octaves: Record<string, number> = {
    ArrowLeft: -1 / 24, ArrowDown: -1 / 24, ArrowRight: 1 / 24, ArrowUp: 1 / 24, PageDown: -1, PageUp: 1,
  }
  let hz: number | null
  if (event.key in octaves) {
    hz = view.cursorHz === null ? 1000 : view.cursorHz * 2 ** octaves[event.key]
    hz = Math.min(MAX_HZ, Math.max(MIN_HZ, hz))
  } else if (event.key === 'Home') hz = MIN_HZ
  else if (event.key === 'End') hz = MAX_HZ
  else if (event.key === 'Escape') hz = null
  else return
  event.preventDefault()
  setCursor(hz)
})

// --- Tema ---

const systemDark = matchMedia('(prefers-color-scheme: dark)')

function applyTheme(): void {
  const choice = ui.theme.value
  document.documentElement.dataset.theme = choice === 'auto' ? (systemDark.matches ? 'dark' : 'light') : choice
  view.refreshTheme()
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
if (saved === 'light' || saved === 'dark') ui.theme.value = saved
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
renderState()
