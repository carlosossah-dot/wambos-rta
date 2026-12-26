/**
 * Ventana de ajustes. Se abre sin bloquear la página, para poder ver y tocar
 * las gráficas mientras se cambian.
 */
export function setupSettingsWindow(dialog: HTMLDialogElement, toggle: HTMLElement, close: HTMLElement): void {
  const sync = () => toggle.setAttribute('aria-expanded', String(dialog.open))
  toggle.addEventListener('click', () => {
    if (dialog.open) return dialog.close()
    dialog.show()
    sync()
  })
  close.addEventListener('click', () => dialog.close())
  // Al no ser modal, el navegador no la cierra con Escape.
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    event.preventDefault()
    dialog.close()
  })
  dialog.addEventListener('close', () => {
    sync()
    // Si el foco se quedó sin sitio, vuelve al botón que la abre.
    if (document.activeElement === document.body) toggle.focus()
  })
}
