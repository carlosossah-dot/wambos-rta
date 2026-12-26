import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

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
      const template = readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8')
      const hash = createHash('sha256').update(template)
      const files = readdirSync(outDir, { recursive: true, encoding: 'utf8' })
        .filter((file) => statSync(join(outDir, file)).isFile())
        .map((file) => file.replaceAll('\\', '/'))
        .filter((file) => file !== 'sw.js')
        .sort()
      for (const file of files) hash.update(file).update(readFileSync(join(outDir, file)))
      const urls = files.map((file) => (file === 'index.html' ? './' : `./${file}`))
      writeFileSync(
        join(outDir, 'sw.js'),
        template.replace("'__VERSION__'", `'${hash.digest('hex').slice(0, 12)}'`).replace("['__FILES__']", JSON.stringify(urls)),
      )
    },
  }
}

export default defineConfig({
  // Rutas relativas: el sitio funciona en la raíz o en una subcarpeta.
  base: './',
  // Se muestra al pie, para saber qué versión tiene cada dispositivo.
  define: { __BUILD_TIME__: Date.now() },
  plugins: [offline()],
  test: { include: ['src/**/*.test.ts'] },
})
