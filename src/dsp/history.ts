/** Paso mínimo entre filas: con frecuencias de muestreo altas se agrupan varios espectros. */
const MIN_ROW_SECONDS = 0.02
/** Resolución de 0,5 dB: el byte 0 es −127,5 dBFS o menos, y 255 es 0 dBFS o más. */
export const byteToDb = (value: number): number => value / 2 - 127.5

/**
 * Últimos espectros del espectrograma, en columnas de frecuencia logarítmica.
 * Las filas se numeran desde el inicio de la captura: el número no cambia
 * aunque la memoria circular reutilice su espacio.
 */
export class SpectrogramHistory {
  readonly columns: number
  readonly capacity: number
  readonly rowSeconds: number
  /** Filas completas recibidas desde el inicio. */
  count = 0
  private readonly data: Uint8Array
  private readonly times: Float64Array
  private readonly hopsPerRow: number
  private pendingHops = 0

  constructor(columns: number, seconds: number, hopSeconds: number) {
    this.columns = columns
    this.hopsPerRow = Math.max(1, Math.ceil(MIN_ROW_SECONDS / hopSeconds - 1e-9))
    this.rowSeconds = this.hopsPerRow * hopSeconds
    this.capacity = Math.ceil(seconds / this.rowSeconds) + 16
    // Una fila extra: la que se está llenando no pisa la más antigua disponible.
    this.data = new Uint8Array(columns * (this.capacity + 1))
    this.times = new Float64Array(this.capacity + 1)
  }

  /** `time` es la hora del espectro: las pausas hacen que no se pueda deducir de la fila. */
  push(db: Float32Array, time = 0): void {
    const start = this.offset(this.count)
    for (let x = 0; x < this.columns; x++) {
      const value = Math.min(255, Math.max(0, Math.round((db[x] + 127.5) * 2)))
      if (this.pendingHops === 0 || value > this.data[start + x]) this.data[start + x] = value
    }
    this.times[this.count % (this.capacity + 1)] = time
    if (++this.pendingHops === this.hopsPerRow) {
      this.pendingHops = 0
      this.count++
    }
  }

  has(row: number): boolean {
    return row >= 0 && row < this.count && row >= this.count - this.capacity
  }

  levelDb(row: number, column: number): number | null {
    return this.has(row) ? byteToDb(this.data[this.offset(row) + column]) : null
  }

  timeOf(row: number): number | null {
    return this.has(row) ? this.times[row % (this.capacity + 1)] : null
  }

  /** Máximo por columna de las filas [from, to) que sigan en memoria. */
  maxRows(from: number, to: number, out: Uint8Array): void {
    out.fill(0)
    for (let row = from; row < to; row++) {
      if (!this.has(row)) continue
      const start = this.offset(row)
      for (let x = 0; x < this.columns; x++) if (this.data[start + x] > out[x]) out[x] = this.data[start + x]
    }
  }

  /**
   * Niveles que dejan por debajo las fracciones `low` y `high` de lo captado en
   * las últimas `rows` filas, con `offsets` sumado a cada columna en pasos de
   * 0,5 dB. No cuenta el silencio digital; null si solo hay eso.
   */
  levelRange(rows: number, low: number, high: number, offsets?: Int16Array): [number, number] | null {
    const counts = new Uint32Array(256)
    let total = 0
    for (let row = Math.max(0, this.count - this.capacity, this.count - Math.ceil(rows)); row < this.count; row++) {
      const start = this.offset(row)
      for (let x = 0; x < this.columns; x++) {
        const value = this.data[start + x]
        if (value === 0) continue
        counts[offsets ? Math.min(255, Math.max(0, value + offsets[x])) : value]++
        total++
      }
    }
    if (total === 0) return null
    const levelBelow = (fraction: number) => {
      let value = 0
      for (let seen = 0; value < 255; value++) if ((seen += counts[value]) >= fraction * total) break
      return byteToDb(value)
    }
    return [levelBelow(low), levelBelow(high)]
  }

  private offset(row: number): number {
    return (row % (this.capacity + 1)) * this.columns
  }
}
