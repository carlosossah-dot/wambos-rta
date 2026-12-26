import { SpectrumAnalyzer, powerToDb } from './analyzer'
import { RingBuffer } from './ring-buffer'

export interface PipelineOptions {
  fftSize: number
  hop: number
  sampleRate: number
  /** Constante de tiempo del promedio exponencial; 0 lo desactiva. */
  smoothingSeconds: number
  /** Velocidad de caída de los picos; 0 los retiene hasta reiniciarlos. */
  peakFallDbPerSecond: number
}

/** Tiempo que un pico se mantiene antes de empezar a caer. */
export const PEAK_HOLD_SECONDS = 1.5

/** Muestras → ventanas → FFT → suavizado → picos. No reserva memoria al procesar. */
export class SpectrumPipeline {
  readonly fftSize: number
  readonly sampleRate: number
  /** Espectro suavizado en dBFS, por bin. */
  readonly level: Float32Array
  /** Último espectro sin suavizar en dBFS, para el espectrograma. */
  readonly instant: Float32Array
  /** Espectros calculados. */
  spectra = 0
  /** Picos en dBFS, por bin. */
  readonly peaks: Float32Array
  peakFallDbPerSecond: number
  hasData = false

  private readonly analyzer: SpectrumAnalyzer
  private readonly ring: RingBuffer
  private readonly window: Float32Array
  private readonly power: Float32Array
  private readonly average: Float64Array
  private readonly age: Float32Array
  private readonly hopSeconds: number
  private keep = 0

  constructor(options: PipelineOptions) {
    this.fftSize = options.fftSize
    this.sampleRate = options.sampleRate
    this.peakFallDbPerSecond = options.peakFallDbPerSecond
    this.hopSeconds = options.hop / options.sampleRate
    this.analyzer = new SpectrumAnalyzer(options.fftSize)
    this.ring = new RingBuffer(options.fftSize, options.hop)
    this.window = new Float32Array(options.fftSize)
    const bins = this.analyzer.binCount
    this.power = new Float32Array(bins)
    this.average = new Float64Array(bins)
    this.level = new Float32Array(bins)
    this.instant = new Float32Array(bins)
    this.peaks = new Float32Array(bins)
    this.age = new Float32Array(bins)
    this.setSmoothing(options.smoothingSeconds)
  }

  setSmoothing(seconds: number): void {
    this.keep = seconds > 0 ? Math.exp(-this.hopSeconds / seconds) : 0
  }

  push(block: Float32Array): void {
    this.ring.push(block, this.window, this.update)
  }

  /** Tras un corte en el audio: no mezcla en una ventana muestras de antes y después. */
  discardPending(): void {
    this.ring.reset()
  }

  resetPeaks(): void {
    this.peaks.set(this.level)
    this.age.fill(0)
  }

  private readonly update = (): void => {
    const { power, average, level, instant, peaks, age, hopSeconds } = this
    this.analyzer.power(this.window, power)
    // El primer espectro entra directo, sin subir desde el silencio.
    const keep = this.hasData ? this.keep : 0
    const fall = this.peakFallDbPerSecond * hopSeconds
    for (let k = 0; k < level.length; k++) {
      // Se promedia potencia, no dB: así el ruido no se subestima.
      instant[k] = powerToDb(power[k])
      average[k] = keep * average[k] + (1 - keep) * power[k]
      level[k] = powerToDb(average[k])
      if (!this.hasData || level[k] >= peaks[k]) {
        peaks[k] = level[k]
        age[k] = 0
      } else {
        age[k] += hopSeconds
        if (age[k] > PEAK_HOLD_SECONDS) peaks[k] = Math.max(level[k], peaks[k] - fall)
      }
    }
    this.hasData = true
    this.spectra++
  }
}
