import { expect, it } from 'vitest'
import { marksToCsv } from './export'

it('exporta marcas con formato español y nombres entrecomillados', () => {
  const base = { band: false, weighting: 'Z', when: null, row: null } as const
  const csv = marksToCsv([
    { ...base, id: 1, hz: 1000.04, name: 'Zumbido; "grave"', db: -12.34 },
    { ...base, id: 3, hz: 125.9, name: '', db: -40, band: true, weighting: 'A', when: '10:20:30' },
    { ...base, id: 4, hz: 50, name: '', db: null },
  ])
  expect(csv.startsWith('\ufeffNúmero;')).toBe(true)
  expect(csv.trimEnd().split('\r\n').slice(1)).toEqual([
    '1;"Zumbido; ""grave""";1000,0;-12,3;dBFS;Frecuencia;',
    '3;"";125,9;-40,0;dBFS(A);Banda de 1/3 de octava;10:20:30',
    '4;"";50,0;;;Frecuencia;',
  ])
})
