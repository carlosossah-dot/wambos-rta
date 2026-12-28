// Corre en el hilo de audio: junta los bloques de 128 muestras en bloques de
// `blockSize` y los transfiere. Los búferes se reciclan: el hilo principal los
// devuelve, así que process() no reserva arreglos.
// Mensajes que recibe: un búfer devuelto, un número (el canal) o null (terminar).
class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const { blockSize, poolSize, channel } = options.processorOptions
    this.blockSize = blockSize
    this.pool = new Array(poolSize)
    for (let i = 0; i < poolSize; i++) this.pool[i] = new Float32Array(blockSize)
    this.free = poolSize
    this.current = null
    this.filled = 0
    this.running = true
    // 0 es la mezcla de los dos primeros canales; desde 1, un canal concreto.
    this.channel = channel
    this.channels = 0
    // Si el hilo principal se atrasa se pierden muestras; el siguiente bloque lo avisa.
    this.gap = false
    this.message = { samples: null, gap: false }
    this.transfer = [null]
    this.port.onmessage = (event) => {
      if (event.data === null) this.running = false
      else if (typeof event.data === 'number') {
        this.channel = event.data
        // Un bloque no mezcla dos canales: se empieza de nuevo y se avisa del corte.
        this.filled = 0
        this.gap = true
      } else if (this.free < this.pool.length) this.pool[this.free++] = event.data
    }
  }

  process(inputs) {
    const input = inputs[0]
    if (input.length === 0) return this.running
    if (input.length !== this.channels) {
      this.channels = input.length
      this.port.postMessage({ channels: input.length })
    }
    const single = this.channel > 0 && this.channel <= input.length
    const first = input[single ? this.channel - 1 : 0]
    const second = single || input.length === 1 ? first : input[1]
    for (let i = 0; i < first.length; i++) {
      if (this.current === null) {
        if (this.free === 0) {
          this.gap = true
          return this.running
        }
        this.current = this.pool[--this.free]
        this.filled = 0
      }
      this.current[this.filled++] = (first[i] + second[i]) / 2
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
