/**
 * «מודעות»: טקסט שהמנהל כותב ומעוצב בממשק על הבלאנק (assets/notice-blank.jpg).
 * בשרת נשמר רק הטקסט והבחירות; העיצוב, ה-PDF והתמונה נוצרים בדפדפן.
 */
var Notices = (function () {
  var MAX = 300;
  var SIZES = { normal: 18, large: 22, xlarge: 28 }; // שמות ישנים → גודל בנקודות, כמו ב-Word
  function size(v) { var n = SIZES[v] || Math.round(Number(v)) || 18; return Math.min(48, Math.max(10, n)); }
  function plain(s) { return s.replace(/^\{[rclj]\}/, '').replace(/\{\d{2,3}:([^{}]*)\}/g, '$1').replace(/\{@[^|{}]*\|([^{}]*)\}/g, '$1').replace(/\*\*|__/g, ''); }

  function clean(b) {
    b = b || {};
    // הטקסט לא נחתך בשקט: ארוך מדי = שגיאה
    var text = String(b.text == null ? '' : b.text).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
    Util.assert(text.length <= 12000, 'VALIDATION', 'הטקסט ארוך מדי');
    return {
      date: Util.str(b.date, 80), title: Util.str(b.title, 1000), text: text, sign: String(b.sign == null ? '' : b.sign).replace(/\r\n?/g, '\n').slice(0, 2000),
      bh: b.bh !== false, shabbat: b.shabbat !== false, size: size(b.size), align: b.align === 'justify' ? 'justify' : 'center'
    };
  }
  function view(n) { return { id: n.id, name: n.name, kind: n.kind === 'REMIND' ? 'REMIND' : '', body: clean(n.body), updatedAt: n.updatedAt, updatedAtText: Time.fmt(n.updatedAt) }; }

  function list() {
    return Db.all('Notices').sort(function (a, b) { return b.updatedAt - a.updatedAt; }).map(view);
  }
  function save(actor, p) {
    var id = Util.str(p.id, 64), body = clean(p.body), name = Util.str(p.name, 80) || Util.str(plain(body.title), 80);
    Util.assert(name, 'VALIDATION', 'צריך לתת למודעה שם או כותרת');
    Util.assert(body.title || body.text.trim(), 'VALIDATION', 'המודעה ריקה');
    var row = { name: name, body: body, updatedAt: Time.now(), updatedBy: actor.id }, out;
    if (id) { Db.getOrThrow('Notices', id); out = Db.update('Notices', id, row); }
    else {
      Util.assert(Db.all('Notices').length < MAX, 'VALIDATION', 'יש כבר ' + MAX + ' מודעות שמורות. צריך למחוק ישנות.');
      row.createdAt = row.updatedAt; row.kind = p.kind === 'REMIND' ? 'REMIND' : '';
      out = Db.insert('Notices', row);
    }
    Audit.log(actor, id ? 'NOTICE_UPDATED' : 'NOTICE_CREATED', 'Notice', out.id, { name: name });
    return view(Db.get('Notices', out.id));
  }
  function remove(actor, p) {
    var n = Db.getOrThrow('Notices', Util.str(p.id, 64));
    Db.removeWhere('Notices', function (x) { return x.id === n.id; });
    Audit.log(actor, 'NOTICE_DELETED', 'Notice', n.id, { name: n.name });
    return { removed: n.id };
  }
  return { list: list, save: save, remove: remove };
})();
