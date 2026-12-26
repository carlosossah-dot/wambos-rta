const one = new Intl.NumberFormat('es', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const two = new Intl.NumberFormat('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export function formatHz(hz: number): string {
  return hz < 1000 ? `${one.format(hz)} Hz` : `${two.format(hz / 1000)} kHz`
}

/** La frecuencia dominante se muestra siempre en Hz, para poder leer décimas. */
export function formatExactHz(hz: number): string {
  return `${one.format(hz)} Hz`
}

export function formatDb(db: number): string {
  if (db <= -199) return 'sin señal'
  return `${one.format(db).replace('-', '−')} dBFS`
}

export function formatSeconds(seconds: number): string {
  return `${one.format(seconds)} s`
}
