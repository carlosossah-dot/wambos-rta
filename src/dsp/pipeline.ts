import { SpectrumAnalyzer, powerToDb } from './analyzer'
import { HighPass } from './high-pass'
import { PeakTracker } from './peaks'
import { RingBuffer } from './ring-buffer'
import { MIN_HZ } from './scale'

export interface PipelineOptions {
  fftSize: number
  hop: number
  sampleRate: number
  /** Constante de tiempo del promedio exponencial; 0 lo desactiva. */
  smoothingSeconds: number
  /** Velocidad de caída de los picos; 0 los retiene hasta reiniciarlos. */
  peakFallDbPerSecond: number
}

/**
 * Muestras → ventanas → FFT → suavizado → picos. Todo se guarda en potencia: los
 * logaritmos son lo más lento, y solo hacen falta para lo que se muestra.
 */
export class SpectrumPipeline {
  readonly fftSize: number
  readonly sampleRate: number
  /** Último espectro sin suavizar, para el espectrograma. */
  readonly power: Float64Array
  /** Espectro suavizado. */
  readonly average: Float64Array
  /** Espectros calculados. */
  spectra = 0
  peakFallDbPerSecond: number
  hasData = false

  private readonly analyzer: SpectrumAnalyzer
  private readonly ring: RingBuffer
  private readonly window: Float32Array
  private readonly decibels: Float32Array
  /** Espectro al que corresponde `decibels`. */
  private converted = 0
  private weights: Float32Array | null = null
  private readonly gains: Float64Array
  /**
   * El nivel total sale de la señal sin lo que hay por debajo de 20 Hz. Hay que quitarlo
   * antes de la FFT: después, la ventana ya lo ha repartido entre los bins vecinos, más
   * cuanto menor es la FFT, y el total dependería de su tamaño.
   */
  private readonly highPass: HighPass
  private readonly audibleRing: RingBuffer
  private readonly audibleHopSeconds: number
  private audibleKeep = 0
  private readonly audiblePower: Float64Array
  private readonly audibleAverage: Float64Array
  private audible = new Float32Array(0)
  private hasAudible = false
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
    this.highPass = new HighPass(MIN_HZ, options.sampleRate)
    // El total se lee unas 8 veces por segundo: con ventanas solapadas a la mitad sobra.
    const audibleHop = Math.max(options.hop, Math.min(4096, options.fftSize / 2))
    this.audibleHopSeconds = audibleHop / options.sampleRate
    this.audibleRing = new RingBuffer(options.fftSize, audibleHop)
    this.window = new Float32Array(options.fftSize)
    const bins = this.analyzer.binCount
    this.power = new Float64Array(bins)
    this.average = new Float64Array(bins)
    this.audiblePower = new Float64Array(bins)
    this.audibleAverage = new Float64Array(bins)
    this.decibels = new Float32Array(bins)
    this.gains = new Float64Array(bins)
    this.tracker = new PeakTracker(bins)
    this.setSmoothing(options.smoothingSeconds)
  }

  get peakPower(): Float64Array {
    return this.tracker.values
  }

  /** Espectro suavizado en dBFS. Se convierte solo al pedirlo, una vez por espectro. */
  get level(): Float32Array {
    const { decibels, average } = this
    if (this.converted !== this.spectra) {
      this.converted = this.spectra
      for (let k = 0; k < decibels.length; k++) decibels[k] = powerToDb(average[k])
    }
    return decibels
  }

  setSmoothing(seconds: number): void {
    this.keep = seconds > 0 ? Math.exp(-this.hopSeconds / seconds) : 0
    this.audibleKeep = seconds > 0 ? Math.exp(-this.audibleHopSeconds / seconds) : 0
  }

  push(block: Float32Array): void {
    this.ring.push(block, this.window, this.update)
    if (this.audible.length !== block.length) this.audible = new Float32Array(block.length)
    this.highPass.process(block, this.audible)
    this.audibleRing.push(this.audible, this.window, this.updateAudible)
  }

  /** Tras un corte en el audio: no mezcla en una ventana muestras de antes y después. */
  discardPending(): void {
    this.ring.reset()
    this.audibleRing.reset()
    this.highPass.reset()
  }

  /** Nivel desde 20 Hz con la ponderación dada, en dB por bin. */
  totalDb(weights: Float32Array): number {
    const { audibleAverage: average, gains } = this
    if (weights !== this.weights) {
      this.weights = weights
      for (let k = 0; k < gains.length; k++) gains[k] = 10 ** (weights[k] / 10)
    }
    let sum = 0
    for (let k = 1; k < average.length; k++) sum += average[k] * gains[k]
    // La ventana Hann reparte cada tono entre bins vecinos: suman 1,5 veces su potencia.
    return powerToDb(sum / 1.5)
  }

  resetPeaks(): void {
    this.tracker.reset(this.average)
  }

  private smooth(power: Float64Array, average: Float64Array, keep: number): void {
    for (let k = 0; k < average.length; k++) {
      // Se promedia potencia, no dB: así el ruido no se subestima.
      const value = keep * average[k] + (1 - keep) * power[k]
      // En silencio, los restos diminutos harían muy lento el cálculo.
      average[k] = value < 1e-30 ? 0 : value
    }
  }

  private readonly updateAudible = (): void => {
    this.analyzer.power(this.window, this.audiblePower)
    this.smooth(this.audiblePower, this.audibleAverage, this.hasAudible ? this.audibleKeep : 0)
    this.hasAudible = true
  }

  private readonly update = (): void => {
    const { power, average } = this
    this.analyzer.power(this.window, power)
    // El primer espectro entra directo, sin subir desde el silencio.
    this.smooth(power, average, this.hasData ? this.keep : 0)
    this.tracker.update(average, this.hopSeconds, this.peakFallDbPerSecond)
    this.hasData = true
    this.spectra++
  }
}
