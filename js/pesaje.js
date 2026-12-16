/* Pantalla de pesaje para las trabajadoras (etapa 6) */
(() => {
const { $, esc, g, fecha, llamar, aviso, ventana, confirmar } = CC;
const app = $('#app');
const bal = new Balanza();
const K_COLA = 'cc_cola', K_RECH = 'cc_rechazados', K_ACTIVO = 'cc_proc_activo', K_EST = 'cc_estado_';
const MIN_G = 5;                 // bajo esto la balanza se considera vacía
const NOM = { APERTURA: 'Apertura', CIERRE: 'Cierre' };
const nombreProc = (tipo, turno) => NOM[tipo] + (turno === 'UNICO' ? '' : ' ' + turno);
const st = { user: null, suc: null, est: null, proc: null, pesados: {}, actual: null, armado: true, vista: 'inicio', ceroOk: false };
const uuid = () => crypto.randomUUID();
const jget = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
const jset = (k, v) => localStorage.setItem(k, JSON.stringify(v));

/* ================= Balanza (barra superior) ================= */
bal.addEventListener('estado', e => {
  const { texto, nivel, estado } = e.detail;
  $('#chipBal').textContent = texto; $('#chipBal').className = 'chip ' + (nivel || '');
  $('#btnBal').textContent = estado === 'conectada' || estado === 'reintentando' ? 'Soltar balanza' : 'Conectar balanza';
  refrescar();
});
let raf = 0;
bal.addEventListener('peso', e => {
  if (e.detail.g < MIN_G && !st.armado) st.armado = true;   // se retiró el recipiente: listo para el siguiente
  if (!raf) raf = requestAnimationFrame(() => { raf = 0; refrescar(); });
});
$('#btnBal').onclick = () => (bal.quiereConexion ? bal.soltar() : bal.conectar());
if (!Balanza.disponible()) { $('#chipBal').textContent = 'Sin Bluetooth: use Chrome'; $('#chipBal').className = 'chip bad'; $('#btnBal').disabled = true; }

/* ================= Cola de envío (funciona sin internet) ================= */
const cola = () => jget(K_COLA, []);
function encolar(accion, datos) {
  const s = CC.sesion();
  const c = cola(); c.push({ qid: uuid(), accion, datos, cred: { usuario: s.id, pin: s.pin } }); jset(K_COLA, c);
  pintarCola(); enviarCola();
}
let enviando = false, unoAUno = false;
async function enviarCola() {
  if (enviando) return; enviando = true;
  try {
    for (;;) {
      const c = cola(); if (!c.length) { unoAUno = false; break; }
      const it = c[0];
      let lote = [it];
      if (it.accion === 'pesajes_guardar' && !unoAUno) {
        lote = [];
        for (const x of c) { if (x.accion !== 'pesajes_guardar' || x.cred.usuario !== it.cred.usuario || lote.length >= 40) break; lote.push(x); }
      }
      try {
        if (it.accion === 'pesajes_guardar') {
          const r = await llamar('pesajes_guardar', { pesajes: lote.map(x => x.datos) }, true, it.cred);
          r.resultados.forEach(res => { const p = Object.values(st.pesados).find(x => x.id === res.id); if (p) { p.alerta = res.alerta; p.neto_g = res.neto_g; p.enviado = true; } });
          guardarActivo();
        } else await llamar(it.accion, it.datos, true, it.cred);
      } catch (e) {
        if (['RED', 'TOKEN', 'PIN', 'BLOQUEO', 'SESION'].includes(e.codigo) || /servidor/.test(e.message)) throw e; // reintentar más tarde
        if (lote.length > 1) { unoAUno = true; continue; }           // aislar el registro con problema
        jset(K_RECH, jget(K_RECH, []).concat([{ ...it, error: e.message, fecha: new Date().toISOString() }]));
        aviso('El servidor rechazó un registro: ' + e.message + ' (quedó guardado para administración)', 'bad', 9000);
      }
      const ids = new Set(lote.map(x => x.qid));
      jset(K_COLA, cola().filter(x => !ids.has(x.qid)));
      pintarCola();
    }
  } catch (e) { /* sin conexión: se reintenta en 5 s */ }
  finally { enviando = false; pintarCola(); }
}
function pintarCola() {
  const n = cola().length, r = jget(K_RECH, []).length, c = $('#chipCola');
  c.textContent = n ? `${n} por enviar` : r ? `${r} rechazados` : 'Todo enviado';
  c.className = 'chip ' + (n ? 'warn' : r ? 'bad' : 'ok');
}
setInterval(enviarCola, 5000);
window.addEventListener('online', enviarCola);
pintarCola();

/* ================= Inicio ================= */
async function iniciar() {
  st.user = await CC.requerirSesion(app);
  if (!CC.catalogo) CC.catalogo = await llamar('catalogo', {}, false);
  st.suc = await CC.sucursalEquipo(app, st.user);
  const suc = CC.catalogo.sucursales.find(s => s.id === st.suc);
  $('#subt').textContent = 'Pesaje · ' + (suc ? suc.nombre : st.suc);
  $('#usuario').textContent = st.user.nombre;
  $('#btnSalir').classList.remove('hidden');
  enviarCola();
  const act = jget(K_ACTIVO, null);
  if (act && act.proc && act.proc.sucursal_id === st.suc) {
    st.proc = act.proc; st.pesados = act.pesados || {}; st.est = act.est;
    aviso('Continuando el procedimiento que quedó abierto', 'warn');
    return irPesaje();
  }
  return pantallaInicio();
}
$('#btnSalir').onclick = async () => {
  if (st.vista === 'pesaje' && !(await confirmar('¿Salir?', 'El procedimiento queda abierto y se puede continuar después.', { si: 'Salir' }))) return;
  CC.cerrarSesion(); location.reload();
};

async function cargarEstado(procId) {
  try {
    const e = await llamar('procedimiento_estado', { sucursal_id: st.suc, procedimiento_id: procId });
    jset(K_EST + st.suc, e); return e;
  } catch (e) {
    const c = jget(K_EST + st.suc, null);
    if (e.codigo === 'RED' && c) { aviso('Sin internet: se usa la última información guardada. Los pesajes se enviarán después.', 'warn', 7000); c.offline = true; return c; }
    throw e;
  }
}

async function pantallaInicio() {
  st.vista = 'inicio'; st.proc = null; st.pesados = {};
  app.innerHTML = '<main><p class="mut">Cargando…</p></main>';
  try { st.est = await cargarEstado(); } catch (e) { return errorFatal(e); }
  const sec = st.est.secuencia;
  const sig = sec.findIndex(s => s.estado === 'PENDIENTE' || s.estado === 'EN_CURSO');
  const hoy = new Date(st.est.fecha + 'T12:00:00').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
  app.innerHTML = `<main>
    <section class="card" style="display:grid;gap:14px">
      <div><h1>Hola, ${esc(st.user.nombre)}</h1><p class="mut" style="margin:2px 0 0;text-transform:capitalize">${esc(hoy)} · ${st.est.recipientes.length} recipientes</p></div>
      ${sec.length ? `<div class="seq">${sec.map((s, i) => {
        const p = s.procedimiento;
        const cls = s.estado === 'PENDIENTE' ? (i === sig ? 'sig' : '') : s.estado === 'EN_CURSO' ? 'curso' : 'hecho';
        const det = s.estado === 'PENDIENTE' ? (i === sig ? 'Siguiente' : 'Pendiente')
          : s.estado === 'EN_CURSO' ? `En curso · ${esc(p.trabajadora)}`
          : `✔ ${esc(p.trabajadora)} · ${fecha(p.fin).slice(-5)} · ${p.pesados}/${p.total_recipientes}${s.estado === 'INCOMPLETO' ? ' · incompleto' : ''}`;
        return `<button class="paso ${cls}" data-i="${i}"><b>${nombreProc(s.tipo, s.turno)}</b><span>${det}</span></button>`;
      }).join('')}</div>` : '<p>Hoy no hay procedimientos programados.</p>'}
      ${sig >= 0 ? `<button class="big" id="btnSig">${sec[sig].estado === 'EN_CURSO' ? 'Continuar' : 'Comenzar'} ${nombreProc(sec[sig].tipo, sec[sig].turno)}</button>` : sec.length ? '<p class="aviso ok">Todos los procedimientos de hoy están hechos ✔</p>' : ''}
      ${st.est.recipientes.length ? '' : '<p class="aviso warn">Esta sucursal no tiene recipientes registrados. Administración debe crearlos en "Recipientes y taras".</p>'}
    </section>
    <p class="mut" style="text-align:center"><a href="recipientes.html">Recipientes y taras</a>${st.user.rol === 'ADMIN' ? ' · <a href="panel.html">Panel administrativo</a>' : ''}</p></main>`;
  const b = $('#btnSig'); if (b) b.onclick = () => comenzar(sec[sig]);
  app.querySelector('.seq')?.addEventListener('click', async e => {
    const el = e.target.closest('[data-i]'); if (!el) return;
    const s = sec[+el.dataset.i];
    if ((s.estado === 'COMPLETO' || s.estado === 'INCOMPLETO') && !(await confirmar(nombreProc(s.tipo, s.turno) + ' ya se hizo', '¿Quiere hacerlo de nuevo? Se registrará como un procedimiento adicional.', { si: 'Hacer de nuevo' }))) return;
    comenzar(s);
  });
}

function errorFatal(e) {
  app.innerHTML = `<main><section class="card"><h2>No se pudo cargar</h2><p></p><button id="rr">Reintentar</button></section></main>`;
  $('p', app).textContent = e.message; $('#rr').onclick = () => location.reload();
}

async function comenzar(s) {
  if (!st.est.recipientes.length) return aviso('No hay recipientes registrados', 'bad');
  const datos = { id: s.en_curso ? s.en_curso.id : uuid(), sucursal_id: st.suc, tipo: s.tipo, turno: s.turno };
  try {
    const r = await llamar('procedimiento_iniciar', datos);
    st.proc = r.procedimiento;
    if (r.reanudado) {
      const e = await cargarEstado(st.proc.id);
      st.est = e;
      (e.pesajes || []).forEach(p => { st.pesados[p.recipiente_id] = Object.assign({ enviado: true }, p); });
      if (st.proc.trabajadora_id !== st.user.id) aviso(`Continúa el procedimiento iniciado por ${st.proc.trabajadora}`, 'warn', 6000);
    }
  } catch (e) {
    if (e.codigo !== 'RED') return aviso(e.message, 'bad', 6000);
    st.proc = Object.assign({ estado: 'EN_CURSO', inicio: new Date().toISOString(), trabajadora_id: st.user.id }, datos);
    encolar('procedimiento_iniciar', datos);
  }
  st.proc.t0 = Date.now();
  irPesaje();
}

/* ================= Pesaje ================= */
function guardarActivo() { if (st.proc) jset(K_ACTIVO, { proc: st.proc, pesados: st.pesados, est: st.est }); }
const recs = () => st.est.recipientes;
const pendientes = () => recs().filter(r => !st.pesados[r.id]);
function siguiente(desde) {
  const l = recs(), i0 = l.findIndex(r => r.id === desde);
  for (let k = 1; k <= l.length; k++) { const r = l[(i0 + k) % l.length]; if (!st.pesados[r.id]) return r.id; }
  return null;
}

/** Misma regla que alertas_() del servidor. */
function alertas(bruto, r) {
  const a = [], tara = Number(r.tara_g), neto = Math.round((bruto - tara) * 100) / 100, cfg = st.est.config;
  if (bruto < 0) a.push('NEGATIVO'); else if (bruto < tara - 1) a.push('BRUTO_MENOR_TARA');
  const b = base(r);
  if (b && !a.length) {
    const dif = neto - b.neto;
    if (st.proc.tipo === 'APERTURA' && b.tipo === 'CIERRE') { if (Math.abs(dif) > cfg.apertura_vs_cierre_tol_g) a.push('DIF_VS_CIERRE'); }
    else if (dif > cfg.apertura_vs_cierre_tol_g) a.push('AUMENTO');
    else if (-dif > 10 && -dif > b.neto * cfg.dif_alerta_pct / 100) a.push('DIF_GRANDE');
  }
  return { neto, alerta: a.join(',') };
}
function base(r) {
  const u = st.est.ultimos[r.id]; if (!u) return null;
  if (u.procedimiento_id !== st.proc.id) return { neto: Number(u.neto_g), tipo: u.tipo, turno: u.turno, fecha: u.fecha_hora };
  return u.ant_procedimiento_id ? { neto: Number(u.ant_neto_g), tipo: u.ant_tipo, turno: u.ant_turno, fecha: u.ant_fecha_hora } : null;
}
const TXT_ALERTA = {
  NEGATIVO: 'Peso negativo: se presionó TARA en la balanza. Retire todo, apague y encienda la balanza.',
  BRUTO_MENOR_TARA: 'El peso es menor que el recipiente vacío. ¿Es el recipiente correcto? ¿Se presionó TARA?',
  DIF_VS_CIERRE: 'No coincide con el cierre anterior. Revise el recipiente; si es correcto, confirme y agregue una nota.',
  AUMENTO: 'Tiene más producto que en el pesaje anterior. Si se rellenó, confirme y agregue una nota.',
  DIF_GRANDE: 'Bajó mucho desde el pesaje anterior. Si es correcto, confirme.'
};
const GRAVE = a => /NEGATIVO|BRUTO_MENOR_TARA/.test(a);

function irPesaje() {
  st.vista = 'pesaje';
  st.actual = st.actual && recs().some(r => r.id === st.actual) ? st.actual : (pendientes()[0] || recs()[0]).id;
  guardarActivo();
  if (!st.ceroOk) return pantallaCero();
  app.innerHTML = `<main>
    <div class="card row spread"><div><h2>${nombreProc(st.proc.tipo, st.proc.turno)}</h2><p class="mut" style="margin:0" id="prog"></p></div>
      <div style="flex:1;min-width:160px;max-width:420px"><div class="barra"><i id="barra"></i></div></div>
      <button class="sec" id="btnFin">Terminar…</button></div>
    <div class="pesaje">
      <aside class="card"><h3 style="margin-bottom:8px">Recipientes</h3><div class="lista" id="lista"></div></aside>
      <section class="card actual" style="display:grid;gap:14px" id="actual"></section>
    </div></main>`;
  $('#btnFin').onclick = terminar;
  $('#lista').onclick = e => { const b = e.target.closest('[data-id]'); if (b) { st.actual = b.dataset.id; pintarActual(); pintarLista(); } };
  pintarLista(); pintarActual();
}

function pintarLista() {
  const l = $('#lista'); if (!l) return;
  let cat = null;
  l.innerHTML = recs().map(r => {
    const p = st.pesados[r.id];
    const cab = (r.categoria || '') !== cat ? (cat = r.categoria || '', cat ? `<h4 style="margin:10px 0 2px;font-size:13px;color:var(--mut)">${esc(cat)}</h4>` : '') : '';
    return cab + `<button data-id="${esc(r.id)}" class="${r.id === st.actual ? 'act' : ''} ${p ? (p.alerta ? 'al' : 'ok') : ''}">
      <span class="ic">${p ? (p.alerta ? '!' : '✔') : ''}</span><span><b>${esc(r.producto)}</b> <span class="mut" style="font-size:12px">${esc(r.id)}</span></span><small>${p ? g(p.neto_g, 1) + ' g' : ''}</small></button>`;
  }).join('');
  const n = recs().length - pendientes().length;
  $('#prog').textContent = `${n} de ${recs().length} pesados`;
  $('#barra').style.width = (100 * n / recs().length) + '%';
  l.querySelector('.act')?.scrollIntoView({ block: 'nearest' });
}

function pintarActual() {
  const r = recs().find(x => x.id === st.actual), p = st.pesados[r.id], b = base(r);
  $('#actual').innerHTML = `
    <div class="row spread"><div><p class="mut" style="margin:0">Recipiente ${recs().indexOf(r) + 1} de ${recs().length}</p>
      <h2>${esc(r.producto)}</h2><p class="mut" style="margin:2px 0 0">${esc(r.id)}${r.categoria ? ' · ' + esc(r.categoria) : ''}</p></div>
      <div class="row"><button class="sec sm" id="btnMan">Ingresar a mano</button><button class="sec sm" id="btnSalta">Saltar ›</button></div></div>
    ${p ? `<p class="aviso warn" style="margin:0">Ya pesado: ${g(p.neto_g)} g neto. Si lo pesa de nuevo se registrará como <b>corrección</b>.</p>` : ''}
    <div class="peso" id="pv"><div class="valor" id="vBruto">—<small>g</small></div><span class="chip" id="vEst"></span></div>
    <div class="cuenta"><div><span>Peso total</span><b id="cB">—</b></div><div><span>− Recipiente (tara)</span><b>${g(r.tara_g)}</b></div><div class="neto"><span>= Producto (neto)</span><b id="cN">—</b></div></div>
    <p class="mut" style="margin:0">${b ? `Anterior (${nombreProc(b.tipo, b.turno)}, ${fecha(b.fecha)}): <b>${g(b.neto)} g</b> · diferencia <b id="cD">—</b>` : 'Sin pesaje anterior'}</p>
    <div id="vAl"></div>
    <input id="nota" placeholder="Nota (opcional), ej: se rellenó" maxlength="200">
    <button class="big ok" id="btnOk" disabled>Confirmar</button>`;
  $('#btnOk').onclick = confirmarPeso;
  $('#btnMan').onclick = manual;
  $('#btnSalta').onclick = () => { st.actual = siguiente(r.id) || r.id; pintarActual(); pintarLista(); };
  refrescar();
}

function refrescar() {
  if (st.vista === 'cero') return pintarCero();
  if (st.vista !== 'pesaje' || !$('#vBruto')) return;
  const r = recs().find(x => x.id === st.actual), u = bal.ultimo, pv = $('#pv'), est = $('#vEst'), ok = $('#btnOk'), al = $('#vAl');
  let txt, cls = '', puede = false, alerta = '';
  if (!bal.conectada || !u) {
    $('#vBruto').innerHTML = '—<small>g</small>'; ['#cB', '#cN'].forEach(s => $(s).textContent = '—');
    est.textContent = bal.estado === 'reintentando' ? 'La balanza se apagó: enciéndala' : 'Conecte la balanza (botón arriba)'; est.className = 'chip bad';
    pv.className = 'peso error'; ok.disabled = true; ok.textContent = 'Confirmar'; al.innerHTML = ''; return;
  }
  const calc = alertas(u.g, r);
  $('#vBruto').innerHTML = `${g(u.g)}<small>g</small>`; $('#cB').textContent = g(u.g); $('#cN').textContent = u.g >= MIN_G ? g(calc.neto) : '—';
  const b = base(r), cD = $('#cD'); if (cD) cD.textContent = u.g >= MIN_G ? (calc.neto - b.neto >= 0 ? '+' : '') + g(calc.neto - b.neto) + ' g' : '—';
  if (!st.armado) { txt = '✔ Guardado. Retire el recipiente de la balanza'; cls = 'ok'; pv.className = 'peso estable'; }
  else if (u.negativo) { txt = 'Peso negativo'; cls = 'bad'; pv.className = 'peso error'; alerta = 'NEGATIVO'; }
  else if (u.g < MIN_G) { txt = `Ponga ${r.producto} en la balanza`; pv.className = 'peso'; }
  else if (!u.estable) { txt = 'Midiendo… espere'; cls = 'warn'; pv.className = 'peso midiendo'; }
  else { alerta = calc.alerta; txt = alerta ? 'Revise antes de confirmar' : 'Estable ✔ Puede confirmar'; cls = alerta ? (GRAVE(alerta) ? 'bad' : 'warn') : 'ok'; pv.className = 'peso ' + (GRAVE(alerta) ? 'error' : 'estable'); puede = true; }
  est.textContent = txt; est.className = 'chip ' + cls;
  al.innerHTML = alerta ? alerta.split(',').map(a => `<p class="aviso ${GRAVE(a) ? 'bad' : 'warn'}" style="margin:0">${esc(TXT_ALERTA[a])}</p>`).join('') : '';
  ok.disabled = !puede;
  ok.className = 'big ' + (puede && GRAVE(alerta) ? 'danger' : 'ok');
  ok.textContent = puede ? (GRAVE(alerta) ? 'Guardar igual (requiere nota)' : `Confirmar ${g(calc.neto)} g`) : 'Confirmar';
}

document.addEventListener('keydown', e => {
  if (st.vista === 'pesaje' && e.key === 'Enter' && !document.querySelector('.modal') && $('#btnOk') && !$('#btnOk').disabled) { e.preventDefault(); confirmarPeso(); }
});

async function confirmarPeso() {
  const r = recs().find(x => x.id === st.actual), u = bal.ultimo;
  if (!u || !u.estable || !st.armado || u.g < MIN_G) return;
  const calc = alertas(u.g, r);
  let nota = $('#nota').value.trim();
  if (GRAVE(calc.alerta) && !nota) { aviso('Escriba una nota explicando por qué guarda este peso', 'bad'); $('#nota').focus(); return; }
  const corr = await motivoCorreccion(r); if (corr === false) return;
  registrar(r, { bruto_g: u.g, metodo: 'BLUETOOTH', paquete_hex: u.hex, observacion: nota }, corr);
  st.armado = false;
}

async function motivoCorreccion(r) {
  const prev = st.pesados[r.id]; if (!prev) return null;
  return new Promise(ok => {
    const v = ventana('Corregir ' + r.producto, `<p style="margin:0">Ya se registró ${g(prev.neto_g)} g. El registro anterior se conserva y este lo reemplaza.</p>
      <label>Motivo de la corrección<input id="mc" placeholder="ej: se pesó con la tapa abierta"></label><button id="mcOk">Registrar corrección</button>`, { alCerrar: () => ok(false) });
    v.el.querySelector('#mcOk').onclick = () => { const m = v.el.querySelector('#mc').value.trim(); if (!m) return aviso('Indique el motivo', 'bad'); v.el.remove(); ok({ reemplaza_id: prev.id, motivo_correccion: m }); };
  });
}

function registrar(r, d, corr) {
  const calc = alertas(d.bruto_g, r);
  const p = Object.assign({ id: uuid(), procedimiento_id: st.proc.id, recipiente_id: r.id, fecha_hora: new Date().toISOString() }, d, corr || {});
  st.pesados[r.id] = Object.assign({}, p, { neto_g: calc.neto, tara_g: r.tara_g, alerta: calc.alerta });
  guardarActivo(); CC.tocarSesion();
  encolar('pesajes_guardar', p);
  aviso(`${r.producto} · ${g(calc.neto)} g ✔`, 'ok', 1800);
  st.actual = siguiente(r.id) || r.id;
  pintarActual(); pintarLista();
  if (!pendientes().length) setTimeout(terminar, 600);
}

function manual() {
  const r = recs().find(x => x.id === st.actual);
  const v = ventana('Peso manual · ' + r.producto, `<p style="margin:0">Use esto solo si la balanza no funciona. Quedará marcado como <b>MANUAL</b>.</p>
    <label>Peso total que muestra la pantalla (recipiente + producto), en gramos<input id="mp" type="number" step="0.01" inputmode="decimal"></label>
    <label>Motivo<input id="mn" placeholder="ej: balanza sin batería"></label><button id="mOk">Guardar</button>`);
  v.el.querySelector('#mOk').onclick = async () => {
    const n = Number(v.el.querySelector('#mp').value), nota = v.el.querySelector('#mn').value.trim();
    if (!(n > 0)) return aviso('Ingrese el peso', 'bad');
    if (!nota) return aviso('Indique el motivo', 'bad');
    v.cerrar();
    const corr = await motivoCorreccion(r); if (corr === false) return;
    registrar(r, { bruto_g: n, metodo: 'MANUAL', observacion: nota }, corr);
  };
}

/* ================= Verificación de cero ================= */
function pantallaCero() {
  st.vista = 'cero';
  app.innerHTML = `<main><section class="card" style="display:grid;gap:14px;max-width:640px;margin:0 auto;width:100%">
    <h2>Antes de empezar: balanza en cero</h2>
    <ol style="margin:0;padding-left:20px;display:grid;gap:4px"><li>Conecte la balanza (botón arriba).</li><li>Deje la balanza <b>vacía</b>.</li><li><b>No use el botón TARA</b> de la balanza.</li></ol>
    <div class="peso" id="zp"><div class="valor" id="zv">—<small>g</small></div><span class="chip" id="ze"></span></div>
    <button class="big" id="zCon">Conectar balanza</button>
    <button class="big ok hidden" id="zOk">Comenzar a pesar</button>
    <details><summary class="mut">La balanza no funciona</summary><p class="mut">Puede continuar e ingresar los pesos a mano; quedarán marcados como MANUAL.</p><button class="sec" id="zMan">Continuar sin balanza</button></details>
  </section></main>`;
  $('#zCon').onclick = () => bal.conectar();
  $('#zOk').onclick = () => { st.ceroOk = true; irPesaje(); };
  $('#zMan').onclick = () => { st.ceroOk = true; irPesaje(); };
  pintarCero();
}
function pintarCero() {
  if (!$('#zv')) return;
  const u = bal.ultimo;
  $('#zCon').classList.toggle('hidden', bal.conectada);
  let ok = false;
  if (!u) { $('#zv').innerHTML = '—<small>g</small>'; $('#ze').textContent = bal.conectada ? 'Esperando datos…' : 'Sin conectar'; $('#ze').className = 'chip'; $('#zp').className = 'peso'; }
  else {
    $('#zv').innerHTML = `${g(u.g)}<small>g</small>`;
    if (Math.abs(u.g) <= 0.3 && u.estable) { ok = true; $('#ze').textContent = 'Balanza en cero ✔'; $('#ze').className = 'chip ok'; $('#zp').className = 'peso estable'; }
    else if (u.negativo) { $('#ze').textContent = 'Negativo: se usó TARA. Vacíe la balanza, apáguela y enciéndala.'; $('#ze').className = 'chip bad'; $('#zp').className = 'peso error'; }
    else { $('#ze').textContent = u.estable ? 'Retire todo de la balanza' : 'Midiendo…'; $('#ze').className = 'chip warn'; $('#zp').className = 'peso midiendo'; }
  }
  $('#zOk').classList.toggle('hidden', !ok);
}

/* ================= Término ================= */
function terminar() {
  if (document.querySelector('.modal')) return;
  const faltan = pendientes(), ps = Object.values(st.pesados);
  const man = ps.filter(p => p.metodo === 'MANUAL').length, al = ps.filter(p => p.alerta);
  const min = Math.round((Date.now() - (st.proc.t0 || Date.now())) / 60000);
  const v = ventana('Terminar ' + nombreProc(st.proc.tipo, st.proc.turno), `
    <div class="cuenta"><div><span>Pesados</span><b>${ps.length}/${recs().length}</b></div><div><span>Manuales</span><b>${man}</b></div><div><span>Con alerta</span><b>${al.length}</b></div></div>
    ${faltan.length ? `<p class="aviso warn" style="margin:0">Faltan ${faltan.length}: ${faltan.map(r => esc(r.producto)).join(', ')}. Indique el motivo en observaciones.</p>` : '<p class="aviso ok" style="margin:0">Todos los recipientes pesados ✔</p>'}
    ${al.length ? `<p class="mut" style="margin:0">Con alerta: ${al.map(p => esc((recs().find(r => r.id === p.recipiente_id) || {}).producto || p.recipiente_id)).join(', ')}</p>` : ''}
    <label>Observaciones${faltan.length ? ' (obligatorio)' : ' (opcional)'}<textarea id="tObs" placeholder="ej: se repuso almendras a mitad de turno"></textarea></label>
    <p class="mut" style="margin:0">Tiempo de esta sesión: ${min} min</p>
    <div class="row"><button class="big ok" id="tOk">Terminar procedimiento</button>${faltan.length ? '<button class="sec" data-cerrar>Seguir pesando</button>' : ''}</div>`);
  v.el.querySelector('#tOk').onclick = () => {
    const obs = v.el.querySelector('#tObs').value.trim();
    if (faltan.length && !obs) return aviso('Escriba por qué faltan recipientes', 'bad');
    encolar('procedimiento_terminar', { id: st.proc.id, observaciones: obs });
    localStorage.removeItem(K_ACTIVO);
    v.el.remove();
    st.vista = 'fin';
    app.innerHTML = `<main><section class="card" style="display:grid;gap:14px;max-width:560px;margin:40px auto;text-align:center">
      <h1>✔ ${nombreProc(st.proc.tipo, st.proc.turno)} terminado</h1><p>${ps.length} de ${recs().length} recipientes · ${man} manuales · ${al.length} con alerta</p>
      <p class="mut" id="finCola"></p><button class="big" id="fSalir">Cerrar sesión</button><button class="sec" id="fVolver">Volver al inicio</button></section></main>`;
    const fc = () => { const n = cola().length; const el = $('#finCola'); if (el) el.textContent = n ? `Enviando ${n} registros… no cierre esta ventana hasta que diga "Todo enviado".` : 'Todo enviado ✔'; };
    fc(); const t = setInterval(() => { if (!$('#finCola')) return clearInterval(t); fc(); }, 1000);
    $('#fSalir').onclick = () => { CC.cerrarSesion(); location.reload(); };
    $('#fVolver').onclick = () => { st.ceroOk = false; pantallaInicio(); };
  };
}

iniciar().catch(errorFatal);
})();
