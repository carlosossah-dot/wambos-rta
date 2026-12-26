import { loadNumber, saveNumber } from './settings'

/**
 * Panel lateral de marcas y referencias. Recuerda cómo se dejó; al
 * cargar, index.html ya lo abre antes de pintar. En ventanas estrechas el CSS
 * lo muestra siempre, debajo de las gráficas.
 */
export function setupPanel(toggle: HTMLElement): { open(): void } {
  const root = document.documentElement
  const show = (open: boolean) => {
    if (open) root.dataset.panel = 'open'
    else delete root.dataset.panel
    toggle.setAttribute('aria-expanded', String(open))
  }
  const change = (open: boolean) => {
    show(open)
    saveNumber('panel', open ? 1 : null)
  }
  show(loadNumber('panel', 1, 1) !== null)
  toggle.addEventListener('click', () => change(root.dataset.panel !== 'open'))
  return { open: () => change(true) }
}
