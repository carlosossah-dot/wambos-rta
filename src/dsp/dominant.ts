import { MAX_HZ, MIN_HZ } from './scale'

export interface Dominant {
  hz: number
  db: number
}

/** Caída del lóbulo principal de la ventana Hann a `offset` bins del centro. */
function hannLobeDb(offset: number): number {
  if (Math.abs(offset) < 1e-6) return 0
  const x = Math.PI * offset
  return 20 * Math.log10(Math.sin(x) / x / (1 - offset * offset))
}

/**
 * Busca el máximo local más alto del rango visible. Afina la frecuencia con una parábola
 * sobre los dB vecinos, y el nivel con la forma de la ventana: la parábola lo
 * sobrestimaría hasta 0,33 dB entre dos bins. Escribe en `out`; devuelve false si nada
 * supera `thresholdDb`.
 */
export function findDominant(
  db: Float32Array,
  sampleRate: number,
  fftSize: number,
  thresholdDb: number,
  out: Dominant,
  /** Ponderación por bin en dB: decide qué pico gana y se suma a su nivel. */
  weights?: Float32Array,
): boolean {
  const binHz = sampleRate / fftSize
  const first = Math.max(1, Math.ceil(MIN_HZ / binHz))
  const last = Math.min(db.length - 2, Math.floor(MAX_HZ / binHz))
  let best = -1
  let highest = thresholdDb
  for (let k = first; k <= last; k++) {
    // Solo máximos locales: la falda de un ruido por debajo de 20 Hz no es un tono.
    const value = weights ? db[k] + weights[k] : db[k]
    if (value > highest && db[k] >= db[k - 1] && db[k] >= db[k + 1]) {
      best = k
      highest = value
    }
  }
  if (best === -1) return false

  const left = db[best - 1]
  const mid = db[best]
  const right = db[best + 1]
  const curve = left - 2 * mid + right
  const offset = curve < 0 ? (0.5 * (left - right)) / curve : 0
  out.hz = (best + offset) * binHz
  out.db = mid - hannLobeDb(offset)
  if (weights) {
    // En graves la curva cambia casi 1 dB entre bins: se interpola en la frecuencia medida.
    const next = offset < 0 ? best - 1 : best + 1
    out.db += weights[best] + (weights[next] - weights[best]) * Math.abs(offset)
  }
  return true
}
