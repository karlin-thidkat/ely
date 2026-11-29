'use strict';
/** מתאם SQLite של Node (node:sqlite) בממשק של ctx.storage.sql ב-Cloudflare – לבדיקות ולתצוגה מקומית. */
const { DatabaseSync } = require('node:sqlite');

function createSql(file) {
  const db = new DatabaseSync(file || ':memory:');
  const cache = new Map();
  const sql = {
    exec(q, ...args) {
      let st = cache.get(q);
      if (!st) { st = db.prepare(q); cache.set(q, st); }
      const vals = args.map((a) => (typeof a === 'boolean' ? (a ? 1 : 0) : a));
      if (/^\s*(select|pragma|with)/i.test(q)) { const rows = st.all(...vals); return { toArray: () => rows, one: () => rows[0] }; }
      st.run(...vals);
      return { toArray: () => [], one: () => undefined };
    }
  };
  let depth = 0;
  /** כמו ctx.storage.transactionSync: הכול נשמר יחד, או שהכול מבוטל אם נזרקה שגיאה. */
  function transactionSync(fn) {
    if (depth > 0) return fn();
    db.exec('BEGIN');
    depth++;
    try { const r = fn(); depth--; db.exec('COMMIT'); return r; }
    catch (e) { depth--; db.exec('ROLLBACK'); throw e; }
  }
  return { sql, transactionSync, db };
}
module.exports = { createSql };
