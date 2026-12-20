/**
 * Minimal in-memory fakes of the Google Apps Script services used by the server code,
 * so the real .gs files can run under Node for end-to-end business-logic tests.
 */
'use strict';
const crypto = require('crypto');

function chain() {
  // Any formatting call (setFontWeight, setBackground, ...) returns the same object.
  const p = new Proxy(function () {}, { get: () => p, apply: () => p });
  return p;
}

class FakeRange {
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
    if (vals.length !== this.nr || vals.some((r) => r.length !== this.nc)) throw new Error('setValues dimension mismatch');
    if (this.r - 1 + this.nr > this.sheet.maxRows) throw new Error('Range outside sheet dimensions');
    for (let i = 0; i < this.nr; i++) {
      const rowIdx = this.r - 1 + i;
      while (this.sheet.data.length <= rowIdx) this.sheet.data.push([]);
      for (let j = 0; j < this.nc; j++) {
        let v = vals[i][j];
        if (typeof v === 'string' && v.startsWith("'")) v = v.slice(1);    // Sheets strips the text-forcing apostrophe
        this.sheet.data[rowIdx][this.c - 1 + j] = v;
      }
    }
    return this;
  }
  setValue(v) { return this.setValues([[v]]); }
  clearContent() {
    for (let i = 0; i < this.nr; i++) {
      const row = this.sheet.data[this.r - 1 + i];
      if (row) for (let j = 0; j < this.nc; j++) row[this.c - 1 + j] = '';
    }
    return this;
  }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
  setBackground() { return this; }
}

class FakeSheet {
  constructor(name) { this.name = name; this.data = []; this.maxRows = 1000; this.maxCols = 26; }
  getName() { return this.name; }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some((v) => v !== '' && v !== undefined)) return i + 1;
    return 0;
  }
  getLastColumn() { let m = 0; this.data.forEach((r) => { for (let j = r.length - 1; j >= 0; j--) if (r[j] !== '' && r[j] !== undefined) { m = Math.max(m, j + 1); break; } }); return m; }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  insertRowsAfter(after, n) { this.maxRows += n; }
  insertColumnsAfter(after, n) { this.maxCols += n; }
  getRange(r, c, nr, nc) { return new FakeRange(this, r, c, nr || 1, nc || 1); }
  getDataRange() { return new FakeRange(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1)); }
  clear() { this.data = []; return this; }
  setFrozenRows() { return this; }
  setRightToLeft() { return this; }
}

class FakeSpreadsheet {
  constructor(id, name) { this.id = id; this.name = name; this.sheets = [new FakeSheet('Sheet1')]; }
  getId() { return this.id; }
  getName() { return this.name; }
  getUrl() { return 'https://docs.google.com/spreadsheets/d/' + this.id + '/edit'; }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  getSheets() { return this.sheets.slice(); }
  insertSheet(n) { const s = new FakeSheet(n); this.sheets.push(s); return s; }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
  setSpreadsheetTimeZone() {}
}

function createEnv(opts) {
  opts = opts || {};
  const store = { spreadsheets: {}, props: Object.assign({}, opts.props || {}), cache: {}, mails: [], triggers: [], fetches: [], folders: {} };
  let seq = 0;

  const SpreadsheetApp = {
    create(name) { const id = 'ss' + (++seq); store.spreadsheets[id] = new FakeSpreadsheet(id, name); return store.spreadsheets[id]; },
    openById(id) { const s = store.spreadsheets[id]; if (!s) throw new Error('No spreadsheet ' + id); return s; },
    flush() {}
  };
  const folder = (id) => ({
    getId: () => id,
    createFolder: (n) => { const fid = 'f' + (++seq); store.folders[fid] = n; return folder(fid); },
    getFiles: () => ({ hasNext: () => false })
  });
  const DriveApp = {
    createFolder: (n) => { const fid = 'f' + (++seq); store.folders[fid] = n; return folder(fid); },
    getFolderById: (id) => folder(id),
    getFileById: (id) => ({ moveTo() {}, makeCopy: (n) => ({ getId: () => 'copy' + (++seq) }), getId: () => id, setTrashed: (v) => { (store.trashed = store.trashed || []).push(id); } })
  };
  const PropertiesService = {
    getScriptProperties: () => ({
      getProperty: (k) => (k in store.props ? store.props[k] : null),
      setProperty: (k, v) => { store.props[k] = String(v); },
      getProperties: () => Object.assign({}, store.props),
      deleteProperty: (k) => { delete store.props[k]; }
    })
  };
  const CacheService = {
    getScriptCache: () => ({
      get: (k) => (k in store.cache ? store.cache[k] : null),
      put: (k, v) => { if (String(v).length > 100000) throw new Error('Argument too large'); store.cache[k] = String(v); },
      remove: (k) => { delete store.cache[k]; },
      getAll: (keys) => { const o = {}; keys.forEach((k) => { if (k in store.cache) o[k] = store.cache[k]; }); return o; },
      putAll: (obj) => { Object.keys(obj).forEach((k) => { if (String(obj[k]).length > 100000) throw new Error('Argument too large'); store.cache[k] = String(obj[k]); }); }
    })
  };
  let locked = false;
  const LockService = {
    getScriptLock: () => ({
      tryLock: () => { if (locked) return false; locked = true; return true; },
      waitLock: () => { locked = true; },
      releaseLock: () => { locked = false; },
      hasLock: () => locked
    })
  };
  const toSigned = (buf) => Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
  const fmtCache = {};
  const Utilities = {
    DigestAlgorithm: { SHA_256: 'sha256' },
    Charset: { UTF_8: 'utf8' },
    getUuid: () => crypto.randomUUID(),
    computeDigest: (alg, s) => toSigned(crypto.createHash('sha256').update(String(s), 'utf8').digest()),
    computeHmacSha256Signature: (v, k) => toSigned(crypto.createHmac('sha256', String(k)).update(String(v), 'utf8').digest()),
    base64Encode: (b) => Buffer.from(b).toString('base64'),
    formatDate(date, tz, pattern) {
      const key = tz;
      const f = fmtCache[key] || (fmtCache[key] = new Intl.DateTimeFormat('en-US', {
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
  const MailApp = {
    sendEmail: (o) => { if (opts.mailFails) throw new Error('mail down'); store.mails.push(o); },
    getRemainingDailyQuota: () => (store.mailQuota != null ? store.mailQuota : 100)
  };
  const UrlFetchApp = {
    fetch: (url, o) => {
      store.fetches.push({ url, o });
      if (opts.fetchHandler) return opts.fetchHandler(url, o);
      throw new Error('No network in tests: ' + url);
    }
  };
  const trig = (fn) => { const t = { getHandlerFunction: () => fn, timeBased: () => t, everyMinutes: () => t, atHour: () => t, everyDays: () => t, inTimezone: () => t, create: () => { store.triggers.push(t); return t; } }; return t; };
  const ScriptApp = {
    getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }),
    getProjectTriggers: () => store.triggers.slice(),
    deleteTrigger(t) { const i = store.triggers.indexOf(t); if (i >= 0) store.triggers.splice(i, 1); },
    newTrigger: (fn) => trig(fn),
    getOAuthToken: () => 'oauth-token'
  };
  const Logger = { log() {} };
  const quietConsole = { log() {}, error() {}, warn() {}, info() {} };

  const ContentService = {
    MimeType: { JSON: 'application/json', TEXT: 'text/plain' },
    createTextOutput: (s) => ({ content: s, mime: 'text/plain', setMimeType(m) { this.mime = m; return this; }, getContent() { return this.content; } })
  };

  return {
    store,
    globals: { SpreadsheetApp, DriveApp, PropertiesService, CacheService, LockService, Utilities, MailApp, UrlFetchApp, ScriptApp, Logger, console: opts.verbose ? console : quietConsole, HtmlService: chain(), ContentService, Session: chain() }
  };
}

module.exports = { createEnv };
