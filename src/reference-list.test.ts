import { describe, expect, it } from 'vitest'
import { BAND_COUNT } from './dsp/bands'
import { activeReference, parseReferences, referenceName, serializeReferences, type SavedReference } from './reference-list'

const make = (id: number, extra: Partial<SavedReference> = {}): SavedReference => ({
  id, slot: id - 1, name: '', visible: true, fftSize: 4096, time: id,
  curve: new Float32Array([-10 * id, -Infinity]), bands: new Float32Array(BAND_COUNT).fill(-id), ...extra,
})

describe('lista de referencias', () => {
  it('se guarda y se recupera entera', () => {
    const items = [make(1, { name: 'sin ecualizar' }), make(3, { visible: false })]
    expect(parseReferences(serializeReferences(items, 3), 2)).toEqual({ items, activeId: 3 })
  })

  it('conserva las buenas si alguna está dañada o repetida', () => {
    const data = JSON.parse(serializeReferences([make(1), make(2), make(3), make(4)], 1))
    data.items[1].curve = [1]
    data.items[2].slot = 0
    data.items[3].slot = 9
    expect(parseReferences(JSON.stringify(data), 2).items.map((i) => i.id)).toEqual([1])
  })

  it.each([null, '', '{', '3', '[]', '{"items":3}', '{"items":[null,4]}'])('ignora datos dañados: %s', (json) => {
    expect(parseReferences(json, 2)).toEqual({ items: [], activeId: null })
  })

  it('compara con la elegida si está visible y, si no, con la última visible', () => {
    const items = [make(1), make(2), make(3, { visible: false })]
    expect(activeReference(items, 1)?.id).toBe(1)
    expect(activeReference(items, 3)?.id).toBe(2)
    expect(activeReference([make(1, { visible: false })], 1)).toBeNull()
  })

  it('usa un nombre por defecto si está vacío', () => {
    expect(referenceName(make(2, { name: '  ' }))).toBe('Referencia 2')
  })
})
