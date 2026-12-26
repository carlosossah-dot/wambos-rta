import { MAX_HZ, MIN_HZ, hzToUnit } from './dsp/scale'
import type { Mark } from './marks'

/** Márgenes en píxeles CSS. Son comunes para que las dos gráficas queden alineadas. */
export const MARGIN = { left: 42, right: 14, top: 22, bottom: 26 }

export const X_LABELS: [number, string][] = [
  [20, '20'], [50, '50'], [100, '100'], [200, '200'], [500, '500'],
  [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k'], [20000, '20k'],
]

/** Zona de dibujo en píxeles físicos. */
export interface PlotArea {
  ratio: number
  left: number
  top: number
  width: number
  height: number
}

export function plotArea(width: number, height: number, ratio: number): PlotArea {
  const left = Math.round(MARGIN.left * ratio)
  const top = Math.round(MARGIN.top * ratio)
  return {
    ratio,
    left,
    top,
    width: Math.max(1, width - left - Math.round(MARGIN.right * ratio)),
    height: Math.max(1, height - top - Math.round(MARGIN.bottom * ratio)),
  }
}

/** Avisa del tamaño del canvas en píxeles físicos cada vez que cambia. */
export function observeSize(canvas: HTMLCanvasElement, onSize: (width: number, height: number, ratio: number) => void): void {
  const observer = new ResizeObserver(([entry]) => {
    const box = entry.devicePixelContentBoxSize?.[0]
    const css = entry.contentRect
    if (css.width === 0 || css.height === 0) return
    let width = Math.round(css.width * devicePixelRatio)
    let height = Math.round(css.height * devicePixelRatio)
    // La medida exacta evita bordes borrosos, pero el modo móvil de Chromium la da sin escalar.
    if (box && Math.abs(box.inlineSize - width) <= 2 && Math.abs(box.blockSize - height) <= 2) {
      width = box.inlineSize
      height = box.blockSize
    }
    onSize(width, height, width / css.width)
  })
  try {
    observer.observe(canvas, { box: 'device-pixel-content-box' })
  } catch {
    observer.observe(canvas) // Safari sin device-pixel-content-box
  }
}

/** Etiquetas del eje de frecuencia; omite las que chocarían en pantallas estrechas. */
export function drawFrequencyLabels(ctx: CanvasRenderingContext2D, area: PlotArea): void {
  const { left, top, width, height, ratio } = area
  ctx.textAlign = 'center'
  let used = -Infinity
  for (const [hz, label] of X_LABELS) {
    const shown = hz === MIN_HZ ? '20 Hz' : label
    const half = ctx.measureText(shown).width / 2
    const x = Math.min(ctx.canvas.width - half - ratio, left + hzToUnit(hz) * width)
    if (x - half < used + 8 * ratio) continue
    ctx.fillText(shown, x, top + height + 14 * ratio)
    used = x + half
  }
}

export function markX(mark: Mark, area: PlotArea): number {
  return area.left + hzToUnit(Math.min(MAX_HZ, Math.max(MIN_HZ, mark.hz))) * area.width
}

/** Etiqueta con el número de la marca, centrada en (x, y). */
export function drawBadge(
  ctx: CanvasRenderingContext2D, x: number, y: number, ratio: number, id: number, background: string, text: string, font: string,
): void {
  ctx.font = `600 ${11 * ratio}px ${font}`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const width = Math.max(16 * ratio, ctx.measureText(String(id)).width + 8 * ratio)
  ctx.fillStyle = background
  ctx.beginPath()
  ctx.roundRect(x - width / 2, y - 8 * ratio, width, 16 * ratio, 4 * ratio)
  ctx.fill()
  ctx.fillStyle = text
  ctx.fillText(String(id), x, y + 0.5 * ratio)
}
