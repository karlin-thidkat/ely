/** שגיאה עסקית שמוצגת למשתמש. */
function AppError(code, message, data) {
  this.name = 'AppError';
  this.code = code;
  this.message = message;
  this.data = data || null;
  this.stack = (new Error(message)).stack;
}
AppError.prototype = Object.create(Error.prototype);
AppError.prototype.constructor = AppError;

var Actor = {
  system: { id: 'system', role: 'system' }
};

var Util = (function () {
  var lockDepth = 0;

  function uuid() { return Utilities.getUuid().replace(/-/g, ''); }
  function id(prefix) { return (prefix || 'id') + '_' + uuid().slice(0, 20); }
  /** אסימון אקראי ארוך (שני UUID v4). */
  function token() { return uuid() + uuid(); }

  function bytesToHex(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) {
      var b = (bytes[i] + 256) % 256;
      s += (b < 16 ? '0' : '') + b.toString(16);
    }
    return s;
  }
  function sha256Hex(s) {
    return bytesToHex(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8));
  }
  function hmacHex(s, key) {
    return bytesToHex(Utilities.computeHmacSha256Signature(String(s), String(key)));
  }
  function safeEqual(a, b) {
    a = String(a); b = String(b);
    if (a.length !== b.length) return false;
    var r = 0;
    for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return r === 0;
  }
  function randomDigits(n) {
    var out = '';
    while (out.length < n) {
      var v = parseInt(uuid().slice(0, 8), 16) % 10000;
      out += ('0000' + v).slice(-4);
    }
    return out.slice(0, n);
  }

  /** עיגול לאגורות. */
  function money(n) {
    n = Number(n) || 0;
    if (!isFinite(n)) return n;
    return Math.round((n + (n >= 0 ? Number.EPSILON : -Number.EPSILON)) * 100) / 100;
  }
  function kg(n) {
    n = Number(n);
    return isFinite(n) ? Math.round(n * 1000) / 1000 : null;
  }
  function assert(cond, code, message, data) {
    if (!cond) throw new AppError(code, message, data);
  }
  /**
   * טלפון בפורמט ישראלי מקומי: +972 / 972 / 00972 בהתחלה → 0 (למשל +972501234567 → 0501234567).
   * רווחים, מקפים וסוגריים מוסרים. מספר שאינו ישראלי (קידומת אחרת) נשאר כמו שהוא, בלי רווחים.
   */
  function phoneLocal(v) {
    var s = String(v == null ? '' : v).trim();
    if (!s) return '';
    var d = s.replace(/[\s\-().]/g, '');
    var m = /^(?:\+|00)?9720?(\d{8,9})$/.exec(d);
    if (m) return '0' + m[1];
    return d;
  }
  function normEmail(e) { return String(e || '').trim().toLowerCase(); }
  function isEmail(e) { return /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(String(e || '')); }
  function str(v, max) {
    v = (v === null || v === undefined) ? '' : String(v).trim();
    return max ? v.slice(0, max) : v;
  }
  function num(v) {
    if (v === '' || v === null || v === undefined) return null;
    var n = Number(v);
    return isNaN(n) ? null : n;
  }
  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtMoney(n) {
    var v = money(n).toFixed(2);
    var parts = v.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return '₪' + parts.join('.');
  }
  function sum(arr, fn) {
    var t = 0;
    (arr || []).forEach(function (x) { t += Number(fn ? fn(x) : x) || 0; });
    return money(t);
  }

  /**
   * מריץ פעולה תחת נעילת סקריפט (LockService) – מונע ששתי בקשות במקביל
   * יאשרו את אותו קרטון או יחייבו פעמיים. הנעילה רה-אנטרנטית בתוך אותה ריצה.
   */
  function withLock(fn, timeoutMs) {
    if (lockDepth > 0) return fn();
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(timeoutMs || 30000)) {
      throw new AppError('BUSY', 'המערכת עמוסה כרגע. נסו שוב בעוד מספר שניות.');
    }
    lockDepth++;
    try {
      Db.reset();
      return fn();
    } finally {
      try { Db.flushCache(); } catch (e) { /* ignore */ }
      lockDepth--;
      try { SpreadsheetApp.flush(); } catch (e) { /* ignore */ }
      lock.releaseLock();
    }
  }
  function inLock() { return lockDepth > 0; }
  /**
   * אות פנימי של גרסת Cloudflare ("נדרשת קריאה חיצונית – הבקשה תרוץ שוב עם התשובה").
   * אסור לבלוע אותו ב-catch כללי. ב-Apps Script הוא לא קורה לעולם.
   */
  function rethrowControl(e) { if (e && e.name === 'NeedFetch') throw e; }

  function sameItems(a, b) {
    var m = {};
    (a || []).forEach(function (i) { m[i.saleProductId] = (m[i.saleProductId] || 0) + Number(i.qty); });
    (b || []).forEach(function (i) { m[i.saleProductId] = (m[i.saleProductId] || 0) - Number(i.qty); });
    return Object.keys(m).every(function (k) { return m[k] === 0; });
  }

  return {
    uuid: uuid, id: id, token: token, sha256Hex: sha256Hex, hmacHex: hmacHex, safeEqual: safeEqual,
    randomDigits: randomDigits, money: money, kg: kg, assert: assert, normEmail: normEmail, isEmail: isEmail, phoneLocal: phoneLocal,
    str: str, num: num, escapeHtml: escapeHtml, fmtMoney: fmtMoney, sum: sum,
    withLock: withLock, inLock: inLock, rethrowControl: rethrowControl, sameItems: sameItems
  };
})();
