import type { Weighting } from './dsp/weighting'

// Entre número y unidad va un espacio duro (\u00a0), para que no queden en líneas distintas.
const one = new Intl.NumberFormat('es', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const two = new Intl.NumberFormat('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** Escribe solo si cambia: aunque el texto sea el mismo, el navegador recalcularía la página. */
export function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text
}

export function formatHz(hz: number): string {
  return hz < 1000 ? `${one.format(hz)}\u00a0Hz` : `${two.format(hz / 1000)}\u00a0kHz`
}

/** La frecuencia dominante se muestra siempre en Hz, para poder leer décimas. */
export function formatExactHz(hz: number): string {
  return `${one.format(hz)}\u00a0Hz`
}

export function dbUnit(weighting: Weighting): string {
  return weighting === 'Z' ? 'dBFS' : `dBFS(${weighting})`
}

export function formatDb(db: number, weighting: Weighting): string {
  if (db <= -190) return 'sin señal'
  return `${one.format(db).replace('-', '−')}\u00a0${dbUnit(weighting)}`
}

/** Diferencia de nivel con signo: «+3,2 dB». */
export function formatDifference(db: number): string {
  const text = one.format(Math.abs(db))
  return `${text === '0,0' ? '' : db > 0 ? '+' : '−'}${text}\u00a0dB`
}

const nominal = new Intl.NumberFormat('es', { maximumFractionDigits: 2 })

/** Nombre de una banda: «31,5 Hz», «1,25 kHz». */
export function formatBand(hz: number): string {
  return hz < 1000 ? `${nominal.format(hz)}\u00a0Hz` : `${nominal.format(hz / 1000)}\u00a0kHz`
}

export function formatSeconds(seconds: number): string {
  return `${one.format(seconds)}\u00a0s`
}

export function formatDate(time: number): string {
  return new Date(time).toLocaleString('es', { dateStyle: 'medium', timeStyle: 'short' })
}
