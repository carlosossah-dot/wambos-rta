import { formatDate } from './format'
import { packReference, unpackReference, type Reference } from './reference'

/** Hay un color por referencia (--ref-0 a --ref-5): más curvas serían ilegibles. */
export const MAX_REFERENCES = 6

export interface SavedReference extends Reference {
  id: number
  name: string
  /** Número de color, único entre las guardadas. */
  slot: number
  visible: boolean
}

export const referenceName = (item: SavedReference): string => item.name.trim() || `Referencia ${item.id}`

export function serializeReferences(items: readonly SavedReference[], activeId: number | null): string {
  const pack = ({ id, name, slot, visible, ...reference }: SavedReference) => ({ id, name, slot, visible, ...packReference(reference) })
  return JSON.stringify({ activeId, items: items.map(pack) })
}

/** Descarta las referencias dañadas y conserva las demás. */
export function parseReferences(json: string | null, columns: number): { items: SavedReference[]; activeId: number | null } {
  let data: { items?: unknown; activeId?: unknown } | null = null
  try {
    data = JSON.parse(json ?? 'null')
  } catch {
    // Se trata como si no hubiera nada guardado.
  }
  const items: SavedReference[] = []
  for (const entry of Array.isArray(data?.items) ? data.items : []) {
    const reference = unpackReference(entry, columns)
    if (!reference || !Number.isInteger(entry.id) || entry.id < 1) continue
    if (!Number.isInteger(entry.slot) || entry.slot < 0 || entry.slot >= MAX_REFERENCES) continue
    if (items.some((item) => item.id === entry.id || item.slot === entry.slot)) continue
    const name = typeof entry.name === 'string' ? entry.name : ''
    items.push({ ...reference, id: entry.id, name, slot: entry.slot, visible: entry.visible !== false })
  }
  return { items, activeId: typeof data?.activeId === 'number' ? data.activeId : null }
}

/** Con la que se compara: la elegida si está visible; si no, la última visible. */
export function activeReference(items: readonly SavedReference[], activeId: number | null): SavedReference | null {
  const visible = items.filter((item) => item.visible)
  return visible.find((item) => item.id === activeId) ?? visible.at(-1) ?? null
}

const STORAGE_KEY = 'references'
/** Clave de cuando solo se guardaba una. */
const OLD_KEY = 'reference'

/** Referencias guardadas y su lista en la página. */
export class ReferenceList {
  items: SavedReference[] = []
  private activeId: number | null = null
  private readonly list: HTMLElement
  private readonly onChange: () => void

  constructor(list: HTMLElement, columns: number, onChange: () => void) {
    this.list = list
    this.onChange = onChange
    try {
      Object.assign(this, parseReferences(localStorage.getItem(STORAGE_KEY), columns))
      const old = localStorage.getItem(OLD_KEY)
      if (old !== null) {
        const reference = unpackReference(JSON.parse(old), columns)
        if (reference && this.items.length === 0) this.insert(reference)
        this.save()
        localStorage.removeItem(OLD_KEY)
      }
    } catch {
      // Almacenamiento bloqueado o dato antiguo dañado.
    }
    this.render()
  }

  get active(): SavedReference | null {
    return activeReference(this.items, this.activeId)
  }

  get visible(): SavedReference[] {
    return this.items.filter((item) => item.visible)
  }

  get full(): boolean {
    return this.items.length >= MAX_REFERENCES
  }

  add(reference: Reference): void {
    if (this.full) return
    this.insert(reference)
    this.changed()
  }

  clear(): void {
    this.items = []
    this.changed()
  }

  private insert(reference: Reference): void {
    const id = this.items.reduce((max, item) => Math.max(max, item.id), 0) + 1
    let slot = 0
    while (this.items.some((item) => item.slot === slot)) slot++
    this.items.push({ ...reference, id, name: '', slot, visible: true })
    this.activeId = id
  }

  private changed(): void {
    this.save()
    this.render()
    this.onChange()
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, serializeReferences(this.items, this.activeId))
    } catch {
      // Sin almacenamiento, duran hasta recargar.
    }
  }

  private render(): void {
    this.list.replaceChildren(...this.items.map((item) => this.createRow(item)))
  }

  /** Rehacer la lista pierde el foco: se devuelve al mismo control. */
  private changedFrom(item: SavedReference, control: string): void {
    this.changed()
    this.list.querySelector<HTMLElement>(`[data-id="${item.id}"] ${control}`)?.focus()
  }

  private createRow(item: SavedReference): HTMLElement {
    const row = document.createElement('li')
    row.dataset.id = String(item.id)
    row.style.setProperty('--color', `var(--ref-${item.slot})`)

    const show = document.createElement('input')
    show.type = 'checkbox'
    show.checked = item.visible
    show.addEventListener('change', () => {
      item.visible = show.checked
      this.changedFrom(item, '[type="checkbox"]')
    })

    const name = document.createElement('input')
    name.type = 'text'
    name.name = `reference-${item.id}`
    name.autocomplete = 'off'
    name.maxLength = 40
    name.placeholder = `Referencia ${item.id}`
    name.value = item.name

    const info = document.createElement('span')
    info.className = 'reference-date'
    info.textContent = `${formatDate(item.time)} · FFT\u00a0${item.fftSize}`

    const compare = document.createElement('button')
    compare.type = 'button'
    compare.className = 'compare'
    const active = this.active === item
    compare.textContent = active ? 'Comparando' : 'Comparar'
    compare.setAttribute('aria-pressed', String(active))
    compare.addEventListener('click', () => {
      this.activeId = item.id
      item.visible = true
      this.changedFrom(item, '.compare')
    })

    const remove = document.createElement('button')
    remove.type = 'button'
    remove.className = 'remove'
    remove.textContent = 'Quitar'
    remove.addEventListener('click', () => {
      if (!confirm(`¿Quitar «${referenceName(item)}»? No se puede recuperar.`)) return
      const index = this.items.indexOf(item)
      const next = this.items[index + 1] ?? this.items[index - 1]
      this.items = this.items.filter((other) => other !== item)
      if (next) this.changedFrom(next, '.remove')
      else {
        // «Guardar referencia» puede estar desactivado; el botón del título, nunca.
        this.changed()
        document.getElementById('reference-toggle')?.focus()
      }
    })

    const describe = () => {
      const label = referenceName(item)
      show.setAttribute('aria-label', `Mostrar ${label}`)
      name.setAttribute('aria-label', `Nombre de ${label}`)
      compare.setAttribute('aria-label', `${active ? 'Comparando' : 'Comparar'} con ${label}`)
      remove.setAttribute('aria-label', `Quitar ${label}`)
    }
    describe()
    name.addEventListener('input', () => {
      item.name = name.value
      describe()
      this.save()
      this.onChange()
    })
    row.append(show, name, info, compare, remove)
    return row
  }
}
