import { announce } from './announce'
import { MAX_HZ, MIN_HZ } from './dsp/scale'
import { isWeighting, type Weighting } from './dsp/weighting'
import { formatDb, formatHz, setText } from './format'

export interface Mark {
  id: number
  hz: number
  name: string
  /** Nivel al crear la marca, si había señal. */
  db: number | null
  /** El nivel es el de una banda de 1/3 de octava, no el de la FFT. */
  band: boolean
  /** Ponderación que tenía ese nivel. */
  weighting: Weighting
  /** Hora del sonido marcado en el espectrograma; null si solo marca una frecuencia. */
  when: string | null
  /** Fila del espectrograma actual; null si esa captura ya terminó. */
  row: number | null
}

const STORAGE_KEY = 'marks'

/** Lee marcas guardadas y descarta cualquier dato que no tenga la forma esperada. */
export function parseMarks(json: string | null): Mark[] {
  let data: unknown
  try {
    data = JSON.parse(json ?? '[]')
  } catch {
    return []
  }
  if (!Array.isArray(data)) return []
  const seen = new Set<number>()
  return data.flatMap((m): Mark[] => {
    if (!m || !Number.isInteger(m.id) || m.id < 1 || seen.has(m.id)) return []
    if (typeof m.hz !== 'number' || !(m.hz >= MIN_HZ && m.hz <= MAX_HZ)) return []
    seen.add(m.id)
    return [{
      id: m.id,
      hz: m.hz,
      name: typeof m.name === 'string' ? m.name : '',
      db: typeof m.db === 'number' ? m.db : null,
      band: m.band === true,
      weighting: isWeighting(m.weighting) ? m.weighting : 'Z',
      when: typeof m.when === 'string' ? m.when : null,
      row: null,
    }]
  })
}

/** Nivel al crear la marca, con su contexto: «A las 10:20:30: −12,0 dBFS». */
export function markOrigin(mark: Mark): string {
  const at = mark.when === null ? (mark.band ? 'Banda al marcar' : 'Al marcar') : `A las ${mark.when}`
  if (mark.db === null) return mark.when === null ? '' : at
  return `${at}: ${formatDb(mark.db, mark.weighting)}`
}

/** Marcas y su lista en la página. */
export class MarkList {
  items: Mark[]
  /** Quitadas que aún se pueden recuperar; la última, al final. */
  readonly removed: Mark[] = []
  private readonly list: HTMLElement
  private readonly onChange: () => void
  private readonly live = new Map<number, { label: Text; value: HTMLElement }>()

  constructor(list: HTMLElement, onChange: () => void) {
    this.list = list
    this.onChange = onChange
    let saved: string | null = null
    try {
      saved = localStorage.getItem(STORAGE_KEY)
    } catch {
      // Almacenamiento bloqueado: las marcas duran hasta recargar.
    }
    this.items = parseMarks(saved)
    for (const mark of this.items) this.list.append(this.createRow(mark))
  }

  add(mark: Omit<Mark, 'id' | 'name'>): Mark {
    // Cuentan también las quitadas: al recuperarlas, su número debe seguir libre.
    const id = [...this.items, ...this.removed].reduce((max, m) => Math.max(max, m.id), 0) + 1
    const added = { ...mark, id, name: '' }
    this.items.push(added)
    this.list.append(this.createRow(added))
    this.changed()
    announce(`Marca ${id} añadida: ${formatHz(added.hz)}`)
    return added
  }

  clear(): void {
    this.items = []
    this.removed.length = 0
    this.live.clear()
    this.list.replaceChildren()
    this.changed()
  }

  /** La captura terminó: sus filas ya no existen, pero la marca conserva frecuencia y hora. */
  detachRows(): void {
    for (const mark of [...this.items, ...this.removed]) mark.row = null
  }

  focus(mark: Mark): void {
    this.list.querySelector<HTMLInputElement>(`[data-id="${mark.id}"] input`)?.focus()
  }

  updateLevels(label: string, weighting: Weighting, levelAt: (hz: number) => number | null): void {
    for (const mark of this.items) {
      const level = levelAt(mark.hz)
      const live = this.live.get(mark.id)!
      if (live.label.data !== label) live.label.data = label
      setText(live.value, level === null ? '—' : formatDb(level, weighting))
    }
  }

  private remove(mark: Mark): void {
    const row = this.list.querySelector(`[data-id="${mark.id}"]`)
    const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector('button')
    row?.remove()
    this.live.delete(mark.id)
    this.items = this.items.filter((m) => m !== mark)
    this.removed.push(mark)
    this.changed()
    announce(`Marca ${mark.id} quitada`)
    ;(next ?? document.getElementById('marks-undo'))?.focus()
  }

  /** Devuelve a su sitio la última marca quitada. */
  restore(): void {
    const mark = this.removed.pop()
    if (!mark) return
    const found = this.items.findIndex((m) => m.id > mark.id)
    const index = found === -1 ? this.items.length : found
    const row = this.createRow(mark)
    this.list.insertBefore(row, this.list.children[index] ?? null)
    this.items.splice(index, 0, mark)
    this.changed()
    announce(`Marca ${mark.id} recuperada`)
    row.querySelector('button')?.focus()
  }

  private changed(): void {
    this.save()
    this.onChange()
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.items))
    } catch {
      // Sin almacenamiento, duran hasta recargar.
    }
  }

  private createRow(mark: Mark): HTMLElement {
    const row = document.createElement('li')
    row.dataset.id = String(mark.id)
    const cell = (className: string, text: string) => {
      const element = document.createElement('span')
      element.className = className
      element.textContent = text
      row.append(element)
      return element
    }
    cell('badge', String(mark.id))
    const name = document.createElement('input')
    name.type = 'text'
    name.name = `mark-${mark.id}`
    name.autocomplete = 'off'
    name.maxLength = 60
    name.placeholder = 'Nombre…'
    name.setAttribute('aria-label', `Nombre de la marca ${mark.id}`)
    name.value = mark.name
    name.addEventListener('input', () => {
      mark.name = name.value
      this.save()
    })
    row.append(name)
    cell('mark-hz', formatHz(mark.hz))
    const now = cell('mark-level', '')
    const label = document.createTextNode('Ahora ')
    const value = document.createElement('b')
    value.textContent = '—'
    now.append(label, value)
    this.live.set(mark.id, { label, value })
    cell('mark-origin', markOrigin(mark))
    const remove = document.createElement('button')
    remove.type = 'button'
    remove.textContent = 'Quitar'
    remove.setAttribute('aria-label', `Quitar la marca ${mark.id}`)
    remove.addEventListener('click', () => this.remove(mark))
    row.append(remove)
    return row
  }
}
