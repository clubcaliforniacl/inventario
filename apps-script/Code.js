/**
 * Club California · Inventario con balanza Bluetooth
 * Servidor Google Apps Script (Web App) + Google Sheets como base de datos.
 *
 * Instalación y operación: ver docs/OPERACION.md
 *  1. Crear una Hoja de cálculo → Extensiones → Apps Script → pegar este archivo.
 *  2. Ejecutar setup() una vez (crea hojas, token del equipo y PIN de administración: ver "Registro de ejecución").
 *  3. Implementar → Nueva implementación → Aplicación web · Ejecutar como: Yo · Acceso: Cualquier persona.
 *
 * Reglas:
 *  - Pesajes, HistorialTaras y Auditoria solo reciben filas nuevas (nunca se editan ni borran).
 *  - Toda petición trae el token del equipo; las acciones con datos personales traen usuario + PIN.
 */
var VERSION = '0.29.2';
var TZ = 'America/Santiago';

var ESQUEMA = {
  Sucursales: ['id', 'nombre', 'activa'],
  Turnos: ['sucursal_id', 'dia_semana', 'turnos'],
  Trabajadoras: ['id', 'nombre', 'pin_hash', 'sucursales', 'rol', 'activa', 'fecha_registro'],
  Recipientes: ['id', 'producto', 'sucursal_id', 'orden', 'tara_g', 'activo', 'fecha_registro', 'fecha_verif_tara', 'categoria',
    'medida',    // 0.10.0: '' o PESO = se pesa (gramos) · UNIDADES = conteo manual (accesorios, unitarios)
    'nombre_crm',   // 0.12.0: nombre del producto en el CRM si no es igual al del inventario (vacío = mismo nombre)
    'alias_crm'],   // 0.18.0: otros nombres del CRM que el aprobador ya hizo coincidir en Reposiciones (separados por |)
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
    'metodo', 'peso_antes_g', 'peso_despues_g',  // 0.11.1: reposición pesada con la balanza (cantidad = después − antes)
    'crm_id'],     // 0.15.0: movimiento del CRM aprobado (REPOSICION, SALIDA) o descartado (CRM_IGNORADO)
  // 0.12.0: contraste diario inventario vs. ventas del CRM. Solo se agregan filas; recalcular = filas nuevas con otro calculo_id.
  // periodo: DIA (primera apertura → último cierre) o el turno (AM, PM) cuando el día tiene dos turnos.
  Contraste: ['calculo_id', 'calculado', 'fecha', 'periodo', 'sucursal_id', 'nombre_crm', 'recipientes', 'producto', 'unidad', 'inicio', 'inicio_hora', 'reposicion', 'fin', 'fin_hora',
    'salida', 'vendido_crm', 'retiros_crm', 'diferencia', 'estado', 'sugerencia', 'calculado_por',
    'merma_pct', 'precio_prom', 'valor_merma',    // merma por ventas: % de lo vendido y en pesos (precio promedio = total vendido / cantidad)
    'stock_crm', 'dif_stock', 'stock_estado', 'stock_origen', 'stock_hora',  // stock del CRM al momento del cierre vs. lo pesado
    'venta_tarde'],  // 0.13.1: parte de vendido_crm que se registró en el CRM después del pesaje y antes de terminar el cierre
  // Foto del stock de la sucursal en el CRM, tomada apenas termina cada cierre (el CRM no guarda historial). Solo se agregan filas.
  StockCRM: ['foto_id', 'fecha_hora', 'fecha', 'sucursal_id', 'turno', 'procedimiento_id', 'origen', 'producto_crm', 'stock'],
  // 0.13.0: cada apertura y cierre terminado contra el stock online (CRM) llevado a la hora del pesaje; en cierres, además contra las ventas del turno.
  // Solo se agregan filas; vale el último calculo_id de cada procedimiento.
  ComparacionCRM: ['calculo_id', 'calculado', 'procedimiento_id', 'fecha', 'sucursal_id', 'turno', 'tipo', 'nombre_crm', 'recipientes', 'producto', 'unidad', 'fisico', 'hora',
    'stock_crm', 'dif_stock', 'stock_estado', 'salida', 'vendido_crm', 'retiros_crm', 'diferencia', 'venta_estado', 'venta_tarde'],
  // Índice (se sobrescribe): último pesaje vigente por recipiente y el del procedimiento anterior, para comparar rápido
  Ultimos: ['recipiente_id', 'procedimiento_id', 'pesaje_id', 'fecha_hora', 'neto_g', 'tipo', 'turno', 'ant_procedimiento_id', 'ant_neto_g', 'ant_tipo', 'ant_turno', 'ant_fecha_hora'],
  // 0.16.0: efectivo. CONTEO = lo contado al terminar una apertura o cierre · RETIRO = lo que sacó administración. Solo se agregan filas;
  // corregir un conteo = fila nueva con anula_id; anular un retiro = fila ANULACION. Nunca se envía a las vendedoras ni por la API.
  Caja: ['id', 'fecha_hora', 'sucursal_id', 'procedimiento_id', 'tipo', 'monto', 'trabajadora_id', 'observacion', 'anula_id', 'motivo', 'registrado',
    'billetes', 'monedas',   // CONTEO: monto = billetes + monedas
    'retirado_por'],         // RETIRO: id de quien sacó el dinero (lo anota administración)
  Config: ['clave', 'valor'],
  // 0.18.0: copia de lo que se borró con "Borrar procedimiento" (fila completa en JSON), para poder revisarlo o recuperarlo
  Borrados: ['fecha', 'usuario', 'motivo', 'procedimiento_id', 'hoja', 'datos']
};

/**
 * Horario de los turnos (informado por administración, 2026-12-19). Solo se usa para la foto de stock de respaldo
 * cuando un cierre no se registra: 15 minutos después del fin del turno.
 *  Lunes a sábado: AM 09:30–16:00 · PM 15:00–21:00 (cambio de turno entre 15 y 16) · Domingo: turno único 10:00–17:00.
 */
var HORARIOS_TURNO = { AM: ['09:30', '16:00'], PM: ['15:00', '21:00'], UNICO: ['10:00', '17:00'] };

var CONFIG_INICIAL = {
  tara_tolerancia_g: 0.3,         // diferencia aceptada al verificar una tara
  tara_min_g: 50, tara_max_g: 400, // rango razonable de taras
  apertura_vs_cierre_tol_g: 2,
  dif_alerta_pct: 30,
  traspaso_max_min: 120,           // el traspaso de turno solo vale si el cierre terminó hace menos de esto
  merma_turno_pct: 1,             // 0.19.0: merma aceptada en un turno, como % de lo vendido en el turno
  merma_margen_g: 0.2,            // 0.19.0: diferencia por cepa y turno que se atribuye a la balanza (en unidades, 0)
  contraste_tol_g: 2               // contraste con ventas: diferencia aceptada en productos que se pesan (en unidades no hay tolerancia)
};

/**
 * Inicio oficial de las estadísticas (decisión de administración, 2026-12-19). Lo anterior es prueba piloto: se conserva en las hojas,
 * pero el panel no lo mezcla con lo oficial y la primera apertura oficial no se compara con el último cierre del piloto.
 */
var INICIO_OFICIAL = '2026-12-22';   // martes 22 (decisión de administración, 19-12)
var INICIO_MOV_CRM = '2026-12-20';   // las entradas y salidas del CRM se pueden aprobar desde antes, también en la prueba

/** 0.14.0: únicos usuarios (id en Trabajadoras) que ven "Vendido en este turno". No basta el rol ADMIN. */
var VENTAS_TURNO_USUARIOS = ['TD602D5', 'TEAC528'];   // 0.20.3: Felipe y Christine
/** 0.15.0: únicos usuarios que aprueban las entradas y salidas de stock del CRM. */
var APRUEBAN_CRM_USUARIOS = ['TD602D5'];
/** 0.16.0: únicos usuarios que ven el efectivo y registran retiros. */
var CAJA_USUARIOS = ['TD602D5'];
// 0.20.5: ven el efectivo sin poder corregirlo (Daniel). 0.22.1: en tiempo real; registran retiros, pero no corrigen ni anulan
var CAJA_LECTURA = ['TAE3C83'];
var CAJA_CORTE_HORA = '22:30';
/** 0.18.0: quiénes pueden borrar un procedimiento hecho por error (solo el último de cada sucursal). */
var BORRA_PROC_USUARIOS = ['TD602D5'];
/** Aprobación automática antes de los cierres (decisión de administración). Día de turno único: cierra a las 17:00. */
var HORAS_AUTO_CRM = { NORMAL: ['15:00', '20:40'], UNICO: ['15:00', '16:40'] };
var DIAS_MOV_CRM = 14;   // cuántos días hacia atrás se buscan movimientos por aprobar

/** Último pesaje sin los datos del piloto (desde el inicio oficial en adelante). No modifica la hoja. */
function sinPiloto_(x) {
  if (!x || fechaOp_(new Date()) < INICIO_OFICIAL) return x;
  var previo = function (f) { return f && fechaOp_(new Date(f)) < INICIO_OFICIAL; };
  if (previo(x.fecha_hora)) return null;
  if (!previo(x.ant_fecha_hora)) return x;
  return Object.assign({}, x, { ant_procedimiento_id: '', ant_neto_g: '', ant_tipo: '', ant_turno: '', ant_fecha_hora: '' });
}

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

/** 0.17.1: si el administrador general olvida su PIN. Solo se ejecuta desde este editor; el PIN nuevo queda en el registro. */
function nuevoPinAdministradorGeneral() {
  var t = buscar_('Trabajadoras', 'id', CAJA_USUARIOS[0]);
  if (!t) throw new Error('No existe el usuario ' + CAJA_USUARIOS[0]);
  var pin = String(Math.floor(1000 + Math.random() * 9000));
  actualizar_('Trabajadoras', t._fila, { pin_hash: hashPin_(t.id, pin) });
  auditar_(t.id, 'PIN_RECUPERADO', t.id);
  Logger.log('PIN nuevo de ' + t.nombre + ': ' + pin + ' (cámbielo en Recipientes > Mi PIN)');
}

/** Agrega al encabezado las columnas nuevas (siempre al final). No toca los datos. */
function migrarEsquema_() {
  // 0.21.0: copia de seguridad antes de cambiar columnas (no en la instalación inicial)
  if (PropertiesService.getScriptProperties().getProperty('ESQUEMA_VER')) { try { respaldoInventario('Antes de actualizar'); } catch (e) { Logger.log('Respaldo previo: ' + e.message); } }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(ESQUEMA).forEach(function (nombre) {
    var sh = ss.getSheetByName(nombre);
    if (!sh) { sh = ss.insertSheet(nombre); }   // hoja nueva de una versión posterior (ej. Movimientos)
    if (sh.getLastRow() === 0) { sh.appendRow(ESQUEMA[nombre]); sh.setFrozenRows(1); sh.getRange(1, 1, 1, ESQUEMA[nombre].length).setFontWeight('bold'); return; }
    var cols = ESQUEMA[nombre], n = sh.getLastColumn();
    var actual = sh.getRange(1, 1, 1, Math.max(n, 1)).getValues()[0];
    for (var j = 0; j < cols.length; j++) if (actual[j] !== cols[j] && (j >= n || actual[j] === '')) sh.getRange(1, j + 1).setValue(cols[j]).setFontWeight('bold');
  });
  try { ingresosIniciales_(); } catch (e) { Logger.log('Ingresos: ' + e.message); }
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
  // 0.21.0: por dirección web solo se acepta ping y exportar (un PIN o una sesión nunca deben ir en una URL)
  var q = e && e.parameter ? e.parameter : {};
  if (q.accion !== 'ping' && q.accion !== 'exportar') return responder_({ ok: false, error: 'Use POST', codigo: 'METODO' });
  return responder_(manejar_(q));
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
  login: ['USUARIO', function (d, u) { return { usuario: publicoUsuario_(u), sesion: u.sesion_nueva || '', sesion_expira: u.sesion_expira || '', sesion_fija: !!u.sesion_fija }; }],
  salir: ['USUARIO', function (d, u) { if (u.sesion_actual) PropertiesService.getScriptProperties().deleteProperty(u.sesion_actual); return {}; }, 'SIN_BLOQUEO'],   // 0.24.0: «Salir» anula la llave también en el servidor
  cambiar_pin: ['USUARIO', accCambiarPin_],
  pin_desbloquear: ['ADMIN', accDesbloquear_],   // 0.21.0
  recipientes_listar: ['USUARIO', accRecipientesListar_],
  recipiente_crear: ['ADMIN', function (d, u) { return { recipiente: crearRecipiente_(d, u.id) }; }],
  recipiente_editar: ['ADMIN', accRecipienteEditar_],
  recipientes_desactivar: ['ADMIN', accRecipientesDesactivar_],   // 0.28.0: varios a la vez desde el aviso de «Se acabó»
  agotado_dejar: ['ADMIN', accAgotadoDejar_],   // 0.26.0: «Dejar activo» en el aviso de «Se acabó»
  recipientes_cargar: ['ADMIN', accRecipientesCargar_],
  tara_registrar: ['USUARIO', accTaraRegistrar_],
  historial_taras: ['USUARIO', accHistorialTaras_],
  trabajadoras_listar: ['ADMIN', function () { return { trabajadoras: tabla_('Trabajadoras').map(publicoUsuario_) }; }],
  trabajadora_guardar: ['ADMIN', accTrabajadoraGuardar_],
  procedimiento_estado: ['USUARIO', accProcEstado_],
  procedimiento_iniciar: ['USUARIO', accProcIniciar_],
  pesajes_guardar: ['USUARIO', accPesajesGuardar_],
  procedimiento_terminar: ['USUARIO', accProcTerminar_],
  caja_contar: ['USUARIO', accCajaContar_],      // 0.16.0: solo recibe el monto; no devuelve nada
  caja_ver: ['ADMIN', accCajaVer_, 'SIN_BLOQUEO'],   // estas cuatro exigen estar en CAJA_USUARIOS
  caja_retiro: ['ADMIN', accCajaRetiro_],
  avisos_ver: ['ADMIN', accAvisosVer_, 'SIN_BLOQUEO'],   // 0.22.0: solo Felipe (exigirCaja_)
  avisos_guardar: ['ADMIN', accAvisosGuardar_],
  avisos_probar: ['ADMIN', accAvisosProbar_, 'SIN_BLOQUEO'],
  ingresos_ver: ['ADMIN', accIngresosVer_, 'SIN_BLOQUEO'],   // 0.25.0: solo Felipe (exigirCaja_)
  equipo_nombrar: ['ADMIN', accEquipoNombrar_],
  caja_anular: ['ADMIN', accCajaAnular_],
  caja_corregir: ['ADMIN', accCajaCorregir_],
  procedimiento_traspasar: ['USUARIO', accProcTraspasar_],
  procedimiento_entregar: ['USUARIO', accProcEntregar_],
  reposicion_registrar: ['ADMIN', accReposicionRegistrar_],
  reposicion_anular: ['ADMIN', accReposicionAnular_],
  panel_datos: ['ADMIN', accPanelDatos_, 'SIN_BLOQUEO'],   // 0.21.1: solo lee; así no detiene a las tablets mientras carga
  bajo_stock: ['ADMIN', accBajoStock_, 'SIN_BLOQUEO'],   // 0.19.0
  stock_ahora: ['ADMIN', accStockAhora_, 'SIN_BLOQUEO'],   // 0.20.0
  turnos_guardar: ['ADMIN', accTurnosGuardar_],
  // 0.12.0: contraste con el CRM. SIN_BLOQUEO: consultan el CRM fuera del bloqueo para no detener a las vendedoras.
  contraste_calcular: ['ADMIN', accContrasteCalcular_, 'SIN_BLOQUEO'],
  resumen_periodo: ['ADMIN', accResumenPeriodo_, 'SIN_BLOQUEO'],   // 0.17.0
  crm_nombres: ['ADMIN', accCrmNombres_, 'SIN_BLOQUEO'],
  crm_movimientos: ['ADMIN', accCrmMovimientos_, 'SIN_BLOQUEO'],   // 0.15.0: exigen estar en APRUEBAN_CRM_USUARIOS
  crm_mov_resolver: ['ADMIN', accCrmMovResolver_, 'SIN_BLOQUEO'],
  ventas_turno: ['ADMIN', accVentasTurno_, 'SIN_BLOQUEO'],   // 0.14.0: además exige estar en VENTAS_TURNO_USUARIOS
  procedimiento_borrar: ['ADMIN', accProcBorrar_],   // 0.18.0: además exige estar en BORRA_PROC_USUARIOS
  procedimiento_comparar: ['USUARIO', accProcComparar_, 'SIN_BLOQUEO']   // 0.13.0: aviso a la vendedora antes de terminar el cierre
};

function manejar_(req) {
  MEMO_FECHA_ = {}; MEMO_ISO_ = {}; TABLAS_LECTURA_ = null;   // 0.21.4: nada de una petición pasa a la siguiente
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
      usuario = req.sesion ? verificarSesion_(req.usuario, req.sesion) : verificarUsuario_(req.usuario, req.pin);
      if (req.accion === 'login' && !req.sesion) { var fija = !!(req.datos && req.datos.mantener === true) && SESION_FIJA_USUARIOS.indexOf(usuario.id) >= 0, sn = crearSesion_(usuario.id, usuario.pin_hash, fija); usuario.sesion_fija = fija; usuario.sesion_nueva = sn.token; usuario.sesion_expira = sn.expira; registrarIngreso_(usuario.id, req.datos && req.datos.equipo); }
      delete usuario.pin_hash;
      if (def[0] === 'ADMIN' && usuario.rol !== 'ADMIN') return { ok: false, error: 'Solo administración puede hacer esto', codigo: 'PERMISO' };
    }
    if (def[2] === 'SIN_BLOQUEO') { var r0 = def[1](req.datos || {}, usuario) || {}; r0.ok = true; return r0; }
    var lock = LockService.getScriptLock(), res;
    DESPUES_ = [];
    lock.waitLock(15000); EN_BLOQUEO_ = true;
    try {
      res = def[1](req.datos || {}, usuario) || {};
      res.ok = true;
    } finally { EN_BLOQUEO_ = false; lock.releaseLock(); }
    // 0.20.2: tareas que consultan el CRM, ya fuera del bloqueo para no detener a las demás
    while (DESPUES_.length) { var fn = DESPUES_.shift(); try { fn(res); } catch (e2) { Logger.log('Después: ' + e2.message); } }
    asegurarRelojes_();
    return res;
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
    config: config_(),
    ventas_turno: VENTAS_TURNO_USUARIOS,
    sesion_fija: SESION_FIJA_USUARIOS
  };
}

function accCambiarPin_(d, u) {
  if (!/^\d{4}$/.test(String(d.pin_nuevo || ''))) throw error_('El PIN debe tener 4 dígitos');
  var fila = buscar_('Trabajadoras', 'id', u.id);
  actualizar_('Trabajadoras', fila._fila, { pin_hash: hashPin_(u.id, String(d.pin_nuevo)) });
  cerrarSesiones_(u.id, u.sesion_actual);   // 0.21.0: las otras sesiones de esta persona dejan de valer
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
  // 0.29.0: si ya existe pero está inactivo, se reactiva ese (conserva código, tara e historial) en vez de crear otro
  var ina = existentes.filter(function (r) { return !verdad_(r.activo) && normNombre_(r.producto) === normNombre_(producto); })[0];
  if (ina) throw error_('"' + ina.producto + '" ya existe y está inactivo (' + ina.id + '). Reactívelo en Recipientes › Mostrar inactivos, en vez de crear otro.');
  var max = existentes.reduce(function (m, r) { var n = parseInt(String(r.id).split('-')[1], 10); return n > m ? n : m; }, 0);
  var id = d.sucursal_id + '-' + ('00' + (max + 1)).slice(-3);
  var ahora = new Date();
  var orden = Number(d.orden) || (existentes.length + 1);
  var nomCrm = String(d.nombre_crm || '').trim();   // 0.18.0: alta desde Reposiciones con el nombre que tiene en el CRM
  if (normNombre_(nomCrm) === normNombre_(producto)) nomCrm = '';
  agregar_('Recipientes', { id: id, producto: producto, sucursal_id: d.sucursal_id, orden: orden, tara_g: tara, activo: true, fecha_registro: ahora, fecha_verif_tara: unidades ? '' : ahora, categoria: String(d.categoria || '').trim(), medida: unidades ? 'UNIDADES' : 'PESO', nombre_crm: nomCrm });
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
  if (d.nombre_crm !== undefined && String(d.nombre_crm).trim() !== String(r.nombre_crm || '')) cambios.nombre_crm = String(d.nombre_crm).trim();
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

/** 0.28.0: desactiva varios recipientes. Primero revisa todos: si uno no se puede, no cambia ninguno. */
function accRecipientesDesactivar_(d, u) {
  var ids = (Array.isArray(d.ids) ? d.ids : []).map(String).filter(function (id, i, xs) { return id && xs.indexOf(id) === i; });
  if (!ids.length) throw error_('Elija al menos un recipiente');
  if (ids.length > 100) throw error_('Son demasiados recipientes de una vez (máximo 100)');
  var por = {};
  tabla_('Recipientes').forEach(function (r) { por[r.id] = r; });
  ids.forEach(function (id) {
    if (!por[id]) throw error_('Recipiente no existe: ' + id);
    exigirSucursal_(u, por[id].sucursal_id);
  });
  var cambian = ids.filter(function (id) { return verdad_(por[id].activo); });   // los que ya estaban inactivos se saltan (doble toque)
  cambian.forEach(function (id) {
    actualizar_('Recipientes', por[id]._fila, { activo: false });
    auditar_(u.id, 'RECIPIENTE_EDITAR', id + ' antes=' + JSON.stringify({ activo: por[id].activo }) + ' después=' + JSON.stringify({ activo: false }));
  });
  return { desactivados: cambian.length };
}

/** 0.29.0: reactiva los recipientes inactivos que recibieron una entrada de stock. Devuelve sus nombres. */
function reactivarRecipientes_(ids, quien) {
  var hechos = [];
  ids.filter(function (id, i, xs) { return id && xs.indexOf(id) === i; }).forEach(function (id) {
    var r = buscar_('Recipientes', 'id', id);
    if (!r || verdad_(r.activo)) return;
    actualizar_('Recipientes', r._fila, { activo: true });
    auditar_(quien, 'RECIPIENTE_EDITAR', id + ' antes=' + JSON.stringify({ activo: r.activo }) + ' después=' + JSON.stringify({ activo: true }) + ' · entrada de stock');
    hechos.push(r.producto);
  });
  return hechos;
}

/* ---------- 0.26.0: productos marcados «Se acabó», para desactivar su recipiente desde Panel › Movimientos ---------- */

/** Recipientes activos marcados «Se acabó» que siguen en 0. Se quitan solos si vuelve a haber contenido (pesaje, conteo o reposición). */
function agotados_(suc) {
  var recs = {}, procs = {}, reemplazados = {}, marca = {}, movs = {};
  tabla_('Recipientes').forEach(function (r) { if (verdad_(r.activo) && (!suc || r.sucursal_id === suc)) recs[r.id] = r; });
  var ps = tabla_('Pesajes');
  if (!ps.some(function (p) { return p.metodo === 'AGOTADO' && recs[p.recipiente_id]; })) return [];
  tabla_('Procedimientos').forEach(function (p) { procs[p.id] = new Date(p.inicio).getTime(); });
  ps.forEach(function (p) { if (p.reemplaza_id) reemplazados[p.reemplaza_id] = true; });
  // Por orden de procedimiento: una corrección se escribe después, pero vale para el suyo
  var t = function (p) { return procs[p.procedimiento_id] || new Date(p.fecha_hora).getTime(); };
  ps.filter(function (p) { return recs[p.recipiente_id] && !reemplazados[p.id]; }).sort(function (a, b) { return t(a) - t(b); }).forEach(function (p) {
    if (Number(p.neto_g) > 0) delete marca[p.recipiente_id];
    else if (p.metodo === 'AGOTADO' && !marca[p.recipiente_id]) marca[p.recipiente_id] = p;
  });
  var vistos = agotadosVistos_(), nom = nombres_();
  return Object.keys(marca).filter(function (id) {
    var p = marca[id], s = recs[id].sucursal_id;
    if (vistos[id] === p.id) return false;
    movs[s] = movs[s] || reposiciones_(s);
    return !movs[s].some(function (m) { return m.recipiente_id === id && Number(m.cantidad) > 0 && new Date(m.fecha_hora) > new Date(p.fecha_hora); });
  }).map(function (id) {
    var p = marca[id];
    return { recipiente_id: id, producto: recs[id].producto, sucursal_id: recs[id].sucursal_id, pesaje_id: p.id, fecha: iso_(new Date(p.fecha_hora)), marco: nom[p.trabajadora_id] || p.trabajadora_id };
  }).sort(function (a, b) { return a.fecha < b.fecha ? 1 : -1; });
}

function agotadosVistos_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('AGOTADOS_VISTOS') || '{}'); } catch (e) { return {}; } }

/** «Dejar activo»: el aviso no vuelve hasta que el producto tenga contenido y se acabe otra vez. */
function accAgotadoDejar_(d, u) {
  var p = buscar_('Pesajes', 'id', d.pesaje_id);
  if (!p || p.metodo !== 'AGOTADO') throw error_('El aviso ya no existe. Actualice el Panel.');
  exigirSucursal_(u, p.sucursal_id);
  var v = agotadosVistos_(); v[p.recipiente_id] = p.id;
  PropertiesService.getScriptProperties().setProperty('AGOTADOS_VISTOS', JSON.stringify(v));
  auditar_(u.id, 'AGOTADO_DEJAR', p.recipiente_id);
  return {};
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
    // 0.17.1: quien ve el efectivo solo se edita a sí mismo; si no, otro ADMIN podría cambiarle el PIN y entrar como él
    if (d.id !== u.id && CAJA_USUARIOS.indexOf(d.id) >= 0) throw error_('Este usuario está protegido: solo puede cambiarlo su dueño', 'PERMISO');
    var c = {};
    if (nombre) c.nombre = nombre;
    if (sucs) c.sucursales = sucs;
    if (d.rol) c.rol = rol;
    if (d.activa !== undefined) c.activa = !!d.activa;
    if (d.pin) c.pin_hash = hashPin_(d.id, String(d.pin));
    if (d.pin || d.activa === false || d.activa === 'false') cerrarSesiones_(d.id);   // 0.21.0: PIN nuevo o desactivada: fuera de todos los equipos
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

// 0.20.6: días especiales (feriados) con otro horario que el de su día de la semana: 'SUCURSAL|AAAA-MM-DD': 'UNICO' | 'AM+PM' | 'NINGUNO'
// 0.21.1: 25-12 sin turno. 0.29.2: el 01-01 y el 02-01-2027 Vitacura abre con un solo turno (Dirección, 01-01-2027); el domingo 03-01 ya es de un turno. VDM está en pausa; se carga igual por si se reactiva.
var TURNOS_FECHA = { 'VIT|2026-12-24': 'UNICO', 'VIT|2026-12-25': 'NINGUNO', 'VIT|2027-01-01': 'UNICO', 'VIT|2027-01-02': 'UNICO',
  'VDM|2026-12-25': 'NINGUNO', 'VDM|2027-01-01': 'NINGUNO' };
var FILAS_RECIENTES = 6000; // los procedimientos en curso y sus pesajes están siempre entre las últimas filas

function secuenciaDia_(sucursal_id, fecha) {
  var p = fecha.split('-').map(Number);
  var dia = ((new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay() + 6) % 7) + 1; // 1=lunes … 7=domingo
  var t = tabla_('Turnos').filter(function (x) { return x.sucursal_id === sucursal_id && Number(x.dia_semana) === dia; })[0];
  var modo = TURNOS_FECHA[sucursal_id + '|' + fecha] || (t ? String(t.turnos) : 'AM+PM');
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
  var ult = {}; tabla_('Ultimos').forEach(function (x) { var y = sinPiloto_(x); if (y) ult[x.recipiente_id] = limpiar_(y); });
  var res = { fecha: fecha, secuencia: secuencia, recipientes: recs, ultimos: ult, config: config_(),
    reposiciones: reposiciones_(d.sucursal_id).map(function (m) { return { recipiente_id: m.recipiente_id, fecha_hora: iso_(new Date(m.fecha_hora)), cantidad: Number(m.cantidad) }; }) };
  if (d.procedimiento_id) { var pe = procs.filter(function (p) { return p.id === d.procedimiento_id; })[0] || buscar_('Procedimientos', 'id', d.procedimiento_id); res.proc_existe = !!pe; res.proc_estado = pe ? pe.estado : ''; res.pesajes = pesajesVigentes_(d.procedimiento_id).map(limpiar_); }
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
  ult = sinPiloto_(ult);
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
    if (p.reemplaza_id && existentes[p.reemplaza_id] && existentes[p.reemplaza_id].procedimiento_id !== proc.id && !p.admin_correccion) {
      // 0.18.1: la tablet arrastró lo pesado en el procedimiento anterior; no se reemplaza un valor de otro procedimiento
      p.observacion = [p.observacion, p.motivo_correccion].filter(function (x) { return String(x || '').trim(); }).join(' · ');
      p.reemplaza_id = ''; p.motivo_correccion = '';
    }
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
    } else if (p.metodo === 'AGOTADO') {
      // 0.23.0: «Se acabó»: queda en 0, sin pesar ni contar
      neto = 0; bruto = tara; alerta = ''; metodo = 'AGOTADO';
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
  u = sinPiloto_(u);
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
  if (p.tipo === 'CIERRE') DESPUES_.push(function (res) { fotoAlCerrar_(p.id, res); });   // 0.20.2
  return { procedimiento: procPublico_(buscar_('Procedimientos', 'id', p.id), nombres_()) };
}

/**
 * 0.18.0: borra un procedimiento hecho por error (ej. un cierre empezado a la hora equivocada) con sus pesajes y su conteo de efectivo.
 * Solo el último de la sucursal, para no dejar a otro procedimiento apuntando a uno que ya no existe. Lo borrado queda copiado en la hoja Borrados.
 */
function accProcBorrar_(d, u) {
  if (BORRA_PROC_USUARIOS.indexOf(u.id) < 0) throw error_('Su usuario no puede borrar procedimientos', 'PERMISO');
  var procs = tabla_('Procedimientos'), p = procs.filter(function (x) { return x.id === d.id; })[0], motivo = String(d.motivo || '').trim();
  if (!p) throw error_('Procedimiento no existe');
  exigirSucursal_(u, p.sucursal_id);
  if (!motivo) throw error_('Indique el motivo');
  var ini = function (x) { return new Date(x.inicio).getTime() || 0; };
  var posterior = procs.filter(function (x) { return x.sucursal_id === p.sucursal_id && x.id !== p.id && ini(x) >= ini(p); })[0];
  if (posterior) throw error_('Solo se puede borrar el último procedimiento de la sucursal. Después de este está: ' + posterior.tipo + ' ' + posterior.turno + ' del ' + fechaTxt_(posterior.fecha_operacional));
  var pes = tablaUltimas_('Pesajes', FILAS_RECIENTES).filter(function (x) { return x.procedimiento_id === p.id; });
  var caja = tabla_('Caja').filter(function (x) { return x.procedimiento_id === p.id; });
  var deP = function (hoja) { return tablaUltimas_(hoja, 6000).filter(function (x) { return x.procedimiento_id === p.id; }); };
  var comp = deP('ComparacionCRM'), foto = deP('StockCRM');   // comparación con el CRM y foto del stock tomadas al terminarlo
  var ahora = new Date(), copia = function (hoja, filas) {
    return filas.map(function (f) { var o = {}; ESQUEMA[hoja].forEach(function (c) { o[c] = f[c] instanceof Date ? iso_(f[c]) : f[c]; });
      return { fecha: ahora, usuario: u.id, motivo: motivo, procedimiento_id: p.id, hoja: hoja, datos: JSON.stringify(o) }; });
  };
  agregarVarias_('Borrados', copia('Procedimientos', [p]).concat(copia('Pesajes', pes), copia('Caja', caja), copia('ComparacionCRM', comp), copia('StockCRM', foto)));
  var borrar = function (hoja, filas) { var sh = hoja_(hoja); filas.map(function (f) { return f._fila; }).sort(function (a, b) { return b - a; }).forEach(function (n) { sh.deleteRow(n); }); };
  borrar('Pesajes', pes); borrar('Caja', caja); borrar('ComparacionCRM', comp); borrar('StockCRM', foto); borrar('Procedimientos', [p]);
  var recs = {}; pes.forEach(function (x) { recs[x.recipiente_id] = true; });
  tabla_('Ultimos').forEach(function (x) { if (x.procedimiento_id === p.id || x.ant_procedimiento_id === p.id) recs[x.recipiente_id] = true; });
  reconstruirUltimos_(Object.keys(recs));
  auditar_(u.id, 'PROC_BORRAR', p.sucursal_id + ' ' + p.tipo + ' ' + p.turno + ' ' + fechaTxt_(p.fecha_operacional) + ' (' + p.id + ') · ' + pes.length + ' pesajes, ' + caja.length + ' conteos · ' + motivo);
  return { borrados: { pesajes: pes.length, conteos: caja.length } };
}
/** Rehace el índice Ultimos de esos recipientes con los pesajes vigentes de los dos últimos procedimientos de cada uno. */
function reconstruirUltimos_(recIds) {
  if (!recIds.length) return;
  var procs = {}; tabla_('Procedimientos').forEach(function (p) { procs[p.id] = p; });
  var pes = tablaUltimas_('Pesajes', FILAS_RECIENTES), reempl = {}, ult = {};
  pes.forEach(function (x) { if (x.reemplaza_id) reempl[x.reemplaza_id] = true; });
  tabla_('Ultimos').forEach(function (x) { ult[x.recipiente_id] = x; });
  recIds.forEach(function (rid) {
    var porProc = {};
    pes.forEach(function (x) { if (x.recipiente_id === rid && !reempl[x.id] && procs[x.procedimiento_id]) porProc[x.procedimiento_id] = x; });
    var orden = Object.keys(porProc).sort(function (a, b) { return new Date(procs[a].inicio) - new Date(procs[b].inicio); });
    var a = orden.pop(), b = orden.pop(), x = ult[rid];
    if (!a) return;
    var pa = procs[a], ya = porProc[a], nuevo = { recipiente_id: rid, procedimiento_id: a, pesaje_id: ya.id, fecha_hora: ya.fecha_hora, neto_g: ya.neto_g, tipo: pa.tipo, turno: pa.turno };
    if (b) { var yb = porProc[b]; nuevo.ant_procedimiento_id = b; nuevo.ant_neto_g = yb.neto_g; nuevo.ant_tipo = procs[b].tipo; nuevo.ant_turno = procs[b].turno; nuevo.ant_fecha_hora = yb.fecha_hora; }
    if (x) actualizarIndice_(x._fila, nuevo); else agregar_('Ultimos', nuevo);
  });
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

/* ====================== Efectivo en caja (0.16.0) ====================== */

function exigirCaja_(u, ver) { if (CAJA_USUARIOS.indexOf(u.id) < 0 && !(ver && CAJA_LECTURA.indexOf(u.id) >= 0)) throw error_('Su usuario no puede ver el efectivo', 'PERMISO'); }
/** 0.20.5: último corte de las 22:30 (hora de Chile) que ya pasó */
function cajaCorte_(ahora) {
  var off = Date.parse(iso_(ahora) + 'Z') - Math.floor(ahora.getTime() / 1000) * 1000;   // diferencia de la hora local con UTC
  var c = new Date(Date.parse(fechaOp_(ahora) + 'T' + CAJA_CORTE_HORA + ':00Z') - off);
  return c > ahora ? new Date(c.getTime() - 864e5) : c;
}
function montoCaja_(x, minimo) {
  var n = Number(x);
  if (x === '' || x === null || x === undefined || !isFinite(n) || Math.round(n) !== n || n < minimo || n > 100000000) throw error_('Monto inválido');
  return n;
}
/** Conteo de una apertura o cierre. Lo puede enviar cualquiera que haga el procedimiento; la respuesta no trae montos. */
function accCajaContar_(d, u) {
  var p = buscar_('Procedimientos', 'id', d.procedimiento_id);
  if (!p) throw error_('Procedimiento no existe');
  exigirSucursal_(u, p.sucursal_id);
  var bi = montoCaja_(d.billetes, 0), mo = montoCaja_(d.monedas, 0), ahora = new Date(), t = new Date(d.fecha_hora);
  if (!d.id) throw error_('Falta el identificador');
  if (tablaUltimas_('Caja', 3000).some(function (c) { return c.id === d.id; })) return {};   // reenvío
  if (isNaN(t.getTime()) || t > ahora || ahora - t > 864e5) t = ahora;
  agregar_('Caja', { id: d.id, fecha_hora: t, sucursal_id: p.sucursal_id, procedimiento_id: p.id, tipo: 'CONTEO', monto: bi + mo, billetes: bi, monedas: mo, trabajadora_id: u.id, registrado: ahora });
  return {};
}
/** Filas vigentes de una sucursal: sin anuladas, y de cada procedimiento solo el último conteo. */
function cajaVigente_(suc) {
  var filas = tabla_('Caja').filter(function (c) { return c.sucursal_id === suc; }), anul = {}, ult = {};
  filas.forEach(function (c) { if (c.anula_id) anul[c.anula_id] = true; });
  filas = filas.filter(function (c) { return !anul[c.id] && (c.tipo === 'CONTEO' || c.tipo === 'RETIRO'); });
  filas.forEach(function (c) { if (c.tipo === 'CONTEO') ult[c.procedimiento_id] = c.id; });
  return filas.filter(function (c) { return c.tipo === 'RETIRO' || ult[c.procedimiento_id] === c.id; })
    .map(function (c) { return Object.assign({}, c, { t: new Date(c.fecha_hora), monto: Number(c.monto) || 0 }); })
    .sort(function (a, b) { return a.t - b.t; });
}
/**
 * Cada conteo contra el anterior: debería = conteo anterior + ventas en efectivo del CRM − retiros.
 * Se calcula al momento, así un retiro anotado al día siguiente con su hora real corrige solo el conteo que corresponde.
 */
function accCajaVer_(d, u) {
  exigirCaja_(u, true); exigirSucursal_(u, d.sucursal_id);
  var corte = null;   // 0.22.1: Daniel también ve en tiempo real (antes: hasta el corte de las 22:30). Corregir y anular siguen solo para Felipe.   // 0.20.5: solo lectura → datos hasta el corte; 0.20.7: o hasta ahora si tocó Actualizar
  var r = rangoFechas_(d), todo = cajaVigente_(d.sucursal_id).filter(function (c) { return !corte || c.t <= corte; }), procs = {}, prueba = r.hasta < INICIO_OFICIAL;
  var vig = todo.filter(function (c) { return (fechaOp_(c.t) < INICIO_OFICIAL) === prueba; });   // la prueba no se encadena con lo oficial
  var conteos = vig.filter(function (c) { return c.tipo === 'CONTEO'; }), retiros = vig.filter(function (c) { return c.tipo === 'RETIRO'; });
  tabla_('Procedimientos').forEach(function (p) { procs[p.id] = p; });
  var previo = conteos.filter(function (c) { return fechaOp_(c.t) < r.desde; }).pop();
  var inicio = previo || conteos[0], ventas = null, aviso = '';
  if (inicio) {
    if (crmListo_() && typeof crmEfectivo_ === 'function') { try { ventas = crmEfectivo_(d.sucursal_id, inicio.t); } catch (e) { aviso = e.message; } }
    else aviso = 'El CRM no está conectado';   // 0.22.3: el "else" había quedado pegado al filtro del corte y avisaba aunque el CRM sí respondiera
    if (ventas && corte) ventas = ventas.filter(function (v) { return (v.t || v.fecha) <= corte; });
  }
  var entre = function (xs, a, b) { return xs.reduce(function (s, x) { var t = x.t || x.fecha; return t > a && (!b || t <= b) ? s + x.monto : s; }, 0); };
  // 0.18.0: las ventas en efectivo que en el CRM siguen "pendiente" de pago no se suman: se muestran aparte
  var pagadas = ventas ? ventas.filter(function (v) { return !v.pendiente; }) : null, porPagar = ventas ? ventas.filter(function (v) { return v.pendiente; }) : [];
  var paso = function (ant, hasta) {
    var entro = pagadas ? entre(pagadas, ant.t, hasta) : null, salio = entre(retiros, ant.t, hasta);
    return { habia: ant.monto, desde: iso_(ant.t), entro: entro, pendiente: entre(porPagar, ant.t, hasta), salio: salio, deberia: entro === null ? null : ant.monto + entro - salio };
  };
  var filas = [];
  conteos.forEach(function (c, i) {
    var f = fechaOp_(c.t);
    if (f < r.desde || f > r.hasta) return;
    var p = procs[c.procedimiento_id] || {}, x = i ? paso(conteos[i - 1], c.t) : { habia: null, entro: null, pendiente: 0, salio: null, deberia: null };
    // 0.20.4: días ya revisados por administración (fecha en el archivo privado): el conteo queda cuadrado, sin diferencia ni castigo
    if (i && typeof CAJA_REVISADO_HASTA_ !== 'undefined' && f <= CAJA_REVISADO_HASTA_) x.deberia = c.monto;
    filas.push(Object.assign(x, { id: c.id, fecha: iso_(c.t), dia: f, tipo: p.tipo || '', turno: p.turno || '', trabajadora_id: c.trabajadora_id, contado: c.monto, billetes: Number(c.billetes) || 0, monedas: Number(c.monedas) || 0,
      primero: !i, diferencia: x.deberia === null ? null : c.monto - x.deberia, corregido: c.motivo || '' }));
  });
  var ultimo = conteos[conteos.length - 1], cierre = todo.filter(function (c) { return c.tipo === 'CONTEO' && (procs[c.procedimiento_id] || {}).tipo === 'CIERRE'; }).pop();
  // Procedimientos terminados sin conteo (los traspasos no cuentan de nuevo)
  var con = {}; conteos.forEach(function (c) { con[c.procedimiento_id] = true; });
  var sin = inicio ? Object.keys(procs).map(function (k) { return procs[k]; }).filter(function (p) {
    var f = fechaTxt_(p.fecha_operacional);
    return p.sucursal_id === d.sucursal_id && p.estado !== 'EN_CURSO' && !p.traspaso_de && !con[p.id] && f >= r.desde && f <= r.hasta && new Date(p.fin) > conteos[0].t && (!corte || new Date(p.fin) <= corte);
  }).map(function (p) { return { dia: fechaTxt_(p.fecha_operacional), tipo: p.tipo, turno: p.turno }; }) : [];
  return { conteos: filas, sin_conteo: sin, aviso: aviso, ahora: ultimo ? paso(ultimo, corte) : null, ultimo_cierre: cierre ? iso_(cierre.t) : '', corte: corte ? iso_(corte) : '',
    retiros: retiros.filter(function (c) { var f = fechaOp_(c.t); return f >= r.desde && f <= r.hasta; })
      .map(function (c) { return { id: c.id, fecha: iso_(c.t), dia: fechaOp_(c.t), monto: c.monto, retirado_por: c.retirado_por, observacion: c.observacion, registrado: iso_(new Date(c.registrado)) }; }) };
}
function accCajaRetiro_(d, u) {
  exigirCaja_(u, true);   // 0.20.8: Daniel (solo lectura) también registra retiros; anular y corregir siguen solo para Felipe
  exigirSucursal_(u, d.sucursal_id);
  var monto = montoCaja_(d.monto, 1), ahora = new Date(), t = d.fecha_hora ? new Date(d.fecha_hora) : ahora;
  if (!d.id) throw error_('Falta el identificador');
  if (!buscar_('Trabajadoras', 'id', d.retirado_por)) throw error_('Elija quién sacó el dinero');
  if (isNaN(t.getTime()) || t - ahora > 6e4 || ahora - t > 60 * 864e5) throw error_('Fecha u hora inválida');
  if (tabla_('Caja').some(function (c) { return c.id === d.id; })) return {};   // doble toque
  agregar_('Caja', { id: d.id, fecha_hora: t, sucursal_id: d.sucursal_id, tipo: 'RETIRO', monto: monto, retirado_por: d.retirado_por, trabajadora_id: u.id, observacion: String(d.observacion || '').trim(), registrado: ahora });
  return {};
}
function filaCaja_(d, u, tipo) {
  exigirCaja_(u);
  var c = tabla_('Caja').filter(function (x) { return x.id === d.id && x.tipo === tipo; })[0];
  if (!c) throw error_('Registro no encontrado');
  exigirSucursal_(u, c.sucursal_id);
  if (tabla_('Caja').some(function (x) { return x.anula_id === c.id; })) throw error_('Ya estaba corregido o anulado');
  if (!String(d.motivo || '').trim()) throw error_('Indique el motivo');
  return c;
}
function accCajaAnular_(d, u) {
  var c = filaCaja_(d, u, 'RETIRO');
  agregar_('Caja', { id: Utilities.getUuid(), fecha_hora: new Date(), sucursal_id: c.sucursal_id, tipo: 'ANULACION', monto: c.monto, trabajadora_id: u.id, anula_id: c.id, motivo: String(d.motivo).trim(), registrado: new Date() });
  return {};
}
function accCajaCorregir_(d, u) {
  var c = filaCaja_(d, u, 'CONTEO'), bi = montoCaja_(d.billetes, 0), mo = montoCaja_(d.monedas, 0);
  agregar_('Caja', { id: Utilities.getUuid(), fecha_hora: new Date(c.fecha_hora), sucursal_id: c.sucursal_id, procedimiento_id: c.procedimiento_id, tipo: 'CONTEO', monto: bi + mo, billetes: bi, monedas: mo,
    trabajadora_id: c.trabajadora_id, anula_id: c.id, motivo: String(d.motivo).trim(), registrado: new Date() });
  return {};
}

/* ---------- 0.22.0: avisos por correo ----------
 * Los envía el reloj de cada 5 minutos (fotoStockCRM), con la cuenta dueña de la planilla. A quién: lo elige Felipe en el Panel.
 *  · Efectivo: desde las 9:30, por sucursal con turno: una vez si falta la apertura o el conteo, y otra si después el conteo no cuadra.
 *  · Stock: cuando un producto del inventario se agota en el CRM o le quedan menos de AVISO_STOCK_G gramos (una vez por cambio). */
var AVISO_HORA_CAJA = '09:30', AVISO_STOCK_G = 5, AVISO_STOCK_CADA_MIN = 15;
function avisosPara_() {
  try { var x = JSON.parse(PropertiesService.getScriptProperties().getProperty('AVISOS_PARA') || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return []; }
}
function enviarAviso_(tipo, asunto, texto) {
  var para = avisosPara_();
  if (!para.length) return false;
  MailApp.sendEmail({ to: para.join(','), subject: 'Club California · ' + asunto, name: 'Inventario Club California',
    body: texto + '\n\n—\nAviso automático del inventario. Para cambiar quién lo recibe: Panel › Hoy › Avisos por correo.' });
  auditar_('AUTOMATICO', 'AVISO_CORREO', tipo);   // sin montos: Auditoría la ve todo administración
  return true;
}
/** Usuario de efectivo con que el reloj lee la caja (sin corte de las 22:30). */
function usuarioCaja_() { return { id: CAJA_USUARIOS[0], rol: 'ADMIN', sucursales: [] }; }
function pesosTxt_(n) { return (n < 0 ? '−$' : '$') + Math.abs(Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.'); }

/** Revisa el efectivo de la apertura de hoy. Devuelve el aviso (o null si todo cuadra). No envía nada.
 * provisorio: falta la apertura, el conteo o el CRM; se avisa una vez y se sigue revisando hasta poder comparar. */
function revisarCajaApertura_(suc, hoy, ahora) {
  var sec = secuenciaDia_(suc, hoy);
  if (!sec.length) return null;
  var turno = sec[0][1], nomSuc = (buscar_('Sucursales', 'id', suc) || {}).nombre || suc;
  var p = tablaUltimas_('Procedimientos', FILAS_RECIENTES).filter(function (x) {
    return x.sucursal_id === suc && fechaTxt_(x.fecha_operacional) === hoy && x.tipo === 'APERTURA' && x.turno === turno && !x.traspaso_de; })[0];
  var hora = iso_(ahora).slice(11, 16);
  if (!p) return { provisorio: true, asunto: 'Apertura ' + nomSuc + ': no se ha hecho', texto: 'Son las ' + hora + ' y la apertura de hoy en ' + nomSuc + ' todavía no se ha comenzado en el inventario, así que el efectivo no se ha contado.' };
  // Sin conteo de esta apertura no hace falta leer el CRM (se revisa cada 5 minutos mientras está pendiente)
  if (!tablaUltimas_('Caja', 3000).some(function (x) { return x.procedimiento_id === p.id && x.tipo === 'CONTEO'; }))
    return { provisorio: true, asunto: 'Apertura ' + nomSuc + ': falta contar el efectivo', texto: 'Son las ' + hora + ' y en la apertura de hoy en ' + nomSuc + ' (' + (nombres_()[p.trabajadora_id] || p.trabajadora_id) + ') todavía no se ha contado el efectivo.' };
  var r = accCajaVer_({ sucursal_id: suc, desde: hoy, hasta: hoy }, usuarioCaja_());
  var c = r.conteos.filter(function (x) { return x.dia === hoy && x.tipo === 'APERTURA' && x.turno === turno; }).pop();
  if (!c) return { provisorio: true, asunto: 'Apertura ' + nomSuc + ': falta contar el efectivo', texto: 'Son las ' + hora + ' y en la apertura de hoy en ' + nomSuc + ' (' + (nombres_()[p.trabajadora_id] || p.trabajadora_id) + ') todavía no se ha contado el efectivo.' };
  var quien = nombres_()[c.trabajadora_id] || c.trabajadora_id, base = 'Apertura de hoy en ' + nomSuc + ', contó ' + quien + ' a las ' + c.fecha.slice(11, 16) + '.\n\nContado: ' + pesosTxt_(c.contado) + ' (billetes ' + pesosTxt_(c.billetes) + ', monedas ' + pesosTxt_(c.monedas) + ')';
  if (c.diferencia === null) return c.primero ? null : { provisorio: true, asunto: 'Apertura ' + nomSuc + ': efectivo sin comparar', texto: base + '\nNo se pudo comparar con el cierre anterior: ' + (r.aviso || 'el CRM no respondió') + '.' };
  if (!c.diferencia) return null;
  return { asunto: 'Apertura ' + nomSuc + ': ' + (c.diferencia < 0 ? 'faltan ' : 'sobran ') + pesosTxt_(Math.abs(c.diferencia)),
    texto: base + '\nDebería haber: ' + pesosTxt_(c.deberia) + '\n  (cierre anterior ' + pesosTxt_(c.habia) + ' + ventas en efectivo ' + pesosTxt_(c.entro || 0) + ' − retiros ' + pesosTxt_(c.salio || 0) + ')' +
      (c.pendiente ? '\n  Ventas en efectivo que el CRM aún tiene «pendientes» de pago, no sumadas: ' + pesosTxt_(c.pendiente) : '') +
      '\n\nDiferencia: ' + (c.diferencia < 0 ? 'faltan ' : 'sobran ') + pesosTxt_(Math.abs(c.diferencia)) + (Math.abs(c.diferencia) <= 500 ? ' (hasta $500 suele ser vuelto o monedas mal contadas)' : '') +
      '\n\nSi falta un retiro, anótelo en Panel › Efectivo y el cálculo se corrige solo.' };
}

/** Productos del inventario agotados o con menos de AVISO_STOCK_G g, según el stock del CRM. nombre → { estado, stock, unidad } */
function stockCritico_(suc) {
  var mins = crmMinimos_(suc), porClave = {}, res = {};
  Object.keys(mins).forEach(function (k) { porClave[normNombre_(k)] = mins[k]; });
  tabla_('Recipientes').filter(function (r) { return verdad_(r.activo) && r.sucursal_id === suc; }).forEach(function (r) {
    var m = null; clavesCrm_(r).some(function (k) { m = porClave[k]; return !!m; });
    if (!m || !m.visible || res[m.nombre]) return;
    var st = Math.round(Number(m.stock) * 100) / 100, gramos = !esUnidades_(r);
    if (st <= 0) res[m.nombre] = { estado: 'AGOTADO', stock: st, unidad: gramos ? 'g' : 'u', producto: r.producto };
    else if (gramos && st < AVISO_STOCK_G) res[m.nombre] = { estado: 'BAJO', stock: st, unidad: 'g', producto: r.producto };
  });
  return res;
}
/** Compara con lo ya avisado: solo lo nuevo (o lo que pasó de «poco» a «agotado»). No guarda: eso lo hace guardarStockAvisado_ después de enviar. */
function novedadesStock_(suc, actual) {
  var props = PropertiesService.getScriptProperties(), clave = 'AVISO_STOCK_' + suc, antes = {};
  try { antes = JSON.parse(props.getProperty(clave) || '{}'); } catch (e) { antes = {}; }
  var nuevos = Object.keys(actual).filter(function (n) { return !antes[n] || (antes[n] === 'BAJO' && actual[n].estado === 'AGOTADO'); });
  return nuevos.map(function (n) { return Object.assign({ nombre: n }, actual[n]); });
}
/** 0.22.2: se llama con el correo ya enviado (o sin nada que avisar). Si el envío falla, no se guarda y se reintenta a los 15 minutos. */
function guardarStockAvisado_(suc, actual) {
  var guardar = {}; Object.keys(actual).forEach(function (n) { guardar[n] = actual[n].estado; });
  PropertiesService.getScriptProperties().setProperty('AVISO_STOCK_' + suc, JSON.stringify(guardar));
}

/** Lo llama el reloj de cada 5 minutos. Cada parte falla por separado, sin detener el resto. */
function avisosAutomaticos_(ahora) {
  ahora = ahora || new Date();
  if (!avisosPara_().length) return;
  var props = PropertiesService.getScriptProperties(), hoy = fechaOp_(ahora), hhmm = iso_(ahora).slice(11, 16);
  soloLectura_(function () {
    tabla_('Sucursales').filter(function (s) { return verdad_(s.activa); }).forEach(function (s) {
      if (hhmm >= AVISO_HORA_CAJA && props.getProperty('AVISO_CAJA_' + s.id) !== hoy) {
        try {
          var a = revisarCajaApertura_(s.id, hoy, ahora);
          var pend = hoy + '|PENDIENTE', yaAvisado = props.getProperty('AVISO_CAJA_' + s.id) === pend;
          if (a && !(a.provisorio && yaAvisado)) enviarAviso_('EFECTIVO_APERTURA', a.asunto, a.texto);
          var estado = a && a.provisorio ? pend : hoy;   // 0.22.2: si faltaba el conteo, más tarde se revisa si cuadra
          if (!(yaAvisado && estado === pend)) props.setProperty('AVISO_CAJA_' + s.id, estado);
        } catch (e) { Logger.log('Aviso efectivo ' + s.id + ': ' + e.message); }
      }
    });
    var ult = Number(props.getProperty('AVISO_STOCK_T') || 0);
    if (crmListo_() && typeof crmMinimos_ === 'function' && ahora.getTime() - ult >= AVISO_STOCK_CADA_MIN * 6e4) {
      props.setProperty('AVISO_STOCK_T', String(ahora.getTime()));
      tabla_('Sucursales').filter(function (s) { return verdad_(s.activa); }).forEach(function (s) {
        try {
          var critico = stockCritico_(s.id), n = novedadesStock_(s.id, critico);
          if (!n.length) { guardarStockAvisado_(s.id, critico); return; }
          var ag = n.filter(function (x) { return x.estado === 'AGOTADO'; }), po = n.filter(function (x) { return x.estado === 'BAJO'; });
          var lin = function (x) { return '  • ' + x.producto + (x.producto !== x.nombre ? ' (' + x.nombre + ' en el CRM)' : '') + (x.estado === 'BAJO' ? ': quedan ' + String(x.stock).replace('.', ',') + ' g' : ''); };
          var nomSuc = s.nombre || s.id;
          enviarAviso_('STOCK', nomSuc + ': ' + (ag.length ? ag.length + ' agotado' + (ag.length > 1 ? 's' : '') : '') + (ag.length && po.length ? ' y ' : '') + (po.length ? po.length + ' con menos de ' + AVISO_STOCK_G + ' g' : ''),
            'Según el stock del CRM en ' + nomSuc + ' (' + hhmm + '):\n\n' + (ag.length ? 'Agotados:\n' + ag.map(lin).join('\n') + '\n\n' : '') + (po.length ? 'Con menos de ' + AVISO_STOCK_G + ' g:\n' + po.map(lin).join('\n') + '\n\n' : '') +
            'Solo se avisa una vez por producto; si se repone y vuelve a bajar, llega un aviso nuevo.');
          guardarStockAvisado_(s.id, critico);
        } catch (e) { Logger.log('Aviso stock ' + s.id + ': ' + e.message); }
      });
    }
  });
}
/** Ejecutar UNA vez desde el editor de Apps Script (botón «Ejecutar»): Google pide el permiso para enviar correos. */
function autorizarAvisos() {
  Logger.log('Permiso de correo listo. Correos que quedan hoy: ' + MailApp.getRemainingDailyQuota() + '. Avisos a: ' + (avisosPara_().join(', ') || '(nadie todavía: elíjalo en el Panel)'));
}

/* Panel (solo Felipe): a quién se avisa, y un correo de prueba */
function accAvisosVer_(d, u) {
  exigirCaja_(u);
  return { para: avisosPara_(), hora_caja: AVISO_HORA_CAJA, stock_g: AVISO_STOCK_G };
}
function accAvisosGuardar_(d, u) {
  exigirCaja_(u);
  var lista = String(d.para || '').split(/[\s,;]+/).map(function (x) { return x.trim().toLowerCase(); }).filter(String);
  if (lista.length > 5) throw error_('Hasta 5 correos');
  lista.forEach(function (x) { if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(x)) throw error_('Correo inválido: ' + x); });
  PropertiesService.getScriptProperties().setProperty('AVISOS_PARA', JSON.stringify(lista));
  auditar_(u.id, 'AVISOS_CORREO', lista.length + ' destinatario(s)');
  return { para: lista };
}
function accAvisosProbar_(d, u) {
  exigirCaja_(u);
  if (!avisosPara_().length) throw error_('Primero guarde al menos un correo');
  try { enviarAviso_('PRUEBA', 'correo de prueba', 'Este es un correo de prueba de los avisos del inventario.\n\nLlegarán avisos cuando:\n  • a las ' + AVISO_HORA_CAJA + ' la apertura no tenga el efectivo contado, o el conteo no cuadre;\n  • un producto se agote o le queden menos de ' + AVISO_STOCK_G + ' g.'); }
  catch (e) { throw error_('Google aún no da permiso para enviar correos: falta ejecutar «autorizarAvisos» una vez en el editor (' + e.message + ')'); }
  return { enviado: avisosPara_().length };
}

/* ---------- Entradas y salidas del CRM (0.15.0) ----------
 * Se digitan una sola vez, en el CRM. Aquí se leen (solo lectura) y quedan en el inventario cuando se aprueban:
 *   ingreso → REPOSICION (+) · retiro → SALIDA (−) · "no corresponde" → CRM_IGNORADO (ej. corrección del stock, no movió producto).
 * crm_id evita que el mismo movimiento entre dos veces. Anular una fila lo devuelve a pendientes. */

/** Movimientos del CRM ya resueltos y no anulados: crm_id → fila. */
function movCrmResueltos_(suc) {
  var filas = tabla_('Movimientos'), anuladas = {}, res = {};
  filas.forEach(function (m) { if (m.anula_id) anuladas[m.anula_id] = true; });
  filas.forEach(function (m) { if (m.sucursal_id === suc && m.crm_id && !m.anula_id && !anuladas[m.id]) res[String(m.crm_id)] = m; });
  return res;
}
/** crmLeer_ sin los retiros marcados "no corresponde" (no sacaron producto). El stock se sigue calculando con todos los movimientos. */
function leerCrm_(suc, desde, hasta, opc) {
  var crm = crmLeer_(suc, desde, hasta, opc), res = movCrmResueltos_(suc);
  crm.retiros = (crm.retiros || []).filter(function (m) { var x = m.id && res[String(m.id)]; return !x || x.tipo !== 'CRM_IGNORADO'; });
  return crm;
}
function exigirAprobador_(u) { if (APRUEBAN_CRM_USUARIOS.indexOf(u.id) < 0) throw error_('Su usuario no aprueba movimientos del CRM', 'PERMISO'); }
/** Movimientos del CRM desde el inicio oficial que aún no se aprueban ni descartan. */
function movCrmPendientes_(suc) {
  var res = movCrmResueltos_(suc);
  return crmMovimientos_(suc, new Date(Date.now() - DIAS_MOV_CRM * 864e5)).filter(function (m) {
    return (m.tipo === 'ingreso' || m.tipo === 'retiro') && m.cantidad > 0 && !res[m.id] && fechaOp_(new Date(m.fecha)) >= INICIO_MOV_CRM;
  });
}
function accCrmMovimientos_(d, u) {
  exigirAprobador_(u); exigirSucursal_(u, d.sucursal_id);
  if (!crmListo_() || typeof crmMovimientos_ !== 'function') return { disponible: false };
  return { disponible: true, inicio: INICIO_MOV_CRM, pendientes: movCrmRevisados_(d.sucursal_id) };
}
/**
 * Pendientes con su producto del inventario y sus dudas:
 *  - duplicado: ya hay una reposición igual escrita a mano.
 *  - correccion: coincide con la diferencia de stock del último inventario anterior (se ajustó el número, no se movió producto).
 *  - inactivo: solo coincide con un recipiente desactivado (0.29.0). Al aprobar una entrada se reactiva; una salida se anota y sigue inactivo.
 *  - claro: un solo producto posible, misma unidad y sin dudas. Solo estos se aprueban solos.
 */
function movCrmRevisados_(suc) {
  var d = { sucursal_id: suc }, comps = tablaUltimas_('ComparacionCRM', 3000).filter(function (c) { return c.sucursal_id === suc && c.dif_stock !== '' && Number(c.dif_stock) !== 0; });
  var recs = tabla_('Recipientes').filter(function (r) { return r.sucursal_id === d.sucursal_id; });
  var manuales = reposiciones_(d.sucursal_id).filter(function (m) { return m.tipo === 'REPOSICION' && !m.crm_id; });
  return movCrmPendientes_(d.sucursal_id).map(function (m) {
    var k = normNombre_(m.producto), coinc = recs.filter(function (r) { return clavesCrm_(r).indexOf(k) >= 0; }), act = coinc.filter(function (r) { return verdad_(r.activo); });
    var inactivo = !act.length && coinc.length > 0, rs = inactivo ? coinc : act, ids = rs.map(function (r) { return r.id; });
    var dup = m.tipo === 'ingreso' && manuales.filter(function (x) { return ids.indexOf(x.recipiente_id) >= 0 && Number(x.cantidad) === m.cantidad && Math.abs(new Date(x.fecha_hora) - new Date(m.fecha)) < 2 * 864e5; })[0];
    var un = /^u/i.test(m.unidad), con = m.tipo === 'ingreso' ? m.cantidad : -m.cantidad, t = new Date(m.fecha);
    var prev = comps.filter(function (c) { return normNombre_(c.nombre_crm) === k && new Date(c.hora) < t && t - new Date(c.hora) < 3 * 864e5; })
      .sort(function (x, y) { return new Date(x.hora) - new Date(y.hora); }).pop();
    var corr = !!prev && Math.abs(Number(prev.dif_stock) - con) <= (un ? 0 : 1);
    return { id: m.id, fecha: iso_(t), tipo: m.tipo, producto: m.producto, cantidad: m.cantidad, unidad: un ? 'u' : 'g', nota: m.nota, recipientes: ids,
      duplicado: dup ? iso_(new Date(dup.fecha_hora)) : '', correccion: corr, inactivo: inactivo, claro: rs.length === 1 && !(inactivo && m.tipo === 'retiro') && esUnidades_(rs[0]) === un && !dup && !corr };
  });
}
/**
 * Lo llama fotoStockCRM (cada 5 min): en cada hora de HORAS_AUTO_CRM aprueba lo claro que siga pendiente y se haya
 * registrado hasta esa hora. Lo posterior a la última (ej. correcciones del stock tras el cierre) espera a las 15:00 del día siguiente. Lo dudoso, y lo que alguien ya anuló, queda para que lo decida el aprobador. Si el CRM falla, reintenta.
 */
function aprobarAutomatico_(ahora) {
  if (!crmListo_() || typeof crmMovimientos_ !== 'function') return;
  var hoy = fechaOp_(ahora), hhmm = iso_(ahora).slice(11, 16), props = PropertiesService.getScriptProperties();
  if (hoy < INICIO_MOV_CRM || hhmm < HORAS_AUTO_CRM.NORMAL[0]) return;
  if (props.getProperty('ESQUEMA_VER') !== VERSION) migrarEsquema_();
  var vistos = {};
  tabla_('Movimientos').forEach(function (m) { if (m.crm_id) vistos[String(m.crm_id)] = true; });
  tabla_('Sucursales').filter(function (s) { return verdad_(s.activa); }).forEach(function (s) {
    var marca = 'MOV_CRM_AUTO_' + s.id, hora = horasAutoCrm_(s.id, hoy).filter(function (h) { return h <= hhmm; }).pop();
    if (!hora || props.getProperty(marca) === hoy + ' ' + hora) return;
    try {
      var items = movCrmRevisados_(s.id).filter(function (m) { return m.claro && !vistos[m.id] && m.fecha <= hoy + 'T' + hora + ':00'; })
        .map(function (m) { return { crm_id: m.id, accion: 'APROBAR', recipiente_id: m.recipientes[0] }; });
      if (items.length) { var r = resolverMovCrm_(s.id, items, 'AUTOMATICO'); Logger.log('Movimientos del CRM aprobados solos en ' + s.id + ': ' + r.registrados); }
      props.setProperty(marca, hoy + ' ' + hora);
    } catch (e) { Logger.log('Aprobación automática ' + s.id + ': ' + e.message); }
  });
}
/** Horas de aprobación automática del día: antes de cada cierre. */
function horasAutoCrm_(suc, fecha) {
  var ult = secuenciaDia_(suc, fecha).pop();
  if (!ult) return [];   // 0.21.1: día sin turno (NINGUNO): no hay cierres, no hay aprobación automática
  return ult[1] === 'UNICO' ? HORAS_AUTO_CRM.UNICO : HORAS_AUTO_CRM.NORMAL;
}
/** Aprueba o descarta. Cantidad y tipo se vuelven a leer del CRM: no se confía en lo que manda la página. */
function accCrmMovResolver_(d, u) {
  exigirAprobador_(u); exigirSucursal_(u, d.sucursal_id);
  return resolverMovCrm_(d.sucursal_id, d.items || [], u.id);
}
function resolverMovCrm_(suc, items, quien) {
  var d = { sucursal_id: suc }, u = { id: quien };
  if (!items.length) throw error_('No hay movimientos elegidos');
  if (!crmListo_()) throw error_('El CRM no está conectado');
  var crm = {}; crmMovimientos_(d.sucursal_id, new Date(Date.now() - DIAS_MOV_CRM * 864e5)).forEach(function (m) { crm[m.id] = m; });
  var recs = {}; tabla_('Recipientes').forEach(function (r) { recs[r.id] = r; });
  var errores = [], ahora = new Date(), dias = {}, filas = [], nombres = {};
  items.forEach(function (it) {
    var m = crm[String(it.crm_id)];
    if (!m || (m.tipo !== 'ingreso' && m.tipo !== 'retiro')) return errores.push('Un movimiento ya no está en el CRM: actualice la lista');
    var f = { id: Utilities.getUuid(), sucursal_id: d.sucursal_id, trabajadora_id: u.id, metodo: 'CRM', crm_id: m.id };
    if (it.accion === 'IGNORAR') {
      if (!String(it.motivo || '').trim()) return errores.push(m.producto + ': indique el motivo');
      return filas.push(Object.assign(f, { fecha_hora: new Date(m.fecha), recipiente_id: '', tipo: 'CRM_IGNORADO', cantidad: 0, unidad: /^u/i.test(m.unidad) ? 'u' : 'g',
        observacion: m.producto + ' ' + (m.tipo === 'ingreso' ? '+' : '−') + m.cantidad + ' · ' + String(it.motivo).trim() }));
    }
    var r = recs[it.recipiente_id];
    if (!r || r.sucursal_id !== d.sucursal_id) return errores.push(m.producto + ': elija el producto del inventario');
    var un = esUnidades_(r);
    if (un !== /^u/i.test(m.unidad)) return errores.push(m.producto + ': en el CRM está en ' + (un ? 'gramos' : 'unidades') + ' y en el inventario en ' + (un ? 'unidades' : 'gramos'));
    if (!(m.cantidad > 0) || (un && Math.round(m.cantidad) !== m.cantidad)) return errores.push(m.producto + ': cantidad inválida (' + m.cantidad + ')');
    var t = it.fecha_hora ? new Date(it.fecha_hora) : new Date(m.fecha);
    if (isNaN(t.getTime()) || t > ahora || Math.abs(t - new Date(m.fecha)) > 3 * 864e5) return errores.push(m.producto + ': hora inválida');
    var c = Math.round(m.cantidad * 100) / 100;
    nombres[f.id] = m.producto;
    filas.push(Object.assign(f, { fecha_hora: t, recipiente_id: r.id, tipo: m.tipo === 'ingreso' ? 'REPOSICION' : 'SALIDA', cantidad: m.tipo === 'ingreso' ? c : -c, unidad: un ? 'u' : 'g', observacion: m.nota }));
  });
  if (errores.length) throw error_(errores.join(' · '));
  var n = 0, reactivados = [];
  conBloqueo_(function () {   // 0.21.0: bloqueo único (no se suelta el de la acción si ya estaba tomado)
    var res = movCrmResueltos_(d.sucursal_id);   // dentro del bloqueo: dos toques seguidos no lo registran dos veces
    filas = filas.filter(function (f) { if (res[f.crm_id]) return false; res[f.crm_id] = f; return true; });
    if (filas.length) filas.forEach(function (f) { agregar_('Movimientos', f); });
    filas.forEach(function (f) { n++; dias[fechaOp_(new Date(f.fecha_hora))] = true; });
    if (n) auditar_(u.id, 'MOV_CRM', d.sucursal_id + ' · ' + filas.map(function (f) { return f.tipo + ' ' + (f.recipiente_id || f.observacion) + ' ' + f.cantidad; }).join(', ').slice(0, 400));
    recordarNombres_(filas, nombres, u.id);
    reactivados = reactivarRecipientes_(filas.filter(function (f) { return f.tipo === 'REPOSICION'; }).map(function (f) { return f.recipiente_id; }), u.id);   // 0.29.0
  });
  // Ventas CRM de días anteriores ya estaba calculado: se rehace con lo aprobado
  var hoy = fechaOp_(ahora), rehechos = [];
  Object.keys(dias).filter(function (f) { return f < hoy; }).sort().slice(-3).forEach(function (f) {
    try { contrasteEjecutar_(f, d.sucursal_id, u.id); rehechos.push(f); } catch (e) { Logger.log('Recalcular ' + f + ': ' + e.message); }
  });
  return { registrados: n, recalculados: rehechos, reactivados: reactivados };
}

/** 0.18.0: si se aprobó con un producto elegido a mano, ese nombre del CRM queda asociado y la próxima vez se reconoce solo. */
function recordarNombres_(filas, nombres, quien) {
  filas.forEach(function (f) {
    var nom = String(nombres[f.id] || '').trim(), k = normNombre_(nom), r = f.recipiente_id && buscar_('Recipientes', 'id', f.recipiente_id);
    if (!r || !k || clavesCrm_(r).indexOf(k) >= 0) return;
    var al = String(r.alias_crm || '').split('|').map(function (x) { return x.trim(); }).filter(String).concat([nom.replace(/\|/g, '/')]).join(' | ');
    actualizar_('Recipientes', r._fila, { alias_crm: al });
    auditar_(quien, 'NOMBRE_CRM_RECORDADO', r.id + ' ' + r.producto + ' = "' + nom + '"');
  });
}

/** Reposiciones vigentes (no anuladas) de una sucursal, de las últimas filas de Movimientos. */
function reposiciones_(suc) {
  var filas = tablaUltimas_('Movimientos', 3000);
  var anuladas = {}; filas.forEach(function (m) { if (m.anula_id) anuladas[m.anula_id] = true; });
  return filas.filter(function (m) { return m.sucursal_id === suc && (m.tipo === 'REPOSICION' || m.tipo === 'SALIDA') && !m.anula_id && !anuladas[m.id]; });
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
    if (!r || r.sucursal_id !== d.sucursal_id) return errores.push('Fila ' + (i + 1) + ': producto no válido');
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
  // 0.29.0: si el producto estaba inactivo, vuelve a los pesajes
  return { creados: creados.length, reactivados: creados.length ? reactivarRecipientes_(items.map(function (it) { return it.recipiente_id; }), u.id) : [] };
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
  if (repDesp.length) throw error_('Hubo entradas o salidas de stock después del cierre: haga la apertura pesando y contando.');
  var co;  // la persona que entrega firma con su PIN (error con otro código para no cerrar la sesión abierta)
  try { co = verificarUsuario_(d.co_trabajadora_id, d.co_pin, true); delete co.pin_hash; }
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
function accPanelDatos_(d, u) { return soloLectura_(function () { return panelDatos_(d, u); }); }
function panelDatos_(d, u) {
  var t0 = Date.now(), tiempos = {}, marca = function (k) { tiempos[k] = Date.now() - t0; };
  var r0 = rangoFechas_(d), r = r0;
  // El piloto no se mezcla: si el rango cruza el inicio oficial, se muestra desde el inicio. Un rango solo del piloto se ve aparte.
  var piloto = { inicio: INICIO_OFICIAL, recortado: r0.desde < INICIO_OFICIAL && r0.hasta >= INICIO_OFICIAL, es: r0.hasta < INICIO_OFICIAL };
  if (piloto.recortado) r = rangoFechas_({ desde: INICIO_OFICIAL, hasta: r0.hasta });
  var suc = d.sucursal_id || '';
  var procs = tabla_('Procedimientos').filter(function (p) { return enRango_(p.fecha_operacional, r) && (!suc || p.sucursal_id === suc); })
    .map(function (p) { var o = limpiar_(p); o.fecha_operacional = fechaTxt_(p.fecha_operacional); return o; });
  var pes = tabla_('Pesajes').filter(function (p) { return enRango_(p.fecha_hora, r) && (!suc || p.sucursal_id === suc); })
    .map(function (p) { var o = limpiar_(p); delete o.paquete_hex; return o; });
  marca('procedimientos_pesajes');
  var taras = tabla_('HistorialTaras').filter(function (h) { return enRango_(h.fecha, r0); }).map(function (h) { var o = limpiar_(h); delete o.paquete_hex; return o; });
  // Secuencia esperada por día y sucursal (cumplimiento)
  var esperado = [];
  var sucs = tabla_('Sucursales').filter(function (s) { return verdad_(s.activa) && (!suc || s.id === suc); });
  for (var i = 0; i < r.dias; i++) {
    var f = new Date(Date.parse(r.desde + 'T12:00:00Z') + i * 864e5).toISOString().slice(0, 10);
    sucs.forEach(function (s) { secuenciaDia_(s.id, f).forEach(function (x) { esperado.push({ fecha: f, sucursal_id: s.id, tipo: x[0], turno: x[1] }); }); });
  }
  marca('procesos_pesajes_turnos');
  var recipientes = tabla_('Recipientes').map(limpiar_); marca('recipientes');
  var contraste = contrasteVigente_(tabla_('Contraste').filter(function (c) { return enRango_(c.fecha, r) && (!suc || c.sucursal_id === suc); })); marca('contraste');
  var comparaciones = comparacionVigente_(tabla_('ComparacionCRM').filter(function (c) { return enRango_(c.fecha, r) && (!suc || c.sucursal_id === suc); })); marca('comparaciones');
  var movimientos = tabla_('Movimientos').filter(function (m) { return enRango_(m.fecha_hora, r) && (!suc || m.sucursal_id === suc); }).map(limpiar_); marca('movimientos');
  var sistema = estadoSistema_(); marca('sistema');
  tiempos.propiedades = Object.keys(PropertiesService.getScriptProperties().getKeys ? PropertiesService.getScriptProperties().getKeys() : PropertiesService.getScriptProperties().getProperties()).length; marca('contar_propiedades');
  var res = {
    ve_caja: !!u && (CAJA_USUARIOS.indexOf(u.id) >= 0 || CAJA_LECTURA.indexOf(u.id) >= 0),   // 0.16.0
    caja_lectura: !!u && CAJA_USUARIOS.indexOf(u.id) < 0 && CAJA_LECTURA.indexOf(u.id) >= 0,   // 0.20.5
    borra_proc: !!u && BORRA_PROC_USUARIOS.indexOf(u.id) >= 0,   // 0.18.0
    aprueba_crm: !!u && APRUEBAN_CRM_USUARIOS.indexOf(u.id) >= 0 && crmListo_(),   // 0.15.0
    piloto: piloto, rango: r, hoy: fechaOp_(new Date()), config: config_(), procedimientos: procs, pesajes: pes, taras: taras, esperado: esperado,
    recipientes: recipientes, contraste: contraste, comparaciones: comparaciones,
    crm: { instalado: typeof crmLeer_ === 'function', conectado: !!PropertiesService.getScriptProperties().getProperty('CRM_REFRESH_TOKEN') },
    movimientos: movimientos, agotados: agotados_(suc),   // 0.26.0
    trabajadoras: tabla_('Trabajadoras').map(publicoUsuario_),
    sucursales: tabla_('Sucursales').map(limpiar_),
    turnos: tabla_('Turnos').map(limpiar_),
    sistema: sistema   // 0.21.0: respaldo y bloqueos de PIN
  };
  marca('total'); res.tiempos_ms = tiempos;   // 0.21.1: para revisar si el Panel se pone lento
  return res;
}

/**
 * 0.19.0: bajo stock. Usa el mínimo de cada producto en el CRM (products.stock_min), el mismo con que avisa el CRM.
 * Compara el stock de la sucursal en el CRM y el último pesaje o conteo del inventario (más entradas y salidas aprobadas después).
 */
function accBajoStock_(d, u) {
  var suc = d.sucursal_id;
  if (!suc) throw error_('Elija una sucursal');
  if (!crmListo_() || typeof crmMinimos_ !== 'function') return { disponible: false };
  var r2 = function (n) { return Math.round(n * 100) / 100; };
  var mins = crmMinimos_(suc), porClave = {};
  Object.keys(mins).forEach(function (k) { porClave[normNombre_(k)] = mins[k]; });
  var ult = {}; tabla_('Ultimos').forEach(function (x) { ult[x.recipiente_id] = x; });
  var anul = {}, movs = tabla_('Movimientos').filter(function (m) { return m.sucursal_id === suc; });
  movs.forEach(function (m) { if (m.anula_id) anul[m.anula_id] = true; });
  movs = movs.filter(function (m) { return (m.tipo === 'REPOSICION' || m.tipo === 'SALIDA') && !anul[m.id]; });
  var grupos = {}, usados = {};
  tabla_('Recipientes').filter(function (r) { return verdad_(r.activo) && r.sucursal_id === suc; }).forEach(function (r) {
    var m = null; clavesCrm_(r).some(function (k) { m = porClave[k]; return !!m; });
    if (!m || !(m.minimo > 0)) return;
    usados[m.nombre] = true;
    var g = grupos[m.nombre] = grupos[m.nombre] || { producto: r.producto, nombre_crm: m.nombre, minimo: m.minimo, stock_crm: r2(m.stock), unidad: esUnidades_(r) ? 'u' : 'g', recipientes: [], inventario: 0, completo: true, pesado: '' };
    g.recipientes.push(r.id);
    var x = ult[r.id];
    if (!x || x.neto_g === '' || x.neto_g === null) { g.completo = false; return; }
    var t = new Date(x.fecha_hora).getTime();
    var mov = movs.filter(function (mv) { return mv.recipiente_id === r.id && new Date(mv.fecha_hora).getTime() > t; }).reduce(function (s, mv) { return s + Number(mv.cantidad); }, 0);
    g.inventario += Number(x.neto_g) + mov;
    if (!g.pesado || iso_(new Date(x.fecha_hora)) > g.pesado) g.pesado = iso_(new Date(x.fecha_hora));
  });
  var filas = Object.keys(grupos).map(function (k) {
    var g = grupos[k]; g.recipientes = g.recipientes.join(','); g.inventario = g.completo ? r2(g.inventario) : null;
    g.bajo_crm = g.stock_crm <= g.minimo; g.bajo_inv = g.inventario !== null && g.inventario <= g.minimo;
    return g;
  });
  // Cepas con mínimo en el CRM que no están en el inventario de la sucursal (solo las que se venden por gramos)
  var fuera = Object.keys(mins).map(function (k) { return mins[k]; }).filter(function (m) { return !usados[m.nombre] && m.minimo > 0 && m.visible && m.unidad === 'g' && m.stock <= m.minimo; })
    .map(function (m) { return { nombre_crm: m.nombre, minimo: m.minimo, stock_crm: r2(m.stock), unidad: 'g' }; });
  return { disponible: true, leido: iso_(new Date()), filas: filas, fuera: fuera };
}

/** 0.20.0: stock actual del CRM por recipiente (para el procedimiento en curso en Inventario por día). Solo lectura. */
function accStockAhora_(d, u) {
  var suc = d.sucursal_id;
  if (!suc) throw error_('Elija una sucursal');
  if (!crmListo_() || typeof crmStockSucursal_ !== 'function') return { disponible: false };
  var st = crmStockSucursal_(suc), porClave = {}, grupos = {}, out = {};
  Object.keys(st).forEach(function (n) { var k = normNombre_(n); porClave[k] = { nombre: n, stock: (porClave[k] ? porClave[k].stock : 0) + Number(st[n]) }; });
  tabla_('Recipientes').filter(function (r) { return r.sucursal_id === suc; }).forEach(function (r) {
    var m = null; clavesCrm_(r).some(function (k) { m = porClave[k]; return !!m; });
    if (!m) return;
    (grupos[m.nombre] = grupos[m.nombre] || []).push(r.id);
    out[r.id] = { stock: Math.round(m.stock * 1000) / 1000, nombre: m.nombre };
  });
  Object.keys(out).forEach(function (id) { out[id].recipientes = grupos[out[id].nombre].join(','); });
  return { disponible: true, hora: iso_(new Date()), recipientes: out };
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
 * Ver docs/OPERACION.md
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

/* ====================== Contraste con ventas del CRM (0.12.0) ====================== */
/*
 * La lectura del CRM está en el archivo Contraste.gs (no se publica en GitHub). Ese archivo define:
 *  - crmLeer_(sucursal_id, desde: Date, hasta: Date, {hastaDatos, stockActual}) →
 *      { ventas: [{fecha, producto, cantidad, total, pedido}], pedidos: [{fecha, salio, producto, cantidad}], pedidosDesde: Date,   (0.27.0: pedidos online)
 *        movimientos: [{fecha, producto, cantidad, tipo}], retiros: [...],
 *        posteriores: ventas y movimientos después de "hasta", stock: {nombre: cantidad} (stock actual) o null, stock_hora }
 *  - crmStockSucursal_(sucursal_id) → {nombre: cantidad}  (stock actual de la sucursal)
 *  - crmProductos_() → ['nombre', …]  (productos visibles del CRM)
 * Aquí está todo el cálculo, que no depende del CRM y se prueba con datos de ejemplo.
 */

/** Nombre normalizado para comparar: minúsculas, sin tildes, sin espacios repetidos. */
function normNombre_(s) {
  // 0.20.1: "Producto (regalo)" es el mismo producto entregado gratis: también sale del stock y cuenta como salida
  // 0.27.0: "Producto (-$8.500)" y "Producto (-100%)" son el mismo producto vendido con descuento
  return String(s || '').replace(/(?:\s*\(\s*(?:regalos?|[-\u2212]\s*\$?\s*[\d.,]+\s*%?)\s*\))+\s*$/i, '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ]+/g, ' ').trim();
}

/** Parecido entre dos nombres (0 a 1), para sugerir a qué producto corresponde un nombre del CRM. */
function parecido_(a, b) {
  a = normNombre_(a); b = normNombre_(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.replace(/ /g, '') === b.replace(/ /g, '')) return 0.95;
  var ta = a.split(' '), tb = b.split(' '), comunes = ta.filter(function (x) { return tb.indexOf(x) >= 0; }).length;
  return comunes / (ta.length + tb.length - comunes);   // sin "contiene": "MAC x Runtz" no es "Runtz"
}

function sugerir_(nombre, opciones) {
  var mejor = '', p = 0;
  opciones.forEach(function (o) { var x = parecido_(nombre, o); if (x > p) { p = x; mejor = o; } });
  return p >= 0.6 ? mejor : '';
}

/** Clave con que se busca un producto del inventario en el CRM. */
function claveCrm_(r) { return normNombre_(r.nombre_crm || r.producto); }
/** 0.18.0: claves con que se reconoce un producto en las entradas y salidas del CRM: su nombre más los que ya se eligieron a mano. */
function clavesCrm_(r) { return [claveCrm_(r)].concat(String(r.alias_crm || '').split('|').map(normNombre_).filter(String)); }

/**
 * Inventario de un día por producto: primer pesaje/conteo de una APERTURA y último de un CIERRE,
 * con su hora, y las reposiciones entre ambos. Las correcciones usan el valor nuevo con la hora del original.
 */
function datosDia_(fecha, suc) {
  var procs = {};
  tabla_('Procedimientos').forEach(function (p) { if (p.sucursal_id === suc && fechaTxt_(p.fecha_operacional) === fecha) procs[p.id] = p; });
  return { procs: procs, pesajes: tabla_('Pesajes').filter(function (x) { return procs[x.procedimiento_id]; }),
    recs: tabla_('Recipientes').filter(function (r) { return r.sucursal_id === suc; }), repos: reposiciones_(suc).filter(function (m) { return m.tipo === 'REPOSICION'; }) };   // las salidas se descuentan desde los retiros del CRM
}

/** turno: null = todo el día; 'AM' / 'PM' = solo la apertura y el cierre de ese turno. */
function inventarioDia_(datos, turno) {
  var procs = {};
  Object.keys(datos.procs).forEach(function (id) { if (!turno || datos.procs[id].turno === turno) procs[id] = datos.procs[id]; });
  var todos = datos.pesajes.filter(function (x) { return procs[x.procedimiento_id]; });
  var porId = {}, reemplazados = {};
  todos.forEach(function (x) { porId[x.id] = x; if (x.reemplaza_id) reemplazados[x.reemplaza_id] = true; });
  var hora = function (x) { var o = x; while (o.reemplaza_id && porId[o.reemplaza_id]) o = porId[o.reemplaza_id]; return new Date(o.fecha_hora); };
  var porRec = {};
  todos.forEach(function (x) {
    if (reemplazados[x.id]) return;
    var pr = procs[x.procedimiento_id], tipo = pr.tipo, h = hora(x), e = porRec[x.recipiente_id] = porRec[x.recipiente_id] || {};
    if (tipo === 'APERTURA' && (!e.ini || h < e.ini.h)) e.ini = { v: Number(x.neto_g), h: h };
    if (tipo === 'CIERRE' && (!e.fin || h > e.fin.h)) e.fin = { v: Number(x.neto_g), h: h, lim: pr.estado !== 'EN_CURSO' && pr.fin ? new Date(pr.fin) : new Date() };
  });
  var repos = datos.repos;
  var recs = datos.recs.filter(function (r) { return verdad_(r.activo) || porRec[r.id]; });
  var desde = null, hasta = null, lim = null;
  var items = recs.map(function (r) {
    var e = porRec[r.id] || {}, it = { rec: r, ini: e.ini || null, fin: e.fin || null, repo: 0 };
    if (it.ini && it.fin && it.fin.h > it.ini.h) {
      it.repo = repos.reduce(function (s, m) { var t = new Date(m.fecha_hora); return m.recipiente_id === r.id && t > it.ini.h && t <= it.fin.h ? s + Number(m.cantidad) : s; }, 0);
      if (!desde || it.ini.h < desde) desde = it.ini.h;
      if (!hasta || it.fin.h > hasta) hasta = it.fin.h;
      if (!lim || it.fin.lim > lim) lim = it.fin.lim;
    }
    return it;
  });
  return { items: items, desde: desde, hasta: hasta, lim: lim };
}

/**
 * Ventas hechas antes del pesaje pero registradas en el CRM después (entre el pesaje y el término del cierre).
 * Solo se reconocen mientras falte producto sin venta y cada una acerque la cuenta; si no, se tratan como ventas posteriores al pesaje.
 */
function ventasTarde_(ventas, k, pesaje, lim, falta, tol) {
  var t = 0;
  if (!lim || !(falta > tol)) return 0;
  // 0.27.0: un pedido online creado después del pesaje no pudo salir antes de él
  ventas.filter(function (x) { var f = new Date(x.fecha); return !x.pedido && normNombre_(x.producto) === k && f > pesaje && f <= lim; })
    .sort(function (x, y) { return new Date(x.fecha) - new Date(y.fecha); })
    .forEach(function (x) { var r = falta - t, q = Number(x.cantidad); if (q > 0 && r > tol && Math.abs(r - q) < r) t += q; });
  return Math.round(t * 100) / 100;
}

/**
 * 0.27.0: pedidos online. El CRM los descuenta al confirmarlos, pero el producto puede seguir en el frasco hasta que se despachan.
 * tomarPedidos_ busca los pedidos que explican COMPLETA una diferencia "falta" (dentro de la tolerancia). Si solo explican una parte,
 * no descuenta nada: un pedido no debe achicar un faltante real.
 */
function tomarPedidos_(pedidos, falta, tol) {
  if (!(falta > tol)) return 0;
  var xs = pedidos.map(function (x) { return Number(x.cantidad) || 0; }).filter(function (q) { return q > 0 && q <= falta + tol; }).slice(-10), mejor = 0, error = Infinity;
  for (var m = 1; m < (1 << xs.length); m++) {
    var t = 0;
    for (var i = 0; i < xs.length; i++) if (m & (1 << i)) t += xs[i];
    if (Math.abs(falta - t) < error) { error = Math.abs(falta - t); mejor = t; }
  }
  return error <= tol + 1e-6 ? Math.round(mejor * 100) / 100 : 0;
}
/** Pedidos de un producto ya descontados en el CRM a la hora t y que todavía no figuraban despachados. */
function pedidosSinSalir_(crm, k, t) {
  return (crm.pedidos || []).filter(function (x) { return normNombre_(x.producto) === k && new Date(x.fecha) <= t && (!x.salio || new Date(x.salio) > t); });
}
/** Cuánto sumar a lo vendido entre los pesajes a y b: negativo = pedidos que seguían en el frasco en b; positivo = anteriores a "a" que salieron después. */
function ajustePedidos_(crm, k, a, b, dif, tol) {
  if (!crm.pedidos || !crm.pedidos.length) return 0;
  var regla = crm.pedidosDesde ? new Date(crm.pedidosDesde) : new Date(0);
  if (dif < -tol) return -tomarPedidos_(pedidosSinSalir_(crm, k, b).filter(function (x) { var f = new Date(x.fecha); return f > a && f >= regla; }), -dif, tol);
  if (dif > tol && a >= regla) return tomarPedidos_(pedidosSinSalir_(crm, k, a), dif, tol);
  return 0;
}

/**
 * Arma las filas del contraste. Un producto del CRM puede corresponder a varios recipientes (ej. "AK-47" y "AK-47 2"): se suman.
 * diferencia = salida del inventario − vendido − retiros (positiva = falta producto que no aparece vendido).
 */
function contrasteArmar_(inv, crm, cfg, sinProducto, foto) {
  var r2 = function (n) { return Math.round(n * 100) / 100; };
  var grupos = {}, orden = [];
  inv.items.forEach(function (it) {
    var k = claveCrm_(it.rec);
    if (!grupos[k]) { grupos[k] = { k: k, items: [] }; orden.push(k); }
    grupos[k].items.push(it);
  });
  var dentro = function (x, a, b) { var t = new Date(x.fecha); return t > a && t <= b; };
  var nombresInv = inv.items.map(function (it) { return it.rec.producto; });
  var filas = orden.map(function (k) {
    var g = grupos[k], u = esUnidades_(g.items[0].rec);
    var completos = g.items.filter(function (it) { return it.ini && it.fin && it.fin.h > it.ini.h; });
    var f = { nombre_crm: g.items[0].rec.nombre_crm || g.items[0].rec.producto, recipientes: g.items.map(function (it) { return it.rec.id; }).join(','),
      producto: g.items.map(function (it) { return it.rec.producto; }).join(' + '), unidad: u ? 'u' : 'g' };
    if (!completos.length || completos.length < g.items.filter(function (it) { return it.ini || it.fin; }).length) {
      var algo = g.items.some(function (it) { return it.ini || it.fin; });
      f.estado = !algo ? 'SIN_REGISTROS' : g.items.some(function (it) { return !it.ini; }) ? 'SIN_APERTURA' : 'SIN_CIERRE';
      if (!algo && !verdad_(g.items[0].rec.activo)) return null;
      return f;
    }
    var a = completos.reduce(function (m, it) { return it.ini.h < m ? it.ini.h : m; }, completos[0].ini.h);
    var b = completos.reduce(function (m, it) { return it.fin.h > m ? it.fin.h : m; }, completos[0].fin.h);
    f.inicio = r2(completos.reduce(function (s, it) { return s + it.ini.v; }, 0));
    f.fin = r2(completos.reduce(function (s, it) { return s + it.fin.v; }, 0));
    f.reposicion = r2(completos.reduce(function (s, it) { return s + it.repo; }, 0));
    f.inicio_hora = a; f.fin_hora = b;
    f.salida = r2(f.inicio + f.reposicion - f.fin);
    f.vendido_crm = r2(crm.ventas.filter(function (x) { return normNombre_(x.producto) === k && dentro(x, a, b); }).reduce(function (s, x) { return s + Number(x.cantidad); }, 0));
    f.retiros_crm = r2((crm.retiros || []).filter(function (x) { return normNombre_(x.producto) === k && dentro(x, a, b); }).reduce(function (s, x) { return s + Number(x.cantidad); }, 0));
    f.diferencia = r2(f.salida - f.vendido_crm - f.retiros_crm);
    var tol = u ? 0 : Number(cfg.contraste_tol_g);
    var lim = completos.reduce(function (m, it) { return it.fin.lim > m ? it.fin.lim : m; }, b);
    var tarde = ventasTarde_(crm.ventas, k, b, lim, f.diferencia, tol);
    if (tarde) { f.venta_tarde = tarde; f.vendido_crm = r2(f.vendido_crm + tarde); f.diferencia = r2(f.diferencia - tarde); }
    var ped = ajustePedidos_(crm, k, a, b, f.diferencia, tol);   // 0.27.0
    if (ped) { f.vendido_crm = r2(f.vendido_crm + ped); f.diferencia = r2(f.diferencia - ped); }
    f.estado = Math.abs(f.diferencia) <= tol ? 'OK' : 'REVISAR';
    f.merma_pct = f.vendido_crm > 0 ? r2(100 * f.diferencia / f.vendido_crm) : '';
    // Merma en pesos: precio promedio del producto (sale_items.price es el total de la línea) en lo vendido del período, o del día leído
    var conPrecio = function (filtro) { var xs = crm.ventas.filter(filtro); var q = xs.reduce(function (s, x) { return s + Number(x.cantidad); }, 0);
      return q > 0 ? xs.reduce(function (s, x) { return s + (Number(x.total) || 0); }, 0) / q : 0; };
    var precio = conPrecio(function (x) { return normNombre_(x.producto) === k && dentro(x, a, b); }) || conPrecio(function (x) { return normNombre_(x.producto) === k; });
    if (precio > 0) { f.precio_prom = Math.round(precio); f.valor_merma = Math.round(f.diferencia * precio); }
    // Stock de la sucursal en el CRM a la hora del cierre: foto tomada al cerrar, llevada a la hora del pesaje
    // con las ventas, retiros e ingresos del CRM entre ambas horas (el CRM descuenta las ventas de su stock).
    if (foto) {
      if (foto.stock[k] === undefined) f.stock_estado = 'NO_EN_CRM';
      else {
        var neto = function (x0, x1) {
          var v = crm.ventas.filter(function (x) { return normNombre_(x.producto) === k && dentro(x, x0, x1); }).reduce(function (s, x) { return s + Number(x.cantidad); }, 0);
          return (crm.movimientos || []).filter(function (m) { return normNombre_(m.producto) === k && dentro(m, x0, x1); })
            .reduce(function (s, m) { var t = String(m.tipo || '').toLowerCase(); return t === 'retiro' ? s + Number(m.cantidad) : t === 'ingreso' ? s - Number(m.cantidad) : s; }, v);
        };
        var est = foto.t >= b ? Number(foto.stock[k]) + neto(b, foto.t) : Number(foto.stock[k]) - neto(foto.t, b);
        est = r2(est - tarde);
        f.stock_crm = r2(est + tomarPedidos_(pedidosSinSalir_(crm, k, b), r2(f.fin - est), tol)); f.dif_stock = r2(f.fin - f.stock_crm);
        f.stock_estado = Math.abs(f.dif_stock) <= tol ? 'OK' : 'REVISAR';
      }
      f.stock_origen = foto.origen; f.stock_hora = foto.t;
    } else if (crm.sinFoto) f.stock_estado = crm.sinFoto;
    return f;
  }).filter(Boolean);
  // Ventas del CRM en el horario del inventario que no corresponden a ningún producto del inventario: hay que revisar el nombre
  var sinProd = {};
  if (inv.desde && sinProducto !== false) crm.ventas.forEach(function (x) {
    var k = normNombre_(x.producto);
    if (grupos[k] || !dentro(x, inv.desde, inv.hasta)) return;
    sinProd[k] = sinProd[k] || { nombre_crm: String(x.producto).trim(), estado: 'SIN_PRODUCTO', vendido_crm: 0, unidad: '' };
    sinProd[k].vendido_crm = r2(sinProd[k].vendido_crm + Number(x.cantidad));
  });
  Object.keys(sinProd).sort().forEach(function (k) { var f = sinProd[k]; f.sugerencia = sugerir_(f.nombre_crm, nombresInv); filas.push(f); });
  return filas;
}

/* ---------- Foto del stock del CRM al cerrar cada turno ---------- */

/** Fotos de stock de un día y sucursal: [{id, t, turno, procId, origen, stock: {clave: cantidad}}], por hora. */
function fotosStockDia_(fecha, suc) {
  var m = {};
  tabla_('StockCRM').forEach(function (r) {
    if (fechaTxt_(r.fecha) !== fecha || r.sucursal_id !== suc) return;
    var f = m[r.foto_id] = m[r.foto_id] || { id: r.foto_id, t: new Date(r.fecha_hora), turno: r.turno, procId: r.procedimiento_id, origen: r.origen, stock: {} };
    if (r.producto_crm) { var k = normNombre_(r.producto_crm); f.stock[k] = (f.stock[k] || 0) + Number(r.stock); }
  });
  return Object.keys(m).map(function (id) { return m[id]; }).sort(function (a, b) { return a.t - b.t; });
}

/**
 * Qué fotos faltan ahora: una por cada cierre terminado hoy (origen CIERRE) y, de respaldo, una por turno
 * 15 minutos después de su fin si ese turno todavía no tiene foto (origen HORARIO).
 */
function fotosPendientes_(ahora) {
  var hoy = fechaOp_(ahora), hhmm = iso_(ahora).slice(11, 16);
  var hechas = {};
  tablaUltimas_('StockCRM', 3000).forEach(function (r) {
    if (fechaTxt_(r.fecha) !== hoy) return;
    if (r.procedimiento_id) hechas['P|' + r.procedimiento_id] = true;
    hechas['T|' + r.sucursal_id + '|' + r.turno] = true;
  });
  var mas15 = function (h) { var p = h.split(':').map(Number), n = p[0] * 60 + p[1] + 15; return ('0' + Math.floor(n / 60)).slice(-2) + ':' + ('0' + n % 60).slice(-2); };
  var out = [];
  var sucs = tabla_('Sucursales').filter(function (s) { return verdad_(s.activa); });
  tablaUltimas_('Procedimientos', 500).forEach(function (p) {
    if (p.tipo !== 'CIERRE' || p.estado === 'EN_CURSO' || fechaTxt_(p.fecha_operacional) !== hoy || hechas['P|' + p.id]) return;
    if (!sucs.some(function (s) { return s.id === p.sucursal_id; })) return;
    out.push({ sucursal_id: p.sucursal_id, turno: p.turno, procedimiento_id: p.id, origen: 'CIERRE' });
    hechas['T|' + p.sucursal_id + '|' + p.turno] = true;
  });
  sucs.forEach(function (s) {
    secuenciaDia_(s.id, hoy).filter(function (x) { return x[0] === 'CIERRE'; }).forEach(function (x) {
      var h = HORARIOS_TURNO[x[1]];
      if (h && hhmm >= mas15(h[1]) && !hechas['T|' + s.id + '|' + x[1]]) out.push({ sucursal_id: s.id, turno: x[1], procedimiento_id: '', origen: 'HORARIO' });
    });
  });
  return out;
}

/** Guarda una foto: solo los productos del CRM que corresponden a un producto del inventario de la sucursal. */
function guardarFotoStock_(pend, stock, cuando) {
  var claves = {};
  tabla_('Recipientes').forEach(function (r) { if (r.sucursal_id === pend.sucursal_id && verdad_(r.activo)) claves[claveCrm_(r)] = true; });
  var id = Utilities.getUuid(), base = { foto_id: id, fecha_hora: cuando, fecha: fechaOp_(cuando), sucursal_id: pend.sucursal_id, turno: pend.turno, procedimiento_id: pend.procedimiento_id, origen: pend.origen };
  var nombres = Object.keys(stock).filter(function (n) { return claves[normNombre_(n)]; });
  conBloqueo_(function () {   // 0.21.0: bloqueo único (no se suelta el de la acción si ya estaba tomado)
    if (!nombres.length) agregar_('StockCRM', Object.assign({ producto_crm: '', stock: '' }, base));   // marca: foto tomada, sin coincidencias
    nombres.forEach(function (n) { agregar_('StockCRM', Object.assign({ producto_crm: n, stock: Number(stock[n]) }, base)); });
    auditar_('AUTOMATICO', 'FOTO_STOCK', pend.sucursal_id + ' ' + pend.turno + ' ' + pend.origen + ' · ' + nombres.length + ' productos');
  });
  return { foto_id: id, productos: nombres.length };
}

/** Calcula y guarda el contraste de un día. Lee el CRM sin bloquear la hoja; solo bloquea para escribir. */
function contrasteEjecutar_(fecha, suc, quien) {
  if (typeof crmLeer_ !== 'function') throw error_('Falta instalar Contraste.gs en Apps Script (ver LEEME).');
  if (!/^\d{4}-\d\d-\d\d$/.test(String(fecha || ''))) throw error_('Fecha inválida');
  if (!buscar_('Sucursales', 'id', suc)) throw error_('Sucursal no existe');
  var datos = datosDia_(fecha, suc), cfg = config_();
  var inv = inventarioDia_(datos, null);
  if (!inv.desde) throw error_('El ' + fecha + ' no tiene apertura y cierre del mismo producto en ' + suc + '.');
  var fotos = fotosStockDia_(fecha, suc);
  var ultFoto = fotos.reduce(function (m, x) { return !m || x.t > m ? x.t : m; }, null);
  var ahora0 = new Date();
  // Sin fotos (ej. antes de instalar el activador): se usa el stock actual, solo si el último cierre fue hace menos de 36 h
  var actual = !fotos.length && ahora0.getTime() - inv.hasta.getTime() <= 36 * 36e5;
  var hastaDatos = actual ? ahora0 : new Date(Math.max(inv.hasta, inv.lim || 0, ultFoto || 0));
  var crm = leerCrm_(suc, inv.desde, inv.hasta, { hastaDatos: hastaDatos, stockActual: actual });
  var aClaves = function (st) { var o = {}; Object.keys(st).forEach(function (n) { var k = normNombre_(n); o[k] = (o[k] || 0) + Number(st[n]); }); return o; };
  var fotoActual = actual && crm.stock ? { stock: aClaves(crm.stock), t: crm.stock_hora ? new Date(crm.stock_hora) : ahora0, origen: 'ACTUAL' } : null;
  crm.sinFoto = 'SIN_FOTO';
  var cierres = Object.keys(datos.procs).map(function (id) { return datos.procs[id]; })
    .filter(function (p) { return p.tipo === 'CIERRE' && p.estado !== 'EN_CURSO'; }).sort(function (x, y) { return new Date(x.fin) - new Date(y.fin); });
  var fotoDe = function (turno) {
    var cs = fotos.filter(function (x) { return !turno || x.turno === turno; });
    return cs.filter(function (x) { return x.origen === 'CIERRE'; }).pop() || cs.pop() || fotoActual;
  };
  var turnoFinal = cierres.length ? cierres[cierres.length - 1].turno : null;
  var fDia = fotoDe(turnoFinal);
  var filas = contrasteArmar_(inv, crm, cfg, true, fDia).map(function (f) { f.periodo = 'DIA'; return f; });
  var dia = filas.length, revisar = filas.filter(function (f) { return f.estado !== 'OK'; }).length;
  // Por turno, solo si el día tuvo dos turnos (en turno único el día ya es el turno)
  var turnos = {};
  Object.keys(datos.procs).forEach(function (id) { turnos[datos.procs[id].turno] = true; });
  if (turnos.AM && turnos.PM) ['AM', 'PM'].forEach(function (t) {
    var it = inventarioDia_(datos, t);
    if (!it.desde) return;
    var ft = fotos.filter(function (x) { return x.turno === t; }).length ? fotoDe(t) : (t === turnoFinal ? fotoActual : null);
    contrasteArmar_(it, crm, cfg, false, ft).forEach(function (f) { f.periodo = t; filas.push(f); });
  });
  var id = Utilities.getUuid(), ahora = new Date();
  conBloqueo_(function () {   // 0.21.0: bloqueo único (no se suelta el de la acción si ya estaba tomado)
    filas.forEach(function (f) {
      agregar_('Contraste', Object.assign({ calculo_id: id, calculado: ahora, fecha: fecha, sucursal_id: suc, calculado_por: quien }, f));
    });
    auditar_(quien, 'CONTRASTE', suc + ' ' + fecha + ' · ' + filas.length + ' filas · ' + crm.ventas.length + ' líneas de venta · stock CRM: ' + (fDia ? fDia.origen + ' ' + iso_(fDia.t) : 'sin foto'));
  });
  return { calculo_id: id, filas: dia, revisar: revisar, turnos: filas.length > dia,
    stock: fDia ? fDia.origen : 'SIN_FOTO', fotos: fotos.length,
    revisar_turnos: filas.slice(dia).filter(function (f) { return f.estado === 'REVISAR'; }).length };
}

/**
 * 0.17.0: resumen por producto de un turno, un día o un período, para ver e imprimir. Solo lee.
 * Inicial = primera apertura del período; final = último cierre; reposición, ventas y retiros = lo ocurrido entre ambos pesajes.
 * Stock CRM = el del último cierre del período. Si el CRM no responde, entrega igual lo pesado.
 */
function accResumenPeriodo_(d, u) {
  exigirSucursal_(u, d.sucursal_id);
  var r = rangoFechas_(d), suc = d.sucursal_id, recortado = r.desde < INICIO_OFICIAL && r.hasta >= INICIO_OFICIAL;
  if (recortado) r = rangoFechas_({ desde: INICIO_OFICIAL, hasta: r.hasta });   // la prueba no se mezcla
  var turno = r.desde === r.hasta && ['AM', 'PM'].indexOf(d.turno) >= 0 ? d.turno : null;
  var procs = {}, dias = {}, r2 = function (n) { return Math.round(n * 100) / 100; };
  tabla_('Procedimientos').forEach(function (p) { if (p.sucursal_id === suc && enRango_(p.fecha_operacional, r) && (!turno || p.turno === turno)) { procs[p.id] = p; dias[fechaTxt_(p.fecha_operacional)] = true; } });
  var datos = { procs: procs, pesajes: tabla_('Pesajes').filter(function (x) { return procs[x.procedimiento_id]; }),
    recs: tabla_('Recipientes').filter(function (x) { return x.sucursal_id === suc; }), repos: reposiciones_(suc).filter(function (m) { return m.tipo === 'REPOSICION'; }) };
  var inv = inventarioDia_(datos, null), ahora = new Date(), aviso = '', crm = null, foto = null;
  var ini = inv.items.reduce(function (m, it) { return it.ini && (!m || it.ini.h < m) ? it.ini.h : m; }, null);
  var ultCierre = Object.keys(procs).map(function (id) { return procs[id]; }).filter(function (p) { return p.tipo === 'CIERRE' && p.estado !== 'EN_CURSO'; })
    .sort(function (a, b) { return new Date(a.fin) - new Date(b.fin); }).pop();
  // Fin del período: la medianoche del último día, o ahora si todavía no termina
  var p2 = iso_(ahora), hoy = p2.slice(0, 10), finDia = r.hasta >= hoy ? ahora : new Date(Date.parse(r.hasta + 'T23:59:59Z') + (ahora.getTime() - Date.parse(p2.slice(0, 19) + 'Z')));
  if (ini && crmListo_()) {
    try {
      var fotos = ultCierre ? fotosStockDia_(fechaTxt_(ultCierre.fecha_operacional), suc).filter(function (x) { return x.turno === ultCierre.turno; }) : [];
      foto = fotos.filter(function (x) { return x.origen === 'CIERRE'; }).pop() || fotos.pop() || null;
      var actual = !foto && !!inv.hasta && ahora - inv.hasta <= 36 * 36e5;
      var hasta = inv.hasta || finDia;
      crm = leerCrm_(suc, ini, hasta, { hastaDatos: actual ? ahora : new Date(Math.max(hasta, finDia, inv.lim || 0, foto ? foto.t : 0)), stockActual: actual });
      if (actual && crm.stock) { var st = {}; Object.keys(crm.stock).forEach(function (n) { var k = normNombre_(n); st[k] = (st[k] || 0) + Number(crm.stock[n]); }); foto = { stock: st, t: crm.stock_hora ? new Date(crm.stock_hora) : ahora, origen: 'ACTUAL' }; }
      crm.sinFoto = 'SIN_FOTO';
    } catch (e) { crm = null; foto = null; aviso = e.message; }
  } else if (ini) aviso = 'El CRM no está conectado';
  var porRec = {}; inv.items.forEach(function (it) { porRec[it.rec.id] = it; });
  var filas = contrasteArmar_(inv, crm || { ventas: [], retiros: [], movimientos: [] }, config_(), !!crm, foto).map(function (f) {
    var its = String(f.recipientes || '').split(',').map(function (id) { return porRec[id]; }).filter(Boolean);
    if (f.estado === 'SIN_CIERRE' || f.estado === 'SIN_APERTURA') {   // se muestra lo que haya
      if (its.every(function (it) { return it.ini; })) {
        f.inicio = r2(its.reduce(function (s, it) { return s + it.ini.v; }, 0)); f.inicio_hora = its[0].ini.h;
        var k = claveCrm_(its[0].rec), suma = function (xs) { return r2(xs.reduce(function (s, x) { var t = new Date(x.fecha); return normNombre_(x.producto) === k && t > f.inicio_hora && t <= finDia ? s + Number(x.cantidad) : s; }, 0)); };
        if (!turno) {
          f.reposicion = r2(datos.repos.reduce(function (s, m) { var t = new Date(m.fecha_hora); return its.some(function (it) { return it.rec.id === m.recipiente_id; }) && t > f.inicio_hora && t <= finDia ? s + Number(m.cantidad) : s; }, 0));
          if (crm) { f.vendido_crm = suma(crm.ventas); f.retiros_crm = suma(crm.retiros); }
        }
      }
      if (its.every(function (it) { return it.fin; })) { f.fin = r2(its.reduce(function (s, it) { return s + it.fin.v; }, 0)); f.fin_hora = its[0].fin.h; }
    }
    if (!crm) ['vendido_crm', 'retiros_crm', 'diferencia', 'merma_pct', 'venta_tarde'].forEach(function (c) { delete f[c]; });
    var o = { producto: f.producto || f.nombre_crm, recipientes: f.recipientes || '', unidad: f.unidad, estado: !crm && f.estado === 'REVISAR' ? 'SIN_CRM' : f.estado, orden: its.length ? Number(its[0].rec.orden) || 0 : 0 };
    [['inicio', 'inicio'], ['reposicion', 'reposicion'], ['vendido', 'vendido_crm'], ['retiros', 'retiros_crm'], ['fin', 'fin'], ['diferencia', 'diferencia'], ['stock', 'stock_crm'], ['dif_stock', 'dif_stock']]
      .forEach(function (c) { var x = f[c[1]]; o[c[0]] = x === undefined || x === '' ? null : Number(x); });
    o.desde = f.inicio_hora ? iso_(f.inicio_hora) : ''; o.hasta = f.fin_hora ? iso_(f.fin_hora) : '';
    return o;
  });
  var nom = nombres_();
  return { desde: r.desde, hasta: r.hasta, turno: turno || '', recortado: recortado, prueba: r.hasta < INICIO_OFICIAL, generado: iso_(ahora), aviso: aviso, filas: filas,
    stock_hora: foto ? iso_(foto.t) : '', dias: Object.keys(dias).sort(), en_curso: Object.keys(procs).some(function (id) { return procs[id].estado === 'EN_CURSO'; }),
    responsables: Object.keys(procs).map(function (id) { return procs[id]; }).sort(function (a, b) { return new Date(a.inicio) - new Date(b.inicio); })
      .map(function (p) { return { dia: fechaTxt_(p.fecha_operacional), tipo: p.tipo, turno: p.turno, estado: p.estado, nombre: lista_(p.participantes).concat(p.participantes ? [] : [p.trabajadora_id]).map(function (i) { return nom[i] || i; }).join(', ') }; }) };
}
function accContrasteCalcular_(d, u) {
  exigirSucursal_(u, d.sucursal_id);
  return contrasteEjecutar_(d.fecha, d.sucursal_id, u.id);
}

/* ---------- Apertura / cierre contra el stock online y las ventas (0.13.0) ---------- */

function crmListo_() { return typeof crmLeer_ === 'function' && !!PropertiesService.getScriptProperties().getProperty('CRM_REFRESH_TOKEN'); }

/**
 * Lo vendido en el CRM durante un turno de hoy, por producto, desde el pesaje de su apertura (solo lectura, no guarda nada).
 *  - esperado: apertura + reposiciones − vendido − retiros, hasta ahora.
 *  - registrado / dif: si ya se pesó en el cierre, contra lo esperado a la hora de ese pesaje.
 * Sin ninguna apertura hoy: muestra lo vendido en el día, sin esperado.
 */
function accVentasTurno_(d, u) {
  if (VENTAS_TURNO_USUARIOS.indexOf(u.id) < 0) throw error_('Su usuario no tiene acceso a esta lista', 'PERMISO');
  exigirSucursal_(u, d.sucursal_id);
  if (!crmListo_()) return { disponible: false };
  var r2 = function (n) { return Math.round(n * 100) / 100; };
  var ahora = new Date(), hoy = fechaOp_(ahora), cfg = config_(), datos = datosDia_(hoy, d.sucursal_id);
  var aps = Object.keys(datos.procs).map(function (id) { return datos.procs[id]; }).filter(function (p) { return p.tipo === 'APERTURA'; })
    .sort(function (x, y) { return new Date(x.inicio) - new Date(y.inicio); });
  var turnos = [];
  aps.forEach(function (p) { if (turnos.indexOf(p.turno) < 0) turnos.push(p.turno); });
  var turno = turnos.indexOf(d.turno) >= 0 ? d.turno : turnos[turnos.length - 1] || '';
  var h = iso_(ahora).slice(11).split(':').map(Number);
  var desde = new Date(ahora.getTime() - (h[0] * 3600 + h[1] * 60 + h[2]) * 1000), hasta = ahora;
  if (turno) {
    desde = new Date(aps.filter(function (p) { return p.turno === turno; })[0].inicio);
    var sig = aps.filter(function (p) { return p.turno === turnos[turnos.indexOf(turno) + 1]; })[0];
    if (sig) hasta = new Date(sig.inicio);
  }
  var items = turno ? inventarioDia_(datos, turno).items : datos.recs.filter(function (r) { return verdad_(r.activo); }).map(function (r) { return { rec: r, ini: null, fin: null }; });
  var grupos = {};
  items.forEach(function (it) {
    var k = claveCrm_(it.rec); (grupos[k] = grupos[k] || []).push(it);
    if (it.ini && it.ini.h < desde) desde = it.ini.h;
  });
  var crm = leerCrm_(d.sucursal_id, desde, hasta, { hastaDatos: hasta });
  var claves = {};
  crm.ventas.forEach(function (x) { var k = normNombre_(x.producto); if (k && !claves[k]) claves[k] = x.producto; });
  var suma = function (xs, k, a, b) { return xs.reduce(function (s, x) { var f = new Date(x.fecha); return normNombre_(x.producto) === k && f > a && f <= b ? s + Number(x.cantidad) : s; }, 0); };
  var filas = Object.keys(claves).map(function (k) {
    var its = grupos[k] || [], con = its.filter(function (it) { return it.ini; });
    var ini = con.length && con.length === its.length;   // todos los envases del producto tienen apertura
    var a = con.length ? con.reduce(function (m, it) { return it.ini.h > m ? it.ini.h : m; }, con[0].ini.h) : new Date(desde.getTime() - 1);
    var vs = crm.ventas.filter(function (x) { var f = new Date(x.fecha); return normNombre_(x.producto) === k && f > a && f <= hasta; });
    if (!vs.length) return null;
    var horas = {}; vs.forEach(function (x) { horas[new Date(x.fecha).getTime()] = true; });
    var un = its.length && esUnidades_(its[0].rec);
    var f = { producto: its.length ? its.map(function (it) { return it.rec.producto; }).join(' + ') : claves[k], recipientes: its.map(function (it) { return it.rec.id; }),
      unidad: !its.length ? '' : un ? 'u' : 'g', vendido: r2(suma(crm.ventas, k, a, hasta)), ventas: Object.keys(horas).length,
      ultima: iso_(new Date(Math.max.apply(null, Object.keys(horas).map(Number)))) };
    if (!ini) return f;
    var espera = function (b) {
      return its.reduce(function (s, it) { return s + it.ini.v + datos.repos.reduce(function (z, m) { var t = new Date(m.fecha_hora); return m.recipiente_id === it.rec.id && t > it.ini.h && t <= b ? z + Number(m.cantidad) : z; }, 0); }, 0)
        - suma(crm.ventas, k, a, b) - suma(crm.retiros, k, a, b);
    };
    f.esperado = r2(espera(hasta));
    if (its.every(function (it) { return it.fin; })) {
      var hf = its.reduce(function (m, it) { return it.fin.h > m ? it.fin.h : m; }, its[0].fin.h), lim = its.reduce(function (m, it) { return it.fin.lim > m ? it.fin.lim : m; }, its[0].fin.lim);
      var tol = un ? 0 : Number(cfg.contraste_tol_g), fis = its.reduce(function (s, it) { return s + it.fin.v; }, 0);
      var falta = r2(espera(hf) - fis);
      f.registrado = r2(fis);
      falta = r2(falta - ventasTarde_(crm.ventas, k, hf, lim, falta, tol));
      f.dif = r2(ajustePedidos_(crm, k, a, hf, falta, tol) - falta);
      f.cuadra = Math.abs(f.dif) <= tol;
    }
    return f;
  }).filter(Boolean).sort(function (x, y) { return x.ultima < y.ultima ? 1 : -1; });
  return { disponible: true, turno: turno, turnos: turnos, desde: iso_(desde), hasta: iso_(hasta), abierto: hasta === ahora, filas: filas };
}

/**
 * Compara un procedimiento con el CRM, producto por producto.
 *  - stock_crm: stock actual del CRM devuelto a la hora del pesaje (se suman las ventas y retiros posteriores y se restan los ingresos).
 *  - en un CIERRE: salida del turno (apertura + reposición − cierre) contra lo vendido y retirado en el CRM.
 * Un producto que no está en el CRM con ese nombre queda NO_EN_CRM y no se marca como diferencia.
 */
function compararProc_(proc) {
  var r2 = function (n) { return Math.round(n * 100) / 100; };
  var suc = proc.sucursal_id, cfg = config_(), datos = datosDia_(fechaTxt_(proc.fecha_operacional), suc);
  var solo = {}; solo[proc.id] = proc;
  var inv = inventarioDia_({ procs: solo, pesajes: datos.pesajes, recs: datos.recs, repos: [] }, null);
  var grupos = {}, desde = null, hasta = null;
  inv.items.forEach(function (it) {
    var k = claveCrm_(it.rec), x = it.ini || it.fin, gr = grupos[k] = grupos[k] || { recs: [], v: 0, h: null, falta: false };
    if (!x) { gr.falta = true; return; }
    gr.recs.push(it.rec); gr.v += x.v; if (x.lim) gr.lim = x.lim;
    if (!gr.h || x.h > gr.h) gr.h = x.h;
    if (!desde || x.h < desde) desde = x.h;
    if (!hasta || x.h > hasta) hasta = x.h;
  });
  if (!desde) return [];
  var turno = proc.tipo === 'CIERRE' ? inventarioDia_(datos, proc.turno) : null;
  if (turno && turno.desde && turno.desde < desde) desde = turno.desde;
  var ahora = new Date(), crm = leerCrm_(suc, desde, hasta, { hastaDatos: ahora, stockActual: true });
  var stock = {}; Object.keys(crm.stock || {}).forEach(function (n) { var k = normNombre_(n); stock[k] = (stock[k] || 0) + Number(crm.stock[n]); });
  var suma = function (xs, k, a) { return xs.reduce(function (s, x) { return normNombre_(x.producto) === k && new Date(x.fecha) > a ? s + Number(x.cantidad) : s; }, 0); };
  var tipoMov = function (t) { return (crm.movimientos || []).filter(function (m) { return String(m.tipo || '').toLowerCase() === t; }); };
  var retiros = tipoMov('retiro'), ingresos = tipoMov('ingreso'), ventas = {};
  if (turno && turno.desde) contrasteArmar_(turno, crm, cfg, false, null).forEach(function (f) { if (f.estado === 'OK' || f.estado === 'REVISAR') ventas[normNombre_(f.nombre_crm)] = f; });
  return Object.keys(grupos).filter(function (k) { return grupos[k].recs.length; }).map(function (k) {
    var gr = grupos[k], u = esUnidades_(gr.recs[0]), tol = u ? 0 : Number(cfg.contraste_tol_g);
    var f = { nombre_crm: gr.recs[0].nombre_crm || gr.recs[0].producto, recipientes: gr.recs.map(function (r) { return r.id; }).join(','),
      producto: gr.recs.map(function (r) { return r.producto; }).join(' + '), unidad: u ? 'u' : 'g', fisico: r2(gr.v), hora: gr.h };
    if (stock[k] === undefined) { f.stock_estado = 'NO_EN_CRM'; return f; }
    f.stock_crm = r2(stock[k] + suma(crm.ventas, k, gr.h) + suma(retiros, k, gr.h) - suma(ingresos, k, gr.h));
    if (gr.falta) { f.stock_estado = 'INCOMPLETO'; return f; }   // falta pesar otro envase del mismo producto
    // Venta registrada después del pesaje: manda la cuenta de ventas del turno; si no hay apertura, la del stock
    var v = ventas[k], tarde = v ? Number(v.venta_tarde) || 0 : ventasTarde_(crm.ventas, k, gr.h, gr.lim, r2(f.stock_crm - f.fisico), tol);
    if (tarde) { f.venta_tarde = tarde; f.stock_crm = r2(f.stock_crm - tarde); }
    f.stock_crm = r2(f.stock_crm + tomarPedidos_(pedidosSinSalir_(crm, k, gr.h), r2(f.fisico - f.stock_crm), tol));   // 0.27.0: pedidos aún en el frasco
    f.dif_stock = r2(f.fisico - f.stock_crm);
    f.stock_estado = Math.abs(f.dif_stock) <= tol ? 'OK' : 'REVISAR';
    if (v) { f.salida = v.salida; f.vendido_crm = v.vendido_crm; f.retiros_crm = v.retiros_crm; f.diferencia = v.diferencia; f.venta_estado = v.estado; }
    return f;
  });
}

/** La pantalla de pesaje lo pide antes de terminar un cierre. No guarda la comparación (eso lo hace el activador al terminar). */
function accProcComparar_(d, u) {
  var p = buscar_('Procedimientos', 'id', d.id);
  if (!p) throw error_('Procedimiento no existe');
  exigirSucursal_(u, p.sucursal_id);
  if (!crmListo_()) return { disponible: false };
  var filas;
  try { filas = compararProc_(p); } catch (e) { Logger.log('Comparar ' + p.id + ': ' + e.message); return { disponible: false }; }
  var dif = filas.filter(function (f) { return f.stock_estado === 'REVISAR' || f.venta_estado === 'REVISAR'; });
  if (dif.length) auditar_(u.id, 'AVISO_CRM', p.id + ' · ' + dif.length + ' con diferencia: ' + dif.map(function (f) { return f.producto; }).join(', ').slice(0, 400));
  return { disponible: true, comparados: filas.filter(function (f) { return f.stock_estado === 'OK' || f.stock_estado === 'REVISAR'; }).length,
    sin_nombre: filas.filter(function (f) { return f.stock_estado === 'NO_EN_CRM'; }).length,
    diferencias: dif.map(function (f) { var o = {}; ['producto', 'recipientes', 'unidad', 'fisico', 'stock_crm', 'dif_stock', 'stock_estado', 'salida', 'vendido_crm', 'retiros_crm', 'diferencia', 'venta_estado'].forEach(function (c) { o[c] = f[c] === undefined ? '' : f[c]; }); return o; }) };
}

/** 0.20.2: tareas que el despachador corre al soltar el bloqueo (ver doPost). */
var DESPUES_ = [];

/**
 * 0.20.2: al terminar un cierre guarda en ese momento la foto del stock del CRM (origen CIERRE) y la comparación
 * con lo pesado, sin esperar al activador de 5 minutos. Si el CRM falla, el cierre igual queda terminado y el activador lo reintenta.
 */
function fotoAlCerrar_(procId, res) {
  if (typeof crmListo_ !== 'function' || !crmListo_() || typeof crmStockSucursal_ !== 'function') return;
  var p = buscar_('Procedimientos', 'id', procId);
  if (!p || p.tipo !== 'CIERRE' || p.estado === 'EN_CURSO') return;
  if (!(crmSucursales_() || {})[p.sucursal_id]) return;
  try {
    var cuando = new Date(), r = guardarFotoStock_({ sucursal_id: p.sucursal_id, turno: p.turno, procedimiento_id: p.id, origen: 'CIERRE' }, crmStockSucursal_(p.sucursal_id), cuando);
    if (res) res.foto_crm = { productos: r.productos, hora: iso_(cuando) };
  } catch (e) {
    Logger.log('Foto al cerrar ' + p.id + ': ' + e.message);
    auditar_('AUTOMATICO', 'FOTO_STOCK_ERROR', p.sucursal_id + ' ' + p.turno + ' al cerrar · ' + e.message);
    return;
  }
  if (Number(p.pesados) > 0) try { guardarComparacion_(p, new Date()); } catch (e) { Logger.log('Comparación al cerrar ' + p.id + ': ' + e.message); }
}

/** Calcula y guarda la comparación de un procedimiento terminado. */
function guardarComparacion_(p, ahora) {
  var filas = compararProc_(p), id = Utilities.getUuid();
  if (!filas.length) return 0;
  agregarVarias_('ComparacionCRM', filas.map(function (f) {
    return Object.assign({ calculo_id: id, calculado: ahora, procedimiento_id: p.id, fecha: fechaTxt_(p.fecha_operacional), sucursal_id: p.sucursal_id, turno: p.turno, tipo: p.tipo }, f);
  }));
  return filas.length;
}

/** Lo llama fotoStockCRM (cada 5 minutos): guarda la comparación de las aperturas y cierres terminados hoy que aún no la tienen. */
function compararPendientes_(ahora) {
  if (!crmListo_()) return;
  if (PropertiesService.getScriptProperties().getProperty('ESQUEMA_VER') !== VERSION) migrarEsquema_();
  var hoy = fechaOp_(ahora), hechas = {};
  tablaUltimas_('ComparacionCRM', 3000).forEach(function (c) { hechas[c.procedimiento_id] = true; });
  tablaUltimas_('Procedimientos', 500).filter(function (p) {
    return p.estado !== 'EN_CURSO' && Number(p.pesados) > 0 && fechaTxt_(p.fecha_operacional) === hoy && !hechas[p.id];
  }).slice(0, 4).forEach(function (p) {
    try {
      var n = guardarComparacion_(p, ahora);
      if (n) Logger.log('Comparación ' + p.sucursal_id + ' ' + p.tipo + ' ' + p.turno + ': ' + n + ' productos');
    } catch (e) {
      Logger.log('Comparación ' + p.id + ': ' + e.message);
      var c = CacheService.getScriptCache();
      if (!c.get('comp_err_' + p.id)) { c.put('comp_err_' + p.id, '1', 3600); auditar_('AUTOMATICO', 'COMPARACION_ERROR', p.id + ' · ' + e.message); }
    }
  });
}

function comparacionVigente_(filas) {
  var ult = {};
  filas.forEach(function (c) { ult[c.procedimiento_id] = c.calculo_id; });   // las filas van en orden: la última es la vigente
  return filas.filter(function (c) { return ult[c.procedimiento_id] === c.calculo_id; }).map(function (c) { var o = limpiar_(c); o.fecha = fechaTxt_(c.fecha); return o; });
}

/** Último cálculo de cada día y sucursal (los anteriores quedan guardados en la hoja). */
function contrasteVigente_(filas) {
  var ult = {};
  filas.forEach(function (c) { var k = fechaTxt_(c.fecha) + '|' + c.sucursal_id, t = new Date(c.calculado).getTime(); if (!ult[k] || t > ult[k].t) ult[k] = { t: t, id: c.calculo_id }; });
  return filas.filter(function (c) { return ult[fechaTxt_(c.fecha) + '|' + c.sucursal_id].id === c.calculo_id; })
    .map(function (c) { var o = limpiar_(c); o.fecha = fechaTxt_(c.fecha); return o; });
}

/** Revisión de nombres: productos del inventario que no están en el CRM y productos del CRM sin producto en el inventario. */
function accCrmNombres_(d, u) {
  exigirSucursal_(u, d.sucursal_id);
  if (typeof crmProductos_ !== 'function') throw error_('Falta instalar Contraste.gs en Apps Script (ver LEEME).');
  var crm = crmProductos_(), porClave = {};
  crm.forEach(function (n) { porClave[normNombre_(n)] = n; });
  var recs = tabla_('Recipientes').filter(function (r) { return r.sucursal_id === d.sucursal_id && verdad_(r.activo); });
  var usadas = {};
  var sinCrm = recs.filter(function (r) { var k = claveCrm_(r); usadas[k] = true; return !porClave[k]; })
    .map(function (r) { return { id: r.id, producto: r.producto, nombre_crm: r.nombre_crm || '', sugerencia: sugerir_(r.producto, crm) }; });
  var sinInv = crm.filter(function (n) { return !usadas[normNombre_(n)]; }).sort();
  return { sin_crm: sinCrm, sin_inventario: sinInv, total_crm: crm.length };
}

/* ====================== Seguridad ====================== */

function hashPin_(id, pin) {
  var sal = PropertiesService.getScriptProperties().getProperty('SAL') || '';
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, sal + '|' + id + '|' + pin, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

/**
 * 0.21.0: intentos fallidos guardados (no en caché): 5 seguidos bloquean 5 minutos, 10 bloquean 1 hora,
 * 15 o más bloquean 24 horas. Cada bloqueo queda en Auditoría y se avisa en el Panel.
 */
function verificarUsuario_(id, pin, yaBloqueado) {
  var props = PropertiesService.getScriptProperties(), clave = 'FALLOS_' + String(id || '').slice(0, 20);
  var leer = function () { try { return JSON.parse(props.getProperty(clave) || '{}'); } catch (e) { return {}; } };
  var f = leer();
  if (f.hasta && Date.now() < f.hasta) throw error_('Demasiados intentos. Espere ' + Math.ceil((f.hasta - Date.now()) / 60000) + ' minutos o pida a administración.', 'BLOQUEO');
  var t = buscar_('Trabajadoras', 'id', id);
  if (!t || !verdad_(t.activa) || t.pin_hash !== hashPin_(id, String(pin || ''))) {
    if (t) {
      // contar el fallo de forma atómica: dos intentos simultáneos no se pisan
      var contar = function () {
        var g = leer(); g.n = (g.n || 0) + 1; g.hasta = 0;
        if (g.n % 5 === 0) {
          g.hasta = Date.now() + (g.n >= 15 ? 24 * 60 : g.n >= 10 ? 60 : 5) * 60000;
          try { auditar_(id, 'PIN_BLOQUEO', g.n + ' intentos fallidos'); } catch (e) { /* sin auditoría no se detiene */ }
        }
        props.setProperty(clave, JSON.stringify(g));
      };
      if (yaBloqueado) contar(); else conBloqueo_(contar);
    }
    throw error_('PIN incorrecto', 'PIN');
  }
  if (f.n) props.deleteProperty(clave);
  return { id: t.id, nombre: t.nombre, rol: t.rol, sucursales: lista_(t.sucursales), pin_hash: t.pin_hash };
}

/** 0.21.0: sección corta protegida (no usar dentro de una acción que ya tiene el bloqueo). */
var EN_BLOQUEO_ = false;   // 0.21.0: esta ejecución ya tiene el bloqueo (no se vuelve a pedir ni se suelta antes de tiempo)
function conBloqueo_(fn) {
  if (EN_BLOQUEO_) return fn();
  var l = LockService.getScriptLock(); l.waitLock(10000); EN_BLOQUEO_ = true;
  try { return fn(); } finally { EN_BLOQUEO_ = false; l.releaseLock(); }
}

/* ---------- 0.21.0: sesiones. El PIN se usa solo al entrar; después la tablet envía una llave temporal. ---------- */
var SESION_FIJA_DIAS = 180;   // 0.24.0: «Mantener mi sesión abierta en este equipo», solo para SESION_FIJA_USUARIOS
var SESION_FIJA_USUARIOS = CAJA_USUARIOS;
var SESION_HORAS = 20;   // alcanza para enviar lo que quedó en cola aunque se corte internet un turno completo
function claveSesion_(token) { return 'SES_' + hashPin_('SESION', String(token)).slice(0, 40); }   // se guarda el resumen, no la llave
function crearSesion_(id, pinHash, fija) {
  return conBloqueo_(function () {
    // dentro del bloqueo: si el PIN cambió o la persona se desactivó entre la verificación y ahora, no se crea la sesión
    var t = buscar_('Trabajadoras', 'id', id);
    if (!t || !verdad_(t.activa) || (pinHash && t.pin_hash !== pinHash)) throw error_('PIN incorrecto', 'PIN');
    return crearSesionSinBloqueo_(id, fija);
  });
}
function crearSesionSinBloqueo_(id, fija) {
  var props = PropertiesService.getScriptProperties(), ahora = Date.now(), token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  // limpieza: sesiones vencidas
  var todas = props.getProperties();
  Object.keys(todas).forEach(function (k) { if (k.indexOf('SES_') === 0) { try { if (JSON.parse(todas[k]).exp < ahora) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); } } });
  var exp = ahora + (fija ? SESION_FIJA_DIAS * 24 : SESION_HORAS) * 36e5;
  props.setProperty(claveSesion_(token), JSON.stringify({ u: id, exp: exp }));
  return { token: token, expira: iso_(new Date(exp)) };
}
function verificarSesion_(id, token) {
  var raw = PropertiesService.getScriptProperties().getProperty(claveSesion_(token)), s = null;
  try { s = JSON.parse(raw); } catch (e) { s = null; }
  if (!s || s.u !== id || s.exp < Date.now()) throw error_('Su sesión venció. Ingrese de nuevo con su PIN.', 'SESION');
  var t = buscar_('Trabajadoras', 'id', id);
  if (!t || !verdad_(t.activa)) throw error_('Usuario desactivado', 'SESION');
  return { id: t.id, nombre: t.nombre, rol: t.rol, sucursales: lista_(t.sucursales), sesion_actual: claveSesion_(token) };
}
function cerrarSesiones_(id, salvo) {
  var props = PropertiesService.getScriptProperties(), todas = props.getProperties();
  Object.keys(todas).forEach(function (k) { if (k.indexOf('SES_') === 0 && k !== salvo) { try { if (JSON.parse(todas[k]).u === id) props.deleteProperty(k); } catch (e) { /* nada */ } } });
}
/* ---------- 0.25.0: últimos ingresos con PIN (quién, cuándo y desde qué equipo). Los ve solo Felipe. ---------- */
var INGRESOS_MAX = 60;   // una propiedad guarda hasta 9 KB
function ingresos_() { try { var x = JSON.parse(PropertiesService.getScriptProperties().getProperty('INGRESOS') || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return []; } }
/** Al estrenar la versión: las entradas anteriores se deducen de las llaves que siguen vigentes (vencimiento menos duración). */
function ingresosIniciales_() {
  conBloqueo_(function () {
    var props = PropertiesService.getScriptProperties(), todas = props.getProperties(), ahora = Date.now(), xs = [];
    if (todas.INGRESOS) return;
    Object.keys(todas).forEach(function (k) {
      if (k.indexOf('SES_') !== 0) return;
      try { var s = JSON.parse(todas[k]), dura = s.exp - ahora > SESION_HORAS * 36e5 ? SESION_FIJA_DIAS * 24 : SESION_HORAS; if (s.u && s.exp) xs.push({ t: s.exp - dura * 36e5, u: s.u }); } catch (e) { /* nada */ }
    });
    xs.sort(function (a, b) { return a.t - b.t; });
    props.setProperty('INGRESOS', JSON.stringify(xs.slice(-INGRESOS_MAX)));
  });
}
function registrarIngreso_(id, eq) {
  try {
    conBloqueo_(function () {
      var xs = ingresos_(), x = { t: Date.now(), u: id }; eq = eq || {};
      if (/^[A-Z0-9]{4}$/.test(String(eq.cod || ''))) x.c = String(eq.cod);
      if (['iPhone', 'iPad', 'Mac', 'Windows', 'Android', 'Otro'].indexOf(eq.tipo) >= 0) x.e = eq.tipo;
      if (['Panel', 'Pesaje', 'Recipientes'].indexOf(eq.pagina) >= 0) x.p = eq.pagina;
      xs.push(x);
      PropertiesService.getScriptProperties().setProperty('INGRESOS', JSON.stringify(xs.slice(-INGRESOS_MAX)));
    });
  } catch (e) { Logger.log('Ingreso: ' + e.message); }   // nunca impide entrar
}
function equipos_() { try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('EQUIPOS') || '{}') || {}; } catch (e) { return {}; } }
function accIngresosVer_(d, u) {
  exigirCaja_(u);
  var eq = equipos_(), nom = {}; tabla_('Trabajadoras').forEach(function (t) { nom[t.id] = t.nombre; });
  return { ingresos: ingresos_().reverse().map(function (x) { return { fecha: iso_(new Date(x.t)), nombre: nom[x.u] || x.u, tipo: x.e || '', cod: x.c || '', pagina: x.p || '', equipo: (x.c && eq[x.c]) || '' }; }) };
}
function accEquipoNombrar_(d, u) {
  exigirCaja_(u);
  var cod = String(d.cod || ''), n = String(d.nombre || '').trim().slice(0, 30), eq = equipos_();
  if (!/^[A-Z0-9]{4}$/.test(cod)) throw error_('Equipo no válido');
  if (n) eq[cod] = n; else delete eq[cod];
  PropertiesService.getScriptProperties().setProperty('EQUIPOS', JSON.stringify(eq));
  return {};
}
/** Administración: quita el bloqueo por PIN de una persona. */
function accDesbloquear_(d, u) {
  PropertiesService.getScriptProperties().deleteProperty('FALLOS_' + String(d.id || '').slice(0, 20));
  auditar_(u.id, 'PIN_DESBLOQUEO', d.id);
  return {};
}

/* ---------- 0.21.0: respaldo diario. Siete copias (una por día de la semana), sin permisos nuevos de Google. ---------- */
var DIAS_RESPALDO = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
function respaldoInventario(nombreFijo) {
  var props = PropertiesService.getScriptProperties(), ids = {};
  try { ids = JSON.parse(props.getProperty('RESPALDO_IDS') || '{}'); } catch (e) { ids = {}; }
  var ahora = new Date(), slot = typeof nombreFijo === 'string' ? nombreFijo : DIAS_RESPALDO[Number(Utilities.formatDate(ahora, TZ, 'u')) - 1];
  var ss = SpreadsheetApp.getActiveSpreadsheet(), dst = null;
  if (ids[slot]) { try { dst = SpreadsheetApp.openById(ids[slot]); } catch (e) { dst = null; } }
  if (!dst) { dst = SpreadsheetApp.create('Respaldo inventario · ' + slot); ids[slot] = dst.getId(); props.setProperty('RESPALDO_IDS', JSON.stringify(ids)); }
  var filas = 0;
  ss.getSheets().forEach(function (sh) {
    var n = sh.getLastRow(), c = sh.getLastColumn(), d = dst.getSheetByName(sh.getName()) || dst.insertSheet(sh.getName());
    d.clearContents();
    if (n && c) { d.getRange(1, 1, n, c).setValues(sh.getRange(1, 1, n, c).getValues()); filas += n; }
  });
  dst.rename('Respaldo inventario · ' + slot + ' · ' + iso_(ahora).slice(0, 16).replace('T', ' '));
  props.setProperty('RESPALDO_ULTIMO', JSON.stringify({ fecha: iso_(ahora), copia: slot, filas: filas }));
  return { copia: slot, filas: filas };
}
/** Crea el reloj del respaldo la primera vez (se ejecuta con la cuenta dueña, sin abrir el editor). */
function asegurarRelojes_() {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('RESPALDO_RELOJ')) return;
  try {
    conBloqueo_(function () {
    if (props.getProperty('RESPALDO_RELOJ')) return;   // otra petición ya lo creó mientras esperábamos
    ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'respaldoInventario') ScriptApp.deleteTrigger(t); });
    ScriptApp.newTrigger('respaldoInventario').timeBased().everyDays(1).atHour(3).inTimezone(TZ).create();
    props.setProperty('RESPALDO_RELOJ', iso_(new Date()));
    });
  } catch (e) { Logger.log('Reloj de respaldo: ' + e.message); }
}
/** Estado del sistema para el Panel: último respaldo y bloqueos de PIN recientes. */
function estadoSistema_() {
  var props = PropertiesService.getScriptProperties(), r = null, hace = Date.now() - 7 * 864e5;
  try { r = JSON.parse(props.getProperty('RESPALDO_ULTIMO') || 'null'); } catch (e) { r = null; }
  var bloq = tablaUltimas_('Auditoria', 400).filter(function (a) { return a.accion === 'PIN_BLOQUEO' && new Date(a.fecha).getTime() > hace; })
    .map(function (a) { return { fecha: iso_(new Date(a.fecha)), usuario: a.usuario, detalle: a.detalle }; });
  var bloqueados = [];
  Object.keys(props.getProperties()).forEach(function (k) { if (k.indexOf('FALLOS_') === 0) { try { var f = JSON.parse(props.getProperty(k)); if (f.hasta > Date.now()) bloqueados.push({ id: k.slice(7), hasta: iso_(new Date(f.hasta)) }); } catch (e) { /* nada */ } } });
  return { respaldo: r, bloqueos: bloq, bloqueados: bloqueados };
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
var TABLAS_LECTURA_ = null;   // 0.21.1: en una consulta de solo lectura, cada hoja se lee una vez
function tabla_(nombre) {
  if (TABLAS_LECTURA_ && TABLAS_LECTURA_[nombre]) return TABLAS_LECTURA_[nombre].map(function (o) { return Object.assign({}, o); });
  var sh = hoja_(nombre), n = sh.getLastRow(), filas = [];
  if (n >= 2) {
    var cols = ESQUEMA[nombre];
    var vals = sh.getRange(2, 1, n - 1, cols.length).getValues();
    filas = vals.map(function (fila, i) {
      var o = { _fila: i + 2 };
      cols.forEach(function (c, j) { o[c] = fila[j]; });
      return o;
    });
  }
  if (TABLAS_LECTURA_) TABLAS_LECTURA_[nombre] = filas.map(function (o) { return Object.assign({}, o); });
  return filas;
}
/** Ejecuta fn leyendo cada hoja una sola vez (solo para consultas que no escriben). */
function soloLectura_(fn) {
  var antes = TABLAS_LECTURA_; TABLAS_LECTURA_ = antes || {};
  try { return fn(); } finally { TABLAS_LECTURA_ = antes; }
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

/** Agrega muchas filas en una sola escritura (bloquea la hoja lo mínimo). */
function agregarVarias_(nombre, objs) {
  if (!objs.length) return;
  var cols = ESQUEMA[nombre];
  // 0.21.0: dentro de una acción ya está el bloqueo general; antes esto lo soltaba a mitad de la acción
  conBloqueo_(function () {
    var sh = hoja_(nombre), ini = sh.getLastRow() + 1, faltan = ini + objs.length - 1 - sh.getMaxRows();
    if (faltan > 0) sh.insertRowsAfter(sh.getMaxRows(), faltan);
    sh.getRange(ini, 1, objs.length, cols.length).setValues(objs.map(function (o) { return cols.map(function (c) { return o[c] === undefined ? '' : o[c]; }); }));
    SpreadsheetApp.flush();
  });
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
// 0.21.3: formatDate es lento; en hojas grandes la misma fecha se repite en muchas filas, así que se recuerda el resultado
var MEMO_FECHA_ = {}, MEMO_ISO_ = {};
function fechaOp_(d) { var k = d.getTime(); return MEMO_FECHA_[k] || (MEMO_FECHA_[k] = Utilities.formatDate(d, TZ, 'yyyy-MM-dd')); }
function fechaTxt_(v) { return v instanceof Date ? fechaOp_(v) : String(v); }
function iso_(d) { var k = d.getTime(); return MEMO_ISO_[k] || (MEMO_ISO_[k] = Utilities.formatDate(d, TZ, "yyyy-MM-dd'T'HH:mm:ss")); }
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
