import { powerToDb } from './analyzer'
import { Decimator, FACTOR, PASSBAND } from './decimator'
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

/**
 * Tras un corte, un filtro tarda en asentarse tanto más cuanto más estrecha es su banda.
 * Su polo más lento decae e^(−π/2 · ancho · t): con este valor, dividido por el ancho en
 * Hz, el golpe del corte baja 80 dB. Son 1,3 s en la banda de 20 Hz y 6 ms en la de 4 kHz.
 */
const SETTLE_BANDWIDTHS = Math.log(1e4) / (Math.PI / 2)

/** Secciones por filtro, con coeficientes a1 y a2. El numerador siempre es 1 − z⁻². */
const SECTIONS = 3
/** Un filtro de más, siempre en cero, para completar la última pareja. */
const FILTERS = BAND_COUNT + 1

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
  readonly peaks = new Float32Array(BAND_COUNT).fill(-Infinity)
  peakFallDbPerSecond = 0
  hasData = false
  private readonly tracker = new PeakTracker(BAND_COUNT)
  private readonly sampleRate: number
  /** Bandas que caben por debajo de Nyquist; las demás quedan en −Infinity. */
  private readonly usable: number
  private readonly coefficients = new Float64Array(FILTERS * SECTIONS * 2)
  private readonly gains = new Float64Array(FILTERS)
  /**
   * Los graves no necesitan todas las muestras: cada grupo de bandas trabaja con 1, 1/4 o
   * 1/16 de ellas. Aquí está la primera banda de cada grupo, del más lento al más rápido;
   * siempre par, porque se calculan por parejas.
   */
  private readonly starts: number[]
  private readonly decimators = [new Decimator(), new Decimator()]
  private readonly state = new Float64Array(FILTERS * SECTIONS * 2)
  /** Media cuadrática de cada banda en el último bloque. */
  private readonly sums = new Float64Array(FILTERS)
  private readonly average = new Float64Array(BAND_COUNT)
  /** Segundos que le faltan a cada banda para volver a medir tras un corte. */
  private readonly settling = new Float64Array(BAND_COUNT)
  private seconds = MIN_BAND_SECONDS

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate
    const limit = 0.49 * sampleRate
    const below = (rate: number) => {
      let band = 0
      while (band < BAND_COUNT && bandHigh(band) <= PASSBAND * rate) band++
      return band - (band % 2)
    }
    this.starts = [0, below(sampleRate / FACTOR), below(sampleRate)]
    let usable = 0
    // A 44,1 kHz la banda de 20 kHz se recorta un poco por arriba.
    for (; usable < BAND_COUNT && bandCenter(usable) * 1.05 < limit; usable++) {
      const rate = sampleRate / (usable < this.starts[1] ? FACTOR ** 2 : usable < this.starts[2] ? FACTOR : 1)
      this.gains[usable] = design(
        bandLow(usable), Math.min(limit, bandHigh(usable)), bandCenter(usable), rate, this.coefficients, usable * SECTIONS * 2,
      )
    }
    this.usable = usable
  }

  setSmoothing(seconds: number): void {
    this.seconds = Math.max(MIN_BAND_SECONDS, seconds)
  }

  /** Tras un corte en el audio: cada banda conserva su nivel hasta que su filtro se asienta. */
  discardPending(): void {
    this.state.fill(0)
    for (const decimator of this.decimators) decimator.reset()
    for (let band = 0; band < BAND_COUNT; band++) {
      this.settling[band] = SETTLE_BANDWIDTHS / (bandHigh(band) - bandLow(band))
    }
  }

  resetPeaks(): void {
    this.tracker.reset(this.average)
    this.updatePeaks()
  }

  private updatePeaks(): void {
    for (let band = 0; band < this.usable; band++) this.peaks[band] = powerToDb(this.tracker.values[band])
  }

  /** El bloque debe medir un múltiplo de 16 muestras. */
  push(block: Float32Array): void {
    const { average, level, settling } = this
    const blockSeconds = block.length / this.sampleRate
    const keep = Math.exp(-blockSeconds / this.seconds)
    const { starts, usable } = this
    const quarter = this.decimators[0].process(block)
    const sixteenth = this.decimators[1].process(quarter)
    for (let band = 0; band < usable; band += 2) {
      this.filterPair(band < starts[1] ? sixteenth : band < starts[2] ? quarter : block, band)
    }
    for (let band = 0; band < this.usable; band++) {
      if (settling[band] > 0) {
        settling[band] -= blockSeconds
        continue
      }
      // El doble de la media cuadrática de un seno es su amplitud al cuadrado.
      average[band] = keep * average[band] + (1 - keep) * 2 * this.sums[band]
      level[band] = powerToDb(average[band])
    }
    this.hasData = true
    this.tracker.update(average, blockSeconds, this.peakFallDbPerSecond)
    this.updatePeaks()
  }

  /**
   * Es el bucle más repetido de la app: por eso las tres secciones van desplegadas,
   * con el estado en variables locales, y las bandas de dos en dos, que el procesador
   * calcula a la vez. Forma directa II traspuesta con numerador 1 − z⁻².
   */
  private filterPair(block: Float32Array, band: number): void {
    const { coefficients: c, state: z, gains, sums } = this
    const at = band * SECTIONS * 2
    const gainA = gains[band]
    const gainB = gains[band + 1]
    const a0 = c[at], a1 = c[at + 1], a2 = c[at + 2], a3 = c[at + 3], a4 = c[at + 4], a5 = c[at + 5]
    const b0 = c[at + 6], b1 = c[at + 7], b2 = c[at + 8], b3 = c[at + 9], b4 = c[at + 10], b5 = c[at + 11]
    let p0 = z[at], p1 = z[at + 1], p2 = z[at + 2], p3 = z[at + 3], p4 = z[at + 4], p5 = z[at + 5]
    let q0 = z[at + 6], q1 = z[at + 7], q2 = z[at + 8], q3 = z[at + 9], q4 = z[at + 10], q5 = z[at + 11]
    let sumA = 0
    let sumB = 0
    for (let i = 0; i < block.length; i++) {
      const x = block[i] * gainA
      const u = x + p0
      p0 = p1 - a0 * u
      p1 = -x - a1 * u
      const v = u + p2
      p2 = p3 - a2 * v
      p3 = -u - a3 * v
      const y = v + p4
      p4 = p5 - a4 * y
      p5 = -v - a5 * y
      sumA += y * y

      const X = block[i] * gainB
      const U = X + q0
      q0 = q1 - b0 * U
      q1 = -X - b1 * U
      const V = U + q2
      q2 = q3 - b2 * V
      q3 = -U - b3 * V
      const Y = V + q4
      q4 = q5 - b4 * Y
      q5 = -V - b5 * Y
      sumB += Y * Y
    }
    z[at] = p0
    z[at + 1] = p1
    z[at + 2] = p2
    z[at + 3] = p3
    z[at + 4] = p4
    z[at + 5] = p5
    z[at + 6] = q0
    z[at + 7] = q1
    z[at + 8] = q2
    z[at + 9] = q3
    z[at + 10] = q4
    z[at + 11] = q5
    // En silencio, los restos diminutos harían muy lento el cálculo.
    for (let s = at; s < at + SECTIONS * 4; s++) if (Math.abs(z[s]) < 1e-30) z[s] = 0
    sums[band] = sumA / block.length
    sums[band + 1] = sumB / block.length
  }
}
