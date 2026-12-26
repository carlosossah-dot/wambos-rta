import { describe, expect, it } from 'vitest'
import { powerToDb } from './analyzer'
import { findDominant } from './dominant'
import { SpectrumPipeline, type PipelineOptions } from './pipeline'
import { ColumnMap, hzToUnit, unitToHz } from './scale'

const SR = 48000
const HOP = 1024
const HOP_SECONDS = HOP / SR

function pipeline(options: Partial<PipelineOptions> = {}): SpectrumPipeline {
  return new SpectrumPipeline({
    fftSize: 4096, hop: HOP, sampleRate: SR, smoothingSeconds: 0, peakFallDbPerSecond: 0, ...options,
  })
}

function tone(hz: number, length: number, amplitude = 1): Float32Array {
  return Float32Array.from({ length }, (_, n) => amplitude * Math.sin((2 * Math.PI * hz * n) / SR))
}

describe('SpectrumPipeline', () => {
  it('el suavizado decae según su constante de tiempo', () => {
    const p = pipeline({ smoothingSeconds: 0.2 })
    const bin = 100
    p.push(tone((bin * SR) / 4096, 4096))
    expect(p.level[bin]).toBeCloseTo(0, 1)
    p.push(new Float32Array(4096)) // vacía la ventana
    const before = p.level[bin]
    const hops = 20
    p.push(new Float32Array(hops * HOP))
    // La potencia cae e^(−t/τ): 4,343 dB por constante de tiempo.
    expect(before - p.level[bin]).toBeCloseTo((4.343 * hops * HOP_SECONDS) / 0.2, 1)
  })

  it('retiene los picos hasta reiniciarlos', () => {
    const p = pipeline()
    p.push(tone(1171.875, 4096))
    p.push(new Float32Array(SR * 5))
    expect(powerToDb(p.peakPower[100])).toBeCloseTo(0, 1)
    p.resetPeaks()
    expect(p.peakPower[100]).toBe(p.average[100])
  })

  it('con caída, espera 1,5 s y luego baja a la velocidad pedida', () => {
    const p = pipeline({ peakFallDbPerSecond: 12 })
    p.push(tone(1171.875, 4096))
    p.push(new Float32Array(Math.round(1.4 / HOP_SECONDS) * HOP))
    expect(powerToDb(p.peakPower[100])).toBeCloseTo(0, 1)
    p.push(new Float32Array(Math.round(2.1 / HOP_SECONDS) * HOP))
    expect(powerToDb(p.peakPower[100])).toBeGreaterThan(-25)
    expect(powerToDb(p.peakPower[100])).toBeLessThan(-23)
  })

  it('tras un corte no mezcla muestras viejas y nuevas', () => {
    const p = pipeline()
    p.push(tone(1000, 4000))
    p.discardPending()
    p.push(new Float32Array(4095))
    expect(p.hasData).toBe(false)
    p.push(new Float32Array(1))
    expect(p.level[85]).toBe(-200)
  })
})

describe('findDominant', () => {
  it.each([50, 100, 440, 1000, 1005.3, 9870, 85.5 * 11.71875, 85.25 * 11.71875, 19500])('mide %d Hz con error menor de 0,3 Hz y 0,1 dB', (hz) => {
    const p = pipeline()
    p.push(tone(hz, 4096, 0.5))
    const out = { hz: 0, db: 0 }
    expect(findDominant(p.level, SR, 4096, -100, out)).toBe(true)
    expect(Math.abs(out.hz - hz)).toBeLessThan(0.3)
    expect(Math.abs(out.db + 6.02)).toBeLessThan(0.1)
  })

  it('ignora la falda de un ruido subsónico más fuerte que el tono', () => {
    const db = Float32Array.from({ length: 2049 }, (_, k) => -10 - 2 * k)
    db[34] = -40
    const out = { hz: 0, db: 0 }
    expect(findDominant(db, SR, 4096, -100, out)).toBe(true)
    expect(Math.abs(out.hz - (34 * SR) / 4096)).toBeLessThan(SR / 4096)
  })

  it('no inventa una frecuencia en silencio', () => {
    expect(findDominant(new Float32Array(2049).fill(-200), SR, 4096, -100, { hz: 0, db: 0 })).toBe(false)
  })
})

describe('escala y columnas', () => {
  it('el eje es logarítmico e invertible', () => {
    expect(hzToUnit(20)).toBe(0)
    expect(hzToUnit(20000)).toBeCloseTo(1)
    expect(hzToUnit(200)).toBeCloseTo(1 / 3)
    expect(unitToHz(hzToUnit(1234))).toBeCloseTo(1234)
  })

  it.each([[200, 4096], [1500, 4096], [4000, 16384]])('%i columnas con FFT de %i conservan cualquier pico', (columns, fftSize) => {
    const map = new ColumnMap(columns, SR, fftSize)
    const out = new Float32Array(columns)
    const power = new Float64Array(fftSize / 2 + 1)
    const binHz = SR / fftSize
    for (let bin = Math.ceil(20 / binHz); bin * binHz < 20000; bin += 7) {
      power.fill(1e-10)
      power[bin] = 0.1
      map.reduce(power, out)
      const x = out.indexOf(-10)
      expect(x).toBe(Math.floor(hzToUnit(bin * binHz) * columns))
    }
  })

  it('deja vacío lo que supera Nyquist', () => {
    const map = new ColumnMap(600, 16000, 4096)
    const out = new Float32Array(600)
    map.reduce(new Float64Array(2049).fill(1e-5), out)
    expect(out[Math.floor(hzToUnit(7900) * 600)]).toBe(-50)
    expect(out[599]).toBe(-Infinity)
  })
})
