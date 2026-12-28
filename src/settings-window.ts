/** Pantalla de teléfono, en vertical u horizontal. Igual que en style.css. */
const PHONE = '(max-width: 640px), (max-height: 500px) and (pointer: coarse)'

/**
 * Ventana de ajustes. En pantallas grandes no bloquea la página, para poder ver
 * y tocar las gráficas mientras se cambian; en el teléfono la ocupa entera, y
 * lo que queda tapado (`covered`) no debe recibir el foco.
 */
export function setupSettingsWindow(
  dialog: HTMLDialogElement, toggle: HTMLElement, close: HTMLElement, covered: HTMLElement[],
): void {
  const phone = matchMedia(PHONE)
  const sync = () => {
    toggle.setAttribute('aria-expanded', String(dialog.open))
    for (const element of covered) element.inert = dialog.open && phone.matches
  }
  toggle.addEventListener('click', () => {
    if (dialog.open) return dialog.close()
    dialog.show()
    sync()
  })
  phone.addEventListener('change', () => dialog.open && sync())
  close.addEventListener('click', () => dialog.close())
  // Al no ser modal, el navegador no la cierra con Escape.
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    dialog.close()
  })
  dialog.addEventListener('close', () => {
    sync()
    // Si el foco se quedó sin sitio (o en la ventana ya oculta), vuelve al botón que la abre.
    const focused = document.activeElement
    if (focused === document.body || dialog.contains(focused)) toggle.focus()
  })
}
