/** Contenido de la imagen exportada: gráficas ya dibujadas y textos que las explican. */
export interface Snapshot {
  title: string
  date: string
  /** Datos de la medida, uno por línea; se parten si no caben. */
  details: string[]
  plots: HTMLCanvasElement[]
  marks: { id: number; text: string }[]
}

/** Parte un texto en líneas que quepan en `width`, cortando por espacios. */
export function wrapText(text: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const longer = line ? `${line} ${word}` : word
    if (line && measure(longer) > width) {
      lines.push(line)
      line = word
    } else line = longer
  }
  return [...lines, line]
}

export async function renderSnapshot(snapshot: Snapshot): Promise<Blob | null> {
  const [first] = snapshot.plots
  const style = getComputedStyle(first)
  const color = (name: string) => style.getPropertyValue(name).trim()
  // Las gráficas se copian píxel a píxel; los textos siguen su misma densidad.
  const ratio = first.width / first.clientWidth
  const px = (css: number) => Math.round(css * ratio)
  const font = (size: number, weight = 400) => `${weight} ${size * ratio}px ${style.fontFamily}`
  const pad = px(16)
  const inner = first.width

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')!
  const wrap = (text: string, width: number) => wrapText(text, width, (t) => ctx.measureText(t).width)
  ctx.font = font(14)
  const details = snapshot.details.flatMap((text) => wrap(text, inner))
  const badge = px(28)
  const marks = snapshot.marks.map((mark) => ({ id: mark.id, lines: wrap(mark.text, inner - badge - px(10)) }))

  const line = px(20)
  const gap = px(12)
  const header = px(26) + line + details.length * line + gap
  const plots = snapshot.plots.reduce((sum, plot) => sum + plot.height + gap, 0)
  const list = marks.reduce((sum, mark) => sum + mark.lines.length * line + px(6), 0)
  canvas.width = inner + 2 * pad
  canvas.height = pad + header + plots + list + pad - (list ? 0 : gap)

  ctx.fillStyle = color('--bg')
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.textBaseline = 'middle'
  let y = pad
  ctx.fillStyle = color('--text')
  ctx.font = font(18, 650)
  ctx.fillText(snapshot.title, pad, y + px(13))
  y += px(26)
  ctx.font = font(14)
  ctx.fillStyle = color('--muted')
  ctx.fillText(snapshot.date, pad, y + line / 2)
  y += line
  ctx.fillStyle = color('--text')
  for (const text of details) {
    ctx.fillText(text, pad, y + line / 2)
    y += line
  }
  y += gap
  for (const plot of snapshot.plots) {
    ctx.fillStyle = color('--surface')
    ctx.beginPath()
    ctx.roundRect(pad, y, inner, plot.height, px(8))
    ctx.fill()
    ctx.drawImage(plot, pad, y)
    y += plot.height + gap
  }
  for (const mark of marks) {
    ctx.fillStyle = color('--mark')
    ctx.beginPath()
    ctx.roundRect(pad, y + px(1), badge, px(18), px(4))
    ctx.fill()
    ctx.fillStyle = color('--on-mark')
    ctx.font = font(13, 600)
    ctx.textAlign = 'center'
    ctx.fillText(String(mark.id), pad + badge / 2, y + line / 2)
    ctx.textAlign = 'left'
    ctx.font = font(14)
    ctx.fillStyle = color('--text')
    for (const text of mark.lines) {
      ctx.fillText(text, pad + badge + px(10), y + line / 2)
      y += line
    }
    y += px(6)
  }
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))
}
