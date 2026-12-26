import processorUrl from './capture-processor.js?url&no-inline'
import { errorCode, type CaptureErrorCode } from './errors'

export type EngineState =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'running'; sampleRate: number; activeFilters: string[] }
  | { kind: 'error'; code: CaptureErrorCode }

export const BLOCK_SIZE = 1024
const POOL_SIZE = 16

const FILTERS = {
  echoCancellation: 'cancelación de eco',
  noiseSuppression: 'reducción de ruido',
  autoGainControl: 'ganancia automática',
} as const

interface Session {
  context: AudioContext
  stream?: MediaStream
  node?: AudioWorkletNode
}

export class AudioEngine {
  private session: Session | null = null
  private readonly onState: (state: EngineState) => void
  private readonly onBlock: (samples: Float32Array, gap: boolean) => void

  constructor(onState: (state: EngineState) => void, onBlock: (samples: Float32Array, gap: boolean) => void) {
    this.onState = onState
    this.onBlock = onBlock
  }

  /** Debe llamarse desde un clic: Safari exige crear y reanudar el contexto ahí. */
  async start(): Promise<void> {
    this.release()
    if (!window.isSecureContext || !navigator.mediaDevices) {
      this.onState({ kind: 'error', code: 'insecure' })
      return
    }
    let session: Session | null = null
    try {
      const context = new AudioContext()
      session = this.session = { context }
      this.onState({ kind: 'starting' })
      const resumed = context.resume()
      // Se atiende más abajo; esto evita un rechazo sin gestionar si antes falla otra cosa.
      resumed.catch(() => {})
      const moduleReady = context.audioWorklet.addModule(processorUrl)
      moduleReady.catch(() => {})

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      })
      // Mientras se pedía permiso pudo detenerse la captura.
      if (this.session !== session) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      session.stream = stream
      await Promise.all([resumed, moduleReady])
      if (this.session !== session) return

      const node = new AudioWorkletNode(context, 'capture', {
        channelCount: 1,
        channelCountMode: 'explicit',
        processorOptions: { blockSize: BLOCK_SIZE, poolSize: POOL_SIZE },
      })
      session.node = node
      node.port.onmessage = ({ data }: MessageEvent<{ samples: Float32Array<ArrayBuffer>; gap: boolean }>) => {
        if (this.session !== session) return
        this.onBlock(data.samples, data.gap)
        node.port.postMessage(data.samples, [data.samples.buffer])
      }
      node.onprocessorerror = () => this.fail(session, 'unknown')
      // El procesador no escribe en su salida: conectarlo solo lo mantiene activo, en silencio.
      node.connect(context.destination)

      const track = stream.getAudioTracks()[0]
      track.onended = () => this.fail(session, 'unplugged')
      const settings = track.getSettings()
      const activeFilters = (Object.keys(FILTERS) as (keyof typeof FILTERS)[])
        .filter((key) => settings[key])
        .map((key) => FILTERS[key])
      context.createMediaStreamSource(stream).connect(node)
      this.onState({ kind: 'running', sampleRate: context.sampleRate, activeFilters })
    } catch (error) {
      if (session === null) this.onState({ kind: 'error', code: errorCode(error) })
      else this.fail(session, errorCode(error))
    }
  }

  stop(): void {
    this.release()
    this.onState({ kind: 'idle' })
  }

  /** iOS suspende el audio con una llamada o al bloquear; se reintenta al volver. */
  resume(): void {
    const context = this.session?.context
    if (context && context.state !== 'running') context.resume().catch(() => {})
  }

  private fail(session: Session | null, code: CaptureErrorCode): void {
    // Una sesión ya reemplazada no debe tocar el estado de la actual.
    if (this.session !== session) return
    this.release()
    this.onState({ kind: 'error', code })
  }

  private release(): void {
    const session = this.session
    if (!session) return
    this.session = null
    session.stream?.getTracks().forEach((track) => {
      track.onended = null
      track.stop()
    })
    session.node?.port.postMessage(null)
    session.node?.disconnect()
    session.context.close().catch(() => {})
  }
}
