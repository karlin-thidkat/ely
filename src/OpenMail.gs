/**
 * מייל פתיחת המכירה עם מודעה מלשונית «מודעות».
 * המודעה מצוירת בדפדפן של המנהל (שם הגופן מותקן) ונשמרת כאן כתמונה; המייל מפנה אליה בכתובת /notice/<id>.jpg
 * (cf/src/worker.js). Sales.openMail = { noticeId, name, noticeAt, images: [id] }. אפשר לשנות רק לפני שהמכירה נפתחת.
 */
var OpenMail = (function () {
  var MAX_PAGES = 3, MAX_LEN = 700000;
  function editable(saleId) {
    var s = Sales.getOrThrow(Util.str(saleId, 64));
    Util.assert(['draft', 'upcoming'].indexOf(Sales.phase(s)) >= 0, 'STATE', 'המכירה כבר נפתחה, ומייל הפתיחה כבר יצא');
    return s;
  }
  function url(id) { return Config.frontendUrl().split('?')[0].replace(/\/?$/, '/') + 'notice/' + id + '.jpg'; }
  function urls(sale) { return ((sale.openMail || {}).images || []).map(url); }

  /** המייל כפי שייראה אצל לקוח. pages – כמה עמודי מודעה; התמונות מוצגות בדפדפן במקום notice:1, notice:2… */
  function preview(actor, p) {
    var s = editable(p.saleId), n = Math.min(MAX_PAGES, Math.max(0, Math.floor(Number(p.pages)) || 0)), imgs = [];
    for (var i = 1; i <= n; i++) imgs.push('notice:' + i);
    var t = Templates.saleOpened({ name: 'ישראל ישראלי' }, s, 0, [], null, '', imgs);
    return { subject: t.subject, html: t.html, on: Settings.emailEnabled('SALE_OPENED'), openMail: s.openMail || null };
  }
  function upload(p) {
    var s = editable(p.saleId), data = String(p.data || '');
    Util.assert(data.length <= MAX_LEN, 'VALIDATION', 'התמונה של המודעה גדולה מדי');
    Util.assert(/^\/9j\/[A-Za-z0-9+\/]+=*$/.test(data), 'VALIDATION', 'התמונה של המודעה לא תקינה');
    return { id: Db.insert('NoticeImages', { saleId: s.id, data: data }).id };
  }
  function save(actor, p) {
    var s = editable(p.saleId), ids = [].concat(p.images || []).slice(0, MAX_PAGES + 1).map(String), val = null;
    if (p.noticeId) {
      var n = Db.getOrThrow('Notices', Util.str(p.noticeId, 64));
      Util.assert(ids.length >= 1 && ids.length <= MAX_PAGES, 'VALIDATION', 'אפשר לצרף מודעה של עד ' + MAX_PAGES + ' עמודים');
      ids.forEach(function (id) { Util.assert(Db.getOrThrow('NoticeImages', id).saleId === s.id, 'VALIDATION', 'התמונה לא שייכת למכירה'); });
      val = { noticeId: n.id, name: n.name, noticeAt: n.updatedAt, images: ids };
    } else ids = [];
    Db.update('Sales', s.id, { openMail: val });
    Db.removeWhere('NoticeImages', function (x) { return x.saleId === s.id && ids.indexOf(x.id) < 0; });
    Audit.log(actor, 'OPEN_MAIL_NOTICE', 'Sale', s.id, { notice: val ? val.name : '' }, null, s.id);
    return { openMail: val };
  }
  /** שליחת המייל כפי שהוא שמור – רק למנהל עצמו. */
  function test(user, p) {
    var s = editable(p.saleId);
    Util.assert(Util.isEmail(user.email), 'VALIDATION', 'אין כתובת מייל בחשבון שלך');
    Util.assert(!Time.isQuiet(Time.now()), 'STATE', 'לא נשלחים מיילים בשבת');
    var t = Templates.saleOpened(user, s, 0, [], null, '', urls(s));
    t.subject = 'דוגמה: ' + t.subject;
    Util.assert(Email.enqueue('SALE_OPENED', user.email, t, { sendNow: true }), 'STATE', 'המייל «' + EMAIL_TYPES.SALE_OPENED + '» כבוי בהגדרות');
    return { to: user.email };
  }
  return { preview: preview, upload: upload, save: save, test: test, urls: urls };
})();
