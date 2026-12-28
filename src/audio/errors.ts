export type CaptureErrorCode = 'denied' | 'missing' | 'unavailable' | 'busy' | 'insecure' | 'unplugged' | 'unknown'

export const ERROR_TEXT: Record<CaptureErrorCode, string> = {
  denied: 'El navegador no tiene permiso para usar el micrófono. Permítelo en los ajustes del sitio y vuelve a intentarlo.',
  missing: 'No se encontró ningún micrófono. Conecta uno y vuelve a intentarlo.',
  unavailable: 'El micrófono elegido no está conectado. Conéctalo o elige otro en Configuración.',
  busy: 'No se pudo abrir el micrófono. Puede que otra aplicación lo esté usando.',
  insecure: 'El navegador solo permite el micrófono por HTTPS o en localhost.',
  unplugged: 'Se perdió la conexión con el micrófono. Conéctalo y vuelve a iniciarlo.',
  unknown: 'No se pudo iniciar el audio. Recarga la página y vuelve a intentarlo.',
}

export function errorCode(error: unknown): CaptureErrorCode {
  switch (error instanceof Error || error instanceof DOMException ? error.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'missing'
    case 'NotReadableError':
    case 'AbortError':
      return 'busy'
    default:
      return 'unknown'
  }
}
