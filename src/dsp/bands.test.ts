import { describe, expect, it } from 'vitest'
import { BAND_COUNT, BAND_NAMES, ThirdOctaveBands, bandAt, bandCenter, bandHigh, bandLow } from './bands'

function run(signal: (n: number) => number, seconds: number, sampleRate = 48000, smoothing = 0): ThirdOctaveBands {
  const bands = new ThirdOctaveBands(sampleRate)
  bands.setSmoothing(smoothing)
  const block = new Float32Array(1024)
  for (let at = 0; at < seconds * sampleRate; at += 1024) {
    for (let i = 0; i < 1024; i++) block[i] = signal(at + i)
    bands.push(block)
  }
  return bands
}
const sine = (hz: number, sampleRate = 48000) => (n: number) => Math.sin((2 * Math.PI * hz * n) / sampleRate)

describe('bandas de 1/3 de octava', () => {
  it('los centros exactos corresponden a los nombres y las bandas son contiguas', () => {
    for (let b = 0; b < BAND_COUNT; b++) {
      expect(Math.abs(bandCenter(b) / BAND_NAMES[b] - 1)).toBeLessThan(0.02)
      expect(bandAt(BAND_NAMES[b])).toBe(b)
      if (b > 0) expect(bandLow(b)).toBeCloseTo(bandHigh(b - 1), 6)
    }
  })

  it.each([44100, 48000, 96000])('a %i Hz, un seno de amplitud 1 da 0 dBFS en su banda', (rate) => {
    for (const b of [0, 3, 10, 17, 25, 30]) {
      const { level } = run(sine(bandCenter(b), rate), 3, rate)
      expect(Math.abs(level[b])).toBeLessThan(0.3)
      expect(level.indexOf(Math.max(...level))).toBe(b)
    }
  })

  it.each([2, 17, 26])('la banda %i cae 3 dB en sus bordes y unos 18 dB en la vecina', (b) => {
    expect(run(sine(bandLow(b)), 3, 48000, 0.5).level[b]).toBeCloseTo(-3, 0)
    expect(run(sine(bandHigh(b)), 3, 48000, 0.5).level[b]).toBeCloseTo(-3, 0)
    expect(run(sine(bandCenter(b)), 3).level[b - 1]).toBeLessThan(-17)
    expect(run(sine(bandCenter(b)), 3).level[b - 1]).toBeGreaterThan(-20)
  })

  it('el ruido blanco sube 1 dB por banda, con el nivel teórico', () => {
    let seed = 1
    const noise = () => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1
    const { level } = run(noise, 12, 48000, 3)
    for (let b = 12; b < BAND_COUNT; b++) {
      // Varianza 1/3; el doble, repartido entre 0 y Nyquist.
      const expected = 10 * Math.log10(((2 / 3) * (bandHigh(b) - bandLow(b))) / 24000)
      expect(Math.abs(level[b] - expected)).toBeLessThan(1)
    }
  })

  it('omite las bandas por encima de Nyquist', () => {
    const { level } = run(sine(1000, 16000), 1, 16000)
    expect(level[17]).toBeCloseTo(0, 0)
    expect(level[bandAt(8000)]).toBe(-Infinity)
  })

  it('un corte en el audio no crea picos falsos en otras bandas, y después vuelve a medir', () => {
    const bands = new ThirdOctaveBands(48000)
    const push = (seconds: number, from: number, amplitude: number) => {
      for (let at = 0; at < seconds * 48000; at += 1024) {
        bands.push(Float32Array.from({ length: 1024 }, (_, i) => amplitude * sine(100)(from + at + i)))
      }
    }
    push(6, 0, 0.5)
    bands.resetPeaks()
    const before = bands.peaks.slice()
    bands.discardPending()
    push(4, 12345, 0.5) // salta a otra fase
    for (let b = 0; b < BAND_COUNT; b++) {
      expect(bands.peaks[b]).toBeLessThan(Math.max(before[b] + 1, -80))
    }
    push(4, 0, 0.25)
    expect(bands.level[bandAt(100)]).toBeCloseTo(-12.04, 1)
  })

  it('retiene y reinicia picos, y el silencio queda en un valor finito', () => {
    const bands = run((n) => (n < 48000 ? sine(1000)(n) : 0), 4)
    expect(bands.peaks[17]).toBeCloseTo(0, 0)
    expect(Number.isFinite(bands.level[17])).toBe(true)
    bands.resetPeaks()
    expect(bands.peaks[17]).toBe(bands.level[17])
  })
})
