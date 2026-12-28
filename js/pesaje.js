/* Pantalla de pesaje para las trabajadoras (etapa 6) */
(() => {
const { $, esc, g, esU, cant, fecha, llamar, aviso, ventana, confirmar } = CC;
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
  const c = cola(); c.push({ qid: uuid(), accion, datos, cred: s.sesion ? { usuario: s.id, sesion: s.sesion } : { usuario: s.id, pin: s.pin } }); jset(K_COLA, c);
  pintarCola(); enviarCola();
}
let enviando = false, unoAUno = false, avisoSesion = false;
async function enviarCola() {
  if (enviando) return; enviando = true;
  try {
    for (;;) {
      const c = cola(); if (!c.length) { unoAUno = false; break; }
      // 0.21.0: si la misma persona volvió a entrar, sus registros pendientes usan la llave nueva (y se borra cualquier PIN viejo)
      const cur = CC.sesion();
      if (cur && cur.sesion && c.some(x => x.cred.usuario === cur.id && x.cred.sesion !== cur.sesion)) {
        c.forEach(x => { if (x.cred.usuario === cur.id) x.cred = { usuario: cur.id, sesion: cur.sesion }; }); jset(K_COLA, c);
      }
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
        if (e.codigo === 'SESION' && !avisoSesion) { avisoSesion = true; const n = (CC.catalogo && CC.catalogo.trabajadoras.find(t => t.id === it.cred.usuario) || {}).nombre || 'la persona';
          aviso(`Hay registros de ${n} por enviar: su sesión venció. Que ${n} ingrese con su PIN y se enviarán solos.`, 'warn', 12000); }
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
    // 0.18.0: si administración borró ese procedimiento, no se continúa
    try { const e = await llamar('procedimiento_estado', { sucursal_id: st.suc, procedimiento_id: act.proc.id });
      if (e.proc_existe === false) { localStorage.removeItem(K_ACTIVO); aviso('El procedimiento que quedó abierto fue borrado por administración. Elija de nuevo.', 'warn', 8000); return pantallaInicio(); }
      if (e.proc_estado && e.proc_estado !== 'EN_CURSO') { localStorage.removeItem(K_ACTIVO); return pantallaInicio(); }   // 0.18.1: ya estaba terminado
      (e.pesajes || []).forEach(p => { if (p.procedimiento_id === act.proc.id && !(act.pesados || {})[p.recipiente_id]) (act.pesados = act.pesados || {})[p.recipiente_id] = Object.assign({ enviado: true }, p); });
      Object.keys(act.pesados || {}).forEach(k => { if (act.pesados[k].procedimiento_id && act.pesados[k].procedimiento_id !== act.proc.id) delete act.pesados[k]; });
    } catch (e) { /* sin internet: se continúa */ }
    st.proc = act.proc; st.pesados = act.pesados || {}; st.est = act.est; st.efe = act.efe || null; st.vend = act.vend || null; st.soloVend = !!act.soloVend;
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
  pantallaEncendida(false);
  st.vista = 'inicio'; st.proc = null; st.pesados = {}; st.actual = null;  // el nuevo procedimiento parte por el primero de la lista
  app.innerHTML = '<main><p class="mut">Cargando…</p></main>';
  try { st.est = await cargarEstado(); } catch (e) { return errorFatal(e); }
  const sec = st.est.secuencia;
  const sig = sec.findIndex(s => s.estado === 'PENDIENTE' || s.estado === 'EN_CURSO');
  const hoy = new Date(st.est.fecha + 'T12:00:00').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
  app.innerHTML = `<main>
    <section class="card" style="display:grid;gap:14px">
      <div><h1>Hola, ${esc(st.user.nombre)}</h1><p class="mut" style="margin:2px 0 0">${esc(hoy.charAt(0).toUpperCase() + hoy.slice(1))} · ${partes().u.length ? `<b>1)</b> pesar ${partes().p.length} envases con la balanza · <b>2)</b> contar ${partes().u.length} productos por unidades` : `${st.est.recipientes.length} recipientes`}</p></div>
      ${sec.length ? `<div class="seq">${sec.map((s, i) => {
        const p = s.procedimiento;
        const cls = s.estado === 'PENDIENTE' ? (i === sig ? 'sig' : '') : s.estado === 'EN_CURSO' ? 'curso' : 'hecho';
        const det = s.estado === 'PENDIENTE' ? (i === sig ? 'Siguiente' : 'Pendiente')
          : s.estado === 'EN_CURSO' ? `En curso · iniciado por ${esc(p.trabajadora)}`
          : `✔ ${esc(p.participantes_nombres || p.trabajadora)} · ${fecha(p.fin).slice(-5)} · ${p.pesados}/${p.total_recipientes}${s.estado === 'INCOMPLETO' ? ' · incompleto' : ''}`;
        return `<button class="paso ${cls}" data-i="${i}"><b>${nombreProc(s.tipo, s.turno)}</b><span>${det}</span></button>`;
      }).join('')}</div>` : '<p>Hoy no hay procedimientos programados.</p>'}
      ${sig >= 0 ? `<button class="big" id="btnSig">${sec[sig].estado === 'EN_CURSO' ? 'Continuar' : 'Comenzar'} ${nombreProc(sec[sig].tipo, sec[sig].turno)}</button>` : sec.length ? '<p class="aviso ok">Todos los procedimientos de hoy están hechos ✔</p>' : ''}
      ${st.est.recipientes.length ? '' : '<p class="aviso warn">Esta sucursal no tiene recipientes registrados. Administración debe crearlos en "Recipientes y taras".</p>'}
    </section>
    ${veVentas() ? '<button class="sec" id="btnVend" style="justify-self:center">Vendido en este turno</button>' : ''}
    <p class="mut" style="text-align:center"><a href="recipientes.html">Recipientes y taras</a>${st.user.rol === 'ADMIN' ? ' · <a href="panel.html">Panel administrativo</a>' : ''}</p>
    <p class="mut" style="text-align:center;font-size:12px">Página ${CC.PAG_VER} · servidor ${esc((CC.catalogo && CC.catalogo.version) || '—')}</p></main>`;
  if ($('#btnVend')) $('#btnVend').onclick = () => verVendido();
  const b = $('#btnSig'); if (b) b.onclick = () => comenzar(sec[sig]);
  // Traspaso de turno: la apertura siguiente puede copiar el cierre recién terminado
  const ant = sig > 0 ? sec[sig - 1] : null;
  if (sig >= 0 && sec[sig].tipo === 'APERTURA' && sec[sig].estado === 'PENDIENTE' && ant && ant.tipo === 'CIERRE' && ant.estado === 'COMPLETO' && b) {
    b.insertAdjacentHTML('afterend', `<button class="sec" id="btnTras">Traspaso de turno: usar el ${nombreProc(ant.tipo, ant.turno)} (sin pesar)</button>`);
    $('#btnTras').onclick = () => traspaso(sec[sig], ant);
  }
  app.querySelector('.seq')?.addEventListener('click', async e => {
    const el = e.target.closest('[data-i]'); if (!el) return;
    const s = sec[+el.dataset.i];
    if ((s.estado === 'COMPLETO' || s.estado === 'INCOMPLETO') && !(await confirmar(nombreProc(s.tipo, s.turno) + ' ya se hizo', '¿Quiere hacerlo de nuevo? Se registrará como un procedimiento adicional.', { si: 'Hacer de nuevo' }))) return;
    comenzar(s);
  });
}

/** Ventana de traspaso: firman las dos personas presentes (la de la sesión y una segunda con su PIN). */
function traspaso(s, ant) {
  const quien = ant.procedimiento ? ant.procedimiento.trabajadora : '';
  const otras = CC.catalogo.trabajadoras.filter(t => t.id !== st.user.id && (t.rol === 'ADMIN' || t.sucursales.includes(st.suc)));
  const v = ventana('Traspaso de turno', `
    <p style="margin:0">La <b>${nombreProc(s.tipo, s.turno)}</b> tomará los valores del <b>${nombreProc(ant.tipo, ant.turno)}</b>${quien ? ` hecho por <b>${esc(quien)}</b>` : ''}, sin pesar.</p>
    <p class="aviso warn" style="margin:0">Úselo solo si las dos personas están presentes y <b>no hubo movimiento</b> desde el cierre.</p>
    <label>${st.vista === 'fin' ? 'Persona que entra al turno' : 'Segunda persona (la otra que está presente)'}<select id="trQ">${otras.map(t => `<option value="${esc(t.id)}" ${t.nombre === quien ? 'selected' : ''}>${esc(t.nombre)}</option>`).join('')}</select></label>
    <label>PIN de la segunda persona<input id="trP" type="password" inputmode="numeric" maxlength="4" autocomplete="off"></label>
    <label>Observación (opcional)<input id="trO" maxlength="200"></label>
    <button class="big ok" id="trOk">Aprobar traspaso</button>`);
  v.el.querySelector('#trOk').onclick = async e => {
    const pin = v.el.querySelector('#trP').value;
    if (!/^\d{4}$/.test(pin)) return aviso('Ingrese el PIN de 4 dígitos de la segunda persona', 'bad');
    e.target.disabled = true;
    try {
      await llamar('procedimiento_traspasar', { id: uuid(), sucursal_id: st.suc, tipo: s.tipo, turno: s.turno,
        co_trabajadora_id: v.el.querySelector('#trQ').value, co_pin: pin, observaciones: v.el.querySelector('#trO').value.trim() });
      v.cerrar(); aviso(nombreProc(s.tipo, s.turno) + ' registrada por traspaso ✔', 'ok', 4000); pantallaInicio();
    } catch (err) { e.target.disabled = false; aviso(err.message, 'bad', 7000); }
  };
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
    st.proc = r.procedimiento; st.pesados = {};   // 0.18.1: nunca arrastrar lo registrado en otro procedimiento
    if (r.reanudado) {
      const e = await cargarEstado(st.proc.id);
      st.est = e;
      (e.pesajes || []).forEach(p => { st.pesados[p.recipiente_id] = Object.assign({ enviado: true }, p); });
      if (st.proc.trabajadora_id !== st.user.id) aviso(`Continúa lo que dejó ${st.proc.trabajadora}: ${Object.keys(st.pesados).length} ya registrados. Haga solo lo que falta.`, 'warn', 7000);
    }
  } catch (e) {
    if (e.codigo !== 'RED') return aviso(e.message, 'bad', 6000);
    st.proc = Object.assign({ estado: 'EN_CURSO', inicio: new Date().toISOString(), trabajadora_id: st.user.id }, datos); st.pesados = {};
    encolar('procedimiento_iniciar', datos);
  }
  st.proc.t0 = Date.now();
  irPesaje();
}

/* ================= Pesaje ================= */
function guardarActivo() { if (st.proc && st.vista !== 'fin') jset(K_ACTIVO, { proc: st.proc, pesados: st.pesados, est: st.est, efe: st.efe && st.efe.proc === st.proc.id ? st.efe : null, vend: st.vend && st.vend.proc === st.proc.id ? st.vend : null, soloVend: !!st.soloVend }); }   // 0.18.1: no tras terminar (los envíos atrasados lo reabrían)
const recs = () => st.est.recipientes;
const pendientes = () => recs().filter(r => !st.pesados[r.id]);
/** Parte 1: lo que se pesa (p). Parte 2: lo que se cuenta (u). */
const partes = () => ({ p: recs().filter(r => !esU(r)), u: recs().filter(esU) });
/* 0.20.1: el procedimiento va por etapas, cada una se cierra apenas termina: 1 pesaje, 2 conteo, 3 efectivo, 4 terminar.
   Así lo registrado queda listo por partes y se puede atender un pedido entre medio. */
const etapas = () => { const P = partes(), l = []; if (P.p.length) l.push('P'); if (P.u.length) l.push('C'); l.push('E'); return l; };
const cerradas = () => st.proc.cerrado || (st.proc.cerrado = {});
const etapa = () => etapas().find(x => !cerradas()[x]) || 'F';
const BTN_ETAPA = { P: 'Cerrar pesaje', C: 'Cerrar conteo', E: 'Efectivo', F: 'Terminar…' };
function avanzar() {
  if (document.querySelector('.modal')) return;
  const et = etapa();
  if (et === 'P' || et === 'C') return cerrarParte(et);
  if (et === 'E') return pasoEfectivo();
  terminar();
}
function siguiente(desde) {
  const l = recs(), i0 = l.findIndex(r => r.id === desde);
  const v = l.find(r => !st.pesados[r.id] && esVendido(r.id)); if (v) return v.id;   // revisando lo vendido: eso va primero
  if (soloVend()) return null;   // 0.20.2: en «solo lo vendido» no salta al resto
  for (let k = 1; k <= l.length; k++) { const r = l[(i0 + k) % l.length]; if (!st.pesados[r.id]) return r.id; }
  return null;
}

/** Misma regla que alertas_() del servidor. */
function alertas(bruto, r) {
  if (esU(r)) {  // conteo: tolerancia 0, sin tara
    const a = [], b = base(r), n = Number(bruto);
    if (b) { const dif = n - b.neto; if (st.proc.tipo === 'APERTURA' && b.tipo === 'CIERRE') { if (dif !== 0) a.push('DIF_VS_CIERRE'); } else if (dif > 0) a.push('AUMENTO'); }
    return { neto: n, alerta: a.join(',') };
  }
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
/** Valor de comparación: el último registro de otro procedimiento + lo repuesto desde entonces (neto = esperado). */
function base(r) {
  const u = st.est.ultimos[r.id]; if (!u) return null;
  const b = u.procedimiento_id !== st.proc.id ? { neto: Number(u.neto_g), tipo: u.tipo, turno: u.turno, fecha: u.fecha_hora }
    : u.ant_procedimiento_id ? { neto: Number(u.ant_neto_g), tipo: u.ant_tipo, turno: u.ant_turno, fecha: u.ant_fecha_hora } : null;
  if (!b) return null;
  const t = new Date(b.fecha).getTime();
  b.repo = (st.est.reposiciones || []).filter(m => m.recipiente_id === r.id && new Date(m.fecha_hora).getTime() > t).reduce((s, m) => s + Number(m.cantidad), 0);
  b.prev = b.neto; b.neto = Math.round((b.neto + b.repo) * 100) / 100;
  return b;
}
/** Texto "Anterior …" (con la reposición, si la hubo). */
function txtAnterior(b, u) {
  const c = n => cant(n, u);
  return `Anterior (${nombreProc(b.tipo, b.turno)}, ${fecha(b.fecha)}): <b>${c(b.prev)}</b>` +
    (b.repo ? ` ${b.repo > 0 ? '+ reposición' : '− salida'} <b>${c(Math.abs(b.repo))}</b> = esperado <b>${c(b.neto)}</b>` : '') + ` · diferencia <b id="cD">—</b>`;
}
const TXT_ALERTA = {
  NEGATIVO: 'Peso negativo: se presionó TARA en la balanza. Retire todo, apague y encienda la balanza.',
  BRUTO_MENOR_TARA: 'El peso es menor que el recipiente vacío. ¿Es el recipiente correcto? ¿Se presionó TARA?',
  DIF_VS_CIERRE: 'No coincide con el cierre anterior. Revise el recipiente; si es correcto, confirme y agregue una nota.',
  AUMENTO: 'Tiene más producto de lo esperado. Si se rellenó y no está registrado como reposición, confirme y escriba una nota.',
  DIF_GRANDE: 'Bajó mucho desde el pesaje anterior. Si es correcto, confirme.'
};
const GRAVE = a => /NEGATIVO|BRUTO_MENOR_TARA/.test(a);

function irPesaje() {
  st.vista = 'pesaje';
  pantallaEncendida(true);
  st.actual = st.actual && recs().some(r => r.id === st.actual) ? st.actual : (pendientes()[0] || recs()[0]).id;
  if (soloVend() && !esVendido(st.actual)) st.actual = (recs().find(r => esVendido(r.id) && !st.pesados[r.id]) || recs().find(r => esVendido(r.id))).id;   // 0.20.2
  guardarActivo();
  // La verificación de cero solo hace falta si queda algo por pesar (quien continúa solo a contar no usa la balanza)
  if (!st.ceroOk && partes().p.some(r => !st.pesados[r.id])) return pantallaCero();
  app.innerHTML = `<main>
    <div class="card row spread" id="cabProc"><div><h2>${nombreProc(st.proc.tipo, st.proc.turno)}</h2><p class="mut" style="margin:0" id="prog"></p></div>
      <div style="flex:1;min-width:160px;max-width:420px"><div class="barra"><i id="barra"></i></div></div>
      ${veVentas() ? '<button class="sec" id="btnVend">Vendido en este turno</button>' : ''}<button class="sec solo-tel" id="btnLis">Lista ↓</button><button class="ok" id="btnEt">${BTN_ETAPA[etapa()]}</button>${etapa() !== 'F' ? '<button class="sec" id="btnFin">Terminar…</button>' : ''}</div>
    <div class="pesaje">
      <aside class="card" id="asLista"><div class="row spread" style="margin-bottom:8px"><h3 style="margin:0">Productos</h3><button class="sec sm solo-tel" id="btnArr">↑ Volver arriba</button></div><div class="lista" id="lista"></div></aside>
      <section class="card actual" style="display:grid;gap:14px" id="actual"></section>
    </div></main>`;
  $('#btnEt').onclick = avanzar;
  $('#btnLis').onclick = () => $('#asLista').scrollIntoView({ block: 'start' });
  $('#btnArr').onclick = alActual;
  if ($('#btnFin')) $('#btnFin').onclick = terminar;
  if ($('#btnVend')) $('#btnVend').onclick = () => verVendido(st.proc.turno);
  $('#lista').onclick = e => { const b = e.target.closest('[data-id]'); if (b) { st.actual = b.dataset.id; pintarActual(); pintarLista(); alActual(); } };
  pintarLista(); pintarActual();
}

/** 0.20.3: en el teléfono la lista queda abajo: al elegir un producto o confirmar, vuelve al producto. */
const esTel = () => matchMedia('(max-width: 640px)').matches;
function alActual() { if (esTel() && $('#cabProc')) $('#cabProc').scrollIntoView({ block: 'start' }); }
function pintarLista() {
  const l = $('#lista'); if (!l) return;
  let cat = null, parte = null;
  const dos = partes().u.length > 0, sv = soloVend(), nv = recs().filter(r => esVendido(r.id));
  const barra = st.vend && st.proc && st.vend.proc === st.proc.id ? `<div class="aviso ${sv ? 'ok' : ''}" style="margin:0 0 8px;display:grid;gap:6px;font-size:14px">${sv
    ? `<span><b>Solo lo vendido</b> en este turno: ${nv.filter(r => st.pesados[r.id]).length} de ${nv.length} listos</span><button class="sec sm" id="lVer">Ver todos los productos</button>`
    : `<span>Se muestran todos los productos</span><button class="sec sm" id="lSolo">Volver a solo lo vendido</button>`}</div>` : '';
  l.innerHTML = barra + recs().filter(r => !sv || esVendido(r.id)).map(r => {
    const p = st.pesados[r.id];
    let cab = '';
    if (dos && esU(r) !== parte) { parte = esU(r); cat = null; cab = `<h3 class="parte">${parte ? '2 · Contar unidades' : '1 · Pesar con balanza'}</h3>`; }
    cab += (r.categoria || '') !== cat ? (cat = r.categoria || '', cat ? `<h4 style="margin:10px 0 2px;font-size:13px;color:var(--mut)">${esc(cat)}</h4>` : '') : '';
    return cab + `<button data-id="${esc(r.id)}" class="${r.id === st.actual ? 'act' : ''} ${p ? (p.alerta ? 'al' : 'ok') : ''}">
      <span class="ic">${p ? (p.alerta ? '!' : icono(p)) : ''}</span><span><b>${esc(r.producto)}</b> <span class="mut" style="font-size:12px">${esc(r.id)}${esVendido(r.id) ? ' · <b>vendido</b>' : ''}</span></span><small>${p ? cant(p.neto_g, esU(r), 1) : esU(r) ? 'contar' : ''}</small></button>`;
  }).join('');
  if ($('#lVer')) $('#lVer').onclick = e => { e.stopPropagation(); st.soloVend = false; guardarActivo(); pintarLista(); };
  if ($('#lSolo')) $('#lSolo').onclick = e => { e.stopPropagation(); st.soloVend = true; guardarActivo(); const v = recs().find(r => esVendido(r.id) && !st.pesados[r.id]); if (v) st.actual = v.id; pintarActual(); pintarLista(); };
  const n = recs().length - pendientes().length, P = partes(), hechos = l => l.filter(r => st.pesados[r.id]).length;
  $('#prog').textContent = P.u.length ? `1) Pesados ${hechos(P.p)} de ${P.p.length} · 2) Contados ${hechos(P.u)} de ${P.u.length}` : `${n} de ${recs().length} registrados`;
  $('#barra').style.width = (100 * n / recs().length) + '%';
  if (!esTel()) l.querySelector('.act')?.scrollIntoView({ block: 'nearest' });   // 0.20.3: en el teléfono movía toda la página
}

function pintarActual() {
  const r = recs().find(x => x.id === st.actual), p = st.pesados[r.id], b = base(r);
  if (esU(r)) return pintarConteo(r, p, b);
  $('#actual').innerHTML = `
    <div class="row spread"><div><p class="mut" style="margin:0">${partes().u.length ? `<b>Parte 1 · Pesar</b> · ${partes().p.indexOf(r) + 1} de ${partes().p.length}` : `Recipiente ${recs().indexOf(r) + 1} de ${recs().length}`}</p>
      <h2>${esc(r.producto)}</h2><p class="mut" style="margin:2px 0 0">${esc(r.id)}${r.categoria ? ' · ' + esc(r.categoria) : ''}</p></div>
      <div class="row">${b ? `<button class="sec sm" id="btnSM" title="No se vendió: repite ${g(b.neto)} g">Sin movimiento</button>` : ''}<button class="sec sm" id="btnAgo">Se acabó</button><button class="sec sm" id="btnMan">Ingresar a mano</button></div></div>
    ${navHtml(r)}
    ${p ? `<p class="aviso warn" style="margin:0">Ya pesado: ${g(p.neto_g)} g neto. Si lo pesa de nuevo se registrará como <b>corrección</b>.</p>` : ''}
    <div class="peso" id="pv"><div class="valor" id="vBruto">—<small>g</small></div><span class="chip" id="vEst" role="status" aria-live="polite"></span></div>
    <div class="cuenta"><div><span>Peso total</span><b id="cB">—</b></div><div><span>− Recipiente (tara)</span><b>${g(r.tara_g)}</b></div><div class="neto"><span>= Producto (neto)</span><b id="cN">—</b></div></div>
    <p class="mut" style="margin:0">${b ? txtAnterior(b, false) : 'Sin pesaje anterior'}</p>
    <div id="vAl"></div>
    <input id="nota" placeholder="Nota (opcional), ej: se rellenó" maxlength="200">
    <button class="big ok" id="btnOk" disabled>Confirmar</button>`;
  $('#btnOk').onclick = confirmarPeso;
  $('#btnMan').onclick = manual;
  if ($('#btnSM')) $('#btnSM').onclick = () => sinMovimiento(r);
  conectarNav(r);
  refrescar();
}

/** 0.23.0: en el teléfono se ve cuál sigue y se elige cualquier producto sin bajar por la lista. */
function navHtml(r) {
  const s = siguiente(r.id), sr = s && s !== r.id ? recs().find(x => x.id === s) : null;
  return `<div class="nav-prod"><button class="sec" id="btnElegir" aria-haspopup="dialog">☰ Elegir producto</button>${sr ? `<button class="sec" id="btnSig">Sigue: <b>${esc(sr.producto)}</b> ›</button>` : '<span class="mut">No quedan pendientes</span>'}</div>`;
}
function irA(id) { st.actual = id; pintarActual(); pintarLista(); alActual(); }
function conectarNav(r) {
  $('#btnElegir').onclick = elegirProducto;
  if ($('#btnSig')) $('#btnSig').onclick = () => irA(siguiente(r.id));
  $('#btnAgo').onclick = () => seAcabo(r);
}
/** Ventana para elegir producto: buscar por nombre, primero los que faltan. */
function elegirProducto() {
  let soloFaltan = pendientes().length > 0;
  const v = ventana('Elegir producto', `<input id="eBus" type="search" placeholder="Buscar por nombre" aria-label="Buscar producto" autocomplete="off">
    <div class="row"><button class="sm" id="eFal"></button><button class="sm sec" id="eTod">Todos (${recs().length})</button></div>
    <div class="lista elegir" id="eLis"></div>`);
  const q = v.el.querySelector('#eBus'), lis = v.el.querySelector('#eLis'), bF = v.el.querySelector('#eFal'), bT = v.el.querySelector('#eTod');
  const pintar = () => {
    const t = q.value.trim().toLowerCase(), sv = soloVend();
    bF.textContent = `Faltan (${pendientes().length})`; bF.className = 'sm' + (soloFaltan ? '' : ' sec'); bT.className = 'sm' + (soloFaltan ? ' sec' : '');
    const l = recs().filter(r => (!sv || esVendido(r.id)) && (!soloFaltan || !st.pesados[r.id]) && (!t || (r.producto + ' ' + r.id).toLowerCase().includes(t)));
    lis.innerHTML = l.length ? l.map(r => { const p = st.pesados[r.id];
      return `<button data-id="${esc(r.id)}" class="${r.id === st.actual ? 'act' : ''} ${p ? (p.alerta ? 'al' : 'ok') : ''}"><span class="ic">${p ? (p.alerta ? '!' : icono(p)) : ''}</span><span><b>${esc(r.producto)}</b> <span class="mut" style="font-size:12px">${esU(r) ? 'contar' : 'pesar'}</span></span><small>${p ? cant(p.neto_g, esU(r), 1) : ''}</small></button>`; }).join('')
      : `<p class="mut">${soloFaltan ? 'No falta ninguno' + (t ? ' con ese nombre' : '') + '.' : 'Ningún producto con ese nombre.'}</p>`;
  };
  q.oninput = pintar;
  bF.onclick = () => { soloFaltan = true; pintar(); };
  bT.onclick = () => { soloFaltan = false; pintar(); };
  lis.onclick = e => { const b = e.target.closest('[data-id]'); if (b) { v.cerrar(); irA(b.dataset.id); } };
  pintar();
  if (esTel()) bF.focus();   // en el teléfono no abre el teclado: se busca solo si se toca el buscador
}
const icono = p => p.metodo === 'SIN_MOVIMIENTO' ? '=' : p.metodo === 'AGOTADO' ? '0' : '✔';
/** 0.23.0: «Se acabó»: el producto quedó en 0 (no hay que pesarlo ni contarlo). */
async function seAcabo(r) {
  if (!(await confirmar('¿Se acabó ' + r.producto + '?', 'Quedará registrado en 0' + (esU(r) ? ' unidades' : ' g') + '. Úselo solo si no queda nada.', { si: 'Sí, se acabó' }))) return;
  const corr = await motivoCorreccion(r); if (corr === false) return;
  registrar(r, { bruto_g: esU(r) ? 0 : Number(r.tara_g), metodo: 'AGOTADO', observacion: 'Se acabó' }, corr);
}

/** Productos por unidades: se cuentan a mano (sin balanza). */
function pintarConteo(r, p, b) {
  $('#actual').innerHTML = `
    <div class="row spread"><div><p class="mut" style="margin:0"><b>Parte 2 · Contar unidades</b> · ${partes().u.indexOf(r) + 1} de ${partes().u.length}</p>
      <h2>${esc(r.producto)}</h2><p class="mut" style="margin:2px 0 0">${esc(r.id)}${r.categoria ? ' · ' + esc(r.categoria) : ''}</p></div>
      <div class="row">${b ? `<button class="sec sm" id="btnSM" title="No se vendió: repite ${cant(b.neto, true)}">Sin movimiento</button>` : ''}<button class="sec sm" id="btnAgo">Se acabó</button></div></div>
    ${navHtml(r)}
    ${!p && partes().p.some(x => !st.pesados[x.id]) ? `<p class="aviso" style="margin:0">Primero termine de <b>pesar</b>: faltan ${partes().p.filter(x => !st.pesados[x.id]).length} envases. Puede contar ahora si lo prefiere.</p>` : ''}
    ${p ? `<p class="aviso warn" style="margin:0">Ya contado: ${cant(p.neto_g, true)}. Si lo registra de nuevo quedará como <b>corrección</b>.</p>` : ''}
    <div class="peso conteo" id="pv"><span class="chip">Cuente las unidades y escriba el total</span>
      <div class="row" style="justify-content:center;flex-wrap:nowrap">
        <button class="big sec" id="cMenos" aria-label="Una menos">−</button>
        <input id="cant" type="number" inputmode="numeric" min="0" step="1" placeholder="0" aria-label="Unidades">
        <button class="big sec" id="cMas" aria-label="Una más">+</button></div></div>
    <p class="mut" style="margin:0">${b ? txtAnterior(b, true) : 'Sin conteo anterior'}</p>
    <div id="vAl"></div>
    <input id="nota" placeholder="Nota (opcional), ej: llegó reposición" maxlength="200">
    <button class="big ok" id="btnOk" disabled>Confirmar</button>`;
  const inp = $('#cant');
  const leer = () => { const v = inp.value.trim(); const n = Number(v); return v !== '' && Number.isInteger(n) && n >= 0 && n <= 100000 ? n : null; };
  const act = () => {
    const n = leer(), ok = $('#btnOk'), cD = $('#cD');
    if (n === null) { ok.disabled = true; ok.textContent = 'Confirmar'; $('#vAl').innerHTML = ''; if (cD) cD.textContent = '—'; $('#pv').className = 'peso conteo'; return; }
    const calc = alertas(n, r);
    if (cD) cD.textContent = (n - b.neto >= 0 ? '+' : '') + (n - b.neto) + ' u';
    $('#vAl').innerHTML = calc.alerta ? calc.alerta.split(',').map(a => `<p class="aviso warn" style="margin:0">${esc(TXT_ALERTA_U[a] || TXT_ALERTA[a])}</p>`).join('') : '';
    $('#pv').className = 'peso conteo ' + (calc.alerta ? 'midiendo' : 'estable');
    ok.disabled = false; ok.textContent = `Confirmar ${cant(n, true)}`;
  };
  const sumar = d => { inp.value = Math.max(0, (leer() ?? 0) + d); act(); };
  inp.oninput = act;
  $('#cMenos').onclick = () => sumar(-1);
  $('#cMas').onclick = () => sumar(1);
  $('#btnOk').onclick = confirmarConteo;
  if ($('#btnSM')) $('#btnSM').onclick = () => sinMovimiento(r);
  conectarNav(r);
  if (matchMedia('(min-width: 640px)').matches) inp.focus();
}
const TXT_ALERTA_U = {
  DIF_VS_CIERRE: 'No coincide con el conteo del cierre anterior. Cuente de nuevo; si es correcto, confirme y agregue una nota.',
  AUMENTO: 'Hay más unidades de lo esperado. Si llegó stock que administración no registró como reposición, confirme y escriba una nota.'
};

async function confirmarConteo() {
  const r = recs().find(x => x.id === st.actual), v = $('#cant').value.trim(), n = Number(v);
  if (v === '' || !Number.isInteger(n) || n < 0) return aviso('Escriba la cantidad de unidades (número entero)', 'bad');
  const corr = await motivoCorreccion(r); if (corr === false) return;
  registrar(r, { cantidad: n, bruto_g: n, metodo: 'CONTEO', observacion: $('#nota').value.trim() }, corr);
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
  if (esU(r)) return confirmarConteo();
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
    const v = ventana('Corregir ' + r.producto, `<p style="margin:0">Ya se registró ${cant(prev.neto_g, esU(r))}. El registro anterior se conserva y este lo reemplaza.</p>
      <label>Motivo de la corrección<input id="mc" placeholder="ej: se pesó con la tapa abierta"></label><button id="mcOk">Registrar corrección</button>`, { alCerrar: () => ok(false) });
    v.el.querySelector('#mcOk').onclick = () => { const m = v.el.querySelector('#mc').value.trim(); if (!m) return aviso('Indique el motivo', 'bad'); v.el.remove(); ok({ reemplaza_id: prev.id, motivo_correccion: m }); };
  });
}

function registrar(r, d, corr) {
  const calc = d.metodo === 'AGOTADO' ? { neto: 0, alerta: '' } : alertas(d.bruto_g, r);
  const p = Object.assign({ id: uuid(), procedimiento_id: st.proc.id, recipiente_id: r.id, fecha_hora: new Date().toISOString() }, d, corr || {});
  st.pesados[r.id] = Object.assign({}, p, { neto_g: calc.neto, tara_g: esU(r) ? 0 : r.tara_g, alerta: calc.alerta });
  guardarActivo(); CC.tocarSesion();
  encolar('pesajes_guardar', p);
  const P = partes(), et = etapa(), hecho = l => l.every(x => st.pesados[x.id]);
  aviso(`${r.producto} · ${cant(calc.neto, esU(r))} ✔`, 'ok', 1800);
  st.actual = siguiente(r.id) || r.id;
  pintarActual(); pintarLista(); alActual();
  if (esVendido(r.id) && pendientes().length && !pendientes().some(x => esVendido(x.id))) return setTimeout(finVendido, 600);   // 0.20.2
  if ((et === 'P' && hecho(P.p)) || (et === 'C' && hecho(P.u)) || !pendientes().length) return setTimeout(avanzar, 600);
}

/** "Sin movimiento": el producto no se vendió desde el último pesaje; se repite su contenido (el servidor lo recalcula). */
async function sinMovimiento(r) {
  const b = base(r); if (!b) return;
  const corr = await motivoCorreccion(r); if (corr === false) return;
  registrar(r, sinMovDatos(r, b), corr);
}
const sinMovDatos = (r, b) => ({ bruto_g: esU(r) ? b.neto : Math.round((b.neto + Number(r.tara_g)) * 100) / 100, metodo: 'SIN_MOVIMIENTO', observacion: 'Sin movimiento: repite ' + nombreProc(b.tipo, b.turno) + (b.repo ? (b.repo > 0 ? ' + reposición' : ' − salida') : '') });

/** Marca varios pendientes de una vez como sin movimiento (desde la ventana Terminar). */
function sinMovimientoVarios(lista) {
  lista.forEach(r => {
    const d = sinMovDatos(r, base(r)), calc = alertas(d.bruto_g, r);
    const p = Object.assign({ id: uuid(), procedimiento_id: st.proc.id, recipiente_id: r.id, fecha_hora: new Date().toISOString() }, d);
    st.pesados[r.id] = Object.assign({}, p, { neto_g: calc.neto, tara_g: esU(r) ? 0 : r.tara_g, alerta: '' });
    encolar('pesajes_guardar', p);
  });
  guardarActivo(); CC.tocarSesion();
  aviso(`${lista.length} marcados sin movimiento ✔`, 'ok', 2500);
  pintarActual(); pintarLista();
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

/* ================= Pantalla encendida (Android) =================
   Si la pantalla se apaga, Chrome suspende la página y se corta la balanza.
   Mientras se pesa se pide mantenerla encendida (Screen Wake Lock). */
let wake = null, quiereWake = false;
async function pantallaEncendida(si) {
  quiereWake = si;
  try {
    if (si && !wake && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wake = await navigator.wakeLock.request('screen');
      wake.addEventListener('release', () => { wake = null; });
    } else if (!si && wake) { await wake.release(); wake = null; }
  } catch (e) { /* no disponible: se sigue igual */ }
}
document.addEventListener('visibilitychange', () => { if (quiereWake && document.visibilityState === 'visible') pantallaEncendida(true); });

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

/* ================= Entregar (procedimiento compartido) ================= */
function entregar(faltan, hechos) {
  encolar('procedimiento_entregar', { id: st.proc.id });
  localStorage.removeItem(K_ACTIVO);
  st.vista = 'fin'; pantallaEncendida(false);
  const nom = nombreProc(st.proc.tipo, st.proc.turno);
  app.innerHTML = `<main><section class="card" style="display:grid;gap:14px;max-width:560px;margin:40px auto;text-align:center">
    <h1>${nom}: queda en curso</h1>
    <p>Usted registró <b>${hechos}</b>. Quedan <b>${faltan}</b> para quien sigue.</p>
    <p class="aviso" style="margin:0;text-align:left">La vendedora entra con <b>su nombre y PIN</b> y toca <b>Continuar ${nom}</b>. Verá lo que usted ya registró (no se repite) y solo hace lo que falta. Ella lo termina.</p>
    <p class="mut" id="finCola"></p><button class="big" id="fSalir">Cerrar sesión</button></section></main>`;
  const fc = () => { const n = cola().length; const el = $('#finCola'); if (el) el.textContent = n ? `Enviando ${n} registros… no cierre esta ventana hasta que diga "Todo enviado".` : 'Todo enviado ✔'; };
  fc(); const t = setInterval(() => { if (!$('#finCola')) return clearInterval(t); fc(); }, 1000);
  $('#fSalir').onclick = () => { CC.cerrarSesion(); location.reload(); };
}

/** Lista corta de lo que falta: nombres de lo que se pesa; lo que se cuenta, por nombre solo si son pocos. */
function resumenFaltan(faltan) {
  const p = faltan.filter(r => !esU(r)), u = faltan.filter(esU), nom = l => l.map(r => esc(r.producto)).join(', ');
  const partes_ = [];
  if (p.length) partes_.push(`<b>por pesar ${p.length}</b> (${nom(p)})`);
  if (u.length) partes_.push(`<b>por contar ${u.length}</b>${u.length <= 6 ? ` (${nom(u)})` : ''}`);
  return partes_.join(' · ');
}

/* ================= Vendido en este turno (0.14.0) =================
   Solo para los usuarios que indica el servidor (VENTAS_TURNO_USUARIOS), que además lo valida. */
const veVentas = () => !!st.user && ((CC.catalogo && CC.catalogo.ventas_turno) || []).includes(st.user.id);
const esVendido = id => !!(st.vend && st.proc && st.vend.proc === st.proc.id && st.vend.ids.includes(id));
const marcarVendidos = c => { st.vend = { proc: st.proc.id, ids: c.filas.flatMap(f => f.recipientes) }; };
/** 0.20.2: «Revisar primero lo vendido»: la lista muestra solo lo vendido y pasa de uno a otro sin volver a abrir la ventana. */
const soloVend = () => !!(st.soloVend && st.vend && st.proc && st.vend.proc === st.proc.id);
function finVendido() {
  if (document.querySelector('.modal')) return;
  const resto = pendientes().filter(r => !esVendido(r.id)), conBase = resto.filter(r => base(r)), sinBase = resto.filter(r => !base(r));
  const v = ventana('✔ Todo lo vendido está registrado', `
    <p class="aviso ok" style="margin:0">Ya pesó o contó los ${recs().filter(r => esVendido(r.id)).length} productos vendidos en este turno.</p>
    <p style="margin:0">Quedan ${resto.length} sin revisar: ${resumenFaltan(resto)}.</p>
    ${sinBase.length ? `<p class="aviso warn" style="margin:0">${sinBase.length} no tienen registro anterior y hay que pesarlos o contarlos: ${esc(sinBase.map(r => r.producto).join(', '))}.</p>` : ''}
    ${conBase.length ? `<button class="big ok" id="fvSM">Marcar los otros ${conBase.length} sin movimiento y seguir</button>` : ''}
    <button class="${conBase.length ? 'sec' : 'big ok'}" id="fvVer">Revisar el resto de los productos</button>
    <button class="sec" data-cerrar>Volver</button>`);
  v.el.querySelector('#fvVer').onclick = () => { v.el.remove(); st.soloVend = false; guardarActivo(); st.actual = (resto[0] || recs()[0]).id; irPesaje(); };
  const sm = v.el.querySelector('#fvSM');
  if (sm) sm.onclick = async () => {
    v.el.remove();
    if (!(await sinMovPendientes(conBase))) return;   // apareció una venta nueva: queda marcada como vendida para pesarla
    const P = partes(), hecho = l => l.every(x => st.pesados[x.id]), t = new Date().toISOString();
    if (hecho(P.p)) cerradas().P = cerradas().P || t;
    if (hecho(P.u)) cerradas().C = cerradas().C || t;
    if (pendientes().length) { st.soloVend = false; guardarActivo(); st.actual = pendientes()[0].id; aviso('Falta pesar o contar los que no tienen registro anterior', 'warn', 6000); return irPesaje(); }
    st.soloVend = false; guardarActivo(); irPesaje(); avanzar();
  };
}
async function pedirVendido(turno) {
  try { const c = await Promise.race([llamar('ventas_turno', { sucursal_id: st.suc, turno: turno || '' }), espera(40000).then(() => null)]); return c && c.disponible ? c : null; }
  catch (e) { return null; }
}
async function verVendido(turno) {
  const v = ventana('Vendido en este turno', '<div data-c style="display:grid;gap:12px"></div>'), C = v.el.querySelector('[data-c]');
  const cargar = async t => {
    C.innerHTML = '<p class="mut" style="margin:0">Leyendo ventas del CRM…</p>';
    const c = await pedirVendido(t);
    if (!v.el.isConnected) return;
    if (!c) { C.innerHTML = '<p class="aviso warn" style="margin:0">No se pudieron leer las ventas del CRM ahora.</p><button class="sec" data-re>Intentar de nuevo</button>'; C.querySelector('[data-re]').onclick = () => cargar(t); return; }
    const pesando = st.vista === 'pesaje' && st.proc, cierre = pesando && st.proc.tipo === 'CIERRE' && st.proc.turno === c.turno;
    const q = (f, n) => f.unidad ? cant(n, f.unidad === 'u') : g(n);
    const fila = f => {
      const u = f.unidad === 'u', d = Number(f.dif);
      const est = f.registrado === undefined ? '' : `<span class="${f.cuadra ? '' : 'crm-l dif'}" style="font-size:14px">Registrado al cierre: <b>${q(f, f.registrado)}</b> ${f.cuadra ? '✔ cuadra' : `→ ${d < 0 ? 'faltan' : 'sobran'} ${q(f, Math.abs(d))}`}</span>`;
      const id = f.recipientes.find(i => !st.pesados[i]) || f.recipientes[0];
      return `<div class="difcrm"><div class="row spread"><b>${esc(f.producto)}</b>${pesando && id && recs().some(r => r.id === id) ? `<button class="sec sm" data-ir="${esc(id)}">${u ? 'Contar' : 'Pesar'}</button>` : ''}</div>
        <span>Vendido <b>${q(f, f.vendido)}</b> · ${f.ventas} ${f.ventas === 1 ? 'venta' : 'ventas'} · última ${fecha(f.ultima).slice(-5)}</span>
        ${f.esperado === undefined ? `<span class="mut">${f.unidad ? (c.turno ? 'Sin apertura registrada: no se puede calcular cuánto debería quedar' : '') : 'No está en el inventario con ese nombre'}</span>` : `<span>Debería quedar: <b>${q(f, f.esperado)}</b></span>`}${est}</div>`;
    };
    const nomT = { AM: 'Turno AM', PM: 'Turno PM', UNICO: 'Turno de hoy' };
    C.innerHTML = `${c.turnos.length > 1 ? `<div class="row" style="gap:6px">${c.turnos.map(x => `<button class="sm ${x === c.turno ? '' : 'sec'}" data-tu="${x}">${nomT[x] || x}</button>`).join('')}</div>` : ''}
      <p class="mut" style="margin:0">${c.turno ? `<b>${nomT[c.turno] || c.turno}</b> · desde la apertura (${fecha(c.desde).slice(-5)}) hasta ${c.abierto ? 'ahora' : 'la apertura siguiente'} (${fecha(c.hasta).slice(-5)})` : 'Todavía no hay apertura hoy: se muestra lo vendido en el día'} · ${c.filas.length} ${c.filas.length === 1 ? 'producto' : 'productos'}</p>
      <div style="display:grid;gap:8px;max-height:48vh;overflow:auto">${c.filas.map(fila).join('') || '<p class="aviso" style="margin:0">Aún no hay ventas registradas en el CRM.</p>'}</div>
      <p class="mut" style="margin:0;font-size:13px">Solo incluye ventas registradas en el CRM. Si algo salió sin registrarse, no aparece aquí: para detectarlo hay que pesar y contar todo.</p>
      <div class="row">${cierre && c.filas.some(f => f.recipientes.some(i => !st.pesados[i])) ? '<button class="ok" data-pri>Revisar primero lo vendido</button>' : ''}<button class="sec" data-act>Actualizar</button></div>`;
    C.querySelectorAll('[data-tu]').forEach(b => b.onclick = () => cargar(b.dataset.tu));
    C.querySelector('[data-act]').onclick = () => cargar(c.turno);
    C.querySelectorAll('[data-ir]').forEach(b => b.onclick = () => { st.actual = b.dataset.ir; v.cerrar(); pintarActual(); pintarLista(); });
    const pri = C.querySelector('[data-pri]');
    if (pri) pri.onclick = () => { marcarVendidos(c); st.soloVend = true; guardarActivo(); st.actual = siguiente(st.actual) || st.actual; v.cerrar(); pintarActual(); pintarLista(); };
  };
  cargar(turno);
}

/* ================= Cierre contra ventas y stock online (0.13.0) ================= */
const espera = ms => new Promise(ok => setTimeout(ok, ms));
/** Espera que los pesajes lleguen al servidor y pide la comparación. null o disponible:false = no se pudo (nunca frena el cierre). */
async function compararCrm() {
  if (!navigator.onLine) return null;
  enviarCola();
  for (let i = 0; i < 40 && cola().length; i++) await espera(500);
  if (cola().length) return null;
  try { return await Promise.race([llamar('procedimiento_comparar', { id: st.proc.id }), espera(40000).then(() => null)]); }
  catch (e) { return null; }
}
function avisoDiferencias(c, obs, finalizar) {
  const n = c.diferencias.length;
  const fila = d => {
    const u = d.unidad === 'u', q = x => cant(Math.abs(Number(x)), u), l = [];
    if (d.venta_estado === 'REVISAR') { const x = Number(d.diferencia);
      l.push(`<b>Ventas:</b> salió ${cant(d.salida, u)}, vendido ${cant(d.vendido_crm, u)}${Number(d.retiros_crm) ? `, retirado ${cant(d.retiros_crm, u)}` : ''} → <b>${x > 0 ? `${q(x)} sin venta registrada` : `${q(x)} vendidos de más`}</b>`); }
    if (d.stock_estado === 'REVISAR') { const x = Number(d.dif_stock);
      l.push(`<b>Stock online:</b> dice ${cant(d.stock_crm, u)}, usted registró ${cant(d.fisico, u)} → <b>${x < 0 ? 'faltan' : 'sobran'} ${q(x)}</b>`); }
    return `<div class="difcrm"><div class="row spread"><b>${esc(d.producto)}</b><button class="sec sm" data-rev="${esc(String(d.recipientes).split(',')[0])}">${u ? 'Volver a contar' : 'Volver a pesar'}</button></div>${l.map(x => `<span>${x}</span>`).join('')}</div>`;
  };
  const peso = d => Math.max(Math.abs(Number(d.diferencia) || 0), Math.abs(Number(d.dif_stock) || 0));
  const v = ventana(`${n} ${n === 1 ? 'producto no cuadra' : 'productos no cuadran'}`, `
    <p class="aviso warn" style="margin:0">El cierre aún no termina. Revise estos productos: puede ser una venta sin registrar, un retiro, o un error al pesar o contar. Si faltó una venta, regístrela en el CRM y toque <b>Comparar de nuevo</b>.</p>
    <div style="display:grid;gap:8px;max-height:46vh;overflow:auto">${c.diferencias.slice().sort((a, b) => peso(b) - peso(a)).map(fila).join('')}</div>
    <button class="sec" id="dRe">Ya registré la venta: comparar de nuevo</button>
    <label>Explicación (opcional)<textarea id="dObs" placeholder="ej: se rompió una unidad">${esc(obs)}</textarea></label>
    <button class="big ok" id="dOk">Terminar con ${n === 1 ? 'esta diferencia' : 'estas diferencias'}</button>`);
  v.el.querySelectorAll('[data-rev]').forEach(b => b.onclick = () => { st.obs = v.el.querySelector('#dObs').value.trim(); st.actual = b.dataset.rev; v.cerrar(); pintarActual(); pintarLista(); });
  v.el.querySelector('#dRe').onclick = async e => {
    const b = e.target, txt = b.textContent; b.disabled = true; b.textContent = 'Comparando…';
    const c2 = await compararCrm();
    if (!v.el.isConnected) return;      // cerró la ventana o terminó mientras comparaba
    if (!c2 || !c2.disponible) { b.disabled = false; b.textContent = txt; return aviso('No se pudo comparar ahora. Intente de nuevo o termine igual.', 'warn', 6000); }
    const nota = v.el.querySelector('#dObs').value.trim() || obs;
    v.el.remove();
    if (c2.diferencias.length) { aviso(`Quedan ${c2.diferencias.length} por revisar`, 'warn', 4000); return avisoDiferencias(c2, nota, finalizar); }
    finalizar(nota, c2);
  };
  v.el.querySelector('#dOk').onclick = () => finalizar(v.el.querySelector('#dObs').value.trim() || obs, c);
}

/* ================= Etapas (0.20.1) ================= */
/** Marca como sin movimiento los de la lista que no aparecen vendidos en el CRM. true si quedó todo registrado. */
async function sinMovPendientes(lista) {
  if (!(await confirmar('¿Sin movimiento?', `Se repetirá el último contenido de ${lista.length} productos. Use esto solo si no hubo ventas de ellos.`, { si: 'Sí, no se vendieron' }))) return false;
  let sinVenta = lista;
  if (veVentas() && st.proc.tipo === 'CIERRE') {   // lo que aparece vendido en el CRM no se marca: hay que pesarlo
    aviso('Revisando las ventas del CRM…', 'info', 2500);
    const c = await pedirVendido(st.proc.turno);
    if (c) marcarVendidos(c); else aviso('No se pudieron revisar las ventas: se marcan todos los que eligió', 'warn', 5000);
    sinVenta = lista.filter(r => !esVendido(r.id));
  }
  if (sinVenta.length) sinMovimientoVarios(sinVenta);
  const quedan = lista.filter(r => !st.pesados[r.id]);
  if (quedan.length) { aviso(`${quedan.length} con ventas en el CRM no se marcaron: péselos o cuéntelos`, 'warn', 7000); st.actual = quedan[0].id; pintarActual(); pintarLista(); return false; }
  return true;
}

/** 1 · Cerrar pesaje (P) o 2 · Cerrar conteo (C): resumen de esa parte y paso a la siguiente. */
function cerrarParte(x) {
  if (document.querySelector('.modal')) return;
  const P = partes(), lista = x === 'P' ? P.p : P.u, falt = lista.filter(r => !st.pesados[r.id]), conBase = falt.filter(r => base(r));
  const ps = lista.map(r => st.pesados[r.id]).filter(Boolean), nom = x === 'P' ? 'pesaje' : 'conteo';
  const sig = etapas()[etapas().indexOf(x) + 1], txtSig = sig === 'C' ? 'contar las unidades' : 'contar el efectivo';
  const v = ventana(x === 'P' ? '1 · Cerrar pesaje' : '2 · Cerrar conteo', `
    <div class="cuenta"><div><span>${x === 'P' ? 'Pesados' : 'Contados'}</span><b>${ps.length}/${lista.length}</b></div><div><span>Sin movimiento</span><b>${ps.filter(p => p.metodo === 'SIN_MOVIMIENTO').length}</b></div>${x === 'P' ? `<div><span>Manuales</span><b>${ps.filter(p => p.metodo === 'MANUAL').length}</b></div>` : ''}<div><span>Con alerta</span><b>${ps.filter(p => p.alerta).length}</b></div></div>
    ${falt.length ? `<p class="aviso warn" style="margin:0">Faltan ${falt.length}: ${resumenFaltan(falt)}.</p>` : `<p class="aviso ok" style="margin:0">${x === 'P' ? 'Todo pesado' : 'Todo contado'} ✔ Ya quedó guardado: si llega un pedido, atiéndalo y siga después.</p>`}
    ${conBase.length ? `<button class="sec" id="eSM">Marcar ${conBase.length} como sin movimiento</button>` : ''}
    <div class="row"><button class="big ok" id="eOk">Cerrar ${nom}${falt.length ? ' igual' : ''} y ${txtSig}</button><button class="sec" data-cerrar>${falt.length ? (x === 'P' ? 'Seguir pesando' : 'Seguir contando') : 'Volver'}</button></div>`);
  const eSM = v.el.querySelector('#eSM');
  if (eSM) eSM.onclick = async () => { v.el.remove(); if (await sinMovPendientes(conBase)) cerrarParte(x); };
  v.el.querySelector('#eOk').onclick = async () => {
    v.el.remove();
    if (falt.length && !(await confirmar('¿Cerrar con faltantes?', `Quedan ${falt.length} sin ${x === 'P' ? 'pesar' : 'contar'}. Al terminar tendrá que explicar por qué en observaciones.`, { si: `Cerrar ${nom} igual`, no: 'Volver' }))) return cerrarParte(x);
    cerradas()[x] = new Date().toISOString(); guardarActivo(); CC.tocarSesion();
    aviso(`✔ ${x === 'P' ? 'Pesaje' : 'Conteo'} cerrado`, 'ok', 3000);
    const u0 = sig === 'C' && P.u.find(r => !st.pesados[r.id]);
    if (u0) { st.actual = u0.id; return irPesaje(); }   // sigue contando
    irPesaje(); avanzar();
  };
}

/** 3 · Efectivo: se cuenta y se envía de inmediato (en el servidor vale el último conteo de cada procedimiento). */
function pasoEfectivo() {
  if (document.querySelector('.modal')) return;
  const e0 = st.efe && st.efe.proc === st.proc.id ? st.efe : null;
  const v = ventana('3 · Efectivo en caja al ' + (st.proc.tipo === 'CIERRE' ? 'terminar' : 'empezar') + ' el turno', `
    <p class="mut" style="margin:0">Cuente el dinero de la caja. Escriba el total de billetes y el total de monedas. Si no hay, escriba 0.</p>
    <div class="row" style="gap:10px"><label style="flex:1;min-width:130px">Billetes: total en $<input id="eBil" inputmode="numeric" autocomplete="off" value="${e0 && e0.billetes !== null ? e0.billetes : ''}"></label>
      <label style="flex:1;min-width:130px">Monedas: total en $<input id="eMon" inputmode="numeric" autocomplete="off" value="${e0 && e0.monedas !== null ? e0.monedas : ''}"></label></div>
    <span class="mut" id="eTot"></span>
    <div class="row"><button class="big ok" id="eGua">Guardar efectivo</button><button class="sec" id="eSin">Seguir sin contarlo</button><button class="sec" data-cerrar>Volver</button></div>`);
  const tBil = v.el.querySelector('#eBil'), tMon = v.el.querySelector('#eMon');
  const totEfe = () => { const b = CC.montoDe(tBil), m = CC.montoDe(tMon); v.el.querySelector('#eTot').innerHTML = b === null && m === null ? '' : `Total: <b>${CC.pesos((b || 0) + (m || 0))}</b>`; };
  [tBil, tMon].forEach(i => { CC.campoMonto(i); i.addEventListener('input', totEfe); });
  totEfe(); if (matchMedia('(min-width: 640px)').matches) tBil.focus();
  const listo = () => { cerradas().E = new Date().toISOString(); guardarActivo(); CC.tocarSesion(); v.el.remove(); irPesaje(); terminar(); };
  v.el.querySelector('#eSin').onclick = async () => {
    v.el.remove();
    if (!(await confirmar('¿Seguir sin contar el efectivo?', 'El efectivo quedará sin contar en este procedimiento.', { si: 'Seguir sin contarlo', no: 'Volver a contar' }))) return pasoEfectivo();
    listo();
  };
  v.el.querySelector('#eGua').onclick = async () => {
    const vacio = [tBil, tMon].filter(i => CC.montoDe(i) === null), nB = CC.montoDe(tBil), nM = CC.montoDe(tMon);
    if (vacio.length) { vacio[0].focus(); return aviso(`Faltan ${vacio.length === 2 ? 'los billetes y las monedas' : vacio[0] === tBil ? 'los billetes' : 'las monedas'}. Si no hay, escriba 0.`, 'bad', 5000); }
    // 0.18.0: los billetes chilenos suman miles exactos y las monedas de 10 en 10 (evita escribirlos al revés)
    if (nB % 1000) { tBil.focus(); return aviso(`Billetes: ${CC.pesos(nB)} no puede ser, los billetes suman miles exactos. ¿Escribió las monedas en billetes?`, 'bad', 8000); }
    if (nM % 10) { tMon.focus(); return aviso(`Monedas: ${CC.pesos(nM)} no puede ser, las monedas suman de 10 en 10. Revise el monto.`, 'bad', 8000); }
    if (nM > 20000 && !(await confirmar('¿Tantas monedas?', `Escribió ${CC.pesos(nM)} en monedas y ${CC.pesos(nB)} en billetes. Revise que no estén al revés.`, { si: 'Está bien así', no: 'Corregir' }))) return tMon.focus();
    st.efe = { proc: st.proc.id, billetes: nB, monedas: nM, hora: new Date().toISOString(), enviado: true };
    encolar('caja_contar', { id: uuid(), procedimiento_id: st.proc.id, billetes: nB, monedas: nM, fecha_hora: st.efe.hora });
    aviso(`✔ Efectivo guardado: ${CC.pesos(nB + nM)}`, 'ok', 3000);
    listo();
  };
}

/* ================= Término ================= */
function terminar() {
  if (document.querySelector('.modal')) return;
  const faltan = pendientes(), ps = Object.values(st.pesados);
  const man = ps.filter(p => p.metodo === 'MANUAL').length, al = ps.filter(p => p.alerta), sm = ps.filter(p => p.metodo === 'SIN_MOVIMIENTO').length;
  const faltanConBase = faltan.filter(r => base(r));
  const min = Math.round((Date.now() - (st.proc.t0 || Date.now())) / 60000);
  const efeOk = !!(st.efe && st.efe.proc === st.proc.id && st.efe.enviado);
  const v = ventana('Terminar ' + nombreProc(st.proc.tipo, st.proc.turno), `
    <div class="cuenta"><div><span>Registrados</span><b>${ps.length}/${recs().length}</b></div><div><span>Sin movimiento</span><b>${sm}</b></div><div><span>Manuales</span><b>${man}</b></div><div><span>Con alerta</span><b>${al.length}</b></div></div>
    ${faltanConBase.length ? `<div class="aviso" style="margin:0;display:grid;gap:8px"><span>Si ${faltanConBase.length === faltan.length ? 'los que faltan' : faltanConBase.length + ' de los que faltan'} <b>no se vendieron</b> desde el último pesaje, puede marcarlos sin pesar.</span>
      <button class="sec" id="tSM">Marcar ${faltanConBase.length} como sin movimiento</button></div>` : ''}
    ${faltan.length ? `<div class="aviso" style="margin:0;display:grid;gap:8px"><span><b>¿Otra persona sigue?</b> Si usted hizo una parte (ej. las cepas) y la vendedora continúa con el resto, deje el procedimiento <b>en curso</b>: no hace falta explicar los que faltan.</span>
      <button class="ok" id="tEnt">Dejar los ${faltan.length} restantes para quien sigue</button></div>` : ''}
    ${faltan.length ? `<p class="aviso warn" style="margin:0">Faltan ${faltan.length}: ${resumenFaltan(faltan)}. Si nadie más los hará, indique el motivo en observaciones.</p>` : '<p class="aviso ok" style="margin:0">Todos los recipientes pesados ✔</p>'}
    ${al.length ? `<p class="mut" style="margin:0">Con alerta: ${al.map(p => esc((recs().find(r => r.id === p.recipiente_id) || {}).producto || p.recipiente_id)).join(', ')}</p>` : ''}
    <label>Observaciones${faltan.length ? ' (obligatorio)' : ' (opcional)'}<textarea id="tObs" placeholder="ej: se repuso almendras a mitad de turno">${esc(st.obs || '')}</textarea></label>
    <div class="row spread aviso ${efeOk ? 'ok' : 'warn'}" style="margin:0"><span>Efectivo: ${efeOk ? `<b>${CC.pesos(st.efe.billetes + st.efe.monedas)}</b> ✔` : 'sin contar'}</span><button class="sec sm" id="tEfe">${efeOk ? 'Cambiar' : 'Contar ahora'}</button></div>
    <p class="mut" style="margin:0">Tiempo de esta sesión: ${min} min</p>
    <div class="row"><button class="big ok" id="tOk">Terminar procedimiento</button>${faltan.length ? '<button class="sec" data-cerrar>Seguir pesando</button>' : ''}</div>`);
  v.el.querySelector('#tEfe').onclick = () => { st.obs = v.el.querySelector('#tObs').value.trim(); v.el.remove(); pasoEfectivo(); };
  const tEnt = v.el.querySelector('#tEnt');
  if (tEnt) tEnt.onclick = () => { v.el.remove(); entregar(faltan.length, ps.length); };
  const tSM = v.el.querySelector('#tSM');
  if (tSM) tSM.onclick = async () => { v.el.remove(); if (await sinMovPendientes(faltanConBase)) terminar(); };
  v.el.querySelector('#tOk').onclick = async e => {
    const obs = st.obs = v.el.querySelector('#tObs').value.trim();
    if (faltan.length && !obs) return aviso('Escriba por qué faltan recipientes', 'bad');
    if (!efeOk && !cerradas().E) {   // terminó sin pasar por la etapa de efectivo
      if (!(await confirmar('Falta el efectivo', 'Cuente el dinero de la caja antes de terminar.', { si: 'Terminar sin contarlo', no: 'Contar ahora' }))) { v.el.remove(); return pasoEfectivo(); }
    }
    if (st.proc.tipo !== 'CIERRE') return finalizar(obs);
    // Cierre: antes de terminar se compara con las ventas y el stock online. Si no se puede, el cierre sigue igual.
    e.target.disabled = true; e.target.textContent = 'Comparando con ventas y stock online…';
    const c = await compararCrm();
    if (!v.el.isConnected) return;      // volvió a pesar mientras comparaba
    if (c && c.disponible && c.diferencias.length) { v.el.remove(); return avisoDiferencias(c, obs, finalizar); }
    finalizar(obs, c || { disponible: false });
  };
  const finalizar = (obs, c) => {
    if (st.efe && st.efe.proc === st.proc.id && !st.efe.enviado) encolar('caja_contar', { id: uuid(), procedimiento_id: st.proc.id, billetes: st.efe.billetes, monedas: st.efe.monedas, fecha_hora: st.efe.hora });
    st.efe = null;
    encolar('procedimiento_terminar', { id: st.proc.id, observaciones: obs });
    localStorage.removeItem(K_ACTIVO);
    // Cierre completo seguido de una apertura: se ofrece el cambio de turno de inmediato (las dos presentes)
    const sec = (st.est && st.est.secuencia) || [], iC = sec.findIndex(s => s.tipo === st.proc.tipo && s.turno === st.proc.turno);
    const apSig = st.proc.tipo === 'CIERRE' && !faltan.length && iC >= 0 && sec[iC + 1] && sec[iC + 1].tipo === 'APERTURA' ? sec[iC + 1] : null;
    document.querySelectorAll('.modal').forEach(m => m.remove());
    st.vista = 'fin'; st.obs = '';
    app.innerHTML = `<main><section class="card" style="display:grid;gap:14px;max-width:560px;margin:40px auto;text-align:center">
      <h1>✔ ${nombreProc(st.proc.tipo, st.proc.turno)} terminado</h1><p>${ps.length} de ${recs().length} recipientes · ${sm} sin movimiento · ${man} manuales · ${al.length} con alerta</p>
      ${!c ? '' : !c.disponible ? '<p class="aviso warn" style="margin:0">No se pudo comparar con las ventas ahora. El cierre vale igual; administración lo verá en el panel.</p>'
        : c.diferencias.length ? `<p class="aviso warn" style="margin:0">Terminado con ${c.diferencias.length} ${c.diferencias.length === 1 ? 'diferencia' : 'diferencias'} contra ventas o stock online. Administración las verá en el panel.</p>`
        : c.comparados ? `<p class="aviso ok" style="margin:0">Cuadra con las ventas y el stock online ✔ (${c.comparados} productos)</p>` : ''}
      <p class="mut" id="finCola"></p>${apSig ? `<div class="aviso ok" style="margin:0;display:grid;gap:8px;text-align:left"><span><b>¿Cambio de turno con las dos presentes?</b> Si pesaron y contaron juntas y no hay ventas entre medio, aprueben ahora que la <b>${nombreProc(apSig.tipo, apSig.turno)}</b> sea igual a este cierre: no se pesa dos veces.</span>
        <button class="big ok" id="fTras" disabled>Aprobar ${nombreProc(apSig.tipo, apSig.turno)} igual a este cierre</button></div>` : ''}
      <button class="big" id="fSalir">Cerrar sesión</button><button class="sec" id="fVolver">Volver al inicio</button></section></main>`;
    const fc = () => { const n = cola().length; const el = $('#finCola'); if (el) el.textContent = n ? `Enviando ${n} registros… no cierre esta ventana hasta que diga "Todo enviado".` : 'Todo enviado ✔';
      const ft = $('#fTras'); if (ft) ft.disabled = n > 0; };
    if (apSig) $('#fTras').onclick = () => traspaso(apSig, { tipo: st.proc.tipo, turno: st.proc.turno, procedimiento: { trabajadora: st.user.nombre } });
    fc(); const t = setInterval(() => { if (!$('#finCola')) return clearInterval(t); fc(); }, 1000);
    $('#fSalir').onclick = () => { CC.cerrarSesion(); location.reload(); };
    $('#fVolver').onclick = () => { st.ceroOk = false; pantallaInicio(); };
  };
}

iniciar().catch(errorFatal);
})();
