/**
 * שכבת הנתונים בגרסת Cloudflare – אותו ממשק בדיוק כמו src/Db.gs, מעל SQLite של ה-Durable Object.
 * - כל טבלה: (id TEXT PRIMARY KEY, data TEXT) – השורה נשמרת כ-JSON, ולכן הוספת עמודה לא דורשת הסבה.
 * - הטבלאות נטענות לזיכרון בפעם הראשונה ונשארות בו בין בקשות (ה-Durable Object הוא הכותב היחיד,
 *   כך שהזיכרון תמיד תואם למסד). כתיבה מעדכנת את הזיכרון ואת SQLite יחד.
 * - אם בקשה בוטלה (Rollback) – הטבלאות שנגעה בהן נטענות מחדש מהמסד.
 */
var Db = (function () {
  var defs = null;
  var mem = {};
  var touched = {};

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
  function sql() { return __host.sql.exec.apply(__host.sql, arguments); }
  function tn(name) { return '"t_' + name + '"'; }
  function ensureTables() {
    Object.keys(parsedDefs()).forEach(function (n) {
      sql('CREATE TABLE IF NOT EXISTS ' + tn(n) + ' (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
    });
  }

  /** אותה המרה כמו כתיבה וקריאה מהגיליון ב-Db.gs (encode→decode). */
  function conv(type, v) {
    if (v === null || v === undefined || v === '') return type === 'b' ? false : null;
    switch (type) {
      case 'n': var n = Number(v); return isNaN(n) ? null : n;
      case 'b': return v ? true : false;
      case 'j': return JSON.parse(JSON.stringify(v));
      default: return String(v);
    }
  }
  function normalize(t, o) {
    var r = {};
    t.def.forEach(function (c) { r[c.name] = conv(c.type, o[c.name]); });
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
  function meta(name) {
    var def = parsedDefs()[name];
    if (!def) throw new Error('Unknown table ' + name);
    return { name: name, def: def, key: def[0].name };
  }

  function load(name) {
    if (mem[name]) return mem[name];
    var t = meta(name);
    t.rows = []; t.byId = {};
    sql('SELECT data FROM ' + tn(name) + ' ORDER BY rowid').toArray().forEach(function (r) {
      var o = normalize(t, JSON.parse(r.data));
      t.rows.push(o);
      t.byId[o[t.key]] = o;
    });
    mem[name] = t;
    return t;
  }
  function touch(name) { touched[name] = 1; }
  function has(t, col) { return t.def.some(function (c) { return c.name === col; }); }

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
    var t = meta(name);
    var loaded = mem[name] || null;
    var now = Time.now();
    var out = objs.map(function (o) {
      var r = Object.assign({}, o);
      if (!r[t.key]) r[t.key] = Util.id(ID_PREFIX[name] || name.slice(0, 3).toLowerCase());
      if (loaded && loaded.byId[r[t.key]]) throw new AppError('DB', 'מפתח כפול ' + name + ':' + r[t.key]);
      if (has(t, 'createdAt') && (r.createdAt === null || r.createdAt === undefined)) r.createdAt = now;
      if (has(t, 'updatedAt') && (r.updatedAt === null || r.updatedAt === undefined)) r.updatedAt = now;
      return normalize(t, r);
    });
    touch(name);
    out.forEach(function (r) {
      try {
        sql('INSERT INTO ' + tn(name) + ' (id, data) VALUES (?, ?)', String(r[t.key]), JSON.stringify(r));
      } catch (e) {
        if (/UNIQUE|constraint/i.test(String(e && e.message))) throw new AppError('DB', 'מפתח כפול ' + name + ':' + r[t.key]);
        throw e;
      }
      if (loaded) { loaded.rows.push(r); loaded.byId[r[t.key]] = r; }
    });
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
  function write(t, r) { sql('UPDATE ' + tn(t.name) + ' SET data = ? WHERE id = ?', JSON.stringify(r), String(r[t.key])); }
  function update(name, id, patch) {
    var t = load(name);
    var r = t.byId[id];
    if (!r) throw new AppError('NOT_FOUND', 'הרשומה לא נמצאה (' + name + ')');
    touch(name);
    applyPatch(t, r, patch || {});
    write(t, r);
    return clone(r);
  }
  function updateMany(name, list) {
    if (!list || !list.length) return [];
    var t = load(name);
    list.forEach(function (u) { if (!t.byId[u.id]) throw new AppError('NOT_FOUND', 'הרשומה לא נמצאה (' + name + ')'); });
    touch(name);
    return list.map(function (u) {
      var r = t.byId[u.id];
      applyPatch(t, r, u.patch || {});
      write(t, r);
      return clone(r);
    });
  }
  function removeWhere(name, pred) {
    var t = load(name);
    var gone = t.rows.filter(function (r) { return pred(r); });
    if (!gone.length) return 0;
    touch(name);
    gone.forEach(function (r) { sql('DELETE FROM ' + tn(name) + ' WHERE id = ?', String(r[t.key])); delete t.byId[r[t.key]]; });
    t.rows = t.rows.filter(function (r) { return t.byId[r[t.key]] === r; });
    return gone.length;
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
  /** מחיקת כל השורות בטבלה (לאיפוס נתונים). */
  function truncate(name) {
    meta(name);
    touch(name);
    sql('DELETE FROM ' + tn(name));
    delete mem[name];
  }

  function reset() { /* הזיכרון תמיד מעודכן – אין צורך לרוקן בין בקשות */ }
  function resetAll() { mem = {}; }
  function reload(name) { delete mem[name]; return load(name); }

  // ---- ניהול ניסיון בקשה ----
  function beginAttempt() { touched = {}; }
  function rollbackAttempt() { Object.keys(touched).forEach(function (n) { delete mem[n]; }); touched = {}; }

  return {
    all: all, where: where, first: first, get: get, getOrThrow: getOrThrow,
    insert: insert, insertMany: insertMany, update: update, updateMany: updateMany,
    removeWhere: removeWhere, upsert: upsert, reset: reset, resetAll: resetAll, truncate: truncate,
    spreadsheet: function () { throw new AppError('DB', 'אין גיליון בגרסת Cloudflare'); },
    parsedDefs: parsedDefs, flushCache: function () {}, reload: reload, isCached: function () { return false; },
    ensureTables: ensureTables, beginAttempt: beginAttempt, rollbackAttempt: rollbackAttempt
  };
})();
