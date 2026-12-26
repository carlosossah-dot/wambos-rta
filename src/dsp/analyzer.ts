import { FFT } from './fft'

/** Suelo numérico: el silencio digital da −200 dBFS en vez de −Infinity. */
export const MIN_POWER = 1e-20

export function powerToDb(power: number): number {
  return 10 * Math.log10(power > MIN_POWER ? power : MIN_POWER)
}

/** Ventana Hann periódica, la adecuada para análisis con FFT. */
export function hann(size: number): Float64Array {
  return Float64Array.from({ length: size }, (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / size))
}

/**
 * Convierte un bloque de muestras en un espectro de potencia.
 * Escala: un seno de amplitud 1 en el centro de un bin da potencia 1 (0 dBFS).
 */
export class SpectrumAnalyzer {
  readonly fftSize: number
  readonly binCount: number
  private readonly fft: FFT
  private readonly window: Float64Array
  private readonly re: Float64Array
  private readonly im: Float64Array
  private readonly cos: Float64Array
  private readonly sin: Float64Array

  constructor(fftSize = 4096) {
    const half = fftSize / 2
    this.fft = new FFT(half)
    this.fftSize = fftSize
    this.binCount = half + 1
    // La suma de una Hann periódica es N/2; el factor 2 junta ±f.
    this.window = hann(fftSize).map((w) => (w * 2) / half)
    this.re = new Float64Array(half)
    this.im = new Float64Array(half)
    this.cos = Float64Array.from({ length: half / 2 + 1 }, (_, k) => Math.cos((Math.PI * k) / half))
    this.sin = Float64Array.from({ length: half / 2 + 1 }, (_, k) => Math.sin((Math.PI * k) / half))
  }

  /**
   * Las muestras son reales: pares e impares van como parte real e imaginaria de
   * una FFT de la mitad de tamaño, y después se separan los dos espectros.
   */
  power(samples: Float32Array, out: Float32Array | Float64Array): void {
    const { fftSize, binCount, window, re, im, cos, sin } = this
    if (samples.length !== fftSize || out.length !== binCount) {
      throw new RangeError('Tamaño de entrada o salida incorrecto')
    }
    const half = fftSize / 2
    for (let i = 0; i < half; i++) {
      re[i] = samples[2 * i] * window[2 * i]
      im[i] = samples[2 * i + 1] * window[2 * i + 1]
    }
    this.fft.transform(re, im)
    // Continua y Nyquist no tienen frecuencia negativa que sumar.
    out[0] = (re[0] + im[0]) ** 2 / 4
    out[half] = (re[0] - im[0]) ** 2 / 4
    for (let k = 1, m = half - 1; k <= m; k++, m--) {
      const evenR = (re[k] + re[m]) / 2
      const evenI = (im[k] - im[m]) / 2
      const oddR = (im[k] + im[m]) / 2
      const oddI = (re[m] - re[k]) / 2
      const r = oddR * cos[k] + oddI * sin[k]
      const i = oddI * cos[k] - oddR * sin[k]
      out[k] = (evenR + r) ** 2 + (evenI + i) ** 2
      out[m] = (evenR - r) ** 2 + (evenI - i) ** 2
    }
  }
}
