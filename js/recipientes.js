/* Pantalla "Recipientes y taras" (etapa 5) */
(() => {
const { $, esc, g, esU, fecha, diasDesde, llamar, aviso, ventana, confirmar } = CC;
const app = $('#app');
const bal = new Balanza();
const st = { user: null, sucursal: null, recipientes: [], inactivos: false, filtro: '', tab: 'rec', trabajadoras: [] };
const DIAS_VERIF = 30; // aviso si la tara no se verifica hace más de 30 días

/* ---------- balanza en la barra superior ---------- */
bal.addEventListener('estado', e => {
  const { texto, nivel, estado } = e.detail;
  const c = $('#chipBal'); c.textContent = texto; c.className = 'chip ' + (nivel || '');
  $('#btnBal').textContent = estado === 'conectada' || estado === 'reintentando' ? 'Soltar balanza' : 'Conectar balanza';
});
$('#btnBal').onclick = () => (bal.quiereConexion ? bal.soltar() : bal.conectar());
if (!Balanza.disponible()) { $('#chipBal').textContent = 'Sin Bluetooth: use Chrome'; $('#chipBal').className = 'chip bad'; $('#btnBal').disabled = true; }

/* ---------- inicio ---------- */
async function iniciar() {
  st.user = await CC.requerirSesion(app);
  if (!CC.catalogo) CC.catalogo = await llamar('catalogo', {}, false);
  $('#usuario').textContent = st.user.nombre + (st.user.rol === 'ADMIN' && st.user.nombre !== 'Administración' ? ' · Administración' : '');
  ['#btnPin', '#btnSalir'].forEach(s => $(s).classList.remove('hidden'));
  $('#irPanel').classList.toggle('hidden', !esAdmin());   // 0.28.1: volver al Panel (solo administración)
  st.sucursal = st.sucursal || st.user.sucursales[0];
  render();
  await cargar();
}
$('#btnSalir').onclick = () => { CC.salir(); };
$('#btnPin').onclick = CC.cambiarPin;

const esAdmin = () => st.user && st.user.rol === 'ADMIN';
const sucursales = () => CC.catalogo.sucursales.filter(s => esAdmin() || st.user.sucursales.includes(s.id));

async function cargar() {
  try {
    const r = await llamar('recipientes_listar', { sucursal_id: st.sucursal, incluir_inactivos: true });
    st.recipientes = r.recipientes;
    if (st.tab === 'trab' && esAdmin()) st.trabajadoras = (await llamar('trabajadoras_listar', {})).trabajadoras;
    pintar();
  } catch (e) { manejarError(e); }
}
function manejarError(e) {
  if (e.codigo === 'SESION' || e.codigo === 'PIN') { aviso('La sesión expiró. Ingrese nuevamente.', 'warn'); setTimeout(() => location.reload(), 1200); return; }
  aviso(e.message, 'bad', 5000);
}

/* ---------- estructura ---------- */
function render() {
  app.innerHTML = `<main>
    ${esAdmin() ? `<div class="row"><button data-tab="rec" class="sm">Recipientes</button><button data-tab="trab" class="sm sec">Trabajadoras</button></div>` : ''}
    <section class="card" id="vista"></section></main>`;
  app.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => {
    st.tab = b.dataset.tab;
    app.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('sec', x !== b));
    cargar();
  });
}

function pintar() { st.tab === 'trab' ? pintarTrabajadoras() : pintarRecipientes(); }

function pintarRecipientes() {
  const v = $('#vista');
  const lista = st.recipientes.filter(r => (st.inactivos || r.activo) &&
    (!st.filtro || (r.id + ' ' + r.producto).toLowerCase().includes(st.filtro.toLowerCase())));
  const activos = st.recipientes.filter(r => r.activo).length;
  const vencidos = st.recipientes.filter(r => r.activo && !esU(r) && diasDesde(r.fecha_verif_tara) > DIAS_VERIF).length;
  v.innerHTML = `
    <div class="row spread" style="margin-bottom:12px">
      <div><h2>Recipientes</h2><p class="mut" style="margin:2px 0 0">${activos} activos${vencidos ? ` · <span class="tag warn">${vencidos} con tara sin verificar hace más de ${DIAS_VERIF} días</span>` : ''}</p></div>
      <div class="row">
        ${sucursales().length > 1 ? `<select id="selSuc" aria-label="Sucursal">${sucursales().map(s => `<option value="${esc(s.id)}" ${s.id === st.sucursal ? 'selected' : ''}>${esc(s.nombre)}</option>`).join('')}</select>` : `<span class="tag">${esc(sucursales()[0]?.nombre || '')}</span>`}
        ${esAdmin() ? '<button id="btnNuevo">+ Nuevo producto</button><button class="sec" id="btnMasiva">Carga masiva</button>' : ''}
        <button class="sec" id="btnEtq">Imprimir etiquetas</button>
      </div>
    </div>
    <div class="row" style="margin-bottom:8px">
      <input id="buscar" type="search" placeholder="Buscar por código o producto" value="${esc(st.filtro)}" style="flex:1;min-width:200px">
      <label class="row" style="font-weight:500"><input type="checkbox" id="chkIn" ${st.inactivos ? 'checked' : ''} style="min-height:auto;width:20px;height:20px"> Mostrar inactivos</label>
    </div>
    <div class="scroll"><table class="stack"><thead><tr><th>Orden</th><th>Producto</th><th>Código</th><th class="num">Tara (g)</th><th>Última verificación</th><th></th></tr></thead>
    <tbody>${lista.map(r => {
      const d = diasDesde(r.fecha_verif_tara);
      return `<tr class="${r.activo ? '' : 'inactivo'}" data-id="${esc(r.id)}">
        <td data-l="Orden">${esc(r.orden)}</td>
        <td data-l="Producto"><b>${esc(r.producto)}</b>${r.activo ? '' : ' <span class="tag">inactivo</span>'}</td>
        <td data-l="Código" class="mut">${esc(r.id)}</td>
        ${esU(r) ? '<td data-l="Tara (g)" class="num"><span class="tag">por unidades</span></td><td data-l="Verificada" class="mut">no aplica</td>'
          : `<td data-l="Tara (g)" class="num"><b>${g(r.tara_g)}</b></td>
        <td data-l="Verificada">${fecha(r.fecha_verif_tara)} ${d > DIAS_VERIF ? '<span class="tag warn">vencida</span>' : ''}</td>`}
        <td><div class="row" style="gap:6px;justify-content:flex-end">
          ${r.activo && !esU(r) ? '<button class="sm" data-acc="verificar">Verificar tara</button>' : ''}
          ${esAdmin() ? '<button class="sm sec" data-acc="editar">Editar</button>' : ''}
          ${esU(r) ? '' : '<button class="sm sec" data-acc="historial">Historial</button>'}</div></td></tr>`;
    }).join('') || `<tr><td colspan="6" class="mut">No hay recipientes${st.filtro ? ' que coincidan' : ''}.</td></tr>`}</tbody></table></div>`;
  const sel = $('#selSuc'); if (sel) sel.onchange = () => { st.sucursal = sel.value; cargar(); };
  $('#buscar').oninput = e => { st.filtro = e.target.value; const p = e.target.selectionStart; pintarRecipientes(); const b = $('#buscar'); b.focus(); b.setSelectionRange(p, p); };
  $('#chkIn').onchange = e => { st.inactivos = e.target.checked; pintarRecipientes(); };
  const bn = $('#btnNuevo'); if (bn) bn.onclick = nuevoRecipiente;
  const bm = $('#btnMasiva'); if (bm) bm.onclick = cargaMasiva;
  $('#btnEtq').onclick = imprimirEtiquetas;
  v.querySelector('tbody').onclick = e => {
    const b = e.target.closest('button[data-acc]'); if (!b) return;
    const r = st.recipientes.find(x => x.id === b.closest('tr').dataset.id);
    ({ verificar: verificarTara, editar: editarRecipiente, historial: verHistorial })[b.dataset.acc](r);
  };
}

/* ---------- captura de tara con la balanza ---------- */
function capturador(cont, { titulo = 'Ponga el recipiente VACÍO y limpio en la balanza' } = {}) {
  const min = Number(CC.catalogo.config.tara_min_g) || 50;
  let valor = null;
  cont.innerHTML = `
    <p style="margin:0;font-weight:600">${esc(titulo)}</p>
    <div class="peso" data-peso><div class="valor">—<small>g</small></div><span class="chip" data-est>Balanza sin conectar</span>
      <button class="hidden" data-con>Conectar balanza</button></div>
    <div class="row"><button class="big ok" data-usar disabled>Usar este peso</button></div>
    <p data-res class="mut" style="margin:0"></p>
    <details><summary class="mut" style="cursor:pointer">La balanza no funciona: ingresar a mano</summary>
      <div class="row" style="margin-top:8px"><input type="number" step="0.01" inputmode="decimal" placeholder="Tara en gramos" data-man style="width:180px">
      <button class="sec" data-usarman>Usar valor manual</button></div>
      <p class="mut">Quedará registrado como <b>MANUAL</b>.</p></details>`;
  const P = s => cont.querySelector(s);
  const pintar = () => {
    const u = bal.ultimo, box = P('[data-peso]'), est = P('[data-est]');
    P('[data-con]').classList.toggle('hidden', bal.conectada || !Balanza.disponible());
    if (!u) { box.className = 'peso'; P('.valor').innerHTML = '—<small>g</small>'; est.textContent = bal.conectada ? 'Esperando datos…' : 'Balanza sin conectar'; est.className = 'chip warn'; P('[data-usar]').disabled = true; return; }
    P('.valor').innerHTML = `${g(u.g)}<small>g</small>`;
    let ok = false;
    if (u.negativo) { box.className = 'peso error'; est.textContent = 'Peso negativo: ¿se presionó TARA? Vacíe la balanza y apáguela/enciéndala'; est.className = 'chip bad'; }
    else if (!u.estable) { box.className = 'peso midiendo'; est.textContent = 'Midiendo… espere'; est.className = 'chip warn'; }
    else if (u.g < min) { box.className = 'peso'; est.textContent = 'Ponga el recipiente vacío'; est.className = 'chip'; }
    else { box.className = 'peso estable'; est.textContent = 'Estable ✔'; est.className = 'chip ok'; ok = true; }
    P('[data-usar]').disabled = !ok;
  };
  const fijar = (v, txt) => { valor = v; P('[data-res]').innerHTML = txt; cont.dispatchEvent(new CustomEvent('tara', { detail: v })); };
  P('[data-usar]').onclick = () => { const u = bal.ultimo; fijar({ tara_g: u.g, metodo: 'BLUETOOTH', paquete_hex: u.hex }, `<span class="tag ok">Capturado</span> <b>${g(u.g)} g</b> desde la balanza`); };
  P('[data-usarman]').onclick = () => {
    const n = Number(P('[data-man]').value);
    if (!(n > 0)) return aviso('Ingrese un número', 'bad');
    fijar({ tara_g: n, metodo: 'MANUAL' }, `<span class="tag warn">MANUAL</span> <b>${g(n)} g</b>`);
  };
  P('[data-con]').onclick = () => bal.conectar();
  const h = () => pintar(); bal.addEventListener('peso', h); bal.addEventListener('estado', h); pintar();
  return { valor: () => valor, destruir: () => { bal.removeEventListener('peso', h); bal.removeEventListener('estado', h); } };
}

function nuevoRecipiente() {
  const sigOrden = Math.max(0, ...st.recipientes.map(r => Number(r.orden) || 0)) + 1;
  let cap;
  const v = ventana('Nuevo producto', `
    <div class="grid2"><label>Producto<input id="nProd" placeholder="ej: Almendras"></label>
    <label>Posición en el recorrido<input id="nOrd" type="number" min="1" value="${sigOrden}"></label></div>
    <label>Grupo (opcional, ej: Accesorios)<input id="nCat" list="nCats"></label>
    <datalist id="nCats">${[...new Set(st.recipientes.map(x => x.categoria).filter(Boolean))].map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <fieldset style="border:1px solid var(--line);border-radius:10px;padding:8px 12px;display:grid;gap:4px"><legend class="mut">¿Cómo se controla?</legend>
      <label class="row" style="font-weight:500"><input type="radio" name="nMed" value="PESO" checked style="width:20px;height:20px;min-height:auto"> Por peso, con la balanza (a granel, en recipiente)</label>
      <label class="row" style="font-weight:500"><input type="radio" name="nMed" value="UNIDADES" style="width:20px;height:20px;min-height:auto"> Por unidades, contando (accesorios, productos unitarios)</label></fieldset>
    <div id="nCap" style="display:grid;gap:10px"></div>
    <button id="nOk" disabled>Guardar</button>`, { alCerrar: () => cap.destruir() });
  cap = capturador(v.el.querySelector('#nCap'));
  const unidades = () => v.el.querySelector('input[name="nMed"]:checked').value === 'UNIDADES';
  v.el.querySelectorAll('input[name="nMed"]').forEach(x => x.onchange = () => {
    v.el.querySelector('#nCap').classList.toggle('hidden', unidades());
    v.el.querySelector('#nOk').disabled = !unidades() && !cap.valor();
  });
  v.el.querySelector('#nCap').addEventListener('tara', () => { v.el.querySelector('#nOk').disabled = false; });
  v.el.querySelector('#nOk').onclick = async e => {
    const prod = v.el.querySelector('#nProd').value.trim();
    if (!prod) return aviso('Escriba el producto', 'bad');
    e.target.disabled = true;
    try {
      const datos = { producto: prod, sucursal_id: st.sucursal, orden: Number(v.el.querySelector('#nOrd').value), categoria: v.el.querySelector('#nCat').value.trim() };
      const r = await llamar('recipiente_crear', Object.assign(datos, unidades() ? { medida: 'UNIDADES' } : cap.valor()));
      v.cerrar(); aviso(`${r.recipiente.producto} registrado ✔ (código ${r.recipiente.id}).${esU(r.recipiente) ? ' Se contará por unidades.' : ' Imprima su etiqueta.'}`, 'ok', 6000); cargar();
    } catch (err) { e.target.disabled = false; manejarError(err); }
  };
}

function verificarTara(r) {
  let cap;
  const v = ventana(`Verificar tara · ${r.producto}`, `
    <p class="mut" style="margin:0">${esc(r.id)} · tara registrada <b>${g(r.tara_g)} g</b></p>
    <div id="vCap" style="display:grid;gap:10px"></div><div id="vRes"></div>`, { alCerrar: () => cap.destruir() });
  cap = capturador(v.el.querySelector('#vCap'));
  v.el.querySelector('#vCap').addEventListener('tara', async ev => {
    const res = v.el.querySelector('#vRes');
    try {
      const out = await llamar('tara_registrar', Object.assign({ recipiente_id: r.id }, ev.detail));
      if (out.resultado === 'VERIFICADA') { v.cerrar(); aviso(`Tara de ${r.id} verificada ✔ (diferencia ${g(out.diferencia_g)} g)`, 'ok'); cargar(); return; }
      res.innerHTML = `<div class="card" style="background:var(--warn-soft);border-color:#f0d28f;display:grid;gap:10px">
        <b>La tara medida (${g(out.tara_medida_g)} g) difiere ${g(out.diferencia_g)} g de la registrada (${g(out.tara_actual_g)} g).</b>
        ${esAdmin() ? `<p style="margin:0">Revise que el recipiente esté vacío, limpio y con su tapa habitual. Si es correcto, cambie la tara:</p>
          <label>Motivo del cambio<input id="vMot" placeholder="ej: se cambió la tapa"></label>
          <div class="row"><button class="danger" id="vCambiar">Cambiar tara a ${g(out.tara_medida_g)} g</button></div>`
          : '<p style="margin:0">Revise que el recipiente esté vacío y limpio, y vuelva a pesarlo. Si la diferencia continúa, <b>avise a administración</b>.</p>'}</div>`;
      const b = res.querySelector('#vCambiar');
      if (b) b.onclick = async () => {
        try {
          await llamar('tara_registrar', Object.assign({ recipiente_id: r.id, confirmar: true, motivo: res.querySelector('#vMot').value }, ev.detail));
          v.cerrar(); aviso(`Tara de ${r.id} cambiada ✔`, 'ok'); cargar();
        } catch (e) { manejarError(e); }
      };
    } catch (e) { manejarError(e); }
  });
}

/* ---------- carga masiva (carga inicial) ---------- */
function cargaMasiva() {
  const suc = (CC.catalogo.sucursales.find(x => x.id === st.sucursal) || {}).nombre || st.sucursal;
  let filas = [], h = null;
  const v = ventana('Carga masiva · ' + suc, `<div id="cmPaso"></div>`, { alCerrar: () => h && (bal.removeEventListener('peso', h), bal.removeEventListener('estado', h)) });
  v.el.firstElementChild.style.maxWidth = '920px';
  const cont = v.el.querySelector('#cmPaso');
  const paso1 = () => {
    cont.innerHTML = `<p style="margin:0">Pegue la lista de productos, <b>uno por línea</b>, en el orden del recorrido. Si ya conoce la tara, agréguela después de un punto y coma, ej: <code>Runtz; 138,4</code>. También acepta la columna "Para pegar" de la planilla de taras (<code>Producto; tara; grupo</code>). Para separar grupos también puede escribir una línea con <code>#</code>, ej: <code># Cannabis</code> y luego <code># Psilocibina</code>.</p>
      <p style="margin:6px 0 0">Productos <b>por unidades</b> (accesorios, unitarios: se cuentan, no se pesan): en vez de la tara escriba <code>u</code>, ej: <code>Encendedor; u; Accesorios</code>. Si toda una sección es por unidades, puede marcarlo en el paso siguiente.</p>
      <textarea id="cmTxt" style="min-height:220px;margin-top:10px" placeholder="AK-47\nAnubis x Sunset\nBubble Gum"></textarea>
      <button id="cmSig" style="margin-top:10px">Revisar lista</button>`;
    cont.querySelector('#cmSig').onclick = () => {
      let cat = '';
      filas = [];
      cont.querySelector('#cmTxt').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach(l => {
        if (l.startsWith('#')) { cat = l.replace(/^#+/, '').trim(); return; }
        const [prod, tara, grupo] = l.split(/\t|;/).map(x => x.trim());
        const u = /^u(nidades?)?$/i.test(tara || '');
        const n = tara && !u ? Number(tara.replace(',', '.')) : NaN;
        filas.push({ producto: prod, categoria: grupo || cat, tara_g: isNaN(n) ? '' : n, metodo: 'MANUAL', medida: u ? 'UNIDADES' : 'PESO' });
      });
      if (!filas.length) return aviso('Pegue al menos un producto', 'bad');
      paso2();
    };
  };
  const valida = f => f.producto && (f.medida === 'UNIDADES' || (f.tara_g !== '' && Number(f.tara_g) >= 50 && Number(f.tara_g) <= 400));
  const paso2 = () => {
    cont.innerHTML = `<p style="margin:0">Registre la tara de cada recipiente <b>vacío</b>: escríbala o ponga el recipiente vacío en la balanza y toque <b>Balanza</b> en su fila. Marque <b>Unidades</b> en los productos que se cuentan (no llevan tara).</p>
      <div class="row" style="margin:10px 0"><span class="chip" id="cmPeso">Balanza: —</span>${bal.conectada ? '' : '<button class="sm" id="cmCon">Conectar balanza</button>'}</div>
      <div class="scroll"><table><thead><tr><th>#</th><th>Producto</th><th>Grupo</th><th>Unidades</th><th>Tara (g)</th><th></th><th></th></tr></thead><tbody id="cmT"></tbody></table></div>
      <p id="cmMsg" class="mut"></p>
      <div class="row"><button id="cmOk"></button><button class="sec" id="cmAtras">Volver a la lista</button></div>`;
    const tb = cont.querySelector('#cmT');
    const pintarFilas = () => {
      tb.innerHTML = filas.map((f, i) => `<tr data-i="${i}"><td>${i + 1}</td>
        <td><input data-k="producto" value="${esc(f.producto)}" style="width:100%;min-width:160px"></td>
        <td class="mut">${esc(f.categoria || '—')}</td>
        <td><input data-k="medida" type="checkbox" ${f.medida === 'UNIDADES' ? 'checked' : ''} aria-label="Se cuenta por unidades" style="width:22px;height:22px;min-height:auto"></td>
        ${f.medida === 'UNIDADES' ? '<td colspan="2" class="mut">se cuenta, sin tara</td>' : `<td><input data-k="tara_g" type="number" step="0.01" inputmode="decimal" value="${f.tara_g === '' ? '' : f.tara_g}" style="width:120px;${f.tara_g !== '' && !valida(f) ? 'border-color:var(--bad)' : ''}"></td>
        <td><button class="sm ok" data-cap>Balanza</button> ${f.metodo === 'BLUETOOTH' ? '<span class="tag ok">balanza</span>' : f.tara_g !== '' ? '<span class="tag warn">manual</span>' : ''}</td>`}
        <td><button class="sm sec" data-del aria-label="Quitar">✕</button></td></tr>`).join('');
      estado();
    };
    const estado = () => {
      const ok = filas.filter(valida).length;
      const b = cont.querySelector('#cmOk'); b.textContent = `Crear ${filas.length} productos`; b.disabled = ok !== filas.length;
      cont.querySelector('#cmMsg').textContent = ok === filas.length ? 'Todo listo.' : `Faltan ${filas.length - ok} taras válidas (entre 50 y 400 g).`;
    };
    tb.addEventListener('input', e => {
      const tr = e.target.closest('tr'), f = filas[+tr.dataset.i], k = e.target.dataset.k;
      if (k === 'producto') f.producto = e.target.value.trim();
      if (k === 'medida') { f.medida = e.target.checked ? 'UNIDADES' : 'PESO'; pintarFilas(); return; }
      if (k === 'tara_g') { f.tara_g = e.target.value === '' ? '' : Number(e.target.value); f.metodo = 'MANUAL'; f.paquete_hex = ''; e.target.style.borderColor = f.tara_g !== '' && !valida(f) ? 'var(--bad)' : ''; }
      estado();
    });
    tb.addEventListener('click', e => {
      const tr = e.target.closest('tr'); if (!tr) return;
      const i = +tr.dataset.i;
      if (e.target.closest('[data-del]')) { filas.splice(i, 1); pintarFilas(); return; }
      if (e.target.closest('[data-cap]')) {
        const u = bal.ultimo;
        if (!u) return aviso('Conecte la balanza', 'bad');
        if (!u.estable) return aviso('Espere a que el peso esté estable', 'warn');
        if (u.negativo || u.g < 50) return aviso('Ponga el recipiente vacío en la balanza', 'warn');
        Object.assign(filas[i], { tara_g: u.g, metodo: 'BLUETOOTH', paquete_hex: u.hex });
        pintarFilas();
        const sig = tb.querySelector(`tr[data-i="${i + 1}"] [data-cap]`); if (sig) sig.focus();
      }
    });
    h = () => { const c = cont.querySelector('#cmPeso'); if (!c) return; const u = bal.ultimo;
      c.textContent = u ? `Balanza: ${g(u.g)} g ${u.estable ? '✔ estable' : '… midiendo'}` : 'Balanza: —'; c.className = 'chip ' + (u && u.estable && u.g >= 50 ? 'ok' : u ? 'warn' : ''); };
    bal.addEventListener('peso', h); bal.addEventListener('estado', h); h();
    const cb = cont.querySelector('#cmCon'); if (cb) cb.onclick = async () => { if (await bal.conectar()) cb.remove(); };
    cont.querySelector('#cmAtras').onclick = paso1;
    cont.querySelector('#cmOk').onclick = async e => {
      e.target.disabled = true;
      try {
        const r = await llamar('recipientes_cargar', { sucursal_id: st.sucursal, items: filas });
        v.cerrar(); aviso(`${r.creados.length} productos creados ✔ Ya puede imprimir las etiquetas.`, 'ok', 6000); cargar();
      } catch (err) { e.target.disabled = false; cont.querySelector('#cmMsg').textContent = err.message; aviso('No se creó ninguno: revise los errores', 'bad'); }
    };
    pintarFilas();
  };
  paso1();
}

function editarRecipiente(r) {
  const v = ventana(`Editar · ${r.producto}`, `
    <label>Producto<input id="eProd" value="${esc(r.producto)}"></label>
    <label>Posición en el recorrido<input id="eOrd" type="number" min="1" value="${esc(r.orden)}"></label>
    <label>Grupo (ej: Cannabis, Psilocibina)<input id="eCat" value="${esc(r.categoria || '')}" list="cats"></label>
    <datalist id="cats">${[...new Set(st.recipientes.map(x => x.categoria).filter(Boolean))].map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <p class="mut" style="margin:0">La tara no se edita aquí: use "Verificar tara", que guarda el historial.</p>
    <div class="row spread"><button id="eOk">Guardar</button>
    <button class="${r.activo ? 'danger' : 'ok'}" id="eAct">${r.activo ? 'Desactivar recipiente' : 'Reactivar recipiente'}</button></div>`);
  v.el.querySelector('#eOk').onclick = async () => {
    try { await llamar('recipiente_editar', { id: r.id, producto: v.el.querySelector('#eProd').value, orden: Number(v.el.querySelector('#eOrd').value), categoria: v.el.querySelector('#eCat').value }); v.cerrar(); aviso('Guardado ✔', 'ok'); cargar(); }
    catch (e) { manejarError(e); }
  };
  v.el.querySelector('#eAct').onclick = async () => {
    if (r.activo && !(await confirmar('Desactivar ' + r.id, 'Dejará de aparecer en los pesajes. Su historial se conserva.', { si: 'Desactivar', peligro: true }))) return;
    try { await llamar('recipiente_editar', { id: r.id, activo: !r.activo }); v.cerrar(); aviso('Listo ✔', 'ok'); cargar(); }
    catch (e) { manejarError(e); }
  };
}

async function verHistorial(r) {
  const v = ventana(`Historial de tara · ${r.producto}`, '<p class="mut">Cargando…</p>');
  try {
    const h = (await llamar('historial_taras', { recipiente_id: r.id })).historial;
    v.el.querySelector('div').lastElementChild.outerHTML = `<div class="scroll"><table class="stack"><thead><tr><th>Fecha</th><th>Tipo</th><th class="num">Anterior</th><th class="num">Nueva</th><th>Método</th><th>Quién</th><th>Detalle</th></tr></thead><tbody>
      ${h.map(x => `<tr><td data-l="Fecha">${fecha(x.fecha)}</td><td data-l="Tipo"><span class="tag ${x.tipo === 'CAMBIO' ? 'warn' : x.tipo === 'VERIFICACION' ? 'ok' : ''}">${esc(x.tipo)}</span></td>
        <td data-l="Anterior" class="num">${g(x.tara_anterior_g)}</td><td data-l="Nueva" class="num">${g(x.tara_nueva_g)}</td>
        <td data-l="Método">${x.metodo === 'MANUAL' ? '<span class="tag warn">MANUAL</span>' : 'Bluetooth'}</td><td data-l="Quién">${esc(x.trabajadora)}</td><td data-l="Detalle">${esc(x.motivo)}</td></tr>`).join('')}</tbody></table></div>`;
  } catch (e) { v.cerrar(); manejarError(e); }
}

function imprimirEtiquetas() {
  const lista = st.recipientes.filter(r => r.activo);
    // Etiqueta: el producto es lo principal; código y tara van muy pequeños (uso interno)
  $('#etiquetas').innerHTML = lista.map(r => `<div class="etq"><span class="marca">Club California</span><span class="prod">${esc(r.producto)}</span><span class="cod">${esc(r.id)} · ${esU(r) ? 'por unidades' : 'tara ' + g(r.tara_g) + ' g'}</span></div>`).join('');
  window.print();
}

/* ---------- trabajadoras (administración) ---------- */
function pintarTrabajadoras() {
  const v = $('#vista'), sucNom = id => (CC.catalogo.sucursales.find(s => s.id === id) || {}).nombre || id;
  v.innerHTML = `<div class="row spread" style="margin-bottom:12px"><h2>Trabajadoras</h2><button id="tNueva">+ Nueva trabajadora</button></div>
    <div class="scroll"><table class="stack"><thead><tr><th>Nombre</th><th>Sucursales</th><th>Rol</th><th>Estado</th><th></th></tr></thead><tbody>
    ${st.trabajadoras.map(t => `<tr class="${t.activa ? '' : 'inactivo'}" data-id="${esc(t.id)}"><td data-l="Nombre"><b>${esc(t.nombre)}</b></td>
      <td data-l="Sucursales">${t.sucursales.map(sucNom).map(esc).join(', ')}</td><td data-l="Rol">${t.rol === 'ADMIN' ? 'Administración' : 'Trabajadora'}</td>
      <td data-l="Estado">${t.activa ? '<span class="tag ok">activa</span>' : '<span class="tag">inactiva</span>'}</td>
      <td><button class="sm sec" data-ed>Editar</button></td></tr>`).join('')}</tbody></table></div>`;
  $('#tNueva').onclick = () => editarTrabajadora(null);
  v.querySelector('tbody').onclick = e => { const b = e.target.closest('[data-ed]'); if (b) editarTrabajadora(st.trabajadoras.find(t => t.id === b.closest('tr').dataset.id)); };
}

function editarTrabajadora(t) {
  const nueva = !t;
  t = t || { nombre: '', sucursales: [st.sucursal], rol: 'TRABAJADORA', activa: true };
  const v = ventana(nueva ? 'Nueva trabajadora' : 'Editar · ' + t.nombre, `
    <label>Nombre<input id="wNom" value="${esc(t.nombre)}"></label>
    <fieldset style="border:1px solid var(--line);border-radius:10px"><legend class="mut">Sucursales</legend>
      ${CC.catalogo.sucursales.map(s => `<label class="row" style="font-weight:500"><input type="checkbox" value="${esc(s.id)}" ${t.sucursales.includes(s.id) ? 'checked' : ''} style="min-height:auto;width:20px;height:20px"> ${esc(s.nombre)}</label>`).join('')}</fieldset>
    <label>Rol<select id="wRol"><option value="TRABAJADORA">Trabajadora</option><option value="ADMIN" ${t.rol === 'ADMIN' ? 'selected' : ''}>Administración</option></select></label>
    <label>${nueva ? 'PIN inicial (4 dígitos)' : 'Nuevo PIN (dejar vacío para no cambiar)'}<input id="wPin" inputmode="numeric" maxlength="4"></label>
    <div class="row spread"><button id="wOk">Guardar</button>${nueva ? '' : `<button class="${t.activa ? 'danger' : 'ok'}" id="wAct">${t.activa ? 'Desactivar' : 'Reactivar'}</button>`}</div>`);
  const datos = () => ({ id: t.id, nombre: v.el.querySelector('#wNom').value, rol: v.el.querySelector('#wRol').value,
    sucursales: [...v.el.querySelectorAll('fieldset input:checked')].map(i => i.value), pin: v.el.querySelector('#wPin').value });
  v.el.querySelector('#wOk').onclick = async () => {
    try { await llamar('trabajadora_guardar', datos()); v.cerrar(); aviso('Guardado ✔', 'ok'); cargar(); } catch (e) { manejarError(e); }
  };
  const a = v.el.querySelector('#wAct');
  if (a) a.onclick = async () => { try { await llamar('trabajadora_guardar', { id: t.id, activa: !t.activa }); v.cerrar(); aviso('Listo ✔', 'ok'); cargar(); } catch (e) { manejarError(e); } };
}

iniciar();
})();
