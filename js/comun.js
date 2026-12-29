/**
 * Funciones comunes: configuración del equipo, llamadas al servidor, sesión, acceso con PIN y avisos.
 */
const CC = (() => {
  const PAG_VER = '0.25.0';  // versión de la página (debe coincidir con ?v= en los .html)
  const CFG_KEY = 'cc_cfg', SES_KEY = 'cc_ses', SES_MIN = 30;

  /* ---------- utilidades ---------- */
  const $ = (s, el = document) => el.querySelector(s);
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const g = (n, dec = 2) => n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString('es-CL', { minimumFractionDigits: dec, maximumFractionDigits: dec });
  // Productos por unidades (conteo): accesorios y unitarios. Su cantidad va en neto_g, sin tara.
  const esU = r => String((r && r.medida) || '').toUpperCase() === 'UNIDADES';
  const cant = (n, u, dec = 2) => n === null || n === undefined || n === '' ? '—' : u ? Number(n).toLocaleString('es-CL', { maximumFractionDigits: 0 }) + ' u' : g(n, dec) + ' g';
  const fecha = iso => { if (!iso) return '—'; const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); };
  const diasDesde = iso => iso ? Math.floor((Date.now() - new Date(iso)) / 864e5) : null;

  /* ---------- configuración del equipo ---------- */
  const cfg = () => { try { return JSON.parse(localStorage.getItem(CFG_KEY)) || null; } catch (e) { return null; } };
  const guardarCfg = c => localStorage.setItem(CFG_KEY, JSON.stringify(c));

  /* ---------- servidor (real o demostración) ---------- */
  let demoListo = null;
  function cargarScript(src) {
    return new Promise((ok, err) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => err(new Error('No se pudo cargar ' + src)); document.head.appendChild(s); });
  }
  async function prepararDemo() {
    if (!demoListo) demoListo = (async () => {
      await cargarScript('js/gas-mock.js');
      await cargarScript('apps-script/Code.js');
      // Si la demostración guardada es de una versión anterior, se reinicia con datos nuevos
      if (localStorage.getItem('cc_demo_ver') !== VERSION) {
        GasDemo.reset();
        ['cc_cola', 'cc_proc_activo', 'cc_rechazados'].forEach(k => localStorage.removeItem(k));
        Object.keys(localStorage).filter(k => k.startsWith('cc_estado_')).forEach(k => localStorage.removeItem(k));
        sessionStorage.clear();
        localStorage.setItem('cc_demo_ver', VERSION);
      }
      if (!PropertiesService.getScriptProperties().getProperty('TOKEN_EQUIPO')) {
        setup(); cargarDatosDemo();
        // Ejemplos de productos por unidades (solo en la demostración)
        ['Encendedor', 'Papelillos', 'Grinder'].forEach(p => crearRecipiente_({ producto: p, categoria: 'Accesorios (ejemplo)', sucursal_id: 'VIT', medida: 'UNIDADES' }, 'DEMO'));
        const adm = tabla_('Trabajadoras').find(t => t.rol === 'ADMIN');
        actualizar_('Trabajadoras', adm._fila, { pin_hash: hashPin_(adm.id, '0000') });
      }
      const c = cfg(); c.token = PropertiesService.getScriptProperties().getProperty('TOKEN_EQUIPO'); guardarCfg(c);
    })();
    return demoListo;
  }

  async function llamar(accion, datos, conUsuario = true, cred = null) {
    if (!cfg()) throw new Error('Equipo sin configurar');
    if (cfg().url === 'demo') await prepararDemo();
    const c = cfg();
    const req = { accion, token: c.token, datos };
    // 0.21.0: el PIN solo viaja al entrar; después se usa la llave temporal que entrega el servidor
    if (cred) { req.usuario = cred.usuario; if (cred.sesion) req.sesion = cred.sesion; else req.pin = cred.pin; }
    else if (conUsuario) { const s = sesion(); if (!s) throw Object.assign(new Error('Sesión expirada'), { codigo: 'SESION' }); req.usuario = s.id; if (s.sesion) req.sesion = s.sesion; else req.pin = s.pin; tocarSesion(); }
    let res;
    if (c.url === 'demo') { await prepararDemo(); res = GasDemo.call(req); }
    else {
      let r;
      try { r = await fetch(c.url, { method: 'POST', body: JSON.stringify(req), headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow' }); }
      catch (e) { throw Object.assign(new Error('Sin conexión con el servidor. Revise internet.'), { codigo: 'RED' }); }
      try { res = await r.json(); } catch (e) { throw new Error('Respuesta inválida del servidor (¿URL correcta?)'); }
    }
    if (!res.ok) {
      if ((res.codigo === 'PIN' || res.codigo === 'SESION') && conUsuario && !cred) cerrarSesion();
      throw Object.assign(new Error(res.error || 'Error'), { codigo: res.codigo });
    }
    return res;
  }

  /* ---------- sesión ---------- */
  function sesion() {
    try {
      const s = JSON.parse(sessionStorage.getItem(SES_KEY));
      if (s && Date.now() - s.t <= SES_MIN * 60000) return s;
      sessionStorage.removeItem(SES_KEY);
      // 0.24.0: sesión mantenida en este equipo (la autoriza el servidor); dura aunque se cierre la aplicación
      const f = JSON.parse(localStorage.getItem(SES_KEY));
      return f && f.fija && f.sesion ? f : null;
    } catch (e) { return null; }
  }
  function tocarSesion() { const s = sesion(); if (s && !s.fija) { s.t = Date.now(); sessionStorage.setItem(SES_KEY, JSON.stringify(s)); } }
  function cerrarSesion() { sessionStorage.removeItem(SES_KEY); localStorage.removeItem(SES_KEY); }
  /** Botón Salir: una sesión mantenida se anula también en el servidor (sin internet, igual se cierra en este equipo). */
  async function salir() {
    const s = sesion(); cerrarSesion();
    if (s && s.fija) await Promise.race([llamar('salir', {}, true, { usuario: s.id, sesion: s.sesion }).catch(() => {}), new Promise(r => setTimeout(r, 4000))]);
    location.reload();
  }

  /* ---------- avisos y ventanas ---------- */
  function aviso(texto, tipo = '', ms = 3500) {
    let box = $('#toasts'); if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
    const t = document.createElement('div'); t.className = 'toast ' + tipo; t.textContent = texto; t.setAttribute('role', 'status');
    box.appendChild(t); setTimeout(() => t.remove(), ms);
  }
  /** Abre una ventana. html = contenido; devuelve {el, cerrar}. */
  function ventana(titulo, html, { alCerrar } = {}) {
    const m = document.createElement('div'); m.className = 'modal';
    m.innerHTML = `<div role="dialog" aria-modal="true"><header><h2></h2><button class="sec sm" data-cerrar>Cerrar</button></header>${html}</div>`;
    m.querySelector('h2').textContent = titulo;
    const antes = document.activeElement;   // 0.22.0: al cerrar, el foco vuelve a donde estaba
    const cerrar = () => { m.remove(); document.removeEventListener('keydown', esc_); if (antes && antes.isConnected && antes.focus) antes.focus(); alCerrar && alCerrar(); };
    const esc_ = e => {
      if (e.key === 'Escape') return cerrar();
      if (e.key !== 'Tab') return;   // Tab no sale de la ventana
      const fs = [...m.querySelectorAll('button,input,select,textarea,a[href]')].filter(x => !x.disabled && x.offsetParent !== null);
      if (!fs.length) return;
      const pri = fs[0], ult = fs[fs.length - 1];
      if (e.shiftKey && document.activeElement === pri) { e.preventDefault(); ult.focus(); }
      else if (!e.shiftKey && document.activeElement === ult) { e.preventDefault(); pri.focus(); }
    };
    m.addEventListener('click', e => { if (e.target === m || e.target.closest('[data-cerrar]')) cerrar(); });
    document.addEventListener('keydown', esc_);
    document.body.appendChild(m);
    const f = m.querySelector('input,select,textarea') || m.querySelector('[data-cerrar]'); f && f.focus();
    return { el: m, cerrar };
  }
  function confirmar(titulo, texto, { si = 'Sí', no = 'Cancelar', peligro = false } = {}) {
    return new Promise(ok => {
      const v = ventana(titulo, `<p></p><div class="row"><button data-si class="${peligro ? 'danger' : ''}">${esc(si)}</button><button class="sec" data-no>${esc(no)}</button></div>`, { alCerrar: () => ok(false) });
      v.el.querySelector('p').textContent = texto;
      v.el.querySelector('[data-si]').onclick = () => { v.el.remove(); ok(true); };
      v.el.querySelector('[data-no]').onclick = () => v.cerrar();
    });
  }

  /* ---------- pantalla de configuración del equipo ---------- */
  function pantallaConfig(cont) {
    return new Promise(listo => {
      const c = cfg() || {};
      cont.innerHTML = `<div class="login card">
        <h1>Configurar este computador</h1>
        <p class="mut">Se hace una sola vez por equipo. Los datos los entrega administración (ver Manual de administración).</p>
        <label>Dirección del servidor (URL de Apps Script)<input id="cUrl" placeholder="https://script.google.com/macros/s/…/exec" value="${esc(c.url && c.url !== 'demo' ? c.url : '')}"></label>
        <label>Código del equipo<input id="cTok" value="${esc(c.url !== 'demo' ? c.token || '' : '')}" autocomplete="off"></label>
        <div class="row"><button id="cOk">Guardar y probar</button><button class="sec" id="cDemo">Usar modo demostración</button></div>
        <p class="mut" id="cMsg"></p></div>`;
      $('#cOk', cont).onclick = async () => {
        const url = $('#cUrl', cont).value.trim(), token = $('#cTok', cont).value.trim().toUpperCase();
        if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { $('#cMsg', cont).textContent = 'La URL debe empezar con https://script.google.com/'; return; }
        guardarCfg({ url, token });
        try { await llamar('ping', {}, false); aviso('Servidor conectado ✔', 'ok'); listo(); }
        catch (e) { $('#cMsg', cont).textContent = 'No funcionó: ' + e.message; }
      };
      $('#cDemo', cont).onclick = async () => { guardarCfg({ url: 'demo', token: '' }); await prepararDemo(); listo(); };
    });
  }

  /** 0.25.0: tipo de equipo y un código al azar que lo distingue (no es un dato del teléfono; se guarda solo en este navegador). */
  function equipo() {
    const ua = navigator.userAgent;
    const tipo = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Otro';
    let cod = localStorage.getItem('cc_equipo');
    if (!/^[A-Z0-9]{4}$/.test(cod || '')) { cod = [...crypto.getRandomValues(new Uint8Array(4))].map(n => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[n % 32]).join(''); localStorage.setItem('cc_equipo', cod); }
    return { tipo, cod, pagina: /panel/.test(location.pathname) ? 'Panel' : /recipientes/.test(location.pathname) ? 'Recipientes' : 'Pesaje' };
  }

  /* ---------- acceso con nombre + PIN ---------- */
  async function requerirSesion(cont, { soloAdmin = false } = {}) {
    if (!cfg()) await pantallaConfig(cont);
    const s = sesion();
    if (s && (!soloAdmin || s.rol === 'ADMIN')) return s;
    let catalogo;
    try { catalogo = await llamar('catalogo', {}, false); }
    catch (e) {
      cont.innerHTML = `<div class="login card"><h1>No se pudo conectar</h1><p></p><div class="row"><button id="rReint">Reintentar</button><button class="sec" id="rCfg">Configurar equipo</button></div></div>`;
      $('p', cont).textContent = e.message;
      return new Promise(ok => {
        $('#rReint', cont).onclick = () => ok(requerirSesion(cont, { soloAdmin }));
        $('#rCfg', cont).onclick = () => { localStorage.removeItem(CFG_KEY); ok(requerirSesion(cont, { soloAdmin })); };
      });
    }
    CC.catalogo = catalogo;
    const suc = (cfg() || {}).sucursal;
    const lista = catalogo.trabajadoras.filter(t => (!soloAdmin || t.rol === 'ADMIN') && (!suc || t.rol === 'ADMIN' || t.sucursales.includes(suc)));
    return new Promise(ok => {
      cont.innerHTML = `<div class="login">
        <div class="marca-login"><img src="img/logo-marca.png" alt="Club California · Comunidad medicinal" width="180" height="180"></div>
        <div class="card"><h1>¿Quién eres?</h1>${cfg().url === 'demo' ? '<p class="mut">Modo demostración: PIN de administración 0000 · trabajadoras 1234</p>' : ''}
        <div class="nombres" style="margin-top:14px">${lista.map(t => `<button data-id="${esc(t.id)}">${esc(t.nombre)}</button>`).join('')}</div></div>
        <div class="card hidden" id="pinCard"><h2 id="pinNom"></h2><p class="mut">Ingresa tu PIN de 4 dígitos</p>
          <div class="pin-dots" role="status" aria-live="polite" aria-label="0 de 4 números">${'<span></span>'.repeat(4)}</div><label class="row hidden" id="pinFija" style="justify-content:center;font-weight:500"><input type="checkbox" id="chkFija" style="min-height:auto;width:22px;height:22px"> Mantener mi sesión abierta en este equipo</label><p id="pinMsg" role="alert" style="color:var(--bad);text-align:center;min-height:1.5em;margin:0"></p>
          <div class="teclado">${[1,2,3,4,5,6,7,8,9].map(n => `<button data-n="${n}">${n}</button>`).join('')}<button data-n="x" aria-label="Borrar">⌫</button><button data-n="0">0</button><button data-n="volver" class="sm" aria-label="Volver">Volver</button></div>
        </div></div>`;
      let elegido = null, pin = '';
      const dots = () => { cont.querySelectorAll('.pin-dots span').forEach((d, i) => d.classList.toggle('on', i < pin.length)); cont.querySelector('.pin-dots').setAttribute('aria-label', pin.length + ' de 4 números'); };
      cont.querySelector('.nombres').onclick = e => {
        const b = e.target.closest('button[data-id]'); if (!b) return;
        elegido = lista.find(t => t.id === b.dataset.id); pin = ''; dots();
        $('#pinNom', cont).textContent = elegido.nombre; $('#pinMsg', cont).textContent = '';
        $('#chkFija', cont).checked = false; $('#pinFija', cont).classList.toggle('hidden', !(catalogo.sesion_fija || []).includes(elegido.id));
        $('#pinCard', cont).classList.remove('hidden'); $('#pinCard', cont).scrollIntoView({ block: 'center' });
      };
      let entrando = false;
      const tecla = async n => {
        if (entrando) return;   // 0.22.0: mientras se revisa el PIN no se aceptan más toques
        if (n === 'volver') { $('#pinCard', cont).classList.add('hidden'); return; }
        if (n === 'x') pin = pin.slice(0, -1); else if (pin.length < 4) pin += n;
        dots();
        if (pin.length === 4) {
          entrando = true; const msg = $('#pinMsg', cont); msg.style.color = 'var(--mut)'; msg.textContent = 'Entrando…';
          cont.querySelectorAll('.teclado button, .nombres button').forEach(b => { b.disabled = true; });
          try {
            const r = await llamar('login', { mantener: $('#chkFija', cont).checked, equipo: equipo() }, true, { usuario: elegido.id, pin });
            // 0.21.0: el PIN no se guarda; solo la llave temporal (si el servidor es anterior, se guarda como antes)
            const ses = Object.assign(r.sesion ? { sesion: r.sesion } : { pin }, { t: Date.now() }, r.usuario);
            cerrarSesion();
            if (r.sesion_fija && r.sesion) { ses.fija = true; localStorage.setItem(SES_KEY, JSON.stringify(ses)); }
            else sessionStorage.setItem(SES_KEY, JSON.stringify(ses));
            document.removeEventListener('keydown', teclas);
            ok(ses);
          } catch (e) { cerrarSesion(); pin = ''; dots(); const msg = $('#pinMsg', cont); msg.style.color = 'var(--bad)'; msg.textContent = e.message; }
          finally { entrando = false; cont.querySelectorAll('.teclado button, .nombres button').forEach(b => { b.disabled = false; }); }
        }
      };
      cont.querySelector('.teclado').onclick = e => { const b = e.target.closest('button'); if (b) tecla(b.dataset.n); };
      const teclas = e => { if (!elegido || $('#pinCard', cont).classList.contains('hidden')) return; if (/^\d$/.test(e.key)) tecla(e.key); else if (e.key === 'Backspace') tecla('x'); };
      document.addEventListener('keydown', teclas);
    });
  }

  /** Sucursal donde está este computador (se pregunta una vez). */
  function sucursalEquipo(cont, user) {
    const c = cfg();
    const opciones = CC.catalogo.sucursales.filter(s => user.rol === 'ADMIN' || user.sucursales.includes(s.id));
    if (c.sucursal && opciones.some(s => s.id === c.sucursal)) return Promise.resolve(c.sucursal);
    if (opciones.length === 1) { c.sucursal = opciones[0].id; guardarCfg(c); return Promise.resolve(c.sucursal); }
    return new Promise(ok => {
      cont.innerHTML = `<div class="login card"><h1>¿En qué sucursal está este computador?</h1><p class="mut">Se pregunta una sola vez.</p>
        <div class="nombres">${opciones.map(s => `<button data-s="${esc(s.id)}">${esc(s.nombre)}</button>`).join('')}</div></div>`;
      cont.querySelector('.nombres').onclick = e => { const b = e.target.closest('[data-s]'); if (!b) return; c.sucursal = b.dataset.s; guardarCfg(c); ok(c.sucursal); };
    });
  }

  function cambiarPin() {
    const v = ventana('Cambiar mi PIN', `<label>Nuevo PIN (4 dígitos)<input id="np" inputmode="numeric" maxlength="4" type="password"></label><label>Repetir PIN<input id="np2" inputmode="numeric" maxlength="4" type="password"></label><button id="npOk">Guardar</button>`);
    v.el.querySelector('#npOk').onclick = async () => {
      const a = v.el.querySelector('#np').value, b = v.el.querySelector('#np2').value;
      if (!/^\d{4}$/.test(a)) return aviso('El PIN debe tener 4 números', 'bad');
      if (a !== b) return aviso('Los PIN no coinciden', 'bad');
      try { await llamar('cambiar_pin', { pin_nuevo: a }); const s = sesion(); if (s && s.pin) { s.pin = a; sessionStorage.setItem(SES_KEY, JSON.stringify(s)); } v.cerrar(); aviso('PIN cambiado ✔', 'ok'); }
      catch (e) { aviso(e.message, 'bad'); }
    };
  }

  /** Pesos: $1.234.567 · montoDe lee lo escrito (null si está vacío). */
  const pesos = n => (n < 0 ? '−$' : '$') + Math.abs(Math.round(Number(n))).toLocaleString('es-CL', { useGrouping: 'always' });
  const montoDe = el => { const d = el.value.replace(/\D/g, ''); return d ? Number(d) : null; };
  const campoMonto = el => { el.oninput = () => { const n = montoDe(el); el.value = n === null ? '' : pesos(n); }; el.oninput(); };
  // 0.22.0: aplicación instalable y que abre sin internet (sw.js). Si el navegador no lo permite, la página sigue igual.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(e => console.warn('Sin modo aplicación:', e.message)); });
  }
  // Botón «Instalar» en la barra cuando el navegador ofrece instalar (Chrome en Android y computador)
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    const top = document.querySelector('.top'); if (!top || document.getElementById('btnInstalar')) return;
    const b = document.createElement('button'); b.id = 'btnInstalar'; b.className = 'sec sm'; b.textContent = 'Instalar app';
    b.onclick = async () => { b.remove(); e.prompt(); try { await e.userChoice; } catch (_) { /* nada */ } };
    top.insertBefore(b, top.querySelector('.brand') ? top.querySelector('.brand').nextSibling : null);
  });
  window.addEventListener('appinstalled', () => { const b = document.getElementById('btnInstalar'); if (b) b.remove(); });
  return { pesos, montoDe, campoMonto, PAG_VER, $, esc, g, esU, cant, fecha, diasDesde, cfg, guardarCfg, llamar, sesion, cerrarSesion, salir, tocarSesion, sucursalEquipo, aviso, ventana, confirmar, requerirSesion, cambiarPin, catalogo: null };
})();
