import { loadNumber, saveNumber } from './settings'

/** Sección que se minimiza con el botón de su título. Recuerda cómo se dejó. */
export function setupCollapsible(toggle: HTMLElement, body: HTMLElement): { expand(): void } {
  const key = `collapsed:${body.id}`
  const show = (expanded: boolean) => {
    body.hidden = !expanded
    toggle.setAttribute('aria-expanded', String(expanded))
  }
  const change = (expanded: boolean) => {
    show(expanded)
    saveNumber(key, expanded ? null : 1)
  }
  show(loadNumber(key, 1, 1) === null)
  toggle.addEventListener('click', () => change(Boolean(body.hidden)))
  return { expand: () => void (body.hidden && change(true)) }
}
