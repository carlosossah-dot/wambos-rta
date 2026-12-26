import { AudioEngine, BLOCK_SIZE } from './audio/engine'
import { ERROR_TEXT } from './audio/errors'
import { SpectrumAnalyzer } from './dsp/analyzer'
import { RingBuffer } from './dsp/ring-buffer'

const analyzer = new SpectrumAnalyzer(4096)
const ring = new RingBuffer(4096, BLOCK_SIZE)
const samples = new Float32Array(4096)
const db = new Float32Array(analyzer.binCount)
let sampleRate = 48000
let frames = 0

document.querySelector('#app')!.innerHTML = `
  <button id="mic">Micrófono</button> <button id="tone">Tono de prueba</button> <button id="stop">Detener</button>
  <p id="status"></p><p id="peak"></p>`
const status = document.querySelector('#status')!
const peak = document.querySelector('#peak')!

const engine = new AudioEngine(
  (state) => {
    status.textContent = state.kind === 'error' ? ERROR_TEXT[state.code] : state.kind
    if (state.kind === 'running') {
      sampleRate = state.sampleRate
      ring.reset()
    }
  },
  (block, gap) => {
    if (gap) ring.reset()
    ring.push(block, samples, () => {
      analyzer.decibels(samples, db)
      let best = 1
      for (let k = 1; k < db.length; k++) if (db[k] > db[best]) best = k
      peak.textContent = `${((best * sampleRate) / 4096).toFixed(1)} Hz ${db[best].toFixed(2)} dBFS #${++frames}`
    })
  },
)
document.querySelector('#mic')!.addEventListener('click', () => void engine.start('mic'))
document.querySelector('#tone')!.addEventListener('click', () => void engine.start('tone'))
document.querySelector('#stop')!.addEventListener('click', () => engine.stop())
