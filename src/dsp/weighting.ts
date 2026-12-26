export type Weighting = 'A' | 'C' | 'Z'

export const isWeighting = (value: unknown): value is Weighting => value === 'A' || value === 'C' || value === 'Z'

const F1 = 20.598997 ** 2
const F2 = 107.65265 ** 2
const F3 = 737.86223 ** 2
const F4 = 12194.217 ** 2

function gain(weighting: 'A' | 'C', hz: number): number {
  const f = hz * hz
  const c = (F4 * f) / ((f + F1) * (f + F4))
  return weighting === 'C' ? c : (c * f) / Math.sqrt((f + F2) * (f + F3))
}

/** Corrección en dB de las curvas de IEC 61672: 0 dB a 1 kHz. Z no corrige nada. */
export function weightingDb(weighting: Weighting, hz: number): number {
  if (weighting === 'Z') return 0
  // Suelo finito para la continua, que A y C anulan.
  return Math.max(-200, 20 * Math.log10(gain(weighting, hz) / gain(weighting, 1000)))
}

/** Corrección para cada bin de la FFT. */
export function binWeights(weighting: Weighting, sampleRate: number, fftSize: number): Float32Array {
  return Float32Array.from({ length: fftSize / 2 + 1 }, (_, k) => weightingDb(weighting, (k * sampleRate) / fftSize))
}
