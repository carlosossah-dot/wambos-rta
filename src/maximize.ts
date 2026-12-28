/**
 * Botón de cada gráfica que la amplía, solo a ella, a toda la ventana y, si el
 * navegador lo permite, a toda la pantalla. Safari en iPhone solo lo permite
 * con vídeos: ahí queda en la ventana.
 *
 * `askingPermission` dice si el navegador puede estar pidiendo el micrófono: en
 * Android ese aviso saca de la pantalla completa, pero la gráfica sigue ampliada.
 */
export function setupMaximize(
  boxes: HTMLElement[], covered: HTMLElement[], askingPermission: () => boolean,
): { readonly active: boolean } {
  const root = document.documentElement
  let current: HTMLElement | null = null
  const show = (next: HTMLElement | null) => {
    current = next
    root.toggleAttribute('data-maximized', current !== null)
    // Lo que queda tapado no debe recibir el foco.
    for (const element of covered) element.inert = current !== null
    for (const box of boxes) {
      box.classList.toggle('maximized', box === current)
      const button = box.querySelector<HTMLElement>('.maximize')!
      button.title = `${box === current ? 'Restaurar' : 'Maximizar'} ${box.dataset.name}`
      button.setAttribute('aria-label', button.title)
    }
  }
  const leaveFullscreen = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  }
  const enter = (box: HTMLElement) => {
    show(box)
    // Si se restaura antes de que el navegador responda, hay que deshacerlo.
    root.requestFullscreen?.().then(() => current || leaveFullscreen(), () => {})
  }
  const exit = () => {
    if (!current) return
    show(null)
    leaveFullscreen()
  }
  for (const box of boxes) {
    box.querySelector('.maximize')!.addEventListener('click', () => (current ? exit() : enter(box)))
  }
  show(null)
  // Escape o el gesto de volver salen de la pantalla completa sin pasar por el botón.
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && !askingPermission()) exit()
  })
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) exit()
  })
  return {
    get active() {
      return current !== null
    },
  }
}
