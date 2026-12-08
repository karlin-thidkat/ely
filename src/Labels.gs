/**
 * מדבקות לקרטונים ולצורות התחנות.
 * - לכל תחנת איסוף צורה גאומטרית קבועה (שחור-לבן), שמודפסת בגדול על כל מדבקה לצד שם התחנה.
 * - מדבקה לכל קרטון. מוצר שנמכר ביחידות נארז בקרטון אחד לכל הזמנה (כל היחידות של אותו מוצר).
 * - סדר: מוצר ← תחנה ← שם משפחה ← שם פרטי.
 * - הזמנות מאושרות בלבד; אפשר לסנן הזמנות שלא שולמו.
 */
var STATION_SHAPES = (function () {
  function star(fill) {
    var pts = [];
    for (var k = 0; k < 10; k++) {
      var r = k % 2 ? 20 : 48, a = (-90 + k * 36) * Math.PI / 180;
      pts.push((50 + r * Math.cos(a)).toFixed(1) + ',' + (53 + r * Math.sin(a)).toFixed(1));
    }
    return '<polygon points="' + pts.join(' ') + '" ' + fill + '/>';
  }
  var F = 'fill="#000"', O = 'fill="none" stroke="#000" stroke-width="9" stroke-linejoin="round"';
  var list = [
    ['circle', 'עיגול', '<circle cx="50" cy="50" r="46" ' + F + '/>'],
    ['square', 'ריבוע', '<rect x="7" y="7" width="86" height="86" ' + F + '/>'],
    ['triangle', 'משולש', '<polygon points="50,4 97,93 3,93" ' + F + '/>'],
    ['diamond', 'מעוין', '<polygon points="50,2 98,50 50,98 2,50" ' + F + '/>'],
    ['star', 'כוכב', star(F)],
    ['hexagon', 'משושה', '<polygon points="26,6 74,6 98,50 74,94 26,94 2,50" ' + F + '/>'],
    ['plus', 'פלוס', '<polygon points="35,3 65,3 65,35 97,35 97,65 65,65 65,97 35,97 35,65 3,65 3,35 35,35" ' + F + '/>'],
    ['ring', 'עיגול חלול', '<circle cx="50" cy="50" r="41" ' + O + '/>'],
    ['square-o', 'ריבוע חלול', '<rect x="10" y="10" width="80" height="80" ' + O + '/>'],
    ['triangle-o', 'משולש חלול', '<polygon points="50,9 92,89 8,89" ' + O + '/>'],
    ['diamond-o', 'מעוין חלול', '<polygon points="50,7 93,50 50,93 7,50" ' + O + '/>'],
    ['star-o', 'כוכב חלול', star(O)]
  ];
  return list.map(function (s) {
    return { key: s[0], label: s[1], svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' + s[2] + '</svg>' };
  });
})();

var Labels = (function () {
  var KEYS = STATION_SHAPES.map(function (s) { return s.key; });
  function shapeLabel(key) { var s = STATION_SHAPES.filter(function (x) { return x.key === key; })[0]; return s ? s.label : ''; }

  /**
   * צורה לתחנה: ערך מהטופס (או ריק = הקצאה אוטומטית של הצורה הפנויה הראשונה).
   * others – התחנות הפעילות האחרות שבהן אסור לחזור על הצורה.
   */
  function pickShape(value, others) {
    var used = {};
    others.forEach(function (o) { if (o.shape) used[o.shape] = o.name; });
    var v = String(value == null ? '' : value).trim();
    if (!v) {
      var free = KEYS.filter(function (k) { return !used[k]; })[0];
      return free || '';
    }
    Util.assert(KEYS.indexOf(v) >= 0, 'VALIDATION', 'צורה לא מוכרת');
    // כל עוד יש צורות פנויות – אין שתי תחנות פעילות עם אותה צורה
    if (used[v] && KEYS.some(function (k) { return !used[k]; })) {
      throw new AppError('VALIDATION', 'הצורה «' + shapeLabel(v) + '» כבר משויכת לתחנה «' + used[v] + '». בחרו צורה אחרת.');
    }
    return v;
  }
  /** צורת תחנת מכירה: שלה, ואם אין – של תחנת הקטלוג שממנה נוצרה. */
  function saleStationShape(ss) {
    if (ss.shape) return ss.shape;
    var st = ss.stationId ? Db.get('Stations', ss.stationId) : null;
    return (st && st.shape) || '';
  }

  /** כל המדבקות של מכירה, ממוינות. opts.onlyPaid – בלי הזמנות שעדיין יש בהן יתרה לתשלום. */
  function list(saleId, opts) {
    opts = opts || {};
    var sale = Sales.getOrThrow(saleId);
    var cat = Orders.catalog(saleId);
    var stations = {};
    Sales.stations(saleId).forEach(function (s) { stations[s.id] = { id: s.id, name: s.name, address: s.address || '', shape: saleStationShape(s) }; });
    var orders = Db.where('Orders', function (o) { return o.saleId === saleId && o.status === 'CONFIRMED'; });
    var skippedUnpaid = 0;
    var linkMode = Payments.linkMode();
    var labels = [];
    orders.forEach(function (o) {
      var unpaid = linkMode && Payments.dueOf(o) > 0 && !(Payments.chargedTotal(o.id) > 0);
      if (unpaid && opts.onlyPaid) { skippedUnpaid++; return; }
      var c = Db.get('Customers', o.customerId) || {};
      var st = stations[o.stationId] || { id: '', name: '', address: '', shape: '' };
      var person = { firstName: Auth.firstNameOf(c), lastName: Auth.lastNameOf(c), name: Auth.displayName(c) || o.customerName || '', phone: c.phone || '', phone2: c.phone2 || '' };
      var byProd = {};
      Db.where('OrderCartons', function (x) { return x.orderId === o.id && x.status !== 'REMOVED'; })
        .sort(function (a, b) { return a.seq - b.seq; })
        .forEach(function (x) { (byProd[x.saleProductId] = byProd[x.saleProductId] || []).push(x); });
      Object.keys(byProd).forEach(function (pid) {
        var rows = byProd[pid], p = cat.prods[pid] || {};
        var base = {
          orderId: o.id, orderRef: Payments.orderRef(o), productId: pid, productName: p.name || rows[0].productName,
          productSort: p.sortOrder || 0, stationId: st.id, stationName: st.name, stationAddress: st.address, shape: st.shape, unpaid: unpaid
        };
        Object.keys(person).forEach(function (k) { base[k] = person[k]; });
        if (Catalog.isUnit(p) || rows[0].unit) {
          labels.push(Object.assign({ key: o.id + ':' + pid, n: 1, of: 1,
            qtyText: rows.length + ' × ' + (p.unitLabel || rows[0].cartonTypeName || 'יחידה') }, base));
          return;
        }
        rows.forEach(function (x, i) {
          // משקל בפועל, כשכבר ידוע (הוזן או ננעל); אחרת – המשקל המרבי של הקרטון
          var w = x.lockedAt ? (x.weightSource === 'MAX_DEFAULT' ? null : x.finalWeightKg) : x.weightKg;
          labels.push(Object.assign({ key: x.id, n: i + 1, of: rows.length,
            qtyText: (x.cartonTypeName ? x.cartonTypeName + ' · ' : '') + (w != null ? w + ' ק"ג' : 'עד ' + x.maxWeightKg + ' ק"ג') }, base));
        });
      });
    });
    var he = function (a, b) { return String(a || '').localeCompare(String(b || ''), 'he'); };
    labels.sort(function (a, b) {
      return a.productSort - b.productSort || he(a.productName, b.productName) || he(a.stationName, b.stationName) ||
        he(a.lastName, b.lastName) || he(a.firstName, b.firstName) || he(a.orderRef, b.orderRef) || a.n - b.n;
    });
    // סיכום לדף השער: קרטונים לכל מוצר ולכל תחנה
    var products = [], seen = {};
    labels.forEach(function (l) {
      if (!seen[l.productId]) { seen[l.productId] = { productId: l.productId, productName: l.productName, total: 0, stations: {} }; products.push(seen[l.productId]); }
      var pr = seen[l.productId];
      pr.total++;
      var key = l.stationName || '—';
      pr.stations[key] = pr.stations[key] || { stationName: key, shape: l.shape, count: 0 };
      pr.stations[key].count++;
    });
    products.forEach(function (pr) { pr.stations = Object.keys(pr.stations).sort(he).map(function (k) { return pr.stations[k]; }); });
    var missingShape = Object.keys(stations).map(function (k) { return stations[k]; })
      .filter(function (s) { return !s.shape && labels.some(function (l) { return l.stationId === s.id; }); }).map(function (s) { return s.name; });
    return {
      sale: { id: sale.id, name: sale.name }, labels: labels, products: products, total: labels.length,
      skippedUnpaid: skippedUnpaid, unpaidIncluded: labels.filter(function (l) { return l.unpaid; }).length,
      missingShape: missingShape, shapes: STATION_SHAPES, layout: Settings.labelLayout(), reprints: reprints(saleId)
    };
  }

  /**
   * רישום הדפסה ביומן (מי ומתי): הדפסה רגילה – כמה מדבקות; הדפסה חוזרת – איזו מדבקה.
   * רק רישום: לא נוצר קרטון ולא משתנה מספר הקרטונים.
   */
  function logPrint(actor, saleId, p) {
    var sale = Sales.getOrThrow(saleId);
    var reprint = p.reprint === true || p.reprint === 'true';
    var d = { count: Math.max(0, Math.floor(Number(p.count) || 0)), product: Util.str(p.product, 80), key: Util.str(p.key, 80), saleId: sale.id };
    if (reprint) {
      d.orderRef = Util.str(p.orderRef, 20); d.carton = Util.str(p.carton, 20); d.customer = Util.str(p.customer, 100);
      d.slot = Math.min(8, Math.max(1, Math.floor(Number(p.slot) || 1)));
    }
    Audit.log(actor, reprint ? 'LABEL_REPRINTED' : 'LABELS_PRINTED', 'Sale', sale.id, d, null, sale.id);
    return reprint ? { ok: true, reprints: reprints(sale.id) } : { ok: true };
  }
  /** הדפסות חוזרות במכירה (מהיומן): מי הדפיס, מתי ואיזו מדבקה. */
  function reprints(saleId) {
    return Db.where('AuditLog', function (r) { return r.saleId === saleId && r.action === 'LABEL_REPRINTED'; })
      .sort(function (a, b) { return b.ts - a.ts; }).slice(0, 50).map(function (r) {
        var d = r.details || {}, who = r.actorId ? Db.get('Customers', r.actorId) : null;
        return { atText: Time.fmt(r.ts), by: who ? Auth.displayName(who) : (r.actorId || ''), product: d.product || '', orderRef: d.orderRef || '', carton: d.carton || '', customer: d.customer || '', key: d.key || '' };
      });
  }

  return { list: list, logPrint: logPrint, pickShape: pickShape, saleStationShape: saleStationShape, shapeLabel: shapeLabel, KEYS: KEYS };
})();
