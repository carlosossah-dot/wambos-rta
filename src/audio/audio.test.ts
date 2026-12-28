import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorCode } from './errors'

interface Processor {
  port: { onmessage: (event: { data: unknown }) => void }
  process(inputs: Float32Array[][]): boolean
}
let create: (options: unknown) => Processor
let sent: { samples: Float32Array; gap: boolean }[]
let channels: number[]

beforeEach(async () => {
  sent = []
  channels = []
  vi.stubGlobal('AudioWorkletProcessor', class {
    port = {
      postMessage: (message: { samples: Float32Array; gap: boolean } | { channels: number }) =>
        'channels' in message ? channels.push(message.channels) : sent.push({ ...message }),
    }
  })
  vi.stubGlobal('registerProcessor', (_: string, type: new (options: unknown) => Processor) => {
    create = (options) => new type(options)
  })
  vi.resetModules()
  // @ts-expect-error: es JavaScript del hilo de audio, sin tipos
  await import('./capture-processor.js')
})
afterEach(() => vi.unstubAllGlobals())

function feed(processor: Processor, from: number, to: number): void {
  for (let at = from; at < to; at += 128) {
    processor.process([[Float32Array.from({ length: 128 }, (_, i) => at + i)]])
  }
}

describe('CaptureProcessor', () => {
  it('junta bloques de 128 en orden', () => {
    const processor = create({ processorOptions: { blockSize: 1024, poolSize: 4, channel: 0 } })
    feed(processor, 0, 2048)
    expect(sent.map((m) => [m.samples[0], m.samples[1023], m.gap])).toEqual([[0, 1023, false], [1024, 2047, false]])
  })

  it('sin búferes libres descarta, y avisa del corte al recuperarlos', () => {
    const processor = create({ processorOptions: { blockSize: 128, poolSize: 2, channel: 0 } })
    feed(processor, 0, 128 * 4)
    expect(sent).toHaveLength(2)
    processor.port.onmessage({ data: sent[0].samples })
    feed(processor, 1000, 1128)
    expect(sent).toHaveLength(3)
    expect(sent[2].gap).toBe(true)
    expect(sent[2].samples[0]).toBe(1000)
  })

  it('mezcla los dos primeros canales, o toma solo el elegido', () => {
    const block = (value: number) => new Float32Array(128).fill(value)
    const stereo = [[block(0.5), block(0.25)]]
    const processor = create({ processorOptions: { blockSize: 128, poolSize: 8, channel: 0 } })
    processor.process(stereo)
    processor.process([[block(0.5), block(0.25), block(1)]])
    processor.port.onmessage({ data: 2 })
    processor.process(stereo)
    processor.process([[block(0.5)]]) // ese canal ya no existe
    expect(sent.map((m) => [m.samples[0], m.gap])).toEqual([[0.375, false], [0.375, false], [0.25, true], [0.5, false]])
    expect(channels).toEqual([2, 3, 2, 1])
  })

  it('al cambiar de canal no junta los dos en un bloque', () => {
    const stereo = [[new Float32Array(128).fill(1), new Float32Array(128).fill(2)]]
    const processor = create({ processorOptions: { blockSize: 256, poolSize: 2, channel: 1 } })
    processor.process(stereo)
    processor.port.onmessage({ data: 2 })
    processor.process(stereo)
    expect(sent).toHaveLength(0)
    processor.process(stereo)
    expect([...sent[0].samples].every((v) => v === 2)).toBe(true)
  })

  it('termina cuando se le pide y tolera una entrada desconectada', () => {
    const processor = create({ processorOptions: { blockSize: 128, poolSize: 2, channel: 0 } })
    expect(processor.process([[]])).toBe(true)
    processor.port.onmessage({ data: null })
    expect(processor.process([[]])).toBe(false)
  })
})

describe('errorCode', () => {
  it.each([
    ['NotAllowedError', 'denied'],
    ['NotFoundError', 'missing'],
    ['NotReadableError', 'busy'],
    ['OtroError', 'unknown'],
  ])('%s → %s', (name, code) => {
    expect(errorCode(new DOMException('', name))).toBe(code)
  })
})
