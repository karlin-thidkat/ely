/**
 * שכבת הנתונים מעל Google Sheets.
 * - קריאה מרוכזת של גיליון שלם פעם אחת לכל ריצה (מטמון בזיכרון).
 * - כתיבה בשורה/בלוק אחד (setValues) – ללא appendRow בלולאות.
 * - הגנה מפני הזרקת נוסחאות (ערך שמתחיל ב-"=").
 * כל הקוד העסקי ניגש לנתונים רק דרך Db – כך ניתן להחליף בעתיד את Sheets.
 */
var Db = (function () {
  var ss = null;
  var tables = {};
  var defs = null;

  function parsedDefs() {
    if (!defs) {
      defs = {};
      Object.keys(SCHEMA).forEach(function (name) {
        defs[name] = SCHEMA[name].map(function (c) {
          var p = c.split(':');
          return { name: p[0], type: p[1] || 's' };
        });
      });
    }
    return defs;
  }
  function spreadsheet() {
    if (!ss) ss = SpreadsheetApp.openById(Config.require('DB_SPREADSHEET_ID'));
    return ss;
  }

  function decode(type, v) {
    if (v === '' || v === null || v === undefined) return type === 'b' ? false : null;
    switch (type) {
      case 'n': var n = Number(v); return isNaN(n) ? null : n;
      case 'b': return v === true || v === 'TRUE' || v === 'true' || v === 1 || v === '1';
      case 'j':
        if (typeof v !== 'string') return v;
        try { return JSON.parse(v); } catch (e) { return null; }
      default:
        var s = String(v);
        return s.indexOf("'=") === 0 ? s.slice(1) : s;
    }
  }
  function encode(type, v) {
    if (v === null || v === undefined) return '';
    switch (type) {
      case 'n': if (v === '') return ''; var n = Number(v); return isNaN(n) ? '' : n;
      case 'b': return v ? true : false;
      case 'j': return JSON.stringify(v);
      default:
        var s = String(v);
        return s.charAt(0) === '=' ? "'" + s : s;   // מניעת הזרקת נוסחאות
    }
  }

  function load(name) {
    if (tables[name]) return tables[name];
    var def = parsedDefs()[name];
    if (!def) throw new Error('Unknown table ' + name);
    var sh = spreadsheet().getSheetByName(name);
    if (!sh) throw new AppError('DB', 'גיליון חסר: ' + name + ' – יש להריץ setup()');
    var lastRow = sh.getLastRow();
    var lastCol = sh.getLastColumn();
    var headers = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
    var colIdx = {};
    headers.forEach(function (h, i) { colIdx[h] = i; });
    // עמודות חדשות במבנה הנתונים נוספות אוטומטית בסוף הגיליון (ללא השבתה אחרי עדכון גרסה)
    var missing = def.filter(function (c) { return colIdx[c.name] === undefined; }).map(function (c) { return c.name; });
    if (missing.length) {
      if (sh.getMaxColumns() < lastCol + missing.length) sh.insertColumnsAfter(Math.max(sh.getMaxColumns(), 1), lastCol + missing.length - sh.getMaxColumns());
      sh.getRange(1, lastCol + 1, 1, missing.length).setValues([missing]);
      sh.getRange(1, lastCol + 1, sh.getMaxRows(), missing.length).setNumberFormat('@');
      missing.forEach(function (m) { colIdx[m] = headers.length; headers.push(m); });
      lastCol = headers.length;
    }
    var values = lastRow > 1 ? sh.getRange(2, 1, lastRow - 1, lastCol).getValues() : [];
    var key = def[0].name;
    var t = { name: name, sh: sh, def: def, key: key, headers: headers, colIdx: colIdx, rows: [], byId: {}, nextRow: Math.max(lastRow, 1) + 1 };
    values.forEach(function (v, i) {
      var o = {};
      def.forEach(function (c) { o[c.name] = decode(c.type, v[colIdx[c.name]]); });
      setRowNum(o, i + 2);
      if (o[key] === null || o[key] === '') return;   // שורה ריקה
      t.rows.push(o);
      t.byId[o[key]] = o;
    });
    tables[name] = t;
    return t;
  }
  function setRowNum(o, r) {
    Object.defineProperty(o, '_r', { value: r, writable: true, enumerable: false, configurable: true });
  }
  function toRow(t, o) {
    var row = new Array(t.headers.length);
    for (var i = 0; i < row.length; i++) row[i] = '';
    t.def.forEach(function (c) { row[t.colIdx[c.name]] = encode(c.type, o[c.name]); });
    return row;
  }
  function normalize(t, o) {
    var r = {};
    t.def.forEach(function (c) { r[c.name] = decode(c.type, encode(c.type, o[c.name])); });
    return r;
  }
  function clone(o) {
    if (!o) return null;
    var c = {};
    Object.keys(o).forEach(function (k) {
      var v = o[k];
      c[k] = (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
    });
    return c;
  }
  function has(t, col) { return t.colIdx[col] !== undefined; }
  function ensureCapacity(t, lastNeededRow) {
    var max = t.sh.getMaxRows();
    if (lastNeededRow > max) {
      var add = lastNeededRow - max + 500;
      t.sh.insertRowsAfter(max, add);
      t.sh.getRange(max + 1, 1, add, t.headers.length).setNumberFormat('@');
    }
  }

  function all(name) { return load(name).rows.map(clone); }
  function where(name, pred) { return load(name).rows.filter(function (r) { return pred(r); }).map(clone); }
  function first(name, pred) {
    var rows = load(name).rows;
    for (var i = 0; i < rows.length; i++) if (pred(rows[i])) return clone(rows[i]);
    return null;
  }
  function get(name, id) {
    if (id === null || id === undefined || id === '') return null;
    return clone(load(name).byId[id] || null);
  }
  function getOrThrow(name, id, msg) {
    var r = get(name, id);
    if (!r) throw new AppError('NOT_FOUND', msg || 'הרשומה לא נמצאה');
    return r;
  }

  function insertMany(name, objs) {
    if (!objs || !objs.length) return [];
    var t = load(name);
    var now = Time.now();
    var out = objs.map(function (o) {
      var r = Object.assign({}, o);
      if (!r[t.key]) r[t.key] = Util.id(ID_PREFIX[name] || name.slice(0, 3).toLowerCase());
      if (t.byId[r[t.key]]) throw new AppError('DB', 'מפתח כפול ' + name + ':' + r[t.key]);
      if (has(t, 'createdAt') && (r.createdAt === null || r.createdAt === undefined)) r.createdAt = now;
      if (has(t, 'updatedAt') && (r.updatedAt === null || r.updatedAt === undefined)) r.updatedAt = now;
      return normalize(t, r);
    });
    ensureCapacity(t, t.nextRow + out.length - 1);
    t.sh.getRange(t.nextRow, 1, out.length, t.headers.length).setValues(out.map(function (r) { return toRow(t, r); }));
    out.forEach(function (r, i) {
      setRowNum(r, t.nextRow + i);
      t.rows.push(r);
      t.byId[r[t.key]] = r;
    });
    t.nextRow += out.length;
    return out.map(clone);
  }
  function insert(name, obj) { return insertMany(name, [obj])[0]; }

  function applyPatch(t, r, patch) {
    Object.keys(patch).forEach(function (k) {
      if (k === t.key || k === '_r') return;
      if (!has(t, k)) throw new Error('Unknown column ' + t.name + '.' + k);
      r[k] = patch[k];
    });
    if (has(t, 'updatedAt') && patch.updatedAt === undefined) r.updatedAt = Time.now();
    var n = normalize(t, r);
    Object.keys(n).forEach(function (k) { r[k] = n[k]; });
  }
  function update(name, id, patch) {
    var t = load(name);
    var r = t.byId[id];
    if (!r) throw new AppError('NOT_FOUND', 'הרשומה לא נמצאה (' + name + ')');
    applyPatch(t, r, patch || {});
    t.sh.getRange(r._r, 1, 1, t.headers.length).setValues([toRow(t, r)]);
    return clone(r);
  }
  /** עדכון מרוכז: list = [{id, patch}] */
  function updateMany(name, list) {
    if (!list || !list.length) return [];
    var t = load(name);
    var touched = list.map(function (u) {
      var r = t.byId[u.id];
      if (!r) throw new AppError('NOT_FOUND', 'הרשומה לא נמצאה (' + name + ')');
      applyPatch(t, r, u.patch || {});
      return r;
    });
    if (touched.length > 15 && t.rows.length) {
      // כתיבה של כל הטבלה בקריאה אחת
      var maxR = 1;
      t.rows.forEach(function (r) { if (r._r > maxR) maxR = r._r; });
      var block = t.sh.getRange(2, 1, maxR - 1, t.headers.length).getValues();
      t.rows.forEach(function (r) { block[r._r - 2] = toRow(t, r); });
      t.sh.getRange(2, 1, maxR - 1, t.headers.length).setValues(block);
    } else {
      touched.forEach(function (r) { t.sh.getRange(r._r, 1, 1, t.headers.length).setValues([toRow(t, r)]); });
    }
    return touched.map(clone);
  }
  /** מחיקת שורות (שכתוב הטבלה). לשימוש בטבלאות קטנות/תחזוקה בלבד. */
  function removeWhere(name, pred) {
    var t = load(name);
    var keep = t.rows.filter(function (r) { return !pred(r); });
    var removed = t.rows.length - keep.length;
    if (!removed) return 0;
    var oldLast = t.nextRow - 1;
    if (oldLast >= 2) t.sh.getRange(2, 1, oldLast - 1, t.headers.length).clearContent();
    if (keep.length) t.sh.getRange(2, 1, keep.length, t.headers.length).setValues(keep.map(function (r) { return toRow(t, r); }));
    delete tables[name];
    return removed;
  }
  function upsert(name, obj) {
    var t = load(name);
    var k = obj[t.key];
    if (k && t.byId[k]) {
      var patch = Object.assign({}, obj); delete patch[t.key];
      return update(name, k, patch);
    }
    return insert(name, obj);
  }
  function reset() { tables = {}; }
  function resetAll() { tables = {}; ss = null; defs = null; }

  return {
    all: all, where: where, first: first, get: get, getOrThrow: getOrThrow,
    insert: insert, insertMany: insertMany, update: update, updateMany: updateMany,
    removeWhere: removeWhere, upsert: upsert, reset: reset, resetAll: resetAll,
    spreadsheet: spreadsheet, parsedDefs: parsedDefs
  };
})();
