import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { minifySync, type Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const minifyJs = (name: string, code: string): string => {
  const { code: result, errors } = minifySync(name, code, { module: true })
  if (errors.length > 0) throw new Error(`No se pudo compactar ${name}: ${errors[0].message}`)
  return result
}

/** Compacta lo que Vite publica tal cual: la página, el manifiesto y el código del hilo de audio. */
function compact(name: string, text: string): string {
  if (name.endsWith('.webmanifest')) return JSON.stringify(JSON.parse(text))
  if (name.endsWith('.js')) return minifyJs(name, text)
  return text
    .replace(/<!--[^]*?-->/g, '')
    .replace(/(<script>)([^]*?)(<\/script>)/g, (_, open, code, close) => open + minifyJs('inline.js', code).trim() + close)
    // Un salto de línea vale lo mismo que la sangría: no cambia el espacio entre elementos.
    .replace(/\s*\n\s*/g, '\n')
}

/** Mete el CSS en la página: así se pinta sin esperar a otra descarga. */
function inlineCss(outDir: string): void {
  const page = join(outDir, 'index.html')
  const html = readFileSync(page, 'utf8').replace(/<link rel="stylesheet"[^>]*href="\.\/(assets\/[^"]+\.css)"[^>]*>/, (_, file) => {
    const css = readFileSync(join(outDir, file), 'utf8').trim()
    rmSync(join(outDir, file))
    // Las fuentes están junto al CSS, en assets/.
    return `<style>${css.replaceAll('url(./', 'url(./assets/')}</style>`
  })
  if (!html.includes('<style>')) throw new Error('No se encontró el CSS de la página')
  writeFileSync(page, html)
}

/** El sistema guarda los iconos al instalar, y la licencia no hace falta para medir. */
const ONLINE_ONLY = /\.png$|\.txt$/

/** Genera dist/sw.js con la lista de archivos y una versión que cambia solo si cambia el contenido. */
function offline(): Plugin {
  let outDir = ''
  return {
    name: 'espectro-offline',
    apply: 'build',
    configResolved(config) {
      outDir = join(config.root, config.build.outDir)
    },
    closeBundle() {
      inlineCss(outDir)
      const template = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8')
      const hash = createHash('sha256').update(template)
      const files = readdirSync(outDir, { recursive: true, encoding: 'utf8' })
        .filter((file) => statSync(join(outDir, file)).isFile())
        .map((file) => file.replaceAll('\\', '/'))
        .filter((file) => file !== 'sw.js')
        .sort()
      for (const file of files.filter((name) => /\.html$|\.webmanifest$|capture-processor.*\.js$/.test(name))) {
        const path = join(outDir, file)
        writeFileSync(path, compact(file, readFileSync(path, 'utf8')))
      }
      for (const file of files) hash.update(file).update(readFileSync(join(outDir, file)))
      const urls = files.filter((file) => !ONLINE_ONLY.test(file)).map((file) => (file === 'index.html' ? './' : `./${file}`))
      writeFileSync(
        join(outDir, 'sw.js'),
        minifyJs(
          'sw.js',
          template.replace("'__VERSION__'", `'${hash.digest('hex').slice(0, 12)}'`).replace("['__FILES__']", JSON.stringify(urls)),
        ),
      )
    },
  }
}

export default defineConfig({
  // Rutas relativas: el sitio funciona en la raíz o en una subcarpeta.
  base: './',
  // Se muestra al pie, para saber qué versión tiene cada dispositivo.
  define: { __BUILD_TIME__: Date.now() },
  // Hay un solo módulo: no hace falta el código que precarga los demás.
  build: { modulePreload: { polyfill: false } },
  plugins: [offline()],
  test: { include: ['src/**/*.test.ts'] },
})
