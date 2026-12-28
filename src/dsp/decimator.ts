/** Se queda con una de cada cuatro muestras. */
export const FACTOR = 4
/** Hasta esta fracción de la frecuencia de muestreo, la señal sale intacta. */
export const PASSBAND = 0.047

/** Longitud y forma (ventana de Kaiser) para que lo que se pliega quede 100 dB por debajo. */
const TAPS = 44
const BETA = 10.06

function bessel(x: number): number {
  let sum = 1
  for (let k = 1, term = 1; k < 40; k++) sum += term *= (x / (2 * k)) ** 2
  return sum
}

/** Paso bajo FIR con corte en 1/8 de la frecuencia de muestreo y ganancia 1. */
const filter = Float64Array.from({ length: TAPS }, (_, n) => {
  const t = n - (TAPS - 1) / 2
  const window = bessel(BETA * Math.sqrt(1 - ((2 * t) / (TAPS - 1)) ** 2))
  return (Math.sin((Math.PI * t) / 4) / t) * window
})
const total = filter.reduce((sum, value) => sum + value)
for (let n = 0; n < TAPS; n++) filter[n] /= total

/** Baja a la cuarta parte la frecuencia de muestreo. Los bloques deben medir un múltiplo de 4. */
export class Decimator {
  /** Final del bloque anterior seguido del actual. */
  private data = new Float64Array(TAPS)
  private out = new Float32Array(0)

  reset(): void {
    this.data.fill(0)
  }

  process(block: Float32Array): Float32Array {
    if (this.out.length !== block.length / FACTOR) {
      const old = this.data
      this.out = new Float32Array(block.length / FACTOR)
      this.data = new Float64Array(TAPS + block.length)
      this.data.set(old.subarray(old.length - TAPS), block.length)
    }
    const { data, out } = this
    data.copyWithin(0, block.length)
    data.set(block, TAPS)
    for (let i = 0, end = TAPS + FACTOR - 1; i < out.length; i++, end += FACTOR) {
      let sum = 0
      // El filtro es simétrico: cada coeficiente vale para dos muestras.
      for (let n = 0; n < TAPS / 2; n++) sum += filter[n] * (data[end - n] + data[end - TAPS + 1 + n])
      out[i] = sum
    }
    return out
  }
}
