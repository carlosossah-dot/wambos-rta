import { byteToDb, type SpectrogramHistory } from './dsp/history'
import { hzToUnit, unitToHz } from './dsp/scale'
import { weightingDb, type Weighting } from './dsp/weighting'
import { dbUnit } from './format'
import type { Mark } from './marks'
import { ScrollClock } from './scroll-clock'
import { drawBadge, drawFrequencyLabels, markX, observeSize, plotArea, type PlotArea } from './plot'

/** Colores de menor a mayor nivel; la luminosidad siempre crece. */
const STOPS = [[9, 16, 20], [18, 58, 74], [22, 122, 122], [92, 186, 110], [228, 214, 92], [255, 250, 214]]
/** Centro de las etiquetas de marcas, en píxeles CSS desde el borde de la imagen. */
const BADGE_Y = 11
/** Desplazamiento mínimo, en píxeles físicos, que merece volver a pintar. */
const MIN_SHIFT = 0.1

function colorAt(unit: number): number[] {
  const at = Math.min(1, Math.max(0, unit)) * (STOPS.length - 1)
  const i = Math.min(STOPS.length - 2, Math.floor(at))
  return STOPS[i].map((from, c) => Math.round(from + (STOPS[i + 1][c] - from) * (at - i)))
}

/**
 * Cascada: lo más reciente arriba. Cada fila se pinta una sola vez en una
 * imagen circular; desplazarse es solo volver a copiarla. La imagen guarda dos
 * copias seguidas, para sacar siempre un trozo entero, sin costura.
 */
export class SpectrogramView {
  cursorHz: number | null = null
  /** Altura del cursor, de 0 (ahora) a 1 (lo más antiguo); null si está en la otra gráfica. */
  cursorDepth: number | null = null
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly image = document.createElement('canvas')
  private readonly imageCtx = this.image.getContext('2d')!
  /** Etiquetas y escala de color: solo se rehacen al cambiar tamaño, tema o ajustes. */
  private readonly axes = document.createElement('canvas')
  private axesStale = true
  /** Marcas y cursor se salen un poco de la imagen: tras dibujarlos hay que limpiar también los márgenes. */
  private overflowed = true
  private readonly palette = new Uint8ClampedArray(256 * 4)
  private area: PlotArea = plotArea(1, 1, 1)
  private history: SpectrogramHistory | null = null
  private seconds = 30
  private floorDb = -100
  private spanDb = 80
  private stale = true
  private weighting: Weighting = 'Z'
  /** Corrección por columna, en pasos de 0,5 dB como la historia. */
  private offsets = new Int16Array(1)
  private painted = 0
  private readonly clock = new ScrollClock()
  /** Posición del reloj en el último dibujo. */
  private drawnAt = 0
  private rowsPerLine = 1
  /** Líneas de cada copia de la imagen. */
  private lines = 1
  private line = new Uint8Array(1)
  private pixels: ImageData | null = null
  private colors = { text: '', mark: '', onMark: '', font: '' }

  constructor(canvas: HTMLCanvasElement, onResize: () => void) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')!
    observeSize(canvas, (width, height, ratio) => {
      canvas.width = this.axes.width = width
      canvas.height = this.axes.height = height
      this.area = plotArea(width, height, ratio)
      if (this.fittingRowsPerLine() !== this.rowsPerLine) this.stale = true
      this.refreshTheme()
      onResize()
    })
  }

  setDuration(seconds: number): void {
    this.seconds = seconds
    this.stale = this.axesStale = true
  }

  /** `floorDb` es el nivel del color más oscuro; `spanDb`, lo que falta hasta el más claro. */
  setColorRange(floorDb: number, spanDb: number): void {
    this.floorDb = floorDb
    this.spanDb = spanDb
    this.stale = this.axesStale = true
  }

  setWeighting(weighting: Weighting): void {
    this.weighting = weighting
    this.stale = this.axesStale = true
  }

  /** Avanza hasta la hora `now` del cuadro. Dice si se movió lo bastante para volver a pintar. */
  advance(now: number): boolean {
    if (!this.history) return true
    this.clock.advance(now, this.history.count, this.history.rowSeconds)
    return ((this.clock.position - this.drawnAt) / this.visibleRows()) * this.area.height >= MIN_SHIFT
  }

  /** Deja de avanzar hasta el siguiente `advance`. */
  hold(): void {
    this.clock.hold()
  }

  /** Ruido de fondo y nivel más alto de lo que se ve, o null si no hay señal. */
  visibleRange(): [number, number] | null {
    return this.history?.levelRange(this.visibleRows(), 0.5, 0.999, this.offsets) ?? null
  }

  refreshTheme(): void {
    const style = getComputedStyle(this.canvas)
    const color = (name: string) => style.getPropertyValue(name).trim()
    this.colors = { text: color('--muted'), mark: color('--mark'), onMark: color('--on-mark'), font: style.fontFamily }
    this.axesStale = true
  }

  xToHz(cssX: number): number {
    return unitToHz(Math.min(1, Math.max(0, (cssX * this.area.ratio - this.area.left) / this.area.width)))
  }

  yToDepth(cssY: number): number {
    return Math.min(1, Math.max(0, (cssY * this.area.ratio - this.area.top) / this.area.height))
  }

  secondsAgo(depth: number): number {
    return depth * this.seconds
  }

  /** Fila que está a esa altura, o null si todavía no hay datos ahí. */
  depthToRow(depth: number): number | null {
    if (!this.history) return null
    const row = Math.ceil(this.clock.position - depth * this.visibleRows()) - 1
    return this.history.has(row) ? row : null
  }

  levelAt(hz: number, row: number): number | null {
    const columns = this.history?.columns ?? 0
    const level = this.history?.levelDb(row, Math.min(columns - 1, Math.floor(hzToUnit(hz) * columns))) ?? null
    return level === null ? null : level + weightingDb(this.weighting, hz)
  }

  /** Posición vertical de una fila en píxeles CSS, o null si ya salió de la vista. */
  rowToY(row: number): number | null {
    if (!this.history) return null
    const depth = (this.clock.position - row - 0.5) / this.visibleRows()
    return depth < 0 || depth > 1 ? null : (this.area.top + depth * this.area.height) / this.area.ratio
  }

  draw(history: SpectrogramHistory | null, marks: readonly Mark[]): void {
    if (history !== this.history) {
      this.history = history
      this.stale = true
      this.clock.reset()
    }
    this.drawnAt = this.clock.position
    // Oculta: las filas nuevas se pintan al volver a mostrarla.
    if (this.canvas.clientWidth === 0) return
    const { ctx, area } = this
    // Al desplazarse solo cambia la imagen: los márgenes con los ejes se dejan como están.
    const margins = this.axesStale || this.overflowed
    if (margins) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    ctx.fillStyle = `rgb(${STOPS[0].join()})`
    ctx.fillRect(area.left, area.top, area.width, area.height)
    if (history) {
      this.paintNewRows(history)
      this.copyImage(history)
    }
    if (this.axesStale) this.drawAxes()
    if (margins) ctx.drawImage(this.axes, 0, 0)
    this.overflowed = marks.length > 0 || this.cursorHz !== null
    this.drawMarks(marks)
    this.drawCursor()
  }

  private visibleRows(): number {
    return this.seconds / (this.history?.rowSeconds ?? 1)
  }

  /** Filas por línea para que haya, como mucho, una línea por píxel: al encoger la imagen parpadearía. */
  private fittingRowsPerLine(): number {
    return Math.max(1, Math.ceil(this.visibleRows() / this.area.height))
  }

  private rebuild(history: SpectrogramHistory): void {
    const visible = this.visibleRows()
    this.rowsPerLine = this.fittingRowsPerLine()
    // Unas líneas de más cubren el retraso del reloj.
    this.lines = Math.ceil((visible + 16) / this.rowsPerLine) + 2
    this.image.width = history.columns
    this.image.height = 2 * this.lines
    this.line = new Uint8Array(history.columns)
    this.pixels = this.imageCtx.createImageData(history.columns, 1)
    for (let i = 0; i < 256; i++) {
      const [r, g, b] = colorAt((byteToDb(i) - this.floorDb) / this.spanDb)
      this.palette.set([r, g, b, 255], i * 4)
    }
    this.offsets = Int16Array.from({ length: history.columns }, (_, x) =>
      Math.round(2 * weightingDb(this.weighting, unitToHz((x + 0.5) / history.columns))),
    )
    this.painted = 0
    this.stale = false
  }

  private paintNewRows(history: SpectrogramHistory): void {
    if (this.stale) this.rebuild(history)
    if (this.painted === history.count) return
    const { rowsPerLine, line, lines, palette, offsets } = this
    const pixels = this.pixels!
    const last = Math.floor((history.count - 1) / rowsPerLine)
    // La última línea pudo quedar a medias: se repinta.
    const first = Math.max(Math.floor(this.painted / rowsPerLine), last - lines + 1)
    for (let l = first; l <= last; l++) {
      history.maxRows(l * rowsPerLine, (l + 1) * rowsPerLine, line)
      for (let x = 0; x < line.length; x++) {
        const from = Math.min(255, Math.max(0, line[x] + offsets[x])) * 4
        const to = x * 4
        pixels.data[to] = palette[from]
        pixels.data[to + 1] = palette[from + 1]
        pixels.data[to + 2] = palette[from + 2]
        pixels.data[to + 3] = 255
      }
      this.imageCtx.putImageData(pixels, 0, this.slot(l))
      this.imageCtx.putImageData(pixels, 0, this.slot(l) + lines)
    }
    this.painted = history.count
  }

  /** Las líneas nuevas van hacia arriba en la imagen circular. */
  private slot(line: number): number {
    return this.lines - 1 - (line % this.lines)
  }

  private copyImage(history: SpectrogramHistory): void {
    if (history.count === 0) return
    const { ctx, area, image, lines, rowsPerLine } = this
    const last = Math.floor((history.count - 1) / rowsPerLine)
    const lineHeight = (rowsPerLine / this.visibleRows()) * area.height
    const y = area.top + ((this.clock.position - (last + 1) * rowsPerLine) / this.visibleRows()) * area.height
    ctx.save()
    ctx.beginPath()
    ctx.rect(area.left, area.top, area.width, area.height)
    ctx.clip()
    ctx.drawImage(image, 0, this.slot(last), image.width, lines, area.left, y, area.width, lines * lineHeight)
    ctx.restore()
  }

  private drawAxes(): void {
    const { area, colors, seconds } = this
    const ctx = this.axes.getContext('2d')!
    this.axesStale = false
    ctx.clearRect(0, 0, this.axes.width, this.axes.height)
    const { ratio, left, top, width, height } = area
    ctx.fillStyle = colors.text
    ctx.font = `${11 * ratio}px ${colors.font}`
    ctx.textBaseline = 'middle'
    drawFrequencyLabels(ctx, area)
    ctx.textAlign = 'right'
    const step = seconds / (seconds === 30 ? 3 : 2)
    for (let s = 0; s <= seconds; s += step) {
      ctx.fillText(s === 0 ? 'ahora' : `−${s} s`, left - 6 * ratio, top + (s / seconds) * height)
    }
    // Escala de color, arriba a la derecha.
    const right = left + width
    const high = `${Math.min(0, this.floorDb + this.spanDb)} ${dbUnit(this.weighting)}`.replace('-', '−')
    ctx.fillText(high, right, 11 * ratio)
    const barWidth = 90 * ratio
    const barLeft = right - ctx.measureText(high).width - 6 * ratio - barWidth
    const top0dB = Math.min(1, -this.floorDb / this.spanDb)
    for (let i = 0; i < 30; i++) {
      ctx.fillStyle = `rgb(${colorAt((i / 29) * top0dB).join()})`
      ctx.fillRect(barLeft + (i * barWidth) / 30, 6 * ratio, barWidth / 30 + 1, 10 * ratio)
    }
    ctx.fillStyle = colors.text
    ctx.fillText(String(this.floorDb).replace('-', '−'), barLeft - 6 * ratio, 11 * ratio)
  }

  /** La etiqueta queda fija arriba; solo el círculo baja con el sonido marcado. */
  private drawMarks(marks: readonly Mark[]): void {
    const { ctx, area, colors } = this
    const { ratio, top, height } = area
    for (const mark of marks) {
      const x = markX(mark, area)
      ctx.strokeStyle = colors.mark
      ctx.lineWidth = ratio
      ctx.setLineDash([4 * ratio, 4 * ratio])
      ctx.beginPath()
      ctx.moveTo(x, top)
      ctx.lineTo(x, top + height)
      ctx.stroke()
      ctx.setLineDash([])
      const cssY = mark.row === null ? null : this.rowToY(mark.row)
      if (cssY !== null) {
        ctx.lineWidth = 2 * ratio
        ctx.beginPath()
        ctx.arc(x, cssY * ratio, 5 * ratio, 0, 2 * Math.PI)
        ctx.stroke()
      }
      drawBadge(ctx, x, top + BADGE_Y * ratio, ratio, mark.id, colors.mark, colors.onMark, colors.font)
    }
  }

  /** ¿Está esa altura, en píxeles CSS, sobre la fila de etiquetas? */
  isBadgeRow(cssY: number): boolean {
    return Math.abs(cssY - this.area.top / this.area.ratio - BADGE_Y) <= 9
  }

  private drawCursor(): void {
    if (this.cursorHz === null) return
    const { ctx, area } = this
    const x = area.left + hzToUnit(this.cursorHz) * area.width
    ctx.strokeStyle = 'rgb(255 255 255 / 0.65)'
    ctx.lineWidth = area.ratio
    ctx.beginPath()
    ctx.moveTo(x, area.top)
    ctx.lineTo(x, area.top + area.height)
    if (this.cursorDepth !== null) {
      const y = area.top + this.cursorDepth * area.height
      ctx.moveTo(area.left, y)
      ctx.lineTo(area.left + area.width, y)
    }
    ctx.stroke()
  }
}
