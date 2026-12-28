import { describe, expect, it } from 'vitest'
import { findDominant } from './dominant'
import { SpectrogramHistory } from './history'
import { SpectrumPipeline } from './pipeline'
import { binWeights, weightingDb } from './weighting'

const SR = 48000
function analyze(signal: (n: number) => number, length = 4096): SpectrumPipeline {
  const p = new SpectrumPipeline({ fftSize: 4096, hop: 1024, sampleRate: SR, smoothingSeconds: 0, peakFallDbPerSecond: 0 })
  p.push(Float32Array.from({ length }, (_, n) => signal(n)))
  return p
}
const sine = (hz: number, amplitude = 1) => (n: number) => amplitude * Math.sin((2 * Math.PI * hz * n) / SR)

describe('ponderaciones', () => {
  // Valores de la tabla de IEC 61672-1 en las frecuencias exactas de base 10.
  it.each([
    [-17, -50.5, -6.2], [-15, -39.4, -3.0], [-10, -19.1, -0.3], [-7, -10.9, 0],
    [0, 0, 0], [4, 1.3, -0.3], [9, -1.1, -3.0], [13, -9.3, -11.2],
  ])('tercio %i: A = %d dB y C = %d dB', (n, a, c) => {
    const hz = 1000 * 10 ** (n / 10)
    expect(Math.abs(weightingDb('A', hz) - a)).toBeLessThan(0.1)
    expect(Math.abs(weightingDb('C', hz) - c)).toBeLessThan(0.1)
    expect(weightingDb('Z', hz)).toBe(0)
  })

  it('el nivel total de un seno sigue la curva', () => {
    for (const hz of [100, 1000, 1005.3, 8000]) {
      const p = analyze(sine(hz))
      for (const w of ['A', 'C', 'Z'] as const) {
        expect(Math.abs(p.totalDb(binWeights(w, SR, 4096)) - weightingDb(w, hz))).toBeLessThan(0.1)
      }
    }
  })

  it('el nivel total suma tonos y no cuenta la continua', () => {
    const p = analyze((n) => 0.5 + sine(1000, 0.5)(n) + sine(3000, 0.5)(n))
    expect(p.totalDb(binWeights('Z', SR, 4096))).toBeCloseTo(-3.01, 1)
  })

  it.each(['A', 'C', 'Z'] as const)('con ponderación %s, un retumbo de 12 Hz no hace depender el total del tamaño de FFT', (w) => {
    const totals = [4096, 8192, 16384].map((fftSize) => {
      const p = new SpectrumPipeline({ fftSize, hop: 1024, sampleRate: SR, smoothingSeconds: 0.1, peakFallDbPerSecond: 0 })
      p.push(Float32Array.from({ length: 3 * SR }, (_, n) => sine(12, 0.5)(n) + sine(1000, 0.05)(n)))
      return p.totalDb(binWeights(w, SR, fftSize))
    })
    expect(Math.max(...totals) - Math.min(...totals)).toBeLessThan(0.3)
    expect(Math.abs(totals[0] + 26.02)).toBeLessThan(1.5) // manda el tono de 1 kHz
  })

  it('la frecuencia dominante es la más alta una vez ponderada', () => {
    const p = analyze((n) => sine(60, 0.5)(n) + sine(2000, 0.1)(n))
    const out = { hz: 0, db: 0 }
    findDominant(p.level, SR, 4096, -100, out, binWeights('Z', SR, 4096))
    expect(Math.abs(out.hz - 60)).toBeLessThan(1)
    findDominant(p.level, SR, 4096, -100, out, binWeights('A', SR, 4096))
    expect(Math.abs(out.hz - 2000)).toBeLessThan(1)
    expect(Math.abs(out.db - (-20 + weightingDb('A', 2000)))).toBeLessThan(0.1)
  })

  it.each([63, 99.6, 100, 111, 250])('el nivel dominante a %d Hz usa la corrección de esa frecuencia, no la del bin', (hz) => {
    const out = { hz: 0, db: 0 }
    findDominant(analyze(sine(hz)).level, SR, 4096, -100, out, binWeights('A', SR, 4096))
    expect(Math.abs(out.db - weightingDb('A', hz))).toBeLessThan(0.2)
  })

  it('el rango del espectrograma tiene en cuenta la corrección', () => {
    const h = new SpectrogramHistory(2, 1, 0.02)
    h.push(new Float32Array([-20, -20]))
    expect(h.levelRange(1, 0.5, 1, new Int16Array([-60, 0]))).toEqual([-50, -20])
  })
})
