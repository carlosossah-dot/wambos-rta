/** Junta bloques de cualquier tamaño y entrega ventanas solapadas cada `hop` muestras. */
export class RingBuffer {
  readonly size: number
  readonly hop: number
  private readonly data: Float32Array
  private write = 0
  private untilNext: number

  constructor(size: number, hop: number) {
    if (hop < 1 || hop > size) throw new RangeError('El salto debe estar entre 1 y el tamaño')
    this.size = size
    this.hop = hop
    this.data = new Float32Array(size)
    this.untilNext = size
  }

  /**
   * Añade muestras. Cada vez que hay una ventana lista la copia en `window`,
   * de la muestra más antigua a la más nueva, y llama a `onWindow`.
   */
  push(block: Float32Array, window: Float32Array, onWindow: () => void): void {
    const { data, size } = this
    for (let at = 0; at < block.length; ) {
      const count = Math.min(block.length - at, this.untilNext, size - this.write)
      data.set(count === block.length ? block : block.subarray(at, at + count), this.write)
      at += count
      this.write = (this.write + count) % size
      this.untilNext -= count
      if (this.untilNext === 0) {
        this.untilNext = this.hop
        window.set(data.subarray(this.write))
        window.set(data.subarray(0, this.write), size - this.write)
        onWindow()
      }
    }
  }

  reset(): void {
    this.write = 0
    this.untilNext = this.size
  }
}
