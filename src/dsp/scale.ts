import { powerToDb } from './analyzer'

/** Rango visible del analizador. */
export const MIN_HZ = 20
export const MAX_HZ = 20000
export const MIN_DB = -120
export const MAX_DB = 0

const LOG_SPAN = Math.log(MAX_HZ / MIN_HZ)

/** Frecuencia → posición de 0 a 1 en el eje logarítmico. */
export function hzToUnit(hz: number): number {
  return Math.log(hz / MIN_HZ) / LOG_SPAN
}

export function unitToHz(unit: number): number {
  return MIN_HZ * Math.exp(unit * LOG_SPAN)
}

/**
 * Reparte los bins entre las columnas de píxeles. Si caen varios bins en una
 * columna conserva el máximo; si no cae ninguno (graves), interpola en dB.
 */
export class ColumnMap {
  readonly columns: number
  readonly sampleRate: number
  readonly fftSize: number
  private readonly first: Uint32Array
  private readonly end: Uint32Array
  private readonly center: Float32Array

  constructor(columns: number, sampleRate: number, fftSize: number) {
    this.columns = columns
    this.sampleRate = sampleRate
    this.fftSize = fftSize
    this.first = new Uint32Array(columns)
    this.end = new Uint32Array(columns)
    this.center = new Float32Array(columns)
    const lastBin = fftSize / 2
    const toBin = fftSize / sampleRate
    for (let x = 0; x < columns; x++) {
      this.first[x] = Math.min(lastBin + 1, Math.ceil(unitToHz(x / columns) * toBin))
      this.end[x] = Math.min(lastBin + 1, Math.ceil(unitToHz((x + 1) / columns) * toBin))
      this.center[x] = unitToHz((x + 0.5) / columns) * toBin
    }
  }

  /** Potencia por bin → dB por columna. Las columnas por encima de Nyquist quedan en −Infinity. */
  reduce(power: Float64Array, out: Float32Array): void {
    const { first, end, center } = this
    const lastBin = this.fftSize / 2
    // Varias columnas seguidas suelen caer entre los mismos dos bins.
    let bin = -1
    let left = 0
    let right = 0
    for (let x = 0; x < this.columns; x++) {
      let highest = -1
      for (let k = first[x]; k < end[x]; k++) if (power[k] > highest) highest = power[k]
      if (highest >= 0) {
        out[x] = powerToDb(highest)
      } else if (center[x] <= lastBin) {
        const k = Math.min(lastBin - 1, Math.floor(center[x]))
        if (k !== bin) {
          bin = k
          left = powerToDb(power[k])
          right = powerToDb(power[k + 1])
        }
        out[x] = left + (right - left) * (center[x] - k)
      } else {
        out[x] = -Infinity
      }
    }
  }
}

/** Nivel en una frecuencia, interpolado entre bins; null por encima de Nyquist. */
export function levelAt(db: Float32Array, hz: number, sampleRate: number, fftSize: number): number | null {
  const bin = (hz * fftSize) / sampleRate
  if (bin > db.length - 1) return null
  const k = Math.min(db.length - 2, Math.floor(bin))
  return db[k] + (db[k + 1] - db[k]) * (bin - k)
}
