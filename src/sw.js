// Service worker: guarda la app completa para usarla sin conexión.
// La compilación sustituye VERSION y FILES (ver vite.config.ts).
const VERSION = '__VERSION__'
const FILES = ['__FILES__']
// Otros proyectos pueden compartir el dominio: solo se tocan las cachés propias.
// 'espectro-' es de la app en su dirección anterior: no se borra, para que siga abriendo.
const PREFIX = 'wambos-rta-'
const CACHE = PREFIX + VERSION

self.addEventListener('install', (event) => {
  // 'reload' evita guardar copias antiguas de la caché HTTP. Si falla un archivo, no se instala nada.
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: 'reload' })))),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith(PREFIX) && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

// La versión nueva espera hasta que la persona acepta: nunca interrumpe una medida.
self.addEventListener('message', (event) => {
  if (event.data === 'activate') self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return
  event.respondWith(
    caches
      .open(CACHE)
      .then((cache) => cache.match(request.mode === 'navigate' ? './' : request, { ignoreSearch: true }))
      .then((cached) => cached ?? fetch(request)),
  )
})
