/**
 * תחליפים לשירותי Google Apps Script בסביבת Cloudflare (Durable Object עם SQLite).
 * הלוגיקה העסקית (src/*.gs) רצה כמו שהיא; כאן מוגדר רק "מה מתחת":
 *   PropertiesService → משתני סביבה/סודות של Cloudflare + טבלת _props
 *   CacheService      → זיכרון ה-Durable Object (עם עדכון רק אם הבקשה הושלמה)
 *   LockService       → ה-Durable Object מריץ בקשה אחת בכל פעם, ולכן הנעילה תמיד מצליחה
 *   MailApp           → תיבת יוצא (_outbox) שנשלחת אחרי שמירת הבקשה
 *   UrlFetchApp       → "הרצה חוזרת": קריאה חיצונית מבוצעת מחוץ לקוד, והבקשה כולה רצה שוב עם התשובה
 *   SpreadsheetApp    → חוברת בזיכרון לבניית דוח Excel
 */
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { googleRelays } from './mail.js';

export class NeedFetch extends Error {
  constructor() { super('external call pending'); this.name = 'NeedFetch'; }
}

function chain() {
  const p = new Proxy(function () {}, { get: () => p, apply: () => p });
  return p;
}

// ---------- חוברת Excel בזיכרון (מספיק עבור Reports.gs) ----------
class MemRange {
  constructor(sheet, r, c, nr, nc) { Object.assign(this, { sheet, r, c, nr, nc }); }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) {
        const v = (this.sheet.data[this.r - 1 + i] || [])[this.c - 1 + j];
        row.push(v === undefined ? '' : v);
      }
      out.push(row);
    }
    return out;
  }
  setValues(vals) {
    for (let i = 0; i < vals.length; i++) {
      const rowIdx = this.r - 1 + i;
      while (this.sheet.data.length <= rowIdx) this.sheet.data.push([]);
      for (let j = 0; j < vals[i].length; j++) {
        let v = vals[i][j];
        if (typeof v === 'string' && v.startsWith("'")) v = v.slice(1);   // כמו ב-Sheets: הגרש מסמן טקסט ואינו חלק מהערך
        this.sheet.data[rowIdx][this.c - 1 + j] = v;
      }
    }
    if (this.r === 1 && this.nr >= 1) this.sheet.headerCols = Math.max(this.sheet.headerCols || 0, this.nc);
    return this;
  }
  setFontWeight(w) { if (this.r === 1 && w === 'bold') this.sheet.boldHeader = true; return this; }
  setBackground() { return this; }
  setNumberFormat() { return this; }
  clearContent() { return this; }
}
class MemSheet {
  constructor(name) { this.name = name; this.data = []; this.frozen = 0; this.rtl = false; }
  getName() { return this.name; }
  clear() { this.data = []; return this; }
  getRange(r, c, nr, nc) { return new MemRange(this, r, c, nr || 1, nc || 1); }
  setFrozenRows(n) { this.frozen = n; return this; }
  setRightToLeft(v) { this.rtl = !!v; return this; }
  getLastRow() { return this.data.length; }
  getMaxRows() { return Math.max(this.data.length, 1000); }
  getMaxColumns() { return 26; }
}
class MemBook {
  constructor(id, name) { this.id = id; this.name = name; this.sheets = [new MemSheet('Sheet1')]; }
  getId() { return this.id; }
  getName() { return this.name; }
  getUrl() { return ''; }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  getSheets() { return this.sheets.slice(); }
  insertSheet(n) { const s = new MemSheet(n); this.sheets.push(s); return s; }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
  setSpreadsheetTimeZone() {}
}

/**
 * opts.sql       – { exec(query, ...bindings) → { toArray() } } (ctx.storage.sql ב-Cloudflare)
 * opts.env       – אובייקט ההגדרות (משתני סביבה וסודות). נקרא בכל פעם, כך ששינויים נקלטים.
 * opts.mailSink  – (לבדיקות) שליחה ישירה במקום תיבת יוצא
 * opts.log       – פונקציית רישום
 */
export function createHost(opts) {
  const host = {
    sql: opts.sql,
    env: opts.env || {},
    workbooks: {},
    attempt: null,
    outboxDirty: false,
    NeedFetch
  };
  const log = opts.log || ((...a) => console.log(...a));
  let wbSeq = 0;

  host.sql.exec('CREATE TABLE IF NOT EXISTS _props (k TEXT PRIMARY KEY, v TEXT)');
  host.sql.exec('CREATE TABLE IF NOT EXISTS _once (k TEXT PRIMARY KEY, ts INTEGER)');
  host.sql.exec('CREATE TABLE IF NOT EXISTS _outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, to_addr TEXT, subject TEXT, html TEXT, ' +
    'from_name TEXT, reply_to TEXT, status TEXT, attempts INTEGER, last_error TEXT, created_at INTEGER, next_at INTEGER, sent_at INTEGER)');
  // via – מאיזה חשבון Gmail נשלחה ההודעה (1/2); עמודה שנוספה אחר כך – בטבלה קיימת מוסיפים אותה
  try { host.sql.exec('ALTER TABLE _outbox ADD COLUMN via INTEGER'); } catch (e) { /* כבר קיימת */ }
  // prio – הודעה דחופה (קוד שחזור סיסמה, תקף 15 דקות): נשלחת לפני כל התור
  try { host.sql.exec('ALTER TABLE _outbox ADD COLUMN prio INTEGER'); } catch (e) { /* כבר קיימת */ }
  // אינדקסים לתיבת היוצא: בלעדיהם כל שאילתה קוראת את כל הטבלה, ו-Cloudflare סופר כל שורה שנקראה (מגבלה יומית)
  host.sql.exec('CREATE INDEX IF NOT EXISTS _outbox_st_next ON _outbox (status, next_at)');
  host.sql.exec('CREATE INDEX IF NOT EXISTS _outbox_st_sent ON _outbox (status, sent_at)');
  host.sql.exec('CREATE INDEX IF NOT EXISTS _outbox_created ON _outbox (created_at)');
  host.sql.exec('CREATE TABLE IF NOT EXISTS _fetchlog (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, method TEXT, url TEXT, status INTEGER, ms INTEGER, error TEXT)');

  // ---------- הגדרות ----------
  function props() {
    const out = {};
    host.sql.exec('SELECT k, v FROM _props').toArray().forEach((r) => { out[r.k] = r.v; });
    const env = host.env || {};
    Object.keys(env).forEach((k) => { if (typeof env[k] === 'string' && env[k] !== '') out[k] = env[k]; });
    return out;
  }
  const PropertiesService = {
    getScriptProperties: () => ({
      getProperties: () => props(),
      getProperty: (k) => { const p = props(); return k in p ? p[k] : null; },
      setProperty: (k, v) => { host.sql.exec('INSERT OR REPLACE INTO _props (k, v) VALUES (?, ?)', String(k), String(v)); },
      deleteProperty: (k) => { host.sql.exec('DELETE FROM _props WHERE k = ?', String(k)); }
    })
  };

  // ---------- מטמון (זיכרון) ----------
  const cacheStore = new Map();
  function cacheLayer() { return host.attempt ? host.attempt.cache : null; }
  function cget(k) {
    const layer = cacheLayer();
    if (layer && layer.has(k)) { const e = layer.get(k); return e && e.exp > Date.now() ? e.v : null; }
    const e = cacheStore.get(k);
    if (!e) return null;
    if (e.exp <= Date.now()) { cacheStore.delete(k); return null; }
    return e.v;
  }
  function cput(k, v, ttl) {
    const e = { v: String(v), exp: Date.now() + (Number(ttl) || 600) * 1000 };
    const layer = cacheLayer();
    if (layer) layer.set(k, e); else cacheStore.set(k, e);
  }
  function cdel(k) { const layer = cacheLayer(); if (layer) layer.set(k, null); else cacheStore.delete(k); }
  const scriptCache = {
    get: cget,
    put: cput,
    remove: cdel,
    getAll: (keys) => { const o = {}; keys.forEach((k) => { const v = cget(k); if (v !== null) o[k] = v; }); return o; },
    putAll: (obj, ttl) => { Object.keys(obj).forEach((k) => cput(k, obj[k], ttl)); },
    removeAll: (keys) => keys.forEach(cdel)
  };
  const CacheService = { getScriptCache: () => scriptCache };

  const LockService = {
    getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {}, hasLock: () => true })
  };

  // ---------- אקראיות: דטרמיניסטית בתוך בקשה (לצורך הרצה חוזרת), חזקה קריפטוגרפית ----------
  function nextRandomBytes(n) {
    const a = host.attempt;
    if (!a) return randomBytes(n);
    const out = Buffer.alloc(n);
    let off = 0;
    while (off < n) {
      const block = createHmac('sha256', a.seed).update(String(a.rnd++)).digest();
      block.copy(out, off, 0, Math.min(block.length, n - off));
      off += block.length;
    }
    return out;
  }
  function uuid() {
    if (!host.attempt) return randomUUID();
    const b = nextRandomBytes(16);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = b.toString('hex');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  const toSigned = (buf) => Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
  const fmtCache = {};
  const Utilities = {
    DigestAlgorithm: { SHA_256: 'sha256' },
    Charset: { UTF_8: 'utf8' },
    getUuid: uuid,
    computeDigest: (alg, s) => toSigned(createHash('sha256').update(String(s), 'utf8').digest()),
    computeHmacSha256Signature: (v, k) => toSigned(createHmac('sha256', String(k)).update(String(v), 'utf8').digest()),
    base64Encode: (b) => Buffer.from(typeof b === 'string' ? Buffer.from(b, 'utf8') : b).toString('base64'),
    formatDate(date, tz, pattern) {
      const f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-US', {
        timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23', weekday: 'short'
      }));
      const parts = {};
      f.formatToParts(date).forEach((p) => { parts[p.type] = p.value; });
      const dow = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[parts.weekday];
      const map = { yyyy: parts.year, MM: parts.month, dd: parts.day, HH: parts.hour, mm: parts.minute, ss: parts.second, u: String(dow) };
      return pattern.replace(/yyyy|MM|dd|HH|mm|ss|u/g, (t) => map[t]);
    },
    sleep() {}
  };

  // ---------- דוא"ל ----------
  function dayStart() { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.getTime(); }
  const MailApp = {
    sendEmail(o) {
      if (opts.mailSink) return opts.mailSink(o);
      const now = Date.now();
      // __relay (1/2): שליחה דרך חשבון Gmail מסוים בלבד (מייל בדיקה של המנהל)
      const via = o.__relay ? Number(o.__relay) : null;
      host.sql.exec('INSERT INTO _outbox (to_addr, subject, html, from_name, reply_to, status, attempts, created_at, next_at, via, prio) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)',
        String(o.to || ''), String(o.subject || ''), String(o.htmlBody || ''), String(o.name || ''), String(o.replyTo || ''), 'PENDING', now, now, via, o.__priority ? 1 : 0);
      host.outboxDirty = true;
      return Number(host.sql.exec('SELECT last_insert_rowid() AS id').toArray()[0].id);
    },
    /** (Cloudflare בלבד) מספרי חשבונות ה-Gmail המוגדרים – לבחירה במייל הבדיקה. */
    __relayIds() {
      const env = host.env || {};
      return String(env.MAIL_PROVIDER || '') === 'google' ? googleRelays(env).map((r) => r.i) : [];
    },
    /** (Cloudflare בלבד) סיכום לכל חשבון Gmail: כמה נשלח ב-24 השעות האחרונות, האם מושהה בגלל מכסה, ומה ממתין בתור. */
    __relayStats() {
      const env = host.env || {};
      const now = Date.now(), since = now - 86400000, PAUSE = 3600000;
      const ids = String(env.MAIL_PROVIDER || '') === 'google' ? googleRelays(env).map((r) => r.i) : [];
      const sent = {}, failed = {};
      host.sql.exec("SELECT IFNULL(via, 1) AS v, COUNT(*) AS n, MIN(sent_at) AS first FROM _outbox WHERE status = 'SENT' AND sent_at >= ? GROUP BY IFNULL(via, 1)", since).toArray()
        .forEach((x) => { sent[Number(x.v)] = { n: Number(x.n), first: Number(x.first) }; });
      host.sql.exec("SELECT IFNULL(via, 0) AS v, COUNT(*) AS n FROM _outbox WHERE status = 'FAILED' AND created_at >= ? GROUP BY IFNULL(via, 0)", since).toArray()
        .forEach((x) => { failed[Number(x.v)] = Number(x.n); });
      const props = {};
      host.sql.exec("SELECT k, v FROM _props WHERE k LIKE 'relayfull:%'").toArray().forEach((x) => { props[x.k] = Number(x.v); });
      const relays = ids.map((i) => {
        const s = sent[i] || { n: 0, first: 0 };
        const t = props['relayfull:' + i] || 0;
        return { i, sent24: s.n, freesAt: s.n ? s.first + 86400000 : 0, quotaAt: t + PAUSE > now ? t : 0, pausedUntil: t + PAUSE > now ? t + PAUSE : 0, failedTests: failed[i] || 0 };
      });
      const p = host.sql.exec("SELECT COUNT(*) AS n, MIN(next_at) AS t FROM _outbox WHERE status = 'PENDING'").toArray()[0];
      return { relays, pending: Number(p.n || 0), nextAt: p.t != null ? Number(p.t) : 0 };
    },
    /** (Cloudflare בלבד) מצב הודעה בתיבת היוצא – למייל הבדיקה. */
    __outboxStatus(id) {
      const r = host.sql.exec('SELECT status, last_error, via, attempts, sent_at FROM _outbox WHERE id = ?', id).toArray()[0];
      return r ? { status: r.status, error: r.last_error || '', via: r.via, attempts: Number(r.attempts || 0), sentAt: Number(r.sent_at || 0) } : null;
    },
    getRemainingDailyQuota() {
      // המכסה היומית: MAIL_DAILY_LIMIT, או 100 לכל חשבון Gmail מוגדר (MAIL_RELAY_DAILY)
      const env = host.env || {};
      const relays = String(env.MAIL_PROVIDER || '') === 'google' ? googleRelays(env).length : 1;
      const limit = Number(env.MAIL_DAILY_LIMIT) || (Number(env.MAIL_RELAY_DAILY) || 100) * Math.max(1, relays);
      const used = host.sql.exec('SELECT COUNT(*) AS n FROM _outbox WHERE created_at >= ?', dayStart()).toArray()[0].n;
      return Math.max(0, limit - Number(used));
    }
  };

  // ---------- קריאות HTTP חיצוניות (הרצה חוזרת) ----------
  function formEncode(o) {
    return Object.keys(o).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(o[k])).join('&');
  }
  function requestOf(url, o) {
    o = o || {};
    const headers = Object.assign({}, o.headers || {});
    let body = null;
    if (o.payload !== undefined && o.payload !== null) {
      if (typeof o.payload === 'string') body = o.payload;
      else { body = formEncode(o.payload); if (!o.contentType) headers['Content-Type'] = 'application/x-www-form-urlencoded'; }
    }
    if (o.contentType) headers['Content-Type'] = o.contentType;
    return { once: o.once ? String(o.once) : '', url: String(url), method: String(o.method || (body !== null ? 'post' : 'get')).toUpperCase(), headers, body };
  }
  const keyOf = (r) => r.method + ' ' + r.url + '\n' + (r.body || '');
  function responseOf(res) {
    return {
      getResponseCode: () => res.status,
      getContentText: () => res.text,
      getHeaders: () => res.headers || {},
      getBlob: () => ({ getBytes: () => Array.from(Buffer.from(res.text, 'utf8')), getDataAsString: () => res.text })
    };
  }
  const UrlFetchApp = {
    fetch(url, o) {
      const req = requestOf(url, o);
      const a = host.attempt;
      if (!a) {
        if (opts.fetchSync) return responseOf(opts.fetchSync(req));
        throw new Error('External call outside a request context: ' + req.url);
      }
      const rec = a.fetched[a.fetchIdx++];
      if (rec) {
        if (rec.key !== keyOf(req)) { a.mismatch = true; throw new Error('Non-deterministic external call'); }
        if (rec.error) throw new Error(rec.error);
        return responseOf(rec.res);
      }
      if (!a.need) a.need = { req, key: keyOf(req) };
      throw new NeedFetch();
    }
  };

  // ---------- Excel בזיכרון ----------
  const SpreadsheetApp = {
    create(name) { const id = 'wb' + (++wbSeq); host.workbooks[id] = new MemBook(id, name); return host.workbooks[id]; },
    openById(id) { const b = host.workbooks[id]; if (!b) throw new Error('No workbook ' + id); return b; },
    flush() {}
  };
  const fileStub = (id) => ({ getId: () => id, moveTo() {}, setTrashed() {}, makeCopy: () => fileStub('copy') });
  const folderStub = (id) => ({ getId: () => id, createFolder: () => folderStub('f'), getFiles: () => ({ hasNext: () => false }) });
  const DriveApp = { getFileById: fileStub, getFolderById: folderStub, createFolder: () => folderStub('f') };

  const ScriptApp = {
    getService: () => ({ getUrl: () => String((host.env || {}).WEBAPP_URL || '') }),
    getOAuthToken: () => '',
    getProjectTriggers: () => [],
    deleteTrigger() {},
    newTrigger: () => chain()
  };
  const ContentService = {
    MimeType: { JSON: 'application/json', TEXT: 'text/plain' },
    createTextOutput: (s) => ({ content: s, mime: 'text/plain', setMimeType(m) { this.mime = m; return this; }, getContent() { return this.content; } })
  };
  const Logger = { log: (...a) => log(...a) };

  host.globals = {
    SpreadsheetApp, DriveApp, PropertiesService, CacheService, LockService, Utilities, MailApp, UrlFetchApp, ScriptApp,
    Logger, HtmlService: chain(), ContentService, Session: chain(), console: opts.console || console
  };

  // ---------- ניהול "ניסיון" (attempt) של בקשה ----------
  host.beginAttempt = function (seed, fetched) {
    host.attempt = { seed, rnd: 0, fetched, fetchIdx: 0, need: null, mismatch: false, cache: new Map() };
    return host.attempt;
  };
  host.commitAttempt = function () {
    const a = host.attempt;
    if (a) a.cache.forEach((e, k) => { if (e === null) cacheStore.delete(k); else cacheStore.set(k, e); });
  };
  host.endAttempt = function () { host.attempt = null; };
  host.keyOf = keyOf;
  host.newSeed = () => randomBytes(32);
  return host;
}
