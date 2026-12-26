/** Retraso en filas: absorbe que los bloques de audio no lleguen a ritmo constante. */
const DELAY_ROWS = 2.5
/** Con más desfase (pestaña en segundo plano, bloqueos) se salta directamente al presente. */
const SNAP_ROWS = 12
/** Tiempo en que se corrige el desfase con el audio, sin que se note. */
const SETTLE_SECONDS = 0.4

/**
 * Posición del espectrograma, en filas con decimales. Avanza con el reloj de la
 * pantalla en vez de a saltos, una fila cada vez que llega audio.
 */
export class ScrollClock {
  position = 0
  private last: number | null = null

  reset(): void {
    this.position = 0
    this.last = null
  }

  /** En pausa: el tiempo que pase hasta el siguiente `advance` no cuenta. */
  hold(): void {
    this.last = null
  }

  /** `now` en milisegundos; `count`, filas recibidas. Nunca retrocede ni pasa de `count`. */
  advance(now: number, count: number, rowSeconds: number): void {
    const elapsed = this.last === null ? 0 : (now - this.last) / 1000
    this.last = now
    const target = count - DELAY_ROWS
    let next = this.position + elapsed / rowSeconds
    const error = target - next
    next = Math.abs(error) > SNAP_ROWS ? target : next + error * (1 - Math.exp(-elapsed / SETTLE_SECONDS))
    this.position = Math.min(count, Math.max(this.position, next))
  }
}
