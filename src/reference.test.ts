import { describe, expect, it } from 'vitest'
import { BAND_COUNT } from './dsp/bands'
import { unitToHz } from './dsp/scale'
import { ReferenceRecorder, curveAt, packReference, resampleCurve, unpackReference } from './reference'

const bands = (db: number) => new Float32Array(BAND_COUNT).fill(db)

describe('referencia', () => {
  it('promedia en potencia, no en dB', () => {
    const recorder = new ReferenceRecorder(3)
    recorder.add(new Float32Array([-20, -10, -Infinity]), bands(-30))
    recorder.add(new Float32Array([-20, -200, -Infinity]), bands(-30))
    const { curve, bands: b } = recorder.finish(4096, 5)
    expect(curve[0]).toBeCloseTo(-20, 3)
    expect(curve[1]).toBeCloseTo(-13.01, 2)
    expect(curve[2]).toBe(-Infinity)
    expect(b[30]).toBeCloseTo(-30, 3)
  })

  it('se guarda y se recupera, también sin datos por encima de Nyquist', () => {
    const reference = { curve: new Float32Array([-20.5, -Infinity]), bands: bands(-3), fftSize: 8192, time: 99 }
    expect(unpackReference(JSON.parse(JSON.stringify(packReference(reference))), 2)).toEqual(reference)
  })

  it.each(['null', '3', '{"fftSize":4096,"time":1,"curve":[1],"bands":[]}', '{"fftSize":4096,"time":1,"curve":["a","b"],"bands":[]}'])(
    'ignora datos dañados: %s',
    (json) => expect(unpackReference(JSON.parse(json), 2)).toBeNull(),
  )

  it('al encoger la curva conserva los picos y al ampliarla interpola', () => {
    for (const width of [343, 1029, 1190]) {
      const curve = new Float32Array(1200).fill(-90)
      curve[677] = -10
      const line = resampleCurve(curve, width)
      expect(line.length).toBe(width)
      expect(line.indexOf(-10)).toBe(Math.floor((677 / 1200) * width))
    }
    const wide = resampleCurve(new Float32Array([-10, -20]), 4)
    expect(wide[1]).toBeCloseTo(-12.5, 3)
    expect(wide[2]).toBeCloseTo(-17.5, 3)
  })

  it('interpola entre columnas y no se sale de los extremos', () => {
    const curve = new Float32Array([-10, -20, -Infinity])
    expect(curveAt(curve, unitToHz(1 / 3))).toBeCloseTo(-15, 3)
    expect(curveAt(curve, 20)).toBe(-10)
    expect(curveAt(curve, unitToHz(0.6))).toBeCloseTo(-20, 3)
    expect(curveAt(curve, 20000)).toBe(-Infinity)
  })
})
