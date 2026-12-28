/* Acceso instalable al panel de documentos. No guarda ni pide datos: solo abre el panel, que pide el código personal. */
(function () {
  var entrar = document.getElementById('entrar'), bot = document.getElementById('instalar'), nota = document.getElementById('nota'), aviso = null;
  var app = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function decir(t) { nota.textContent = t; nota.hidden = !t; }
  function abrir() { if (navigator.onLine === false) { decir('No hay internet. El panel se abrirá cuando vuelva la conexión.'); return; } location.assign(entrar.href); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function (e) { console.warn('Sin modo aplicación: ' + e.message); });
  if (app) {   // abierta desde el ícono: directo al panel
    var volvio = (performance.getEntriesByType('navigation')[0] || {}).type === 'back_forward';
    if (!volvio) abrir();
    addEventListener('online', abrir);
    return;
  }
  var iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (iphone) decir('Para dejar el ícono en la pantalla: toca Compartir y luego «Agregar a inicio».');
  else setTimeout(function () { if (!aviso && nota.hidden) decir('¿No tienes el ícono? En Chrome, abre el menú ⋮ y busca la opción de instalar o agregar a la pantalla principal.'); }, 3000);
  addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); aviso = e; bot.hidden = false; decir(''); });
  bot.addEventListener('click', function () { if (!aviso) return; aviso.prompt(); aviso.userChoice.then(function () { aviso = null; bot.hidden = true; }); });
  addEventListener('appinstalled', function () { bot.hidden = true; decir('Listo. Busca el ícono «Documentos» en este equipo.'); });
})();
