import { dbUnit } from './format'
import type { Mark } from './marks'

const decimal = (value: number, digits: number) => value.toFixed(digits).replace('.', ',')

/** CSV con punto y coma y coma decimal, como lo esperan las hojas de cálculo en español. */
export function marksToCsv(marks: readonly Mark[]): string {
  const quote = (text: string) => `"${text.replaceAll('"', '""')}"`
  const rows = marks.map((mark) =>
    [
      mark.id,
      quote(mark.name),
      decimal(mark.hz, 1),
      mark.db === null ? '' : decimal(mark.db, 1),
      mark.db === null ? '' : dbUnit(mark.weighting),
      mark.band ? 'Banda de 1/3 de octava' : 'Frecuencia',
      mark.when ?? '',
    ].join(';'),
  )
  // La marca BOM hace que Excel reconozca los acentos.
  return '\ufeff' + ['Número;Nombre;Frecuencia (Hz);Nivel al marcar;Unidad;Tipo;Hora', ...rows].join('\r\n') + '\r\n'
}

/** En el móvil abre el menú de compartir; en el ordenador descarga el archivo. */
export async function saveCsv(csv: string, name: string): Promise<void> {
  const file = new File([csv], name, { type: 'text/csv' })
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return // se canceló
    }
  }
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}
