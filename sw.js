/* 0.22.0: aplicación instalable. Guarda la página para abrirla sin internet.
 * Siempre intenta primero la versión de internet (así cada publicación llega al tiro) y usa la copia guardada solo si no hay conexión.
 * Nunca toca los pedidos al servidor de Google (otro dominio) ni los envíos (POST): de eso se encarga la cola de la página. */
const CACHE = 'inventario-0.24.0';
const BASE = ['./', 'index.html', 'panel.html', 'recipientes.html', 'css/app.css', 'js/balanza.js', 'js/comun.js', 'js/pesaje.js', 'js/panel.js', 'js/recipientes.js',
  'img/logo.png', 'img/logo-marca.png', 'img/icono-192.png', 'manifest-pesaje.webmanifest', 'manifest-panel.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(BASE.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('inventario-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;   // servidor de Google y envíos: directo, sin tocar
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try {
      const resp = await fetch(r);
      if (resp.ok) c.put(r, resp.clone());
      return resp;
    } catch (err) {
      // sin internet: la misma dirección guardada, o la misma sin el ?v= (versión anterior de la página)
      return (await c.match(r)) || (await c.match(r, { ignoreSearch: true })) || (r.mode === 'navigate' && await c.match('index.html')) || Response.error();
    }
  })());
});
