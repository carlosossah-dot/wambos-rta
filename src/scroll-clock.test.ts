import { expect, it } from 'vitest'
import { ScrollClock } from './scroll-clock'

const ROW = 1024 / 48000

/** Pantalla a 60 Hz y audio que llega con hasta 15 ms de retraso irregular. */
function play(clock: ScrollClock, from: number, to: number, count: (t: number) => number): number[] {
  const positions = []
  for (let f = Math.ceil(from * 60); f < to * 60; f++) {
    clock.advance((f * 1000) / 60, count(f / 60), ROW)
    positions.push(clock.position)
  }
  return positions
}
const jittered = (t: number) => Math.max(0, Math.floor((t - 0.0075 * (1 + Math.sin(t * 91))) / ROW))

it('avanza a ritmo constante aunque el audio llegue a saltos', () => {
  const positions = play(new ScrollClock(), 0, 10, jittered).slice(180)
  const steps = positions.slice(1).map((p, i) => p - positions[i])
  const expected = 1 / 60 / ROW
  for (const step of steps) expect(Math.abs(step - expected)).toBeLessThan(expected * 0.15)
  expect(jittered(10) - positions.at(-1)!).toBeLessThan(5)
})

it('no pasa de lo recibido ni retrocede si el audio se detiene', () => {
  const clock = new ScrollClock()
  play(clock, 0, 2, jittered)
  const stopped = play(clock, 2, 3, () => jittered(2))
  expect(Math.max(...stopped)).toBeLessThanOrEqual(jittered(2))
  expect(stopped).toEqual(stopped.toSorted((a, b) => a - b))
})

it('la pausa no lo adelanta y un corte largo salta al presente', () => {
  const clock = new ScrollClock()
  play(clock, 0, 2, jittered)
  const before = clock.position
  clock.hold()
  clock.advance(60000, jittered(2), ROW)
  expect(clock.position).toBe(before)
  clock.advance(60016, 5000, ROW)
  expect(clock.position).toBeGreaterThan(4990)
})
