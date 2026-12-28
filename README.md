# Wambos RTA

Analizador de espectro de audio en tiempo real (RTA) para el navegador. Analiza el micrófono en el propio equipo: no graba ni envía audio.

## Usarla sin conexión

Es una app web instalable. Ábrela una vez con internet hasta que abajo ponga «Lista para usarse sin conexión».

- **iPhone y iPad:** en Safari, Compartir > Añadir a pantalla de inicio.
- **Android y ordenador:** botón **Instalar app**, o la opción de instalar del menú del navegador.

Las versiones nuevas se descargan solas, pero no se activan hasta pulsar **Actualizar** o cerrar y volver a abrir la app. Mientras mide, mantiene la pantalla encendida; con el móvil bloqueado o en otra app, la captura puede detenerse.

## Desarrollo

```bash
npm install
npm run dev      # abre http://localhost:5173
npx vitest run   # pruebas del DSP y de la captura
npm run build    # compila en dist/
npm run e2e      # revisa dist/ en Edge (CHANNEL=chrome para usar Chrome)
```

Ejecuta `npm run build` antes de `npm run e2e`.

## Publicar

Cada cambio en `main` se publica solo en GitHub Pages si pasan las pruebas de cálculo y las de navegador.

`dist/` es un sitio estático con rutas relativas: funciona en la raíz de un dominio o en una subcarpeta. Súbelo a cualquier alojamiento estático (Cloudflare Pages, Netlify, GitHub Pages) con `npm run build` como comando y `dist` como carpeta de salida. **Tiene que servirse por HTTPS**: sin él, el navegador bloquea el micrófono.

Los ajustes (micrófono y canal, vista, tipo de espectro, ponderación, picos, suavizado, FFT, duración, colores y tema) se conservan en el navegador.

## Configuración, marcas y referencias

**Configuración**, arriba a la derecha, abre una ventana con la vista, el tema y los ajustes de las gráficas. No bloquea la página: puedes ver el efecto de cada cambio y seguir usando las gráficas. Se cierra con la X, con Escape o con el mismo botón. En el móvil ocupa toda la pantalla.

**Marcas y referencias** abre u oculta un panel lateral con las dos listas. Al principio está cerrado; después se recuerda cómo se dejó. Pulsar una marca en la gráfica también lo abre. En el móvil y en ventanas de menos de 900 px no hay panel: las listas aparecen debajo de las gráficas.

## Micrófono y canal

En **Configuración > Entrada** se elige el micrófono y, si tiene varios canales, cuál medir. Los nombres aparecen después de iniciar el micrófono por primera vez, y los canales, mientras mide.

- **Mezcla de 1 y 2** promedia los dos primeros canales. Si el micrófono está conectado a uno solo, elige ese canal: la mezcla lo mediría 6 dB más bajo.
- Al cambiar de micrófono, el canal vuelve a la mezcla.
- Si el micrófono elegido no está conectado, la app avisa y no mide con otro.
- En pausa no se puede cambiar la entrada.

## Maximizar

El icono de las dos flechas, en la esquina inferior izquierda de cada gráfica, amplía solo esa gráfica a toda la pantalla. El mismo icono o Escape vuelven a la vista normal. En el iPhone el navegador no permite la pantalla completa: ocupa toda la ventana, y con la app instalada no se ven las barras de Safari.

Maximizada se pueden añadir marcas, tocando la gráfica o con **Marcar** (frecuencia dominante), pero para cambiarles el nombre hay que restaurar. Con el espectrograma maximizado sale también **Ajustar colores**; en el móvil en horizontal, solo su icono. Los avisos, por ejemplo del micrófono, salen encima de la gráfica.

## Marcas

- Clic en el espectro (o Entrar con el cursor puesto): marca una frecuencia.
- Clic en el espectrograma: marca frecuencia y momento. Es más fácil si antes pulsas **Pausar**.
- Con el teclado, en el espectrograma: izquierda y derecha cambian la frecuencia; arriba y abajo, el momento.
- Clic sobre una marca: permite cambiarle el nombre.
- **Quitar** borra una marca; **Recuperar marca** la devuelve, hasta que recargues la página.

El título de **Marcas** y el de **Referencias** minimizan o abren su lista; entre paréntesis se ve cuántas hay.

**Exportar** guarda la lista en un CSV. Las marcas se guardan en el navegador. El audio y el espectrograma no: al detener la captura o recargar se conserva la hora de cada marca, pero ya no su punto en la gráfica.

## Referencias

**Guardar referencia** promedia 3 s de la medida actual (en pausa guarda lo que se ve) y añade su curva a la lista. Caben hasta 6, cada una con su nombre y su color. La casilla la muestra u oculta, y **Comparar** elige con cuál calcula el cursor la diferencia en dB. **Quitar todas** aparece cuando hay dos o más; no se pueden recuperar.

Se guardan en el navegador sin ponderar: la ponderación elegida se aplica a todas las curvas.

Para comparar, usa el mismo suavizado y, en modo detallado, el mismo tamaño de FFT.

## Imagen

**Guardar imagen** (el icono de la flecha hacia abajo, salvo en ventanas muy anchas) crea un PNG con las gráficas visibles, la fecha, las lecturas, los ajustes y las marcas. En el móvil abre el menú de compartir; en el ordenador lo descarga. En pausa lleva la hora de la medida.

## Ajustes de las gráficas

- **Altura:** arrastra el tirador bajo cada gráfica, o usa las flechas arriba y abajo con el tirador enfocado. Doble clic la restablece. Cada vista recuerda sus alturas.
- **Sensibilidad:** el nivel más débil que se ve con color en el espectrograma.
- **Rango de color:** decibelios entre el color más oscuro y el más claro; menos rango da más contraste.
- **Ajustar colores:** elige los dos valores según lo que se ve en ese momento. Cada vez que abres la app se hace solo, a los 2 s de iniciar el micrófono, salvo que antes muevas tú uno de los dos controles.
- **Duración:** el espectrograma muestra 10 s; se puede cambiar a 30 o 60 s.

## Cómo mide

- Ventana Hann, avance de 1024 muestras y FFT de 4096, 8192 o 16384. A 48 kHz son 11,7, 5,9 o 2,9 Hz por bin.
- Un seno de amplitud máxima en el centro de un bin marca 0 dBFS. Entre dos bins, la curva puede quedar hasta 1,4 dB por debajo; la lectura de frecuencia dominante corrige esa diferencia.
- Las bandas de 1/3 de octava usan un filtro Butterworth de orden 6 por banda, con centros en base 10 de 20 Hz a 20 kHz. No dependen del tamaño de FFT y promedian 125 ms como mínimo.
- El suavizado promedia potencia. Los picos esperan 1,5 s y caen 12 dB/s, o se retienen hasta reiniciarlos.
- El espectrograma guarda los últimos 60 s de captura, sin suavizado y con resolución de 0,5 dB. Lo más reciente está arriba.
- Las ponderaciones A y C siguen las curvas de IEC 61672 y se aplican a todas las lecturas; Z no corrige nada. En las bandas se usa el valor del centro de cada una.
- El nivel total suma la energía a partir de 20 Hz, con un filtro que quita lo que hay por debajo: un seno de amplitud máxima da 0 dBFS.
- El nivel es relativo al máximo digital (dBFS). El micrófono no está calibrado, así que **no sirve como sonómetro**.

## Diseño

- Chasis gris y, dentro, gráficas como pantallas más oscuras (en el tema claro, más claras).
- El color se reserva para la señal (curva, picos, marcas y referencias) y el rojo, para la captura. Los controles van en blanco y negro.
- La letra es [B612](https://github.com/polarsys/b612), creada para pantallas de cabina de avión. Va en `src/fonts` para funcionar sin conexión; su licencia (SIL OFL 1.1) está en `public/licencia-fuente-b612.txt`.
- En el móvil, los botones de captura quedan fijos en la parte baja.

## Icono

`design/icono.svg` es el original del icono: el logo de Wambos con «RTA». Los PNG de `public/` salen de él; `favicon.svg` lleva solo el símbolo, porque las letras no se leen a ese tamaño. En `index.html` están los mismos trazos: el logo completo al abrir la app y el símbolo en la cabecera.
