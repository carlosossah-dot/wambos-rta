// Corre en el hilo de audio: junta los bloques de 128 muestras en bloques de
// `blockSize` y los transfiere. Los búferes se reciclan: el hilo principal los
// devuelve, así que process() no reserva arreglos.
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const { blockSize, poolSize } = options.processorOptions
    this.blockSize = blockSize
    this.pool = new Array(poolSize)
    for (let i = 0; i < poolSize; i++) this.pool[i] = new Float32Array(blockSize)
    this.free = poolSize
    this.current = null
    this.filled = 0
    this.running = true
    // Si el hilo principal se atrasa se pierden muestras; el siguiente bloque lo avisa.
    this.gap = false
    this.message = { samples: null, gap: false }
    this.transfer = [null]
    this.port.onmessage = (event) => {
      if (event.data === null) this.running = false
      else if (this.free < this.pool.length) this.pool[this.free++] = event.data
    }
  }

  process(inputs) {
    const input = inputs[0][0]
    if (input === undefined) return this.running
    for (let i = 0; i < input.length; i++) {
      if (this.current === null) {
        if (this.free === 0) {
          this.gap = true
          return this.running
        }
        this.current = this.pool[--this.free]
        this.filled = 0
      }
      this.current[this.filled++] = input[i]
      if (this.filled === this.blockSize) {
        this.message.samples = this.current
        this.message.gap = this.gap
        this.transfer[0] = this.current.buffer
        this.port.postMessage(this.message, this.transfer)
        this.current = null
        this.gap = false
      }
    }
    return this.running
  }
}

registerProcessor('capture', CaptureProcessor)
