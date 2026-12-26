/** Número guardado en el navegador, o null si falta, está dañado o fuera de rango. */
export function loadNumber(key: string, min: number, max: number): number | null {
  try {
    const text = localStorage.getItem(key)
    const value = Number(text)
    return text !== null && text !== '' && value >= min && value <= max ? value : null
  } catch {
    return null // almacenamiento bloqueado
  }
}

/** Guarda un número; null lo borra. */
export function saveNumber(key: string, value: number | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, String(value))
  } catch {
    // Sin almacenamiento, el ajuste dura hasta recargar.
  }
}
