/* Solo para esta carpeta: deja abrir el acceso sin internet (muestra el aviso) y evita que aparezca la página del inventario.
 * Primero internet; la copia guardada se usa solo si no hay conexión. El panel de Google no se guarda. */
const CACHE = 'documentos-1', BASE = ['./', 'app.js', 'app.webmanifest', 'icono-192.png', 'icono-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(BASE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('documentos-') && x !== CACHE).map(x => caches.delete(x)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return;
  e.respondWith(fetch(r).catch(async () => {
    const c = await caches.open(CACHE);
    return (await c.match(r, { ignoreSearch: true })) || (r.mode === 'navigate' && await c.match('./')) || Response.error();
  }));
});
