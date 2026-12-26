import { describe, expect, it } from 'vitest'
import { SpectrogramHistory } from './history'
import { levelAt } from './scale'

const row = (...db: number[]) => new Float32Array(db)

describe('SpectrogramHistory', () => {
  it('guarda niveles con resolución de 0,5 dB y limita los extremos', () => {
    const h = new SpectrogramHistory(4, 1, 0.02)
    h.push(row(-60.2, 3, -200, -Infinity))
    expect([0, 1, 2, 3].map((x) => h.levelDb(0, x))).toEqual([-60, 0, -127.5, -127.5])
  })

  it('conserva las filas recientes con su número y descarta las viejas', () => {
    const h = new SpectrogramHistory(1, 1, 0.02)
    for (let i = 0; i < 500; i++) h.push(row(-(i % 100)), i * 7)
    expect(h.count).toBe(500)
    for (let i = 500 - h.capacity; i < 500; i++) expect(h.levelDb(i, 0)).toBeCloseTo(-(i % 100))
    expect(h.levelDb(500 - h.capacity - 1, 0)).toBeNull()
    expect(h.levelDb(500, 0)).toBeNull()
    expect([h.timeOf(490), h.timeOf(500)]).toEqual([3430, null])
  })

  it('con saltos cortos agrupa espectros y conserva el máximo', () => {
    const h = new SpectrogramHistory(1, 1, 0.005)
    expect(h.rowSeconds).toBeCloseTo(0.02)
    for (const db of [-50, -10, -70, -60, -90, -80, -90, -90]) h.push(row(db))
    expect(h.count).toBe(2)
    expect(h.levelDb(0, 0)).toBe(-10)
    expect(h.levelDb(1, 0)).toBe(-80)
  })

  it('levelRange mide el rango reciente sin contar el silencio', () => {
    const h = new SpectrogramHistory(100, 1, 0.02)
    expect(h.levelRange(50, 0.5, 0.99)).toBeNull()
    h.push(new Float32Array(100).fill(-5))
    h.push(Float32Array.from({ length: 100 }, (_, i) => (i < 50 ? -200 : i < 90 ? -80 : -30)))
    expect(h.levelRange(1, 0.5, 0.99)).toEqual([-80, -30])
    h.push(new Float32Array(100).fill(-200))
    expect(h.levelRange(1, 0.5, 0.99)).toBeNull()
  })

  it('maxRows combina filas', () => {
    const h = new SpectrogramHistory(2, 1, 0.02)
    h.push(row(-10, -50))
    h.push(row(-20, -40))
    const out = new Uint8Array(2)
    h.maxRows(0, 5, out)
    expect([...out]).toEqual([235, 175])
  })
})

it('levelAt interpola entre bins y respeta Nyquist', () => {
  const db = row(-100, -80, -60, -40, -20)
  expect(levelAt(db, 1500, 8000, 8)).toBe(-70)
  expect(levelAt(db, 4000, 8000, 8)).toBe(-20)
  expect(levelAt(db, 4001, 8000, 8)).toBeNull()
})
