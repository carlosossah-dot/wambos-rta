import { describe, expect, it } from 'vitest'
import { SpectrumAnalyzer, hann, powerToDb } from './analyzer'
import { FFT } from './fft'
import { RingBuffer } from './ring-buffer'

const N = 4096

function sine(bin: number, amplitude = 1, size = N, phase = 0): Float32Array {
  return Float32Array.from({ length: size }, (_, n) => amplitude * Math.sin((2 * Math.PI * bin * n) / size + phase))
}

function spectrum(samples: Float32Array): Float32Array {
  const analyzer = new SpectrumAnalyzer(samples.length)
  const out = new Float32Array(analyzer.binCount)
  analyzer.power(samples, out)
  out.forEach((power, k) => (out[k] = powerToDb(power)))
  return out
}

describe('FFT', () => {
  it('coincide con la DFT directa', () => {
    const size = 32
    const re = Float64Array.from({ length: size }, (_, i) => Math.sin(i * i) + 0.3)
    const im = Float64Array.from({ length: size }, (_, i) => Math.cos(3 * i))
    const outRe = re.slice()
    const outIm = im.slice()
    new FFT(size).transform(outRe, outIm)
    for (let k = 0; k < size; k++) {
      let sr = 0
      let si = 0
      for (let n = 0; n < size; n++) {
        const a = (-2 * Math.PI * k * n) / size
        sr += re[n] * Math.cos(a) - im[n] * Math.sin(a)
        si += re[n] * Math.sin(a) + im[n] * Math.cos(a)
      }
      expect(outRe[k]).toBeCloseTo(sr, 9)
      expect(outIm[k]).toBeCloseTo(si, 9)
    }
  })

  it('rechaza tamaños que no son potencia de 2', () => {
    expect(() => new FFT(1000)).toThrow(RangeError)
  })
})

describe('SpectrumAnalyzer', () => {
  it('la ventana Hann periódica suma N/2', () => {
    expect(hann(N).reduce((a, b) => a + b)).toBeCloseTo(N / 2, 6)
  })

  it.each([2, 85, 1000, 2046])('un seno de amplitud 1 en el bin %i da 0 dBFS ±0,1', (bin) => {
    const db = spectrum(sine(bin))
    expect(Math.abs(db[bin])).toBeLessThan(0.1)
    expect(db.indexOf(Math.max(...db))).toBe(bin)
  })

  it.each([4096, 8192, 16384])('mantiene la escala con FFT de %i', (size) => {
    expect(Math.abs(spectrum(sine(300, 1, size, 0.7))[300])).toBeLessThan(0.1)
  })

  it('reducir la amplitud a la mitad baja 6,02 dB', () => {
    expect(spectrum(sine(200, 0.5))[200]).toBeCloseTo(-6.02, 1)
  })

  it('entre dos bins pierde como máximo 1,42 dB', () => {
    const db = spectrum(sine(200.5))
    expect(Math.max(...db)).toBeGreaterThan(-1.45)
    expect(Math.max(...db)).toBeLessThan(-1.39)
  })

  it('lejos del tono la fuga queda por debajo de −100 dBFS', () => {
    expect(spectrum(sine(200.5))[1200]).toBeLessThan(-100)
  })

  it('escala bien la continua y Nyquist', () => {
    expect(spectrum(new Float32Array(N).fill(1))[0]).toBeCloseTo(0, 3)
    expect(spectrum(Float32Array.from({ length: N }, (_, n) => (n % 2 ? -1 : 1)))[N / 2]).toBeCloseTo(0, 3)
  })

  it('el silencio da un valor finito', () => {
    expect(spectrum(new Float32Array(N)).every((v) => v === -200)).toBe(true)
  })
})

describe('RingBuffer', () => {
  it.each([1, 3, 128, 1024, 5000])('entrega ventanas ordenadas con bloques de %i', (blockSize) => {
    const ring = new RingBuffer(N, 1024)
    const window = new Float32Array(N)
    const starts: number[] = []
    const total = N + 3 * 1024
    for (let at = 0; at < total; at += blockSize) {
      const length = Math.min(blockSize, total - at)
      ring.push(Float32Array.from({ length }, (_, i) => at + i), window, () => {
        starts.push(window[0])
        for (let i = 1; i < N; i++) if (window[i] !== window[0] + i) throw new Error('ventana desordenada')
      })
    }
    expect(starts).toEqual([0, 1024, 2048, 3072])
  })

  it('tras reiniciar espera una ventana completa', () => {
    const ring = new RingBuffer(8, 4)
    const window = new Float32Array(8)
    let count = 0
    ring.push(new Float32Array(12), window, () => count++)
    expect(count).toBe(2)
    ring.reset()
    ring.push(new Float32Array(7), window, () => count++)
    expect(count).toBe(2)
    ring.push(new Float32Array(1), window, () => count++)
    expect(count).toBe(3)
  })
})

describe('espectro de señales reales', () => {
  // Los tamaños alternan entre potencias pares e impares de 2, que siguen caminos distintos.
  it.each([4, 8, 16, 64, 128])('coincide con la transformada directa con %i muestras', (size) => {
    const samples = Float32Array.from({ length: size }, (_, n) => Math.sin(n * n) + 0.3)
    const window = hann(size)
    const power = new Float64Array(size / 2 + 1)
    new SpectrumAnalyzer(size).power(samples, power)
    for (let k = 0; k <= size / 2; k++) {
      let re = 0
      let im = 0
      for (let n = 0; n < size; n++) {
        re += samples[n] * window[n] * Math.cos((2 * Math.PI * k * n) / size)
        im -= samples[n] * window[n] * Math.sin((2 * Math.PI * k * n) / size)
      }
      const oneSided = k === 0 || k === size / 2 ? 2 / size : 4 / size
      expect(power[k]).toBeCloseTo((re * re + im * im) * oneSided ** 2, 10)
    }
  })
})
