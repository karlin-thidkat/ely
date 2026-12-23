/**
 * התאמות לגרסת Cloudflare – נטען אחרי src/*.gs.
 *   - setup(): יצירת הטבלאות וסודות פנימיים (במקום Setup.gs)
 *   - דוחות: נבנים בזיכרון ומורדים כקובץ Excel אמיתי (במקום Google Sheets + Drive)
 *   - גיבוי: Cloudflare שומר את מסד ה-Durable Object ומאפשר שחזור לכל נקודה ב-30 הימים האחרונים;
 *     בנוסף ניתן להוריד את כל הנתונים כקובץ Excel (admin.backup.export)
 *   - איפוס נתונים (במקום Maintenance.gs)
 */
function setup() {
  Db.ensureTables();
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('ENV')) props.setProperty('ENV', 'dev');
  if (!props.getProperty('CARDCOM_MODE')) props.setProperty('CARDCOM_MODE', props.getProperty('ENV') === 'prod' ? 'production' : 'mock');
  if (!props.getProperty('PASSWORD_PEPPER')) props.setProperty('PASSWORD_PEPPER', Util.token());
  if (!props.getProperty('WEBHOOK_SECRET')) props.setProperty('WEBHOOK_SECRET', Util.token());
  Config.reset();
}

// ---------------- Excel (xlsx) ללא ספריות חיצוניות ----------------
var Xlsx = (function () {
  var CRC_TABLE = (function () {
    var t = [];
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function utf8(s) { return new TextEncoder().encode(s); }
  /** קובץ ZIP ללא דחיסה (STORE) – תקין לחלוטין עבור Excel. */
  function zip(files) {
    var chunks = [], central = [], offset = 0;
    function u16(v) { return [v & 0xFF, (v >>> 8) & 0xFF]; }
    function u32(v) { return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF]; }
    files.forEach(function (f) {
      var name = utf8(f.name), data = utf8(f.data), crc = crc32(data);
      var local = [].concat([0x50, 0x4b, 0x03, 0x04], u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(data.length), u32(data.length), u16(name.length), u16(0));
      chunks.push(new Uint8Array(local), name, data);
      central.push(new Uint8Array([].concat([0x50, 0x4b, 0x01, 0x02], u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc),
        u32(data.length), u32(data.length), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset))), name);
      offset += local.length + name.length + data.length;
    });
    var cdSize = central.reduce(function (t, c) { return t + c.length; }, 0);
    var end = new Uint8Array([].concat([0x50, 0x4b, 0x05, 0x06], u16(0), u16(0), u16(files.length), u16(files.length), u32(cdSize), u32(offset), u16(0)));
    var parts = chunks.concat(central, [end]);
    var total = parts.reduce(function (t, c) { return t + c.length; }, 0);
    var out = new Uint8Array(total), pos = 0;
    parts.forEach(function (c) { out.set(c, pos); pos += c.length; });
    return out;
  }
  function esc(s) {
    return String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function col(i) { var s = ''; i++; while (i > 0) { var m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
  function sheetXml(sh) {
    var rows = sh.data.map(function (row, ri) {
      var cells = (row || []).map(function (v, ci) {
        if (v === '' || v === null || v === undefined) return '';
        var ref = col(ci) + (ri + 1), st = ((ri === 0 && sh.boldHeader) || (sh.boldRows && sh.boldRows.indexOf(ri) >= 0)) ? ' s="1"' : '';
        if (typeof v === 'number' && isFinite(v)) return '<c r="' + ref + '"' + st + '><v>' + v + '</v></c>';
        if (typeof v === 'boolean') return '<c r="' + ref + '"' + st + ' t="b"><v>' + (v ? 1 : 0) + '</v></c>';
        return '<c r="' + ref + '"' + st + ' t="inlineStr"><is><t xml:space="preserve">' + esc(v) + '</t></is></c>';
      }).join('');
      return '<row r="' + (ri + 1) + '">' + cells + '</row>';
    }).join('');
    var pane = sh.frozen ? '<pane ySplit="' + sh.frozen + '" topLeftCell="A' + (sh.frozen + 1) + '" activePane="bottomLeft" state="frozen"/>' : '';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"' + (sh.rtl ? ' rightToLeft="1"' : '') + '>' + pane + '</sheetView></sheetViews>' +
      (sh.widths ? '<cols>' + sh.widths.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('') + '</cols>' : '') +
      '<sheetData>' + rows + '</sheetData></worksheet>';
  }
  /** sheets: [{ name, data: [[...]], boldHeader, boldRows, frozen, rtl, widths }] → Uint8Array */
  function build(sheets) {
    var files = [];
    files.push({ name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets.map(function (s, i) { return '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'; }).join('') +
      '</Types>' });
    files.push({ name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' });
    files.push({ name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' + sheets.map(function (s, i) { return '<sheet name="' + esc(String(s.name).replace(/[\[\]:*?\/\\]/g, ' ').slice(0, 31)) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>'; }).join('') +
      '</sheets></workbook>' });
    files.push({ name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map(function (s, i) { return '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>'; }).join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>' });
    files.push({ name: 'xl/styles.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="2"><font><sz val="11"/><name val="Arial"/></font><font><b/><sz val="11"/><name val="Arial"/></font></fonts>' +
      '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFF3E8D8"/><bgColor indexed="64"/></patternFill></fill></fills>' +
      '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>' +
      '</styleSheet>' });
    sheets.forEach(function (s, i) { files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: sheetXml(s) }); });
    return zip(files);
  }
  function toBase64(bytes) { return Utilities.base64Encode(bytes); }
  return { build: build, toBase64: toBase64, crc32: crc32 };
})();

var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

(function () {
  var buildReport = Reports.build;
  // בבניית רקע (המשימה המתוזמנת) אין קובץ לעדכן – הדוח נבנה טרי בכל הורדה
  Reports.build = function (saleId) {
    Sales.getOrThrow(saleId);
    Db.update('Sales', saleId, { reportDirty: false, reportBuiltAt: Time.now(), reportFileId: '' });
    return { fileId: '', url: '' };
  };
  Reports.download = function (saleId) {
    var sale = Sales.getOrThrow(saleId);
    var info = Util.withLock(function () { return buildReport(saleId); });
    Db.update('Sales', saleId, { reportFileId: '' });
    var book = SpreadsheetApp.openById(info.fileId);
    delete __host.workbooks[info.fileId];
    var sheets = book.getSheets().filter(function (s) { return s.data.length; });
    return {
      filename: 'מכירה-' + sale.name.replace(/[\\/:*?"<>|]/g, '') + '.xlsx',
      mime: XLSX_MIME,
      base64: Xlsx.toBase64(Xlsx.build(sheets))
    };
  };
})();

var Backup = (function () {
  /**
   * גיבוי שמור: עותק Excel של כל הנתונים, בטבלאות נפרדות (_backups) שאיפוס הנתונים לא נוגע בהן.
   * נוצר לבד בתחזוקה הלילית אחרי אירוע במכירה: סגירת ההזמנות, החלוקה, ושבוע אחרי החלוקה. נשמרים backupKeep האחרונים.
   */
  var PART = 900000, DAY = 86400000;   // מגבלת שורה ב-SQLite של Cloudflare: 2MB
  function q(sql) { var a = Array.prototype.slice.call(arguments); return __host.sql.exec.apply(__host.sql, a).toArray(); }
  function tables() {
    q('CREATE TABLE IF NOT EXISTS _backups (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, name TEXT, reason TEXT, keys TEXT, size INTEGER)');
    q('CREATE TABLE IF NOT EXISTS _backup_parts (backup_id INTEGER, n INTEGER, data TEXT, PRIMARY KEY (backup_id, n))');
  }
  function save(reason, keys) {
    tables();
    var f = exportAll(), b = f.base64;
    q('INSERT INTO _backups (ts, name, reason, keys, size) VALUES (?, ?, ?, ?, ?)', Time.now(), f.filename, reason, JSON.stringify(keys || []), Math.round(b.length * 3 / 4));
    var id = Number(q('SELECT MAX(id) AS id FROM _backups')[0].id);
    for (var i = 0, n = 0; i < b.length; i += PART, n++) q('INSERT INTO _backup_parts (backup_id, n, data) VALUES (?, ?, ?)', id, n, b.slice(i, i + PART));
    var keep = Math.min(30, Math.max(1, Number(Settings.get('backupKeep')) || 30));
    q('SELECT id FROM _backups ORDER BY id DESC').slice(keep).forEach(function (r) {
      q('DELETE FROM _backup_parts WHERE backup_id = ?', r.id); q('DELETE FROM _backups WHERE id = ?', r.id);
    });
    return { id: String(id), name: f.filename };
  }
  /** התחזוקה הלילית: גיבוי אחד לכל האירועים שעוד לא גובו (רק מ-14 הימים האחרונים). */
  function run() {
    tables();
    var now = Time.now(), had = {}, keys = [], reasons = [];
    q('SELECT keys FROM _backups').forEach(function (r) { JSON.parse(r.keys || '[]').forEach(function (k) { had[k] = true; }); });
    Db.all('Sales').forEach(function (s) {
      if (s.status === 'DRAFT') return;
      [['closed', s.closedAt || s.closeAt, 'אחרי סגירת ההזמנות'], ['dist', s.distributionAt && s.distributionAt + 6 * 3600000, 'אחרי החלוקה'], ['week', s.distributionAt && s.distributionAt + 7 * DAY, 'שבוע אחרי החלוקה']].forEach(function (e) {
        if (!e[1] || e[1] > now || e[1] < now - 14 * DAY || had[e[0] + ':' + s.id]) return;
        keys.push(e[0] + ':' + s.id); reasons.push(s.name + ' – ' + e[2]);
      });
    });
    return keys.length ? save(reasons.join(' · '), keys) : { id: '', name: '' };
  }
  function list() {
    tables();
    return q('SELECT id, ts, name, reason, size FROM _backups ORDER BY id DESC').map(function (r) { return { id: Number(r.id), tsText: Time.fmt(Number(r.ts)), name: r.name, reason: r.reason, size: Number(r.size) }; });
  }
  function get(id) {
    tables();
    var r = q('SELECT id, name FROM _backups WHERE id = ?', Number(id) || 0)[0];
    Util.assert(r, 'NOT_FOUND', 'הגיבוי לא נמצא');
    return { filename: r.name, mime: XLSX_MIME, base64: q('SELECT data FROM _backup_parts WHERE backup_id = ? ORDER BY n', r.id).map(function (x) { return x.data; }).join('') };
  }
  /** כל הנתונים כקובץ Excel – גיליון לכל טבלה (ללא סיסמאות, אסימוני כרטיס וקודי שחזור). */
  function exportAll() {
    var HIDE = { passwordHash: 1, passwordSalt: 1, token: 1, tokenHash: 1, codeHash: 1, html: 1 };
    var SKIP = { Sessions: 1, PasswordResets: 1, MockCardcom: 1 };
    var sheets = Object.keys(SCHEMA).filter(function (n) { return !SKIP[n]; }).map(function (name) {
      var cols = Db.parsedDefs()[name].map(function (c) { return c.name; }).filter(function (c) { return !HIDE[c]; });
      var data = [cols].concat(Db.all(name).map(function (r) {
        return cols.map(function (c) {
          var v = r[c];
          if (v === null || v === undefined) return '';
          if (typeof v === 'object') return JSON.stringify(v);
          if (/At$|^ts$/.test(c) && typeof v === 'number' && v > 1e11) return Time.fmt(v);
          return v;
        });
      }));
      return { name: name, data: data, boldHeader: true, frozen: 1, rtl: true };
    });
    return { filename: 'גיבוי-נתונים-' + Time.format(Time.now(), 'yyyy-MM-dd_HHmm') + '.xlsx', mime: XLSX_MIME, base64: Xlsx.toBase64(Xlsx.build(sheets)) };
  }
  return { run: run, exportAll: exportAll, save: save, list: list, get: get };
})();

// ---------------- איפוס נתונים (מנהל בלבד, עם הקלדת אישור) ----------------
// באיפוס נתוני מכירות המשתמשים נשארים מחוברים
var RESET_KEEP_SALES_ONLY_ = ['Settings', 'Customers', 'Sessions', 'CartonTypes', 'Products', 'Stations', 'Notices'];
var RESET_KEEP_ALL_ = ['Settings'];
function resetData_(keep) {
  return Util.withLock(function () {
    if (Config.cardcomMode() === 'production') {
      var active = Db.where('Holds', function (h) { return h.status === 'ACTIVE'; });
      if (active.length) throw new AppError('STATE', 'האיפוס נחסם: יש ' + active.length + ' מסגרות אשראי פעילות בסליקה אמיתית.');
    }
    var cleared = [];
    Object.keys(SCHEMA).forEach(function (name) {
      if (keep.indexOf(name) >= 0) return;
      Db.truncate(name);
      cleared.push(name);
    });
    return { cleared: cleared, kept: keep };
  });
}
function resetSalesData() { return resetData_(RESET_KEEP_SALES_ONLY_); }
function resetAllData() { return resetData_(RESET_KEEP_ALL_); }

(function () {
  var R = Api.routes;
  var bootFn = R['app.boot'].fn;
  R['app.boot'].fn = function (ctx, p) {
    var r = bootFn(ctx, p); r.platform = 'cloudflare';
    if (ctx && ctx.actor && ctx.actor.role === 'admin' && typeof MailApp.__relayIds === 'function') r.mailRelays = MailApp.__relayIds();
    return r;
  };
  R['admin.backup.export'] = { role: 'admin', lock: false, fn: function () { return Backup.exportAll(); } };
  R['admin.backup.list'] = { role: 'admin', lock: false, fn: function () { return Backup.list(); } };
  R['admin.backup.get'] = { role: 'admin', lock: false, fn: function (ctx, p) { return Backup.get(p.id); } };
  R['admin.backup.now'] = { role: 'admin', lock: true, fn: function (ctx) {
    var r = Backup.save('ידני', []);
    Audit.log(ctx.actor, 'BACKUP_CREATED', 'Backup', r.id, { name: r.name });
    return { created: r, list: Backup.list() };
  } };
  R['admin.maintenance.reset'] = {
    role: 'admin', lock: true, fn: function (ctx, p) {
      Util.assert(p.confirm === 'מחק הכול', 'VALIDATION', 'יש להקליד "מחק הכול" לאישור');
      var r = p.scope === 'all' ? resetAllData() : resetSalesData();
      Audit.log(ctx.actor, 'DATA_RESET', 'System', p.scope === 'all' ? 'all' : 'sales', { cleared: r.cleared });
      return r;
    }
  };
})();

// במסך "מיילים": "נשלחה" ב-Cloudflare פירושו שההודעה נכנסה לתיבת היוצא. כאן מוצג מצב המסירה בפועל.
(function () {
  var baseList = Email.list;
  Email.list = function (limit) {
    var rows = baseList(limit);
    var out = __host.sql.exec('SELECT to_addr, subject, status, attempts, last_error, created_at, next_at FROM _outbox ORDER BY id DESC LIMIT 1000').toArray();
    var used = {};
    rows.forEach(function (r) {
      if (r.status !== 'SENT') return;
      var q = Db.get('EmailQueue', r.id) || {};
      var best = null;
      for (var i = 0; i < out.length; i++) {
        var o = out[i];
        if (used[i] || o.to_addr !== q.to || o.subject !== q.subject) continue;
        if (Math.abs(Number(o.created_at) - Number(q.sentAt || 0)) > 5 * 60000) continue;
        best = i; break;
      }
      if (best === null) return;
      used[best] = 1;
      var o2 = out[best];
      if (o2.status === 'SENT') { r.statusLabel = 'נמסרה ל-Gmail'; return; }
      if (o2.status === 'FAILED') { r.status = 'FAILED'; r.statusLabel = 'המסירה נכשלה'; r.lastError = o2.last_error || ''; return; }
      r.status = 'PENDING';
      r.statusLabel = 'בדרך' + (o2.attempts ? ' (ניסיון ' + (Number(o2.attempts) + 1) + ')' : '');
      r.lastError = o2.last_error || '';
      r.dueAtText = Time.fmt(Number(o2.next_at));
    });
    return rows;
  };
})();
