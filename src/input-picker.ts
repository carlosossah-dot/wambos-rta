import type { EngineState, InputChoice } from './audio/engine'

const STORAGE_KEY = 'wambos-rta-input'
const DEFAULT: InputChoice = { id: '', label: '', channel: 0 }

/** Lee lo guardado; si falta o está dañado, el micrófono predeterminado y la mezcla. */
export function parseInput(text: string | null): InputChoice {
  try {
    const { id, label, channel } = JSON.parse(text ?? '') as Record<string, unknown>
    if (typeof id !== 'string' || typeof label !== 'string') return { ...DEFAULT }
    return { id, label, channel: Number.isInteger(channel) && (channel as number) > 0 ? (channel as number) : 0 }
  } catch {
    return { ...DEFAULT }
  }
}

function load(): InputChoice {
  try {
    return parseInput(localStorage.getItem(STORAGE_KEY))
  } catch {
    return { ...DEFAULT } // almacenamiento bloqueado
  }
}

interface Elements {
  device: HTMLSelectElement
  channel: HTMLSelectElement
  info: HTMLElement
}

/** Listas de micrófono y canal. Avisa por `onDevice` y `onChannel` de lo que elige la persona. */
export class InputPicker {
  readonly choice = load()
  private readonly ui: Elements
  private devices: MediaDeviceInfo[] = []
  private channels = 0
  private state: EngineState = { kind: 'idle' }
  private refreshes = 0

  constructor(ui: Elements, onDevice: () => void, onChannel: () => void) {
    this.ui = ui
    ui.device.addEventListener('change', () => {
      const { value, selectedOptions } = ui.device
      // El canal era del otro micrófono: en este puede no llevar señal.
      Object.assign(this.choice, { id: value, label: value === '' ? '' : selectedOptions[0].text, channel: 0 })
      this.save()
      this.render()
      onDevice()
    })
    ui.channel.addEventListener('change', () => {
      this.choice.channel = Number(ui.channel.value)
      this.save()
      onChannel()
    })
    navigator.mediaDevices?.addEventListener('devicechange', () => void this.refresh())
    this.render()
    void this.refresh()
  }

  setState(state: EngineState, paused: boolean): void {
    const started = state.kind === 'running' && this.state !== state
    this.state = state
    if (state.kind !== 'running') this.channels = 0
    // Cambiar de entrada exige audio nuevo y borraría la gráfica congelada.
    this.ui.device.disabled = paused
    if (started && this.choice.id !== '' && state.device.id !== '' && state.device.id !== this.choice.id) {
      // Se encontró por el nombre: el navegador le había cambiado el identificador.
      this.choice.id = state.device.id
      this.save()
    }
    this.render()
    this.ui.channel.disabled = paused || this.channels < 2
    // Los nombres solo se conocen una vez concedido el permiso.
    if (started) void this.refresh()
  }

  setChannels(count: number): void {
    this.channels = count
    this.render()
    this.ui.channel.disabled = this.ui.device.disabled || count < 2
  }

  private async refresh(): Promise<void> {
    const turn = ++this.refreshes
    try {
      const all = (await navigator.mediaDevices?.enumerateDevices()) ?? []
      if (turn !== this.refreshes) return
      // Chrome repite el predeterminado con estos identificadores.
      this.devices = all.filter((d) => d.kind === 'audioinput' && !['', 'default', 'communications'].includes(d.deviceId))
      this.render()
    } catch {
      // Sin lista queda el predeterminado.
    }
  }

  private render(): void {
    const { choice, channels, devices, state, ui } = this
    const options = [new Option('Predeterminado del sistema', '')]
    devices.forEach((d, i) => options.push(new Option(d.label || `Micrófono ${i + 1}`, d.deviceId)))
    if (choice.id !== '' && !devices.some((d) => d.deviceId === choice.id)) {
      // Sin permiso no hay nombres, y no se puede saber si está conectado.
      const known = devices.some((d) => d.label !== '')
      options.push(new Option(`${choice.label || 'Micrófono elegido'}${known ? ' (no conectado)' : ''}`, choice.id))
    }
    fill(ui.device, options, choice.id)

    const names = channels === 1 ? ['Mono'] : ['Mezcla de 1 y 2', ...Array.from({ length: channels }, (_, i) => `Canal ${i + 1}`)]
    if (channels === 0 && choice.channel > 0) fill(ui.channel, [new Option(`Canal ${choice.channel}`, String(choice.channel))], String(choice.channel))
    else fill(ui.channel, names.map((name, i) => new Option(name, String(i))), String(choice.channel < names.length ? choice.channel : 0))

    ui.info.textContent =
      state.kind === 'running'
        ? `En uso: ${state.device.label || 'micrófono sin nombre'}.`
        : devices.some((d) => d.label !== '')
          ? 'Los canales se muestran al iniciar el micrófono.'
          : 'Inicia el micrófono para ver los disponibles y sus canales.'
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.choice))
    } catch {
      // Sin almacenamiento, la elección dura hasta recargar.
    }
  }
}

/** Cambia las opciones solo si son otras: rehacerlas cerraría una lista desplegada. */
function fill(select: HTMLSelectElement, options: HTMLOptionElement[], value: string): void {
  const same = options.length === select.options.length &&
    options.every((o, i) => o.value === select.options[i].value && o.text === select.options[i].text)
  if (!same) select.replaceChildren(...options)
  select.value = value
}
