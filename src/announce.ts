/** Avisa a los lectores de pantalla de cambios que en la página solo se ven. */
export function announce(text: string): void {
  document.getElementById('announcer')!.textContent = text
}
