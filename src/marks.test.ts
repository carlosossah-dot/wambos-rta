import { expect, it } from 'vitest'
import { parseMarks } from './marks'

it('recupera marcas válidas y suelta la fila de la captura anterior', () => {
  const mark = { id: 2, hz: 440, name: 'La', db: -20, band: true, weighting: 'A', when: '10:00:00', row: 99 }
  expect(parseMarks(JSON.stringify([mark]))).toEqual([{ ...mark, row: null }])
})

it.each([null, '', '{', '{}', '[null, 3, {"id":1}, {"id":1,"hz":"440"}, {"id":1,"hz":5}]'])('ignora datos dañados: %s', (json) => {
  expect(parseMarks(json)).toEqual([])
})
