import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Rutas relativas: el sitio funciona en la raíz o en una subcarpeta.
  base: './',
  test: { include: ['src/**/*.test.ts'] },
})
