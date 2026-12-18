/**
 * Club California · Inventario con balanza Bluetooth
 * Servidor Google Apps Script (Web App) + Google Sheets como base de datos.
 *
 * Instalación: ver docs/INSTALACION.md
 *  1. Crear una Hoja de cálculo → Extensiones → Apps Script → pegar este archivo.
 *  2. Ejecutar setup() una vez (crea hojas, token del equipo y PIN de administración: ver "Registro de ejecución").
 *  3. Implementar → Nueva implementación → Aplicación web · Ejecutar como: Yo · Acceso: Cualquier persona.
 *
 * Reglas:
 *  - Pesajes, HistorialTaras y Auditoria solo reciben filas nuevas (nunca se editan ni borran).
 *  - Toda petición trae el token del equipo; las acciones con datos personales traen usuario + PIN.
 */
var VERSION = '0.11.3';
var TZ = 'America/Santiago';

var ESQUEMA = {
  Sucursales: ['id', 'nombre', 'activa'],
  Turnos: ['sucursal_id', 'dia_semana', 'turnos'],
  Trabajadoras: ['id', 'nombre', 'pin_hash', 'sucursales', 'rol', 'activa', 'fecha_registro'],
  Recipientes: ['id', 'producto', 'sucursal_id', 'orden', 'tara_g', 'activo', 'fecha_registro', 'fecha_verif_tara', 'categoria',
    'medida'],  // 0.10.0: '' o PESO = se pesa (gramos) · UNIDADES = conteo manual (accesorios, unitarios)
  HistorialTaras: ['id', 'recipiente_id', 'fecha', 'tara_anterior_g', 'tara_nueva_g', 'metodo', 'tipo', 'motivo', 'trabajadora_id', 'paquete_hex'],
  Procedimientos: ['id', 'fecha_operacional', 'sucursal_id', 'turno', 'tipo', 'trabajadora_id', 'inicio', 'fin', 'duracion_min', 'estado', 'total_recipientes', 'pesados', 'manuales', 'alertas', 'observaciones',
    'sin_movimiento', 'traspaso_de', 'aprobado_por',  // columnas agregadas en 0.9.0 (al final, para no mover las existentes)
    'participantes', 'terminado_por'],                 // 0.10.0: procedimiento compartido (ej. administración pesa, la vendedora continúa)
  Pesajes: ['id', 'procedimiento_id', 'fecha_hora', 'sucursal_id', 'trabajadora_id', 'turno', 'tipo', 'recipiente_id', 'bruto_g', 'tara_g', 'neto_g', 'metodo', 'paquete_hex', 'alerta', 'observacion', 'reemplaza_id', 'motivo_correccion',
    'origen_id',   // 0.9.0: procedimiento del que se copió el valor (SIN_MOVIMIENTO / TRASPASO)
    'unidad'],     // 0.10.0: g (peso) o u (unidades: en neto_g va la cantidad contada, tara 0)
  Auditoria: ['fecha', 'usuario', 'accion', 'detalle'],
  // 0.11.0: entradas de stock (reposición) registradas por administración. Solo se agregan filas; anular = fila nueva con anula_id.
  Movimientos: ['id', 'fecha_hora', 'sucursal_id', 'recipiente_id', 'tipo', 'cantidad', 'unidad', 'trabajadora_id', 'observacion', 'anula_id', 'motivo_anulacion',
    'metodo', 'peso_antes_g', 'peso_despues_g'],  // 0.11.1: reposición pesada con la balanza (cantidad = después − antes)
  // Índice (se sobrescribe): último pesaje vigente por recipiente y el del procedimiento anterior, para comparar rápido
  Ultimos: ['recipiente_id', 'procedimiento_id', 'pesaje_id', 'fecha_hora', 'neto_g', 'tipo', 'turno', 'ant_procedimiento_id', 'ant_neto_g', 'ant_tipo', 'ant_turno', 'ant_fecha_hora'],
  Config: ['clave', 'valor']
};

var CONFIG_INICIAL = {
  tara_tolerancia_g: 0.3,         // diferencia aceptada al verificar una tara
  tara_min_g: 50, tara_max_g: 400, // rango razonable de taras
  apertura_vs_cierre_tol_g: 2,
  dif_alerta_pct: 30,
  traspaso_max_min: 120            // el traspaso de turno solo vale si el cierre terminó hace menos de esto
};

/* ====================== Instalación ====================== */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(TZ);
  Object.keys(ESQUEMA).forEach(function (nombre) {
    var sh = ss.getSheetByName(nombre) || ss.insertSheet(nombre);
    if (sh.getLastRow() === 0) {
      sh.appendRow(ESQUEMA[nombre]);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, ESQUEMA[nombre].length).setFontWeight('bold');
    }
  });
  migrarEsquema_();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('SAL')) props.setProperty('SAL', Utilities.getUuid());
  if (!props.getProperty('TOKEN_API')) props.setProperty('TOKEN_API', Utilities.getUuid().replace(/-/g, ''));
  if (!props.getProperty('TOKEN_EQUIPO')) props.setProperty('TOKEN_EQUIPO', Utilities.getUuid().slice(0, 8).toUpperCase());

  if (!tabla_('Sucursales').length) {
    agregar_('Sucursales', { id: 'VIT', nombre: 'Vitacura', activa: true });
    agregar_('Sucursales', { id: 'VDM', nombre: 'Viña del Mar', activa: false }); // en pausa: por ahora solo se trabaja en Vitacura (D-018)
    ['VIT', 'VDM'].forEach(function (s) {
      for (var d = 1; d <= 7; d++) agregar_('Turnos', { sucursal_id: s, dia_semana: d, turnos: d === 7 ? 'UNICO' : 'AM+PM' }); // 1=lunes … 7=domingo
    });
  }
  if (!tabla_('Config').length) {
    Object.keys(CONFIG_INICIAL).forEach(function (k) { agregar_('Config', { clave: k, valor: CONFIG_INICIAL[k] }); });
  }
  var msg = 'Token del equipo: ' + props.getProperty('TOKEN_EQUIPO') + ' · Token de API (solo lectura, para integraciones): ' + props.getProperty('TOKEN_API');
  if (!tabla_('Trabajadoras').some(function (t) { return t.rol === 'ADMIN'; })) {
    var pin = String(Math.floor(1000 + Math.random() * 9000));
    var id = 'T' + Utilities.getUuid().slice(0, 6).toUpperCase();
    agregar_('Trabajadoras', { id: id, nombre: 'Administración', pin_hash: hashPin_(id, pin), sucursales: 'VIT,VDM', rol: 'ADMIN', activa: true, fecha_registro: new Date() });
    msg += ' · Usuario "Administración", PIN inicial: ' + pin + ' (cámbielo en la app)';
  }
  Logger.log(msg);
  return msg;
}

/** Agrega al encabezado las columnas nuevas (siempre al final). No toca los datos. */
function migrarEsquema_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(ESQUEMA).forEach(function (nombre) {
    var sh = ss.getSheetByName(nombre);
    if (!sh) { sh = ss.insertSheet(nombre); }   // hoja nueva de una versión posterior (ej. Movimientos)
    if (sh.getLastRow() === 0) { sh.appendRow(ESQUEMA[nombre]); sh.setFrozenRows(1); sh.getRange(1, 1, 1, ESQUEMA[nombre].length).setFontWeight('bold'); return; }
    var cols = ESQUEMA[nombre], n = sh.getLastColumn();
    var actual = sh.getRange(1, 1, 1, Math.max(n, 1)).getValues()[0];
    for (var j = 0; j < cols.length; j++) if (actual[j] !== cols[j] && (j >= n || actual[j] === '')) sh.getRange(1, j + 1).setValue(cols[j]).setFontWeight('bold');
  });
  PropertiesService.getScriptProperties().setProperty('ESQUEMA_VER', VERSION);
}

/** Datos ficticios para la etapa de pruebas (8). No usar en producción. */
function cargarDatosDemo() {
  setup();
  var nombres = [['Christine', 'VIT'], ['Fernanda', 'VIT'], ['Francisca', 'VIT'], ['Javiera', 'VIT'], ['Gabriela', 'VDM']];
  nombres.forEach(function (n) {
    var id = 'T' + Utilities.getUuid().slice(0, 6).toUpperCase();
    agregar_('Trabajadoras', { id: id, nombre: n[0], pin_hash: hashPin_(id, '1234'), sucursales: n[1], rol: 'TRABAJADORA', activa: true, fecha_registro: new Date() });
  });
  // Vitacura con las taras reales; los productos sin tara no están disponibles y no se crean
  var orden = 0;
  Object.keys(PRODUCTOS_DEMO.VIT).forEach(function (cat) {
    PRODUCTOS_DEMO.VIT[cat].forEach(function (p) {
      if (TARAS_VIT[p]) crearRecipiente_({ producto: p, categoria: cat, sucursal_id: 'VIT', orden: ++orden, tara_g: TARAS_VIT[p], metodo: 'MANUAL' }, 'DEMO');
    });
  });
  return 'Datos demo cargados. PIN de trabajadoras demo: 1234';
}

// Listas reales entregadas por Club California (las taras de la demo son ficticias)
var PRODUCTOS_DEMO = {
  VIT: { Cannabis: ['AK-47', 'Anubis x Sunset', 'Bubble Gum', 'Black Jack', 'C. Neville Haze 2.0', 'Candy Ice', 'Caramelo', 'Cherry Punch',
    'Choco-Tangie', 'Gorila Sherbet', 'Honey Grapez', 'Jack Herer', 'Jamaica Dream', 'Jealousy 2.0', 'Killer Kush', 'London Marker', 'Low Cost',
    'MAC x Runtz', 'Myrtle Beach', 'Neon Marker', 'Papaya Zoap', 'Pagoda Haze', 'Rainbow Breath', 'Rainbow Saltz', 'Red Monster', 'Red Red Wine',
    'Runtz', 'Sin Nombre', 'Sprit Mimosa', 'Strawberry C.S.', 'SubZerdo', 'Tangie Zkittlez', 'Tropicana Poison', 'Tut x Cookies', 'Hojas Trim'],
    'Psilocibina': ['Huautla', 'Cambodian', 'Mckennaii'] },
  VDM: { Cannabis: ['2046', 'Banana Zkittlez', 'Candy Ice', 'Cantaloupe', 'Cherry Punch', 'Choco-Tangie', 'Fondo', 'Gelato', 'Gorila Sherbet', 'Honey Grapez',
    'Jack Herer', 'Jamaica Dream', 'Jealousy 2.0', 'London Marker', 'MAC x Runtz', 'Myrtle Beach', 'Neon Marker', 'C. Neville Haze 2.0', 'Orangesicle',
    'Pound Cake', 'Rainbow Saltz', 'Rainbow Breath', 'Red Monster', 'Red Red Wine', 'Runtz Muffin', 'Sin Nombre', 'Skywalker', 'SubZerdo',
    'Tangie Zkittlez', 'Tropicana Poison', 'Tutankamon', 'Wedding Cake', 'Material Pre Roll'] }
};

// Taras escritas en los envases de Vitacura (entregadas por Club California, 2026-12-16)
var TARAS_VIT = {
  'AK-47': 112.7, 'Anubis x Sunset': 111.5, 'Bubble Gum': 164.02, 'C. Neville Haze 2.0': 115.29, 'Candy Ice': 163.49, 'Caramelo': 112.72,
  'Choco-Tangie': 162.3, 'Honey Grapez': 162.5, 'Jack Herer': 114, 'Jamaica Dream': 115.5, 'Low Cost': 161.5, 'MAC x Runtz': 111.98,
  'Neon Marker': 111.82, 'Pagoda Haze': 113.23, 'Rainbow Breath': 113.32, 'Rainbow Saltz': 163.9, 'Red Monster': 114.84, 'Red Red Wine': 161.5,
  'Runtz': 161.45, 'Sprit Mimosa': 113.76, 'SubZerdo': 162.23, 'Tangie Zkittlez': 163.9, 'Tut x Cookies': 115.5,
  'Huautla': 161.5, 'Cambodian': 161.3, 'Mckennaii': 163.7
};

/* ====================== Entrada HTTP ====================== */

function doGet(e) {
  return responder_(manejar_(e && e.parameter ? e.parameter : {}));
}

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return responder_({ ok: false, error: 'JSON inválido' }); }
  return responder_(manejar_(req));
}

function responder_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

var ACCIONES = {
  // acción: [nivel requerido, función]  · nivel: EQUIPO (solo token) | USUARIO | ADMIN
  ping: ['EQUIPO', function () { return { version: VERSION, hora: iso_(new Date()) }; }],
  catalogo: ['EQUIPO', accCatalogo_],
  login: ['USUARIO', function (d, u) { return { usuario: publicoUsuario_(u) }; }],
  cambiar_pin: ['USUARIO', accCambiarPin_],
  recipientes_listar: ['USUARIO', accRecipientesListar_],
  recipiente_crear: ['ADMIN', function (d, u) { return { recipiente: crearRecipiente_(d, u.id) }; }],
  recipiente_editar: ['ADMIN', accRecipienteEditar_],
  recipientes_cargar: ['ADMIN', accRecipientesCargar_],
  tara_registrar: ['USUARIO', accTaraRegistrar_],
  historial_taras: ['USUARIO', accHistorialTaras_],
  trabajadoras_listar: ['ADMIN', function () { return { trabajadoras: tabla_('Trabajadoras').map(publicoUsuario_) }; }],
  trabajadora_guardar: ['ADMIN', accTrabajadoraGuardar_],
  procedimiento_estado: ['USUARIO', accProcEstado_],
  procedimiento_iniciar: ['USUARIO', accProcIniciar_],
  pesajes_guardar: ['USUARIO', accPesajesGuardar_],
  procedimiento_terminar: ['USUARIO', accProcTerminar_],
  procedimiento_traspasar: ['USUARIO', accProcTraspasar_],
  procedimiento_entregar: ['USUARIO', accProcEntregar_],
  reposicion_registrar: ['ADMIN', accReposicionRegistrar_],
  reposicion_anular: ['ADMIN', accReposicionAnular_],
  panel_datos: ['ADMIN', accPanelDatos_],
  turnos_guardar: ['ADMIN', accTurnosGuardar_]
};

function manejar_(req) {
  try {
    if (req.accion === 'exportar') return accExportar_(req);
    var def = ACCIONES[req.accion];
    if (!def) return { ok: false, error: 'Acción desconocida: ' + req.accion };
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty('ESQUEMA_VER') !== VERSION) migrarEsquema_();   // tras pegar una versión nueva del servidor
    var token = props.getProperty('TOKEN_EQUIPO');
    if (!token || req.token !== token) return { ok: false, error: 'Equipo no autorizado (revise el código del equipo)', codigo: 'TOKEN' };
    var usuario = null;
    if (def[0] !== 'EQUIPO') {
      usuario = verificarUsuario_(req.usuario, req.pin);
      if (def[0] === 'ADMIN' && usuario.rol !== 'ADMIN') return { ok: false, error: 'Solo administración puede hacer esto', codigo: 'PERMISO' };
    }
    var lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      var res = def[1](req.datos || {}, usuario) || {};
      res.ok = true;
      return res;
    } finally { lock.releaseLock(); }
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err), codigo: err && err.codigo };
  }
}

/* ====================== Acciones ====================== */

function accCatalogo_() {
  return {
    version: VERSION,
    sucursales: tabla_('Sucursales').filter(function (s) { return verdad_(s.activa); }),
    turnos: tabla_('Turnos'),
    trabajadoras: tabla_('Trabajadoras').filter(function (t) { return verdad_(t.activa); })
      .map(function (t) { return { id: t.id, nombre: t.nombre, sucursales: lista_(t.sucursales), rol: t.rol }; }),
    config: config_()
  };
}

function accCambiarPin_(d, u) {
  if (!/^\d{4}$/.test(String(d.pin_nuevo || ''))) throw error_('El PIN debe tener 4 dígitos');
  var fila = buscar_('Trabajadoras', 'id', u.id);
  actualizar_('Trabajadoras', fila._fila, { pin_hash: hashPin_(u.id, String(d.pin_nuevo)) });
  auditar_(u.id, 'CAMBIAR_PIN', u.id);
  return {};
}

function accRecipientesListar_(d) {
  var rs = tabla_('Recipientes').filter(function (r) {
    return (!d.sucursal_id || r.sucursal_id === d.sucursal_id) && (d.incluir_inactivos || verdad_(r.activo));
  }).map(limpiar_);
  rs.sort(function (a, b) { return a.sucursal_id.localeCompare(b.sucursal_id) || porParte_(a, b); });
  return { recipientes: rs };
}

function crearRecipiente_(d, usuarioId) {
  var producto = String(d.producto || '').trim();
  if (!producto) throw error_('Falta el nombre del producto');
  if (!buscar_('Sucursales', 'id', d.sucursal_id)) throw error_('Sucursal no existe');
  var unidades = esUnidades_(d);
  var tara = unidades ? 0 : validarTara_(d.tara_g);
  var existentes = tabla_('Recipientes').filter(function (r) { return r.sucursal_id === d.sucursal_id; });
  var dup = existentes.filter(function (r) { return verdad_(r.activo) && String(r.producto).trim().toLowerCase() === producto.toLowerCase(); })[0];
  if (dup) throw error_('Ya existe un recipiente activo "' + producto + '" en esta sucursal (' + dup.id + '). Use otro nombre, ej: "' + producto + ' 2".');
  var max = existentes.reduce(function (m, r) { var n = parseInt(String(r.id).split('-')[1], 10); return n > m ? n : m; }, 0);
  var id = d.sucursal_id + '-' + ('00' + (max + 1)).slice(-3);
  var ahora = new Date();
  var orden = Number(d.orden) || (existentes.length + 1);
  agregar_('Recipientes', { id: id, producto: producto, sucursal_id: d.sucursal_id, orden: orden, tara_g: tara, activo: true, fecha_registro: ahora, fecha_verif_tara: unidades ? '' : ahora, categoria: String(d.categoria || '').trim(), medida: unidades ? 'UNIDADES' : 'PESO' });
  if (!unidades) agregar_('HistorialTaras', { id: Utilities.getUuid(), recipiente_id: id, fecha: ahora, tara_anterior_g: '', tara_nueva_g: tara, metodo: metodo_(d.metodo), tipo: 'ALTA', motivo: 'Registro inicial', trabajadora_id: usuarioId, paquete_hex: d.paquete_hex || '' });
  auditar_(usuarioId, 'RECIPIENTE_CREAR', id + ' ' + producto + (unidades ? ' por unidades' : ' tara ' + tara));
  return limpiar_(buscar_('Recipientes', 'id', id));
}

/** Carga inicial: valida todo antes de crear (si una fila falla, no se crea ninguna). */
function accRecipientesCargar_(d, u) {
  var items = d.items || [];
  if (!items.length) throw error_('La lista está vacía');
  var vistos = {};
  var activos = tabla_('Recipientes').filter(function (r) { return r.sucursal_id === d.sucursal_id && verdad_(r.activo); });
  activos.forEach(function (r) { vistos[String(r.producto).trim().toLowerCase()] = r.id; });
  var errores = [];
  items.forEach(function (it, i) {
    var n = String(it.producto || '').trim(), k = n.toLowerCase();
    if (!n) errores.push('Fila ' + (i + 1) + ': falta el producto');
    else if (vistos[k]) errores.push('Fila ' + (i + 1) + ': "' + n + '" está repetido');
    vistos[k] = true;
    try { if (!esUnidades_(it)) validarTara_(it.tara_g); } catch (e) { errores.push('Fila ' + (i + 1) + ' (' + n + '): ' + e.message); }
  });
  if (errores.length) throw error_(errores.slice(0, 8).join(' · ') + (errores.length > 8 ? ' · y ' + (errores.length - 8) + ' más' : ''));
  var orden = activos.reduce(function (m, r) { return Math.max(m, Number(r.orden) || 0); }, 0);
  var creados = items.map(function (it) {
    orden++;
    return crearRecipiente_({ producto: String(it.producto).trim(), sucursal_id: d.sucursal_id, orden: orden, tara_g: it.tara_g, metodo: it.metodo, paquete_hex: it.paquete_hex, categoria: it.categoria, medida: it.medida }, u.id);
  });
  return { creados: creados };
}

function accRecipienteEditar_(d, u) {
  var r = buscar_('Recipientes', 'id', d.id);
  if (!r) throw error_('Recipiente no existe');
  var cambios = {};
  if (d.producto !== undefined && String(d.producto).trim()) cambios.producto = String(d.producto).trim();
  if (d.activo !== undefined) cambios.activo = !!d.activo;
  if (d.categoria !== undefined) cambios.categoria = String(d.categoria).trim();
  if (d.orden !== undefined && Number(d.orden) !== Number(r.orden)) {
    // Mover a la posición pedida y renumerar el resto del recorrido (sin posiciones repetidas)
    var otros = tabla_('Recipientes').filter(function (x) { return x.sucursal_id === r.sucursal_id && verdad_(x.activo) && x.id !== r.id; })
      .sort(function (a, b) { return Number(a.orden) - Number(b.orden); });
    var pos = Math.max(1, Math.min(Math.round(Number(d.orden)) || 1, otros.length + 1));
    otros.splice(pos - 1, 0, r);
    otros.forEach(function (x, i) { if (x.id !== r.id && Number(x.orden) !== i + 1) actualizar_('Recipientes', x._fila, { orden: i + 1 }); });
    cambios.orden = pos;
  }
  if (!Object.keys(cambios).length) throw error_('No hay cambios');
  var antes = {}; Object.keys(cambios).forEach(function (k) { antes[k] = r[k]; });
  actualizar_('Recipientes', r._fila, cambios);
  auditar_(u.id, 'RECIPIENTE_EDITAR', d.id + ' antes=' + JSON.stringify(antes) + ' después=' + JSON.stringify(cambios));
  return { recipiente: limpiar_(buscar_('Recipientes', 'id', d.id)) };
}

/**
 * Verificación o cambio de tara.
 * - Si la diferencia con la tara vigente es ≤ tolerancia → VERIFICACION (la tara no cambia, se actualiza la fecha).
 * - Si es mayor → se requiere confirmar=true, motivo y rol ADMIN → CAMBIO.
 */
function accTaraRegistrar_(d, u) {
  var r = buscar_('Recipientes', 'id', d.recipiente_id);
  if (!r) throw error_('Recipiente no existe');
  if (esUnidades_(r)) throw error_(r.producto + ' se cuenta por unidades: no tiene tara');
  var nueva = validarTara_(d.tara_g);
  var actual = Number(r.tara_g);
  var dif = Math.round((nueva - actual) * 100) / 100;
  var tol = Number(config_().tara_tolerancia_g);
  var ahora = new Date();
  var base = { id: Utilities.getUuid(), recipiente_id: r.id, fecha: ahora, tara_anterior_g: actual, metodo: metodo_(d.metodo), trabajadora_id: u.id, paquete_hex: d.paquete_hex || '' };
  if (Math.abs(dif) <= tol) {
    base.tara_nueva_g = actual; base.tipo = 'VERIFICACION'; base.motivo = 'Medido ' + nueva + ' g (dif ' + dif + ' g)';
    agregar_('HistorialTaras', base);
    actualizar_('Recipientes', r._fila, { fecha_verif_tara: ahora });
    return { resultado: 'VERIFICADA', diferencia_g: dif, recipiente: limpiar_(buscar_('Recipientes', 'id', r.id)) };
  }
  if (!d.confirmar) return { resultado: 'DIFERENTE', diferencia_g: dif, tara_actual_g: actual, tara_medida_g: nueva };
  if (u.rol !== 'ADMIN') throw error_('La tara difiere ' + dif + ' g. Solo administración puede cambiarla.');
  if (!String(d.motivo || '').trim()) throw error_('Indique el motivo del cambio de tara');
  base.tara_nueva_g = nueva; base.tipo = 'CAMBIO'; base.motivo = String(d.motivo).trim();
  agregar_('HistorialTaras', base);
  actualizar_('Recipientes', r._fila, { tara_g: nueva, fecha_verif_tara: ahora });
  auditar_(u.id, 'TARA_CAMBIO', r.id + ' ' + actual + ' → ' + nueva + ' (' + base.motivo + ')');
  return { resultado: 'CAMBIADA', diferencia_g: dif, recipiente: limpiar_(buscar_('Recipientes', 'id', r.id)) };
}

function accHistorialTaras_(d) {
  var h = tabla_('HistorialTaras').filter(function (x) { return !d.recipiente_id || x.recipiente_id === d.recipiente_id; }).map(limpiar_);
  var nombres = {}; tabla_('Trabajadoras').forEach(function (t) { nombres[t.id] = t.nombre; });
  h.forEach(function (x) { x.trabajadora = nombres[x.trabajadora_id] || x.trabajadora_id; delete x.paquete_hex; });
  h.sort(function (a, b) { return a.fecha < b.fecha ? 1 : -1; });
  return { historial: h };
}

function accTrabajadoraGuardar_(d, u) {
  var nombre = String(d.nombre || '').trim();
  var sucs = lista_(d.sucursales).join(',');
  var rol = d.rol === 'ADMIN' ? 'ADMIN' : 'TRABAJADORA';
  if (d.pin !== undefined && d.pin !== '' && !/^\d{4}$/.test(String(d.pin))) throw error_('El PIN debe tener 4 dígitos');
  if (d.id) {
    var t = buscar_('Trabajadoras', 'id', d.id);
    if (!t) throw error_('No existe');
    var c = {};
    if (nombre) c.nombre = nombre;
    if (sucs) c.sucursales = sucs;
    if (d.rol) c.rol = rol;
    if (d.activa !== undefined) c.activa = !!d.activa;
    if (d.pin) c.pin_hash = hashPin_(d.id, String(d.pin));
    if (d.id === u.id && (c.activa === false || c.rol === 'TRABAJADORA')) throw error_('No puede quitarse a sí misma el acceso de administración');
    actualizar_('Trabajadoras', t._fila, c);
    auditar_(u.id, 'TRABAJADORA_EDITAR', d.id + ' ' + Object.keys(c).filter(function (k) { return k !== 'pin_hash'; }).join(',') + (c.pin_hash ? ',PIN' : ''));
    return { trabajadora: publicoUsuario_(buscar_('Trabajadoras', 'id', d.id)) };
  }
  if (!nombre || !sucs || !d.pin) throw error_('Nombre, sucursal y PIN son obligatorios');
  var id = 'T' + Utilities.getUuid().slice(0, 6).toUpperCase();
  agregar_('Trabajadoras', { id: id, nombre: nombre, pin_hash: hashPin_(id, String(d.pin)), sucursales: sucs, rol: rol, activa: true, fecha_registro: new Date() });
  auditar_(u.id, 'TRABAJADORA_CREAR', id + ' ' + nombre);
  return { trabajadora: publicoUsuario_(buscar_('Trabajadoras', 'id', id)) };
}


/* ====================== Procedimientos y pesajes (etapa 6) ====================== */

var FILAS_RECIENTES = 6000; // los procedimientos en curso y sus pesajes están siempre entre las últimas filas

function secuenciaDia_(sucursal_id, fecha) {
  var p = fecha.split('-').map(Number);
  var dia = ((new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay() + 6) % 7) + 1; // 1=lunes … 7=domingo
  var t = tabla_('Turnos').filter(function (x) { return x.sucursal_id === sucursal_id && Number(x.dia_semana) === dia; })[0];
  var modo = t ? String(t.turnos) : 'AM+PM';
  if (modo === 'NINGUNO') return [];
  return modo === 'UNICO' ? [['APERTURA', 'UNICO'], ['CIERRE', 'UNICO']]
    : [['APERTURA', 'AM'], ['CIERRE', 'AM'], ['APERTURA', 'PM'], ['CIERRE', 'PM']];
}

function exigirSucursal_(u, suc) {
  if (!buscar_('Sucursales', 'id', suc)) throw error_('Sucursal no existe');
  if (u.rol !== 'ADMIN' && u.sucursales.indexOf(suc) < 0) throw error_('No tiene acceso a esta sucursal', 'PERMISO');
}

function procPublico_(p, nombres) {
  var o = limpiar_(p);
  o.fecha_operacional = fechaTxt_(p.fecha_operacional);
  o.trabajadora = nombres[p.trabajadora_id] || p.trabajadora_id;
  o.participantes_nombres = lista_(p.participantes).map(function (i) { return nombres[i] || i; }).join(', ');
  return o;
}

function nombres_() { var n = {}; tabla_('Trabajadoras').forEach(function (t) { n[t.id] = t.nombre; }); return n; }

/** Pesajes vigentes (no reemplazados por una corrección) de un procedimiento. */
function pesajesVigentes_(procId) {
  var ps = tablaUltimas_('Pesajes', FILAS_RECIENTES).filter(function (x) { return x.procedimiento_id === procId; });
  var reemplazados = {}; ps.forEach(function (x) { if (x.reemplaza_id) reemplazados[x.reemplaza_id] = true; });
  return ps.filter(function (x) { return !reemplazados[x.id]; });
}

function accProcEstado_(d, u) {
  exigirSucursal_(u, d.sucursal_id);
  var fecha = d.fecha || fechaOp_(new Date()), nom = nombres_();
  var procs = tablaUltimas_('Procedimientos', 1000).filter(function (p) { return p.sucursal_id === d.sucursal_id && fechaTxt_(p.fecha_operacional) === fecha; });
  var secuencia = secuenciaDia_(d.sucursal_id, fecha).map(function (s) {
    var mios = procs.filter(function (p) { return p.tipo === s[0] && p.turno === s[1]; });
    var hecho = mios.filter(function (p) { return p.estado !== 'EN_CURSO'; }).pop();
    var curso = mios.filter(function (p) { return p.estado === 'EN_CURSO'; }).pop();
    return { tipo: s[0], turno: s[1], estado: hecho ? hecho.estado : curso ? 'EN_CURSO' : 'PENDIENTE',
      procedimiento: hecho ? procPublico_(hecho, nom) : curso ? procPublico_(curso, nom) : null,
      en_curso: curso ? procPublico_(curso, nom) : null };
  });
  var recs = tabla_('Recipientes').filter(function (r) { return r.sucursal_id === d.sucursal_id && verdad_(r.activo); }).map(limpiar_);
  recs.sort(porParte_);   // parte 1: lo que se pesa · parte 2: lo que se cuenta
  var ult = {}; tabla_('Ultimos').forEach(function (x) { ult[x.recipiente_id] = limpiar_(x); });
  var res = { fecha: fecha, secuencia: secuencia, recipientes: recs, ultimos: ult, config: config_(),
    reposiciones: reposiciones_(d.sucursal_id).map(function (m) { return { recipiente_id: m.recipiente_id, fecha_hora: iso_(new Date(m.fecha_hora)), cantidad: Number(m.cantidad) }; }) };
  if (d.procedimiento_id) res.pesajes = pesajesVigentes_(d.procedimiento_id).map(limpiar_);
  return res;
}

function accProcIniciar_(d, u) {
  exigirSucursal_(u, d.sucursal_id);
  if (['APERTURA', 'CIERRE'].indexOf(d.tipo) < 0 || ['AM', 'PM', 'UNICO'].indexOf(d.turno) < 0) throw error_('Procedimiento inválido');
  var nom = nombres_();
  var existente = buscar_('Procedimientos', 'id', d.id);
  if (existente) return { procedimiento: procPublico_(existente, nom), reanudado: true };
  var fecha = fechaOp_(new Date());
  var curso = tablaUltimas_('Procedimientos', 1000).filter(function (p) {
    return p.sucursal_id === d.sucursal_id && fechaTxt_(p.fecha_operacional) === fecha && p.tipo === d.tipo && p.turno === d.turno && p.estado === 'EN_CURSO';
  })[0];
  if (curso) return { procedimiento: procPublico_(curso, nom), reanudado: true };
  var total = tabla_('Recipientes').filter(function (r) { return r.sucursal_id === d.sucursal_id && verdad_(r.activo); }).length;
  agregar_('Procedimientos', { id: d.id || Utilities.getUuid(), fecha_operacional: fecha, sucursal_id: d.sucursal_id, turno: d.turno, tipo: d.tipo,
    trabajadora_id: u.id, inicio: new Date(), estado: 'EN_CURSO', total_recipientes: total, pesados: 0, manuales: 0, alertas: 0 });
  auditar_(u.id, 'PROC_INICIAR', d.sucursal_id + ' ' + d.tipo + ' ' + d.turno);
  return { procedimiento: procPublico_(buscar_('Procedimientos', 'id', d.id), nom), reanudado: false };
}

/** Calcula las alertas de un pesaje. Misma regla que usa la pantalla (js/pesaje.js). */
function alertas_(bruto, tara, neto, tipo, procId, ult, cfg, unidades, repo) {
  var a = [];
  repo = Number(repo) || 0;   // reposiciones registradas después del pesaje de comparación
  if (unidades) {  // conteo: cualquier diferencia con el cierre o aumento se marca (tolerancia 0)
    var bu = base_(ult, procId);
    if (bu && bu.neto !== '' && bu.neto !== null) {
      var du = neto - Number(bu.neto) - repo;
      if (tipo === 'APERTURA' && bu.tipo === 'CIERRE') { if (du !== 0) a.push('DIF_VS_CIERRE'); }
      else if (du > 0) a.push('AUMENTO');
    }
    return a.join(',');
  }
  if (bruto < 0) a.push('NEGATIVO');
  else if (bruto < tara - 1) a.push('BRUTO_MENOR_TARA');
  var base = null;
  if (ult) base = ult.procedimiento_id !== procId ? { neto: ult.neto_g, tipo: ult.tipo } : (ult.ant_procedimiento_id ? { neto: ult.ant_neto_g, tipo: ult.ant_tipo } : null);
  if (base && base.neto !== '' && base.neto !== null && !a.length) {
    var dif = neto - Number(base.neto) - repo;
    if (tipo === 'APERTURA' && base.tipo === 'CIERRE') { if (Math.abs(dif) > Number(cfg.apertura_vs_cierre_tol_g)) a.push('DIF_VS_CIERRE'); }
    else if (dif > Number(cfg.apertura_vs_cierre_tol_g)) a.push('AUMENTO');
    else if (-dif > 10 && -dif > Number(base.neto) * Number(cfg.dif_alerta_pct) / 100) a.push('DIF_GRANDE');
  }
  return a.join(',');
}

function accPesajesGuardar_(d, u) {
  var lista = d.pesajes || [];
  var cfg = config_();
  var existentes = {}; tablaUltimas_('Pesajes', FILAS_RECIENTES).forEach(function (x) { existentes[x.id] = x; });
  var recs = {}; tabla_('Recipientes').forEach(function (r) { recs[r.id] = r; });
  var ultTabla = tabla_('Ultimos'), ult = {}; ultTabla.forEach(function (x) { ult[x.recipiente_id] = x; });
  var procs = {};
  var resultado = [];
  var movs = {};   // reposiciones por sucursal (se leen una vez)
  var repoDe = function (suc, recId, b) { if (!b) return 0; movs[suc] = movs[suc] || reposiciones_(suc); return sumaRepo_(movs[suc], recId, b.fecha); };
  lista.forEach(function (p) {
    if (!p.id) throw error_('Pesaje sin id');
    if (existentes[p.id]) { resultado.push({ id: p.id, duplicado: true, neto_g: existentes[p.id].neto_g, alerta: existentes[p.id].alerta }); return; }
    var proc = procs[p.procedimiento_id] || (procs[p.procedimiento_id] = buscar_('Procedimientos', 'id', p.procedimiento_id));
    if (!proc) throw error_('Procedimiento no existe');
    exigirSucursal_(u, proc.sucursal_id);
    if (proc.estado !== 'EN_CURSO' && !(p.reemplaza_id && u.rol === 'ADMIN')) throw error_('El procedimiento ya terminó');
    var r = recs[p.recipiente_id];
    if (!r || r.sucursal_id !== proc.sucursal_id) throw error_('Recipiente no corresponde a la sucursal');
    if (p.reemplaza_id) {
      var orig = existentes[p.reemplaza_id];
      if (!orig || orig.recipiente_id !== p.recipiente_id) throw error_('La corrección no apunta a un pesaje válido');
      if (!String(p.motivo_correccion || '').trim()) throw error_('Indique el motivo de la corrección');
    }
    var unidades = esUnidades_(r);
    var tara = unidades ? 0 : Number(r.tara_g), bruto, neto, alerta, metodo = metodo_(p.metodo), origen = '';
    if (p.metodo === 'SIN_MOVIMIENTO') {
      // Se repite el contenido del pesaje anterior. El valor lo calcula el servidor, no el equipo.
      var b = base_(ult[r.id], proc.id);
      if (!b) throw error_(r.producto + ': no hay un pesaje anterior para repetir. Péselo.');
      // Sin ventas: lo anterior más lo repuesto desde entonces
      neto = Math.round((Number(b.neto) + repoDe(proc.sucursal_id, r.id, b)) * 100) / 100; bruto = Math.round((neto + tara) * 100) / 100;
      alerta = ''; metodo = 'SIN_MOVIMIENTO'; origen = b.procedimiento_id;
    } else if (unidades) {
      // Conteo manual: la cantidad va en neto_g (y bruto_g), sin tara
      var c = Number(p.cantidad !== undefined ? p.cantidad : p.bruto_g);
      if (p.cantidad === '' || isNaN(c) || c < 0 || c > 100000 || Math.round(c) !== c) throw error_(r.producto + ': cantidad inválida (' + p.cantidad + '). Use un número entero de unidades.');
      bruto = neto = c; metodo = 'CONTEO';
      alerta = alertas_(c, 0, c, proc.tipo, proc.id, ult[r.id], cfg, true, repoDe(proc.sucursal_id, r.id, base_(ult[r.id], proc.id)));
    } else {
      if (p.metodo === 'CONTEO') throw error_(r.producto + ' se pesa: no se puede registrar por conteo');
      bruto = Math.round(Number(p.bruto_g) * 100) / 100;
      if (isNaN(bruto) || bruto > 5000) throw error_('Peso inválido: ' + p.bruto_g);
      neto = Math.round((bruto - tara) * 100) / 100;
      alerta = alertas_(bruto, tara, neto, proc.tipo, proc.id, ult[r.id], cfg, false, repoDe(proc.sucursal_id, r.id, base_(ult[r.id], proc.id)));
    }
    var fila = { id: p.id, procedimiento_id: proc.id, fecha_hora: p.fecha_hora ? new Date(p.fecha_hora) : new Date(), sucursal_id: proc.sucursal_id,
      trabajadora_id: u.id, turno: proc.turno, tipo: proc.tipo, recipiente_id: r.id, bruto_g: bruto, tara_g: tara, neto_g: neto,
      metodo: metodo, paquete_hex: p.paquete_hex || '', alerta: alerta, observacion: String(p.observacion || ''),
      reemplaza_id: p.reemplaza_id || '', motivo_correccion: p.motivo_correccion || '', origen_id: origen, unidad: unidades ? 'u' : 'g' };
    agregar_('Pesajes', fila);
    existentes[p.id] = fila;
    indexar_(ult, r.id, proc, p.id, fila.fecha_hora, neto);
    if (p.reemplaza_id) auditar_(u.id, 'PESAJE_CORREGIR', p.reemplaza_id + ' → ' + p.id + ' (' + p.motivo_correccion + ')');
    resultado.push({ id: p.id, neto_g: neto, alerta: alerta });
  });
  return { resultados: resultado };
}

/** Valor de comparación: el último pesaje de otro procedimiento (o el anterior a ese, si se corrige dentro del mismo). */
function base_(u, procId) {
  if (!u) return null;
  if (u.procedimiento_id !== procId) return { neto: u.neto_g, tipo: u.tipo, procedimiento_id: u.procedimiento_id, fecha: u.fecha_hora };
  return u.ant_procedimiento_id ? { neto: u.ant_neto_g, tipo: u.ant_tipo, procedimiento_id: u.ant_procedimiento_id, fecha: u.ant_fecha_hora } : null;
}

/** Actualiza el índice Ultimos para un recipiente. */
function indexar_(ult, recId, proc, pesajeId, fechaHora, neto) {
  var x = ult[recId], nuevo = { recipiente_id: recId, procedimiento_id: proc.id, pesaje_id: pesajeId, fecha_hora: fechaHora, neto_g: neto, tipo: proc.tipo, turno: proc.turno };
  if (x && x.procedimiento_id !== proc.id) { nuevo.ant_procedimiento_id = x.procedimiento_id; nuevo.ant_neto_g = x.neto_g; nuevo.ant_tipo = x.tipo; nuevo.ant_turno = x.turno; nuevo.ant_fecha_hora = x.fecha_hora; }
  else if (x) { ['ant_procedimiento_id', 'ant_neto_g', 'ant_tipo', 'ant_turno', 'ant_fecha_hora'].forEach(function (k) { nuevo[k] = x[k]; }); }
  if (x) { actualizarIndice_(x._fila, nuevo); nuevo._fila = x._fila; }
  else { agregar_('Ultimos', nuevo); nuevo._fila = hoja_('Ultimos').getLastRow(); }
  ult[recId] = nuevo;
}

function actualizarIndice_(fila, obj) {
  var sh = hoja_('Ultimos');
  sh.getRange(fila, 1, 1, ESQUEMA.Ultimos.length).setValues([ESQUEMA.Ultimos.map(function (c) { return obj[c] === undefined ? '' : obj[c]; })]);
}

function accProcTerminar_(d, u) {
  var p = buscar_('Procedimientos', 'id', d.id);
  if (!p) throw error_('Procedimiento no existe');
  exigirSucursal_(u, p.sucursal_id);
  if (p.estado !== 'EN_CURSO') return { procedimiento: procPublico_(p, nombres_()), ya_terminado: true };
  var vig = pesajesVigentes_(p.id);
  var pesados = {}; vig.forEach(function (x) { pesados[x.recipiente_id] = x; });
  var activos = tabla_('Recipientes').filter(function (r) { return r.sucursal_id === p.sucursal_id && verdad_(r.activo); });
  var faltan = activos.filter(function (r) { return !pesados[r.id]; });
  var obs = String(d.observaciones || '').trim();
  if (faltan.length && !obs) throw error_('Faltan ' + faltan.length + ' recipientes. Escriba en observaciones por qué no se pesaron.', 'FALTAN');
  var fin = new Date(), ini = p.inicio instanceof Date ? p.inicio : new Date(p.inicio);
  var vals = Object.keys(pesados).map(function (k) { return pesados[k]; });
  actualizar_('Procedimientos', p._fila, {
    fin: fin, duracion_min: Math.round((fin - ini) / 6000) / 10, estado: faltan.length ? 'INCOMPLETO' : 'COMPLETO',
    total_recipientes: activos.length, pesados: vals.length,
    manuales: vals.filter(function (x) { return x.metodo === 'MANUAL'; }).length,
    alertas: vals.filter(function (x) { return x.alerta; }).length, observaciones: obs,
    sin_movimiento: vals.filter(function (x) { return x.metodo === 'SIN_MOVIMIENTO'; }).length,
    participantes: participantes_(vals, u.id), terminado_por: u.id
  });
  auditar_(u.id, 'PROC_TERMINAR', p.id + ' ' + (faltan.length ? 'INCOMPLETO faltan ' + faltan.map(function (r) { return r.id; }).join(',') : 'COMPLETO'));
  return { procedimiento: procPublico_(buscar_('Procedimientos', 'id', p.id), nombres_()) };
}

/** Ids de quienes registraron algo vigente en el procedimiento (más quien termina), sin repetir. */
function participantes_(vals, extra) {
  var ids = []; vals.map(function (x) { return x.trabajadora_id; }).concat([extra]).forEach(function (i) { if (i && ids.indexOf(i) < 0) ids.push(i); });
  return ids.join(',');
}

/**
 * Dejar un procedimiento en curso para que otra persona lo continúe (ej. administración pesa las cepas
 * y la vendedora de la mañana cuenta el resto). No cambia el estado: solo deja constancia en la auditoría.
 */
function accProcEntregar_(d, u) {
  var p = buscar_('Procedimientos', 'id', d.id);
  if (!p) throw error_('Procedimiento no existe');
  exigirSucursal_(u, p.sucursal_id);
  if (p.estado !== 'EN_CURSO') return { procedimiento: procPublico_(p, nombres_()), ya_terminado: true };
  var vig = pesajesVigentes_(p.id), hechos = {};
  vig.forEach(function (x) { hechos[x.recipiente_id] = true; });
  var activos = tabla_('Recipientes').filter(function (r) { return r.sucursal_id === p.sucursal_id && verdad_(r.activo); });
  var mios = vig.filter(function (x) { return x.trabajadora_id === u.id; }).length;
  auditar_(u.id, 'PROC_ENTREGAR', p.id + ' registró ' + mios + ', quedan ' + activos.filter(function (r) { return !hechos[r.id]; }).length + ' para continuar' + (d.nota ? ' · ' + String(d.nota).trim() : ''));
  return { procedimiento: procPublico_(p, nombres_()) };
}

/* ====================== Reposición de stock (0.11.0) ====================== */

/** Reposiciones vigentes (no anuladas) de una sucursal, de las últimas filas de Movimientos. */
function reposiciones_(suc) {
  var filas = tablaUltimas_('Movimientos', 3000);
  var anuladas = {}; filas.forEach(function (m) { if (m.anula_id) anuladas[m.anula_id] = true; });
  return filas.filter(function (m) { return m.sucursal_id === suc && m.tipo === 'REPOSICION' && !m.anula_id && !anuladas[m.id]; });
}

/**
 * Formas de pesar una reposición con la balanza (cantidad = peso_despues_g − peso_antes_g):
 * - BALANZA_TARA_VACIO: envase o bolsa vacía de peso desconocido, TARA en la balanza, luego el producto (antes = 0).
 * - BALANZA_TARA_CON_PRODUCTO: el mismo envase con su producto, TARA, luego se agrega (antes = 0).
 * - BALANZA_ENVASE_TARA: envase vacío del producto, sin TARA; antes = su tara registrada.
 */
var METODOS_REPO = { BALANZA_TARA_VACIO: 1, BALANZA_TARA_CON_PRODUCTO: 1, BALANZA_ENVASE_TARA: 1, BALANZA: 1 };

/** Suma lo repuesto de un producto después de una fecha (la del pesaje de comparación). */
function sumaRepo_(movs, recId, desde) {
  var t = desde ? new Date(desde).getTime() : 0;
  return movs.reduce(function (s, m) { return m.recipiente_id === recId && new Date(m.fecha_hora).getTime() > t ? s + Number(m.cantidad) : s; }, 0);
}

/**
 * Registra entradas de stock durante el día (solo administración).
 * cantidad: unidades (productos que se cuentan) o gramos de producto agregados (los que se pesan).
 */
function accReposicionRegistrar_(d, u) {
  exigirSucursal_(u, d.sucursal_id);
  var items = d.items || [];
  if (!items.length) throw error_('Agregue al menos un producto');
  var recs = {}; tabla_('Recipientes').forEach(function (r) { recs[r.id] = r; });
  var existentes = {}; tablaUltimas_('Movimientos', 3000).forEach(function (m) { existentes[m.id] = true; });
  var errores = [];
  items.forEach(function (it, i) {
    var r = recs[it.recipiente_id], c = Number(it.cantidad);
    if (!r || r.sucursal_id !== d.sucursal_id || !verdad_(r.activo)) return errores.push('Fila ' + (i + 1) + ': producto no válido');
    var un = esUnidades_(r);
    if (METODOS_REPO[it.metodo]) {
      if (un) return errores.push(r.producto + ': se cuenta por unidades, no con balanza');
      var an = Number(it.peso_antes_g), de = Number(it.peso_despues_g);
      if (isNaN(an) || isNaN(de) || an < 0 || de > 5000 || !(de > an)) return errores.push(r.producto + ': el peso después debe ser mayor que el de antes');
      return;
    }
    if (!(c > 0) || (un && Math.round(c) !== c) || c > (un ? 100000 : 5000)) errores.push(r.producto + ': cantidad inválida (' + it.cantidad + (un ? ' u' : ' g') + ')');
  });
  if (errores.length) throw error_(errores.join(' · '));
  var ahora = new Date(), creados = [];
  items.forEach(function (it) {
    var id = it.id || Utilities.getUuid();
    if (existentes[id]) return;   // reenvío
    var r = recs[it.recipiente_id], un = esUnidades_(r), bal = !!METODOS_REPO[it.metodo];
    // Con balanza, la cantidad la calcula el servidor: después − antes
    var an = bal ? Math.round(Number(it.peso_antes_g) * 100) / 100 : '', de = bal ? Math.round(Number(it.peso_despues_g) * 100) / 100 : '';
    var c = bal ? Math.round((de - an) * 100) / 100 : Math.round(Number(it.cantidad) * 100) / 100;
    agregar_('Movimientos', { id: id, fecha_hora: ahora, sucursal_id: d.sucursal_id, recipiente_id: r.id, tipo: 'REPOSICION', cantidad: c, unidad: un ? 'u' : 'g',
      trabajadora_id: u.id, observacion: String(it.observacion || '').trim(), metodo: bal ? it.metodo : 'MANUAL', peso_antes_g: an, peso_despues_g: de });
    auditar_(u.id, 'REPOSICION', r.id + ' +' + c + (un ? ' u' : ' g'));
    creados.push(id);
  });
  return { creados: creados.length };
}

/** Anula una reposición mal ingresada: no se borra, se agrega una fila que la anula (con motivo). */
function accReposicionAnular_(d, u) {
  var filas = tablaUltimas_('Movimientos', 3000);
  var m = filas.filter(function (x) { return x.id === d.id && !x.anula_id; })[0];
  if (!m) throw error_('Reposición no encontrada');
  exigirSucursal_(u, m.sucursal_id);
  if (filas.some(function (x) { return x.anula_id === m.id; })) throw error_('Ya estaba anulada');
  if (!String(d.motivo || '').trim()) throw error_('Indique el motivo de la anulación');
  agregar_('Movimientos', { id: Utilities.getUuid(), fecha_hora: new Date(), sucursal_id: m.sucursal_id, recipiente_id: m.recipiente_id, tipo: 'ANULACION', cantidad: -Number(m.cantidad), unidad: m.unidad,
    trabajadora_id: u.id, observacion: '', anula_id: m.id, motivo_anulacion: String(d.motivo).trim() });
  auditar_(u.id, 'REPOSICION_ANULAR', m.id + ' (' + d.motivo + ')');
  return { ok: true };
}

/**
 * Traspaso de turno: la apertura copia el cierre recién terminado, sin pesar.
 * Requiere a dos personas distintas (la que entra = sesión, la que entrega = co_trabajadora_id + co_pin),
 * y una de ellas debe ser quien hizo el cierre. El cierre debe estar COMPLETO y ser reciente.
 */
function accProcTraspasar_(d, u) {
  exigirSucursal_(u, d.sucursal_id);
  if (d.tipo !== 'APERTURA' || ['AM', 'PM', 'UNICO'].indexOf(d.turno) < 0) throw error_('Solo una apertura se puede hacer por traspaso');
  var nom = nombres_(), fecha = fechaOp_(new Date()), cfg = config_();
  var existente = d.id && buscar_('Procedimientos', 'id', d.id);
  if (existente) return { procedimiento: procPublico_(existente, nom), duplicado: true };
  var procs = tablaUltimas_('Procedimientos', 1000).filter(function (p) { return p.sucursal_id === d.sucursal_id; });
  if (procs.some(function (p) { return fechaTxt_(p.fecha_operacional) === fecha && p.tipo === 'APERTURA' && p.turno === d.turno && p.estado === 'EN_CURSO'; }))
    throw error_('Ya hay una ' + 'apertura ' + d.turno + ' en curso: continúela pesando.');
  var terminados = procs.filter(function (p) { return p.estado !== 'EN_CURSO'; });
  terminados.sort(function (a, b) { return new Date(a.fin) - new Date(b.fin); });
  var cierre = terminados[terminados.length - 1];
  if (!cierre || cierre.tipo !== 'CIERRE') throw error_('El último procedimiento no es un cierre: haga la apertura pesando.');
  if (cierre.estado !== 'COMPLETO') throw error_('El cierre anterior quedó incompleto: haga la apertura pesando.');
  var min = (new Date() - new Date(cierre.fin)) / 60000;
  if (min > Number(cfg.traspaso_max_min)) throw error_('El cierre terminó hace ' + Math.round(min) + ' min (máximo ' + cfg.traspaso_max_min + '): haga la apertura pesando.');
  var repDesp = reposiciones_(d.sucursal_id).filter(function (m) { return new Date(m.fecha_hora) > new Date(cierre.fin); });
  if (repDesp.length) throw error_('Hubo reposición de stock después del cierre: haga la apertura pesando y contando.');
  var co;  // la persona que entrega firma con su PIN (error con otro código para no cerrar la sesión abierta)
  try { co = verificarUsuario_(d.co_trabajadora_id, d.co_pin); }
  catch (e) { throw error_((e.codigo === 'BLOQUEO' ? e.message : 'PIN incorrecto de la segunda persona'), 'PIN_CO'); }
  if (co.id === u.id) throw error_('El traspaso lo aprueban dos personas distintas');
  if (co.rol !== 'ADMIN' && co.sucursales.indexOf(d.sucursal_id) < 0) throw error_(co.nombre + ' no tiene acceso a esta sucursal');
  if ([u.id, co.id].indexOf(cierre.trabajadora_id) < 0) throw error_('Una de las dos personas debe ser quien hizo el cierre (' + (nom[cierre.trabajadora_id] || '?') + ')');
  var vig = {}; pesajesVigentes_(cierre.id).forEach(function (x) { vig[x.recipiente_id] = x; });
  var activos = tabla_('Recipientes').filter(function (r) { return r.sucursal_id === d.sucursal_id && verdad_(r.activo); });
  var sinCierre = activos.filter(function (r) { return !vig[r.id]; });
  if (sinCierre.length) throw error_('No se pesaron en el cierre: ' + sinCierre.map(function (r) { return r.producto; }).join(', ') + '. Haga la apertura pesando.');
  var ahora = new Date(), id = d.id || Utilities.getUuid();
  var proc = { id: id, fecha_operacional: fecha, sucursal_id: d.sucursal_id, turno: d.turno, tipo: 'APERTURA', trabajadora_id: u.id,
    inicio: ahora, fin: ahora, duracion_min: 0, estado: 'COMPLETO', total_recipientes: activos.length, pesados: activos.length,
    manuales: 0, alertas: 0, sin_movimiento: 0, traspaso_de: cierre.id, aprobado_por: co.id, participantes: u.id + ',' + co.id,
    observaciones: ('Traspaso de turno: se usa el ' + 'cierre ' + cierre.turno + ' de ' + (nom[cierre.trabajadora_id] || '') + ' (' + iso_(new Date(cierre.fin)).slice(11, 16) + '). Aprueban ' + (nom[u.id] || u.id) + ' y ' + co.nombre + '.' + (d.observaciones ? ' ' + String(d.observaciones).trim() : '')) };
  agregar_('Procedimientos', proc);
  var ult = {}; tabla_('Ultimos').forEach(function (x) { ult[x.recipiente_id] = x; });
  activos.forEach(function (r) {
    var c = vig[r.id], un = esUnidades_(r), tara = un ? 0 : Number(r.tara_g), neto = Number(c.neto_g), pid = Utilities.getUuid();
    agregar_('Pesajes', { id: pid, procedimiento_id: id, fecha_hora: ahora, sucursal_id: d.sucursal_id, trabajadora_id: u.id, turno: d.turno, tipo: 'APERTURA',
      recipiente_id: r.id, bruto_g: Math.round((neto + tara) * 100) / 100, tara_g: tara, neto_g: neto, metodo: 'TRASPASO', paquete_hex: '', alerta: '',
      observacion: 'Aprobado por ' + (nom[u.id] || u.id) + ' y ' + co.nombre, reemplaza_id: '', motivo_correccion: '', origen_id: cierre.id, unidad: un ? 'u' : 'g' });
    indexar_(ult, r.id, proc, pid, ahora, neto);
  });
  auditar_(u.id, 'PROC_TRASPASO', id + ' desde ' + cierre.id + ' aprobado por ' + co.id);
  return { procedimiento: procPublico_(buscar_('Procedimientos', 'id', id), nom) };
}

/* ====================== Panel administrativo (etapa 7) ====================== */

var MAX_DIAS_PANEL = 93;

function rangoFechas_(d) {
  var hasta = d.hasta || fechaOp_(new Date());
  var desde = d.desde || hasta;
  if (desde > hasta) throw error_('La fecha "desde" es posterior a "hasta"');
  var dias = (Date.parse(hasta + 'T00:00:00Z') - Date.parse(desde + 'T00:00:00Z')) / 864e5 + 1;
  if (dias > MAX_DIAS_PANEL) throw error_('Elija un rango de hasta ' + MAX_DIAS_PANEL + ' días (para más, use la exportación)');
  return { desde: desde, hasta: hasta, dias: dias };
}

function enRango_(v, r) { var f = v instanceof Date ? fechaOp_(v) : String(v).slice(0, 10); return f >= r.desde && f <= r.hasta; }

/** Todo lo que el panel necesita para un rango; los filtros finos y los cálculos se hacen en el navegador. */
function accPanelDatos_(d) {
  var r = rangoFechas_(d);
  var suc = d.sucursal_id || '';
  var procs = tabla_('Procedimientos').filter(function (p) { return enRango_(p.fecha_operacional, r) && (!suc || p.sucursal_id === suc); })
    .map(function (p) { var o = limpiar_(p); o.fecha_operacional = fechaTxt_(p.fecha_operacional); return o; });
  var pes = tabla_('Pesajes').filter(function (p) { return enRango_(p.fecha_hora, r) && (!suc || p.sucursal_id === suc); })
    .map(function (p) { var o = limpiar_(p); delete o.paquete_hex; return o; });
  var taras = tabla_('HistorialTaras').filter(function (h) { return enRango_(h.fecha, r); }).map(function (h) { var o = limpiar_(h); delete o.paquete_hex; return o; });
  // Secuencia esperada por día y sucursal (cumplimiento)
  var esperado = [];
  var sucs = tabla_('Sucursales').filter(function (s) { return verdad_(s.activa) && (!suc || s.id === suc); });
  for (var i = 0; i < r.dias; i++) {
    var f = new Date(Date.parse(r.desde + 'T12:00:00Z') + i * 864e5).toISOString().slice(0, 10);
    sucs.forEach(function (s) { secuenciaDia_(s.id, f).forEach(function (x) { esperado.push({ fecha: f, sucursal_id: s.id, tipo: x[0], turno: x[1] }); }); });
  }
  return {
    rango: r, hoy: fechaOp_(new Date()), procedimientos: procs, pesajes: pes, taras: taras, esperado: esperado,
    recipientes: tabla_('Recipientes').map(limpiar_),
    movimientos: tabla_('Movimientos').filter(function (m) { return enRango_(m.fecha_hora, r) && (!suc || m.sucursal_id === suc); }).map(limpiar_),
    trabajadoras: tabla_('Trabajadoras').map(publicoUsuario_),
    sucursales: tabla_('Sucursales').map(limpiar_),
    turnos: tabla_('Turnos').map(limpiar_)
  };
}

function accTurnosGuardar_(d, u) {
  var t = tabla_('Turnos').filter(function (x) { return x.sucursal_id === d.sucursal_id && Number(x.dia_semana) === Number(d.dia_semana); })[0];
  if (['AM+PM', 'UNICO', 'NINGUNO'].indexOf(d.turnos) < 0) throw error_('Valor inválido');
  if (t) actualizar_('Turnos', t._fila, { turnos: d.turnos });
  else agregar_('Turnos', { sucursal_id: d.sucursal_id, dia_semana: Number(d.dia_semana), turnos: d.turnos });
  auditar_(u.id, 'TURNOS', d.sucursal_id + ' día ' + d.dia_semana + ' → ' + d.turnos);
  return { turnos: tabla_('Turnos').map(limpiar_) };
}

/**
 * Exportación de solo lectura para integraciones futuras (Supabase, Notion, etc.).
 * GET <url>?accion=exportar&token_api=…&tabla=pesajes|procedimientos|recipientes|historial_taras|trabajadoras&desde=AAAA-MM-DD&hasta=AAAA-MM-DD
 * Ver docs/INTEGRACION.md
 */
function accExportar_(req) {
  var tok = PropertiesService.getScriptProperties().getProperty('TOKEN_API');
  if (!tok || req.token_api !== tok) return { ok: false, error: 'Token de API inválido', codigo: 'TOKEN' };
  var mapa = { movimientos: 'Movimientos', pesajes: 'Pesajes', procedimientos: 'Procedimientos', recipientes: 'Recipientes', historial_taras: 'HistorialTaras', trabajadoras: 'Trabajadoras', sucursales: 'Sucursales' };
  var hoja = mapa[req.tabla];
  if (!hoja) return { ok: false, error: 'Tabla inválida. Use: ' + Object.keys(mapa).join(', ') };
  var campoFecha = { Pesajes: 'fecha_hora', Procedimientos: 'fecha_operacional', HistorialTaras: 'fecha' }[hoja];
  var r = req.desde || req.hasta ? { desde: req.desde || '0000-00-00', hasta: req.hasta || '9999-99-99' } : null;
  var filas = tabla_(hoja).filter(function (x) { return !r || !campoFecha || enRango_(x[campoFecha], r); }).map(function (x) {
    var o = limpiar_(x);
    if (hoja === 'Procedimientos') o.fecha_operacional = fechaTxt_(x.fecha_operacional);
    return o;
  });
  return { ok: true, tabla: req.tabla, version: VERSION, generado: iso_(new Date()), total: filas.length, filas: filas };
}

/* ====================== Seguridad ====================== */

function hashPin_(id, pin) {
  var sal = PropertiesService.getScriptProperties().getProperty('SAL') || '';
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, sal + '|' + id + '|' + pin, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

function verificarUsuario_(id, pin) {
  var cache = CacheService.getScriptCache(), clave = 'fallos_' + id;
  var fallos = Number(cache.get(clave) || 0);
  if (fallos >= 5) throw error_('Demasiados intentos. Espere 5 minutos.', 'BLOQUEO');
  var t = buscar_('Trabajadoras', 'id', id);
  if (!t || !verdad_(t.activa) || t.pin_hash !== hashPin_(id, String(pin || ''))) {
    cache.put(clave, String(fallos + 1), 300);
    throw error_('PIN incorrecto', 'PIN');
  }
  cache.remove(clave);
  return { id: t.id, nombre: t.nombre, rol: t.rol, sucursales: lista_(t.sucursales) };
}

function publicoUsuario_(t) {
  return { id: t.id, nombre: t.nombre, rol: t.rol, sucursales: lista_(t.sucursales), activa: t.activa === undefined ? true : verdad_(t.activa) };
}

/* ====================== Acceso a hojas ====================== */

function hoja_(nombre) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nombre);
  if (!sh) throw error_('Falta la hoja ' + nombre + '. Ejecute setup().');
  return sh;
}

/** Devuelve las filas como objetos; _fila = número de fila en la hoja. */
function tabla_(nombre) {
  var sh = hoja_(nombre), n = sh.getLastRow();
  if (n < 2) return [];
  var cols = ESQUEMA[nombre];
  var vals = sh.getRange(2, 1, n - 1, cols.length).getValues();
  return vals.map(function (fila, i) {
    var o = { _fila: i + 2 };
    cols.forEach(function (c, j) { o[c] = fila[j]; });
    return o;
  });
}

/** Solo las últimas n filas (rápido en hojas grandes). */
function tablaUltimas_(nombre, n) {
  var sh = hoja_(nombre), ult = sh.getLastRow();
  if (ult < 2) return [];
  var desde = Math.max(2, ult - n + 1), cols = ESQUEMA[nombre];
  return sh.getRange(desde, 1, ult - desde + 1, cols.length).getValues().map(function (fila, i) {
    var o = { _fila: desde + i };
    cols.forEach(function (c, j) { o[c] = fila[j]; });
    return o;
  });
}

function buscar_(nombre, col, valor) {
  var t = tabla_(nombre);
  for (var i = 0; i < t.length; i++) if (String(t[i][col]) === String(valor)) return t[i];
  return null;
}

function agregar_(nombre, obj) {
  hoja_(nombre).appendRow(ESQUEMA[nombre].map(function (c) { return obj[c] === undefined ? '' : obj[c]; }));
}

function actualizar_(nombre, fila, cambios) {
  if (['Pesajes', 'HistorialTaras', 'Auditoria'].indexOf(nombre) >= 0) throw error_('La hoja ' + nombre + ' no se puede modificar');
  var sh = hoja_(nombre), cols = ESQUEMA[nombre];
  Object.keys(cambios).forEach(function (c) {
    var j = cols.indexOf(c);
    if (j >= 0) sh.getRange(fila, j + 1).setValue(cambios[c]);
  });
}

function auditar_(usuario, accion, detalle) {
  agregar_('Auditoria', { fecha: new Date(), usuario: usuario, accion: accion, detalle: detalle });
}

/* ====================== Utilidades ====================== */

function config_() {
  var c = {};
  Object.keys(CONFIG_INICIAL).forEach(function (k) { c[k] = CONFIG_INICIAL[k]; });
  tabla_('Config').forEach(function (r) { var n = Number(r.valor); c[r.clave] = isNaN(n) || r.valor === '' ? r.valor : n; });
  return c;
}

function validarTara_(v) {
  var n = Math.round(Number(v) * 100) / 100, c = config_();
  if (!(n >= Number(c.tara_min_g) && n <= Number(c.tara_max_g))) throw error_('Tara fuera de rango (' + c.tara_min_g + '–' + c.tara_max_g + ' g): ' + v);
  return n;
}

/** Orden del recorrido: primero todo lo que se pesa, después lo que se cuenta; dentro de cada parte, por posición. */
function porParte_(a, b) { return (esUnidades_(a) ? 1 : 0) - (esUnidades_(b) ? 1 : 0) || Number(a.orden) - Number(b.orden); }

/** Producto por unidades (conteo) en vez de peso. Acepta un recipiente o datos de alta (medida, o tara "u"). */
function esUnidades_(x) {
  var m = String(x.medida || '').toUpperCase();
  return m === 'UNIDADES' || m === 'U' || String(x.tara_g).trim().toLowerCase() === 'u';
}

function metodo_(m) { return m === 'BLUETOOTH' ? 'BLUETOOTH' : 'MANUAL'; }
function verdad_(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }
function lista_(v) { return (Array.isArray(v) ? v : String(v || '').split(',')).map(function (s) { return String(s).trim(); }).filter(String); }
function fechaOp_(d) { return Utilities.formatDate(d, TZ, 'yyyy-MM-dd'); }
function fechaTxt_(v) { return v instanceof Date ? fechaOp_(v) : String(v); }
function iso_(d) { return Utilities.formatDate(d, TZ, "yyyy-MM-dd'T'HH:mm:ss"); }
function error_(msg, codigo) { var e = new Error(msg); e.codigo = codigo; return e; }

/** Copia sin _fila, con fechas en texto ISO y booleanos reales. */
function limpiar_(o) {
  var r = {};
  Object.keys(o).forEach(function (k) {
    if (k === '_fila' || k === 'pin_hash') return;
    var v = o[k];
    if (v instanceof Date) v = iso_(v);
    else if (k === 'activo' || k === 'activa') v = verdad_(v);
    r[k] = v;
  });
  return r;
}
