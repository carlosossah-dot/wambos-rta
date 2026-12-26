import { powerToDb } from './analyzer'
import { PeakTracker } from './peaks'

/** Nombres normalizados de las bandas, en Hz. */
export const BAND_NAMES = [
  20, 25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800,
  1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
]
export const BAND_COUNT = BAND_NAMES.length

/** Centro exacto en base 10 (IEC 61260): el nombre es su redondeo. */
export const bandCenter = (index: number): number => 1000 * 10 ** ((index - 17) / 10)
export const bandLow = (index: number): number => bandCenter(index) * 10 ** -0.05
export const bandHigh = (index: number): number => bandCenter(index) * 10 ** 0.05

export function bandAt(hz: number): number {
  return Math.min(BAND_COUNT - 1, Math.max(0, Math.round(10 * Math.log10(hz / 1000)) + 17))
}

/** Promedio mínimo, el de la ponderación «Fast»: con menos, los graves oscilarían. */
export const MIN_BAND_SECONDS = 0.125

/** Secciones por filtro, con coeficientes a1 y a2. El numerador siempre es 1 − z⁻². */
const SECTIONS = 3

/** Filtro paso banda Butterworth de orden 6 en tres secciones. Escribe a1 y a2, y devuelve la ganancia. */
function design(low: number, high: number, center: number, sampleRate: number, out: Float64Array, at: number): number {
  // Frecuencias en rad/s ya compensadas para la transformada bilineal, con 2·fs = 1.
  const w1 = Math.tan((Math.PI * low) / sampleRate)
  const w2 = Math.tan((Math.PI * high) / sampleRate)
  const half = (w2 - w1) / 2
  const w0 = w1 * w2
  let section = 0
  const addPole = (re: number, im: number) => {
    // z = (1 + s) / (1 − s)
    const d = (1 - re) ** 2 + im ** 2
    const zr = (1 - re * re - im * im) / d
    const zi = (2 * im) / d
    out[at + 2 * section] = -2 * zr
    out[at + 2 * section + 1] = zr * zr + zi * zi
    section++
  }
  // Polo real del prototipo: da un par conjugado, o dos polos reales si la
  // banda es muy ancha (la de 20 kHz a 44,1 kHz, pegada a Nyquist).
  if (w0 >= half * half) {
    addPole(-half, Math.sqrt(w0 - half * half))
  } else {
    const root = Math.sqrt(half * half - w0)
    const z1 = (1 - half + root) / (1 + half - root)
    const z2 = (1 - half - root) / (1 + half + root)
    out[at] = -(z1 + z2)
    out[at + 1] = z1 * z2
    section++
  }
  // Polo complejo del prototipo: s = p·B/2 ± √((p·B/2)² − w0²).
  const pr = half * Math.cos((2 * Math.PI) / 3)
  const pi = half * Math.sin((2 * Math.PI) / 3)
  const qr = pr * pr - pi * pi - w0
  const qi = 2 * pr * pi
  const mod = Math.hypot(qr, qi)
  const rootR = Math.sqrt((mod + qr) / 2)
  const rootI = Math.sign(qi) * Math.sqrt((mod - qr) / 2)
  addPole(pr + rootR, pi + rootI)
  addPole(pr - rootR, pi - rootI)

  // Ganancia 1 en el centro de la banda.
  const w = (2 * Math.PI * center) / sampleRate
  let gain = 1
  for (let s = 0; s < SECTIONS; s++) {
    const a1 = out[at + 2 * s]
    const a2 = out[at + 2 * s + 1]
    const numerator = 2 * Math.sin(w)
    const re = 1 + a1 * Math.cos(w) + a2 * Math.cos(2 * w)
    const im = a1 * Math.sin(w) + a2 * Math.sin(2 * w)
    gain *= Math.hypot(re, im) / numerator
  }
  return gain
}

/**
 * Nivel por bandas de 1/3 de octava con un filtro por banda. No depende de la
 * FFT, así que los graves se separan igual de bien que los agudos. Escala: un
 * seno de amplitud 1 en el centro de una banda da 0 dBFS.
 */
export class ThirdOctaveBands {
  readonly level = new Float32Array(BAND_COUNT).fill(-Infinity)
  peakFallDbPerSecond = 0
  hasData = false
  private readonly tracker = new PeakTracker(BAND_COUNT)
  private readonly sampleRate: number
  /** Bandas que caben por debajo de Nyquist; las demás quedan en −Infinity. */
  private readonly usable: number
  private readonly coefficients = new Float64Array(BAND_COUNT * SECTIONS * 2)
  private readonly gains = new Float64Array(BAND_COUNT)
  private readonly state = new Float64Array(BAND_COUNT * SECTIONS * 2)
  private readonly average = new Float64Array(BAND_COUNT)
  private seconds = MIN_BAND_SECONDS

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate
    const limit = 0.49 * sampleRate
    let usable = 0
    // A 44,1 kHz la banda de 20 kHz se recorta un poco por arriba.
    for (; usable < BAND_COUNT && bandCenter(usable) * 1.05 < limit; usable++) {
      this.gains[usable] = design(
        bandLow(usable), Math.min(limit, bandHigh(usable)), bandCenter(usable), sampleRate, this.coefficients, usable * SECTIONS * 2,
      )
    }
    this.usable = usable
  }

  get peaks(): Float32Array {
    return this.tracker.values
  }

  setSmoothing(seconds: number): void {
    this.seconds = Math.max(MIN_BAND_SECONDS, seconds)
  }

  resetPeaks(): void {
    this.tracker.reset(this.level)
  }

  push(block: Float32Array): void {
    const { coefficients: c, state: z, average, level } = this
    const blockSeconds = block.length / this.sampleRate
    const keep = Math.exp(-blockSeconds / this.seconds)
    for (let band = 0; band < this.usable; band++) {
      const at = band * SECTIONS * 2
      const gain = this.gains[band]
      let sum = 0
      for (let i = 0; i < block.length; i++) {
        let x = block[i] * gain
        for (let s = at; s < at + SECTIONS * 2; s += 2) {
          // Forma directa II traspuesta con numerador 1 − z⁻².
          const y = x + z[s]
          z[s] = z[s + 1] - c[s] * y
          z[s + 1] = -x - c[s + 1] * y
          x = y
        }
        sum += x * x
      }
      // En silencio, los restos diminutos harían muy lento el cálculo.
      for (let s = at; s < at + SECTIONS * 2; s++) if (Math.abs(z[s]) < 1e-30) z[s] = 0
      // El doble de la media cuadrática de un seno es su amplitud al cuadrado.
      average[band] = keep * average[band] + (1 - keep) * ((2 * sum) / block.length)
      level[band] = powerToDb(average[band])
    }
    this.hasData = true
    this.tracker.update(level, blockSeconds, this.peakFallDbPerSecond)
  }
}
