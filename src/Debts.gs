/**
 * מסך «חובות פתוחים» (מנהל): כל ההזמנות שנשארה בהן יתרה לתשלום – מכל המכירות – וחוב בחשבון שעוד לא נוסף להזמנה.
 * - list: לא משנה דבר.
 * - remind: מייל תזכורת אחד לכל לקוח, עם כל ההזמנות שנבחרו לו וכפתור תשלום לכל אחת. פעם ביום לכל לקוח (מזהה לפי יום).
 */
var Debts = (function () {
  var STAGES = { BEFORE: 'לפני שקילה – תשלום מראש', AFTER: 'אחרי שקילה', CHECK: 'בבדיקת התשלום מראש' };

  function openOrders() {
    return Db.where('Orders', function (o) {
      return o.status === 'CONFIRMED' && (o.paymentStatus === 'AWAITING_PAYMENT' || o.paymentStatus === 'PAYMENT_CHECK' || o.paymentStatus === 'CARD_DECLINED');
    }).filter(function (o) { return Payments.dueOf(o) > 0; });
  }
  function stageOf(o) {
    if (o.paymentStatus === 'PAYMENT_CHECK') return 'CHECK';
    return o.finalAmount == null ? 'BEFORE' : 'AFTER';
  }

  function list() {
    Util.assert(Payments.linkMode(), 'STATE', 'מסך החובות פועל רק בתשלום בקישור (נדרים פלוס)');
    var sales = {}, custs = {}, now = Time.now();
    var sale = function (id) { return sales[id] || (sales[id] = Sales.get(id) || {}); };
    var cust = function (id) { return id in custs ? custs[id] : (custs[id] = Db.get('Customers', id)); };
    var rows = openOrders().map(function (o) {
      var c = cust(o.customerId), s = sale(o.saleId), st = stageOf(o);
      var since = o.weightsFinishedAt || o.confirmedAt || 0;
      return {
        orderId: o.id, orderRef: Payments.orderRef(o), customerId: o.customerId,
        customerName: c ? Auth.displayName(c) : Auth.orderCustomerName(o), phone: c ? Util.phoneLocal(c.phone) : '', email: c ? c.email : '',
        saleId: o.saleId, saleName: s.name || '', stage: st, stageLabel: STAGES[st], due: Payments.dueOf(o),
        finalAmount: o.finalAmount, paid: Payments.chargedTotal(o.id),
        since: since, sinceText: since ? Time.fmtDate(since) : '', days: since ? Math.floor((now - since) / 86400000) : null,
        remindedAt: o.debtRemindedAt || 0, remindedAtText: o.debtRemindedAt ? Time.fmt(o.debtRemindedAt) : '',
        payUrl: Payments.liveUrl(o), canRemind: st !== 'CHECK' && !!(c && c.email)
      };
    }).sort(function (a, b) { return b.due - a.due; });
    // חוב בחשבון (יתרה שלילית) – למשל אחרי ביטול הזמנה שהחוב נוסף אליה; ייכנס לתשלום בהזמנה הבאה
    var bal = {};
    Db.all('Credits').forEach(function (r) { bal[r.customerId] = Util.money((bal[r.customerId] || 0) + (Number(r.amount) || 0)); });
    var balances = Object.keys(bal).filter(function (k) { return bal[k] < 0; }).map(function (k) {
      var c = cust(k);
      return { customerId: k, customerName: c ? Auth.displayName(c) : '', phone: c ? Util.phoneLocal(c.phone) : '', email: c ? c.email : '', amount: -bal[k] };
    }).sort(function (a, b) { return b.amount - a.amount; });
    var salesList = {};
    rows.forEach(function (r) { salesList[r.saleId] = r.saleName; });
    // מועד הייבוא האחרון של קובץ התשלומים מנדרים – כדי לא לשלוח תזכורת למי ששילם וטרם נקלט
    var lastImport = 0;
    Db.where('AuditLog', function (a) { return a.action === 'PAYMENTS_IMPORT'; }).forEach(function (a) { if (a.ts > lastImport) lastImport = a.ts; });
    return {
      lastImportAt: lastImport, lastImportText: lastImport ? Time.fmt(lastImport) : '',
      lastImportDays: lastImport ? Math.floor((now - lastImport) / 86400000) : null,
      rows: rows, balances: balances,
      sales: Object.keys(salesList).map(function (k) { return { id: k, name: salesList[k] }; }),
      totals: {
        orders: rows.length, customers: Object.keys(rows.reduce(function (m, r) { m[r.customerId] = 1; return m; }, {})).length,
        due: Util.money(Util.sum(rows, function (r) { return r.due; })),
        balances: Util.money(Util.sum(balances, function (b) { return b.amount; }))
      }
    };
  }

  /** תזכורת לנבחרים. מחזיר כמה מיילים נכנסו לתור ואילו הזמנות דולגו (ולמה). */
  function remind(actor, p) {
    Util.assert(Payments.linkMode(), 'STATE', 'מסך החובות פועל רק בתשלום בקישור (נדרים פלוס)');
    Util.assert(Settings.emailEnabled('DEBT_REMINDER'), 'STATE', 'המייל «' + EMAIL_TYPES.DEBT_REMINDER + '» כבוי בהגדרות ← מיילים');
    var ids = (Array.isArray(p.orderIds) ? p.orderIds : []).map(function (x) { return Util.str(x, 64); });
    Util.assert(ids.length > 0 && ids.length <= 500, 'VALIDATION', 'לא נבחרו הזמנות');
    var by = {}, skipped = [], now = Time.now(), day = Time.dayKey(now);
    ids.forEach(function (id) {
      var o = Db.get('Orders', id);
      var due = o ? Payments.dueOf(o) : 0;
      if (!o || o.status !== 'CONFIRMED' || !(due > 0) || (o.paymentStatus !== 'AWAITING_PAYMENT' && o.paymentStatus !== 'CARD_DECLINED')) { skipped.push({ orderId: id, reason: 'אין יתרה לתשלום (או בבדיקת תשלום)' }); return; }
      (by[o.customerId] = by[o.customerId] || []).push(o);
    });
    var sent = 0;
    Object.keys(by).forEach(function (cid) {
      var c = Db.get('Customers', cid);
      if (!c || !Util.isEmail(c.email)) { by[cid].forEach(function (o) { skipped.push({ orderId: o.id, reason: 'ללקוח אין כתובת מייל' }); }); return; }
      var items = by[cid].map(function (o) {
        var s = Sales.get(o.saleId) || {};
        var w = Payments.awaitingApproval(o);
        return { saleName: s.name || '', orderRef: Payments.orderRef(o), due: w ? w.due : Payments.dueOf(o), payUrl: Payments.liveUrl(o), beforeWeighing: o.finalAmount == null, weighed: !!w };
      }).filter(function (x) { return x.due > 0; });
      if (!items.length) { by[cid].forEach(function (o) { skipped.push({ orderId: o.id, reason: 'לפי המשקל בפועל אין יתרה לתשלום' }); }); return; }
      var row = Email.enqueue('DEBT_REMINDER', c.email, Templates.debtReminder(c, items, Payments.creditBalance(cid)), { dedupeKey: 'debtrem:' + cid + ':' + day });
      if (!row) { by[cid].forEach(function (o) { skipped.push({ orderId: o.id, reason: 'המייל לא נשלח' }); }); return; }
      sent++;
      Db.updateMany('Orders', by[cid].map(function (o) { return { id: o.id, patch: { debtRemindedAt: now } }; }));
      by[cid].forEach(function (o) { Audit.log(actor, 'DEBT_REMINDER_SENT', 'Order', o.id, { due: Payments.dueOf(o), saleId: o.saleId }, null, o.saleId); });
    });
    return { emails: sent, skipped: skipped, list: list() };
  }

  return { list: list, remind: remind };
})();
