import { BAND_COUNT, bandAt, bandCenter, bandHigh, bandLow, type ThirdOctaveBands } from './dsp/bands'
import { ColumnMap, MAX_DB, MIN_DB, MAX_HZ, MIN_HZ, hzToUnit, unitToHz } from './dsp/scale'
import { weightingDb, type Weighting } from './dsp/weighting'
import type { SpectrumPipeline } from './dsp/pipeline'
import type { Mark } from './marks'
import { dbUnit } from './format'
import { resampleCurve } from './reference'
import { MAX_REFERENCES, referenceName, type SavedReference } from './reference-list'
import { X_LABELS, drawBadge, drawFrequencyLabels, markX, observeSize, plotArea, type PlotArea } from './plot'

/** Dibuja en píxeles físicos. La rejilla se guarda aparte y solo se rehace al cambiar tamaño o tema. */
export class SpectrumView {
  cursorHz: number | null = null
  /** Barras de 1/3 de octava en vez de curva; vale también sin captura. */
  bandMode = false
  /** Referencias visibles con su curva ya ponderada, por columna. La de comparación va al final, encima. */
  private references: { item: SavedReference; line: Float32Array; active: boolean }[] = []
  private referenceColors: string[] = []
  private readonly canvas: HTMLCanvasElement
  private readonly ctx: CanvasRenderingContext2D
  private readonly grid = document.createElement('canvas')
  private area: PlotArea = plotArea(1, 1, 1)
  private levels = new Float32Array(1)
  private peaks = new Float32Array(1)
  private map: ColumnMap | null = null
  private weighting: Weighting = 'Z'
  /** Corrección en dB por columna de píxeles y por banda. */
  private columnWeights = new Float32Array(1)
  private readonly bandWeights = new Float32Array(BAND_COUNT)
  private colors = { trace: '', peak: '', cursor: '', outline: '', mark: '', onMark: '', font: '' }
  private fill: CanvasGradient | string = ''

  constructor(canvas: HTMLCanvasElement, onResize: () => void) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')!
    observeSize(canvas, (width, height, ratio) => {
      this.resize(width, height, ratio)
      onResize()
    })
  }

  setWeighting(weighting: Weighting): void {
    this.weighting = weighting
    for (let b = 0; b < BAND_COUNT; b++) this.bandWeights[b] = weightingDb(weighting, bandCenter(b))
    this.updateColumnWeights()
    this.refreshTheme() // la unidad del eje cambia
  }

  setReferences(visible: readonly SavedReference[], active: SavedReference | null): void {
    this.references = visible
      .map((item) => ({ item, line: new Float32Array(0), active: item === active }))
      .sort((a, b) => Number(a.active) - Number(b.active))
    this.updateReferenceLines()
  }

  private updateReferenceLines(): void {
    for (const reference of this.references) {
      reference.line = resampleCurve(reference.item.curve, this.area.width).map((db, x) => db + this.columnWeights[x])
    }
  }

  private updateColumnWeights(): void {
    const { width } = this.area
    this.columnWeights = Float32Array.from({ length: width }, (_, x) =>
      weightingDb(this.weighting, unitToHz((x + 0.5) / width)),
    )
    this.updateReferenceLines()
  }

  private reduce(map: ColumnMap, db: Float32Array, out: Float32Array): void {
    map.reduce(db, out)
    for (let x = 0; x < out.length; x++) out[x] += this.columnWeights[x]
  }

  /** Posición horizontal en píxeles CSS, relativa al canvas → frecuencia. */
  xToHz(cssX: number): number {
    const unit = (cssX * this.area.ratio - this.area.left) / this.area.width
    return unitToHz(Math.min(1, Math.max(0, unit)))
  }

  /** Nivel dibujado bajo el cursor, o null si no hay datos ahí. */
  cursorLevel(): number | null {
    if (this.cursorHz === null || !this.map) return null
    const value = this.levels[this.column(this.cursorHz)]
    return value === -Infinity ? null : value
  }

  /** Con `bands` dibuja barras de 1/3 de octava en vez de la curva de la FFT. */
  draw(data: SpectrumPipeline | null, bands: ThirdOctaveBands | null, showPeaks: boolean, marks: readonly Mark[]): void {
    const { ctx } = this
    const { ratio, width } = this.area
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
    if (this.grid.width > 0) ctx.drawImage(this.grid, 0, 0)
    if (bands) {
      this.map = null
      if (bands.hasData) this.drawBands(bands, showPeaks)
    } else if (data?.hasData) {
      if (this.map?.columns !== width || this.map.sampleRate !== data.sampleRate || this.map.fftSize !== data.fftSize) {
        this.map = new ColumnMap(width, data.sampleRate, data.fftSize)
      }
      this.reduce(this.map, data.level, this.levels)
      ctx.lineJoin = 'round'
      this.trace(this.levels, true)
      ctx.fillStyle = this.fill
      ctx.fill()
      this.trace(this.levels, false)
      ctx.strokeStyle = this.colors.trace
      ctx.lineWidth = 1.5 * ratio
      ctx.stroke()
      if (showPeaks) {
        this.reduce(this.map, data.peaks, this.peaks)
        this.trace(this.peaks, false)
        ctx.strokeStyle = this.colors.peak
        ctx.lineWidth = ratio
        ctx.stroke()
      }
    } else {
      this.map = null
    }
    this.drawReferences()
    this.drawMarks(marks)
    if (!bands) this.drawCursor()
  }

  /** Relee los colores del CSS y rehace la rejilla. */
  refreshTheme(): void {
    const style = getComputedStyle(this.canvas)
    const color = (name: string) => style.getPropertyValue(name).trim()
    this.colors = { trace: color('--trace'), peak: color('--peak'), cursor: color('--text'), outline: color('--surface'), mark: color('--mark'), onMark: color('--on-mark'), font: style.fontFamily }
    this.referenceColors = Array.from({ length: MAX_REFERENCES }, (_, slot) => color(`--ref-${slot}`))
    const gradient = this.ctx.createLinearGradient(0, this.area.top, 0, this.area.top + this.area.height)
    gradient.addColorStop(0, color('--fill-top'))
    gradient.addColorStop(1, color('--fill-bottom'))
    this.fill = gradient
    this.drawGrid(color('--grid'), color('--grid-minor'), color('--muted'), style.fontFamily)
  }

  private resize(width: number, height: number, ratio: number): void {
    this.canvas.width = this.grid.width = width
    this.canvas.height = this.grid.height = height
    this.area = plotArea(width, height, ratio)
    this.levels = new Float32Array(this.area.width)
    this.peaks = new Float32Array(this.area.width)
    this.map = null
    this.updateColumnWeights()
    this.refreshTheme()
  }

  private column(hz: number): number {
    return Math.min(this.area.width - 1, Math.max(0, Math.floor(hzToUnit(hz) * this.area.width)))
  }

  private y(db: number): number {
    const clamped = Math.min(MAX_DB, Math.max(MIN_DB, db))
    return this.area.top + ((MAX_DB - clamped) / (MAX_DB - MIN_DB)) * this.area.height
  }

  private trace(values: Float32Array, closed: boolean): void {
    const { ctx } = this
    const { left } = this.area
    const floor = this.area.top + this.area.height
    ctx.beginPath()
    if (closed) ctx.moveTo(left, floor)
    let x = 0
    for (; x < values.length && values[x] !== -Infinity; x++) ctx.lineTo(left + x + 0.5, this.y(values[x]))
    if (closed) {
      ctx.lineTo(left + x, floor)
      ctx.closePath()
    }
  }

  private bandEdge(hz: number): number {
    return Math.round(this.area.left + Math.min(1, Math.max(0, hzToUnit(hz))) * this.area.width)
  }

  private drawReferences(): void {
    const { ctx, colors } = this
    const { ratio } = this.area
    for (const { item, line, active } of this.references) {
      const color = this.referenceColors[item.slot]
      const thickness = (active ? 3 : 1.75) * ratio
      if (!this.bandMode) {
        this.trace(line, false)
        ctx.lineJoin = 'round'
        ctx.strokeStyle = colors.outline
        ctx.lineWidth = thickness + 2 * ratio
        ctx.stroke()
        ctx.strokeStyle = color
        ctx.lineWidth = thickness
        ctx.stroke()
        continue
      }
      for (let b = 0; b < BAND_COUNT; b++) {
        const level = item.bands[b] + this.bandWeights[b]
        if (level <= MIN_DB) continue
        const x = this.bandEdge(bandLow(b))
        const y = this.y(level) - thickness / 2
        const width = this.bandEdge(bandHigh(b)) - x
        // El borde la separa de barras y picos de luminosidad parecida.
        ctx.fillStyle = colors.outline
        ctx.fillRect(x, y - ratio, width, thickness + 2 * ratio)
        ctx.fillStyle = color
        ctx.fillRect(x, y, width, thickness)
      }
    }
    if (this.references.length > 0) this.drawReferenceLegend()
  }

  /** Nombres arriba a la derecha; primero, en negrita, la que se compara. */
  private drawReferenceLegend(): void {
    const { ctx, colors } = this
    const { ratio, left, top, width } = this.area
    const right = left + width - 8 * ratio
    const rowHeight = 16 * ratio
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    const rows = this.references.toReversed().map(({ item, active }) => {
      ctx.font = `${active ? 700 : 400} ${12 * ratio}px ${colors.font}`
      let text = referenceName(item)
      if (ctx.measureText(text).width > width * 0.4) {
        while (text && ctx.measureText(`${text}…`).width > width * 0.4) text = text.slice(0, -1)
        text = `${text.trimEnd()}…`
      }
      return { text, active, font: ctx.font, width: ctx.measureText(text).width, color: this.referenceColors[item.slot] }
    })
    const widest = Math.max(...rows.map((row) => row.width))
    ctx.globalAlpha = 0.85
    ctx.fillStyle = colors.outline
    ctx.fillRect(right - widest - 30 * ratio, top + 4 * ratio, widest + 34 * ratio, rows.length * rowHeight + 2 * ratio)
    ctx.globalAlpha = 1
    rows.forEach((row, i) => {
      const y = top + 5 * ratio + (i + 0.5) * rowHeight
      ctx.font = row.font
      ctx.fillStyle = row.color
      ctx.fillText(row.text, right, y)
      const thickness = (row.active ? 3 : 1.75) * ratio
      ctx.fillRect(right - widest - 24 * ratio, y - thickness / 2, 18 * ratio, thickness)
    })
  }

  private drawBands(bands: ThirdOctaveBands, showPeaks: boolean): void {
    const { ctx, colors } = this
    const { top, height, ratio } = this.area
    const floor = top + height
    const selected = this.cursorHz === null ? -1 : bandAt(this.cursorHz)
    const edge = (hz: number) => this.bandEdge(hz)
    const gap = Math.max(1, Math.round(ratio))
    for (let b = 0; b < BAND_COUNT; b++) {
      const x = edge(bandLow(b)) + gap
      const barWidth = Math.max(1, edge(bandHigh(b)) - x)
      if (b === selected) {
        ctx.globalAlpha = 0.12
        ctx.fillStyle = colors.cursor
        ctx.fillRect(x, top, barWidth, height)
        ctx.globalAlpha = 1
      }
      const y = this.y(bands.level[b] + this.bandWeights[b])
      ctx.fillStyle = b === selected ? colors.cursor : colors.trace
      ctx.fillRect(x, y, barWidth, floor - y)
      const peak = bands.peaks[b] + this.bandWeights[b]
      if (showPeaks && peak > MIN_DB) {
        ctx.fillStyle = colors.peak
        ctx.fillRect(x, this.y(peak) - ratio, barWidth, 2 * ratio)
      }
    }
  }

  private drawMarks(marks: readonly Mark[]): void {
    const { ctx, area, colors } = this
    for (const mark of marks) {
      const x = markX(mark, area)
      ctx.strokeStyle = colors.mark
      ctx.lineWidth = area.ratio
      ctx.beginPath()
      ctx.moveTo(x, area.top - 2 * area.ratio)
      ctx.lineTo(x, area.top + area.height)
      ctx.stroke()
      drawBadge(ctx, x, 11 * area.ratio, area.ratio, mark.id, colors.mark, colors.onMark, colors.font)
    }
  }

  private drawCursor(): void {
    if (this.cursorHz === null) return
    const { ctx } = this
    const { ratio, left, top, height } = this.area
    const x = left + this.column(this.cursorHz) + 0.5
    ctx.strokeStyle = this.colors.cursor
    ctx.lineWidth = ratio
    ctx.globalAlpha = 0.55
    ctx.beginPath()
    ctx.moveTo(x, top)
    ctx.lineTo(x, top + height)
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
    const { left, top, width, height, ratio } = this.area
    const line = Math.max(1, Math.round(ratio))
    const right = left + width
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
    ctx.fillText(dbUnit(this.weighting), 4 * ratio, 8 * ratio)
    drawFrequencyLabels(ctx, this.area)
    ctx.fillStyle = major
    ctx.fillRect(right, top, line, height)
  }
}
