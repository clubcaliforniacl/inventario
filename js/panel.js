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

const st = { user: null, tab: 'cump', D: null, f: { desde: sumaDias(hoyLocal(), -6), hasta: hoyLocal(), suc: '', trab: '', rec: '', med: '' },
  opc: { soloAlertas: false, soloManuales: false, reemplazados: false, soloRelevantes: false } };

/* ---------- utilidades ---------- */
/** Otras personas que registraron en un procedimiento compartido (además de quien lo inició). */
const otros = p => String(p.participantes || '').split(',').filter(i => i && i !== p.trabajadora_id);
const nomT = id => (st.D.trabajadoras.find(t => t.id === id) || {}).nombre || id || '—';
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
async function iniciar() {
  st.user = await CC.requerirSesion(app, { soloAdmin: true });
  $('#usuario').textContent = st.user.nombre; $('#btnSalir').classList.remove('hidden');
  render(); await cargar();
}
$('#btnSalir').onclick = () => { CC.cerrarSesion(); location.reload(); };

async function cargar() {
  $('#vista').innerHTML = '<p class="mut">Cargando datos…</p>';
  try {
    st.D = await llamar('panel_datos', { desde: st.f.desde, hasta: st.f.hasta, sucursal_id: st.f.suc });
    pintarFiltros(); pintar();
  } catch (e) {
    if (e.codigo === 'SESION' || e.codigo === 'PIN') { aviso('La sesión expiró', 'warn'); setTimeout(() => location.reload(), 1000); return; }
    $('#vista').innerHTML = `<p class="aviso bad"></p>`; $('#vista p').textContent = e.message;
  }
}

const TABS = [['cump', 'Cumplimiento'], ['proc', 'Procedimientos'], ['pes', 'Pesajes'], ['dif', 'Diferencias'], ['inc', 'Incidencias'], ['tar', 'Taras'], ['conf', 'Turnos']];
function render() {
  app.innerHTML = `<main>
    <section class="card" style="display:grid;gap:12px">
      <div class="filtros" id="filtros">
        <label>Desde<input type="date" id="fDes" value="${st.f.desde}"></label>
        <label>Hasta<input type="date" id="fHas" value="${st.f.hasta}"></label>
        <div class="row" style="gap:6px"><button class="sec sm" data-r="0">Hoy</button><button class="sec sm" data-r="6">7 días</button><button class="sec sm" data-r="29">30 días</button></div>
        <label>Sucursal<select id="fSuc"><option value="">Todas</option></select></label>
        <label>Trabajadora<select id="fTra"><option value="">Todas</option></select></label>
        <label>Tipo<select id="fMed"><option value="">Todos</option><option value="PESO" ${st.f.med === 'PESO' ? 'selected' : ''}>Se pesan</option><option value="UNIDADES" ${st.f.med === 'UNIDADES' ? 'selected' : ''}>Por unidades</option></select></label>
        <label>Recipiente<select id="fRec"><option value="">Todos</option></select></label>
      </div>
      <nav class="tabs">${TABS.map(([k, t]) => `<button data-t="${k}" class="${k === st.tab ? 'on' : ''}">${t}</button>`).join('')}</nav>
    </section>
    <section class="card" id="vista"></section></main>`;
  $('#fDes').onchange = e => { st.f.desde = e.target.value; cargar(); };
  $('#fHas').onchange = e => { st.f.hasta = e.target.value; cargar(); };
  $('#fSuc').onchange = e => { st.f.suc = e.target.value; st.f.rec = ''; cargar(); };
  $('#fTra').onchange = e => { st.f.trab = e.target.value; pintar(); };
  $('#fRec').onchange = e => { st.f.rec = e.target.value; pintar(); };
  $('#fMed').onchange = e => { st.f.med = e.target.value; st.f.rec = ''; pintarFiltros(); pintar(); };
  app.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
    st.f.hasta = hoyLocal(); st.f.desde = sumaDias(st.f.hasta, -Number(b.dataset.r));
    $('#fDes').value = st.f.desde; $('#fHas').value = st.f.hasta; cargar();
  });
  app.querySelector('.tabs').onclick = e => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    st.tab = b.dataset.t; app.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b)); pintar();
  };
}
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
  ({ cump: vCumplimiento, proc: vProcedimientos, pes: vPesajes, dif: vDiferencias, inc: vIncidencias, tar: vTaras, conf: vTurnos })[st.tab](v, x);
}
function barraSub(v, titulo, extra, csv) {
  return `<div class="sub"><h2>${titulo}</h2><div class="row">${extra || ''}${csv ? '<button class="sec sm" id="btnCsv">Descargar para Excel (CSV)</button>' : ''}</div></div>`;
}
function chk(id, txt, on) { return `<label class="chk"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}>${txt}</label>`; }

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
  ];
  const visibles = cols.filter(c => c.v);
  v.innerHTML = barraSub(v, 'Procedimientos', '', true) + `
    <h3 style="margin:4px 0 8px">Por responsable</h3>
    ${tabla([{ h: 'Responsable', v: t => esc(nomT(t.id)) }, { h: 'Procedimientos', num: 1, v: t => t.n }, { h: 'Minutos promedio', num: 1, v: t => g(t.min / t.n, 1) },
      { h: 'Incompletos', num: 1, v: t => t.inc }, { h: 'Pesajes manuales', num: 1, v: t => t.man }, { h: 'Pesajes con alerta', num: 1, v: t => t.al }],
      Object.values(porT).sort((a, b) => b.n - a.n))}
    <h3 style="margin:18px 0 8px">Detalle</h3>${tabla(visibles, rows)}`;
  $('#btnCsv').onclick = () => descargarCSV('procedimientos', [{ h: 'id', k: 'id' }].concat(cols), rows);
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
  { h: 'Método', v: p => p.metodo === 'MANUAL' ? tag('MANUAL', 'warn') : p.metodo === 'SIN_MOVIMIENTO' ? tag('Sin movimiento', '') : p.metodo === 'TRASPASO' ? tag('Traspaso', '') : p.metodo === 'CONTEO' ? 'Conteo' : 'Bluetooth', k: 'metodo' },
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
    const dif = a ? Math.round((Number(p.neto_g) - Number(a.neto_g)) * 100) / 100 : null;
    let tipo = '';
    if (a) {
      if (p.tipo === 'CIERRE' && a.tipo === 'APERTURA' && p.turno === a.turno && String(p.fecha_hora).slice(0, 10) === String(a.fecha_hora).slice(0, 10)) {
        tipo = 'SALIDA'; const s = salida[p.recipiente_id] = salida[p.recipiente_id] || { id: p.recipiente_id, g: 0, n: 0, aum: 0 };
        if (dif <= 0) { s.g += -dif; s.n++; } else s.aum += dif;
      } else if (p.tipo === 'APERTURA' && a.tipo === 'CIERRE') tipo = 'CONTINUIDAD';
      else tipo = 'OTRO';
    }
    if (!st.f.trab || p.trabajadora_id === st.f.trab) filas.push({ p, a, dif, tipo });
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
      { h: 'Diferencia', num: 1, v: r => r.dif === null ? '—' : `<b class="${r.dif < 0 ? 'neg' : r.dif > 0 ? 'pos' : ''}">${uP(r.p) ? (r.dif > 0 ? '+' : '') + r.dif + ' u' : signo(r.dif)}</b>` },
      { h: 'Lectura', v: interp }, { h: 'Responsable', v: r => esc(nomT(r.p.trabajadora_id)) }], rows)}`;
  $('#oRel').onchange = e => { st.opc.soloRelevantes = e.target.checked; pintar(); };
  $('#btnCsv').onclick = () => descargarCSV('diferencias', [
    { h: 'fecha_hora', csv: r => r.p.fecha_hora }, { h: 'recipiente', csv: r => r.p.recipiente_id }, { h: 'producto', csv: r => rec(r.p.recipiente_id).producto },
    { h: 'procedimiento', csv: r => proc(r.p.tipo, r.p.turno) }, { h: 'unidad', csv: r => uP(r.p) ? 'u' : 'g' }, { h: 'neto_g', csv: r => Number(r.p.neto_g) },
    { h: 'anterior_neto_g', csv: r => r.a ? Number(r.a.neto_g) : '' }, { h: 'anterior_procedimiento', csv: r => r.a ? proc(r.a.tipo, r.a.turno) : '' },
    { h: 'anterior_fecha', csv: r => r.a ? r.a.fecha_hora : '' }, { h: 'diferencia_g', csv: r => r.dif === null ? '' : r.dif }, { h: 'tipo', csv: r => r.tipo },
    { h: 'responsable', csv: r => nomT(r.p.trabajadora_id) }], rows);
}

/* ---------- 5. Incidencias ---------- */
function vIncidencias(v, x) {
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
  const rows = L.filter(i => (!st.f.trab || !i.quien || i.quien === st.f.trab) && (!st.f.rec || String(i.ref).startsWith(st.f.rec))).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
  const cuenta = {}; rows.forEach(r => cuenta[r.tipo] = (cuenta[r.tipo] || 0) + 1);
  v.innerHTML = barraSub(v, 'Incidencias y observaciones', '', true)
    + `<div class="row" style="margin-bottom:10px">${Object.entries(cuenta).map(([k, n]) => tag(`${k}: ${n}`, rows.find(r => r.tipo === k).cls)).join('')}</div>`
    + tabla([{ h: 'Fecha', v: r => r.fecha && r.fecha.length > 10 ? fecha(r.fecha) : esc(r.fecha) }, { h: 'Tipo', v: r => tag(r.tipo, r.cls) }, { h: 'Sucursal', v: r => esc(r.suc) },
      { h: 'Referencia', v: r => esc(r.ref) }, { h: 'Detalle', v: r => esc(r.det) }, { h: 'Responsable', v: r => r.quien ? esc(nomT(r.quien)) : '—' }], rows);
  $('#btnCsv').onclick = () => descargarCSV('incidencias', [{ h: 'fecha', k: 'fecha' }, { h: 'tipo', k: 'tipo' }, { h: 'sucursal', k: 'suc' }, { h: 'referencia', k: 'ref' }, { h: 'detalle', k: 'det' }, { h: 'responsable', csv: r => r.quien ? nomT(r.quien) : '' }], rows);
}

/* ---------- 6. Taras ---------- */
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

iniciar();
})();
