/** Tiempo que un pico se mantiene antes de empezar a caer. */
export const PEAK_HOLD_SECONDS = 1.5

/** Picos en dBFS con espera y caída. */
export class PeakTracker {
  readonly values: Float32Array
  private readonly age: Float32Array

  constructor(size: number) {
    this.values = new Float32Array(size).fill(-Infinity)
    this.age = new Float32Array(size)
  }

  /** `fallDbPerSecond` 0 retiene los picos hasta reiniciarlos. */
  update(level: Float32Array, seconds: number, fallDbPerSecond: number): void {
    const { values, age } = this
    for (let k = 0; k < values.length; k++) {
      if (level[k] >= values[k]) {
        values[k] = level[k]
        age[k] = 0
      } else {
        age[k] += seconds
        if (age[k] > PEAK_HOLD_SECONDS) values[k] = Math.max(level[k], values[k] - fallDbPerSecond * seconds)
      }
    }
  }

  reset(level: Float32Array): void {
    this.values.set(level)
    this.age.fill(0)
  }
}
