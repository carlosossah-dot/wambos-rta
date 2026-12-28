/**
 * FFT compleja en el sitio, con tablas precalculadas. Une las pasadas de dos en
 * dos (radix-4): menos multiplicaciones y menos recorridos por la memoria.
 */
export class FFT {
  readonly size: number
  /** El número de pasadas es impar: sobra una, que no se une a otra. */
  private readonly odd: boolean
  /** Parejas de posiciones que se intercambian al ordenar la entrada. */
  private readonly swaps: Uint32Array
  /** Por pasada y posición k: coseno y seno de los giros k, 2k y 3k. */
  private readonly twiddles: Float64Array[] = []

  constructor(size: number) {
    const bits = Math.log2(size)
    if (size < 2 || !Number.isInteger(bits)) {
      throw new RangeError(`El tamaño de la FFT debe ser potencia de 2: ${size}`)
    }
    this.size = size
    this.odd = bits % 2 === 1
    const swaps: number[] = []
    const rev = new Uint32Array(size)
    for (let i = 1; i < size; i++) {
      rev[i] = (rev[i >> 1] >> 1) | ((i & 1) << (bits - 1))
      if (rev[i] > i) swaps.push(i, rev[i])
    }
    this.swaps = Uint32Array.from(swaps)
    for (let quarter = this.odd ? 2 : 4; quarter < size; quarter *= 4) {
      this.twiddles.push(
        Float64Array.from({ length: 6 * quarter }, (_, i) => {
          const angle = (Math.PI * Math.floor(i / 6) * (1 + ((i % 6) >> 1))) / (2 * quarter)
          return i % 2 ? Math.sin(angle) : Math.cos(angle)
        }),
      )
    }
  }

  transform(re: Float64Array, im: Float64Array): void {
    const { size, swaps } = this
    if (re.length !== size || im.length !== size) {
      throw new RangeError('Los arreglos deben medir lo mismo que la FFT')
    }
    for (let i = 0; i < swaps.length; i += 2) {
      const a = swaps[i]
      const b = swaps[i + 1]
      const r = re[a]
      re[a] = re[b]
      re[b] = r
      const m = im[a]
      im[a] = im[b]
      im[b] = m
    }
    let quarter: number
    // La primera pasada no lleva giros: va aparte, sin multiplicar.
    if (this.odd) {
      for (let a = 0; a < size; a += 2) {
        const r = re[a + 1]
        const m = im[a + 1]
        re[a + 1] = re[a] - r
        im[a + 1] = im[a] - m
        re[a] += r
        im[a] += m
      }
      quarter = 2
    } else {
      for (let a = 0; a < size; a += 4) {
        const evenR = re[a] + re[a + 1]
        const evenI = im[a] + im[a + 1]
        const oddR = re[a] - re[a + 1]
        const oddI = im[a] - im[a + 1]
        const sumR = re[a + 2] + re[a + 3]
        const sumI = im[a + 2] + im[a + 3]
        const diffR = re[a + 2] - re[a + 3]
        const diffI = im[a + 2] - im[a + 3]
        re[a] = evenR + sumR
        im[a] = evenI + sumI
        re[a + 1] = oddR + diffI
        im[a + 1] = oddI - diffR
        re[a + 2] = evenR - sumR
        im[a + 2] = evenI - sumI
        re[a + 3] = oddR - diffI
        im[a + 3] = oddI + diffR
      }
      quarter = 4
    }
    for (const table of this.twiddles) {
      for (let k = 0, t = 0; k < quarter; k++, t += 6) {
        const c1 = table[t]
        const s1 = table[t + 1]
        const c2 = table[t + 2]
        const s2 = table[t + 3]
        const c3 = table[t + 4]
        const s3 = table[t + 5]
        for (let a = k; a < size; a += 4 * quarter) {
          const b = a + quarter
          const c = b + quarter
          const d = c + quarter
          const br = re[b] * c2 + im[b] * s2
          const bi = im[b] * c2 - re[b] * s2
          const cr = re[c] * c1 + im[c] * s1
          const ci = im[c] * c1 - re[c] * s1
          const dr = re[d] * c3 + im[d] * s3
          const di = im[d] * c3 - re[d] * s3
          const evenR = re[a] + br
          const evenI = im[a] + bi
          const oddR = re[a] - br
          const oddI = im[a] - bi
          const sumR = cr + dr
          const sumI = ci + di
          const diffR = cr - dr
          const diffI = ci - di
          re[a] = evenR + sumR
          im[a] = evenI + sumI
          re[b] = oddR + diffI
          im[b] = oddI - diffR
          re[c] = evenR - sumR
          im[c] = evenI - sumI
          re[d] = oddR - diffI
          im[d] = oddI + diffR
        }
      }
      quarter *= 4
    }
  }
}
