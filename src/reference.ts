import { BAND_COUNT } from './dsp/bands'
import { hzToUnit, unitToHz } from './dsp/scale'

/** Medida guardada para comparar. Los niveles van sin ponderar, en dBFS. */
export interface Reference {
  /** Curva en columnas de frecuencia logarítmica, como las del espectrograma. */
  curve: Float32Array
  bands: Float32Array
  fftSize: number
  /** Instante de la medida, en milisegundos. */
  time: number
}

/** Promedia en potencia lo mismo que se dibuja, para que ambas curvas sean comparables. */
export class ReferenceRecorder {
  private readonly curve: Float64Array
  private readonly bands = new Float64Array(BAND_COUNT)
  private count = 0

  constructor(columns: number) {
    this.curve = new Float64Array(columns)
  }

  add(curve: Float32Array, bands: Float32Array): void {
    for (let x = 0; x < this.curve.length; x++) this.curve[x] += 10 ** (curve[x] / 10)
    for (let b = 0; b < BAND_COUNT; b++) this.bands[b] += 10 ** (bands[b] / 10)
    this.count++
  }

  finish(fftSize: number, time: number): Reference {
    const toDb = (sum: number) => 10 * Math.log10(sum / this.count)
    return { curve: Float32Array.from(this.curve, toDb), bands: Float32Array.from(this.bands, toDb), fftSize, time }
  }
}

/** Nivel de la curva en una frecuencia, interpolado entre columnas. */
export function curveAt(curve: Float32Array, hz: number): number {
  const at = Math.min(curve.length - 1, Math.max(0, hzToUnit(hz) * curve.length - 0.5))
  const i = Math.min(curve.length - 2, Math.floor(at))
  const next = curve[i + 1]
  // Junto a Nyquist no se puede interpolar: vale la columna más cercana.
  if (next === -Infinity) return at - i < 0.5 ? curve[i] : next
  return curve[i] + (next - curve[i]) * (at - i)
}

/** Adapta la curva al ancho de la gráfica. Si se encoge conserva los picos, como el espectro. */
export function resampleCurve(curve: Float32Array, width: number): Float32Array {
  return Float32Array.from({ length: width }, (_, x) => {
    if (width >= curve.length) return curveAt(curve, unitToHz((x + 0.5) / width))
    let value = -Infinity
    const end = Math.ceil(((x + 1) / width) * curve.length - 1e-9)
    for (let i = Math.floor((x / width) * curve.length + 1e-9); i < end; i++) value = Math.max(value, curve[i])
    return value
  })
}

/** Versión apta para JSON, que no admite −Infinity (sin datos por encima de Nyquist): se guarda null. */
export function packReference(reference: Reference): Record<keyof Reference, unknown> {
  const pack = (values: Float32Array) => Array.from(values, (v) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null))
  return { ...reference, curve: pack(reference.curve), bands: pack(reference.bands) }
}

/** Devuelve null si los datos no tienen la forma esperada. */
export function unpackReference(data: unknown, columns: number): Reference | null {
  if (typeof data !== 'object' || data === null) return null
  const { curve, bands, fftSize, time } = data as Record<string, unknown>
  if (typeof fftSize !== 'number' || typeof time !== 'number') return null
  const unpack = (values: unknown, length: number) =>
    Array.isArray(values) && values.length === length && values.every((v) => v === null || typeof v === 'number')
      ? Float32Array.from(values, (v) => v ?? -Infinity)
      : null
  const levels = unpack(curve, columns)
  const bandLevels = unpack(bands, BAND_COUNT)
  return levels && bandLevels ? { curve: levels, bands: bandLevels, fftSize, time } : null
}
