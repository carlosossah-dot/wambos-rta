let wanted = false
let lock: WakeLockSentinel | null = null
let pending = false

/** Mantiene la pantalla encendida mientras haga falta, si el navegador lo permite. */
export function keepAwake(on: boolean): void {
  wanted = on
  void sync()
}

async function sync(): Promise<void> {
  if (pending || !('wakeLock' in navigator)) return
  if (!wanted) {
    void lock?.release()
    lock = null
    return
  }
  if (document.hidden || (lock && !lock.released)) return
  pending = true
  try {
    lock = await navigator.wakeLock.request('screen')
  } catch {
    // Batería baja o sin permiso: la pantalla se apagará como siempre.
    lock = null
  }
  pending = false
  // Pudo detenerse la captura mientras se pedía.
  if (!wanted) void sync()
}

// El sistema lo libera al ocultar la página.
document.addEventListener('visibilitychange', () => void sync())
