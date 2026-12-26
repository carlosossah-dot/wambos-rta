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
 * Convierte un bloque de muestras en un espectro de potencia o en dBFS.
 * Escala: un seno de amplitud 1 en el centro de un bin da potencia 1 (0 dBFS).
 */
export class SpectrumAnalyzer {
  readonly fftSize: number
  readonly binCount: number
  private readonly fft: FFT
  private readonly window: Float64Array
  private readonly re: Float64Array
  private readonly im: Float64Array

  constructor(fftSize = 4096) {
    this.fft = new FFT(fftSize)
    this.fftSize = fftSize
    this.binCount = fftSize / 2 + 1
    // La suma de una Hann periódica es N/2; el factor 2 junta ±f.
    this.window = hann(fftSize).map((w) => (w * 2) / (fftSize / 2))
    this.re = new Float64Array(fftSize)
    this.im = new Float64Array(fftSize)
  }

  power(samples: Float32Array, out: Float32Array): void {
    const { fftSize, binCount, window, re, im } = this
    if (samples.length !== fftSize || out.length !== binCount) {
      throw new RangeError('Tamaño de entrada o salida incorrecto')
    }
    for (let i = 0; i < fftSize; i++) re[i] = samples[i] * window[i]
    im.fill(0)
    this.fft.transform(re, im)
    for (let k = 0; k < binCount; k++) out[k] = re[k] * re[k] + im[k] * im[k]
    // Continua y Nyquist no tienen frecuencia negativa que sumar.
    out[0] /= 4
    out[binCount - 1] /= 4
  }

  decibels(samples: Float32Array, out: Float32Array): void {
    this.power(samples, out)
    for (let k = 0; k < out.length; k++) out[k] = powerToDb(out[k])
  }
}
