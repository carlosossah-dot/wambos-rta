# Wambos RTA: analizador de espectro de audio para navegador web
- TypeScript estricto y Vite, sin framework de interfaz
- DSP en src/dsp (sin DOM ni Web Audio)
- Pruebas: npx vitest run; compilación: npm run build
- Revisar la app con Playwright después de cada cambio visual
- En el AudioWorklet: sin reservas de memoria ni logs
- Una fase por sesión; commit solo con compilación y pruebas en verde
