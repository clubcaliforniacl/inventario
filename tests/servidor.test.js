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
  assert.ok(v.ok, v.error); assert.ok(v.corte, 'Daniel ve con corte');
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
