/**
 * Simulador mínimo de Google Apps Script + Sheets.
 * Permite ejecutar apps-script/Code.js sin cuenta de Google:
 *  - en el navegador (modo demostración, datos en localStorage)
 *  - en Node (pruebas automáticas, datos en memoria)
 * No se usa en producción.
 */
(function (root) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const KEY = 'cc_demo_db';
  let db = { sheets: {}, order: [], props: {} };
  const persist = () => {
    if (isNode || typeof localStorage === 'undefined') return;
    try { localStorage.setItem(KEY, JSON.stringify(db, (k, v) => v)); } catch (e) {}
  };
  // Las fechas se guardan como {$d: iso} para poder recuperarlas como Date
  const enc = v => v instanceof Date ? { $d: v.toISOString() } : v;
  const dec = v => v && typeof v === 'object' && v.$d ? new Date(v.$d) : v;
  function load() {
    if (isNode || typeof localStorage === 'undefined') return;
    try { const s = localStorage.getItem(KEY); if (s) db = JSON.parse(s); } catch (e) {}
  }
  load();

  function Sheet(name) {
    const rows = () => db.sheets[name];
    return {
      getName: () => name,
      appendRow(r) { rows().push(r.map(enc)); persist(); },
      getLastRow: () => rows().length,
      getLastColumn: () => rows().reduce((m, r) => Math.max(m, r.length), 0),
      getMaxRows: () => 1e6, insertRowsAfter() {}, setFrozenRows() {},
      deleteRow(n) { rows().splice(n - 1, 1); persist(); },
      clearContents() { rows().length = 0; persist(); },
      getRange(r, c, nr = 1, nc = 1) {
        return {
          getValues: () => rows().slice(r - 1, r - 1 + nr).map(row => { const o = []; for (let j = 0; j < nc; j++) o.push(dec(row[c - 1 + j] === undefined ? '' : row[c - 1 + j])); return o; }),
          setValues(vs) { vs.forEach((vr, i) => { while (rows().length < r + i) rows().push([]); const row = rows()[r - 1 + i]; vr.forEach((v, j) => { while (row.length < c + j) row.push(''); row[c - 1 + j] = enc(v); }); }); persist(); },
          setValue(v) { const row = rows()[r - 1]; while (row.length < c) row.push(''); row[c - 1] = enc(v); persist(); return this; },
          setFontWeight() { return this; }
        };
      }
    };
  }
  const ss = {
    setSpreadsheetTimeZone() {},
    getSheetByName: n => db.sheets[n] ? Sheet(n) : null,
    getSheets: () => db.order.map(Sheet),
    insertSheet(n) { db.sheets[n] = []; db.order.push(n); persist(); return Sheet(n); }
  };
  // Copias de respaldo en memoria (planillas aparte)
  const copias = {};
  function Copia(id, nombre) {
    const hojas = {};
    return { id, nombre, hojas, getId: () => id, rename(n) { this.nombre = n; },
      getSheetByName: n => hojas[n] ? hojaCopia(hojas, n) : null, insertSheet(n) { hojas[n] = []; return hojaCopia(hojas, n); } };
  }
  function hojaCopia(hojas, n) {
    return { clearContents() { hojas[n] = []; }, getRange: (r, c, nr, nc) => ({ setValues(v) { hojas[n] = v.map(f => f.slice()); } }) };
  }

  // SHA-256 síncrono (Apps Script lo entrega síncrono; crypto.subtle es asíncrono)
  function sha256(str) {
    const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
    const bytes = Array.from(new TextEncoder().encode(str)), l = bytes.length * 8;
    bytes.push(0x80); while (bytes.length % 64 !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push(i > 3 ? 0 : (l >>> (i * 8)) & 255);
    let h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const r = (x, n) => (x >>> n) | (x << (32 - n));
    for (let o = 0; o < bytes.length; o += 64) {
      const w = [];
      for (let i = 0; i < 16; i++) w[i] = (bytes[o + 4*i] << 24) | (bytes[o + 4*i + 1] << 16) | (bytes[o + 4*i + 2] << 8) | bytes[o + 4*i + 3];
      for (let i = 16; i < 64; i++) {
        const s0 = r(w[i-15], 7) ^ r(w[i-15], 18) ^ (w[i-15] >>> 3), s1 = r(w[i-2], 17) ^ r(w[i-2], 19) ^ (w[i-2] >>> 10);
        w[i] = (w[i-16] + s0 + w[i-7] + s1) | 0;
      }
      let [a, b, c, d, e, f, g, hh] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (hh + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h = h.map((v, i) => (v + [a, b, c, d, e, f, g, hh][i]) | 0);
    }
    const out = []; h.forEach(v => { for (let i = 3; i >= 0; i--) { const b = (v >>> (i * 8)) & 255; out.push(b > 127 ? b - 256 : b); } });
    return out; // bytes con signo, igual que Apps Script
  }

  function formatDate(d, tz, fmt) {
    const p = {}; new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(d).forEach(x => p[x.type] = x.value);
    if (fmt === 'yyyy-MM-dd') return `${p.year}-${p.month}-${p.day}`;
    if (fmt === 'u') { const w = new Date(`${p.year}-${p.month}-${p.day}T12:00:00Z`).getUTCDay(); return String(w || 7); }   // 1 = lunes … 7 = domingo
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
  }
  const cache = {};
  const g = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush() {},
      create(n) { const id = 'copia' + Object.keys(copias).length; copias[id] = Copia(id, n); return copias[id]; },
      openById(id) { if (!copias[id]) throw new Error('No existe'); return copias[id]; } },
    ScriptApp: { relojes: [], getProjectTriggers() { return this.relojes.map(f => ({ getHandlerFunction: () => f })); }, deleteTrigger() {},
      newTrigger(f) { const R = this.relojes, b = { timeBased: () => b, everyDays: () => b, atHour: () => b, inTimezone: () => b, everyMinutes: () => b, create() { R.push(f); } }; return b; } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => db.props[k] || null, setProperty(k, v) { db.props[k] = v; persist(); },
      setProperties(o) { Object.assign(db.props, o); persist(); }, deleteProperty(k) { delete db.props[k]; persist(); }, getProperties: () => Object.assign({}, db.props) }) },
    CacheService: { getScriptCache: () => ({
      get: k => cache[k] && cache[k].exp > Date.now() ? cache[k].v : null,
      put(k, v, s) { cache[k] = { v, exp: Date.now() + s * 1000 }; }, remove(k) { delete cache[k]; } }) },
    // El bloqueo detecta usos anidados (en Google, esperar un bloqueo que ya se tiene puede trabar la petición)
    LockService: { tomado: false, getScriptLock() { const L = this; return { waitLock() { if (L.tomado) throw new Error('Bloqueo anidado'); L.tomado = true; }, tryLock() { if (L.tomado) return false; L.tomado = true; return true; }, releaseLock() { L.tomado = false; } }; } },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ setMimeType() { return this; }, getContent: () => s }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(), formatDate,
      computeDigest: (alg, s) => sha256(s), DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' }
    },
    Logger: { log: m => console.log('[Apps Script]', m) },
    MailApp: { enviados: [], sendEmail(o) { this.enviados.push(o); }, getRemainingDailyQuota: () => 100 }   // 0.22.0: avisos (en la demo solo se anotan)
  };
  Object.assign(root, g);
  const api = {
    reset() { db = { sheets: {}, order: [], props: {} }; Object.keys(copias).forEach(k => delete copias[k]); persist(); },
    copias: () => copias,
    /** Llama a doGet como lo haría Google */
    get(q) { return JSON.parse(root.doGet({ parameter: q }).getContent()); },
    dump: () => db,
    /** Llama a doPost como lo haría Google y devuelve el objeto de respuesta */
    call(req) { return JSON.parse(root.doPost({ postData: { contents: JSON.stringify(req) } }).getContent()); }
  };
  root.GasDemo = api;
  if (isNode) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
