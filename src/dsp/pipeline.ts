import { SpectrumAnalyzer, powerToDb } from './analyzer'
import { PeakTracker } from './peaks'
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
  peakFallDbPerSecond: number
  hasData = false

  private readonly analyzer: SpectrumAnalyzer
  private readonly ring: RingBuffer
  private readonly window: Float32Array
  private readonly power: Float32Array
  private readonly average: Float64Array
  private readonly tracker: PeakTracker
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
    this.tracker = new PeakTracker(bins)
    this.setSmoothing(options.smoothingSeconds)
  }

  /** Picos en dBFS, por bin. */
  get peaks(): Float32Array {
    return this.tracker.values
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

  /** Nivel de todo el espectro con la ponderación dada, en dB por bin. */
  totalDb(weights: Float32Array): number {
    let sum = 0
    // Los bins 0 y 1 llevan la componente continua, que no es sonido.
    for (let k = 2; k < this.average.length; k++) sum += this.average[k] * 10 ** (weights[k] / 10)
    // La ventana Hann reparte cada tono entre bins vecinos: suman 1,5 veces su potencia.
    return powerToDb(sum / 1.5)
  }

  resetPeaks(): void {
    this.tracker.reset(this.level)
  }

  private readonly update = (): void => {
    const { power, average, level, instant } = this
    this.analyzer.power(this.window, power)
    // El primer espectro entra directo, sin subir desde el silencio.
    const keep = this.hasData ? this.keep : 0
    for (let k = 0; k < level.length; k++) {
      // Se promedia potencia, no dB: así el ruido no se subestima.
      instant[k] = powerToDb(power[k])
      average[k] = keep * average[k] + (1 - keep) * power[k]
      level[k] = powerToDb(average[k])
    }
    this.tracker.update(level, this.hopSeconds, this.peakFallDbPerSecond)
    this.hasData = true
    this.spectra++
  }
}
