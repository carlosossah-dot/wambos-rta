import processorUrl from './capture-processor.js?url&no-inline'
import { errorCode, type CaptureErrorCode } from './errors'

export type EngineState =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'running'; sampleRate: number; activeFilters: string[]; device: { id: string; label: string } }
  | { kind: 'error'; code: CaptureErrorCode }

/** Entrada elegida. Sin `id`, la predeterminada; canal 0, la mezcla de los dos primeros. */
export interface InputChoice {
  id: string
  label: string
  channel: number
}

export const BLOCK_SIZE = 1024
const POOL_SIZE = 16

const FILTERS = {
  echoCancellation: 'cancelación de eco',
  noiseSuppression: 'reducción de ruido',
  autoGainControl: 'ganancia automática',
} as const

/** Se piden todos los canales que tenga: el navegador da los que pueda. */
const MAX_CHANNELS = 32

const open = (id: string) =>
  navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      channelCount: { ideal: MAX_CHANNELS },
      ...(id && { deviceId: { exact: id } }),
    },
  })

const stopTracks = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop())

/** El micrófono elegido no está: no se mide con otro sin decirlo. */
class UnavailableError extends Error {}

/** Abre el micrófono elegido. Algunos navegadores cambian los identificadores: entonces se busca por el nombre. */
async function openInput({ id, label }: InputChoice, active: () => boolean): Promise<MediaStream> {
  try {
    return await open(id)
  } catch (error) {
    if (id === '' || !(error instanceof Error) || !['OverconstrainedError', 'NotFoundError'].includes(error.name)) throw error
  }
  // Los nombres solo se ven con el permiso concedido, y para pedirlo hay que abrir alguno.
  const other = await open('')
  let found: MediaDeviceInfo | undefined
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    found = devices.find((d) => d.kind === 'audioinput' && label !== '' && d.label === label)
  } finally {
    if (!found || other.getAudioTracks()[0].getSettings().deviceId !== found.deviceId) stopTracks(other)
  }
  if (!found) throw new UnavailableError()
  // Si ya se detuvo la captura, no se vuelve a abrir nada: quien llama cierra lo que reciba.
  if (other.active || !active()) return other
  return open(found.deviceId)
}

interface Session {
  context: AudioContext
  stream?: MediaStream
  node?: AudioWorkletNode
}

export class AudioEngine {
  private session: Session | null = null
  private readonly onState: (state: EngineState) => void
  private readonly onBlock: (samples: Float32Array, gap: boolean) => void
  private readonly onChannels: (count: number) => void

  constructor(
    onState: (state: EngineState) => void,
    onBlock: (samples: Float32Array, gap: boolean) => void,
    /** Canales que entrega el micrófono; se sabe un instante después de empezar. */
    onChannels: (count: number) => void,
  ) {
    this.onChannels = onChannels
    this.onState = onState
    this.onBlock = onBlock
  }

  /** Debe llamarse desde un clic: Safari exige crear y reanudar el contexto ahí. */
  async start(input: InputChoice): Promise<void> {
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

      const stream = await openInput(input, () => this.session === session)
      // Mientras se pedía permiso pudo detenerse la captura.
      if (this.session !== session) {
        stopTracks(stream)
        return
      }
      session.stream = stream
      await Promise.all([resumed, moduleReady])
      if (this.session !== session) return

      const node = new AudioWorkletNode(context, 'capture', {
        // Llegan todos los canales, sin mezclar: elige el procesador.
        channelCountMode: 'max',
        processorOptions: { blockSize: BLOCK_SIZE, poolSize: POOL_SIZE, channel: input.channel },
      })
      session.node = node
      node.port.onmessage = ({ data }: MessageEvent<{ samples: Float32Array<ArrayBuffer>; gap: boolean } | { channels: number }>) => {
        if (this.session !== session) return
        if ('channels' in data) return this.onChannels(data.channels)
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
      this.onState({
        kind: 'running', sampleRate: context.sampleRate, activeFilters,
        device: { id: settings.deviceId ?? '', label: track.label },
      })
    } catch (error) {
      const code = error instanceof UnavailableError ? 'unavailable' : errorCode(error)
      if (session === null) this.onState({ kind: 'error', code })
      else this.fail(session, code)
    }
  }

  stop(): void {
    this.release()
    this.onState({ kind: 'idle' })
  }

  /** Cambia de canal sin reiniciar la captura. */
  setChannel(channel: number): void {
    this.session?.node?.port.postMessage(channel)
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
