/**
 * השוואת קובץ העסקאות של נדרים פלוס מול כל התשלומים באתר, מכל המכירות יחד. קריאה בלבד – לא משנה דבר.
 *
 * כל שורה בקובץ מותאמת לתשלום אחד באתר לכל היותר:
 *   1. אותה הזמנה / עסקת קופה ואותו מספר אישור (כמה שורות כאלה – למשל תשלומים – מסוכמות);
 *   2. אותו מספר אישור ואותו סכום, בהזמנה אחרת (WRONG_ORDER) או כשבקובץ אין מפתח הזמנה;
 *   3. אותה הזמנה ואותו סכום (סימון ידני בלי מספר אישור);
 *   4. נשארו בהזמנה בדיוק שורה אחת וסימון ידני אחד בלי מספר אישור – הפרש בסכום (DIFF).
 * מה שלא הותאם: באתר – MISSING (או PERIOD, אם נרשם מחוץ לתאריכי הקובץ); בקובץ – NOT_RECORDED / NO_ORDER.
 */
var Reconcile = (function () {
  var MAX_ROWS = 10000;
  function same(a, b) { return Math.abs(a - b) < 0.005; }
  function day(v) { v = String(v || ''); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''; }

  /** p.rows: [[מפתח, מספר אישור, סכום, שם המשלם, תאריך yyyy-mm-dd, סטטוס אם לא אושר, מספר תשלומים (הסכום הוא של תשלום אחד)]] */
  function run(p) {
    Util.assert(Payments.linkMode(), 'STATE', 'ההשוואה פועלת רק בתשלום בקישור (נדרים פלוס)');
    var raw = Array.isArray(p.rows) ? p.rows : [];
    Util.assert(raw.length, 'VALIDATION', 'לא נמצאו עסקאות בקובץ');
    Util.assert(raw.length <= MAX_ROWS, 'VALIDATION', 'בקובץ יותר מ-' + MAX_ROWS + ' שורות – יש להוריד מנדרים תקופה קצרה יותר');

    var orders = {}, byRef = {}, pos = {}, sales = {}, items = [];
    Db.all('Sales').forEach(function (s) {
      sales[s.id] = { id: s.id, name: s.name, openAt: s.openAt || 0, orders: 0, charge: 0, credit: 0, due: 0, site: 0, file: 0, outside: {}, missing: 0, notRecorded: 0 };
    });
    Db.all('Orders').forEach(function (o) { orders[o.id] = o; byRef[Payments.orderRef(o)] = { t: 'o:' + o.id, saleId: o.saleId, order: o }; });
    Db.all('PosSales').forEach(function (x) { pos[x.id] = x; byRef[Pos.ref(x)] = { t: 'p:' + x.id, saleId: x.saleId, pos: x }; });

    // ---- תשלומים באתר ----
    var P = [], outside = {};
    var add = function (t, saleId, amount, confs, soft, created) {
      P.push({ t: t, saleId: saleId, amount: Util.money(amount), keys: confs.map(Payments.confKey).filter(Boolean), soft: soft, created: created || 0 });
      if (sales[saleId]) sales[saleId].site += Number(amount) || 0;
    };
    Db.where('Payments', function (x) { return CHARGE_TYPES.indexOf(x.type) >= 0 && (x.status === 'SUCCESS' || x.status === 'CREDITED'); }).forEach(function (x) {
      var pl = x.payload || {};
      if (Payments.isOutside(x)) {
        (outside['o:' + x.orderId] = outside['o:' + x.orderId] || []).push({ amount: x.amount, method: pl.method });
        if (sales[x.saleId]) sales[x.saleId].outside[pl.method] = Util.money((sales[x.saleId].outside[pl.method] || 0) + x.amount);
        return;
      }
      add('o:' + x.orderId, x.saleId, x.amount, [x.transactionId, pl.confirmation, pl.nedarimTransactionId], !!pl.manual && !String(pl.confirmation || '').trim(), x.createdAt);
    });
    Object.keys(pos).forEach(function (id) {
      var x = pos[id];
      if (x.status === 'PAID' || x.status === 'REFUNDED') add('p:' + id, x.saleId, x.paidAmount, [x.confirmation, x.transactionId], false, x.paidAt);
      (x.extraPayments || []).forEach(function (e) { add('p:' + id, x.saleId, e.amount, [e.confirmation, e.transactionId], false, e.at); });
    });

    // ---- שורות הקובץ ----
    var G = [], gmap = {}, rejected = {}, from = '', to = '';
    var T = { rows: 0, file: 0, refunds: 0, matched: 0, byAmount: 0, notApproved: 0, ignored: 0, noOrder: 0, missing: 0, notRecorded: 0, diff: 0, period: 0 };
    raw.forEach(function (r) {
      r = Array.isArray(r) ? r : [];
      var ref = Util.str(r[0], 60).toUpperCase(), conf = Payments.confKey(Util.str(r[1], 40)), d = day(r[4]), bad = Util.str(r[5], 80);
      var amt = Util.money(Number(String(r[2] == null ? '' : r[2]).replace(/[^0-9.\-]/g, '')));
      var inst = Math.floor(Number(r[6]) || 1);
      if (inst > 1 && inst <= 36) amt = Util.money(amt * inst); else inst = 1;
      var target = Object.prototype.hasOwnProperty.call(byRef, ref) ? byRef[ref] : null;
      if (d) { if (!from || d < from) from = d; if (!to || d > to) to = d; }
      if (bad) { T.notApproved++; if (target) (rejected[target.t] = rejected[target.t] || []).push(bad); return; }
      if (!isFinite(amt) || !amt || (!conf && !target)) { T.ignored++; return; }   // שורת סיכום או שורה ריקה
      T.rows++; T.file += amt;
      if (target && sales[target.saleId]) sales[target.saleId].file += amt;
      var g = { t: target ? target.t : '', target: target, ref: ref, conf: conf, confirmation: Util.str(r[1], 40), amount: amt, payer: Util.str(r[3], 80), date: d, n: 1, inst: inst };
      if (amt < 0) { T.refunds += amt; items.push(fileItem('REFUND', g, 'החזר ללקוח שמופיע בקובץ')); return; }
      var k = conf ? g.t + '|' + conf + (target ? '' : '|' + amt + '|' + G.length) : '';
      if (k && gmap[k]) { gmap[k].amount = Util.money(gmap[k].amount + amt); gmap[k].n++; return; }
      if (k) gmap[k] = g;
      G.push(g);
    });
    Util.assert(T.rows, 'VALIDATION', 'לא נמצאו בקובץ עסקאות שאושרו');

    function who(t) {
      var o = t.charAt(0) === 'o' ? orders[t.slice(2)] : null, x = o ? null : pos[t.slice(2)];
      return o ? { orderId: o.id, ref: Payments.orderRef(o), customerName: Auth.orderCustomerName(o), phone: Auth.orderCustomerPhone(o) }
        : x ? { pos: true, ref: Pos.ref(x), customerName: x.customerName || 'קופה', phone: Util.phoneLocal(x.customerPhone) } : { ref: '', customerName: '' };
    }
    function fileItem(kind, g, note) {
      return Object.assign({ kind: kind, saleId: g.target ? g.target.saleId : '' }, g.t ? who(g.t) : { ref: g.ref, customerName: g.payer, phone: '' },
        { payer: g.payer, fileAmount: g.amount, siteAmount: null, confirmation: g.confirmation, dateText: g.date ? g.date.split('-').reverse().join('/') : '', note: note || '' });
    }
    function match(g, x, how) {
      if (g.inst > 1 && Math.abs(g.amount - x.amount) <= 0.01 * g.inst + 0.001) g.amount = x.amount;   // עיגול אגורות בחלוקה לתשלומים
      g.used = x.used = true;
      T.matched++;
      if (how === 'AMOUNT') T.byAmount++;
      if (how === 'WRONG_ORDER') {
        items.push(Object.assign(fileItem('WRONG_ORDER', g, 'בקובץ: הזמנה ' + g.ref + '. באתר התשלום רשום בהזמנה ' + who(x.t).ref + ' (' + who(x.t).customerName + ')'), { siteAmount: x.amount }));
      } else if (!same(g.amount, x.amount)) {
        T.diff = Util.money(T.diff + g.amount - x.amount);
        items.push(Object.assign(fileItem('DIFF', g, g.n > 1 ? g.n + ' שורות בקובץ עם אותו מספר אישור' : ''), who(x.t), { saleId: x.saleId, siteAmount: x.amount }));
      }
      if (!g.target && sales[x.saleId]) sales[x.saleId].file += g.amount;   // זוהה רק לפי מספר האישור
    }
    var byT = {}, byConf = {};
    P.forEach(function (x) {
      (byT[x.t] = byT[x.t] || []).push(x);
      x.keys.forEach(function (k) { (byConf[k] = byConf[k] || []).push(x); });
    });
    var free = function (list) { return (list || []).filter(function (x) { return !x.used; }); };
    G.forEach(function (g) {
      if (!g.t || !g.conf) return;
      var c = free(byT[g.t]).filter(function (x) { return x.keys.indexOf(g.conf) >= 0; });
      var x = c.filter(function (y) { return same(y.amount, g.amount); })[0] || c[0];
      if (x) match(g, x);
    });
    G.forEach(function (g) {
      if (g.used || !g.conf) return;
      var x = free(byConf[g.conf]).filter(function (y) { return same(y.amount, g.amount); })[0];
      if (x) match(g, x, g.t ? 'WRONG_ORDER' : '');
    });
    G.forEach(function (g) {
      if (g.used || !g.t) return;
      var c = free(byT[g.t]).filter(function (y) { return same(y.amount, g.amount); });
      var x = c.filter(function (y) { return y.soft; })[0] || c[0];
      if (x) match(g, x, 'AMOUNT');
    });
    var left = {};
    G.forEach(function (g) { if (!g.used && g.t) (left[g.t] = left[g.t] || []).push(g); });
    Object.keys(left).forEach(function (t) {
      var c = free(byT[t]);
      if (left[t].length === 1 && c.length === 1 && c[0].soft) match(left[t][0], c[0]);
    });

    // ---- בקובץ ולא באתר ----
    G.forEach(function (g) {
      if (g.used) return;
      if (!g.target) { T.noOrder = Util.money(T.noOrder + g.amount); items.push(fileItem('NO_ORDER', g, '')); return; }
      T.notRecorded = Util.money(T.notRecorded + g.amount);
      if (sales[g.target.saleId]) sales[g.target.saleId].notRecorded += g.amount;
      var o = g.target.order, other = (outside[g.t] || []).filter(function (y) { return same(y.amount, g.amount); })[0];
      items.push(fileItem('NOT_RECORDED', g, other ? 'באתר רשום אותו סכום כ«' + PAY_METHODS[other.method] + '» – ייתכן שאמצעי התשלום סומן בטעות'
        : o && o.status !== 'CONFIRMED' ? 'ההזמנה מבוטלת באתר' : ''));
    });
    // ---- באתר ולא בקובץ ----
    var start = from ? Time.fromInput(from + 'T00:00') : 0, end = to ? Time.fromInput(to + 'T23:59') + 60000 : 0;
    P.forEach(function (x) {
      if (x.used) return;
      var late = end && x.created >= end, early = start && x.created && x.created < start, kind = late || early ? 'PERIOD' : 'MISSING';
      var notes = [];
      if (late) notes.push('נרשם אחרי התאריך האחרון בקובץ');
      if (early) notes.push('נרשם לפני התאריך הראשון בקובץ');
      if (rejected[x.t]) notes.push('בקובץ יש להזמנה זו עסקה שלא אושרה (' + rejected[x.t][0] + ')');
      if (byT[x.t].some(function (y) { return y !== x && y.used; })) notes.push('בהזמנה יש תשלום אחר שנמצא בקובץ – ייתכן שנרשם פעמיים');
      if (x.soft) notes.push('סומן ידנית בלי מספר אישור');
      if (kind === 'PERIOD') T.period = Util.money(T.period + x.amount);
      else { T.missing = Util.money(T.missing + x.amount); if (sales[x.saleId]) sales[x.saleId].missing += x.amount; }
      items.push(Object.assign({ kind: kind, saleId: x.saleId }, who(x.t), { payer: '', fileAmount: null, siteAmount: x.amount, confirmation: x.keys[0] || '', dateText: x.created ? Time.fmtDate(x.created) : '', note: notes.join(' · ') }));
    });

    // ---- סיכום לכל מכירה ----
    Object.keys(orders).forEach(function (id) {
      var o = orders[id], s = sales[o.saleId];
      if (!s || o.status !== 'CONFIRMED') return;
      s.orders++; s.charge += Payments.targetOf(o); s.credit += Number(o.creditApplied) || 0;
      if (o.paymentStatus === 'AWAITING_PAYMENT' || o.paymentStatus === 'PAYMENT_CHECK') s.due += Payments.dueOf(o);
    });
    Object.keys(pos).forEach(function (id) {
      var x = pos[id], s = sales[x.saleId];
      if (!s || (x.status !== 'PAID' && x.status !== 'PENDING')) return;
      s.charge += Number(x.total) || 0;
      if (x.status === 'PENDING') s.due += Number(x.total) || 0;
    });
    var list = Object.keys(sales).map(function (k) { return sales[k]; }).filter(function (s) { return s.orders || s.site || s.file || s.charge || Object.keys(s.outside).length; })
      .sort(function (a, b) { return b.openAt - a.openAt; });
    var F = ['charge', 'credit', 'due', 'site', 'file', 'missing', 'notRecorded'], sum = { outside: {} };
    F.forEach(function (f) { sum[f] = Util.money(Util.sum(list, function (s) { return s[f]; })); });
    list.forEach(function (s) {
      F.forEach(function (f) { s[f] = Util.money(s[f]); });
      Object.keys(s.outside).forEach(function (m) { sum.outside[m] = Util.money((sum.outside[m] || 0) + s.outside[m]); });
    });
    T.file = Util.money(T.file); T.refunds = Util.money(T.refunds);
    items.forEach(function (i) { i.saleName = sales[i.saleId] ? sales[i.saleId].name : ''; });
    items.sort(function (a, b) { return Math.max(b.siteAmount || 0, b.fileAmount || 0) - Math.max(a.siteAmount || 0, a.fileAmount || 0); });
    var txt = function (d) { return d ? d.split('-').reverse().join('/') : ''; };
    return { fromText: txt(from), toText: txt(to), totals: T, sales: list, sum: sum, items: items };
  }
  return { run: run };
})();
