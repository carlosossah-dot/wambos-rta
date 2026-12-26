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
    for (let i = 0; i < block.length; i++) {
      data[this.write] = block[i]
      this.write = this.write + 1 === size ? 0 : this.write + 1
      if (--this.untilNext === 0) {
        this.untilNext = this.hop
        const tail = size - this.write
        for (let j = 0; j < tail; j++) window[j] = data[this.write + j]
        for (let j = 0; j < this.write; j++) window[tail + j] = data[j]
        onWindow()
      }
    }
  }

  reset(): void {
    this.write = 0
    this.untilNext = this.size
  }
}
