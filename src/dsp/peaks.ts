/** Tiempo que un pico se mantiene antes de empezar a caer. */
export const PEAK_HOLD_SECONDS = 1.5

/** Picos con espera y caída. Trabaja en potencia, para no calcular logaritmos. */
export class PeakTracker {
  readonly values: Float64Array
  private readonly age: Float32Array

  constructor(size: number) {
    this.values = new Float64Array(size)
    this.age = new Float32Array(size)
  }

  /** `fallDbPerSecond` 0 retiene los picos hasta reiniciarlos. */
  update(power: Float64Array, seconds: number, fallDbPerSecond: number): void {
    const { values, age } = this
    const fall = 10 ** ((-fallDbPerSecond * seconds) / 10)
    for (let k = 0; k < values.length; k++) {
      if (power[k] >= values[k]) {
        values[k] = power[k]
        age[k] = 0
      } else {
        age[k] += seconds
        if (age[k] > PEAK_HOLD_SECONDS) values[k] = Math.max(power[k], values[k] * fall)
      }
    }
  }

  reset(power: Float64Array): void {
    this.values.set(power)
    this.age.fill(0)
  }
}
