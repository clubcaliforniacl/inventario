/* Panel administrativo (etapa 7) */
(() => {
const { $, esc, g, cant, fecha, llamar, aviso } = CC;
/** ¿El registro es de un producto por unidades (conteo)? */
/** Filtro "Tipo": productos que se pesan / por unidades. */
const okMed = id => !st.f.med || (CC.esU(rec(id)) ? 'UNIDADES' : 'PESO') === st.f.med;
const uP = p => p.unidad === 'u' || CC.esU(rec(p.recipiente_id));
const app = $('#app');
const NOM = { APERTURA: 'Apertura', CIERRE: 'Cierre' };
const proc = (tipo, turno) => (NOM[tipo] || tipo) + (turno === 'UNICO' ? '' : ' ' + turno);
const hoyLocal = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
const sumaDias = (f, n) => new Date(Date.parse(f + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const ALERTA_TXT = { NEGATIVO: 'Negativo (TARA)', BRUTO_MENOR_TARA: 'Bruto < tara', DIF_VS_CIERRE: 'No coincide con cierre', AUMENTO: 'Aumentó', DIF_GRANDE: 'Bajó mucho' };
const MAX_FILAS = 500;

const st = { user: null, tab: 'hoy', D: null, f: { desde: sumaDias(hoyLocal(), -6), hasta: hoyLocal(), suc: '', trab: '', rec: '', med: '' },
  opc: { soloAlertas: false, soloManuales: false, reemplazados: false, soloRelevantes: false } };

/* ---------- utilidades ---------- */
/** Otras personas que registraron en un procedimiento compartido (además de quien lo inició). */
const otros = p => String(p.participantes || '').split(',').filter(i => i && i !== p.trabajadora_id);
const nomT = id => id === 'AUTOMATICO' ? 'Automático' : (st.D.trabajadoras.find(t => t.id === id) || {}).nombre || id || '—';
const rec = id => st.D.recipientes.find(r => r.id === id) || { producto: '?' };
const nomS = id => (st.D.sucursales.find(s => s.id === id) || {}).nombre || id;
const tag = (txt, cls, ic) => `<span class="st ${cls || ''}">${ic ? `<i>${ic}</i>` : ''}${esc(txt)}</span>`;
const alertaTags = a => a ? a.split(',').map(x => tag(ALERTA_TXT[x] || x, /NEGATIVO|BRUTO/.test(x) ? 'bad' : 'warn', '!')).join(' ') : '';
const hora = iso => iso ? fecha(iso).slice(-5) : '—';
const signo = n => (n > 0 ? '+' : '') + g(n);

/** Tabla genérica: cols = [{h, v(row) → html, csv(row) → valor, num}] */
function tabla(cols, rows, max = MAX_FILAS) {
  const vis = rows.slice(0, max);
  return `${rows.length > max ? `<p class="mut">Mostrando ${max} de ${rows.length}. La descarga incluye todas.</p>` : ''}
    <div class="scroll"><table class="stack"><thead><tr>${cols.map(c => `<th class="${c.num ? 'num' : ''}">${esc(c.h)}</th>`).join('')}</tr></thead>
    <tbody>${vis.map(r => `<tr>${cols.map(c => `<td data-l="${esc(c.h)}" class="${c.num ? 'num' : ''}">${c.v(r) ?? ''}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${cols.length}" class="mut">Sin datos para estos filtros.</td></tr>`}</tbody></table></div>`;
}
/** CSV compatible con Excel en español (separador ; y coma decimal). */
function descargarCSV(nombre, cols, rows) {
  const cel = v => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return String(v).replace('.', ',');
    const s = String(v); return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const txt = '﻿' + [cols.map(c => cel(c.h)).join(';')].concat(rows.map(r => cols.map(c => cel(c.csv ? c.csv(r) : r[c.k])).join(';'))).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv;charset=utf-8' }));
  a.download = `${nombre}_${st.f.desde}_a_${st.f.hasta}.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/* ---------- datos derivados ---------- */
function derivados() {
  const D = st.D, f = st.f;
  const reemplazados = new Set(D.pesajes.filter(p => p.reemplaza_id).map(p => p.reemplaza_id));
  D.pesajes.forEach(p => { p.vigente = !reemplazados.has(p.id); });
  const pesF = D.pesajes.filter(p => (!f.trab || p.trabajadora_id === f.trab) && (!f.rec || p.recipiente_id === f.rec) && okMed(p.recipiente_id));
  const procF = D.procedimientos.filter(p => !f.trab || p.trabajadora_id === f.trab);
  // cumplimiento
  const hoy = D.hoy;
  const usados = new Set();
  const esperado = D.esperado.map(e => {
    const ps = D.procedimientos.filter(p => p.fecha_operacional === e.fecha && p.sucursal_id === e.sucursal_id && p.tipo === e.tipo && p.turno === e.turno);
    ps.forEach(p => usados.add(p.id));
    const hecho = ps.filter(p => p.estado !== 'EN_CURSO').pop(), curso = ps.find(p => p.estado === 'EN_CURSO');
    const estado = hecho ? hecho.estado : curso ? 'EN_CURSO' : e.fecha < hoy ? 'NO_REALIZADO' : e.fecha === hoy ? 'PENDIENTE' : 'PROGRAMADO';
    return Object.assign({}, e, { estado, p: hecho || curso || null, repeticiones: ps.length });
  });
  const extras = D.procedimientos.filter(p => !usados.has(p.id));
  return { pesF, procF, esperado, extras };
}

/* ---------- inicio ---------- */
const K_ACT = 'cc_panel_act';
/** 0.29.1: «Actualizar»: baja la versión publicada (saltándose las copias guardadas) y recarga en la misma pestaña y con los mismos filtros. */
$('#btnAct').onclick = async e => {
  const b = e.currentTarget; b.disabled = true; b.textContent = 'Actualizando…';
  try {
    const bajar = u => fetch(u, { cache: 'reload', signal: AbortSignal.timeout(15000) }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); });
    const [html] = await Promise.all(['panel.html', 'index.html', 'recipientes.html'].map(bajar));
    const ver = (html.match(/js\/comun\.js\?v=([\d.]+)/) || [])[1] || '';
    sessionStorage.setItem(K_ACT, JSON.stringify({ ver, antes: CC.PAG_VER, u: st.user && st.user.id, tab: st.tab, f: st.f }));
    location.reload();
  } catch (err) { b.disabled = false; b.textContent = '↻ Actualizar'; aviso('No se pudo actualizar. Revise la conexión a internet e intente de nuevo.', 'bad', 6000); }
};
function trasActualizar() {
  let a = null; try { a = JSON.parse(sessionStorage.getItem(K_ACT)); } catch (e) { /* nada */ }
  sessionStorage.removeItem(K_ACT);
  if (!a) return;
  if (a.u === st.user.id) { st.tab = a.tab || st.tab; Object.assign(st.f, a.f); }
  aviso(a.ver && a.ver !== CC.PAG_VER ? 'Todavía no llega la versión nueva. Cierre la aplicación y ábrala de nuevo.'
    : a.antes !== CC.PAG_VER ? `Actualizado a la versión ${CC.PAG_VER} ✔` : `Datos al día ✔ Ya tenía la última versión (${CC.PAG_VER}).`, a.ver && a.ver !== CC.PAG_VER ? 'warn' : 'ok', 5000);
}
async function iniciar() {
  st.user = await CC.requerirSesion(app, { soloAdmin: true });
  trasActualizar();
  $('#usuario').textContent = st.user.nombre; $('#btnSalir').classList.remove('hidden');
  render(); await cargar();
}
$('#btnSalir').onclick = () => { CC.salir(); };

async function cargar() {
  $('#vista').innerHTML = '<p class="mut" role="status">Cargando datos… (puede tardar unos segundos)</p>';
  try {
    st.D = await llamar('panel_datos', { desde: st.f.desde, hasta: st.f.hasta, sucursal_id: st.f.suc });
    const pi = st.D.piloto || {}, dia = f => f.split('-').reverse().join('-');
    if (pi.recortado) { st.f.desde = pi.inicio; $('#fDes').value = pi.inicio; }
    $('#avisoPiloto').innerHTML = pi.es ? `<p class="aviso warn" style="margin:0"><b>Prueba piloto</b> (antes del ${dia(pi.inicio)}). Se ve aparte y no se suma a las estadísticas oficiales. <button class="sm" data-piloto="0">Volver a los datos oficiales</button></p>`
      : pi.recortado ? `<p class="aviso" style="margin:0">Se muestra desde el inicio oficial (${dia(pi.inicio)}). <button class="sm sec" data-piloto="1">Ver la prueba piloto aparte</button></p>` : '';
    $('#avisoPiloto').querySelectorAll('[data-piloto]').forEach(b => { b.onclick = () => verPiloto(b.dataset.piloto === '1'); });
    const bp = $('#btnPil'); if (bp) { bp.textContent = pi.es ? 'Datos oficiales' : 'Prueba piloto'; bp.classList.toggle('on', !!pi.es); }
    if (st.D.ve_caja && !app.querySelector('[data-t="caja"]')) app.querySelector('.tabs:not(.mas)').insertAdjacentHTML('beforeend', `<button data-t="caja" class="${st.tab === 'caja' ? 'on' : ''}">Efectivo</button>`);
    st.bajo = null;
    st.caja = null; pintarFiltros(); pintar(); leerMovCrm();
  } catch (e) {
    if (e.codigo === 'SESION' || e.codigo === 'PIN') { aviso('La sesión expiró', 'warn'); setTimeout(() => location.reload(), 1000); return; }
    $('#vista').innerHTML = `<p class="aviso bad"></p>`; $('#vista p').textContent = e.message;
  }
}

// 0.19.0: seis pestañas principales; el resto queda en «Más»
const TABS = [['hoy', 'Hoy'], ['tur', 'Turnos'], ['res', 'Histórico'], ['rep', 'Movimientos'], ['per', 'Personal']];
const MAS = [['inv', 'Inventario por día'], ['crm', 'Ventas CRM'], ['cump', 'Cumplimiento'], ['proc', 'Procedimientos'], ['pes', 'Pesajes'], ['dif', 'Diferencias'], ['inc', 'Incidencias'], ['tar', 'Taras'], ['conf', 'Calendario de turnos']];
function render() {
  app.innerHTML = `<main>
    <section class="card" style="display:grid;gap:12px">
      <div class="filtros" id="filtros">
        <label>Desde<input type="date" id="fDes" value="${st.f.desde}"></label>
        <label>Hasta<input type="date" id="fHas" value="${st.f.hasta}"></label>
        <div class="row" style="gap:6px"><button class="sec sm" data-r="0">Hoy</button><button class="sec sm" data-r="6">7 días</button><button class="sec sm" data-r="29">30 días</button><button class="sec sm" id="btnPil">Prueba piloto</button></div>
        <label>Sucursal<select id="fSuc"><option value="">Todas</option></select></label>
        <label>Trabajadora<select id="fTra"><option value="">Todas</option></select></label>
        <label>Tipo<select id="fMed"><option value="">Todos</option><option value="PESO" ${st.f.med === 'PESO' ? 'selected' : ''}>Se pesan</option><option value="UNIDADES" ${st.f.med === 'UNIDADES' ? 'selected' : ''}>Por unidades</option></select></label>
        <label>Recipiente<select id="fRec"><option value="">Todos</option></select></label>
      </div>
      <nav class="tabs">${TABS.map(([k, t]) => `<button data-t="${k}" class="${k === st.tab ? 'on' : ''}">${t}</button>`).join('')}</nav>
      <nav class="tabs mas"><span class="mut">Más:</span>${MAS.map(([k, t]) => `<button data-t="${k}" class="${k === st.tab ? 'on' : ''}">${t}</button>`).join('')}</nav>
    </section>
    <div id="avisoPiloto"></div><section class="card" id="vista"></section></main>`;
  $('#fDes').onchange = e => { st.f.desde = e.target.value; cargar(); };
  $('#fHas').onchange = e => { st.f.hasta = e.target.value; cargar(); };
  $('#fSuc').onchange = e => { st.f.suc = e.target.value; st.f.rec = ''; cargar(); };
  $('#fTra').onchange = e => { st.f.trab = e.target.value; pintar(); };
  $('#fRec').onchange = e => { st.f.rec = e.target.value; pintar(); };
  $('#fMed').onchange = e => { st.f.med = e.target.value; st.f.rec = ''; pintarFiltros(); pintar(); };
  $('#btnPil').onclick = () => verPiloto(!(st.D && st.D.piloto && st.D.piloto.es));
  app.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
    st.f.hasta = hoyLocal(); st.f.desde = sumaDias(st.f.hasta, -Number(b.dataset.r));
    $('#fDes').value = st.f.desde; $('#fHas').value = st.f.hasta; cargar();
  });
  app.querySelectorAll('.tabs').forEach(n => { n.onclick = e => { const b = e.target.closest('[data-t]'); if (b) irA(b.dataset.t); }; });
}
/** 0.19.2: la prueba piloto se ve aparte (fechas anteriores al inicio oficial) y se vuelve con un toque. */
function verPiloto(si) {
  const ini = (st.D && st.D.piloto && st.D.piloto.inicio) || '2026-12-22';
  if (si) { st.f.desde = sumaDias(ini, -30); st.f.hasta = sumaDias(ini, -1); } else { st.f.hasta = hoyLocal(); st.f.desde = sumaDias(st.f.hasta, -6); }
  $('#fDes').value = st.f.desde; $('#fHas').value = st.f.hasta; st.caja = null; st.res = null; cargar();
}
function irA(t) { if (t !== st.tab) st.opc.alTodas = false; st.tab = t; app.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x.dataset.t === t)); pintar(); }
function pintarFiltros() {
  const D = st.D, opt = (v, t, sel) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(t)}</option>`;
  $('#fSuc').innerHTML = opt('', 'Todas', st.f.suc) + D.sucursales.filter(s => s.activa !== false && String(s.activa).toUpperCase() !== 'FALSE').map(s => opt(s.id, s.nombre, st.f.suc)).join('');
  $('#fTra').innerHTML = opt('', 'Todas', st.f.trab) + D.trabajadoras.map(t => opt(t.id, t.nombre + (t.activa ? '' : ' (inactiva)'), st.f.trab)).join('');
  $('#fRec').innerHTML = opt('', 'Todos', st.f.rec) + D.recipientes.filter(r => (!st.f.suc || r.sucursal_id === st.f.suc) && okMed(r.id))
    .sort((a, b) => a.producto.localeCompare(b.producto)).map(r => opt(r.id, r.producto + ' (' + r.id + ')', st.f.rec)).join('');
}

function pintar() {
  if (!st.D) return;
  const v = $('#vista'), x = derivados();
  ['#fDes', '#fHas', '#fTra'].map(i => $(i).closest('label')).concat($('#avisoPiloto'), app.querySelector('[data-r]').parentElement).forEach(e => e.classList.toggle('hidden', st.tab === 'res'));   // el resumen tiene sus propias fechas
  ({ hoy: vHoy, tur: vTurnosMerma, per: vPersonal, inv: vInventarios, res: vResumen, cump: vCumplimiento, proc: vProcedimientos, pes: vPesajes, dif: vDiferencias, rep: vReposiciones, crm: vContraste, caja: vCaja, inc: vIncidencias, tar: vTaras, conf: vTurnos })[st.tab](v, x);
}
function barraSub(v, titulo, extra, csv) {
  return `<div class="sub"><h2>${titulo}</h2><div class="row">${extra || ''}${csv ? '<button class="sec sm" id="btnCsv">Descargar para Excel (CSV)</button>' : ''}</div></div>`;
}
function chk(id, txt, on) { return `<label class="chk"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}>${txt}</label>`; }

/* ---------- Inventarios: vista limpia por día (0.12.0) ---------- */
/** Una fila por producto y una columna por procedimiento del día (apertura/cierre), más los ingresos del día. */
function vInventarios(v) {
  const D = st.D;
  const sucs = D.sucursales.filter(s => s.activa !== false && String(s.activa).toUpperCase() !== 'FALSE');
  const suc = st.f.suc || (sucs.length === 1 ? sucs[0].id : '');
  if (!suc) { v.innerHTML = barraSub(v, 'Inventarios por turno', '', false) + '<p class="aviso warn">Elija una sucursal arriba.</p>'; return; }
  const tope = st.f.hasta < D.hoy ? st.f.hasta : D.hoy;
  if (!st.f.dia || st.f.dia > tope || st.f.dia < st.f.desde) st.f.dia = tope;
  const dia = st.f.dia;
  // Columnas: lo esperado por el calendario de ese día, más procedimientos fuera de calendario
  const esp = D.esperado.filter(e => e.fecha === dia && e.sucursal_id === suc);
  const procsDia = D.procedimientos.filter(p => p.fecha_operacional === dia && p.sucursal_id === suc).sort((a, b) => String(a.inicio).localeCompare(String(b.inicio)));
  const usados = new Set();
  const colsP = esp.map(e => {
    const ps = procsDia.filter(p => p.tipo === e.tipo && p.turno === e.turno); ps.forEach(p => usados.add(p.id));
    return { tipo: e.tipo, turno: e.turno, p: ps.filter(p => p.estado !== 'EN_CURSO').pop() || ps[0] || null };
  }).concat(procsDia.filter(p => !usados.has(p.id)).map(p => ({ tipo: p.tipo, turno: p.turno, p })));
  const pes = {};
  D.pesajes.filter(x => x.vigente && x.sucursal_id === suc).forEach(x => { pes[x.procedimiento_id + '|' + x.recipiente_id] = x; });
  const corregido = new Set(D.pesajes.filter(x => x.reemplaza_id).map(x => x.procedimiento_id + '|' + x.recipiente_id));
  const ingresos = reposVigentes().filter(m => m.sucursal_id === suc && String(m.fecha_hora).slice(0, 10) === dia);
  const ingDe = id => ingresos.filter(m => m.recipiente_id === id).reduce((s, m) => s + Number(m.cantidad), 0);
  const prods = D.recipientes.filter(r => r.sucursal_id === suc && (r.activo || colsP.some(c => c.p && pes[c.p.id + '|' + r.id])) && okMed(r.id) && (!st.f.rec || r.id === st.f.rec))
    .sort((a, b) => (CC.esU(a) - CC.esU(b)) || Number(a.orden) - Number(b.orden));
  // Stock online (CRM) a la hora del pesaje; la diferencia se calcula con el valor vigente (incluye correcciones)
  const comp = {};
  (D.comparaciones || []).filter(x => x.sucursal_id === suc && x.fecha === dia && x.stock_crm !== '').forEach(x => String(x.recipientes).split(',').forEach(id => { comp[x.procedimiento_id + '|' + id] = x; }));
  // 0.20.0: el procedimiento en curso (o recién terminado, aún sin foto) se compara con el stock actual del CRM
  const conFoto = new Set((D.comparaciones || []).map(x => x.procedimiento_id));
  const SA = dia === D.hoy && colsP.some(c => c.p && !conFoto.has(c.p.id)) ? stockAhora(suc) : null;
  const ahoraDe = (c, r) => {
    if (!SA || !SA.r || !SA.r.disponible || !c.p || conFoto.has(c.p.id)) return null;
    const a = SA.r.recipientes[r.id]; if (!a) return null;
    const ids = String(a.recipientes).split(','), ps = ids.map(id => pes[c.p.id + '|' + id]);
    const dif = ps.some(p => !p) ? null : Math.round((ps.reduce((s, p) => s + Number(p.neto_g), 0) - Number(a.stock)) * 100) / 100;
    return { n: Number(a.stock), dif, suma: ids.length > 1 ? a.nombre : '', ahora: SA.r.hora, mal: dif !== null && Math.abs(dif) > (CC.esU(r) ? 0 : Number((D.config || {}).contraste_tol_g ?? 2)) };
  };
  const online = (c, r) => {
    const x = c.p && comp[c.p.id + '|' + r.id]; if (!x) return ahoraDe(c, r);
    const ids = String(x.recipientes).split(','), ps = ids.map(id => pes[c.p.id + '|' + id]);
    const dif = x.stock_estado === 'INCOMPLETO' || ps.some(p => !p) ? null : Math.round((ps.reduce((s, p) => s + Number(p.neto_g), 0) - Number(x.stock_crm)) * 100) / 100;
    return { n: Number(x.stock_crm), dif, suma: ids.length > 1 ? x.producto : '', mal: dif !== null && Math.abs(dif) > (CC.esU(r) ? 0 : Number((D.config || {}).contraste_tol_g ?? 2)) };
  };
  const lineaCrm = (c, r) => { const o = online(c, r); if (!o) return '';
    return `<span class="crm-l ${o.mal ? 'dif' : ''}" title="${esc((o.ahora ? 'Stock online (CRM) ahora, ' + hora(o.ahora) : 'Stock online (CRM) a la hora del pesaje') + (o.suma ? ' · suma de ' + o.suma : ''))}">CRM${o.ahora ? ' ahora' : ''} ${cant(o.n, CC.esU(r))}${o.suma ? ' Σ' : ''}${o.mal ? ` (${CC.esU(r) ? (o.dif > 0 ? '+' : '') + o.dif : signo(o.dif)})` : o.dif === null ? '' : ' ✔'}</span>`; };
  const celda = (c, r) => {
    const x = c.p && pes[c.p.id + '|' + r.id];
    if (!x) return { html: c.p ? '<span class="mut">—</span>' : '', v: '' };
    const marcas = (x.metodo === 'MANUAL' ? ' <span title="Escrito a mano" class="mut">✎</span>' : '') + (corregido.has(c.p.id + '|' + r.id) ? ' <span title="Corregido" class="mut">↺</span>' : '')
      + (x.metodo === 'TRASPASO' || x.metodo === 'SIN_MOVIMIENTO' ? ' <span title="Copiado sin pesar (traspaso o sin movimiento)" class="mut">⇄</span>' : '');
    const txt = cant(x.neto_g, CC.esU(r));
    return { html: (x.alerta ? `<span class="st warn" title="${esc(x.alerta.split(',').map(a => ALERTA_TXT[a] || a).join(', '))}">${txt}</span>` : txt) + marcas + lineaCrm(c, r), v: Number(x.neto_g) };
  };
  /** Salida = primera apertura + ingresos entre medio − último cierre (del día, o de un turno). */
  const salida = (r, turno) => {
    const cs = colsP.filter(c => !turno || c.turno === turno);
    const ini = cs.filter(c => c.tipo === 'APERTURA').map(c => c.p && pes[c.p.id + '|' + r.id]).find(Boolean);
    const fin = cs.filter(c => c.tipo === 'CIERRE').map(c => c.p && pes[c.p.id + '|' + r.id]).filter(Boolean).pop();
    if (!ini || !fin || new Date(fin.fecha_hora) <= new Date(ini.fecha_hora)) return null;
    return Math.round((Number(ini.neto_g) + repoEntre(r.id, ini.fecha_hora, fin.fecha_hora) - Number(fin.neto_g)) * 100) / 100;
  };
  const cabeza = c => { if (!c.p) return `${proc(c.tipo, c.turno)}<br><span class="mut" style="font-weight:400">no realizado</span>`;
    const [cl, ic] = EST[c.p.estado] || ['', '']; const quien = [nomT(c.p.trabajadora_id)].concat(otros(c.p).map(nomT)).join(', ');
    return `${proc(c.tipo, c.turno)} <span class="st ${cl}" style="padding:0 5px"><i>${ic}</i></span><br><span class="mut" style="font-weight:400">${esc(quien)} · ${hora(c.p.fin || c.p.inicio)}</span>`; };
  /** 0.20.0: entre dos procedimientos seguidos: lo vendido según el CRM, las entradas o salidas aprobadas y la diferencia que se generó
   *  (lo que bajó en el inventario − lo que bajó en el CRM). Si el CRM falta en alguno de los dos, solo lo que bajó en el inventario. */
  const tolG = Number((D.config || {}).contraste_tol_g ?? 2);
  const entre = (a, b, r) => {
    const xa = a.p && pes[a.p.id + '|' + r.id], xb = b.p && pes[b.p.id + '|' + r.id];
    if (!xa || !xb || new Date(xb.fecha_hora) < new Date(xa.fecha_hora)) return null;
    const ent = Math.round(repoEntre(r.id, xa.fecha_hora, xb.fecha_hora, true) * 100) / 100;
    const bajoInv = Math.round((Number(xa.neto_g) + ent - Number(xb.neto_g)) * 100) / 100;
    const oa = online(a, r), ob = online(b, r), crm = oa && ob && !oa.suma && !ob.suma;
    const vend = crm ? Math.round((oa.n + ent - ob.n) * 100) / 100 : null;
    const dif = crm ? Math.round((bajoInv - vend) * 100) / 100 : null;
    return { ent, bajoInv, vend, dif, mal: dif !== null && Math.abs(dif) > (CC.esU(r) ? 0 : tolG) };
  };
  const celdaEntre = (a, b, r) => {
    const e = entre(a, b, r); if (!e) return '';
    const u = CC.esU(r), n = x => cant(Math.abs(x), u);
    const lin = [];
    if (e.vend !== null) lin.push(e.vend > 0 ? `vendió ${n(e.vend)}` : e.vend < 0 ? `<span title="El CRM subió más que las entradas aprobadas">CRM +${n(e.vend)}</span>` : '<span class="mut">sin venta</span>');
    else lin.push(e.bajoInv ? `<span class="mut" title="Sin stock del CRM para comparar">bajó ${e.bajoInv < 0 ? '−' : ''}${n(e.bajoInv)}</span>` : '<span class="mut">=</span>');
    if (e.ent) lin.push(`<span class="mut">${e.ent > 0 ? 'entró +' : 'salió −'}${n(e.ent)}</span>`);
    if (e.mal) lin.push(`<b class="neg" title="Lo que bajó en el inventario menos lo que bajó en el CRM">${e.dif > 0 ? 'falta ' : 'sobra '}${n(e.dif)}</b>`);
    return `<span class="entre">${lin.join('<br>')}</span>`;
  };
  const cols = [{ h: 'Producto', v: r => `<b>${esc(r.producto)}</b>`, csv: r => r.producto }]
    .concat(colsP.flatMap((c, i) => (i ? [{ h: 'Entre ' + proc(colsP[i - 1].tipo, colsP[i - 1].turno) + ' y ' + proc(c.tipo, c.turno), hh: '<span class="mut" style="font-weight:400">vendido<br>(CRM)</span>', num: 1, ent: 1,
        v: r => celdaEntre(colsP[i - 1], c, r), csv: r => { const e = entre(colsP[i - 1], c, r); return e ? (e.vend ?? '') : ''; } },
      { h: 'Diferencia generada ' + proc(c.tipo, c.turno), soloCsv: 1, csv: r => { const e = entre(colsP[i - 1], c, r); return e && e.dif !== null ? e.dif : ''; } }] : [])
      .concat([{ h: proc(c.tipo, c.turno), hh: cabeza(c), num: 1, v: r => celda(c, r).html, csv: r => celda(c, r).v },
      { h: 'Stock CRM ' + proc(c.tipo, c.turno), soloCsv: 1, csv: r => (online(c, r) || {}).n ?? '' }])));
  const vis = cols.filter(c => !c.soloCsv);
  const tablaInv = rows => `<div class="scroll"><table class="inv"><thead><tr>${vis.map(c => `<th class="${c.num ? 'num' : ''}">${c.hh || esc(c.h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(r => `<tr>${vis.map(c => `<td class="${c.num ? 'num' : ''}${c.ent ? ' td-ent' : ''}">${c.v(r) ?? ''}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${vis.length}" class="mut">Sin productos.</td></tr>`}</tbody></table></div>`;
  const pesan = prods.filter(r => !CC.esU(r)), unid = prods.filter(r => CC.esU(r));
  // Lista general de ingresos del período
  const ingPer = reposVigentes().filter(m => m.sucursal_id === suc && okMed(m.recipiente_id) && (!st.f.rec || m.recipiente_id === st.f.rec)).sort((a, b) => String(b.fecha_hora).localeCompare(String(a.fecha_hora)));
  const colsIng = [{ h: 'Fecha y hora', v: m => fecha(m.fecha_hora), k: 'fecha_hora' }, { h: 'Producto', v: m => `<b>${esc(rec(m.recipiente_id).producto)}</b>`, csv: m => rec(m.recipiente_id).producto },
    { h: 'Cantidad', num: 1, v: m => `<b>+${cant(m.cantidad, m.unidad === 'u')}</b>`, csv: m => Number(m.cantidad) }, { h: 'Unidad', v: null, k: 'unidad' },
    { h: 'Registró', v: m => esc(nomT(m.trabajadora_id)), csv: m => nomT(m.trabajadora_id) }, { h: 'Nota', v: m => esc(m.observacion), k: 'observacion' }];
  const dias = []; for (let f = st.f.desde; f <= tope; f = sumaDias(f, 1)) dias.push(f);
  const nomDia = f => new Date(f + 'T12:00:00').toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
  v.innerHTML = barraSub(v, 'Inventarios por turno', '<button class="sec sm" id="csvIng">Ingresos (CSV)</button>', true) + `
    <div class="row" style="gap:8px;align-items:center;margin-bottom:10px">
      <button class="sec sm" id="dAnt" ${dia <= st.f.desde ? 'disabled' : ''} aria-label="Día anterior">◀</button>
      <select id="dSel">${dias.slice().reverse().map(f => `<option value="${f}" ${f === dia ? 'selected' : ''}>${esc(nomDia(f))}</option>`).join('')}</select>
      <button class="sec sm" id="dSig" ${dia >= tope ? 'disabled' : ''} aria-label="Día siguiente">▶</button>
      <span class="mut">${esc(nomS(suc))}</span>
      ${SA ? `<span class="mut">· ${SA.cargando ? 'Leyendo el stock actual del CRM…' : SA.error ? esc(SA.error) : SA.r && SA.r.disponible ? 'CRM ahora: ' + hora(SA.r.hora) : 'CRM sin conexión'}</span>${SA.cargando ? '' : ' <button class="sec sm" id="saAct">Actualizar CRM</button>'}` : ''}</div>
    ${pesan.length ? `<h3 class="inv-h">Se pesan <span class="mut">(gramos de producto, sin envase)</span></h3>${tablaInv(pesan)}` : ''}
    ${unid.length ? `<h3 class="inv-h">Por unidades</h3>${tablaInv(unid)}` : ''}
    <p class="mut" style="font-size:13px">✎ escrito a mano · ↺ corregido · ⇄ copiado sin pesar (traspaso o sin movimiento) · <span class="st warn">amarillo</span> con alerta. <br><b>CRM</b> = stock online de la sucursal a la hora de ese pesaje (en el procedimiento en curso, «CRM ahora»); entre paréntesis, lo registrado menos el CRM (✔ cuadra · Σ suma de varios envases).<br><b>Entre columnas</b>: lo vendido según el CRM, las entradas o salidas aprobadas y, en rojo, la diferencia que se generó en ese tramo (lo que bajó en el inventario − lo que bajó en el CRM; más de ${g(tolG, 1)} g). Si falta, el producto no se llama igual en el CRM: use Ventas CRM → Revisar nombres.</p>
    <h3 class="inv-h" style="margin-top:22px">Ingresos del período <span class="mut">(${esc(st.f.desde)} a ${esc(st.f.hasta)} · ${ingPer.length})</span></h3>
    ${tabla(colsIng.filter(c => c.v), ingPer)}`;
  if ($('#saAct')) $('#saAct').onclick = () => { stockAhora(suc, true); pintar(); };
  const ir = f => { st.f.dia = f; pintar(); };
  $('#dAnt').onclick = () => ir(sumaDias(dia, -1)); $('#dSig').onclick = () => ir(sumaDias(dia, 1));
  $('#dSel').onchange = e => ir(e.target.value);
  $('#btnCsv').onclick = () => descargarCSV('inventario_' + dia, [{ h: 'Tipo', csv: r => CC.esU(r) ? 'unidades' : 'gramos' }].concat(cols), prods);
  $('#csvIng').onclick = () => descargarCSV('ingresos', colsIng, ingPer);
}

/* ---------- 1. Cumplimiento ---------- */
const EST = {
  COMPLETO: ['ok', '✔', 'Completo'], INCOMPLETO: ['warn', '!', 'Incompleto'], EN_CURSO: ['info', '…', 'En curso'],
  NO_REALIZADO: ['bad', '✗', 'No realizado'], PENDIENTE: ['', '○', 'Pendiente hoy'], PROGRAMADO: ['', '○', 'Programado']
};
function vCumplimiento(v, x) {
  const vencidos = x.esperado.filter(e => e.fecha <= st.D.hoy);
  const hechos = vencidos.filter(e => e.estado === 'COMPLETO' || e.estado === 'INCOMPLETO');
  const vig = x.pesF.filter(p => p.vigente);
  const man = vig.filter(p => p.metodo === 'MANUAL').length, al = vig.filter(p => p.alerta).length;
  const term = x.procF.filter(p => p.duracion_min !== '' && p.duracion_min !== null && p.estado !== 'EN_CURSO');
  const prom = term.length ? term.reduce((s, p) => s + Number(p.duracion_min), 0) / term.length : null;
  const pct = vencidos.length ? Math.round(100 * hechos.length / vencidos.length) : null;
  const filas = {};
  x.esperado.forEach(e => { const k = e.fecha + '|' + e.sucursal_id; (filas[k] = filas[k] || { fecha: e.fecha, suc: e.sucursal_id, pasos: [] }).pasos.push(e); });
  const rows = Object.values(filas).sort((a, b) => b.fecha.localeCompare(a.fecha) || a.suc.localeCompare(b.suc));
  v.innerHTML = barraSub(v, 'Cumplimiento de procedimientos', '', true) + `
    <div class="kpis" style="margin-bottom:16px">
      <div class="kpi"><span>Procedimientos hechos</span><b>${pct === null ? '—' : pct + '%'}</b><small>${hechos.length} de ${vencidos.length} esperados hasta hoy</small></div>
      <div class="kpi"><span>No realizados</span><b>${vencidos.filter(e => e.estado === 'NO_REALIZADO').length}</b><small>pendientes hoy: ${vencidos.filter(e => e.estado === 'PENDIENTE').length}</small></div>
      <div class="kpi"><span>Incompletos</span><b>${vencidos.filter(e => e.estado === 'INCOMPLETO').length}</b><small>con recipientes sin pesar</small></div>
      <div class="kpi"><span>Pesajes manuales</span><b>${man}</b><small>${vig.length ? Math.round(100 * man / vig.length) : 0}% de ${vig.length} pesajes</small></div>
      <div class="kpi"><span>Pesajes con alerta</span><b>${al}</b><small>ver Incidencias</small></div>
      <div class="kpi"><span>Tiempo promedio</span><b>${prom === null ? '—' : g(prom, 1)}</b><small>minutos por procedimiento</small></div>
    </div>
    ${tabla([
      { h: 'Fecha', v: r => esc(new Date(r.fecha + 'T12:00:00').toLocaleDateString('es-CL', { weekday: 'short', day: '2-digit', month: '2-digit' })) },
      { h: 'Sucursal', v: r => esc(nomS(r.suc)) },
      { h: 'Procedimientos', v: r => r.pasos.map(e => { const [c, i, t] = EST[e.estado]; const p = e.p;
        return `<span class="st ${c}" title="${esc(t)}"><i>${i}</i>${esc(proc(e.tipo, e.turno))}${p ? ' · ' + esc(nomT(p.trabajadora_id)) + (p.fin ? ' · ' + hora(p.fin) : '') + (p.duracion_min ? ' · ' + g(p.duracion_min, 0) + ' min' : '') : ' · ' + t}${e.repeticiones > 1 ? ' · ×' + e.repeticiones : ''}</span>`; }).join(' ') }
    ], rows)}
    ${x.extras.length ? `<p class="mut">Además hay ${x.extras.length} procedimiento(s) fuera del calendario (ej: día marcado sin procedimientos). Ver pestaña Procedimientos.</p>` : ''}`;
  $('#btnCsv').onclick = () => descargarCSV('cumplimiento', [
    { h: 'fecha', k: 'fecha' }, { h: 'sucursal', k: 'sucursal_id' }, { h: 'procedimiento', csv: e => proc(e.tipo, e.turno) },
    { h: 'estado', k: 'estado' }, { h: 'responsable', csv: e => e.p ? nomT(e.p.trabajadora_id) : '' },
    { h: 'inicio', csv: e => e.p ? e.p.inicio : '' }, { h: 'fin', csv: e => e.p ? e.p.fin : '' },
    { h: 'duracion_min', csv: e => e.p && e.p.duracion_min !== '' ? Number(e.p.duracion_min) : '' }, { h: 'veces', k: 'repeticiones' }], x.esperado);
}

/* ---------- 2. Procedimientos ---------- */
function vProcedimientos(v, x) {
  const rows = x.procF.slice().sort((a, b) => String(b.inicio).localeCompare(String(a.inicio)));
  const porT = {};
  rows.filter(p => p.estado !== 'EN_CURSO').forEach(p => { const t = porT[p.trabajadora_id] = porT[p.trabajadora_id] || { id: p.trabajadora_id, n: 0, min: 0, inc: 0, man: 0, al: 0 };
    t.n++; t.min += Number(p.duracion_min) || 0; if (p.estado === 'INCOMPLETO') t.inc++; t.man += Number(p.manuales) || 0; t.al += Number(p.alertas) || 0; });
  const cols = [
    { h: 'Fecha', v: p => esc(p.fecha_operacional), k: 'fecha_operacional' },
    { h: 'Sucursal', v: p => esc(p.sucursal_id), k: 'sucursal_id' },
    { h: 'Procedimiento', v: p => esc(proc(p.tipo, p.turno)), csv: p => proc(p.tipo, p.turno) },
    { h: 'Responsable', v: p => esc(nomT(p.trabajadora_id)) + (otros(p).length ? `<br><span class="mut">con ${esc(otros(p).map(nomT).join(', '))}</span>` : ''), csv: p => nomT(p.trabajadora_id) },
    { h: 'Participantes', v: null, csv: p => String(p.participantes || '').split(',').filter(Boolean).map(nomT).join(', ') }, { h: 'Terminó', v: null, csv: p => p.terminado_por ? nomT(p.terminado_por) : '' },
    { h: 'Inicio', v: p => hora(p.inicio), k: 'inicio' }, { h: 'Fin', v: p => hora(p.fin), k: 'fin' },
    { h: 'Minutos', num: 1, v: p => p.duracion_min === '' ? '—' : g(p.duracion_min, 1), csv: p => p.duracion_min === '' ? '' : Number(p.duracion_min) },
    { h: 'Estado', v: p => { const [c, i, t] = EST[p.estado] || ['', '', p.estado]; return `<span class="st ${c}"><i>${i}</i>${t}</span>`; }, k: 'estado' },
    { h: 'Pesados', num: 1, v: p => `${p.pesados}/${p.total_recipientes}`, csv: p => Number(p.pesados) },
    { h: 'Total', num: 1, v: null, csv: p => Number(p.total_recipientes) },
    { h: 'Manuales', num: 1, v: p => Number(p.manuales) ? `<b>${p.manuales}</b>` : '0', csv: p => Number(p.manuales) },
    { h: 'Sin mov.', num: 1, v: p => p.traspaso_de ? '<b>traspaso</b>' : String(Number(p.sin_movimiento) || 0), csv: p => p.traspaso_de ? 'TRASPASO' : Number(p.sin_movimiento) || 0 },
    { h: 'Aprobó', v: p => p.aprobado_por ? esc(nomT(p.aprobado_por)) : '', csv: p => p.aprobado_por ? nomT(p.aprobado_por) : '' },
    { h: 'Alertas', num: 1, v: p => Number(p.alertas) ? `<b>${p.alertas}</b>` : '0', csv: p => Number(p.alertas) },
    { h: 'Observaciones', v: p => esc(p.observaciones), k: 'observaciones' }
  ].concat(st.D.borra_proc ? [{ h: '', v: p => ultimoSuc[p.sucursal_id] === p.id ? `<button class="sec sm" data-borrar="${esc(p.id)}">Borrar</button>` : '' }] : []);
  const ultimoSuc = {}; rows.forEach(p => { if (!ultimoSuc[p.sucursal_id]) ultimoSuc[p.sucursal_id] = p.id; });   // rows va del más nuevo al más antiguo
  const visibles = cols.filter(c => c.v);
  v.innerHTML = barraSub(v, 'Procedimientos', '', true) + `
    <h3 style="margin:4px 0 8px">Por responsable</h3>
    ${tabla([{ h: 'Responsable', v: t => esc(nomT(t.id)) }, { h: 'Procedimientos', num: 1, v: t => t.n }, { h: 'Minutos promedio', num: 1, v: t => g(t.min / t.n, 1) },
      { h: 'Incompletos', num: 1, v: t => t.inc }, { h: 'Pesajes manuales', num: 1, v: t => t.man }, { h: 'Pesajes con alerta', num: 1, v: t => t.al }],
      Object.values(porT).sort((a, b) => b.n - a.n))}
    <h3 style="margin:18px 0 8px">Detalle</h3>${tabla(visibles, rows)}`;
  $('#btnCsv').onclick = () => descargarCSV('procedimientos', [{ h: 'id', k: 'id' }].concat(cols.filter(c => c.h)), rows);
  v.querySelectorAll('[data-borrar]').forEach(b => { b.onclick = () => { const p = rows.find(x => x.id === b.dataset.borrar);
    const w = CC.ventana('Borrar procedimiento', `<p style="margin:0"><b>${esc(proc(p.tipo, p.turno))}</b> del ${esc(p.fecha_operacional)} (${esc(nomT(p.trabajadora_id))}, ${esc(p.pesados)} pesados). Se borran también sus pesajes y su conteo de efectivo, y el turno queda por hacer de nuevo. Queda una copia en la hoja Borrados.</p>
      <label>Motivo<input id="pbM" value="Hecho por error"></label><button class="big" id="pbOk" style="background:var(--bad)">Borrar</button>`);
    w.el.querySelector('#pbOk').onclick = async e => { const m = w.el.querySelector('#pbM').value.trim(); if (!m) return aviso('Indique el motivo', 'bad');
      e.target.disabled = true;
      try { const r = await llamar('procedimiento_borrar', { id: p.id, motivo: m }); w.cerrar(); aviso(`Borrado ✔ (${r.borrados.pesajes} pesajes, ${r.borrados.conteos} conteos de efectivo)`, 'ok', 6000); await cargar(); }
      catch (err) { e.target.disabled = false; aviso(err.message, 'bad', 8000); } }; }; });
}

/* ---------- 3. Pesajes ---------- */
const colsPesaje = () => [
  { h: 'Fecha y hora', v: p => fecha(p.fecha_hora), k: 'fecha_hora' },
  { h: 'Sucursal', v: p => esc(p.sucursal_id), k: 'sucursal_id' },
  { h: 'Procedimiento', v: p => esc(proc(p.tipo, p.turno)), csv: p => proc(p.tipo, p.turno) },
  { h: 'Recipiente', v: p => `<b>${esc(rec(p.recipiente_id).producto)}</b> <span class="mut">${esc(p.recipiente_id)}</span>`, csv: p => p.recipiente_id },
  { h: 'Producto', v: null, csv: p => rec(p.recipiente_id).producto },
  { h: 'Grupo', v: null, csv: p => rec(p.recipiente_id).categoria || '' },
  { h: 'Bruto g', num: 1, v: p => uP(p) ? '—' : g(p.bruto_g), csv: p => uP(p) ? '' : Number(p.bruto_g) },
  { h: 'Tara g', num: 1, v: p => uP(p) ? '—' : g(p.tara_g), csv: p => uP(p) ? '' : Number(p.tara_g) },
  { h: 'Contenido', num: 1, v: p => `<b>${cant(p.neto_g, uP(p))}</b>`, csv: p => Number(p.neto_g) },
  { h: 'Unidad', v: null, csv: p => uP(p) ? 'u' : 'g' },
  { h: 'Método', v: p => p.metodo === 'MANUAL' ? tag('MANUAL', 'warn') : p.metodo === 'SIN_MOVIMIENTO' ? tag('Sin movimiento', '') : p.metodo === 'TRASPASO' ? tag('Traspaso', '') : p.metodo === 'AGOTADO' ? tag('Se acabó', '') : p.metodo === 'CONTEO' ? 'Conteo' : 'Bluetooth', k: 'metodo' },
  { h: 'Alerta', v: p => alertaTags(p.alerta), k: 'alerta' },
  { h: 'Responsable', v: p => esc(nomT(p.trabajadora_id)), csv: p => nomT(p.trabajadora_id) },
  { h: 'Observación', v: p => esc(p.observacion) + (p.reemplaza_id ? ` ${tag('Corrección: ' + p.motivo_correccion, 'info')}` : '') + (p.vigente ? '' : ` ${tag('Reemplazado', '')}`), csv: p => p.observacion },
  { h: 'Vigente', v: null, csv: p => p.vigente ? 'SI' : 'NO' },
  { h: 'Corrige a', v: null, k: 'reemplaza_id' }, { h: 'Motivo corrección', v: null, k: 'motivo_correccion' },
  { h: 'id', v: null, k: 'id' }, { h: 'procedimiento_id', v: null, k: 'procedimiento_id' }
];
function vPesajes(v, x) {
  const o = st.opc;
  const rows = x.pesF.filter(p => (o.reemplazados || p.vigente) && (!o.soloAlertas || p.alerta) && (!o.soloManuales || p.metodo === 'MANUAL'))
    .sort((a, b) => String(b.fecha_hora).localeCompare(String(a.fecha_hora)));
  const cols = colsPesaje();
  v.innerHTML = barraSub(v, 'Historial de pesajes', chk('oAl', 'Solo con alerta', o.soloAlertas) + chk('oMa', 'Solo manuales', o.soloManuales) + chk('oRe', 'Incluir reemplazados', o.reemplazados), true)
    + `<p class="mut" style="margin-top:0">${rows.length} pesajes. Los registros originales nunca se modifican: una corrección es un registro nuevo y el original queda "reemplazado".</p>` + tabla(cols.filter(c => c.v), rows);
  $('#oAl').onchange = e => { o.soloAlertas = e.target.checked; pintar(); };
  $('#oMa').onchange = e => { o.soloManuales = e.target.checked; pintar(); };
  $('#oRe').onchange = e => { o.reemplazados = e.target.checked; pintar(); };
  $('#btnCsv').onclick = () => descargarCSV('pesajes', cols, rows);
}

/* ---------- 4. Diferencias entre mediciones consecutivas ---------- */
function vDiferencias(v, x) {
  const D = st.D;
  const vig = D.pesajes.filter(p => p.vigente && (!st.f.rec || p.recipiente_id === st.f.rec) && okMed(p.recipiente_id)).sort((a, b) => a.recipiente_id.localeCompare(b.recipiente_id) || String(a.fecha_hora).localeCompare(String(b.fecha_hora)));
  const filas = [], salida = {};
  vig.forEach((p, i) => {
    const a = i > 0 && vig[i - 1].recipiente_id === p.recipiente_id ? vig[i - 1] : null;
    const repo = a ? repoEntre(p.recipiente_id, a.fecha_hora, p.fecha_hora, true) : 0;
    // diferencia descontando lo repuesto entre ambos registros (negativo = salió producto)
    const dif = a ? Math.round((Number(p.neto_g) - Number(a.neto_g) - repo) * 100) / 100 : null;
    let tipo = '';
    if (a) {
      if (p.tipo === 'CIERRE' && a.tipo === 'APERTURA' && p.turno === a.turno && String(p.fecha_hora).slice(0, 10) === String(a.fecha_hora).slice(0, 10)) {
        tipo = 'SALIDA'; const s = salida[p.recipiente_id] = salida[p.recipiente_id] || { id: p.recipiente_id, g: 0, n: 0, aum: 0 };
        if (dif <= 0) { s.g += -dif; s.n++; } else s.aum += dif;
      } else if (p.tipo === 'APERTURA' && a.tipo === 'CIERRE') tipo = 'CONTINUIDAD';
      else tipo = 'OTRO';
    }
    if (!st.f.trab || p.trabajadora_id === st.f.trab) filas.push({ p, a, dif, tipo, repo });
  });
  const tolG = 2, tolR = r => uP(r.p) ? 0 : tolG;  // por unidades: cualquier diferencia cuenta
  const relevante = r => r.a && ((r.tipo === 'CONTINUIDAD' && Math.abs(r.dif) > tolR(r)) || (r.tipo !== 'CONTINUIDAD' && r.dif > tolR(r)) || r.p.alerta);
  const rows = filas.filter(r => !st.opc.soloRelevantes || relevante(r)).reverse();
  const interp = r => !r.a ? '<span class="mut">primer registro del rango</span>'
    : r.tipo === 'SALIDA' ? (r.dif <= 0 ? `Salida del turno: <b>${cant(-r.dif, uP(r.p))}</b>` : tag('Aumentó durante el turno', 'warn', '!'))
    : r.tipo === 'CONTINUIDAD' ? (Math.abs(r.dif) > tolR(r) ? tag('No coincide con el cierre anterior', 'bad', '!') : tag('Coincide con cierre', 'ok', '✔'))
    : (r.dif > tolR(r) ? tag('Aumentó', 'warn', '!') : '');
  const sal = Object.values(salida).sort((a, b) => b.g - a.g);
  v.innerHTML = barraSub(v, 'Diferencias entre mediciones consecutivas', chk('oRel', 'Solo diferencias a revisar', st.opc.soloRelevantes), true) + `
    <p class="mut" style="margin-top:0">Cierre − apertura del mismo turno = salida de producto. Apertura − cierre anterior debería ser ≈ 0 (tolerancia ${tolG} g; en productos por unidades, 0).</p>
    <h3 style="margin:4px 0 8px">Salida de producto (suma de turnos)</h3>
    ${tabla([{ h: 'Producto', v: s => `<b>${esc(rec(s.id).producto)}</b> <span class="mut">${esc(s.id)}</span>` }, { h: 'Salida total', num: 1, v: s => `<b>${cant(s.g, CC.esU(rec(s.id)))}</b>` }, { h: 'Turnos medidos', num: 1, v: s => s.n },
      { h: 'Promedio por turno', num: 1, v: s => s.n ? (CC.esU(rec(s.id)) ? g(s.g / s.n, 1) + ' u' : g(s.g / s.n) + ' g') : '—' }, { h: 'Aumentos', num: 1, v: s => s.aum ? `<span class="st warn">${cant(s.aum, CC.esU(rec(s.id)))}</span>` : '0' }], sal, 50)}
    <h3 style="margin:18px 0 8px">Detalle</h3>
    ${tabla([
      { h: 'Fecha', v: r => fecha(r.p.fecha_hora) }, { h: 'Recipiente', v: r => `<b>${esc(rec(r.p.recipiente_id).producto)}</b> <span class="mut">${esc(r.p.recipiente_id)}</span>` },
      { h: 'Procedimiento', v: r => esc(proc(r.p.tipo, r.p.turno)) }, { h: 'Contenido', num: 1, v: r => `<b>${cant(r.p.neto_g, uP(r.p))}</b>` },
      { h: 'Anterior', v: r => r.a ? `${cant(r.a.neto_g, uP(r.p))} · ${esc(proc(r.a.tipo, r.a.turno))} ${fecha(r.a.fecha_hora).slice(0, 5)}` : '—' },
      { h: 'Entradas y salidas', num: 1, v: r => r.repo ? `${r.repo > 0 ? '+' : ''}${cant(r.repo, uP(r.p))}` : '' },
      { h: 'Diferencia', num: 1, v: r => r.dif === null ? '—' : `<b class="${r.dif < 0 ? 'neg' : r.dif > 0 ? 'pos' : ''}">${uP(r.p) ? (r.dif > 0 ? '+' : '') + r.dif + ' u' : signo(r.dif)}</b>` },
      { h: 'Lectura', v: interp }, { h: 'Responsable', v: r => esc(nomT(r.p.trabajadora_id)) }], rows)}`;
  $('#oRel').onchange = e => { st.opc.soloRelevantes = e.target.checked; pintar(); };
  $('#btnCsv').onclick = () => descargarCSV('diferencias', [
    { h: 'fecha_hora', csv: r => r.p.fecha_hora }, { h: 'recipiente', csv: r => r.p.recipiente_id }, { h: 'producto', csv: r => rec(r.p.recipiente_id).producto },
    { h: 'procedimiento', csv: r => proc(r.p.tipo, r.p.turno) }, { h: 'unidad', csv: r => uP(r.p) ? 'u' : 'g' }, { h: 'neto_g', csv: r => Number(r.p.neto_g) },
    { h: 'anterior_neto_g', csv: r => r.a ? Number(r.a.neto_g) : '' }, { h: 'anterior_procedimiento', csv: r => r.a ? proc(r.a.tipo, r.a.turno) : '' },
    { h: 'anterior_fecha', csv: r => r.a ? r.a.fecha_hora : '' }, { h: 'reposicion', csv: r => r.repo || '' }, { h: 'diferencia_g', csv: r => r.dif === null ? '' : r.dif }, { h: 'tipo', csv: r => r.tipo },
    { h: 'responsable', csv: r => nomT(r.p.trabajadora_id) }], rows);
}

/* ---------- Reposiciones (entradas de stock) ---------- */
/** Reposiciones vigentes: no anuladas. */
function reposVigentes(conSalidas) {
  const M = st.D.movimientos || [], anul = new Set(M.filter(m => m.anula_id).map(m => m.anula_id));
  return M.filter(m => (m.tipo === 'REPOSICION' || (conSalidas && m.tipo === 'SALIDA')) && !anul.has(m.id));
}
/** conSalidas: incluye las salidas aprobadas del CRM (negativas). En Inventarios no, porque ahí la salida es justamente lo que se mide. */
function repoEntre(recId, desde, hasta, conSalidas) {
  const a = new Date(desde).getTime(), b = new Date(hasta).getTime();
  return reposVigentes(conSalidas).filter(m => m.recipiente_id === recId && new Date(m.fecha_hora).getTime() > a && new Date(m.fecha_hora).getTime() <= b)
    .reduce((s, m) => s + Number(m.cantidad), 0);
}
function vReposiciones(v) {
  const D = st.D, M = D.movimientos || [];
  const anul = {}; M.filter(m => m.anula_id).forEach(m => anul[m.anula_id] = m);
  const sucs = D.sucursales.filter(s => s.activa !== false && String(s.activa).toUpperCase() !== 'FALSE');
  const suc = st.f.suc || (sucs.length === 1 ? sucs[0].id : '');
  const deSuc = D.recipientes.filter(r => r.sucursal_id === suc), prods = deSuc.filter(r => r.activo)
    .sort((a, b) => (CC.esU(a) - CC.esU(b)) || a.producto.localeCompare(b.producto));
  const opciones = '<option value="">Elija producto…</option>' + [[false, 'Se pesan (gramos)'], [true, 'Por unidades']].map(([u, t]) =>
    `<optgroup label="${t}">${prods.filter(r => CC.esU(r) === u).map(r => `<option value="${esc(r.id)}">${esc(r.producto)}</option>`).join('')}</optgroup>`).join('')
    + (deSuc.some(r => !r.activo) ? `<optgroup label="Inactivos (se reactivan al registrar)">${deSuc.filter(r => !r.activo).sort((a, b) => a.producto.localeCompare(b.producto)).map(r => `<option value="${esc(r.id)}">${esc(r.producto)}</option>`).join('')}</optgroup>` : '');   // 0.29.0
  const rows = M.filter(m => ['REPOSICION', 'SALIDA', 'CRM_IGNORADO'].includes(m.tipo) && (!st.f.rec || m.recipiente_id === st.f.rec) && (!st.f.trab || m.trabajadora_id === st.f.trab) && okMed(m.recipiente_id))
    .sort((a, b) => String(b.fecha_hora).localeCompare(String(a.fecha_hora)));
  const cols = [
    { h: 'Fecha y hora', v: m => fecha(m.fecha_hora), k: 'fecha_hora' }, { h: 'Sucursal', v: m => esc(m.sucursal_id), k: 'sucursal_id' },
    { h: 'Producto', v: m => m.tipo === 'CRM_IGNORADO' ? '<span class="mut">No corresponde</span>' : `<b>${esc(rec(m.recipiente_id).producto)}</b> <span class="mut">${esc(m.recipiente_id)}</span>`, csv: m => m.tipo === 'CRM_IGNORADO' ? 'NO CORRESPONDE' : rec(m.recipiente_id).producto },
    { h: 'Cantidad', num: 1, v: m => m.tipo === 'CRM_IGNORADO' ? '' : `<b>${Number(m.cantidad) > 0 ? '+' : ''}${cant(m.cantidad, m.unidad === 'u')}</b>`, csv: m => Number(m.cantidad) }, { h: 'Unidad', v: null, k: 'unidad' },
    { h: 'Método', v: m => m.metodo === 'CRM' ? 'Desde el CRM' : MODOS_REPO[m.metodo] ? `${esc(MODOS_REPO[m.metodo])} <span class="mut">(${g(m.peso_despues_g)} − ${g(m.peso_antes_g)})</span>` : 'Escrito', csv: m => m.metodo === 'CRM' ? 'CRM' : MODOS_REPO[m.metodo] || 'Escrito' },
    { h: 'Antes g', v: null, csv: m => m.peso_antes_g === '' ? '' : Number(m.peso_antes_g) }, { h: 'Después g', v: null, csv: m => m.peso_despues_g === '' ? '' : Number(m.peso_despues_g) },
    { h: 'Registró', v: m => esc(nomT(m.trabajadora_id)), csv: m => nomT(m.trabajadora_id) }, { h: 'Nota', v: m => esc(m.observacion), k: 'observacion' },
    { h: 'Estado', v: m => anul[m.id] ? tag('Anulada: ' + anul[m.id].motivo_anulacion, '') : `<button class="sm sec" data-anular="${esc(m.id)}">${m.tipo === 'CRM_IGNORADO' ? 'Volver a pendientes' : 'Anular'}</button>`,
      csv: m => anul[m.id] ? 'ANULADA: ' + anul[m.id].motivo_anulacion : 'VIGENTE' }];
  v.innerHTML = barraSub(v, 'Entradas y salidas de stock', '', true) + '<div id="movAgo"></div>' + (D.aprueba_crm && suc ? '<div id="movCrm"></div>' : '') + `
    <p class="mut" style="margin-top:0">Registre aquí lo que entra durante el día (llegó mercadería, se rellenó un envase). ${D.aprueba_crm ? '<b>Si ya está en el CRM, no lo escriba aquí:</b> apruébelo arriba. ' : ''}Así el siguiente pesaje o conteo no marca "aumento" y las diferencias descuentan lo repuesto. <b>Productos por unidades:</b> unidades que entraron. <b>Productos que se pesan:</b> gramos de producto agregados al envase.</p>
    ${suc ? `<div class="card" style="display:grid;gap:8px;margin-bottom:14px"><h3 style="margin:0">Nueva reposición · ${esc((sucs.find(s => s.id === suc) || {}).nombre || suc)}</h3>
      <div id="rpFilas" style="display:grid;gap:8px"></div>
      <div class="row"><button class="sec sm" id="rpMas">+ Otro producto</button></div>
      <div class="row"><button id="rpOk">Registrar reposición</button><span class="mut" id="rpMsg"></span></div></div>`
      : '<p class="aviso warn">Elija una sucursal arriba para registrar una reposición.</p>'}
    <h3 style="margin:4px 0 8px">Movimientos del período</h3>` + tabla(cols.filter(c => c.v), rows);
  $('#btnCsv').onclick = () => descargarCSV('reposiciones', cols, rows);
  v.querySelectorAll('[data-anular]').forEach(b => b.onclick = () => anularRepo(b.dataset.anular));
  pintarAgotados(); pintarMovCrm();
  if (!suc) return;
  const cont = $('#rpFilas');
  const fila = () => {
    const d = document.createElement('div'); d.className = 'row'; d.style.cssText = 'gap:8px;align-items:center;flex-wrap:wrap';
    d.innerHTML = `<select data-k="rec" style="flex:2;min-width:200px">${opciones}</select>
      <input data-k="cant" type="number" min="0" step="1" inputmode="decimal" placeholder="Cantidad" style="width:120px"><span data-k="un" class="mut" style="width:16px">—</span>
      <button class="sm hidden" data-k="bal" title="Pesar antes y después con la balanza">⚖ Balanza</button>
      <input data-k="obs" placeholder="Nota (opcional), ej: llegó pedido" style="flex:2;min-width:160px"><button class="sm sec" data-k="del" aria-label="Quitar">✕</button>`;
    const sel = d.querySelector('[data-k="rec"]'), inp = d.querySelector('[data-k="cant"]');
    const bb = d.querySelector('[data-k="bal"]');
    const limpiarBal = () => { delete d.dataset.bal; inp.readOnly = false; inp.title = ''; };
    sel.onchange = () => { const u = CC.esU(rec(sel.value)); d.querySelector('[data-k="un"]').textContent = sel.value ? (u ? 'u' : 'g') : '—'; inp.step = u ? '1' : '0.01'; inp.placeholder = u ? 'Unidades' : 'Gramos';
      bb.classList.toggle('hidden', !sel.value || u || typeof Balanza === 'undefined'); limpiarBal(); inp.value = ''; };
    inp.oninput = limpiarBal;
    bb.onclick = () => pesarRepo(rec(sel.value), res => {
      d.dataset.bal = JSON.stringify(res); inp.value = res.cantidad; inp.readOnly = true;
      inp.title = `${MODOS_REPO[res.metodo]}: ${g(res.peso_despues_g)} g − ${g(res.peso_antes_g)} g`;
    });
    d.querySelector('[data-k="del"]').onclick = () => { d.remove(); if (!cont.children.length) fila(); };
    cont.appendChild(d);
  };
  fila();
  $('#rpMas').onclick = fila;
  $('#rpOk').onclick = async e => {
    const items = [...cont.children].map(d => Object.assign({ id: crypto.randomUUID(), recipiente_id: d.querySelector('[data-k="rec"]').value, cantidad: d.querySelector('[data-k="cant"]').value, observacion: d.querySelector('[data-k="obs"]').value.trim() },
      d.dataset.bal ? JSON.parse(d.dataset.bal) : {}))
      .filter(it => it.recipiente_id || it.cantidad);
    if (!items.length || items.some(it => !it.recipiente_id || !(Number(it.cantidad) > 0))) return aviso('Elija el producto y una cantidad mayor que 0 en cada fila', 'bad');
    const res = items.map(it => `${rec(it.recipiente_id).producto}: +${cant(it.cantidad, CC.esU(rec(it.recipiente_id)))}`).join(' · ');
    if (!(await CC.confirmar('¿Registrar reposición?', res, { si: 'Registrar' }))) return;
    e.target.disabled = true;
    try { const r = await llamar('reposicion_registrar', { sucursal_id: suc, items }); aviso(`${r.creados} reposición(es) registradas ✔${txtReact(r)}`, 'ok', 5000); await cargar(); }
    catch (err) { e.target.disabled = false; aviso(err.message, 'bad', 6000); }
  };
}
/* ---------- 0.26.0: productos marcados «Se acabó» en el pesaje: desactivar su recipiente o dejarlo ---------- */
function pintarAgotados() {
  const z = $('#movAgo'), L = st.D.agotados || []; if (!z || !L.length) return;
  z.innerHTML = `<div class="card" style="display:grid;gap:10px;margin-bottom:14px"><h3 style="margin:0">Se acabó: ¿desactivar el recipiente? (${L.length})</h3>
    <p class="mut" style="margin:0"><b>Desactivar:</b> deja de aparecer en los pesajes; su historial se conserva y puede reactivarlo en Recipientes. <b>Dejar activo:</b> si va a llegar más.</p>
    ${L.length > 1 ? `<div class="row spread agosel"><label class="marca"><input type="checkbox" id="agoTodos"> Seleccionar todos</label><button id="agoVarios" disabled>Desactivar seleccionados</button></div>` : ''}
    ${L.map((a, i) => `<div class="difcrm" data-ago="${i}"><div class="row spread">${L.length > 1 ? '<label class="marca"><input type="checkbox" data-sel>' : '<span>'}<span><b>${esc(a.producto)}</b> <span class="mut">${esc(a.recipiente_id)}</span></span>${L.length > 1 ? '</label>' : '</span>'}<span class="mut">${esc(a.marco)} · ${fecha(a.fecha)}</span></div>
      <div class="row" style="gap:8px"><button data-des>Desactivar</button><button class="sec" data-dejar>Dejar activo</button></div></div>`).join('')}</div>`;
  const hacer = async (accion, datos, ok) => {
    z.querySelectorAll('button,input').forEach(b => { b.disabled = true; });
    try { await llamar(accion, datos); aviso(ok, 'ok'); await cargar(); }
    catch (e) { aviso(e.message, 'bad', 6000); pintarAgotados(); }
  };
  // 0.28.0: desactivar varios con una selección
  const varios = $('#agoVarios'), todos = $('#agoTodos'), casillas = [...z.querySelectorAll('[data-sel]')];
  if (varios) {
    const elegidos = () => L.filter((a, i) => casillas[i].checked);
    const contar = () => { const n = elegidos().length; varios.disabled = !n; varios.textContent = 'Desactivar seleccionados' + (n ? ` (${n})` : ''); todos.checked = n === L.length; todos.indeterminate = n > 0 && n < L.length; };
    casillas.forEach(c => { c.onchange = contar; });
    todos.onchange = () => { casillas.forEach(c => { c.checked = todos.checked; }); contar(); };
    varios.onclick = async () => {
      const xs = elegidos(), n = xs.length; if (!n) return;
      if (await CC.confirmar(n === 1 ? `¿Desactivar ${xs[0].producto}?` : `¿Desactivar estos ${n} recipientes?`, `${n === 1 ? '' : xs.map(a => a.producto).join(' · ') + '. '}${n === 1 ? 'Dejará' : 'Dejarán'} de aparecer en los pesajes. Su historial se conserva y puede ${n === 1 ? 'reactivarlo' : 'reactivarlos'} en Recipientes.`, { si: 'Desactivar', peligro: true }))
        hacer('recipientes_desactivar', { ids: xs.map(a => a.recipiente_id) }, n === 1 ? `${xs[0].producto} desactivado ✔` : `${n} recipientes desactivados ✔`);
    };
    contar();
  }
  z.querySelectorAll('[data-ago]').forEach(d => {
    const a = L[Number(d.dataset.ago)];
    d.querySelector('[data-des]').onclick = async () => {
      if (await CC.confirmar(`¿Desactivar ${a.producto}?`, 'Dejará de aparecer en los pesajes. Su historial se conserva y puede reactivarlo en Recipientes.', { si: 'Desactivar', peligro: true })) hacer('recipiente_editar', { id: a.recipiente_id, activo: false }, `${a.producto} desactivado ✔`);
    };
    d.querySelector('[data-dejar]').onclick = () => hacer('agotado_dejar', { pesaje_id: a.pesaje_id }, `${a.producto} queda activo ✔`);
  });
}
/* ---------- Entradas y salidas del CRM por aprobar (0.15.0) ---------- */
const sucPanel = () => { const s = st.D.sucursales.filter(x => x.activa !== false && String(x.activa).toUpperCase() !== 'FALSE'); return st.f.suc || (s.length === 1 ? s[0].id : ''); };
async function leerMovCrm() {
  const suc = st.D && st.D.aprueba_crm ? sucPanel() : '';
  st.mov = { suc, cargando: !!suc }; marcarTabRep(); pintarMovCrm();
  if (!suc) return;
  const yo = st.mov;
  try { const r = await llamar('crm_movimientos', { sucursal_id: suc }); Object.assign(yo, { cargando: false, inicio: r.inicio, lista: r.disponible ? r.pendientes : null }); }
  catch (e) { Object.assign(yo, { cargando: false, lista: null, error: e.message }); }
  if (st.mov === yo) { marcarTabRep(); pintarMovCrm(); }
}
function marcarTabRep() {
  const b = app.querySelector('[data-t="rep"]'), n = (st.mov && st.mov.lista || []).length + (st.D && st.D.agotados || []).length;
  if (b) b.innerHTML = 'Movimientos' + (n ? ` <span class="st warn" style="padding:0 6px;margin:0">${n}</span>` : '');
}
const hLocal = iso => { const d = new Date(iso); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
const txtReact = r => { const x = r.reactivados || []; return x.length ? ` ${x.length === 1 ? 'Reactivado' : 'Reactivados'}: ${x.join(', ')}.` : ''; };   // 0.29.0
function pintarMovCrm() {
  const z = $('#movCrm'), M = st.mov; if (!z || !M) return;
  const caja = h => { z.innerHTML = `<div class="card" style="display:grid;gap:10px;margin-bottom:14px"><div class="row spread"><h3 style="margin:0">Por aprobar, desde el CRM${M.lista && M.lista.length ? ` (${M.lista.length})` : ''}</h3><span class="row" style="gap:8px">${M.lista && M.lista.length > 1 ? '<button class="ok sm" data-todos>Aprobar todo</button>' : ''}<button class="sec sm" id="mcAct" ${M.cargando ? 'disabled' : ''}>Actualizar</button></span></div>${h}</div>`; $('#mcAct').onclick = leerMovCrm; };
  if (M.cargando) return caja('<p class="mut" style="margin:0">Leyendo entradas y salidas del CRM…</p>');
  if (!M.lista) return caja(`<p class="aviso warn" style="margin:0">No se pudo leer el CRM ahora. ${esc(M.error || '')}</p>`);
  if (!M.lista.length) return caja(`<p class="mut" style="margin:0">Nada por aprobar ✔ Lo que registre en el CRM como ingreso o retiro aparecerá aquí (desde el ${esc(M.inicio.split('-').reverse().join('-'))}).</p>`);
  const listo = m => m.claro;
  const prods = st.D.recipientes.filter(r => r.sucursal_id === M.suc).sort((a, b) => (!!b.activo - !!a.activo) || a.producto.localeCompare(b.producto));   // 0.29.0: los inactivos, al final
  const ok = M.lista.filter(listo).length;
  caja(`<p class="mut" style="margin:0">Apruebe solo si el producto <b>entró o salió de verdad</b>. Si fue una corrección del número de stock, toque <b>No corresponde</b>. El CRM no se modifica.<br>Lo que no apruebe <b>se aprueba solo a las 15:00 y a las 20:40</b> (domingo: 15:00 y 16:40), antes de los cierres, menos lo marcado <b>Necesita su decisión</b>.</p>
    <div style="display:grid;gap:8px">${M.lista.map((m, i) => { const u = m.unidad === 'u', ops = prods.filter(r => CC.esU(r) === u);
      return `<div class="difcrm" data-mov="${i}"><div class="row spread"><span>${m.tipo === 'ingreso' ? tag('Entrada', 'ok', '+') : tag('Salida', 'warn', '−')} <b>${esc(m.producto)}</b> · <b>${m.tipo === 'ingreso' ? '+' : '−'}${cant(m.cantidad, u)}</b></span><span class="mut">${fecha(m.fecha)}</span></div>
        ${m.nota ? `<span class="mut">${esc(m.nota)}</span>` : ''}
        ${m.claro ? '' : `<span>${tag('Necesita su decisión', 'warn', '!')}${m.recipientes.length === 1 && !m.duplicado && !m.correccion && !(m.inactivo && m.tipo === 'retiro') ? ' <span class="mut">En el CRM y en el inventario la unidad es distinta (gramos o unidades)</span>' : ''}</span>`}
        ${m.inactivo ? `<span class="aviso" style="margin:0">${m.tipo === 'ingreso' ? 'Este producto está <b>inactivo</b> en el inventario. Al aprobar <b>se reactiva solo</b>, con su mismo envase e historial.' : 'Este producto está <b>inactivo</b>. Al aprobar se anota la salida y sigue inactivo.'}</span>` : ''}
        ${m.correccion ? '<span class="aviso warn" style="margin:0">Parece una corrección del stock: es igual a la diferencia que mostró el último inventario. Si solo corrigió el número, toque <b>No corresponde</b>.</span>' : ''}
        ${m.duplicado ? `<span class="aviso warn" style="margin:0">Ya hay una reposición igual escrita a mano (${fecha(m.duplicado)}). Si es la misma, toque <b>No corresponde</b>.</span>` : ''}
        <div class="row" style="gap:8px;align-items:end"><label style="flex:2;min-width:180px">Producto del inventario<select data-k="rec">${m.recipientes.length === 1 ? '' : `<option value="">${m.recipientes.length ? '¿En cuál envase?' : '¿Qué producto es?'}</option>`}${(m.recipientes.length ? ops.filter(r => m.recipientes.includes(r.id)) : ops).map(r => `<option value="${esc(r.id)}">${esc(r.producto)}${r.activo ? '' : ' (inactivo)'}</option>`).join('')}</select></label>
          <label style="flex:1;min-width:170px">Hora en que ${m.tipo === 'ingreso' ? 'entró' : 'salió'}<input type="datetime-local" data-k="hora" value="${hLocal(m.fecha)}"></label>
          <button data-ok>Aprobar</button><button class="sec" data-no>No corresponde</button></div>
        ${m.recipientes.length ? '' : `<div class="row" style="gap:8px;align-items:center"><span class="mut" style="flex:1;min-width:200px">Al aprobar, el inventario recordará que «${esc(m.producto)}» es el producto elegido: la próxima vez se reconoce solo. ¿No está en la lista?</span><button class="sec sm" data-nuevo>Agregar producto nuevo</button></div>`}</div>`; }).join('')}</div>
    ${M.lista.length > 1 ? `<div class="row"><button class="ok" data-todos>Aprobar todo (${M.lista.length})</button></div>` : ''}`);
  const item = i => { const d = z.querySelector(`[data-mov="${i}"]`), m = M.lista[i], h = d.querySelector('[data-k="hora"]').value;
    return { crm_id: m.id, accion: 'APROBAR', recipiente_id: d.querySelector('[data-k="rec"]').value, fecha_hora: h && h !== hLocal(m.fecha) ? new Date(h).toISOString() : '' }; };
  const enviar = async items => {
    z.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try { const r = await llamar('crm_mov_resolver', { sucursal_id: M.suc, items });
      aviso(`${r.registrados} ${r.registrados === 1 ? 'movimiento listo' : 'movimientos listos'} ✔${r.recalculados.length ? ' Ventas CRM se volvió a calcular.' : ''}${txtReact(r)}`, 'ok', 5000); await cargar(); }
    catch (e) { aviso(e.message, 'bad', 8000); pintarMovCrm(); }
  };
  z.querySelectorAll('[data-mov]').forEach(d => { const i = Number(d.dataset.mov), m = M.lista[i];
    d.querySelector('[data-ok]').onclick = async () => { const it = item(i); if (!it.recipiente_id) return aviso('Elija el producto del inventario', 'bad');
      if (m.duplicado && !(await CC.confirmar('¿Aprobar igual?', 'Ya hay una reposición igual escrita a mano. Si la aprueba, el producto se sumará dos veces.', { si: 'Sí, son dos entradas' }))) return;
      enviar([it]); };
    const bn = d.querySelector('[data-nuevo]'); if (bn) bn.onclick = () => nuevoDesdeCrm(m, M.suc);
    d.querySelector('[data-no]').onclick = () => {
      const w = CC.ventana('No corresponde', `<p style="margin:0">${esc(m.producto)}: ${m.tipo === 'ingreso' ? '+' : '−'}${cant(m.cantidad, m.unidad === 'u')}. No entrará al inventario y no volverá a aparecer. El CRM no cambia.</p>
        <label>Motivo<input id="mcMot" value="${m.duplicado ? 'Ya estaba escrito a mano' : 'Corrección del stock'}"></label><button id="mcNo">Confirmar</button>`);
      w.el.querySelector('#mcNo').onclick = () => { const mot = w.el.querySelector('#mcMot').value.trim(); if (!mot) return aviso('Indique el motivo', 'bad'); w.cerrar(); enviar([{ crm_id: m.id, accion: 'IGNORAR', motivo: mot }]); };
    }; });
  // 0.20.5: «Aprobar todo»: aprueba cada uno con el producto elegido en su lista; los que no tienen producto quedan pendientes
  z.querySelectorAll('[data-todos]').forEach(t => { t.onclick = async () => {
    const xs = M.lista.map((m, i) => [m, i]).filter(([, i]) => item(i).recipiente_id), sin = M.lista.length - xs.length;
    if (!xs.length) return aviso('Elija el producto del inventario en cada movimiento', 'bad');
    const ojo = xs.filter(([m]) => m.duplicado || m.correccion).length;
    const txt = xs.map(([m]) => `${m.duplicado || m.correccion ? '⚠ ' : ''}${m.producto} ${m.tipo === 'ingreso' ? '+' : '−'}${cant(m.cantidad, m.unidad === 'u')}`).join(' · ')
      + (ojo ? ` · ⚠ ${ojo === 1 ? 'Uno parece' : ojo + ' parecen'} repetido o corrección del stock: revise antes de aprobar.` : '')
      + (sin ? ` · ${sin === 1 ? 'Uno queda' : sin + ' quedan'} pendiente${sin === 1 ? '' : 's'} porque no ${sin === 1 ? 'tiene' : 'tienen'} producto del inventario elegido.` : '');
    if (await CC.confirmar(`¿Aprobar ${xs.length === 1 ? 'este' : 'estos ' + xs.length}?`, txt, { si: 'Aprobar' })) enviar(xs.map(([, i]) => item(i)));
  }; });
}
/* 0.18.0: alta de un producto que llegó por el CRM y no está en el inventario, sin salir de Reposiciones */
function nuevoDesdeCrm(m, suc) {
  const u = m.unidad === 'u', cats = [...new Set(st.D.recipientes.filter(r => r.sucursal_id === suc && r.categoria).map(r => r.categoria))].sort();
  const w = CC.ventana('Agregar producto nuevo', `<p style="margin:0">En el CRM se llama <b>${esc(m.producto)}</b> y se registra en <b>${u ? 'unidades (se cuenta)' : 'gramos (se pesa)'}</b>. Queda activo desde ahora y aparece en el próximo pesaje.</p>
    <label>Nombre en el inventario<input id="npN" value="${esc(m.producto)}" autocomplete="off"></label>
    <label>Categoría<input id="npC" list="npCs" autocomplete="off"><datalist id="npCs">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist></label>
    ${u ? '' : `<label>Tara: peso del envase vacío, en gramos<input id="npT" type="number" step="0.01" inputmode="decimal" placeholder="ej: 112.5"></label><p class="mut" style="margin:0">Si todavía no tiene envase, déjelo para después: cree el producto en Recipientes cuando lo tenga.</p>`}
    <button id="npOk">Agregar</button>`);
  const q = s => w.el.querySelector(s);
  q('#npOk').onclick = async e => {
    const producto = q('#npN').value.trim(), datos = { sucursal_id: suc, producto, categoria: q('#npC').value.trim(), nombre_crm: m.producto, metodo: 'MANUAL' };
    if (!producto) return aviso('Escriba el nombre', 'bad');
    if (u) datos.medida = 'UNIDADES'; else { const t = Number(q('#npT').value); if (!(t > 0)) return aviso('Escriba la tara del envase vacío', 'bad'); datos.tara_g = t; datos.medida = 'PESO'; }
    e.target.disabled = true;
    try { const r = await llamar('recipiente_crear', datos); w.cerrar(); aviso(`${r.recipiente.producto} agregado (${r.recipiente.id}) ✔ Ahora puede aprobar el movimiento.`, 'ok', 6000); await cargar(); }
    catch (err) { e.target.disabled = false; aviso(err.message, 'bad', 7000); }
  };
}
/* Reposición pesada con la balanza: tres formas (ver METODOS_REPO en el servidor). Agregado = después − antes. */
let bal = null;
const MODOS_REPO = {
  BALANZA_TARA_VACIO: 'Envase o bolsa vacía (con TARA)',
  BALANZA_TARA_CON_PRODUCTO: 'En el mismo envase con producto (con TARA)',
  BALANZA_ENVASE_TARA: 'Envase vacío del producto (tara conocida)',
  BALANZA: 'Balanza (antes / después)'
};
function pesarRepo(r, listo) {
  bal = bal || new Balanza();
  let modo = null, paso = 0;   // paso 1: balanza en 0 con el envase (modos TARA) · paso 2: leer lo agregado
  const w = CC.ventana('Reposición con balanza · ' + r.producto, `<div data-c style="display:grid;gap:12px"></div>`,
    { alCerrar: () => { bal.removeEventListener('peso', h); bal.removeEventListener('estado', h); } });
  const C = w.el.querySelector('[data-c]'), P = s => w.el.querySelector(s);
  const elegir = () => {
    modo = null;
    C.innerHTML = `<p style="margin:0">¿Cómo va a pesar lo que se repone?</p>
      <button class="big sec" data-m="BALANZA_TARA_VACIO" style="display:grid;justify-items:start;text-align:left;gap:2px">1 · Envase o bolsa vacía <small style="display:block;font-weight:500">peso desconocido: se pone, se presiona TARA y se agrega el producto</small></button>
      <button class="big sec" data-m="BALANZA_TARA_CON_PRODUCTO" style="display:grid;justify-items:start;text-align:left;gap:2px">2 · En el mismo envase con producto <small style="display:block;font-weight:500">se pone el envase como está, se presiona TARA y se agrega</small></button>
      <button class="big sec" data-m="BALANZA_ENVASE_TARA" style="display:grid;justify-items:start;text-align:left;gap:2px">3 · Envase vacío del producto <small style="display:block;font-weight:500">tara conocida (${g(r.tara_g)} g): sin TARA, se pone el envase y se agrega el producto</small></button>`;
    C.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { modo = b.dataset.m; paso = modo === 'BALANZA_ENVASE_TARA' ? 2 : 1; pintar(); });
  };
  const pintar = () => {
    const conTara = modo !== 'BALANZA_ENVASE_TARA';
    const instr = modo === 'BALANZA_TARA_VACIO'
      ? ['Ponga el envase o bolsa <b>vacía</b> en la balanza y presione <b>TARA</b>. Espere que marque <b>0,00</b>.', 'Agregue el producto que se repone.']
      : modo === 'BALANZA_TARA_CON_PRODUCTO'
        ? ['Ponga el envase <b>con el producto que tiene</b> (y su tapa) y presione <b>TARA</b>. Espere que marque <b>0,00</b>.', 'Agregue el producto que se repone y ponga la tapa.']
        : ['', `<b>No presione TARA.</b> Ponga el envase <b>vacío</b> del producto y agregue el producto (con su tapa). La app descuenta la tara registrada (${g(r.tara_g)} g).`];
    C.innerHTML = `<p class="mut" style="margin:0"><b>${esc(MODOS_REPO[modo])}</b> · <a href="#" data-volver>cambiar forma</a></p>
      ${conTara ? `<ol style="margin:0;padding-left:20px;display:grid;gap:4px"><li style="${paso === 1 ? '' : 'opacity:.55'}">${instr[0]}</li><li style="${paso === 2 ? '' : 'opacity:.55'}">${instr[1]}</li></ol>` : `<p style="margin:0">${instr[1]}</p>`}
      <div class="peso" data-p><div class="valor" data-v>—<small>g</small></div><span class="chip" data-e>Balanza sin conectar</span><button data-con>Conectar balanza</button></div>
      <div class="cuenta"><div><span>Balanza</span><b data-rb>—</b></div><div><span>${conTara ? 'Descontado (TARA)' : '− Tara del envase'}</span><b>${conTara ? '0,00' : g(r.tara_g)}</b></div><div class="neto"><span>= Agregado</span><b data-rr>—</b></div></div>
      ${paso === 1 ? '<button class="big" data-cero disabled>Listo: marca 0,00 con el envase encima</button>' : '<button class="big ok" data-ok disabled>Usar este valor</button>'}
      ${conTara ? '<p class="aviso warn" style="margin:0">Al terminar, retire todo y <b>apague y encienda la balanza</b> para borrar la TARA antes del próximo pesaje.</p>' : ''}`;
    P('[data-volver]').onclick = e => { e.preventDefault(); elegir(); };
    P('[data-con]').onclick = () => bal.conectar();
    if (P('[data-cero]')) P('[data-cero]').onclick = () => { paso = 2; pintar(); };
    if (P('[data-ok]')) P('[data-ok]').onclick = () => {
      const u = bal.ultimo, antes = modo === 'BALANZA_ENVASE_TARA' ? Number(r.tara_g) : 0;
      w.cerrar(); listo({ metodo: modo, peso_antes_g: antes, peso_despues_g: u.g, cantidad: Math.round((u.g - antes) * 100) / 100 });
    };
    h();
  };
  const h = () => {
    if (!modo || !P('[data-v]')) return;
    const u = bal.ultimo, ok = !!(u && u.estable && !u.negativo), tara = modo === 'BALANZA_ENVASE_TARA' ? Number(r.tara_g) : 0;
    P('[data-con]').classList.toggle('hidden', bal.conectada);
    P('[data-v]').innerHTML = u ? `${g(u.g)}<small>g</small>` : '—<small>g</small>';
    P('[data-rb]').textContent = u ? g(u.g) : '—';
    const agregado = u ? Math.round((u.g - tara) * 100) / 100 : null;
    P('[data-rr]').textContent = paso === 2 && u ? (agregado > 0 ? '+' + g(agregado) + ' g' : '—') : '—';
    let txt = !u ? (bal.conectada ? 'Esperando datos…' : 'Balanza sin conectar') : u.negativo ? 'Peso negativo' : !u.estable ? 'Midiendo…' : '', cls = !u ? '' : u.negativo ? 'bad' : u.estable ? 'ok' : 'warn';
    if (paso === 1 && ok) { const cero = Math.abs(u.g) <= 0.3; txt = cero ? 'En 0,00 ✔' : 'Presione TARA en la balanza'; cls = cero ? 'ok' : 'warn'; P('[data-cero]').disabled = !cero; }
    else if (paso === 1) P('[data-cero]').disabled = true;
    if (paso === 2) {
      const bien = ok && agregado > 0;
      if (ok) { txt = bien ? 'Estable ✔' : modo === 'BALANZA_ENVASE_TARA' ? 'Ponga el envase con el producto' : 'Agregue el producto'; cls = bien ? 'ok' : 'warn'; }
      P('[data-ok]').disabled = !bien; P('[data-ok]').textContent = bien ? `Usar +${g(agregado)} g` : 'Usar este valor';
    }
    P('[data-e]').textContent = txt; P('[data-e]').className = 'chip ' + cls;
    P('[data-p]').className = 'peso ' + (cls === 'ok' ? 'estable' : cls === 'bad' ? 'error' : cls === 'warn' ? 'midiendo' : '');
  };
  bal.addEventListener('peso', h); bal.addEventListener('estado', h);
  elegir();
}

function anularRepo(id) {
  const m = st.D.movimientos.find(x => x.id === id);
  const w = CC.ventana(m.tipo === 'CRM_IGNORADO' ? 'Volver a pendientes' : 'Anular movimiento', `<p style="margin:0">${m.tipo === 'CRM_IGNORADO' ? esc(m.observacion) : `${esc(rec(m.recipiente_id).producto)}: ${Number(m.cantidad) > 0 ? '+' : ''}${cant(m.cantidad, m.unidad === 'u')}`} (${fecha(m.fecha_hora)}). No se borra: queda anulado, con su nombre y el motivo.${m.crm_id ? ' Como viene del CRM, volverá a la lista por aprobar.' : ''}</p>
    <label>Motivo<input id="anMot" placeholder="ej: se ingresó dos veces"></label><button class="danger" id="anOk">${m.tipo === 'CRM_IGNORADO' ? 'Volver a pendientes' : 'Anular'}</button>`);
  w.el.querySelector('#anOk').onclick = async () => {
    try { await llamar('reposicion_anular', { id, motivo: w.el.querySelector('#anMot').value }); w.cerrar(); aviso('Listo ✔', 'ok'); cargar(); }
    catch (e) { aviso(e.message, 'bad'); }
  };
}

/* ---------- Contraste con las ventas del CRM (0.12.0) ---------- */
const EST_CRM = { REVISAR: ['warn', '!', 'Revisar'], SIN_PRODUCTO: ['bad', '?', 'Nombre no encontrado'], SIN_APERTURA: ['', '○', 'Sin apertura'],
  SIN_CIERRE: ['', '○', 'Sin cierre'], SIN_REGISTROS: ['', '○', 'Sin registros'], OK: ['ok', '✔', 'Cuadra'] };
const STK_CRM = { SIN_FOTO: 'sin foto del cierre', NO_EN_CRM: 'no en CRM' };
const ORIG_STK = { CIERRE: 'foto al terminar el cierre', HORARIO: 'foto por horario (no hubo cierre a tiempo)', ACTUAL: 'stock actual (no había foto)' };
const pesos = n => '$' + Math.round(Number(n)).toLocaleString('es-CL');
const PER_CRM = { DIA: 'Día completo', AM: 'Turno AM', PM: 'Turno PM' };
const ORD_CRM = ['REVISAR', 'SIN_PRODUCTO', 'SIN_APERTURA', 'SIN_CIERRE', 'SIN_REGISTROS', 'OK'];
function vContraste(v) {
  const D = st.D, crm = D.crm || {};
  const sucs = D.sucursales.filter(s => s.activa !== false && String(s.activa).toUpperCase() !== 'FALSE');
  const suc = st.f.suc || (sucs.length === 1 ? sucs[0].id : '');
  const esU = c => c.unidad === 'u';
  const okRec = c => !c.recipientes ? !st.f.rec && !st.f.med : String(c.recipientes).split(',').some(id => (!st.f.rec || id === st.f.rec) && okMed(id));
  const per = st.opc.perCrm || 'DIA';
  const todas = (D.contraste || []).filter(c => (c.periodo || 'DIA') === per && (!suc || c.sucursal_id === suc) && okRec(c));
  const hayTurnos = (D.contraste || []).some(c => c.periodo === 'AM' || c.periodo === 'PM');
  const rows = todas.filter(c => !st.opc.soloCrm || c.estado !== 'OK' || c.stock_estado === 'REVISAR')
    .sort((a, b) => b.fecha.localeCompare(a.fecha) || ORD_CRM.indexOf(a.estado) - ORD_CRM.indexOf(b.estado) || String(a.producto || a.nombre_crm).localeCompare(String(b.producto || b.nombre_crm)));
  const n = k => todas.filter(c => c.estado === k).length;
  // Merma por ventas (solo productos que se comparan): faltante sobre lo vendido, por separado gramos y unidades
  const merma = u => { const xs = todas.filter(c => c.estado === 'OK' || c.estado === 'REVISAR').filter(c => esU(c) === u);
    const falta = xs.reduce((s, c) => s + Math.max(0, Number(c.diferencia) || 0), 0), vend = xs.reduce((s, c) => s + (Number(c.vendido_crm) || 0), 0);
    return { falta, vend, pct: vend ? Math.round(1000 * falta / vend) / 10 : null }; };
  const mg = merma(false), mu = merma(true);
  const stk = todas.filter(c => c.stock_estado === 'REVISAR').length, stkNo = todas.some(c => c.stock_estado === 'SIN_FOTO');
  const valor = todas.reduce((s, c) => s + Math.max(0, Number(c.valor_merma) || 0), 0);
  const dif = c => c.diferencia === '' || c.diferencia === undefined ? '' : Number(c.diferencia);
  const prods = D.recipientes.filter(r => r.activo && r.sucursal_id === suc).sort((a, b) => a.producto.localeCompare(b.producto));
  const cols = [
    { h: 'Fecha', v: c => `<span style="white-space:nowrap">${esc(c.fecha.slice(8, 10) + '-' + c.fecha.slice(5, 7))}</span>`, k: 'fecha' }, { h: 'Período', v: null, csv: c => PER_CRM[c.periodo || 'DIA'] }, { h: 'Sucursal', v: null, k: 'sucursal_id' },
    { h: 'Producto', v: c => c.estado === 'SIN_PRODUCTO'
      ? `<b>${esc(c.nombre_crm)}</b> <span class="mut">(así aparece en el CRM)</span><div class="row" style="gap:6px;margin-top:6px"><select data-unir="${esc(c.nombre_crm)}" style="min-width:180px"><option value="">¿Qué producto del inventario es?</option>${prods.map(r => `<option value="${esc(r.id)}" ${r.producto === c.sugerencia ? 'selected' : ''}>${esc(r.producto)}</option>`).join('')}</select><button class="sm sec" data-unirok="${esc(c.nombre_crm)}">Unir</button></div>`
      : `<b>${esc(c.producto)}</b>${c.nombre_crm && c.nombre_crm !== c.producto ? ` <span class="mut">CRM: ${esc(c.nombre_crm)}</span>` : ''}`,
      csv: c => c.producto || '' },
    { h: 'Nombre en CRM', v: null, k: 'nombre_crm' }, { h: 'Unidad', v: null, k: 'unidad' },
    { h: 'Inicio', num: 1, v: null, csv: c => c.inicio === '' ? '' : Number(c.inicio) },
    { h: 'Reposición', num: 1, v: null, csv: c => c.reposicion === '' ? '' : Number(c.reposicion) },
    { h: 'Fin', num: 1, v: null, csv: c => c.fin === '' ? '' : Number(c.fin) },
    { h: 'Salió', num: 1, v: c => c.salida === '' ? '' : `<b title="${esc(`apertura ${cant(c.inicio, esU(c))} + reposición ${cant(c.reposicion || 0, esU(c))} − cierre ${cant(c.fin, esU(c))}`)}">${cant(c.salida, esU(c))}</b>`, csv: c => c.salida === '' ? '' : Number(c.salida) },
    { h: 'Vendido CRM', num: 1, v: c => c.vendido_crm === '' ? '' : `<b>${c.unidad ? cant(c.vendido_crm, esU(c)) : g(c.vendido_crm)}</b>${Number(c.venta_tarde) ? `<br><span class="mut">${cant(c.venta_tarde, esU(c))} registrado después del pesaje</span>` : ''}`, csv: c => c.vendido_crm === '' ? '' : Number(c.vendido_crm) },
    { h: 'Registrado después del pesaje', v: null, csv: c => Number(c.venta_tarde) || '' },
    { h: 'Retiros CRM', num: 1, v: c => Number(c.retiros_crm) ? cant(c.retiros_crm, esU(c)) : '', csv: c => c.retiros_crm === '' ? '' : Number(c.retiros_crm) },
    { h: 'Diferencia', num: 1, v: c => dif(c) === '' ? '' : dif(c) === 0 ? '0' : c.estado === 'OK' ? `<span class="mut">${signo(dif(c))}${esU(c) ? ' u' : ' g'}</span>` : `<b>${signo(dif(c))}${esU(c) ? ' u' : ' g'}</b><br><span class="mut">${dif(c) > 0 ? 'falta sin venta' : 'sobra'}</span>`, csv: dif },
    { h: 'Merma', num: 1, v: c => c.merma_pct === '' || c.merma_pct === undefined || !Number(c.diferencia) ? '' : `<span class="${c.estado === 'OK' ? 'mut' : ''}">${signo(Number(c.merma_pct))} %</span>`, csv: c => c.merma_pct === '' ? '' : Number(c.merma_pct) },
    { h: 'Estado', v: c => { const [cl, ic, tx] = EST_CRM[c.estado] || ['', '', c.estado]; return tag(tx, cl, ic); }, k: 'estado' },
    { h: 'Merma $', num: 1, v: c => c.valor_merma === '' || c.valor_merma === undefined || !Number(c.valor_merma) ? '' : `<span class="${c.estado === 'OK' ? 'mut' : ''}" title="precio promedio ${pesos(c.precio_prom)} por ${esU(c) ? 'unidad' : 'gramo'}">${Number(c.valor_merma) < 0 ? '−' : ''}${pesos(Math.abs(c.valor_merma))}</span>`, csv: c => c.valor_merma === '' ? '' : Number(c.valor_merma) },
    { h: 'Stock CRM', num: 1, v: c => c.stock_crm === '' || c.stock_crm === undefined ? '' : `<span title="${esc((ORIG_STK[c.stock_origen] || '') + (c.stock_hora ? ' · ' + fecha(c.stock_hora) : '') + ' · llevado a la hora del pesaje con las ventas y movimientos del CRM entre medio')}">${cant(c.stock_crm, esU(c))}${c.stock_origen && c.stock_origen !== 'CIERRE' ? ' <span class="mut">*</span>' : ''}</span>`, csv: c => c.stock_crm === '' ? '' : Number(c.stock_crm) },
    { h: 'Origen stock', v: null, csv: c => (ORIG_STK[c.stock_origen] || '') + (c.stock_hora ? ' ' + c.stock_hora : '') },
    { h: 'Cierre − CRM', num: 1, v: c => { const d = c.dif_stock; if (d === '' || d === undefined) return STK_CRM[c.stock_estado] ? `<span class="mut">${STK_CRM[c.stock_estado]}</span>` : '';
        return Number(d) === 0 ? tag('Igual', 'ok', '✔') : c.stock_estado === 'OK' ? `<span class="mut">${signo(Number(d))}${esU(c) ? ' u' : ' g'}</span>` : tag(`${signo(Number(d))}${esU(c) ? ' u' : ' g'}`, 'warn', '!'); },
      csv: c => c.dif_stock === '' ? (STK_CRM[c.stock_estado] || '') : Number(c.dif_stock) },
    { h: 'Horario', v: null, csv: c => c.inicio_hora ? c.inicio_hora + ' a ' + c.fin_hora : '' },
    { h: 'Calculado', v: null, csv: c => c.calculado + ' ' + (c.calculado_por === 'AUTOMATICO' ? 'automático' : nomT(c.calculado_por)) }];
  const fDef = st.f.hasta < D.hoy ? st.f.hasta : sumaDias(D.hoy, -1);
  const selPer = `<div class="row" style="gap:4px" role="group" aria-label="Período">${Object.entries(PER_CRM).map(([k, t]) => `<button class="sm ${k === per ? '' : 'sec'}" data-per="${k}" ${k !== 'DIA' && !hayTurnos ? 'disabled title="Sin turnos AM y PM en este rango"' : ''}>${t}</button>`).join('')}</div>`;
  v.innerHTML = barraSub(v, 'Inventario vs. ventas del CRM', selPer + chk('oCrm', 'Solo a revisar', st.opc.soloCrm), true) + `
    <p class="mut" style="margin-top:0">Por producto, ${per === 'DIA' ? 'en el <b>día completo</b> (primera apertura → último cierre)' : `en el <b>${PER_CRM[per]}</b> (su apertura → su cierre)`}: lo que salió según el inventario (apertura + reposición − cierre) contra lo vendido en el CRM en el mismo horario. Por turno solo en los días con turnos AM y PM; los nombres no encontrados se ven en Día completo. <b>Merma</b> = lo que salió y no aparece vendido, como % de lo vendido. <b>Merma $</b> = merma × precio promedio vendido. <b>Stock CRM</b>: foto del stock de la sucursal en el CRM tomada a los pocos minutos de terminar cada cierre, llevada a la hora del pesaje con las ventas y movimientos del CRM entre medio (* = foto por horario o stock actual; pase el mouse para ver). Se calcula solo cada noche (día anterior) y cuando toque <b>Calcular</b>. Solo lectura del CRM; no se leen datos de socios.</p>
    ${!crm.instalado ? '<p class="aviso warn">Falta instalar Contraste.gs en Apps Script (ver LEEME). Mientras tanto esta pestaña no puede leer el CRM.</p>'
      : !crm.conectado ? '<p class="aviso warn">Contraste.gs está instalado, pero falta conectar el CRM: ejecute crmIniciarSesion() en Apps Script (ver LEEME).</p>' : ''}
    ${suc ? `<div class="row" style="gap:8px;margin-bottom:12px;align-items:end"><label>Día<input type="date" id="crmF" value="${fDef}" max="${D.hoy}"></label>
      <button id="crmCalc" ${crm.instalado ? '' : 'disabled'}>Calcular</button><button class="sec" id="crmNom" ${crm.instalado ? '' : 'disabled'}>Revisar nombres</button><span class="mut" id="crmMsg"></span></div>`
      : '<p class="aviso warn">Elija una sucursal arriba para calcular o revisar nombres.</p>'}
    <div class="kpis" style="margin-bottom:14px">
      <div class="kpi"><span>Cuadran</span><b>${n('OK')}</b><small>${per === 'DIA' ? 'productos por día' : 'productos por turno'} (tolerancia ${g((D.config || {}).contraste_tol_g ?? 2, 0)} g)</small></div>
      <div class="kpi"><span>A revisar</span><b>${n('REVISAR')}</b><small>salida ≠ vendido</small></div>
      <div class="kpi"><span>Nombres no encontrados</span><b>${n('SIN_PRODUCTO')}</b><small>vendidos en el CRM, no están en el inventario</small></div>
      <div class="kpi"><span>Merma por ventas</span><b>${cant(mg.falta, false)}</b><small>${valor ? pesos(valor) + ' · ' : ''}${mg.pct === null ? 'sin ventas pesadas' : g(mg.pct, 1) + ' % de ' + cant(mg.vend, false) + ' vendidos'}${mu.falta ? ` · ${cant(mu.falta, true)} en unidades${mu.pct === null ? ' (sin ventas)' : ` (${g(mu.pct, 1)} %)`}` : ''}</small></div>
      <div class="kpi"><span>Stock CRM distinto</span><b>${stk}</b><small>cierre ≠ stock de la sucursal en el CRM${stkNo ? ' · algún cierre sin foto' : ''}</small></div>
      <div class="kpi"><span>Sin datos completos</span><b>${n('SIN_APERTURA') + n('SIN_CIERRE') + n('SIN_REGISTROS')}</b><small>falta apertura o cierre</small></div>
    </div>` + tabla(cols.filter(c => c.v), rows);
  $('#oCrm').onchange = e => { st.opc.soloCrm = e.target.checked; pintar(); };
  v.querySelectorAll('[data-per]').forEach(b => b.onclick = () => { st.opc.perCrm = b.dataset.per; pintar(); });
  $('#btnCsv').onclick = () => descargarCSV('contraste_ventas', cols, rows);
  v.querySelectorAll('[data-unirok]').forEach(b => b.onclick = async () => {
    const nombre = b.dataset.unirok, sel = [...v.querySelectorAll('[data-unir]')].find(x => x.dataset.unir === nombre);
    if (!sel.value) return aviso('Elija el producto del inventario', 'bad');
    if (!(await CC.confirmar('¿Unir nombres?', `"${nombre}" del CRM = ${rec(sel.value).producto} del inventario. Después toque Calcular para actualizar el día.`, { si: 'Unir' }))) return;
    try { await llamar('recipiente_editar', { id: sel.value, nombre_crm: nombre }); aviso('Guardado ✔ Ahora toque Calcular', 'ok', 5000); await cargar(); }
    catch (e) { aviso(e.message, 'bad', 6000); }
  });
  if (!suc) return;
  $('#crmCalc').onclick = async e => {
    e.target.disabled = true; $('#crmMsg').textContent = 'Leyendo ventas del CRM…';
    try {
      const r = await llamar('contraste_calcular', { fecha: $('#crmF').value, sucursal_id: suc });
      aviso(`Listo: ${r.filas} productos, ${r.revisar} a revisar en el día${r.turnos ? ` y ${r.revisar_turnos} en los turnos` : ''}.` + (r.stock === 'SIN_FOTO' ? ' Stock del CRM no comparado: ese día no tiene foto del cierre.' : r.stock === 'ACTUAL' ? ' Stock del CRM: se usó el stock actual (no había foto del cierre).' : ''), 'ok', 8000);
      if ($('#crmF').value < st.f.desde || $('#crmF').value > st.f.hasta) { st.f.desde = st.f.hasta = $('#crmF').value; render(); }
      await cargar();
    } catch (err) { e.target.disabled = false; $('#crmMsg').textContent = ''; aviso(err.message, 'bad', 8000); }
  };
  $('#crmNom').onclick = () => revisarNombres(suc);
}
/** Productos del inventario sin el mismo nombre en el CRM: se escribe el nombre del CRM (queda en Recipientes, columna nombre_crm). */
async function revisarNombres(suc) {
  aviso('Leyendo productos del CRM…', 'info', 2000);
  let r;
  try { r = await llamar('crm_nombres', { sucursal_id: suc }); } catch (e) { return aviso(e.message, 'bad', 8000); }
  const lista = `<datalist id="crmLista">${r.sin_inventario.map(x => `<option value="${esc(x)}">`).join('')}</datalist>`;
  const w = CC.ventana('Revisar nombres con el CRM', `${lista}
    <p style="margin:0">${r.sin_crm.length ? `<b>${r.sin_crm.length}</b> producto(s) del inventario no tienen el mismo nombre en el CRM (${r.total_crm} productos visibles). Escriba o elija cómo se llama en el CRM. Si no se vende en el CRM, déjelo vacío.` : '✔ Todos los productos del inventario tienen el mismo nombre en el CRM.'}</p>
    <div style="display:grid;gap:8px;max-height:50vh;overflow:auto">${r.sin_crm.map(x => `<label style="display:grid;gap:4px"><span><b>${esc(x.producto)}</b> <span class="mut">${esc(x.id)}${!x.nombre_crm && x.sugerencia ? ' · nombre sugerido, revíselo' : ''}</span></span>
      <input data-nid="${esc(x.id)}" list="crmLista" value="${esc(x.nombre_crm || x.sugerencia)}" placeholder="Nombre en el CRM" data-antes="${esc(x.nombre_crm)}"></label>`).join('')}</div>
    ${r.sin_inventario.length ? `<details><summary class="mut">${r.sin_inventario.length} producto(s) del CRM que no están en el inventario de esta sucursal</summary><p class="mut">${r.sin_inventario.map(esc).join(' · ')}</p></details>` : ''}
    ${r.sin_crm.length ? '<button id="nomOk">Guardar nombres</button>' : ''}`);
  const ok = w.el.querySelector('#nomOk');
  if (ok) ok.onclick = async () => {
    const cambios = [...w.el.querySelectorAll('[data-nid]')].filter(i => i.value.trim() !== i.dataset.antes);
    if (!cambios.length) return w.cerrar();
    ok.disabled = true;
    try {
      for (const i of cambios) await llamar('recipiente_editar', { id: i.dataset.nid, nombre_crm: i.value.trim() });
      w.cerrar(); aviso(`${cambios.length} nombre(s) guardados ✔ Toque Calcular para actualizar`, 'ok', 5000); await cargar();
    } catch (e) { ok.disabled = false; aviso(e.message, 'bad', 6000); }
  };
}

/* ---------- 5. Incidencias ---------- */
function listaIncidencias(x) {
  const L = [];
  x.pesF.forEach(p => {
    const base = { fecha: p.fecha_hora, suc: p.sucursal_id, quien: p.trabajadora_id, ref: `${p.recipiente_id} · ${proc(p.tipo, p.turno)} · ${uP(p) ? 'conteo ' : 'neto '}${cant(p.neto_g, uP(p))}` };
    if (p.alerta) L.push(Object.assign({ tipo: 'Alerta', cls: /NEGATIVO|BRUTO/.test(p.alerta) ? 'bad' : 'warn', det: p.alerta.split(',').map(a => ALERTA_TXT[a] || a).join(', ') + (p.observacion ? ' — "' + p.observacion + '"' : '') }, base));
    else if (p.metodo === 'MANUAL') L.push(Object.assign({ tipo: 'Manual', cls: 'warn', det: p.observacion }, base));
    else if (p.reemplaza_id) L.push(Object.assign({ tipo: 'Corrección', cls: 'info', det: p.motivo_correccion }, base));
    else if (p.observacion) L.push(Object.assign({ tipo: 'Nota', cls: '', det: p.observacion }, base));
    if (p.metodo === 'MANUAL' && p.alerta) L.push(Object.assign({ tipo: 'Manual', cls: 'warn', det: p.observacion }, base));
  });
  x.procF.forEach(p => {
    if (p.estado === 'INCOMPLETO') L.push({ tipo: 'Incompleto', cls: 'warn', fecha: p.fin || p.inicio, suc: p.sucursal_id, quien: p.trabajadora_id, ref: proc(p.tipo, p.turno) + ` · ${p.pesados}/${p.total_recipientes}`, det: p.observaciones });
    else if (p.observaciones) L.push({ tipo: 'Observación', cls: '', fecha: p.fin || p.inicio, suc: p.sucursal_id, quien: p.trabajadora_id, ref: proc(p.tipo, p.turno), det: p.observaciones });
  });
  x.esperado.filter(e => e.estado === 'NO_REALIZADO').forEach(e => L.push({ tipo: 'No realizado', cls: 'bad', fecha: e.fecha, suc: e.sucursal_id, quien: '', ref: proc(e.tipo, e.turno), det: 'No se registró este procedimiento' }));
  st.D.taras.filter(h => h.tipo === 'CAMBIO').forEach(h => L.push({ tipo: 'Cambio de tara', cls: 'info', fecha: h.fecha, suc: rec(h.recipiente_id).sucursal_id, quien: h.trabajadora_id, ref: h.recipiente_id, det: `${g(h.tara_anterior_g)} → ${g(h.tara_nueva_g)} g · ${h.motivo}` }));
  return L;
}
function vIncidencias(v, x) {
  const L = listaIncidencias(x);
  const rows = L.filter(i => (!st.f.trab || !i.quien || i.quien === st.f.trab) && (!st.f.rec || String(i.ref).startsWith(st.f.rec))).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
  const cuenta = {}; rows.forEach(r => cuenta[r.tipo] = (cuenta[r.tipo] || 0) + 1);
  v.innerHTML = barraSub(v, 'Incidencias y observaciones', '', true)
    + `<div class="row" style="margin-bottom:10px">${Object.entries(cuenta).map(([k, n]) => tag(`${k}: ${n}`, rows.find(r => r.tipo === k).cls)).join('')}</div>`
    + tabla([{ h: 'Fecha', v: r => r.fecha && r.fecha.length > 10 ? fecha(r.fecha) : esc(r.fecha) }, { h: 'Tipo', v: r => tag(r.tipo, r.cls) }, { h: 'Sucursal', v: r => esc(r.suc) },
      { h: 'Referencia', v: r => esc(r.ref) }, { h: 'Detalle', v: r => esc(r.det) }, { h: 'Responsable', v: r => r.quien ? esc(nomT(r.quien)) : '—' }], rows);
  $('#btnCsv').onclick = () => descargarCSV('incidencias', [{ h: 'fecha', k: 'fecha' }, { h: 'tipo', k: 'tipo' }, { h: 'sucursal', k: 'suc' }, { h: 'referencia', k: 'ref' }, { h: 'detalle', k: 'det' }, { h: 'responsable', csv: r => r.quien ? nomT(r.quien) : '' }], rows);
}

/* ---------- 6. Taras ---------- */
/* ---------- Resumen por producto, para ver e imprimir (0.17.0) ---------- */
const PERIODOS = { hoy: 'Hoy', ayer: 'Ayer', semana: 'Esta semana', semant: 'Semana pasada', mes: 'Este mes', mesant: 'Mes pasado', piloto: 'Prueba piloto', otro: 'Otras fechas' };
function fechasPeriodo(k, hoy) {
  const ds = (new Date(hoy + 'T12:00:00Z').getUTCDay() + 6) % 7, lun = sumaDias(hoy, -ds), m1 = hoy.slice(0, 8) + '01', fm = sumaDias(m1, -1);
  return { hoy: [hoy, hoy], ayer: [sumaDias(hoy, -1), sumaDias(hoy, -1)], semana: [lun, hoy], semant: [sumaDias(lun, -7), sumaDias(lun, -1)], mes: [m1, hoy], mesant: [fm.slice(0, 8) + '01', fm], piloto: (i => [sumaDias(i, -30), sumaDias(i, -1)])((st.D.piloto || {}).inicio || '2026-12-22') }[k];
}
function vResumen(v) {
  const D = st.D, suc = sucPanel(), dm = f => f.split('-').reverse().join('-');
  if (!suc) { v.innerHTML = barraSub(v, 'Histórico e impresión', '', false) + '<p class="aviso warn">Elija una sucursal arriba.</p>'; return; }
  const S = st.res = st.res || { per: 'hoy', turno: '', mov: false, desde: D.hoy, hasta: D.hoy };
  if (S.per !== 'otro') [S.desde, S.hasta] = fechasPeriodo(S.per, D.hoy);
  const unDia = S.desde === S.hasta, turno = unDia ? S.turno : '', clave = [suc, S.desde, S.hasta, turno].join('|');
  const ctrl = `<div class="row" style="gap:6px;margin-bottom:10px">${Object.entries(PERIODOS).map(([k, t]) => `<button class="sm ${k === S.per ? '' : 'sec'}" data-pr="${k}">${t}</button>`).join('')}</div>
    <div class="row" style="gap:10px;align-items:end;margin-bottom:12px">${S.per === 'otro' ? `<label>Desde<input type="date" id="rsD" value="${S.desde}" max="${D.hoy}"></label><label>Hasta<input type="date" id="rsH" value="${S.hasta}" max="${D.hoy}"></label>` : ''}
      ${unDia ? `<label>Turno<select id="rsT"><option value="">Día completo</option><option value="AM" ${turno === 'AM' ? 'selected' : ''}>Turno AM</option><option value="PM" ${turno === 'PM' ? 'selected' : ''}>Turno PM</option></select></label>` : ''}
      ${chk('rsM', 'Solo productos con movimiento', S.mov)}</div>`;
  const conectar = () => {
    v.querySelectorAll('[data-pr]').forEach(b => { b.onclick = () => { S.per = b.dataset.pr; vResumen(v); }; });
    const f = (id, k) => { const e = $(id); if (e) e.onchange = () => { if (k === 'mov') S.mov = e.checked; else if (k !== 'turno' && !e.value) return; else S[k] = e.value; if (S.desde > S.hasta) S[k === 'desde' ? 'hasta' : 'desde'] = e.value; vResumen(v); }; };
    f('#rsD', 'desde'); f('#rsH', 'hasta'); f('#rsT', 'turno'); f('#rsM', 'mov');
  };
  if (S.clave !== clave || S.D !== D) {
    S.clave = clave; S.D = D; S.r = null; S.error = '';
    llamar('resumen_periodo', { sucursal_id: suc, desde: S.desde, hasta: S.hasta, turno }).then(r => { if (S.clave === clave) S.r = r; }, e => { if (S.clave === clave) S.error = e.message; })
      .then(() => { if (st.tab === 'res' && S.clave === clave) vResumen($('#vista')); }).catch(e => aviso('No se pudo mostrar el resumen: ' + e.message, 'bad', 8000));
  }
  const R = S.r;
  if (!R) {
    v.innerHTML = barraSub(v, 'Histórico e impresión', '', false) + ctrl + (S.error ? `<p class="aviso bad">${esc(S.error)}</p>` : '<p class="mut">Leyendo pesajes y ventas del CRM…</p>');
    return conectar();
  }
  const u = f => f.unidad === 'u', n = (f, x) => x === null ? '—' : x === 0 ? '0' : f.unidad ? cant(x, u(f)) : g(x), sg = (f, x) => x === null ? '—' : x === 0 ? '0' : (x > 0 ? '+' : '−') + cant(Math.abs(x), u(f));
  const ok = f => (!f.recipientes ? !st.f.rec && !st.f.med : f.recipientes.split(',').some(id => (!st.f.rec || id === st.f.rec) && okMed(id)))
    && (!S.mov || f.reposicion || f.vendido || f.retiros || f.diferencia || (f.inicio !== null && f.fin !== null && f.inicio !== f.fin));
  const filas = R.filas.filter(ok).sort((a, b) => a.orden - b.orden || a.producto.localeCompare(b.producto));
  const d0 = filas.map(f => f.desde.slice(0, 10)).filter(Boolean).sort()[0], d1 = filas.map(f => f.hasta.slice(0, 10)).filter(Boolean).sort().pop();
  const otro = (x, d) => x && x.slice(0, 10) !== d ? ` (${x.slice(8, 10)}-${x.slice(5, 7)})` : '';   // pesado un día distinto al resto
  // Diferencia con signo de caja: negativa = falta, positiva = sobra
  const dif = f => f.diferencia === null ? null : -f.diferencia;
  const cols = [{ h: 'Producto', v: f => esc(f.producto), csv: f => f.producto }, { h: 'Inicial', num: 1, v: f => n(f, f.inicio) + otro(f.desde, d0), csv: f => f.inicio },
    { h: 'Reposición', num: 1, v: f => f.reposicion ? '+' + n(f, f.reposicion) : f.reposicion === null ? '—' : '0', csv: f => f.reposicion }, { h: 'Vendido (CRM)', num: 1, v: f => n(f, f.vendido), csv: f => f.vendido },
    { h: 'Retiros', num: 1, v: f => n(f, f.retiros), csv: f => f.retiros }, { h: 'Final', num: 1, v: f => `<b>${n(f, f.fin)}</b>` + otro(f.hasta, d1), csv: f => f.fin },
    { h: 'Diferencia', num: 1, v: f => sg(f, dif(f)), csv: dif }, { h: 'Stock CRM', num: 1, v: f => n(f, f.stock), csv: f => f.stock }, { h: 'Final − CRM', num: 1, v: f => sg(f, f.dif_stock), csv: f => f.dif_stock }];
  const tot = (xs, k) => { const ys = xs.filter(f => f[k] !== null); return ys.length ? Math.round(ys.reduce((s, f) => s + f[k], 0) * 100) / 100 : null; };
  const bloque = (tit, xs) => { if (!xs.length) return '';
    const comp = xs.filter(f => f.inicio !== null && f.fin !== null), t = { unidad: xs[0].unidad }; ['inicio', 'reposicion', 'vendido', 'retiros', 'fin', 'diferencia', 'stock', 'dif_stock'].forEach(k => { t[k] = tot(comp, k); });
    return `<h2>${tit}</h2><div class="scroll"><table class="res"><thead><tr>${cols.map(c => `<th class="${c.num ? 'num' : ''}">${c.h}</th>`).join('')}</tr></thead><tbody>${xs.map(f => `<tr class="${f.estado === 'REVISAR' ? 'rev' : ''}">${cols.map(c => `<td class="${c.num ? 'num' : ''}">${c.v(f)}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><td>Total${comp.length < xs.length ? ` de ${comp.length} con inicial y final` : ''}</td>${cols.slice(1).map((c, i) => `<td class="num">${[n(t, t.inicio), t.reposicion ? '+' + n(t, t.reposicion) : n(t, t.reposicion), n(t, t.vendido), n(t, t.retiros), n(t, t.fin), sg(t, dif(t)), n(t, t.stock), sg(t, t.dif_stock)][i]}</td>`).join('')}</tr></tfoot></table></div>`; };
  const sin = filas.filter(f => f.estado === 'SIN_PRODUCTO'), con = filas.filter(f => f.estado !== 'SIN_PRODUCTO'), rev = con.filter(f => f.estado === 'REVISAR').length, inc = con.filter(f => /^SIN_(APERTURA|CIERRE|REGISTROS)/.test(f.estado)).length;
  const titulo = R.desde === R.hasta ? dm(R.desde) + (R.turno ? ` · Turno ${R.turno}` : ' · Día completo') : `${dm(R.desde)} al ${dm(R.hasta)}`;
  const cuerpo = `<p class="enPant"><b>${esc(nomS(suc))}</b> · ${titulo}${R.prueba ? ' · <b>PRUEBA</b>' : ''}</p>
    ${R.aviso ? `<p class="aviso warn">Sin datos del CRM: ${esc(R.aviso)}</p>` : ''}${R.recortado ? '<p>Se muestra desde el inicio oficial; la prueba no se mezcla.</p>' : ''}
    <p>${rev ? `<b>${rev} a revisar</b>` : R.aviso ? '' : 'Ninguno a revisar'}${inc ? `${rev || !R.aviso ? ' · ' : ''}${inc} sin apertura o sin cierre` : ''}${R.en_curso ? ' · hay un procedimiento en curso' : ''}</p>
    ${con.length ? bloque('Se pesan (gramos)', con.filter(f => !u(f))) + bloque('Por unidades', con.filter(u)) : '<p>Sin productos para mostrar.</p>'}
    ${sin.length ? `<p><b>Vendidos en el CRM con un nombre que no está en el inventario:</b> ${sin.map(f => `${esc(f.producto)} (${g(f.vendido)})`).join(', ')}</p>` : ''}
    <p class="mut">Diferencia = Final − (Inicial + Reposición − Vendido − Retiros): − falta, + sobra. Destacado = a revisar. Stock CRM: el que tenía el CRM a la hora del último cierre.</p>`;
  v.innerHTML = barraSub(v, 'Histórico e impresión', '<button class="sm" id="rsP">Imprimir</button>', true) + ctrl + `<div id="rsC">${cuerpo}</div>`;
  conectar();
  $('#btnCsv').onclick = () => descargarCSV('resumen_' + R.desde + '_' + R.hasta + (R.turno ? '_' + R.turno : ''), [{ h: 'Unidad', csv: f => f.unidad }].concat(cols), filas);
  // Se espera el logo: si no alcanza a cargar, la hoja saldría sin él
  $('#rsP').onclick = async () => { const i = armarImpresion(titulo, cuerpo, R); try { await Promise.race([i.decode(), new Promise(r => setTimeout(r, 3000))]); } catch (e) { /* se imprime sin logo */ } window.print(); };
}
function armarImpresion(titulo, cuerpo, R) {
  let z = $('#impresion'); if (!z) { z = document.createElement('div'); z.id = 'impresion'; document.body.appendChild(z); }
  const quien = R.desde === R.hasta ? R.responsables.map(p => `${proc(p.tipo, p.turno)}: ${esc(p.nombre)}${p.estado === 'INCOMPLETO' ? ' (incompleto)' : p.estado === 'EN_CURSO' ? ' (en curso)' : ''}`).join(' · ') : `${R.dias.length} ${R.dias.length === 1 ? 'día' : 'días'} con registros`;
  z.innerHTML = `<div class="cab"><img src="img/logo-impresion.png?v=0.20.7" alt="Club California"><div><h1>Control de inventario</h1><p><b>${esc(nomS(sucPanel()))}</b> · ${titulo}${R.prueba ? ' · <b>PRUEBA</b>' : ''}</p></div></div>${cuerpo}<p>${quien}</p><p>Impreso con datos del ${fecha(R.generado)}</p><div class="firma"><span>Revisado por</span><span>Fecha</span><span>Observaciones</span></div>`;
  return z.querySelector('img');
}
function vCaja(v) {
  const D = st.D, $$ = CC.pesos, suc = sucPanel(), dia = f => f.split('-').reverse().join('-');
  if (!D.ve_caja) { v.innerHTML = ''; return; }
  if (!suc) { v.innerHTML = barraSub(v, 'Efectivo', '', false) + '<p class="aviso warn">Elija una sucursal arriba.</p>'; return; }
  const C = st.caja;
  if (!C || C.suc !== suc) {
    const yo = st.caja = { suc };
    v.innerHTML = barraSub(v, 'Efectivo', '', false) + '<p class="mut">Leyendo conteos y ventas en efectivo…</p>';
    llamar('caja_ver', { sucursal_id: suc, desde: st.f.desde, hasta: st.f.hasta, al_momento: !!st.cajaAhora }).then(r => { yo.r = r; }, e => { yo.error = e.message; }).then(() => { if (st.caja === yo && st.tab === 'caja') vCaja($('#vista')); }).catch(e => aviso('No se pudo mostrar el efectivo: ' + e.message, 'bad', 8000));
    return;
  }
  if (C.error) { v.innerHTML = barraSub(v, 'Efectivo', '', false) + '<p class="aviso bad"></p>'; v.querySelector('p').textContent = C.error; return; }
  if (!C.r) { v.innerHTML = barraSub(v, 'Efectivo', '', false) + '<p class="mut">Leyendo conteos y ventas en efectivo…</p>'; return; }
  const R = C.r, releer = () => { st.caja = null; vCaja(v); };
  const actualizar = () => { if (st.D.caja_lectura) st.cajaAhora = true; releer(); };   // 0.20.6: solo lectura: Actualizar trae los datos hasta este momento
  const nom = c => ({ APERTURA: 'Apertura', CIERRE: 'Cierre' }[c.tipo] || 'Conteo') + (c.turno && c.turno !== 'UNICO' ? ' ' + c.turno : '');
  const dif = x => x === null ? '<span class="mut">—</span>' : x === 0 ? tag('Cuadra', 'ok', '✔') : tag((x > 0 ? 'Sobra ' : 'Falta ') + $$(Math.abs(x)), x > 0 ? 'warn' : 'bad', x > 0 ? '+' : '−');
  const val = x => x === null ? '<span class="mut">—</span>' : $$(x);
  // Resumen por día: desde el conteo anterior al día hasta su último conteo
  const dias = [...new Set(R.conteos.map(c => c.dia))].sort().reverse().map(d => {
    const cs = R.conteos.filter(c => c.dia === d), con = cs.filter(c => !c.primero), s = k => con.some(c => c[k] === null) || !con.length ? null : con.reduce((a, c) => a + c[k], 0);
    return { dia: d, habia: cs[0].primero ? cs[0].contado : cs[0].habia, entro: s('entro'), salio: s('salio'), contado: cs[cs.length - 1].contado, diferencia: s('diferencia') };
  });
  const cDia = [{ h: 'Día', v: x => `<b>${dia(x.dia)}</b>`, csv: x => x.dia }, { h: 'Había', num: 1, v: x => val(x.habia), csv: x => x.habia }, { h: 'Entró (CRM)', num: 1, v: x => val(x.entro), csv: x => x.entro },
    { h: 'Retiros', num: 1, v: x => val(x.salio), csv: x => x.salio }, { h: 'Contado final', num: 1, v: x => `<b>${$$(x.contado)}</b>`, csv: x => x.contado }, { h: 'Diferencia del día', v: x => dif(x.diferencia), csv: x => x.diferencia }];
  const conteos = R.conteos.slice().reverse(), retiros = R.retiros.slice().reverse();
  const TMc = turnosMerma(suc);   // 0.19.0: merma del turno junto al conteo de su cierre
  const cCon = [{ h: 'Fecha', v: c => fecha(c.fecha) }, { h: 'Conteo', v: c => `<b>${nom(c)}</b>${c.corregido ? ` <span class="mut">corregido: ${esc(c.corregido)}</span>` : ''}` }, { h: 'Contó', v: c => esc(nomT(c.trabajadora_id)) },
    { h: 'Había', num: 1, v: c => val(c.habia) }, { h: 'Entró (CRM)', num: 1, v: c => val(c.entro) + (c.pendiente ? `<br><span class="mut">+ ${$$(c.pendiente)} pendiente de pago</span>` : '') }, { h: 'Retiros', num: 1, v: c => val(c.salio) }, { h: 'Debería haber', num: 1, v: c => val(c.deberia) },
    { h: 'Contado', num: 1, v: c => `<b>${$$(c.contado)}</b><br><span class="mut">${$$(c.billetes)} billetes<br>${$$(c.monedas)} monedas</span>` }, { h: 'Diferencia', v: c => c.primero ? '<span class="mut">Primer conteo</span>' : dif(c.diferencia) },
    { h: 'Merma del turno', v: c => { if (c.tipo !== 'CIERRE') return ''; const t = TMc.find(y => y.fecha === c.dia && (y.per === 'DIA' || y.per === c.turno)); return t ? `${veredicto(t)}<br><span class="mut">${textoMerma(t)}</span>` : '<span class="mut">sin comparar</span>'; } }, { h: '', v: c => `<button class="sec sm" data-cor="${esc(c.id)}">Corregir</button>` }];
  const cRet = [{ h: 'Cuándo se sacó', v: m => fecha(m.fecha) }, { h: 'Monto', num: 1, v: m => `<b>${$$(m.monto)}</b>` }, { h: 'Quién lo sacó', v: m => esc(nomT(m.retirado_por)) }, { h: 'Nota', v: m => esc(m.observacion) }, { h: 'Anotado', v: m => `<span class="mut">${fecha(m.registrado)}</span>` }, { h: '', v: m => `<button class="sec sm" data-aret="${esc(m.id)}">Anular</button>` }];
  const A = R.ahora, LEC = !!D.caja_lectura;   // Daniel: en tiempo real y registra retiros, sin corregir ni anular
  if (LEC) { cCon.pop(); cRet.pop(); }
  v.innerHTML = barraSub(v, 'Efectivo', '<button class="sec sm" id="cjAct">Actualizar</button>' + '<button class="sm" id="cjRet">Registrar retiro</button>', true)
    + '<p class="mut" style="margin:0 0 10px">' + 'Debería haber = conteo anterior + ventas en efectivo <b>pagadas</b> en el CRM − retiros. Las ventas en efectivo que en el CRM siguen <b>pendiente de pago</b> no se suman: aparecen aparte, debajo de «Entró».</p>'
    + (R.aviso ? `<p class="aviso warn">No se pudieron leer las ventas del CRM: ${esc(R.aviso)}</p>` : '')
    + (A ? `<div class="cuenta" style="margin-bottom:12px"><div><span>Último conteo</span><b>${$$(A.habia)}</b></div><div><span>Entró después</span><b>${val(A.entro)}</b>${A.pendiente ? `<span class="mut">+ ${$$(A.pendiente)} pendiente de pago</span>` : ''}</div><div><span>Retiros después</span><b>${$$(A.salio)}</b></div><div><span>Debería haber ahora</span><b>${val(A.deberia)}</b></div></div>`
      : '<p class="aviso">Todavía no hay conteos. El primero aparecerá cuando alguien termine una apertura o un cierre y escriba el efectivo.</p>')
    + (R.sin_conteo.length ? `<p class="aviso warn">Terminados sin contar el efectivo: ${R.sin_conteo.map(x => `${nom(x)} del ${dia(x.dia)}`).join(', ')}.</p>` : '')
    + (dias.length ? '<h3 style="margin:4px 0 8px">Por día</h3>' + tabla(cDia, dias) + '<h3 style="margin:16px 0 8px">Cada conteo</h3>' + tabla(cCon, conteos)
      + '<p class="mut">Si en un conteo sobra y en el siguiente falta lo mismo, lo más probable es una venta registrada tarde en el CRM.</p>' : '')
    + '<h3 style="margin:16px 0 8px">Retiros</h3>' + (retiros.length ? tabla(cRet, retiros) : '<p class="mut">Sin retiros en estas fechas.</p>');
  $('#cjAct').onclick = actualizar; $('#btnCsv').onclick = () => descargarCSV('efectivo_' + suc, cDia, dias);
  const enviar = async (b, acc, datos, w, ok) => { b.disabled = true; try { await llamar(acc, datos); w.cerrar(); aviso(ok, 'ok'); actualizar(); } catch (e) { b.disabled = false; aviso(e.message, 'bad', 7000); } };
  // 0.20.7: solo lectura también registra retiros (sin anular ni corregir: esos botones no se muestran)
  $('#cjRet').onclick = () => {
    const id = crypto.randomUUID(), uc = R.ultimo_cierre;
    const w = CC.ventana('Registrar retiro', `<label>Monto que sacó<input id="rtM" inputmode="numeric" autocomplete="off" placeholder="$0"></label>
      <div style="display:grid;gap:8px"><b>¿Cuándo lo sacó?</b>
        ${uc ? `<label class="chk"><input type="radio" name="rtC" value="cierre">Después del último cierre (${fecha(uc)})</label>` : ''}
        <label class="chk"><input type="radio" name="rtC" value="ahora">Ahora</label><label class="chk"><input type="radio" name="rtC" value="otro">En otro momento</label>
        <input type="datetime-local" id="rtF" value="${hLocal(new Date().toISOString())}" hidden></div>
      <label>¿Quién lo sacó?<select id="rtQ"><option value="">Elija…</option>${D.trabajadoras.filter(t => t.activa).map(t => `<option value="${esc(t.id)}" ${t.id === st.user.id ? 'selected' : ''}>${esc(t.nombre)}</option>`).join('')}</select></label>
      <label>Nota (opcional)<input id="rtN" autocomplete="off"></label><button class="big" id="rtOk">Registrar retiro</button>`);
    const q = s => w.el.querySelector(s); CC.campoMonto(q('#rtM'));
    w.el.querySelectorAll('[name=rtC]').forEach(r => { r.onchange = () => { q('#rtF').hidden = r.value !== 'otro'; }; });
    q('#rtOk').onclick = async () => {
      const m = CC.montoDe(q('#rtM')), c = w.el.querySelector('[name=rtC]:checked'); if (!m) return aviso('Escriba el monto', 'bad'); if (!c) return aviso('Elija cuándo lo sacó', 'bad'); if (!q('#rtQ').value) return aviso('Elija quién lo sacó', 'bad');
      const f = c.value === 'cierre' ? new Date(new Date(uc).getTime() + 1000) : c.value === 'otro' ? new Date(q('#rtF').value) : null;
      if (f && isNaN(f)) return aviso('Elija la fecha y la hora', 'bad');
      enviar(q('#rtOk'), 'caja_retiro', { id, sucursal_id: suc, monto: m, retirado_por: q('#rtQ').value, fecha_hora: f ? f.toISOString() : '', observacion: q('#rtN').value }, w, 'Retiro registrado ✔');
    };
  };
  v.querySelectorAll('[data-aret]').forEach(b => { b.onclick = () => { const m = R.retiros.find(x => x.id === b.dataset.aret);
    const w = CC.ventana('Anular retiro', `<p style="margin:0">${$$(m.monto)} del ${fecha(m.fecha)}. No se borra: queda como anulado.</p><label>Motivo<input id="cjM"></label><button id="cjO">Anular</button>`);
    w.el.querySelector('#cjO').onclick = e => { const t = w.el.querySelector('#cjM').value.trim(); if (!t) return aviso('Indique el motivo', 'bad'); enviar(e.target, 'caja_anular', { id: m.id, motivo: t }, w, 'Retiro anulado ✔'); }; }; });
  v.querySelectorAll('[data-cor]').forEach(b => { b.onclick = () => { const c = R.conteos.find(x => x.id === b.dataset.cor);
    const w = CC.ventana('Corregir conteo', `<p style="margin:0">${nom(c)}, ${fecha(c.fecha)}: se contó ${$$(c.contado)}. El valor anterior queda guardado.</p><label>Billetes: total correcto<input id="cjV" inputmode="numeric" autocomplete="off" value="${c.billetes}"></label><label>Monedas: total correcto<input id="cjW" inputmode="numeric" autocomplete="off" value="${c.monedas}"></label><label>Motivo<input id="cjM"></label><button id="cjO">Guardar</button>`);
    CC.campoMonto(w.el.querySelector('#cjV')); CC.campoMonto(w.el.querySelector('#cjW'));
    w.el.querySelector('#cjO').onclick = e => { const n = CC.montoDe(w.el.querySelector('#cjV')), n2 = CC.montoDe(w.el.querySelector('#cjW')), t = w.el.querySelector('#cjM').value.trim(); if (n === null || n2 === null || !t) return aviso('Escriba billetes, monedas y el motivo', 'bad'); enviar(e.target, 'caja_corregir', { id: c.id, billetes: n, monedas: n2, motivo: t }, w, 'Conteo corregido ✔'); }; }; });
}
function vTaras(v) {
  const rows = st.D.taras.filter(h => (!st.f.rec || h.recipiente_id === st.f.rec) && (!st.f.trab || h.trabajadora_id === st.f.trab) && (!st.f.suc || rec(h.recipiente_id).sucursal_id === st.f.suc))
    .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
  const venc = st.D.recipientes.filter(r => r.activo && !CC.esU(r) && (!st.f.suc || r.sucursal_id === st.f.suc) && CC.diasDesde(r.fecha_verif_tara) > 30);
  const cols = [
    { h: 'Fecha', v: h => fecha(h.fecha), k: 'fecha' }, { h: 'Recipiente', v: h => `<b>${esc(rec(h.recipiente_id).producto)}</b> <span class="mut">${esc(h.recipiente_id)}</span>`, k: 'recipiente_id' },
    { h: 'Tipo', v: h => tag(h.tipo, h.tipo === 'CAMBIO' ? 'warn' : h.tipo === 'VERIFICACION' ? 'ok' : ''), k: 'tipo' },
    { h: 'Anterior g', num: 1, v: h => g(h.tara_anterior_g), csv: h => h.tara_anterior_g === '' ? '' : Number(h.tara_anterior_g) },
    { h: 'Nueva g', num: 1, v: h => g(h.tara_nueva_g), csv: h => Number(h.tara_nueva_g) },
    { h: 'Método', v: h => h.metodo === 'MANUAL' ? tag('MANUAL', 'warn') : 'Bluetooth', k: 'metodo' },
    { h: 'Responsable', v: h => esc(nomT(h.trabajadora_id)), csv: h => nomT(h.trabajadora_id) }, { h: 'Detalle', v: h => esc(h.motivo), k: 'motivo' }];
  v.innerHTML = barraSub(v, 'Historial de taras', '<a class="btn sec sm" href="recipientes.html" style="min-height:38px">Gestionar recipientes</a>', true)
    + (venc.length ? `<p class="aviso warn">${venc.length} recipiente(s) con tara sin verificar hace más de 30 días: ${venc.map(r => esc(r.id)).join(', ')}</p>` : '<p class="aviso ok">Todas las taras verificadas en los últimos 30 días ✔</p>')
    + tabla(cols, rows);
  $('#btnCsv').onclick = () => descargarCSV('historial_taras', cols, rows);
}

/* ---------- 7. Turnos (calendario) ---------- */
function vTurnos(v) {
  const D = st.D, dias = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
  const val = (s, d) => (D.turnos.find(t => t.sucursal_id === s && Number(t.dia_semana) === d) || {}).turnos || 'AM+PM';
  const op = (cur, k, t) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${t}</option>`;
  v.innerHTML = barraSub(v, 'Turnos por día', '', false) + `<p class="mut" style="margin-top:0">Define qué procedimientos se esperan cada día. Los cambios valen desde hoy y no alteran el historial.</p>`
    + tabla([{ h: 'Día', v: d => dias[d - 1] }].concat(D.sucursales.filter(s => s.activa).map(s => ({ h: s.nombre, v: d =>
      `<select data-s="${esc(s.id)}" data-d="${d}">${op(val(s.id, d), 'AM+PM', 'Dos turnos (4 procedimientos)')}${op(val(s.id, d), 'UNICO', 'Un turno (apertura y cierre)')}${op(val(s.id, d), 'NINGUNO', 'Cerrado / sin procedimientos')}</select>` }))), [1, 2, 3, 4, 5, 6, 7]);
  v.querySelectorAll('select[data-s]').forEach(sel => sel.onchange = async () => {
    try { const r = await llamar('turnos_guardar', { sucursal_id: sel.dataset.s, dia_semana: Number(sel.dataset.d), turnos: sel.value }); D.turnos = r.turnos; aviso('Turnos guardados ✔', 'ok'); }
    catch (e) { aviso(e.message, 'bad'); }
  });
}

/* ================= 0.19.0: Hoy, Turnos (merma), Personal, bajo stock ================= */
const pesosP = n => CC.pesos(Math.round(n));
const cfgMerma = () => { const c = st.D.config || {}; return { pct: Number(c.merma_turno_pct ?? 1), mg: Number(c.merma_margen_g ?? 0.2) }; };
const PER_TXT = { DIA: 'Día (un turno)', AM: 'Turno AM', PM: 'Turno PM' };
const diaTxt = f => new Date(f + 'T12:00:00').toLocaleDateString('es-CL', { weekday: 'short', day: '2-digit', month: '2-digit' });
/** Personas de un procedimiento: quien lo inició y quienes registraron en él. */
const gente = p => p ? [p.trabajadora_id].concat(otros(p)) : [];
/** Procedimientos (terminados o en curso) de un turno; per = AM, PM o DIA (todos los del día). */
const procsTurno = (fecha, suc, per) => st.D.procedimientos.filter(p => p.fecha_operacional === fecha && p.sucursal_id === suc && (per === 'DIA' || p.turno === per))
  .sort((a, b) => String(a.inicio).localeCompare(String(b.inicio)));

/**
 * Merma por turno, a partir del contraste con el CRM (hoja Contraste).
 * Por cepa: lo que falta (salió − vendido − salidas del CRM) solo cuenta si pasa el margen de la balanza (0,2 g); en unidades, cualquier unidad.
 * Por turno: la suma de lo que falta en gramos se compara con el 1 % de lo vendido en gramos en ese turno.
 */
function turnosMerma(suc) {
  const { pct, mg } = cfgMerma(), C = (st.D.contraste || []).filter(c => !suc || c.sucursal_id === suc);
  const conTurnos = new Set(C.filter(c => c.periodo === 'AM' || c.periodo === 'PM').map(c => c.fecha + '|' + c.sucursal_id));
  const T = {};
  C.filter(c => conTurnos.has(c.fecha + '|' + c.sucursal_id) ? c.periodo === 'AM' || c.periodo === 'PM' : (c.periodo || 'DIA') === 'DIA').forEach(c => {
    const per = c.periodo === 'AM' || c.periodo === 'PM' ? c.periodo : 'DIA', k = [c.fecha, c.sucursal_id, per].join('|');
    const t = T[k] = T[k] || { k, fecha: c.fecha, suc: c.sucursal_id, per, vend: 0, falta: 0, sobra: 0, uVend: 0, uFalta: 0, valor: 0, malas: [], sobran: [], incompletos: 0, sinNombre: 0, calculado: c.calculado };
    if (c.estado === 'OK' || c.estado === 'REVISAR') {
      const u = c.unidad === 'u', d = Number(c.diferencia) || 0, v = Number(c.vendido_crm) || 0;
      if (u) { t.uVend += v; if (d > 0) { t.uFalta += d; t.malas.push(c); } else if (d < 0) t.sobran.push(c); }
      else { t.vend += v; if (d > mg) { t.falta += d; t.malas.push(c); } else if (d < -mg) { t.sobra -= d; t.sobran.push(c); } }
      if (d > 0 && (u || d > mg)) t.valor += Math.max(0, Number(c.valor_merma) || 0);
    } else if (c.estado === 'SIN_PRODUCTO') t.sinNombre++;
    else t.incompletos++;
  });
  return Object.values(T).map(t => {
    t.falta = Math.round(t.falta * 100) / 100; t.sobra = Math.round(t.sobra * 100) / 100;
    t.lim = Math.round(t.vend * pct) / 100; t.pct = t.vend ? Math.round(1000 * t.falta / t.vend) / 10 : null;
    t.mal = t.falta > t.lim || t.uFalta > 0;
    const ps = procsTurno(t.fecha, t.suc, t.per);
    t.apertura = ps.find(p => p.tipo === 'APERTURA') || null; t.cierre = ps.filter(p => p.tipo === 'CIERRE').pop() || null;
    t.personas = [...new Set(ps.flatMap(gente))];
    t.malas.sort((a, b) => (Number(b.diferencia) || 0) - (Number(a.diferencia) || 0));
    return t;
  }).sort((a, b) => b.fecha.localeCompare(a.fecha) || (b.per === 'PM') - (a.per === 'PM'));
}
const veredicto = t => t.mal ? tag('Sobre lo aceptado', 'bad', '!') : t.vend || t.uVend ? tag('Dentro de lo aceptado', 'ok', '✔') : tag('Sin ventas', '');
const textoMerma = t => `${g(t.falta)} g${t.pct === null ? '' : ` · ${g(t.pct, 1)} %`}${t.uFalta ? ` · ${t.uFalta} u` : ''}`;

/** Efectivo (solo quien lo ve): se lee una vez por sucursal y se vuelve a pintar la pestaña al llegar. */
function cajaDe(suc) {
  if (!st.D.ve_caja || !suc) return null;
  const C = st.caja; if (C && C.suc === suc) return C.r || null;
  const yo = st.caja = { suc };
  llamar('caja_ver', { sucursal_id: suc, desde: st.f.desde, hasta: st.f.hasta, al_momento: !!st.cajaAhora }).then(r => { yo.r = r; }, e => { yo.error = e.message; })
    .then(() => { if (st.caja === yo && ['hoy', 'tur', 'per', 'caja'].includes(st.tab)) pintar(); });
  return null;
}
/** Diferencia de efectivo del conteo de cierre de ese turno. */
const cajaTurno = (R, t) => { if (!R) return undefined; const c = R.conteos.filter(x => x.dia === t.fecha && x.tipo === 'CIERRE' && (t.per === 'DIA' || x.turno === t.per)).pop(); return c ? c : null; };
const difCaja = c => c === undefined ? '<span class="mut">…</span>' : c === null ? '<span class="mut">sin conteo</span>' : c.diferencia === null ? '<span class="mut">—</span>'
  : c.diferencia === 0 ? tag('Cuadra', 'ok', '✔') : tag((c.diferencia > 0 ? 'Sobra ' : 'Falta ') + CC.pesos(Math.abs(c.diferencia)), c.diferencia > 0 ? 'warn' : 'bad', c.diferencia > 0 ? '+' : '−');

/** Bajo stock: mínimo del CRM. Se lee al abrir Hoy y con «Actualizar». */
function stockAhora(suc, forzar) {
  const A = st.ahora; if (!forzar && A && A.suc === suc && (A.cargando || Date.now() - A.t < 120000)) return A;
  const yo = st.ahora = { suc, t: Date.now(), cargando: true };
  llamar('stock_ahora', { sucursal_id: suc }).then(r => { yo.r = r; }, e => { yo.error = e.message; }).then(() => { yo.cargando = false; if (st.ahora === yo && st.tab === 'inv') pintar(); });
  return yo;
}
function bajoStock(suc, forzar) {
  if (!suc) return null;
  const B = st.bajo; if (!forzar && B && B.suc === suc) return B;
  const yo = st.bajo = { suc };
  llamar('bajo_stock', { sucursal_id: suc }).then(r => { yo.r = r; }, e => { yo.error = e.message; }).then(() => { if (st.bajo === yo && st.tab === 'hoy') pintar(); });
  return yo;
}

/* ---------- Gestión de cada turno (0.19.1): un resultado general con sus motivos ---------- */
const GEST = { BIEN: ['ok', '✔', 'Bien'], OBS: ['warn', '!', 'Con observaciones'], MAL: ['bad', '✗', 'Mal'], PEND: ['info', '…', 'En curso'] };
const CAJA_TOL = 500;   // diferencia de efectivo que se considera vuelto o monedas mal contadas
const tagGest = e => { const [c, i, t] = GEST[e]; return tag(t, c, i); };
/** Turnos de la sucursal (comparados con el CRM o no) con su resultado de gestión y sus motivos. */
function turnosGestion(suc) {
  const D = st.D, hoy = D.hoy, R = cajaDe(suc), mapa = {};
  turnosMerma(suc).forEach(t => { mapa[t.k] = t; });
  D.procedimientos.filter(p => !suc || p.sucursal_id === suc).forEach(p => {
    const per = p.turno === 'AM' || p.turno === 'PM' ? p.turno : 'DIA', k = [p.fecha_operacional, p.sucursal_id, per].join('|');
    if (mapa[k] || (per !== 'DIA' && mapa[[p.fecha_operacional, p.sucursal_id, 'DIA'].join('|')])) return;
    const ps = procsTurno(p.fecha_operacional, p.sucursal_id, per);
    mapa[k] = { k, fecha: p.fecha_operacional, suc: p.sucursal_id, per, sinComparar: true, vend: 0, falta: 0, sobra: 0, uVend: 0, uFalta: 0, valor: 0, lim: 0, pct: null, malas: [], sobran: [], incompletos: 0, sinNombre: 0, mal: false,
      apertura: ps.find(x => x.tipo === 'APERTURA') || null, cierre: ps.filter(x => x.tipo === 'CIERRE').pop() || null, personas: [...new Set(ps.flatMap(gente))] };
  });
  // 0.20.0: cada motivo va a un área: P = pesaje (gramos), C = conteo (unidades), A = ambos (el procedimiento), E = efectivo (aparte)
  const lista = (xs, f) => `${xs.length}: ${xs.slice(0, 4).map(f).join(', ')}${xs.length > 4 ? '…' : ''}`;
  return Object.values(mapa).map(t => {
    const ps = procsTurno(t.fecha, t.suc, t.per), ids = new Set(ps.map(p => p.id)), M = [];
    const pes = D.pesajes.filter(p => p.vigente && ids.has(p.procedimiento_id)), esUr = p => CC.esU(rec(p.recipiente_id));
    const malG = t.malas.filter(c => c.unidad !== 'u'), malU = t.malas.filter(c => c.unidad === 'u');
    if (t.falta > t.lim) M.push(['MAL', 'Merma en pesaje', `${g(t.falta)} g${t.pct === null ? '' : ' · ' + g(t.pct, 1) + ' %'} (aceptado ${g(t.lim)} g)` + (malG.length ? ': ' + malG.slice(0, 4).map(c => c.producto).join(', ') : ''), 'P']);
    if (t.uFalta > 0) M.push(['MAL', 'Faltan unidades', `${t.uFalta} u` + (malU.length ? ': ' + malU.slice(0, 4).map(c => c.producto + ' ' + c.diferencia).join(', ') : ''), 'C']);
    ps.filter(p => p.estado === 'EN_CURSO' && p.fecha_operacional < hoy).forEach(p => M.push(['MAL', 'Sin terminar', proc(p.tipo, p.turno), 'A']));
    if (!t.apertura && t.fecha < hoy) M.push(['MAL', 'Sin apertura', 'No se registró la apertura', 'A']);
    if (!t.cierre && t.fecha < hoy) M.push(['MAL', 'Sin cierre', 'No se registró el cierre', 'A']);
    ps.filter(p => p.estado === 'INCOMPLETO').forEach(p => M.push(['OBS', 'Incompleto', `${proc(p.tipo, p.turno)}: ${p.pesados} de ${p.total_recipientes}`, 'A']));
    const al = pes.filter(p => p.alerta), alG = al.filter(p => !esUr(p)), alU = al.filter(esUr);
    if (alG.length) M.push(['OBS', 'Alertas de pesaje', lista(alG, p => rec(p.recipiente_id).producto), 'P']);
    if (alU.length) M.push(['OBS', 'Alertas de conteo', lista(alU, p => rec(p.recipiente_id).producto), 'C']);
    const man = pes.filter(p => p.metodo === 'MANUAL'); if (man.length) M.push(['OBS', 'Escritos a mano', lista(man, p => rec(p.recipiente_id).producto), 'P']);
    const sm = pes.filter(p => p.metodo === 'SIN_MOVIMIENTO' && !esUr(p)); if (sm.length > 5) M.push(['OBS', 'Sin pesar (sin movimiento)', lista(sm, p => rec(p.recipiente_id).producto), 'P']);
    const cmp = (D.comparaciones || []).filter(c => ids.has(c.procedimiento_id) && c.stock_estado === 'REVISAR'), cG = cmp.filter(c => c.unidad !== 'u'), cU = cmp.filter(c => c.unidad === 'u');
    if (cG.length) M.push(['OBS', 'Pesaje distinto al CRM', lista(cG, c => c.producto || c.nombre_crm), 'P']);
    if (cU.length) M.push(['OBS', 'Conteo distinto al CRM', lista(cU, c => c.producto || c.nombre_crm), 'C']);
    t.efectivo = null;
    if (R) {
      const c = cajaTurno(R, t);
      if (c === null) { if (t.cierre && t.cierre.estado !== 'EN_CURSO') { M.push(['OBS', 'Sin contar efectivo', 'El cierre no registró el conteo', 'E']); t.efectivo = 'OBS'; } }
      else if (c && c.diferencia !== null) {
        const d = c.diferencia;
        if (d === 0) t.efectivo = 'BIEN';
        else { const n = Math.abs(d) <= CAJA_TOL ? 'OBS' : d < 0 ? 'MAL' : 'OBS'; t.efectivo = n; M.push([n, 'Efectivo', (d < 0 ? 'Faltan ' : 'Sobran ') + CC.pesos(Math.abs(d)), 'E']); }
      }
    }
    const terminado = t.cierre && t.cierre.estado !== 'EN_CURSO';
    const nota = areas => { const m = M.filter(x => areas.includes(x[3])); return m.some(x => x[0] === 'MAL') ? 'MAL' : m.length ? 'OBS' : terminado || t.fecha < hoy ? 'BIEN' : 'PEND'; };
    t.motivos = M; t.notaP = nota(['P', 'A']); t.notaC = nota(['C', 'A']);
    t.gestion = [t.notaP, t.notaC].includes('MAL') ? 'MAL' : [t.notaP, t.notaC].includes('OBS') ? 'OBS' : [t.notaP, t.notaC].includes('PEND') ? 'PEND' : 'BIEN';
    return t;
  }).sort((a, b) => b.fecha.localeCompare(a.fecha) || (b.per === 'PM') - (a.per === 'PM'));
}
const listaMotivos = t => t.motivos.length ? `<div style="font-size:13px;margin-top:4px">${t.motivos.map(([n, k, d]) => `<div><b class="${n === 'MAL' ? 'neg' : ''}">${esc(k)}:</b> <span class="mut">${esc(d)}</span></div>`).join('')}</div>` : '';
/** Evaluación de una trabajadora: sus turnos (apertura o cierre) por resultado. */
/** 0.20.0: notas por área. Pesaje (gramos), conteo (unidades), global (la peor de las dos) y efectivo aparte. */
const AREAS = [['notaP', 'Pesaje'], ['notaC', 'Conteo'], ['gestion', 'Global']];
const notasTurno = t => `<div class="row" style="gap:4px">${AREAS.map(([k, txt]) => { const [c, i] = GEST[t[k]]; return `<span class="st ${c}" title="${esc(txt + ': ' + GEST[t[k]][2])}"><i>${i}</i>${txt}</span>`; }).join('')}${t.efectivo ? (() => { const [c, i] = GEST[t.efectivo]; return `<span class="st ${c}" title="Efectivo: ${esc(GEST[t.efectivo][2])}"><i>${i}</i>Efectivo</span>`; })() : ''}</div>`;
const evaluar = (TG, id) => { const ts = TG.filter(t => t.gestion !== 'PEND' && t.personas.includes(id)); const n = (k, a = 'gestion') => ts.filter(t => t[a] === k).length;
  const pc = a => { const x = ts.filter(t => t[a] && t[a] !== 'PEND'); return { n: x.length, bien: x.filter(t => t[a] === 'BIEN').length, obs: x.filter(t => t[a] === 'OBS').length, mal: x.filter(t => t[a] === 'MAL').length, pct: x.length ? Math.round(100 * x.filter(t => t[a] === 'BIEN').length / x.length) : null }; };
  return { ts, total: ts.length, bien: n('BIEN'), obs: n('OBS'), mal: n('MAL'), pct: ts.length ? Math.round(100 * n('BIEN') / ts.length) : null, P: pc('notaP'), C: pc('notaC'), E: pc('efectivo') }; };

/* ---------- Alertas: lista para seleccionar, filtrar y marcar como revisada ---------- */
const K_REV = 'cc_alertas_revisadas';
const revisadas = () => { try { return new Set(JSON.parse(localStorage.getItem(K_REV)) || []); } catch (e) { return new Set(); } };
const marcarRev = (id, si) => { const s = revisadas(); si ? s.add(id) : s.delete(id); localStorage.setItem(K_REV, JSON.stringify([...s].slice(-2000))); };
function listaAlertas(suc, x, TG, B) {
  const D = st.D, hoy = D.hoy, L = [];
  TG.filter(t => t.motivos.length).forEach(t => t.motivos.forEach(([n, k, d]) => L.push({ id: 'T|' + t.k + '|' + k, fecha: t.fecha, grupo: k === 'Merma en pesaje' || k === 'Faltan unidades' ? 'Merma' : k === 'Efectivo' || k === 'Sin contar efectivo' ? 'Efectivo' : 'Turnos',
    cls: n === 'MAL' ? 'bad' : 'warn', titulo: `${k} · ${diaTxt(t.fecha)} ${PER_TXT[t.per]}`, det: d, quien: t.personas, turno: t })));
  x.esperado.filter(e => e.sucursal_id === suc && e.estado === 'NO_REALIZADO').forEach(e => L.push({ id: 'N|' + e.fecha + '|' + e.tipo + e.turno, fecha: e.fecha, grupo: 'Turnos', cls: 'bad', titulo: `No realizado · ${proc(e.tipo, e.turno)} ${diaTxt(e.fecha)}`, det: 'No se registró este procedimiento', quien: [] }));
  if (B && B.r && B.r.disponible) B.r.filas.filter(f => f.bajo_crm || f.bajo_inv).forEach(f => L.push({ id: 'S|' + f.producto + '|' + hoy, fecha: hoy, grupo: 'Bajo stock', cls: f.bajo_crm && f.bajo_inv ? 'bad' : 'warn',
    titulo: `Bajo stock · ${f.producto}`, det: `Mínimo ${cant(f.minimo, f.unidad === 'u')} · CRM ${cant(f.stock_crm, f.unidad === 'u')} · inventario ${f.inventario === null ? 'sin registro' : cant(f.inventario, f.unidad === 'u')}`, quien: [] }));
  const nMov = (st.mov && st.mov.lista || []).length;
  if (nMov) L.push({ id: 'M|' + hoy + '|' + nMov, fecha: hoy, grupo: 'Movimientos', cls: 'warn', titulo: `${nMov} entradas o salidas del CRM por aprobar`, det: 'Se aprueban en Movimientos', quien: [], ir: 'rep' });
  // 0.21.0: estado del sistema (solo administración lo recibe)
  const S = D.sistema;
  if (S) {
    const r = S.respaldo, viejo = r && Date.now() - new Date(r.fecha) > 36 * 36e5;
    if (r && viejo) L.push({ id: 'R|' + r.fecha, fecha: hoy, grupo: 'Sistema', cls: 'warn', titulo: 'El respaldo diario no se hizo', det: `Último respaldo: ${fecha(r.fecha)}. Avise a soporte.`, quien: [] });
    (S.bloqueados || []).forEach(b => L.push({ id: 'B|' + b.id + '|' + b.hasta, fecha: hoy, grupo: 'Sistema', cls: 'bad', titulo: `${nomT(b.id)}: bloqueada por PIN incorrecto`, det: `Hasta ${fecha(b.hasta)}. Si fue ella, puede desbloquearla.`, quien: [], desbloquear: b.id }));
    (S.bloqueos || []).filter(b => !(S.bloqueados || []).some(x => x.id === b.usuario)).forEach(b => L.push({ id: 'P|' + b.usuario + '|' + b.fecha, fecha: b.fecha.slice(0, 10), grupo: 'Sistema', cls: 'warn', titulo: `${nomT(b.usuario)}: muchos intentos de PIN`, det: `${b.detalle} · ${fecha(b.fecha)}`, quien: [] }));
  }
  return L.sort((a, b) => b.fecha.localeCompare(a.fecha) || (a.cls === 'bad' ? -1 : 1) - (b.cls === 'bad' ? -1 : 1));
}
function abrirAlerta(a, alCambiar) {
  const t = a.turno, rev = revisadas().has(a.id);
  const w = CC.ventana(a.titulo, `<p style="margin:0">${tag(a.grupo, a.cls)} ${esc(a.det)}</p>
    ${t ? `<div><b>Resultado del turno:</b> ${notasTurno(t)}${listaMotivos(t)}</div>
      <p class="mut" style="margin:0">Apertura: ${t.apertura ? esc(gente(t.apertura).map(nomT).join(', ')) + ' · ' + hora(t.apertura.fin || t.apertura.inicio) : '—'} · Cierre: ${t.cierre ? esc(gente(t.cierre).map(nomT).join(', ')) + ' · ' + hora(t.cierre.fin || t.cierre.inicio) : '—'}${t.sinComparar ? ' · merma aún sin comparar con el CRM' : ` · vendido ${g(t.vend)} g`}</p>` : ''}
    <div class="row" style="gap:8px">${t ? '<button id="alVer">Ver e imprimir el turno</button>' : ''}${a.ir ? '<button id="alIr">Ir</button>' : ''}${a.desbloquear ? '<button id="alDes">Desbloquear</button>' : ''}<button class="sec" id="alRev">${rev ? 'Volver a pendiente' : 'Marcar como revisada'}</button></div>`);
  const q = s => w.el.querySelector(s);
  if (q('#alVer')) q('#alVer').onclick = () => { w.cerrar(); st.res = { per: 'otro', turno: t.per === 'DIA' ? '' : t.per, mov: false, desde: t.fecha, hasta: t.fecha }; irA('res'); };
  if (q('#alIr')) q('#alIr').onclick = () => { w.cerrar(); irA(a.ir); };
  if (q('#alDes')) q('#alDes').onclick = async () => { try { await llamar('pin_desbloquear', { id: a.desbloquear }); w.cerrar(); aviso('Desbloqueada ✔', 'ok'); marcarRev(a.id, true); alCambiar(); } catch (e) { aviso(e.message, 'bad', 7000); } };
  q('#alRev').onclick = () => { marcarRev(a.id, !rev); w.cerrar(); alCambiar(); };
}
function htmlAlertas(L, max) {
  const R = revisadas(), grupos = [...new Set(L.map(a => a.grupo))], sel = st.opc.alGrupo || '', verRev = !!st.opc.alRev;
  const todas = L.filter(a => (!sel || a.grupo === sel) && (verRev || !R.has(a.id))), vis = max && !st.opc.alTodas ? todas.slice(0, max) : todas;
  const nPend = g0 => L.filter(a => (!g0 || a.grupo === g0) && !R.has(a.id)).length;
  return `<div class="row" style="gap:6px;margin-bottom:8px">${[''].concat(grupos).map(k => `<button class="sm ${k === sel ? '' : 'sec'}" data-alg="${esc(k)}">${esc(k || 'Todas')} <span class="mut">${nPend(k)}</span></button>`).join('')}
      ${chk('alRevC', 'Mostrar revisadas', verRev)}</div>
    ${vis.length ? `<div style="display:grid;gap:6px">${vis.map((a, i) => `<button class="alerta ${a.cls} ${R.has(a.id) ? 'rev' : ''}" data-al="${i}"><span><b>${esc(a.titulo)}</b><br><span class="mut">${esc(a.det)}${a.quien.length ? ' · ' + esc(a.quien.map(nomT).join(', ')) : ''}</span></span><span class="mut">${R.has(a.id) ? '✔ revisada' : 'Ver ›'}</span></button>`).join('')}</div>${vis.length < todas.length ? `<button class="sec sm" id="alTodas" style="margin-top:8px">Ver todas (${todas.length})</button>` : ''}`
      : `<p class="aviso ok" style="margin:0">${!L.length ? 'Sin alertas ✔' : sel ? `Nada pendiente en ${esc(sel)} ✔` : 'Todas las alertas están revisadas ✔'}</p>`}${max && st.opc.alTodas && todas.length > max ? '<button class="sec sm" id="alMenos" style="margin-top:8px">Mostrar menos</button>' : ''}`;
}
function conectarAlertas(v, L) {
  const R = revisadas(), sel = st.opc.alGrupo || '', vis = L.filter(a => (!sel || a.grupo === sel) && (st.opc.alRev || !R.has(a.id)));
  v.querySelectorAll('[data-alg]').forEach(b => { b.onclick = () => { st.opc.alGrupo = b.dataset.alg; st.opc.alTodas = false; pintar(); }; });
  if ($('#alMenos')) $('#alMenos').onclick = () => { st.opc.alTodas = false; pintar(); };
  if ($('#alRevC')) $('#alRevC').onchange = e => { st.opc.alRev = e.target.checked; pintar(); };
  if ($('#alTodas')) $('#alTodas').onclick = () => { st.opc.alTodas = true; pintar(); };
  v.querySelectorAll('[data-al]').forEach(b => { b.onclick = () => abrirAlerta(vis[+b.dataset.al], pintar); });
}

/* ---------- Hoy (0.22.0: portada con 4 tarjetas y «Para revisar ahora») ---------- */
/** titulo, valor e icono son texto (se escapan aquí); sub ya viene escapado por quien llama. */
function tarjeta(id, cls, icono, titulo, valor, sub) {
  return `<button class="tj ${esc(cls)}" data-tj="${esc(id)}" aria-label="${esc(titulo)}: ${esc(valor)}. Ver el detalle"><span class="tj-t"><span aria-hidden="true">${esc(icono)}</span> ${esc(titulo)}</span><b>${esc(valor)}</b><small>${sub}</small></button>`;
}
function vHoy(v, x) {
  const D = st.D, suc = sucPanel(), hoy = D.hoy;
  if (!suc) { v.innerHTML = barraSub(v, 'Hoy', '', false) + '<p class="aviso warn">Elija una sucursal arriba.</p>'; return; }
  const R = cajaDe(suc), B = bajoStock(suc), TG = turnosGestion(suc), L = listaAlertas(suc, x, TG, B), Rv = revisadas();
  const pasos = x.esperado.filter(e => e.fecha === hoy && e.sucursal_id === suc);
  const chipsHoy = pasos.map(e => { const [c, i, t] = EST[e.estado] || ['', '', e.estado], p = e.p;
    return `<span class="st ${c}"><i>${i}</i><b>${esc(proc(e.tipo, e.turno))}</b>${p ? ' · ' + esc(gente(p).map(nomT).join(', ')) + ' · ' + hora(p.fin || p.inicio) + ` · ${p.pesados}/${p.total_recipientes}` + (Number(p.alertas) ? ` · ${p.alertas} alertas` : '') : ' · ' + t}</span>`; }).join(' ');
  const compHoy = (D.comparaciones || []).filter(c => c.sucursal_id === suc && c.fecha === hoy && (c.stock_estado === 'OK' || c.stock_estado === 'REVISAR'));
  const compMal = compHoy.filter(c => c.stock_estado === 'REVISAR');
  const ult = TG.slice(0, 4);
  // Tarjeta 1: turno de hoy
  const nEst = k => pasos.filter(e => e.estado === k).length;
  const enCurso = pasos.find(e => e.estado === 'EN_CURSO'), hechos = nEst('COMPLETO') + nEst('INCOMPLETO');
  const t1 = !pasos.length ? ['', 'Sin turnos', 'hoy no hay procedimientos programados']
    : nEst('NO_REALIZADO') ? ['bad', 'Falta', `${nEst('NO_REALIZADO')} sin realizar · ${hechos} de ${pasos.length} hechos`]
    : enCurso ? ['info', 'En curso', `${esc(proc(enCurso.tipo, enCurso.turno))}${enCurso.p ? ' · ' + esc(gente(enCurso.p).map(nomT).join(', ')) : ''}`]
    : hechos === pasos.length ? [nEst('INCOMPLETO') ? 'warn' : 'ok', 'Al día', `${hechos} de ${pasos.length} hechos${nEst('INCOMPLETO') ? ' · ' + nEst('INCOMPLETO') + ' incompleto' : ''}`]
    : ['', 'Pendiente', `${hechos} de ${pasos.length} hechos · falta ${esc(pasos.filter(e => !['COMPLETO', 'INCOMPLETO'].includes(e.estado)).map(e => proc(e.tipo, e.turno)).join(', '))}`];
  // Tarjeta 2: alertas pendientes
  const pend = L.filter(a => !Rv.has(a.id)), grupos = [...new Set(pend.map(a => a.grupo))];
  const t2 = [pend.some(a => a.cls === 'bad') ? 'bad' : pend.length ? 'warn' : 'ok', pend.length ? String(pend.length) : 'Ninguna', pend.length ? esc(grupos.map(gq => pend.filter(a => a.grupo === gq).length + ' ' + gq.toLowerCase()).join(' · ')) : 'todo revisado'];
  // Tarjeta 3: bajo stock
  const fsB = B && B.r && B.r.disponible ? B.r.filas.filter(f => f.bajo_crm || f.bajo_inv) : null;
  const t3 = B && B.error ? ['warn', '—', esc(B.error)] : B && B.r && !B.r.disponible ? ['warn', '—', 'sin conexión con el CRM'] : !fsB ? ['', '…', 'leyendo el CRM'] :
    [fsB.some(f => f.bajo_crm && f.bajo_inv) ? 'bad' : fsB.length ? 'warn' : 'ok', fsB.length ? fsB.length + (fsB.length === 1 ? ' producto' : ' productos') : 'Todo bien', fsB.length ? 'bajo su mínimo del CRM' : 'nada bajo el mínimo'];
  // Tarjeta 4: efectivo (solo quien puede verlo)
  const A = R && R.ahora;
  const t4 = D.ve_caja ? ['', A ? (A.deberia === null ? CC.pesos(A.habia) : CC.pesos(A.deberia)) : R ? '—' : '…', A ? (A.deberia === null ? 'último conteo' : 'debería haber ahora') + '' : R ? 'sin conteos' : 'leyendo…'] : null;
  // Detalle del bajo stock
  let bajo = '<p class="mut">Leyendo el stock y los mínimos del CRM…</p>';
  if (B && B.error) bajo = `<p class="aviso bad">${esc(B.error)}</p>`;
  else if (B && B.r && !B.r.disponible) bajo = '<p class="aviso warn">Sin conexión con el CRM.</p>';
  else if (B && B.r) {
    const fs = fsB.slice().sort((a, b) => a.stock_crm / a.minimo - b.stock_crm / b.minimo), u = f => f.unidad === 'u';
    bajo = (fs.length ? tabla([{ h: 'Producto', v: f => `<b>${esc(f.producto)}</b>` }, { h: 'Mínimo (CRM)', num: 1, v: f => cant(f.minimo, u(f)) },
      { h: 'Stock CRM', num: 1, v: f => f.bajo_crm ? `<b class="neg">${cant(f.stock_crm, u(f))}</b>` : cant(f.stock_crm, u(f)) },
      { h: 'Inventario', num: 1, v: f => f.inventario === null ? '<span class="mut">sin registro</span>' : (f.bajo_inv ? `<b class="neg">${cant(f.inventario, u(f))}</b>` : cant(f.inventario, u(f))) + (f.pesado ? `<br><span class="mut">${fecha(f.pesado)}</span>` : '') },
      { h: '', v: f => f.bajo_crm && f.bajo_inv ? tag('Bajo el mínimo', 'bad', '!') : f.bajo_crm ? tag('Bajo según el CRM', 'warn', '!') : tag('Bajo según el inventario', 'warn', '!') }], fs)
      : '<p class="aviso ok" style="margin:0">Ninguna cepa del inventario está bajo su mínimo ✔</p>')
      + (B.r.fuera.length ? `<p class="mut">Con mínimo en el CRM y sin recipiente en el inventario: ${B.r.fuera.map(f => `${esc(f.nombre_crm)} (${g(f.stock_crm)} de ${g(f.minimo)} g)`).join(', ')}.</p>` : '')
      + `<p class="mut" style="font-size:13px">Mínimo = el de cada producto en el CRM. Inventario = último pesaje o conteo, más las entradas y salidas aprobadas después. Leído ${fecha(B.r.leido)}.</p>`;
  }
  const Sx = D.sistema;
  v.innerHTML = barraSub(v, 'Hoy · ' + esc(nomS(suc)), '<button class="sec sm" id="hoyAct">Actualizar</button>', false) + `
    <div class="tjs">
      ${tarjeta('pasos', t1[0], '◷', 'Turno de hoy', t1[1], t1[2])}
      ${tarjeta('alertas', t2[0], '!', 'Alertas', t2[1], t2[2])}
      ${tarjeta('bajo', t3[0], '▾', 'Bajo stock', t3[1], t3[2])}
      ${t4 ? tarjeta('caja', t4[0], '$', 'Efectivo', t4[1], t4[2]) : ''}
    </div>
    <h3 class="inv-h hoy-h" id="hoyAlertas">Para revisar ahora <span class="mut">(toque una para ver el detalle)</span></h3>${htmlAlertas(L, 5)}
    <h3 class="inv-h hoy-h">Últimos turnos</h3>
    ${ult.length ? `<div class="tjs tjs-sm">${ult.map(t => { const [c, , txt] = GEST[t.gestion] || ['', '', t.gestion];
      return `<button class="tj ${c}" data-turno="${esc(t.k)}"><span class="tj-t">${esc(diaTxt(t.fecha))} · ${esc(PER_TXT[t.per])}</span><b>${esc(txt)}</b><small>${esc(t.personas.map(nomT).join(', ')) || '—'} · ${t.sinComparar ? 'merma sin comparar' : 'merma ' + textoMerma(t)}</small></button>`; }).join('')}</div>`
      : '<p class="mut">Sin turnos en estas fechas.</p>'}
    <details class="hoy-det" id="hoyPasos" ${pasos.some(e => e.estado === 'EN_CURSO' || e.estado === 'NO_REALIZADO') ? 'open' : ''}><summary>Aperturas y cierres de hoy</summary>
      <div class="row" style="gap:6px">${chipsHoy || '<span class="mut">Hoy no hay procedimientos programados.</span>'}</div>
      ${compHoy.length ? `<p class="${compMal.length ? 'aviso warn' : 'aviso ok'}" style="margin:10px 0 0">${compMal.length ? `<b>${compMal.length} de ${compHoy.length}</b> productos registrados hoy no coinciden con el stock online del CRM a esa hora.` : `Lo registrado hoy coincide con el stock online del CRM (${compHoy.length} productos) ✔`} <a href="#" data-ir="inv">Ver inventario del día</a></p>` : ''}</details>
    <details class="hoy-det" id="hoyBajo" ${fsB && fsB.length ? 'open' : ''}><summary>Bajo stock</summary>${bajo}</details>
    ${D.ve_caja ? `<details class="hoy-det" id="hoyCaja"><summary>Efectivo</summary>${A ? `<div class="cuenta"><div><span>Último conteo</span><b>${CC.pesos(A.habia)}</b></div><div><span>Entró después</span><b>${A.entro === null ? '—' : CC.pesos(A.entro)}</b></div><div><span>Retiros después</span><b>${CC.pesos(A.salio)}</b></div><div><span>Debería haber ahora</span><b>${A.deberia === null ? '—' : CC.pesos(A.deberia)}</b></div></div>` : R ? '<p class="mut">Sin conteos.</p>' : '<p class="mut">Leyendo…</p>'}<p style="margin:10px 0 0"><a href="#" data-ir="caja">Abrir Efectivo</a></p></details>` : ''}
    ${D.ve_caja && !D.caja_lectura ? `<details class="hoy-det" id="hoyAvisos"><summary>Avisos por correo</summary><div id="avisosCuerpo"><p class="mut">Leyendo…</p></div></details>` : ''}
    ${D.ve_caja && !D.caja_lectura ? `<details class="hoy-det" id="hoyIngresos"><summary>Últimos ingresos</summary><div id="ingresosCuerpo"><p class="mut">Leyendo…</p></div></details>` : ''}
    ${Sx ? `<p class="mut" style="margin-top:14px">Respaldo de la planilla: ${Sx.respaldo ? 'último ' + fecha(Sx.respaldo.fecha) + ' (copia «' + esc(Sx.respaldo.copia) + '»)' : 'el primero se hará esta noche a las 03:00'}.</p>` : ''}`;
  $('#hoyAct').onclick = () => { st.caja = null; st.bajo = null; cargar(); };
  v.querySelectorAll('[data-ir]').forEach(a => { a.onclick = e => { e.preventDefault(); irA(a.dataset.ir); }; });
  const abrir = id => { const d = $('#' + id); if (!d) return; if (d.tagName === 'DETAILS') d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  v.querySelectorAll('[data-tj]').forEach(b => { b.onclick = () => abrir({ pasos: 'hoyPasos', alertas: 'hoyAlertas', bajo: 'hoyBajo', caja: 'hoyCaja' }[b.dataset.tj]); });
  v.querySelectorAll('[data-turno]').forEach(b => { b.onclick = () => { const t = TG.find(y => y.k === b.dataset.turno);
    st.res = { per: 'otro', turno: t.per === 'DIA' ? '' : t.per, mov: false, desde: t.fecha, hasta: t.fecha }; irA('res'); }; });
  conectarAlertas(v, L);
  const dAv = $('#hoyAvisos'); if (dAv) dAv.ontoggle = () => { if (dAv.open) pintarAvisos($('#avisosCuerpo')); };
  const dIn = $('#hoyIngresos'); if (dIn) dIn.ontoggle = () => { if (dIn.open) pintarIngresos($('#ingresosCuerpo')); };
}

/* 0.22.0: a quién le llegan los correos de efectivo (9:30) y de stock (agotado o menos de 5 g) */
function pintarAvisos(c) {
  llamar('avisos_ver', {}).then(r => {
    c.innerHTML = `<p style="margin-top:0">Llega un correo cuando:</p>
      <ul style="margin:0 0 10px 18px;padding:0"><li>a las ${esc(r.hora_caja)} la apertura no tiene el efectivo contado, o el conteo no cuadra con el cierre anterior;</li>
      <li>un producto del inventario se agota en el CRM o le quedan menos de ${esc(r.stock_g)} g.</li></ul>
      <label for="avPara">Correos que reciben los avisos (separados por coma)</label>
      <input id="avPara" type="text" style="width:100%" autocomplete="email" inputmode="email" spellcheck="false" autocapitalize="off" value="${esc(r.para.join(', '))}" placeholder="nombre@gmail.com, otro@gmail.com">
      <div class="row" style="margin-top:8px"><button id="avGuardar">Guardar</button><button class="sec" id="avProbar" ${r.para.length ? '' : 'disabled'}>Enviar correo de prueba</button></div>
      <p class="mut" id="avMsg" role="status" style="margin-bottom:0">${r.para.length ? '' : 'Aún no llega a nadie: escriba al menos un correo y toque Guardar.'}</p>`;
    const msg = $('#avMsg', c), boton = (b, fn) => { b.onclick = async () => { b.disabled = true; msg.textContent = 'Un momento…'; try { msg.textContent = await fn(); } catch (e) { msg.textContent = e.message; } finally { b.disabled = false; } }; };
    boton($('#avGuardar', c), async () => { const x = await llamar('avisos_guardar', { para: $('#avPara', c).value }); $('#avProbar', c).disabled = !x.para.length; return x.para.length ? 'Guardado ✔ Le llegará a ' + x.para.join(', ') + '.' : 'Guardado: los avisos quedan apagados.'; });
    boton($('#avProbar', c), async () => { const x = await llamar('avisos_probar', {}); return 'Correo de prueba enviado a ' + x.enviado + (x.enviado === 1 ? ' persona' : ' personas') + ' ✔ Revise la bandeja (y Spam la primera vez).'; });
  }, e => { c.innerHTML = `<p class="aviso bad">${esc(e.message)}</p>`; });
}

/* 0.25.0: quién entró con su PIN, cuándo y desde qué equipo */
function pintarIngresos(c) {
  llamar('ingresos_ver', {}).then(r => {
    c.innerHTML = `<p class="mut" style="margin-top:0">Entradas con PIN, la más reciente primero. Si alguien ya tenía la sesión abierta, no aparece. Toque «Poner nombre» para reconocer un equipo.</p>
      ${r.ingresos.length ? r.ingresos.map(x => `<div class="row" style="justify-content:space-between;gap:8px;padding:8px 0;border-top:1px solid var(--line)">
        <div><b>${esc(x.nombre)}</b>${x.pagina ? ' · ' + esc(x.pagina) : ''}<br><span class="mut">${esc(CC.fecha(x.fecha))} · ${x.cod ? esc(x.equipo || (x.tipo || 'Equipo') + ' sin nombre') + ' (' + esc(x.cod) + ')' : 'equipo no registrado'}</span></div>
        ${x.cod ? `<button class="sec sm" data-eq="${esc(x.cod)}" data-n="${esc(x.equipo)}">${x.equipo ? 'Cambiar nombre' : 'Poner nombre'}</button>` : ''}</div>`).join('') : '<p class="mut">Todavía no hay entradas.</p>'}`;
    c.querySelectorAll('[data-eq]').forEach(b => { b.onclick = () => {
      const w = CC.ventana('Equipo ' + b.dataset.eq, `<label for="eqN">Nombre</label><input id="eqN" maxlength="30" value="${esc(b.dataset.n)}" placeholder="Ej.: iPhone de Felipe"><div class="row"><button id="eqO">Guardar</button><button class="sec" data-cerrar>Cancelar</button></div>`);
      w.el.querySelector('#eqO').onclick = async e => { e.target.disabled = true; try { await llamar('equipo_nombrar', { cod: b.dataset.eq, nombre: w.el.querySelector('#eqN').value }); w.cerrar(); pintarIngresos(c); } catch (x) { aviso(x.message, 'bad'); e.target.disabled = false; } };
    }; });
  }, e => { c.innerHTML = `<p class="aviso bad">${esc(e.message)}</p>`; });
}

/* ---------- Turnos: resultado de gestión y merma de cada turno ---------- */
function vTurnosMerma(v) {
  const D = st.D, suc = sucPanel(), { pct, mg } = cfgMerma();
  if (!suc) { v.innerHTML = barraSub(v, 'Turnos', '', false) + '<p class="aviso warn">Elija una sucursal arriba.</p>'; return; }
  const R = cajaDe(suc), TG = turnosGestion(suc).filter(t => !st.f.trab || t.personas.includes(st.f.trab));
  const filtro = st.opc.gest || '', rows = TG.filter(t => !filtro || (filtro === 'PROB' ? t.gestion === 'MAL' || t.gestion === 'OBS' : t.gestion === filtro));
  const faltan = [...new Set(TG.filter(t => t.sinComparar && t.cierre && t.cierre.estado !== 'EN_CURSO').map(t => t.fecha))].sort().reverse();
  const n = k => TG.filter(t => t.gestion === k).length;
  const cols = [{ h: 'Turno', v: t => `<b style="white-space:nowrap">${esc(diaTxt(t.fecha))}</b><br><span style="white-space:nowrap">${esc(PER_TXT[t.per])}</span>`, csv: t => t.fecha + ' ' + t.per },
    { h: 'Apertura', v: t => t.apertura ? esc(gente(t.apertura).map(nomT).join(', ')) + `<br><span class="mut">${hora(t.apertura.fin || t.apertura.inicio)}</span>` : '<span class="mut">—</span>', csv: t => t.apertura ? gente(t.apertura).map(nomT).join(', ') : '' },
    { h: 'Cierre', v: t => t.cierre ? esc(gente(t.cierre).map(nomT).join(', ')) + `<br><span class="mut">${hora(t.cierre.fin || t.cierre.inicio)}</span>` : '<span class="mut">—</span>', csv: t => t.cierre ? gente(t.cierre).map(nomT).join(', ') : '' },
    { h: 'Resultado del turno', v: t => `<div>${notasTurno(t)}${listaMotivos(t)}</div>`, csv: t => 'Pesaje ' + GEST[t.notaP][2] + ' · Conteo ' + GEST[t.notaC][2] + ' · Global ' + GEST[t.gestion][2] + (t.efectivo ? ' · Efectivo ' + GEST[t.efectivo][2] : '') + (t.motivos.length ? ': ' + t.motivos.map(m => m[1] + ' ' + m[2]).join(' | ') : '') },
    { h: 'Vendido', num: 1, v: t => t.sinComparar ? '' : g(t.vend) + ' g' + (t.uVend ? `<br><span class="mut">${t.uVend} u</span>` : ''), csv: t => t.sinComparar ? '' : t.vend },
    { h: 'Merma', num: 1, v: t => t.sinComparar ? '<span class="mut">sin comparar</span>' : `<b class="${t.mal ? 'neg' : ''}">${textoMerma(t)}</b><br><span class="mut">aceptado ${g(t.lim)} g${t.valor ? ' · ' + pesosP(t.valor) : ''}</span>`, csv: t => t.sinComparar ? '' : t.falta }]
    .concat(D.ve_caja ? [{ h: 'Efectivo', v: t => difCaja(cajaTurno(R, t)), csv: t => { const c = cajaTurno(R, t); return c && c.diferencia !== null ? c.diferencia : ''; } }] : [])
    .concat([{ h: '', v: t => `<button class="sec sm" data-ver="${esc(t.k)}">Ver e imprimir</button>` }]);
  const fb = (k, txt) => `<button class="sm ${filtro === k ? '' : 'sec'}" data-gf="${k}">${txt}</button>`;
  v.innerHTML = barraSub(v, 'Turnos', '', true) + `
    <p class="mut" style="margin-top:0"><b>Resultado del turno</b>, con una nota para cada parte: <b>Pesaje</b> (cepas en gramos): Mal si la merma pasa lo aceptado; con observaciones si hubo alertas, escritos a mano, muchas «sin movimiento» o diferencias con el CRM al pesar. <b>Conteo</b> (por unidades): Mal si falta alguna unidad; con observaciones si hubo alertas o diferencias con el CRM al contar. En las dos cuenta Mal si quedó sin terminar o falta la apertura o el cierre, y con observaciones si quedó incompleto. <b>Global</b> = la peor de las dos.${D.ve_caja ? ` <b>Efectivo</b> va aparte y no cambia el global: Mal si faltan más de ${CC.pesos(CAJA_TOL)}.` : ''} <b>Merma</b>: lo que falta sin venta; por cepa no se cuenta hasta ${g(mg, 1)} g (balanza) y el turno acepta hasta el ${g(pct, 1)} % de lo vendido.${D.ve_caja && !D.caja_lectura ? ' Lo del efectivo solo lo ve usted.' : ''}</p>
    ${faltan.length ? `<p class="aviso warn">Merma sin comparar con el CRM: ${faltan.map(f => `${esc(diaTxt(f))} <button class="sm" data-calc="${f}">Calcular</button>`).join(' ')}</p>` : ''}
    <div class="kpis" style="margin-bottom:12px"><div class="kpi"><span>Bien</span><b class="pos">${n('BIEN')}</b><small>de ${TG.length - n('PEND')} turnos terminados</small></div>
      <div class="kpi"><span>Con observaciones</span><b>${n('OBS')}</b><small>errores menores</small></div>
      <div class="kpi"><span>Mal</span><b class="neg">${n('MAL')}</b><small>merma o turno sin cerrar</small></div>
      <div class="kpi"><span>Merma total</span><b>${g(TG.reduce((s, t) => s + t.falta, 0))} g</b><small>${pesosP(TG.reduce((s, t) => s + t.valor, 0))} · de ${g(TG.reduce((s, t) => s + t.vend, 0))} g vendidos</small></div></div>
    <div class="row" style="gap:6px;margin-bottom:10px">${fb('', 'Todos')}${fb('PROB', 'Con problemas')}${fb('MAL', 'Mal')}${fb('OBS', 'Con observaciones')}${fb('BIEN', 'Bien')}</div>
    ${tabla(cols.filter(c => c.v), rows)}`;
  v.querySelectorAll('[data-gf]').forEach(b => { b.onclick = () => { st.opc.gest = b.dataset.gf; pintar(); }; });
  $('#btnCsv').onclick = () => descargarCSV('turnos', cols.filter(c => c.h), rows);
  v.querySelectorAll('[data-ver]').forEach(b => { b.onclick = () => { const t = TG.find(y => y.k === b.dataset.ver);
    st.res = { per: 'otro', turno: t.per === 'DIA' ? '' : t.per, mov: false, desde: t.fecha, hasta: t.fecha }; irA('res'); }; });
  v.querySelectorAll('[data-calc]').forEach(b => { b.onclick = async () => { b.disabled = true; b.textContent = 'Calculando…';
    try { await llamar('contraste_calcular', { fecha: b.dataset.calc, sucursal_id: suc }); aviso('Listo ✔', 'ok'); await cargar(); }
    catch (e) { b.disabled = false; b.textContent = 'Calcular'; aviso(e.message, 'bad', 8000); } }; });
}

/* ---------- Personal: evaluación de cada trabajadora ---------- */
function vPersonal(v, x) {
  const D = st.D, suc = sucPanel(), hoy = D.hoy, R = cajaDe(suc);
  const TG = turnosGestion(suc), L = listaIncidencias(x);
  const ids = [...new Set(D.procedimientos.filter(p => !suc || p.sucursal_id === suc).flatMap(gente).concat(D.pesajes.map(p => p.trabajadora_id)))].filter(i => i && i !== 'AUTOMATICO');
  const filas = ids.map(id => {
    const ps = D.procedimientos.filter(p => (!suc || p.sucursal_id === suc) && gente(p).includes(id));
    const pes = D.pesajes.filter(p => p.trabajadora_id === id && (!suc || p.sucursal_id === suc)), vig = pes.filter(p => p.vigente);
    const conteos = R ? R.conteos.filter(c => c.trabajadora_id === id && !c.primero) : [];
    return Object.assign({ id, procs: ps.length, inc: ps.filter(p => p.estado === 'INCOMPLETO').length, sinTerm: ps.filter(p => p.estado === 'EN_CURSO' && p.fecha_operacional < hoy).length,
      man: vig.filter(p => p.metodo === 'MANUAL').length, corr: pes.filter(p => p.reemplaza_id).length, al: vig.filter(p => p.alerta).length,
      notas: pes.filter(p => p.observacion).length + ps.filter(p => p.observaciones && p.trabajadora_id === id).length,
      cajaMal: conteos.filter(c => c.diferencia).length, conteos: conteos.length }, { ev: evaluar(TG, id) });
  }).sort((a, b) => b.ev.total - a.ev.total || b.procs - a.procs);
  const sel = st.opc.persona && ids.includes(st.opc.persona) ? st.opc.persona : '';
  const n = (x, c) => x ? `<b class="${c || ''}">${x}</b>` : '0';
  const nota = e => e.pct === null ? '<span class="mut">—</span>' : `<b class="${e.pct >= 80 ? 'pos' : e.pct < 50 ? 'neg' : ''}">${e.pct} %</b>`;
  const cols = [{ h: 'Trabajadora', v: f => `<a href="#" data-p="${esc(f.id)}"><b>${esc(nomT(f.id))}</b></a>`, csv: f => nomT(f.id) },
    { h: 'Pesaje', num: 1, v: f => nota(f.ev.P) + (f.ev.P.n ? `<br><span class="mut">${f.ev.P.bien} de ${f.ev.P.n}</span>` : ''), csv: f => f.ev.P.pct ?? '' },
    { h: 'Conteo', num: 1, v: f => nota(f.ev.C) + (f.ev.C.n ? `<br><span class="mut">${f.ev.C.bien} de ${f.ev.C.n}</span>` : ''), csv: f => f.ev.C.pct ?? '' },
    { h: 'Global', num: 1, v: f => nota(f.ev) + (f.ev.total ? `<br><span class="mut">${f.ev.bien} de ${f.ev.total}</span>` : ''), csv: f => f.ev.pct ?? '' },
    { h: 'Resultado global de sus turnos', v: f => f.ev.total ? `${f.ev.bien ? tag(f.ev.bien + ' bien', 'ok') : ''} ${f.ev.obs ? tag(f.ev.obs + ' con observaciones', 'warn') : ''} ${f.ev.mal ? tag(f.ev.mal + ' mal', 'bad') : ''}` : '<span class="mut">sin turnos terminados</span>', csv: f => `${f.ev.bien}/${f.ev.obs}/${f.ev.mal}` },
    { h: 'Incompletos', num: 1, v: f => n(f.inc), k: 'inc' }, { h: 'Sin terminar', num: 1, v: f => n(f.sinTerm, 'neg'), k: 'sinTerm' },
    { h: 'Escritos a mano', num: 1, v: f => n(f.man), k: 'man' }, { h: 'Correcciones', num: 1, v: f => n(f.corr), k: 'corr' }, { h: 'Alertas', num: 1, v: f => n(f.al), k: 'al' }, { h: 'Notas', num: 1, v: f => f.notas, k: 'notas' }]
    .concat(R ? [{ h: 'Efectivo', num: 1, v: f => nota(f.ev.E) + (f.ev.E.n ? `<br><span class="mut">${f.ev.E.bien} de ${f.ev.E.n} cuadrados</span>` : ''), csv: f => f.ev.E.pct ?? '' },
      { h: 'Conteos con diferencia', num: 1, v: f => f.conteos ? `${n(f.cajaMal, 'neg')} de ${f.conteos}` : '—', csv: f => f.cajaMal }] : []);
  let det = '';
  if (sel) {
    const f = filas.find(y => y.id === sel);
    const ev = L.filter(i => i.quien === sel).map(i => ({ fecha: i.fecha, tipo: i.tipo, cls: i.cls, ref: i.ref, det: i.det }));
    D.procedimientos.filter(p => p.estado === 'EN_CURSO' && p.fecha_operacional < hoy && gente(p).includes(sel)).forEach(p => ev.push({ fecha: p.inicio, tipo: 'Sin terminar', cls: 'bad', ref: proc(p.tipo, p.turno), det: `${p.fecha_operacional}: quedó abierto` }));
    if (R) R.conteos.filter(c => c.trabajadora_id === sel && c.diferencia).forEach(c => ev.push({ fecha: c.fecha, tipo: 'Efectivo', cls: c.diferencia < 0 ? 'bad' : 'warn', ref: (c.tipo === 'CIERRE' ? 'Cierre' : 'Apertura') + ' ' + c.turno, det: (c.diferencia < 0 ? 'Faltan ' : 'Sobran ') + CC.pesos(Math.abs(c.diferencia)) }));
    ev.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    det = `<h3 class="inv-h" style="margin-top:20px">${esc(nomT(sel))} <button class="sec sm" id="perX">Ver todas</button></h3>
      <div class="kpis" style="margin-bottom:12px">${[['Pesaje', f.ev.P, 'cepas en gramos'], ['Conteo', f.ev.C, 'productos por unidades'], ['Global', { pct: f.ev.pct, bien: f.ev.bien, n: f.ev.total, obs: f.ev.obs, mal: f.ev.mal }, 'la peor de las dos']].concat(R ? [['Efectivo', f.ev.E, 'aparte del global']] : [])
        .map(([t0, e, sub]) => `<div class="kpi"><span>${t0}</span><b class="${e.pct === null ? '' : e.pct >= 80 ? 'pos' : e.pct < 50 ? 'neg' : ''}">${e.pct === null ? '—' : e.pct + ' %'}</b><small>${e.bien} bien de ${e.n} · ${e.obs} con obs. · ${e.mal} mal · ${sub}</small></div>`).join('')}</div>
      <h3 style="margin:4px 0 8px">Sus turnos</h3>
      ${tabla([{ h: 'Turno', v: t => `<b style="white-space:nowrap">${esc(diaTxt(t.fecha))}</b> ${esc(PER_TXT[t.per])}` }, { h: 'Hizo', v: t => [t.apertura && gente(t.apertura).includes(sel) ? 'Apertura' : '', t.cierre && gente(t.cierre).includes(sel) ? 'Cierre' : ''].filter(Boolean).join(' y ') },
        { h: 'Con', v: t => esc(t.personas.filter(p => p !== sel).map(nomT).join(', ')) || '<span class="mut">sola</span>' }, { h: 'Resultado', v: t => `<div>${notasTurno(t)}${listaMotivos(t)}</div>` }], f.ev.ts)}
      <h3 style="margin:18px 0 8px">Errores, alertas y notas</h3>
      ${tabla([{ h: 'Fecha', v: r => r.fecha && r.fecha.length > 10 ? fecha(r.fecha) : esc(r.fecha) }, { h: 'Tipo', v: r => tag(r.tipo, r.cls) }, { h: 'Referencia', v: r => esc(r.ref) }, { h: 'Detalle', v: r => esc(r.det) }], ev)}`;
  }
  v.innerHTML = barraSub(v, 'Personal', '', true) + `<p class="mut" style="margin-top:0">En las fechas elegidas arriba. Cada columna es el % de sus turnos (apertura o cierre) con nota «Bien»: <b>Pesaje</b> (cepas en gramos), <b>Conteo</b> (productos por unidades), <b>Global</b> (la peor de las dos)${R ? ' y <b>Efectivo</b>, aparte' : ''}. Ver Turnos. El resultado es del turno completo: si dos personas lo hicieron, cuenta para ambas. Toque un nombre para ver sus turnos y su detalle.${R ? ' Lo del efectivo solo lo ve usted.' : ''}</p>`
    + tabla(cols, filas) + det;
  v.querySelectorAll('[data-p]').forEach(a => { a.onclick = e => { e.preventDefault(); st.opc.persona = a.dataset.p; pintar(); }; });
  if ($('#perX')) $('#perX').onclick = () => { st.opc.persona = ''; pintar(); };
  $('#btnCsv').onclick = () => descargarCSV('personal', cols, filas);
}

iniciar();
})();
