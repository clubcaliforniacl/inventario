/**
 * Pruebas del servidor (apps-script/Code.js) con el simulador js/gas-mock.js.
 * Uso: node --test tests/   (no necesita internet ni cuenta de Google)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const G = require('../js/gas-mock.js');
Logger.log = () => {};   // sin ruido en las pruebas
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '../apps-script/Code.js'), 'utf8'), { filename: 'Code.js' });

const IDS = { felipe: 'TD602D5', daniel: 'TAE3C83', trab: 'TPRUEBA' };
let TOKEN;
function iniciar() {
  G.reset(); ScriptApp.relojes.length = 0;
  setup();
  TOKEN = PropertiesService.getScriptProperties().getProperty('TOKEN_EQUIPO');
  const t = (id, nombre, rol) => agregar_('Trabajadoras', { id, nombre, pin_hash: hashPin_(id, '1111'), sucursales: 'VIT', rol, activa: true, fecha_registro: new Date() });
  t(IDS.felipe, 'Felipe', 'ADMIN'); t(IDS.daniel, 'Daniel', 'ADMIN'); t(IDS.trab, 'Trabajadora', 'TRABAJADORA');
}
const pedir = (accion, datos, cred) => G.call(Object.assign({ accion, token: TOKEN, datos: datos || {} }, cred || {}));
const entrar = id => { const r = pedir('login', {}, { usuario: id, pin: '1111' }); assert.ok(r.ok, r.error); assert.ok(r.sesion, 'debe entregar sesión'); return { usuario: id, sesion: r.sesion }; };

test('sin token del equipo no se atiende', () => {
  iniciar();
  const r = G.call({ accion: 'catalogo', token: 'MALO' });
  assert.equal(r.ok, false); assert.equal(r.codigo, 'TOKEN');
});

test('por dirección web solo ping; el resto se rechaza', () => {
  iniciar();
  assert.equal(G.get({ accion: 'ping', token: TOKEN }).ok, true);
  const r = G.get({ accion: 'login', token: TOKEN, usuario: IDS.felipe, pin: '1111' });
  assert.equal(r.ok, false); assert.equal(r.codigo, 'METODO');
});

test('el PIN se usa solo al entrar; después vale la sesión', () => {
  iniciar();
  const s = entrar(IDS.trab);
  assert.equal(pedir('recipientes_listar', {}, s).ok, true);
  assert.equal(pedir('recipientes_listar', {}, { usuario: IDS.trab, sesion: 'inventada' }).codigo, 'SESION');
  // la sesión de una persona no sirve para otra
  assert.equal(pedir('recipientes_listar', {}, { usuario: IDS.felipe, sesion: s.sesion }).codigo, 'SESION');
  // la sesión no queda guardada en claro
  const props = PropertiesService.getScriptProperties().getProperties();
  assert.ok(!Object.keys(props).some(k => k.includes(s.sesion)) && !Object.values(props).some(v => String(v).includes(s.sesion)));
});

test('la sesión vencida se rechaza', () => {
  iniciar();
  const s = entrar(IDS.trab), p = PropertiesService.getScriptProperties(), k = claveSesion_(s.sesion);
  p.setProperty(k, JSON.stringify({ u: IDS.trab, exp: Date.now() - 1000 }));
  assert.equal(pedir('recipientes_listar', {}, s).codigo, 'SESION');
});

test('0.24.0: solo Felipe puede mantener la sesión; Salir y cambiar el PIN la anulan', () => {
  iniciar();
  const P = PropertiesService.getScriptProperties();
  const login = (id, datos) => pedir('login', datos, { usuario: id, pin: '1111' });
  const dias = r => (JSON.parse(P.getProperty(claveSesion_(r.sesion))).exp - Date.now()) / 864e5;
  const f = login(IDS.felipe, { mantener: true }), f2 = login(IDS.felipe, { mantener: true });
  assert.equal(f.sesion_fija, true); assert.ok(dias(f) > 179 && dias(f) <= 180);
  const n = login(IDS.felipe, {}); assert.equal(n.sesion_fija, false); assert.ok(dias(n) < 1, 'sin marcar, dura como siempre');
  for (const id of [IDS.daniel, IDS.trab]) { const r = login(id, { mantener: true }); assert.equal(r.sesion_fija, false); assert.ok(dias(r) < 1); }
  const c = r => ({ usuario: IDS.felipe, sesion: r.sesion });
  assert.ok(pedir('salir', {}, c(f)).ok);
  assert.equal(pedir('recipientes_listar', {}, c(f)).codigo, 'SESION', 'salir la anula');
  assert.ok(pedir('recipientes_listar', {}, c(f2)).ok, 'el otro equipo sigue abierto');
  assert.ok(pedir('cambiar_pin', { pin_nuevo: '2222' }, c(n)).ok);
  assert.equal(pedir('recipientes_listar', {}, c(f2)).codigo, 'SESION', 'cambiar el PIN cierra los demás equipos');
});

test('0.25.0: últimos ingresos: quién, cuándo y equipo; solo los ve Felipe', () => {
  iniciar();
  const P = PropertiesService.getScriptProperties(), H = 36e5;
  P.deleteProperty('INGRESOS');
  const t1 = Date.now() - 10 * H, t2 = Date.now() - H;
  P.setProperty('SES_a', JSON.stringify({ u: IDS.daniel, exp: t1 + 20 * H })); P.setProperty('SES_b', JSON.stringify({ u: IDS.felipe, exp: t2 + 180 * 24 * H }));
  ingresosIniciales_(); ingresosIniciales_();
  assert.deepEqual(ingresos_(), [{ t: t1, u: IDS.daniel }, { t: t2, u: IDS.felipe }], 'se deducen de las llaves, una sola vez');
  const r = pedir('login', { equipo: { tipo: 'iPhone', cod: 'AB12', pagina: 'Panel' } }, { usuario: IDS.daniel, pin: '1111' });
  assert.ok(r.ok); pedir('login', { equipo: { tipo: '<b>', cod: '"><x' } }, { usuario: IDS.trab, pin: '1111' });
  const f = entrar(IDS.felipe), d = { usuario: IDS.daniel, sesion: r.sesion };
  for (const a of ['ingresos_ver', 'equipo_nombrar']) assert.equal(pedir(a, { cod: 'AB12', nombre: 'x' }, d).codigo, 'PERMISO');
  assert.ok(pedir('equipo_nombrar', { cod: 'AB12', nombre: 'iPhone de Daniel' }, f).ok);
  const xs = pedir('ingresos_ver', {}, f).ingresos;
  assert.equal(xs.length, 5); assert.equal(xs[0].nombre, 'Felipe');
  assert.deepEqual([xs[1].tipo, xs[1].cod], ['', ''], 'lo que no es válido no se guarda');
  assert.deepEqual([xs[2].nombre, xs[2].tipo, xs[2].cod, xs[2].pagina, xs[2].equipo], ['Daniel', 'iPhone', 'AB12', 'Panel', 'iPhone de Daniel']);
  for (let i = 0; i < 70; i++) registrarIngreso_(IDS.trab, { tipo: 'Android', cod: 'ZZ99', pagina: 'Recipientes' });
  assert.equal(ingresos_().length, 60); assert.ok(P.getProperty('INGRESOS').length < 9000, 'cabe en una propiedad');
});

test('PIN incorrecto: 5 intentos bloquean y queda en auditoría; administración desbloquea', () => {
  iniciar();
  for (let i = 0; i < 5; i++) assert.equal(pedir('login', {}, { usuario: IDS.trab, pin: '9999' }).codigo, 'PIN');
  assert.equal(pedir('login', {}, { usuario: IDS.trab, pin: '1111' }).codigo, 'BLOQUEO', 'bloqueada aunque ahora acierte');
  assert.ok(tabla_('Auditoria').some(a => a.accion === 'PIN_BLOQUEO' && a.usuario === IDS.trab));
  const adm = entrar(IDS.felipe);
  const est = pedir('panel_datos', {}, adm);
  assert.ok(est.ok, est.error);
  assert.ok(est.sistema.bloqueados.some(b => b.id === IDS.trab));
  assert.equal(pedir('pin_desbloquear', { id: IDS.trab }, adm).ok, true);
  assert.equal(pedir('login', {}, { usuario: IDS.trab, pin: '1111' }).ok, true);
});

test('una trabajadora no puede desbloquear ni ver el efectivo', () => {
  iniciar();
  const s = entrar(IDS.trab);
  assert.equal(pedir('pin_desbloquear', { id: IDS.felipe }, s).codigo, 'PERMISO');
  assert.equal(pedir('caja_ver', { sucursal_id: 'VIT' }, s).codigo, 'PERMISO');
  assert.equal(pedir('caja_retiro', { id: 'x', sucursal_id: 'VIT', monto: 1000, retirado_por: IDS.trab }, s).codigo, 'PERMISO');
});

test('efectivo: Daniel ve y registra retiros, pero no anula; Felipe sí', () => {
  iniciar();
  const d = entrar(IDS.daniel), f = entrar(IDS.felipe);
  const v = pedir('caja_ver', { sucursal_id: 'VIT', al_momento: true }, d);
  assert.ok(v.ok, v.error); assert.equal(v.corte, '', 'Daniel ve en tiempo real (0.22.1)');
  assert.equal(pedir('caja_retiro', { id: 'r1', sucursal_id: 'VIT', monto: 5000, retirado_por: IDS.daniel }, d).ok, true);
  assert.equal(pedir('caja_anular', { id: 'r1', motivo: 'prueba' }, d).codigo, 'PERMISO');
  assert.equal(pedir('caja_corregir', { id: 'r1', billetes: 1, monedas: 0, motivo: 'x' }, d).codigo, 'PERMISO');
  const vf = pedir('caja_ver', { sucursal_id: 'VIT' }, f);
  assert.ok(vf.ok, vf.error); assert.equal(vf.corte, '', 'Felipe ve sin corte');
  assert.equal(pedir('caja_anular', { id: 'r1', motivo: 'prueba' }, f).ok, true);
});

test('cambiar el PIN cierra las otras sesiones de esa persona', () => {
  iniciar();
  const a = entrar(IDS.trab), b = entrar(IDS.trab);
  assert.equal(pedir('cambiar_pin', { pin_nuevo: '2222' }, a).ok, true);
  assert.equal(pedir('recipientes_listar', {}, a).ok, true, 'la sesión que cambió sigue');
  assert.equal(pedir('recipientes_listar', {}, b).codigo, 'SESION', 'la otra se cierra');
  assert.equal(pedir('login', {}, { usuario: IDS.trab, pin: '2222' }).ok, true);
});

test('desactivar a una persona la saca de inmediato', () => {
  iniciar();
  const s = entrar(IDS.trab), f = entrar(IDS.felipe);
  const r = pedir('trabajadora_guardar', { id: IDS.trab, activa: false }, f);
  assert.ok(r.ok, r.error);
  assert.equal(pedir('recipientes_listar', {}, s).codigo, 'SESION');
});

test('turno completo: iniciar, pesar, contar, terminar; sin duplicados ni pesajes tardíos', () => {
  iniciar();
  const s = entrar(IDS.trab), f = entrar(IDS.felipe);
  const rec = pedir('recipiente_crear', { producto: 'Cepa prueba', sucursal_id: 'VIT', tara_g: 100, categoria: 'Flores' }, f);
  assert.ok(rec.ok, rec.error);
  const pid = 'proc-1';
  assert.ok(pedir('procedimiento_iniciar', { id: pid, sucursal_id: 'VIT', tipo: 'APERTURA', turno: 'AM' }, s).ok);
  const pes = { id: 'p1', procedimiento_id: pid, recipiente_id: rec.recipiente.id, bruto_g: 150.5, metodo: 'BLUETOOTH', fecha_hora: new Date().toISOString() };
  const r1 = pedir('pesajes_guardar', { pesajes: [pes] }, s); assert.ok(r1.ok, r1.error);
  assert.equal(r1.resultados[0].neto_g, 50.5);
  assert.equal(pedir('pesajes_guardar', { pesajes: [pes] }, s).resultados[0].duplicado, true, 'un reenvío no duplica');
  assert.ok(pedir('caja_contar', { id: 'c1', procedimiento_id: pid, billetes: 10000, monedas: 500, fecha_hora: new Date().toISOString() }, s).ok);
  const t = pedir('procedimiento_terminar', { id: pid }, s); assert.ok(t.ok, t.error);
  assert.equal(t.procedimiento.estado, 'COMPLETO');
  const tarde = pedir('pesajes_guardar', { pesajes: [Object.assign({}, pes, { id: 'p2' })] }, s);
  assert.equal(tarde.ok, false, 'no se pesa en un procedimiento terminado');
  assert.equal(tabla_('Pesajes').length, 1);
});

test('respaldo diario: copia todas las hojas, reusa la copia del día y crea su reloj', () => {
  iniciar();
  const s = entrar(IDS.trab);
  assert.ok(ScriptApp.relojes.includes('respaldoInventario'), 'reloj creado tras la primera petición');
  const a = respaldoInventario(), b = respaldoInventario();
  assert.equal(a.copia, b.copia);
  const copias = Object.values(G.copias());
  assert.equal(copias.length, 1, 'misma copia, no una nueva cada vez');
  assert.ok(copias[0].hojas.Trabajadoras.length >= 4 && copias[0].hojas.Pesajes, 'contiene las hojas');
  const est = estadoSistema_(); assert.equal(est.respaldo.copia, a.copia);
  void s;
});

test('cambio de versión: respaldo antes de migrar columnas', () => {
  iniciar();
  PropertiesService.getScriptProperties().setProperty('ESQUEMA_VER', '0.0.1');
  entrar(IDS.trab);
  assert.ok(Object.values(G.copias()).some(c => c.nombre.includes('Antes de actualizar')));
});

test('compatibilidad: registros en cola de la versión anterior (con PIN) se siguen aceptando', () => {
  iniciar();
  const r = pedir('recipientes_listar', {}, { usuario: IDS.trab, pin: '1111' });
  assert.equal(r.ok, true);
});

test('traspaso con PIN equivocado de la segunda persona: cuenta el fallo sin trabar el bloqueo', () => {
  iniciar();
  const s = entrar(IDS.trab);
  assert.ok(pedir('procedimiento_iniciar', { id: 'c0', sucursal_id: 'VIT', tipo: 'CIERRE', turno: 'AM' }, s).ok);
  const fin = pedir('procedimiento_terminar', { id: 'c0' }, s); assert.ok(fin.ok, fin.error);
  const r = pedir('procedimiento_traspasar', { id: 't1', sucursal_id: 'VIT', tipo: 'APERTURA', turno: 'AM', co_trabajadora_id: IDS.felipe, co_pin: '0000' }, s);
  assert.equal(r.ok, false);
  assert.ok(!/anidado/i.test(r.error), r.error);
  assert.equal(LockService.tomado, false, 'el bloqueo quedó libre');
  assert.equal(JSON.parse(PropertiesService.getScriptProperties().getProperty('FALLOS_' + IDS.felipe)).n, 1);
});

test('la respuesta del login no trae el resumen del PIN', () => {
  iniciar();
  const r = pedir('login', {}, { usuario: IDS.trab, pin: '1111' });
  assert.ok(!JSON.stringify(r).includes('pin_hash'));
});

test('borrar un procedimiento guarda la copia sin soltar el bloqueo a mitad de la acción', () => {
  iniciar();
  const s = entrar(IDS.trab), f = entrar(IDS.felipe);
  assert.ok(pedir('procedimiento_iniciar', { id: 'b1', sucursal_id: 'VIT', tipo: 'APERTURA', turno: 'AM' }, s).ok);
  const r = pedir('procedimiento_borrar', { id: 'b1', motivo: 'prueba' }, f);
  assert.ok(r.ok, r.error);
  assert.ok(tabla_('Borrados').length >= 1);
  assert.equal(LockService.tomado, false);
});

test('0.21.1: el Panel carga sin tomar el candado (no detiene a las tablets)', () => {
  iniciar();
  const s = entrar(IDS.felipe);
  LockService.tomado = true;   // otra petición está guardando un pesaje
  try {
    const r = pedir('panel_datos', {}, s);
    assert.ok(r.ok, r.error);
    assert.ok(Array.isArray(r.trabajadoras) && r.trabajadoras.length >= 3);
    assert.equal(typeof r.tiempos_ms.total, 'number');
  } finally { LockService.tomado = false; }
  assert.equal(TABLAS_LECTURA_, null, 'la lectura en memoria se limpia al terminar');
});

test('0.22.0: avisos por correo: solo Felipe elige a quién; se validan los correos', () => {
  iniciar();
  const f = entrar(IDS.felipe), d = entrar(IDS.daniel);
  assert.equal(pedir('avisos_guardar', { para: 'a@b.cl' }, d).codigo, 'PERMISO');
  assert.equal(pedir('avisos_ver', {}, d).codigo, 'PERMISO');
  assert.equal(pedir('avisos_guardar', { para: 'no-es-correo' }, f).ok, false);
  const r = pedir('avisos_guardar', { para: 'Uno@Club.cl, dos@club.cl' }, f);
  assert.ok(r.ok, r.error); assert.deepEqual(r.para, ['uno@club.cl', 'dos@club.cl']);
  MailApp.enviados.length = 0;
  assert.ok(pedir('avisos_probar', {}, f).ok);
  assert.equal(MailApp.enviados.length, 1); assert.equal(MailApp.enviados[0].to, 'uno@club.cl,dos@club.cl');
  const au = tabla_('Auditoria').filter(a => a.accion === 'AVISO_CORREO');
  assert.ok(au.length && au.every(a => !/\$/.test(a.detalle)), 'Auditoría no guarda montos');
});

test('0.22.0: a las 9:30 avisa una sola vez si la apertura no se hizo', () => {
  iniciar();
  MailApp.enviados.length = 0;
  avisosAutomaticos_(new Date());   // sin destinatarios no hace nada
  assert.equal(MailApp.enviados.length, 0);
  PropertiesService.getScriptProperties().setProperty('AVISOS_PARA', JSON.stringify(['felipe@club.cl']));
  const hoy = fechaOp_(new Date()), a930 = new Date(hoy + 'T09:40:00-03:00'), antes = new Date(hoy + 'T09:10:00-03:00');
  avisosAutomaticos_(antes);
  assert.equal(MailApp.enviados.length, 0, 'antes de las 9:30 no avisa');
  avisosAutomaticos_(a930);
  const hayTurno = secuenciaDia_('VIT', hoy).length > 0;
  assert.equal(MailApp.enviados.length, hayTurno ? 1 : 0);
  if (hayTurno) assert.match(MailApp.enviados[0].subject, /Apertura .*no se ha hecho/);
  avisosAutomaticos_(new Date(a930.getTime() + 5 * 6e4));
  assert.equal(MailApp.enviados.length, hayTurno ? 1 : 0, 'no repite el mismo día');
});

test('0.22.0: stock: avisa lo nuevo una vez, y otra vez si pasa de poco a agotado', () => {
  iniciar();
  const revisar = x => { const n = novedadesStock_('VIT', x); guardarStockAvisado_('VIT', x); return n; };
  const a = revisar({ 'Cepa A': { estado: 'BAJO', stock: 3, unidad: 'g', producto: 'Cepa A' }, 'Cepa B': { estado: 'AGOTADO', stock: 0, unidad: 'g', producto: 'Cepa B' } });
  assert.equal(a.length, 2);
  assert.equal(revisar({ 'Cepa A': { estado: 'BAJO', stock: 2, unidad: 'g', producto: 'Cepa A' }, 'Cepa B': { estado: 'AGOTADO', stock: 0, unidad: 'g', producto: 'Cepa B' } }).length, 0);
  const c = revisar({ 'Cepa A': { estado: 'AGOTADO', stock: 0, unidad: 'g', producto: 'Cepa A' } });
  assert.deepEqual(c.map(x => x.nombre), ['Cepa A']);
  assert.equal(revisar({ 'Cepa B': { estado: 'BAJO', stock: 1, unidad: 'g', producto: 'Cepa B' } }).length, 1, 'repuesta y vuelve a bajar: aviso nuevo');
});

test('0.22.0: a las 9:30 avisa si el efectivo de la apertura no cuadra con el cierre anterior', () => {
  iniciar();
  const crmAntes = crmListo_;
  crmListo_ = () => true; global.crmEfectivo_ = () => [];   // sin ventas en efectivo entre el cierre y la apertura
  try {
    const hoy = fechaOp_(new Date()), ayer = fechaOp_(new Date(Date.now() - 864e5));
    const t = (f, h) => new Date(f + 'T' + h + ':00-03:00');
    agregar_('Procedimientos', { id: 'P1', sucursal_id: 'VIT', fecha_operacional: ayer, tipo: 'CIERRE', turno: 'PM', estado: 'COMPLETO', trabajadora_id: IDS.trab, inicio: t(ayer, '21:00'), fin: t(ayer, '21:30') });
    agregar_('Procedimientos', { id: 'P2', sucursal_id: 'VIT', fecha_operacional: hoy, tipo: 'APERTURA', turno: secuenciaDia_('VIT', hoy)[0] ? secuenciaDia_('VIT', hoy)[0][1] : 'AM', estado: 'COMPLETO', trabajadora_id: IDS.trab, inicio: t(hoy, '08:40'), fin: t(hoy, '09:00') });
    agregar_('Caja', { id: 'C1', fecha_hora: t(ayer, '21:20'), sucursal_id: 'VIT', procedimiento_id: 'P1', tipo: 'CONTEO', monto: 100000, billetes: 90000, monedas: 10000, trabajadora_id: IDS.trab, registrado: t(ayer, '21:20') });
    agregar_('Caja', { id: 'C2', fecha_hora: t(hoy, '08:50'), sucursal_id: 'VIT', procedimiento_id: 'P2', tipo: 'CONTEO', monto: 97000, billetes: 90000, monedas: 7000, trabajadora_id: IDS.trab, registrado: t(hoy, '08:50') });
    if (!secuenciaDia_('VIT', hoy).length) return;   // hoy sin turno: nada que revisar
    const a = soloLectura_(() => revisarCajaApertura_('VIT', hoy, t(hoy, '09:31')));
    assert.ok(a, 'debe avisar');
    assert.match(a.asunto, /faltan \$3\.000/);
    assert.match(a.texto, /Debería haber: \$100\.000/);
    agregar_('Caja', { id: 'C3', fecha_hora: t(hoy, '08:55'), sucursal_id: 'VIT', procedimiento_id: 'P2', tipo: 'CONTEO', monto: 100000, billetes: 90000, monedas: 10000, trabajadora_id: IDS.trab, anula_id: 'C2', motivo: 'recontado', registrado: t(hoy, '08:55') });
    assert.equal(soloLectura_(() => revisarCajaApertura_('VIT', hoy, t(hoy, '09:31'))), null, 'si cuadra, no avisa');
  } finally { crmListo_ = crmAntes; delete global.crmEfectivo_; }
});

test('0.22.1: Daniel ve el efectivo en tiempo real y registra retiros, pero no corrige ni anula', () => {
  iniciar();
  const d = entrar(IDS.daniel), hoy = fechaOp_(new Date());
  agregar_('Procedimientos', { id: 'P9', sucursal_id: 'VIT', fecha_operacional: hoy, tipo: 'APERTURA', turno: 'AM', estado: 'COMPLETO', trabajadora_id: IDS.trab, inicio: new Date(Date.now() - 2e5), fin: new Date(Date.now() - 1e5) });
  agregar_('Caja', { id: 'C9', fecha_hora: new Date(Date.now() - 6e4), sucursal_id: 'VIT', procedimiento_id: 'P9', tipo: 'CONTEO', monto: 5000, billetes: 5000, monedas: 0, trabajadora_id: IDS.trab, registrado: new Date() });
  const r = pedir('caja_ver', { sucursal_id: 'VIT', desde: hoy, hasta: hoy }, d);
  assert.ok(r.ok, r.error); assert.equal(r.corte, '', 'sin corte de las 22:30');
  assert.equal(r.conteos.length, 1, 've el conteo de recién');
  assert.ok(pedir('caja_retiro', { id: 'R9', sucursal_id: 'VIT', monto: 1000, retirado_por: IDS.daniel }, d).ok);
  assert.equal(pedir('caja_anular', { id: 'R9', motivo: 'x' }, d).codigo, 'PERMISO');
  assert.equal(pedir('caja_corregir', { id: 'C9', billetes: 1, monedas: 0, motivo: 'x' }, d).codigo, 'PERMISO');
});

test('0.23.0: «Se acabó» deja el producto en 0, sin alerta, por peso y por unidades', () => {
  iniciar();
  const s = entrar(IDS.trab), f = entrar(IDS.felipe);
  const g = pedir('recipiente_crear', { producto: 'Cepa vacía', sucursal_id: 'VIT', tara_g: 110, categoria: 'Flores' }, f).recipiente;
  const u = pedir('recipiente_crear', { producto: 'Papelillos', sucursal_id: 'VIT', medida: 'UNIDADES', categoria: 'Accesorios' }, f).recipiente;
  assert.ok(pedir('procedimiento_iniciar', { id: 'pa', sucursal_id: 'VIT', tipo: 'APERTURA', turno: 'AM' }, s).ok);
  const r = pedir('pesajes_guardar', { pesajes: [
    { id: 'a1', procedimiento_id: 'pa', recipiente_id: g.id, bruto_g: 110, metodo: 'AGOTADO', observacion: 'Se acabó' },
    { id: 'a2', procedimiento_id: 'pa', recipiente_id: u.id, bruto_g: 0, metodo: 'AGOTADO', observacion: 'Se acabó' }] }, s);
  assert.ok(r.ok, r.error);
  const ps = tabla_('Pesajes');
  assert.deepEqual(ps.map(x => [x.metodo, x.neto_g, x.alerta]), [['AGOTADO', 0, ''], ['AGOTADO', 0, '']]);
  assert.equal(ps[0].bruto_g, 110, 'el peso total es el del envase vacío');
});

test('0.26.0: «Se acabó» avisa para desactivar el recipiente; se quita al desactivar, dejar activo o si vuelve a haber', () => {
  iniciar();
  const s = entrar(IDS.trab), f = entrar(IDS.felipe), hoy = fechaOp_(new Date());
  const crear = p => pedir('recipiente_crear', { producto: p, sucursal_id: 'VIT', medida: 'UNIDADES', categoria: 'Accesorios' }, f).recipiente.id;
  const [a, b, c, z] = ['Uno', 'Dos', 'Tres', 'Cero contado'].map(crear);
  const ver = () => { const r = pedir('panel_datos', { desde: hoy, hasta: hoy }, f); assert.ok(r.ok, r.error); return r.agotados.map(x => x.recipiente_id).sort(); };
  const proc = (id, min) => agregar_('Procedimientos', { id, sucursal_id: 'VIT', fecha_operacional: hoy, tipo: 'APERTURA', turno: 'AM', estado: 'EN_CURSO', trabajadora_id: IDS.trab, inicio: new Date(Date.now() - min * 6e4) });
  const pesar = (id, p, r, n, metodo, mas) => { const x = pedir('pesajes_guardar', { pesajes: [Object.assign({ id, procedimiento_id: p, recipiente_id: r, bruto_g: n, metodo }, mas)] }, s); assert.ok(x.ok, x.error); };
  assert.deepEqual(ver(), []);
  proc('g1', 60);
  [a, b, c].forEach((r, i) => pesar('g1' + i, 'g1', r, 0, 'AGOTADO')); pesar('g1z', 'g1', z, 0, 'CONTEO');
  assert.deepEqual(ver(), [a, b, c].sort(), 'solo los marcados «Se acabó»');
  assert.equal(pedir('agotado_dejar', { pesaje_id: 'g10' }, s).codigo, 'PERMISO');
  assert.ok(pedir('recipiente_editar', { id: a, activo: false }, f).ok);
  assert.ok(pedir('agotado_dejar', { pesaje_id: 'g11' }, f).ok);
  assert.deepEqual(ver(), [c]);
  proc('g2', 30);
  pesar('g2b', 'g2', b, 0, 'AGOTADO'); assert.deepEqual(ver(), [c], 'marcado otra vez en 0: no insiste');
  pesar('g2c', 'g2', c, 5, 'CONTEO'); assert.deepEqual(ver(), [], 'volvió a haber');
  proc('g3', 10);
  pesar('g3b', 'g3', b, 4, 'CONTEO'); pesar('g3c', 'g3', c, 0, 'AGOTADO'); assert.deepEqual(ver(), [c]);
  pesar('g3c2', 'g3', c, 5, 'CONTEO', { reemplaza_id: 'g3c', motivo_correccion: 'Error' }); assert.deepEqual(ver(), [], 'corregido');
  proc('g4', 5);
  pesar('g4b', 'g4', b, 0, 'AGOTADO'); assert.deepEqual(ver(), [b], 'se acabó de nuevo: avisa otra vez');
  const rep = pedir('reposicion_registrar', { sucursal_id: 'VIT', items: [{ id: 'rx', recipiente_id: b, cantidad: 3 }] }, f);
  assert.ok(rep.ok, rep.error); assert.deepEqual(ver(), [], 'llegó más');
});

test('0.22.3: si el CRM responde, Efectivo no muestra «El CRM no está conectado»', () => {
  iniciar();
  const f = entrar(IDS.felipe), d = entrar(IDS.daniel), hoy = fechaOp_(new Date());
  agregar_('Procedimientos', { id: 'P8', sucursal_id: 'VIT', fecha_operacional: hoy, tipo: 'APERTURA', turno: 'AM', estado: 'COMPLETO', trabajadora_id: IDS.trab, inicio: new Date(Date.now() - 2e5), fin: new Date(Date.now() - 1e5) });
  agregar_('Caja', { id: 'C8', fecha_hora: new Date(Date.now() - 6e4), sucursal_id: 'VIT', procedimiento_id: 'P8', tipo: 'CONTEO', monto: 5000, billetes: 5000, monedas: 0, trabajadora_id: IDS.trab, registrado: new Date() });
  const crmAntes = crmListo_;
  try {
    crmListo_ = () => false;
    assert.equal(pedir('caja_ver', { sucursal_id: 'VIT', desde: hoy, hasta: hoy }, f).aviso, 'El CRM no está conectado');
    crmListo_ = () => true; global.crmEfectivo_ = () => [];
    for (const u of [f, d]) {
      const r = pedir('caja_ver', { sucursal_id: 'VIT', desde: hoy, hasta: hoy }, u);
      assert.ok(r.ok, r.error); assert.equal(r.aviso, '', 'sin aviso falso');
    }
    global.crmEfectivo_ = () => { throw new Error('HTTP 500'); };
    assert.equal(pedir('caja_ver', { sucursal_id: 'VIT', desde: hoy, hasta: hoy }, f).aviso, 'HTTP 500', 'el error real del CRM se muestra tal cual');
  } finally { crmListo_ = crmAntes; delete global.crmEfectivo_; }
});

test('0.22.2: stock: si el correo falla, se reintenta en la revisión siguiente', () => {
  iniciar();
  const antes = [stockCritico_, crmListo_, MailApp.sendEmail, revisarCajaApertura_], teniaMin = 'crmMinimos_' in global, min = global.crmMinimos_;
  const props = PropertiesService.getScriptProperties();
  props.setProperty('AVISOS_PARA', JSON.stringify(['felipe@club.cl']));
  stockCritico_ = suc => suc === 'VIT' ? { 'Cepa A': { estado: 'AGOTADO', stock: 0, unidad: 'g', producto: 'Cepa A' } } : {};
  crmListo_ = () => true; global.crmMinimos_ = () => ({}); revisarCajaApertura_ = () => null;
  const T = new Date(fechaOp_(new Date()) + 'T12:00:00-03:00'), mas = m => new Date(T.getTime() + m * 6e4);
  const deStock = () => MailApp.enviados.filter(e => /agotado/.test(e.subject)).length;
  try {
    MailApp.enviados.length = 0;
    MailApp.sendEmail = () => { throw new Error('sin permiso'); };
    avisosAutomaticos_(T);
    assert.equal(props.getProperty('AVISO_STOCK_VIT'), null, 'no queda como avisado');
    MailApp.sendEmail = antes[2];
    avisosAutomaticos_(mas(15)); assert.equal(deStock(), 1, 'se reintenta');
    avisosAutomaticos_(mas(30)); assert.equal(deStock(), 1, 'ya enviado: no repite');
  } finally { [stockCritico_, crmListo_, MailApp.sendEmail, revisarCajaApertura_] = antes; if (teniaMin) global.crmMinimos_ = min; else delete global.crmMinimos_; }
});

test('0.22.2: efectivo: tras avisar que falta la apertura, avisa también si el conteo no cuadra', () => {
  iniciar();
  const antes = [revisarCajaApertura_, crmListo_, tabla_];
  PropertiesService.getScriptProperties().setProperty('AVISOS_PARA', JSON.stringify(['felipe@club.cl']));
  crmListo_ = () => false;
  tabla_ = n => n === 'Sucursales' ? [{ id: 'VIT', nombre: 'Vitacura', activa: true }] : antes[2](n);
  let r = { provisorio: true, asunto: 'falta', texto: 'x' }, llamadas = 0;
  revisarCajaApertura_ = () => { llamadas++; return r; };
  const T = new Date(fechaOp_(new Date()) + 'T09:35:00-03:00'), en = m => avisosAutomaticos_(new Date(T.getTime() + m * 6e4));
  const asuntos = () => MailApp.enviados.map(e => e.subject.split(' · ')[1]);
  try {
    MailApp.enviados.length = 0;
    en(0); en(5); assert.deepEqual(asuntos(), ['falta'], 'lo provisorio se avisa una vez');
    r = { asunto: 'faltan $3.000', texto: 'x' };
    en(10); en(15); assert.deepEqual(asuntos(), ['falta', 'faltan $3.000']);
    assert.equal(llamadas, 3, 'con la diferencia avisada ya no se revisa más');
  } finally { [revisarCajaApertura_, crmListo_, tabla_] = antes; }
});

test('0.22.2: mientras falta el conteo de la apertura no se consulta el CRM; al contarse, sí, y avisa si no cuadra', () => {
  iniciar();
  const crmAntes = crmListo_; let llamadasCrm = 0;
  crmListo_ = () => true; global.crmEfectivo_ = () => { llamadasCrm++; return []; };
  try {
    const hoy = fechaOp_(new Date()), ayer = fechaOp_(new Date(Date.now() - 864e5)), sec = secuenciaDia_('VIT', hoy);
    if (!sec.length) return;
    const t = (f, h) => new Date(f + 'T' + h + ':00-03:00');
    PropertiesService.getScriptProperties().setProperty('AVISOS_PARA', JSON.stringify(['felipe@club.cl']));
    agregar_('Procedimientos', { id: 'Q1', sucursal_id: 'VIT', fecha_operacional: ayer, tipo: 'CIERRE', turno: 'PM', estado: 'COMPLETO', trabajadora_id: IDS.trab, inicio: t(ayer, '21:00'), fin: t(ayer, '21:30') });
    agregar_('Caja', { id: 'K1', fecha_hora: t(ayer, '21:20'), sucursal_id: 'VIT', procedimiento_id: 'Q1', tipo: 'CONTEO', monto: 50000, billetes: 50000, monedas: 0, trabajadora_id: IDS.trab, registrado: t(ayer, '21:20') });
    agregar_('Procedimientos', { id: 'Q2', sucursal_id: 'VIT', fecha_operacional: hoy, tipo: 'APERTURA', turno: sec[0][1], estado: 'EN_CURSO', trabajadora_id: IDS.trab, inicio: t(hoy, '09:20') });
    MailApp.enviados.length = 0;
    avisosAutomaticos_(t(hoy, '09:31')); avisosAutomaticos_(t(hoy, '09:36')); avisosAutomaticos_(t(hoy, '09:41'));
    assert.equal(llamadasCrm, 0, 'sin conteo no se consulta el CRM');
    assert.equal(MailApp.enviados.length, 1); assert.match(MailApp.enviados[0].subject, /falta contar/);
    agregar_('Caja', { id: 'K2', fecha_hora: t(hoy, '09:45'), sucursal_id: 'VIT', procedimiento_id: 'Q2', tipo: 'CONTEO', monto: 48000, billetes: 48000, monedas: 0, trabajadora_id: IDS.trab, registrado: t(hoy, '09:45') });
    avisosAutomaticos_(t(hoy, '09:46'));
    assert.ok(llamadasCrm >= 1);
    assert.equal(MailApp.enviados.length, 2); assert.match(MailApp.enviados[1].subject, /faltan \$2\.000/);
    const n = llamadasCrm; avisosAutomaticos_(t(hoy, '09:51'));
    assert.equal(llamadasCrm, n, 'ya avisado: no se revisa más ese día');
    assert.equal(MailApp.enviados.length, 2);
  } finally { crmListo_ = crmAntes; delete global.crmEfectivo_; }
});

/* ---------- 0.27.0: pedidos online y ventas con descuento en la comparación ---------- */
test('0.27.0: el nombre con descuento es el mismo producto; otros paréntesis no se tocan', () => {
  ['Pagoda Haze (-$8.500)', 'Pagoda Haze (-100%)', 'Pagoda Haze (regalo)', 'Pagoda Haze (-$8.500) (regalo)'].forEach(n => assert.equal(normNombre_(n), 'pagoda haze', n));
  assert.equal(normNombre_('Microdosis Booster 10 cápsulas (350mg)'), 'microdosis booster 10 capsulas 350mg');
  assert.equal(normNombre_('Cartridge MAD Labs (BHO)'), 'cartridge mad labs bho');
  assert.notEqual(normNombre_('Cuota de membresía (socio nuevo)'), normNombre_('Cuota de membresía (precio lista)'));
});

test('0.27.0: pedidos online: despachado, aún en el frasco, salido después; un faltante real sigue apareciendo', () => {
  const T = h => new Date('2027-01-05T' + h + ':00-03:00');
  const fila = (ini, fin, ped, mas = {}) => {
    const p = ped.map(x => ({ fecha: T(x[0]), salio: x[1] && T(x[1]), producto: 'Cepa', cantidad: x[2], total: 1000 * x[2], pedido: true }));
    const crm = { ventas: (mas.ventas || []).map(x => ({ fecha: T(x[0]), producto: 'Cepa', cantidad: x[1], total: 1 })).concat(p.filter(x => x.fecha > T('09:00'))), pedidos: p, pedidosDesde: T('00:00'), retiros: [], movimientos: [] };
    const inv = { items: [{ rec: { id: 'V', producto: 'Cepa', unidad: mas.u || 'g', activo: true }, ini: { v: ini, h: T('09:00') }, fin: { v: fin, h: T('15:00'), lim: T('15:30') }, repo: 0 }], desde: T('09:00'), hasta: T('15:00') };
    return contrasteArmar_(inv, crm, { contraste_tol_g: 2 }, false, mas.stock === undefined ? null : { stock: { cepa: mas.stock }, t: T('15:00'), origen: 'CIERRE' })[0];
  };
  let f = fila(50, 45.8, [['11:00', '12:00', 4]]);
  assert.equal(f.estado, 'OK'); assert.equal(f.vendido_crm, 4);
  f = fila(50, 49.9, [['14:50', null, 4]], { stock: 46 });
  assert.equal(f.estado, 'OK', 'separado en el CRM, todavía en el frasco'); assert.equal(f.vendido_crm, 0); assert.equal(f.stock_estado, 'OK');
  f = fila(50, 46, [['08:30', '10:00', 4]]);
  assert.equal(f.estado, 'OK', 'pedido de antes de la apertura que salió después'); assert.equal(f.vendido_crm, 4);
  f = fila(50, 40, [['11:00', '12:00', 4]]);
  assert.equal(f.estado, 'REVISAR'); assert.equal(f.diferencia, 6);
  f = fila(50, 40, [['08:30', '08:45', 10]]);
  assert.equal(f.diferencia, 10, 'un pedido que ya había salido no tapa un faltante');
  f = fila(50, 47, [['08:30', '10:00', 10]]);
  assert.equal(f.diferencia, 3, 'un pedido más grande que lo que falta no lo tapa');
  f = fila(100, 28, [['08:30', '10:00', 15]]);
  assert.equal(f.diferencia, 72, 'un pedido que explica solo una parte no achica el faltante');
  f = fila(50, 46, [['15:10', '15:20', 4]]);
  assert.equal(f.diferencia, 4, 'un pedido creado después del pesaje no explica lo que ya faltaba');
  f = fila(50, 46, [], { ventas: [['15:10', 4]] });
  assert.equal(f.venta_tarde, 4, 'la venta registrada tarde sigue igual');
});

test('0.28.0: desactivar varios recipientes a la vez: solo administración, todos o ninguno, sin repetir', () => {
  iniciar();
  const s = entrar(IDS.trab), f = entrar(IDS.felipe);
  const ids = ['Uno', 'Dos', 'Tres'].map(p => pedir('recipiente_crear', { producto: p, sucursal_id: 'VIT', medida: 'UNIDADES', categoria: 'Accesorios' }, f).recipiente.id);
  const activos = () => tabla_('Recipientes').filter(r => ids.includes(r.id) && verdad_(r.activo)).map(r => r.id);
  assert.equal(pedir('recipientes_desactivar', { ids }, s).codigo, 'PERMISO');
  assert.equal(pedir('recipientes_desactivar', { ids: [] }, f).ok, false);
  assert.equal(pedir('recipientes_desactivar', { ids: [ids[0], 'NO-EXISTE'] }, f).ok, false);
  assert.deepEqual(activos(), ids, 'si uno falla no cambia ninguno');
  const r = pedir('recipientes_desactivar', { ids: [ids[0], ids[1], ids[0]] }, f);
  assert.ok(r.ok, r.error); assert.equal(r.desactivados, 2);
  assert.deepEqual(activos(), [ids[2]]);
  assert.equal(pedir('recipientes_desactivar', { ids: [ids[0]] }, f).desactivados, 0, 'doble toque');
  assert.equal(tabla_('Auditoria').filter(a => a.accion === 'RECIPIENTE_EDITAR' && ids.some(i => String(a.detalle).startsWith(i))).length, 2);
});

test('0.29.0: stock de un producto inactivo: se reconoce, se reactiva al entrar y no se crea otro', () => {
  iniciar();
  const f = entrar(IDS.felipe), P = PropertiesService.getScriptProperties();
  const crear = (producto, mas) => pedir('recipiente_crear', Object.assign({ producto, sucursal_id: 'VIT', medida: 'UNIDADES', categoria: 'X' }, mas), f).recipiente.id;
  const hua = crear('Huautla', { medida: 'PESO', tara_g: 161.5 }), tut = crear('Tutankhamon', { medida: 'PESO', tara_g: 115.5 }), man = crear('Manual');
  const cono = crear('Cono viejo', { nombre_crm: 'Preroll RAW' }), rol = crear('Rolador', { nombre_crm: 'Preroll RAW' });
  assert.equal(pedir('recipientes_desactivar', { ids: [hua, tut, man, cono] }, f).desactivados, 4);
  const act = id => verdad_(buscar_('Recipientes', 'id', id).activo), hace = min => new Date(Date.now() - min * 6e4).toISOString();
  const previos = {}; ['crmMovimientos_', 'crmListo_', 'DIAS_MOV_CRM'].forEach(k => { previos[k] = globalThis[k]; });
  const movs = [
    { id: 'c1', fecha: hace(50), producto: 'Huautla', cantidad: 100, unidad: 'g', tipo: 'ingreso', nota: '' },
    { id: 'c2', fecha: hace(40), producto: 'Tutankhamon', cantidad: 0.7, unidad: 'g', tipo: 'retiro', nota: 'perdida' },
    { id: 'c3', fecha: hace(30), producto: 'Preroll RAW', cantidad: 5, unidad: 'un', tipo: 'ingreso', nota: '' },
    { id: 'c4', fecha: hace(20), producto: 'Producto nunca visto', cantidad: 1, unidad: 'un', tipo: 'ingreso', nota: '' }];
  try {
    globalThis.crmListo_ = () => true; globalThis.crmMovimientos_ = () => movs;
    const r = pedir('crm_movimientos', { sucursal_id: 'VIT' }, f); assert.ok(r.ok, r.error);
    const m = Object.fromEntries(r.pendientes.map(x => [x.id, x]));
    assert.deepEqual([m.c1.recipientes, m.c1.inactivo, m.c1.claro], [[hua], true, true]);
    assert.deepEqual([m.c2.recipientes, m.c2.inactivo, m.c2.claro], [[tut], true, false], 'una salida de algo inactivo no se aprueba sola');
    assert.deepEqual([m.c3.recipientes, m.c3.inactivo], [[rol], false], 'si hay uno activo, manda el activo');
    assert.deepEqual([m.c4.recipientes, m.c4.inactivo, m.c4.claro], [[], false, false]);
    const ok = pedir('crm_mov_resolver', { sucursal_id: 'VIT', items: [{ crm_id: 'c1', accion: 'APROBAR', recipiente_id: hua }, { crm_id: 'c2', accion: 'APROBAR', recipiente_id: tut }] }, f);
    assert.ok(ok.ok, ok.error); assert.deepEqual(ok.reactivados, ['Huautla']);
    assert.ok(act(hua)); assert.ok(!act(tut), 'la salida no lo reactiva');
    assert.equal(tabla_('Movimientos').find(x => x.crm_id === 'c1').cantidad, 100);
  } finally { Object.keys(previos).forEach(k => { if (previos[k] === undefined) delete globalThis[k]; else globalThis[k] = previos[k]; }); }
  const x = pedir('reposicion_registrar', { sucursal_id: 'VIT', items: [{ id: 'r1', recipiente_id: man, cantidad: 3 }] }, f);
  assert.ok(x.ok, x.error); assert.deepEqual(x.reactivados, ['Manual']); assert.ok(act(man));
  const n = tabla_('Recipientes').length, dup = pedir('recipiente_crear', { producto: 'tutankhamon', sucursal_id: 'VIT', medida: 'PESO', tara_g: 100 }, f);
  assert.equal(dup.ok, false); assert.match(dup.error, /inactivo/); assert.equal(tabla_('Recipientes').length, n);
});

test('0.29.2: 1, 2 y 3 de enero de 2027 con un solo turno en Vitacura; el lunes 4 vuelve a dos', () => {
  iniciar();
  const un = [['APERTURA', 'UNICO'], ['CIERRE', 'UNICO']];
  ['2027-01-01', '2027-01-02', '2027-01-03'].forEach(f => { assert.deepEqual(secuenciaDia_('VIT', f), un, f); assert.deepEqual(horasAutoCrm_('VIT', f), HORAS_AUTO_CRM.UNICO, f); });
  assert.equal(secuenciaDia_('VIT', '2027-01-04').length, 4);
  assert.deepEqual(secuenciaDia_('VIT', '2026-12-25'), []);
});
