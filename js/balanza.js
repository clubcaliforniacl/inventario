/**
 * Conexión con la balanza KP2048B / KT630B por Web Bluetooth.
 * Protocolo: docs/PROTOCOLO_BALANZA.md
 *
 *   const b = new Balanza();
 *   b.addEventListener('peso',   e => e.detail)   // {g, estable, negativo, hex, t}
 *   b.addEventListener('estado', e => e.detail)   // {estado, texto, nivel}
 *   await b.conectar();     // debe llamarse desde un clic
 */
class Balanza extends EventTarget {
  static SERVICIO = 0xffb0;
  static CARACT = 0xffb2;

  constructor() {
    super();
    this.device = null;
    this.ultimo = null;          // última lectura válida
    this.estado = 'desconectada';
    this.quiereConexion = false;
    this.invalidos = 0;
    this._onPaquete = this._onPaquete.bind(this);
  }

  static disponible() { return !!(navigator.bluetooth && window.isSecureContext); }

  /** Interpreta un paquete de 20 bytes. Devuelve null si es inválido. */
  static interpretar(u8) {
    if (u8.length !== 20 || u8[0] !== 0xac || u8[1] !== 0x40) return null;
    let s = 0; for (let i = 2; i <= 18; i++) s += u8[i];
    if ((s & 255) !== u8[19]) return null;
    const mg = (u8[4] << 16) | (u8[5] << 8) | u8[6];
    const negativo = (u8[2] & 0x80) !== 0;
    return {
      g: Math.round((negativo ? -mg : mg) / 10) / 100,
      estable: (u8[2] & 1) === 1,
      negativo,
      unidad: u8[3],
      hex: Array.from(u8, b => b.toString(16).padStart(2, '0')).join(' ')
    };
  }

  _estado(estado, texto, nivel) {
    this.estado = estado;
    this.dispatchEvent(new CustomEvent('estado', { detail: { estado, texto, nivel } }));
  }

  async conectar() {
    if (!Balanza.disponible()) {
      this._estado('no-soportado', 'Este navegador no tiene Bluetooth. Use Google Chrome en computador o Android.', 'bad');
      return false;
    }
    try {
      this.device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [Balanza.SERVICIO] }, { name: 'MY_SCALE' }],
        optionalServices: [Balanza.SERVICIO]
      });
    } catch (e) {
      this._estado('desconectada', e.name === 'NotFoundError' ? 'No se eligió la balanza' : 'Error: ' + e.message, 'bad');
      return false;
    }
    this.device.addEventListener('gattserverdisconnected', () => this._onDesconexion());
    this.quiereConexion = true;
    try { await this._gatt(); return true; }
    catch (e) { this._onDesconexion(); return false; }  // _gatt ya dejó el error a la vista
  }

  async _gatt() {
    this._estado('conectando', 'Conectando…', 'warn');
    let timer;
    const limite = new Promise((_, rej) => { timer = setTimeout(() => {
      try { this.device.gatt.disconnect(); } catch (e) {}
      rej(new Error('La balanza no responde: ¿está apagada o conectada a otro equipo?'));
    }, 10000); });
    let paso = 'conectar';
    try {
      const srv = await Promise.race([this.device.gatt.connect(), limite]);
      paso = 'buscar servicio FFB0';
      const svc = await srv.getPrimaryService(Balanza.SERVICIO);
      paso = 'buscar característica FFB2';
      const ch = await svc.getCharacteristic(Balanza.CARACT);
      ch.removeEventListener('characteristicvaluechanged', this._onPaquete);
      ch.addEventListener('characteristicvaluechanged', this._onPaquete);
      paso = 'activar notificaciones';
      await ch.startNotifications();
      this.ultimoError = '';
    } catch (e) {
      // Se guarda el paso y el error exacto para poder diagnosticar (p. ej. en Windows)
      this.ultimoError = `[${paso}] ${e.name || 'Error'}: ${e.message}`;
      console.warn('Balanza:', this.ultimoError, e);
      this._estado('error', 'No conectó · ' + this.ultimoError, 'bad');
      try { if (this.device.gatt.connected) this.device.gatt.disconnect(); } catch (x) {}  // soltar para reintentar limpio
      throw e;
    } finally { clearTimeout(timer); }
    this._estado('conectada', 'Balanza conectada', 'ok');
  }

  _onPaquete(e) {
    const v = e.target.value;
    const p = Balanza.interpretar(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
    if (!p) { this.invalidos++; return; }
    p.t = Date.now();
    this.ultimo = p;
    this.dispatchEvent(new CustomEvent('peso', { detail: p }));
  }

  /** Reintenta indefinidamente mientras se quiera la conexión (la balanza se apaga sola a los ~2 min). */
  async _onDesconexion() {
    this.ultimo = null;
    if (this._reintentando) return;
    this._reintentando = true;
    let n = 0;
    while (this.quiereConexion && this.device && !this.device.gatt.connected) {
      n++;
      this._estado('reintentando', 'Balanza apagada o lejos. Enciéndala… (reintento ' + n + ')' + (this.ultimoError ? ' · ' + this.ultimoError : ''), 'bad');
      await new Promise(r => setTimeout(r, 2500));
      if (!this.quiereConexion) break;
      try { await this._gatt(); } catch (e) { /* sigue intentando */ }
    }
    this._reintentando = false;
    if (!this.quiereConexion) this._estado('desconectada', 'Balanza desconectada', '');
  }

  /** Libera la balanza para que otro equipo pueda usarla. */
  soltar() {
    this.quiereConexion = false;
    if (this.device && this.device.gatt.connected) this.device.gatt.disconnect();
    this.ultimo = null;
    this._estado('desconectada', 'Balanza liberada', '');
  }

  get conectada() { return !!(this.device && this.device.gatt.connected); }
}
