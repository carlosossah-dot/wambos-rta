/** Evento de Chromium para instalar desde un botón; no está en los tipos estándar. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>
}

interface PwaHandlers {
  /** La app ya está guardada y puede abrirse sin conexión. */
  onOfflineReady(): void
  /** Hay una versión nueva descargada; `apply` la activa y recarga. */
  onUpdate(apply: () => void): void
  /** Se puede instalar con un botón (`install`) o, en iPhone y iPad, a mano (null). */
  onInstallable(install: (() => Promise<void>) | null): void
  onInstalled(): void
}

export function setupPwa(handlers: PwaHandlers): void {
  setupInstall(handlers)
  // En desarrollo, una copia guardada ocultaría los cambios.
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    registerWorker(handlers).catch(() => {
      // Sin service worker la app funciona igual, pero solo con conexión.
    })
  }
}

async function registerWorker({ onOfflineReady, onUpdate }: PwaHandlers): Promise<void> {
  const container = navigator.serviceWorker
  const registration = await container.register('./sw.js', { updateViaCache: 'none' })
  const offer = () => {
    // Sin controlador es la primera instalación, no una actualización.
    if (!registration.waiting || !container.controller) return
    onUpdate(() => {
      const { waiting } = registration
      // Otra pestaña pudo activarla ya.
      if (!waiting) return location.reload()
      container.addEventListener('controllerchange', () => location.reload(), { once: true })
      waiting.postMessage('activate')
    })
  }
  offer()
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed') offer()
    })
  })
  // Una app instalada puede pasar días abierta: se comprueba al volver a ella.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) registration.update().catch(() => {}) // sin conexión
  })
  await container.ready
  onOfflineReady()
}

function setupInstall({ onInstallable, onInstalled }: PwaHandlers): void {
  if (matchMedia('(display-mode: standalone)').matches) return
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    onInstallable(async () => {
      await (event as InstallPromptEvent).prompt()
    })
  })
  window.addEventListener('appinstalled', onInstalled)
  // El iPad se presenta como Mac, pero con pantalla táctil.
  const ios = /iPhone|iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  if (ios) onInstallable(null)
}
