import { ColumnMap, MAX_DB, MIN_DB, MAX_HZ, MIN_HZ, hzToUnit, unitToHz } from './dsp/scale'
import type { SpectrumPipeline } from './dsp/pipeline'

const X_LABELS: [number, string][] = [
  [20, '20'], [50, '50'], [100, '100'], [200, '200'], [500, '500'],
  [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k'], [20000, '20k'],
]
const MARGIN = { left: 42, right: 14, top: 22, bottom: 26 }

/** Dibuja en píxeles físicos. La rejilla se guarda aparte y solo se rehace al cambiar tamaño o tema. */
export class SpectrumView {
  cursorHz: number | null = null
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly grid = document.createElement('canvas')
  private ratio = 1
  private left = 0
  private top = 0
  private width = 1
  private height = 1
  private levels = new Float32Array(1)
  private peaks = new Float32Array(1)
  private map: ColumnMap | null = null
  private colors = { trace: '', peak: '', cursor: '' }
  private fill: CanvasGradient | string = ''

  constructor(canvas: HTMLCanvasElement, onResize: () => void) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')!
    const observer = new ResizeObserver(([entry]) => {
      const box = entry.devicePixelContentBoxSize?.[0]
      const css = entry.contentRect
      if (css.width === 0 || css.height === 0) return
      const width = Math.round(css.width * devicePixelRatio)
      const height = Math.round(css.height * devicePixelRatio)
      // La medida exacta evita bordes borrosos, pero el modo móvil de Chromium la da sin escalar.
      const exact = box && Math.abs(box.inlineSize - width) <= 2 && Math.abs(box.blockSize - height) <= 2
      this.resize(exact ? box.inlineSize : width, exact ? box.blockSize : height, css.width)
      onResize()
    })
    try {
      observer.observe(canvas, { box: 'device-pixel-content-box' })
    } catch {
      observer.observe(canvas) // Safari sin device-pixel-content-box
    }
  }

  /** Posición horizontal en píxeles CSS, relativa al canvas → frecuencia. */
  xToHz(cssX: number): number {
    const unit = (cssX * this.ratio - this.left) / this.width
    return unitToHz(Math.min(1, Math.max(0, unit)))
  }

  /** Nivel dibujado bajo el cursor, o null si no hay datos ahí. */
  cursorLevel(): number | null {
    if (this.cursorHz === null || !this.map) return null
    const value = this.levels[this.column(this.cursorHz)]
    return value === -Infinity ? null : value
  }

  draw(data: SpectrumPipeline | null, showPeaks: boolean): void {
    const { ctx } = this
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    if (this.grid.width > 0) ctx.drawImage(this.grid, 0, 0)
    if (data?.hasData) {
      if (this.map?.columns !== this.width || this.map.sampleRate !== data.sampleRate || this.map.fftSize !== data.fftSize) {
        this.map = new ColumnMap(this.width, data.sampleRate, data.fftSize)
      }
      this.map.reduce(data.level, this.levels)
      ctx.lineJoin = 'round'
      this.trace(this.levels, true)
      ctx.fillStyle = this.fill
      ctx.fill()
      this.trace(this.levels, false)
      ctx.strokeStyle = this.colors.trace
      ctx.lineWidth = 1.5 * this.ratio
      ctx.stroke()
      if (showPeaks) {
        this.map.reduce(data.peaks, this.peaks)
        this.trace(this.peaks, false)
        ctx.strokeStyle = this.colors.peak
        ctx.lineWidth = this.ratio
        ctx.stroke()
      }
    } else {
      this.map = null
    }
    this.drawCursor()
  }

  /** Relee los colores del CSS y rehace la rejilla. */
  refreshTheme(): void {
    const style = getComputedStyle(this.canvas)
    const color = (name: string) => style.getPropertyValue(name).trim()
    this.colors = { trace: color('--trace'), peak: color('--peak'), cursor: color('--text') }
    const gradient = this.ctx.createLinearGradient(0, this.top, 0, this.top + this.height)
    gradient.addColorStop(0, color('--fill-top'))
    gradient.addColorStop(1, color('--fill-bottom'))
    this.fill = gradient
    this.drawGrid(color('--grid'), color('--grid-minor'), color('--muted'), style.fontFamily)
  }

  private resize(width: number, height: number, cssWidth: number): void {
    this.ratio = width / cssWidth
    this.canvas.width = this.grid.width = width
    this.canvas.height = this.grid.height = height
    this.left = Math.round(MARGIN.left * this.ratio)
    this.top = Math.round(MARGIN.top * this.ratio)
    this.width = Math.max(1, width - this.left - Math.round(MARGIN.right * this.ratio))
    this.height = Math.max(1, height - this.top - Math.round(MARGIN.bottom * this.ratio))
    this.levels = new Float32Array(this.width)
    this.peaks = new Float32Array(this.width)
    this.map = null
    this.refreshTheme()
  }

  private column(hz: number): number {
    return Math.min(this.width - 1, Math.max(0, Math.floor(hzToUnit(hz) * this.width)))
  }

  private y(db: number): number {
    const clamped = Math.min(MAX_DB, Math.max(MIN_DB, db))
    return this.top + ((MAX_DB - clamped) / (MAX_DB - MIN_DB)) * this.height
  }

  private trace(values: Float32Array, closed: boolean): void {
    const { ctx, left } = this
    const floor = this.top + this.height
    ctx.beginPath()
    if (closed) ctx.moveTo(left, floor)
    let x = 0
    for (; x < values.length && values[x] !== -Infinity; x++) ctx.lineTo(left + x + 0.5, this.y(values[x]))
    if (closed) {
      ctx.lineTo(left + x, floor)
      ctx.closePath()
    }
  }

  private drawCursor(): void {
    if (this.cursorHz === null) return
    const { ctx, ratio } = this
    const x = this.left + this.column(this.cursorHz) + 0.5
    ctx.strokeStyle = this.colors.cursor
    ctx.lineWidth = ratio
    ctx.globalAlpha = 0.55
    ctx.beginPath()
    ctx.moveTo(x, this.top)
    ctx.lineTo(x, this.top + this.height)
    ctx.stroke()
    ctx.globalAlpha = 1
    const level = this.cursorLevel()
    if (level === null) return
    ctx.fillStyle = this.colors.cursor
    ctx.beginPath()
    ctx.arc(x, this.y(level), 3.5 * ratio, 0, 2 * Math.PI)
    ctx.fill()
  }

  private drawGrid(major: string, minor: string, text: string, font: string): void {
    const ctx = this.grid.getContext('2d')!
    const { left, top, width, height, ratio } = this
    const line = Math.max(1, Math.round(ratio))
    const right = left + width
    const bottom = top + height
    ctx.clearRect(0, 0, this.grid.width, this.grid.height)
    const vertical = (hz: number) => ctx.fillRect(Math.round(left + hzToUnit(hz) * width), top, line, height)

    ctx.fillStyle = minor
    for (let decade = 10; decade <= MAX_HZ; decade *= 10) {
      for (let m = 1; m < 10; m++) if (m * decade >= MIN_HZ && m * decade <= MAX_HZ) vertical(m * decade)
    }
    ctx.fillStyle = major
    for (const [hz] of X_LABELS) vertical(hz)
    const step = height / ratio < 170 ? 40 : 20
    for (let db = MAX_DB; db >= MIN_DB; db -= step) ctx.fillRect(left, Math.round(this.y(db)), width, line)

    ctx.fillStyle = text
    ctx.font = `${11 * ratio}px ${font}`
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'right'
    for (let db = MAX_DB; db >= MIN_DB; db -= step) {
      ctx.fillText(String(db).replace('-', '−'), left - 7 * ratio, this.y(db))
    }
    ctx.textAlign = 'left'
    ctx.fillText('dBFS', 4 * ratio, 8 * ratio)
    // Omite las etiquetas que chocarían en pantallas estrechas.
    ctx.textAlign = 'center'
    const gap = 8 * ratio
    let used = -Infinity
    for (const [hz, label] of X_LABELS) {
      const shown = hz === 20 ? '20 Hz' : label
      const half = ctx.measureText(shown).width / 2
      const x = Math.min(this.grid.width - half - ratio, left + hzToUnit(hz) * width)
      if (x - half < used + gap) continue
      ctx.fillText(shown, x, bottom + 14 * ratio)
      used = x + half
    }
    ctx.fillStyle = major
    ctx.fillRect(right, top, line, height)
  }
}
