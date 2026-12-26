import { loadNumber, saveNumber } from './settings'

const MIN_HEIGHT = 150
const MAX_HEIGHT = 2000
const KEY_STEP = 20

/** Tirador que cambia la altura de una gráfica. Cada vista recuerda la suya. */
export class PlotResizer {
  private readonly box: HTMLElement
  private readonly handle: HTMLElement
  private readonly onChange: () => void
  private key = ''

  constructor(box: HTMLElement, onChange: () => void) {
    this.box = box
    this.onChange = onChange
    this.handle = box.querySelector<HTMLElement>('.resizer')!
    this.handle.setAttribute('aria-valuemin', String(MIN_HEIGHT))
    this.handle.setAttribute('aria-valuemax', String(MAX_HEIGHT))
    // El valor anunciado sigue a la altura real, también si cambia la ventana.
    new ResizeObserver(() => {
      this.handle.setAttribute('aria-valuenow', String(Math.round(box.offsetHeight)))
    }).observe(box)
    this.listen()
  }

  get customized(): boolean {
    return this.box.style.height !== ''
  }

  setView(view: string): void {
    this.key = `height:${view}:${this.box.id}`
    const saved = loadNumber(this.key, MIN_HEIGHT, MAX_HEIGHT)
    this.box.style.height = saved === null ? '' : `${saved}px`
  }

  reset(): void {
    this.box.style.height = ''
    saveNumber(this.key, null)
    this.onChange()
  }

  private resize(height: number): void {
    this.box.style.height = `${Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height)))}px`
    this.onChange()
  }

  private save(): void {
    if (this.customized) saveNumber(this.key, parseInt(this.box.style.height))
  }

  private listen(): void {
    const { handle, box } = this
    let drag: { pageY: number; height: number } | null = null
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return
      drag = { pageY: event.pageY, height: box.offsetHeight }
      handle.setPointerCapture(event.pointerId)
    })
    handle.addEventListener('pointermove', (event) => {
      // pageY incluye el desplazamiento de la página, por si se usa la rueda al arrastrar.
      if (drag && event.pageY !== drag.pageY) this.resize(drag.height + event.pageY - drag.pageY)
    })
    handle.addEventListener('lostpointercapture', () => {
      drag = null
      this.save()
    })
    handle.addEventListener('dblclick', () => this.reset())
    handle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault()
      this.resize(box.offsetHeight + (event.key === 'ArrowDown' ? KEY_STEP : -KEY_STEP))
      this.save()
    })
  }
}
