import { expect, it } from 'vitest'
import { wrapText } from './snapshot'

const measure = (text: string) => text.length

it('parte los textos por palabras y no pierde ninguna', () => {
  expect(wrapText('uno dos tres cuatro', 8, measure)).toEqual(['uno dos', 'tres', 'cuatro'])
  expect(wrapText('corto', 8, measure)).toEqual(['corto'])
  expect(wrapText('larguísimapalabra fin', 8, measure)).toEqual(['larguísimapalabra', 'fin'])
  expect(wrapText('', 8, measure)).toEqual([''])
})
