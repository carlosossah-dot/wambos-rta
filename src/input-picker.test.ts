import { describe, expect, it } from 'vitest'
import { parseInput } from './input-picker'

describe('parseInput', () => {
  it('recupera la entrada guardada', () => {
    const saved = { id: 'abc', label: 'Interfaz USB', channel: 2 }
    expect(parseInput(JSON.stringify(saved))).toEqual(saved)
  })

  it.each([null, '', '{', 'null', '[]', '{"id":3,"label":"x"}'])('con %j usa el predeterminado', (text) => {
    expect(parseInput(text)).toEqual({ id: '', label: '', channel: 0 })
  })

  it.each([-1, 1.5, '2', null])('un canal %j no válido pasa a la mezcla', (channel) => {
    expect(parseInput(JSON.stringify({ id: 'a', label: 'b', channel })).channel).toBe(0)
  })
})
