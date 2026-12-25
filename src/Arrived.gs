/**
 * «העופות הגיעו» – הודעה ללקוחות של תחנה אחת שההזמנה מחכה להם. נשלחת רק כשהמנהל לוחץ, אחרי תצוגה מקדימה.
 * מי שכבר קיבל את ההודעה במכירה הזאת לא מקבל שוב, אלא אם המנהל סימן «לשלוח שוב לכולם» (again).
 * מוצר ביחידות (כבד) מגיע ביום אחר, ולכן יש לו הודעה משלו: pid = SaleProducts.id; ריק = העופות (כל הקרטונים).
 * מי קיבל – נשמר ביומן (ARRIVED_NOTICE_SENT, details.orders). שום דבר בהזמנות לא משתנה.
 */
var Arrived = (function () {
  /** מה אפשר להודיע עליו במכירה: העופות, וכל מוצר ביחידות שהוזמן. */
  function kinds(saleId) {
    var confirmed = {}, has = {}, chickens = false;
    Db.where('Orders', function (o) { return o.saleId === saleId && o.status === 'CONFIRMED'; }).forEach(function (o) { confirmed[o.id] = true; });
    Db.where('OrderCartons', function (c) { return c.saleId === saleId && c.status !== 'REMOVED' && confirmed[c.orderId]; }).forEach(function (c) { if (c.unit) has[c.saleProductId] = true; else chickens = true; });
    var units = Sales.products(saleId).filter(function (p) { return has[p.id]; }), livers = units.filter(function (p) { return /^כבד/.test(p.name); }).length;
    return (chickens ? [{ pid: '', name: 'העופות', title: 'העופות הגיעו' }] : []).concat(units.map(function (p) {
      var name = /^כבד/.test(p.name) && livers === 1 ? 'הכבד' : p.name;
      return { pid: p.id, name: name, title: name === 'הכבד' ? 'הכבד הגיע' : 'הגיע: ' + name };
    }));
  }
  function kindOf(sale, pid) {
    var k = kinds(sale.id).filter(function (x) { return x.pid === pid; })[0];
    Util.assert(k, 'NOT_FOUND', 'אין במכירה הזמנות מאושרות למוצר הזה');
    return k;
  }
  function find(saleId, stationId) {
    var sale = Sales.getOrThrow(saleId), st = Db.getOrThrow('SaleStations', stationId);
    Util.assert(st.saleId === sale.id, 'NOT_FOUND', 'התחנה לא נמצאה במכירה');
    return { sale: sale, st: st };
  }
  function sentTo(sale, st, pid) {
    var ids = {}, last = 0;
    Db.where('AuditLog', function (a) { return a.action === 'ARRIVED_NOTICE_SENT' && a.saleId === sale.id && a.details && a.details.stationId === st.id && (a.details.pid || '') === pid; }).forEach(function (a) {
      (a.details.orders || []).forEach(function (id) { ids[id] = true; });
      if (a.ts > last) last = a.ts;
    });
    return { ids: ids, last: last };
  }
  function rows(sale, st, pid) {
    var sent = sentTo(sale, st, pid), items = {};
    Db.where('OrderCartons', function (c) { return c.saleId === sale.id && c.status !== 'REMOVED' && (pid ? c.saleProductId === pid : !c.unit); }).forEach(function (c) {
      var m = items[c.orderId] = items[c.orderId] || {};
      m[c.productName] = m[c.productName] || { name: c.productName, qty: 0, unit: c.unit ? c.cartonTypeName || 'יחידה' : '' };
      m[c.productName].qty++;
    });
    var list = Db.where('Orders', function (o) { return o.saleId === sale.id && o.stationId === st.id && o.status === 'CONFIRMED' && items[o.id]; }).map(function (o) {
      var c = Db.get('Customers', o.customerId) || {};
      return { order: o, customer: c, name: Auth.orderCustomerName(o), hasEmail: Util.isEmail(c.email), sent: !!sent.ids[o.id], items: Object.keys(items[o.id]).map(function (k) { return items[o.id][k]; }) };
    });
    return { list: list, last: sent.last };
  }
  /** בהודעה על העופות: מוצרים שהוזמנו בתחנה ועוד לא הודענו שהגיעו – { orderId: [שמות] }. */
  function laterOf(sale, st, pid) {
    var by = {};
    if (!pid) kinds(sale.id).forEach(function (k) {
      if (k.pid && !sentTo(sale, st, k.pid).last) rows(sale, st, k.pid).list.forEach(function (x) { (by[x.order.id] = by[x.order.id] || []).push(k.name); });
    });
    return by;
  }
  function problem(sale) {
    if (['closed', 'weights', 'completed'].indexOf(Sales.phase(sale)) < 0) return 'אפשר לשלוח רק אחרי סגירת המכירה';
    if (!Settings.emailEnabled('ORDER_ARRIVED')) return 'המייל «' + EMAIL_TYPES.ORDER_ARRIVED + '» כבוי בהגדרות';
    if (Time.isQuiet(Time.now())) return 'לא נשלחים מיילים בשבת';
    return '';
  }

  function preview(p) {
    var f = find(Util.str(p.saleId, 64), Util.str(p.stationId, 64)), pid = Util.str(p.pid, 64), k = kindOf(f.sale, pid), r = rows(f.sale, f.st, pid), by = laterOf(f.sale, f.st, pid), later = {}, mail = r.list.filter(function (x) { return x.hasEmail; });
    Object.keys(by).forEach(function (id) { by[id].forEach(function (n) { later[n] = true; }); });
    return {
      title: k.title, later: Object.keys(later), stationName: f.st.name, address: f.st.address || '', orders: r.list.length, emails: mail.length,
      qty: r.list.reduce(function (n, x) { return n + x.items.reduce(function (m, i) { return m + i.qty; }, 0); }, 0),
      fresh: mail.filter(function (x) { return !x.sent; }).length, lastText: r.last ? Time.fmt(r.last) : '', problem: problem(f.sale),
      noEmail: r.list.filter(function (x) { return !x.hasEmail; }).map(function (x) { return { name: x.name, phone: Util.phoneLocal(x.customer.phone) }; })
    };
  }

  /** לשונית «תזכורות»: התחנות שיש בהן הזמנות מאושרות במכירה, וכמה לקוחות יש בכל אחת לכל הודעה. בלי saleId – המכירה האחרונה שיש בה הזמנות. */
  function stations(p) {
    var orders = Db.where('Orders', function (o) { return o.status === 'CONFIRMED'; }), has = {};
    orders.forEach(function (o) { has[o.saleId] = true; });
    var sales = Db.where('Sales', function (s) { return has[s.id]; }).sort(function (a, b) { return b.openAt - a.openAt; }).slice(0, 20);
    var id = Util.str(p.saleId, 64), sale = id ? Sales.getOrThrow(id) : sales[0];
    var res = { sales: sales.map(function (s) { return { id: s.id, name: s.name }; }), saleId: sale ? sale.id : '', kinds: [], problem: '', stations: [] };
    if (!sale) return res;
    var by = {}, items = {}, sent = {}, custs = {};
    Db.where('OrderCartons', function (c) { return c.saleId === sale.id && c.status !== 'REMOVED'; }).forEach(function (c) { var m = items[c.orderId] = items[c.orderId] || {}, k = c.unit ? c.saleProductId : ''; m[k] = (m[k] || 0) + 1; });
    Db.where('AuditLog', function (a) { return a.action === 'ARRIVED_NOTICE_SENT' && a.saleId === sale.id && a.details; }).forEach(function (a) { (a.details.orders || []).forEach(function (o) { sent[(a.details.pid || '') + ':' + o] = true; }); });
    orders.forEach(function (o) {
      if (o.saleId !== sale.id) return;
      var st = by[o.stationId] = by[o.stationId] || { orders: 0, kinds: {} }, c = o.customerId in custs ? custs[o.customerId] : (custs[o.customerId] = Db.get('Customers', o.customerId)), mail = !!c && Util.isEmail(c.email);
      st.orders++;
      Object.keys(items[o.id] || {}).forEach(function (k) {
        var x = st.kinds[k] = st.kinds[k] || { orders: 0, qty: 0, emails: 0, fresh: 0 };
        x.orders++; x.qty += items[o.id][k];
        if (mail) { x.emails++; if (!sent[k + ':' + o.id]) x.fresh++; }
      });
    });
    res.kinds = kinds(sale.id); res.problem = problem(sale);
    Db.where('SaleStations', function (s) { return s.saleId === sale.id && by[s.id]; }).forEach(function (s) {
      var cat = s.stationId ? Db.get('Stations', s.stationId) : null;
      res.stations.push({ id: s.id, key: s.stationId || s.id, name: s.name, address: s.address || '', city: (cat && cat.city) || '', orders: by[s.id].orders, kinds: by[s.id].kinds });
    });
    return res;
  }

  /** p.when – מתי לקחת (חובה), p.note – תוספת. p.expected = מספר הנמענים שהמנהל ראה; אם השתנה – STALE. */
  function send(actor, p) {
    var f = find(Util.str(p.saleId, 64), Util.str(p.stationId, 64)), when = Util.str(p.when, 200), note = Util.str(p.note, 500), pid = Util.str(p.pid, 64), k = kindOf(f.sale, pid), bad = problem(f.sale);
    Util.assert(!bad, 'STATE', bad);
    Util.assert(when, 'VALIDATION', 'צריך לכתוב מתי אפשר לבוא לקחת');
    var to = recipients(f, pid, p.again, p.expected);
    var now = Time.now(), done = [], later = laterOf(f.sale, f.st, pid);
    to.forEach(function (x) {
      if (Email.enqueue('ORDER_ARRIVED', x.customer.email, Templates.orderArrived(x.customer, f.sale, f.st, x.items, { title: k.title, unit: !!pid, when: when, note: note, later: later[x.order.id] || [] }), { dedupeKey: 'arrived:' + x.order.id + ':' + pid + ':' + now })) done.push(x.order.id);
    });
    Audit.log(actor, 'ARRIVED_NOTICE_SENT', 'Sale', f.sale.id, { stationId: f.st.id, station: f.st.name, pid: pid, what: k.name, when: when, orders: done }, null, f.sale.id);
    return { sent: done.length };
  }
  function recipients(f, pid, again, expected) {
    var to = rows(f.sale, f.st, pid).list.filter(function (x) { return x.hasEmail && (again === true || !x.sent); });
    Util.assert(to.length, 'STATE', 'אין למי לשלוח: כולם כבר קיבלו את ההודעה');
    Util.assert(Number(expected) === to.length, 'STALE', 'רשימת הנמענים השתנתה. סגרו את החלון ופתחו אותו שוב.');
    return to;
  }
  /** אותה הודעה לכמה תחנות: p.stations = [{ id, expected }]. בודקים את כולן לפני ששולחים לאחת. */
  function sendMany(actor, p) {
    var seen = {}, list = (Array.isArray(p.stations) ? p.stations : []).map(function (s) { return { id: Util.str(s && s.id, 64), expected: s && s.expected }; }).filter(function (s) { return s.id && !seen[s.id] && (seen[s.id] = true); });
    Util.assert(list.length && list.length <= 200, 'VALIDATION', 'לא נבחרו תחנות');
    list.forEach(function (s) { recipients(find(Util.str(p.saleId, 64), s.id), Util.str(p.pid, 64), p.again, s.expected); });
    return { stations: list.length, sent: list.reduce(function (n, s) { return n + send(actor, { saleId: p.saleId, stationId: s.id, pid: p.pid, when: p.when, note: p.note, again: p.again, expected: s.expected }).sent; }, 0) };
  }
  return { kinds: kinds, preview: preview, send: send, stations: stations, sendMany: sendMany };
})();
