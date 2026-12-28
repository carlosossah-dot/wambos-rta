/** Factores Q de las tres secciones de un Butterworth de orden 6. */
const QS = [0.5176380902, 0.7071067812, 1.9318516526]

/** Paso alto Butterworth de orden 6: cae 3 dB en `hz` y 36 dB por octava por debajo. */
export class HighPass {
  /** Por sección: b0, a1, a2. El numerador es b0·(1 − 2z⁻¹ + z⁻²). */
  private readonly coefficients = new Float64Array(QS.length * 3)
  private readonly state = new Float64Array(QS.length * 2)
  private fresh = true

  constructor(hz: number, sampleRate: number) {
    const w = (2 * Math.PI * hz) / sampleRate
    QS.forEach((q, s) => {
      const alpha = Math.sin(w) / (2 * q)
      this.coefficients[3 * s] = (1 + Math.cos(w)) / 2 / (1 + alpha)
      this.coefficients[3 * s + 1] = (-2 * Math.cos(w)) / (1 + alpha)
      this.coefficients[3 * s + 2] = (1 - alpha) / (1 + alpha)
    })
  }

  /** Olvida lo anterior: la siguiente muestra empieza una señal nueva. */
  reset(): void {
    this.fresh = true
  }

  process(input: Float32Array, out: Float32Array): void {
    if (input.length === 0) return
    const { coefficients: c, state: z } = this
    if (this.fresh) {
      this.fresh = false
      // Como si la primera muestra llevara ahí desde siempre: la continua no da un golpe al empezar.
      z.fill(0)
      z[0] = -c[0] * input[0]
      z[1] = c[0] * input[0]
    }
    out.set(input)
    for (let s = 0; s < QS.length; s++) {
      const b = c[3 * s]
      const a1 = c[3 * s + 1]
      const a2 = c[3 * s + 2]
      let z1 = z[2 * s]
      let z2 = z[2 * s + 1]
      for (let i = 0; i < input.length; i++) {
        const x = b * out[i]
        const y = x + z1
        z1 = z2 - 2 * x - a1 * y
        z2 = x - a2 * y
        out[i] = y
      }
      // En silencio, los restos diminutos harían muy lento el cálculo.
      z[2 * s] = Math.abs(z1) < 1e-30 ? 0 : z1
      z[2 * s + 1] = Math.abs(z2) < 1e-30 ? 0 : z2
    }
  }
}
