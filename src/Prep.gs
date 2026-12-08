/**
 * דוחות הכנה וחלוקה (להדפסה / שמירה כ-PDF מהדפדפן):
 * - דוח המפעל המאוחד: כל התחנות, לפי תחנה ← לקוח (שם משפחה), עם סיכום לכל תחנה ולכל המכירה.
 * - דוח הנציג: תחנה אחת בלבד, לפי שם משפחה, עם סיכום כמויות לפי מוצר בסוף.
 * הנתונים כאן; העימוד (עמוד חדש לכל תחנה, כותרת חוזרת) נבנה בממשק.
 * כוללים רק הזמנות מאושרות (כמו במדבקות); onlyPaid – בלי הזמנות שעדיין לא שולם עליהן דבר.
 */
var Prep = (function () {
  var he = function (a, b) { return String(a || '').localeCompare(String(b || ''), 'he'); };

  /** opts: { onlyPaid, stationId } */
  function data(saleId, opts) {
    opts = opts || {};
    var sale = Sales.getOrThrow(saleId);
    var sum = Sales.summary(sale);
    var cat = Orders.catalog(saleId);
    var linkMode = Payments.linkMode();
    var stations = {}, stationList = [];
    Sales.stations(saleId).forEach(function (s) {
      var st = { id: s.id, name: s.name, address: s.address || '', shape: Labels.saleStationShape(s), orders: [], totals: {} };
      stations[s.id] = st; stationList.push(st);
    });
    var noStation = { id: '', name: 'ללא תחנה', address: '', shape: '', orders: [], totals: {} };
    if (opts.stationId) Util.assert(stations[opts.stationId], 'NOT_FOUND', 'התחנה לא נמצאה במכירה');

    var orders = Db.where('Orders', function (o) {
      return o.saleId === saleId && o.status === 'CONFIRMED' && (!opts.stationId || o.stationId === opts.stationId);
    });
    var byOrder = {};
    Db.where('OrderCartons', function (c) { return c.saleId === saleId && c.status !== 'REMOVED'; })
      .forEach(function (c) { (byOrder[c.orderId] = byOrder[c.orderId] || []).push(c); });

    var products = {};   // productId → { productId, productName, sort, unit, unitLabel }
    var skippedUnpaid = 0, missingOrders = 0, missingCartons = 0;
    orders.forEach(function (o) {
      var unpaid = linkMode && Payments.dueOf(o) > 0 && !(Payments.chargedTotal(o.id) > 0);
      if (unpaid && opts.onlyPaid) { skippedUnpaid++; return; }
      var st = stations[o.stationId] || noStation;
      var c = Db.get('Customers', o.customerId) || {};
      var weighing = !!o.weightsStatus;
      var group = {};
      (byOrder[o.id] || []).sort(function (a, b) { return a.seq - b.seq; }).forEach(function (x) { (group[x.saleProductId] = group[x.saleProductId] || []).push(x); });
      var items = [], miss = 0;
      Object.keys(group).forEach(function (pid) {
        var list = group[pid], p = cat.prods[pid] || {};
        var unit = Catalog.isUnit(p) || !!list[0].unit;
        var pr = products[pid] = products[pid] || { productId: pid, productName: p.name || list[0].productName, sort: p.sortOrder || 0, unit: unit, unitLabel: unit ? (p.unitLabel || list[0].cartonTypeName || 'יחידה') : '' };
        var item = { productId: pid, productName: pr.productName, unit: unit, unitLabel: pr.unitLabel, qty: list.length, sort: pr.sort };
        if (!unit) {
          item.cartons = list.map(function (x) {
            var w = x.lockedAt ? x.finalWeightKg : x.weightKg;
            var m = weighing && Weights.isMissing(x);
            if (m) miss++;
            return { seq: x.seq, maxWeightKg: x.maxWeightKg, weightKg: m ? null : (w == null ? null : w), missing: m, atMax: x.weightSource === 'MAX_DEFAULT' };
          });
          item.maxWeightKg = list[0].maxWeightKg;
          var known = item.cartons.filter(function (k) { return k.weightKg != null; });
          item.kg = known.length ? Util.kg(Util.sum(known, function (k) { return k.weightKg; })) : null;
        }
        items.push(item);
        var t = st.totals[pid] = st.totals[pid] || { productId: pid, productName: pr.productName, sort: pr.sort, unit: unit, unitLabel: pr.unitLabel, qty: 0, kg: 0, missing: 0 };
        t.qty += item.qty;
        if (item.kg != null) t.kg = Util.kg(t.kg + item.kg);
        if (item.cartons) t.missing += item.cartons.filter(function (k) { return k.missing; }).length;
      });
      items.sort(function (a, b) { return a.sort - b.sort || he(a.productName, b.productName); });
      if (miss) { missingOrders++; missingCartons += miss; }
      st.orders.push({
        orderId: o.id, orderRef: Payments.orderRef(o), firstName: Auth.firstNameOf(c), lastName: Auth.lastNameOf(c),
        phone: c.phone || '', phone2: c.phone2 || '', city: c.city || '', street: c.street || '',
        unpaid: unpaid, weighing: weighing, missing: miss, items: items, notes: o.adminNotes || ''
      });
    });
    if (noStation.orders.length) stationList.push(noStation);

    var prodList = Object.keys(products).map(function (k) { return products[k]; })
      .sort(function (a, b) { return a.sort - b.sort || he(a.productName, b.productName); });
    var out = stationList.filter(function (s) { return s.orders.length || s.id === opts.stationId; }).map(function (s) {
      s.orders.sort(function (a, b) { return he(a.lastName, b.lastName) || he(a.firstName, b.firstName) || he(a.orderRef, b.orderRef); });
      s.totals = prodList.filter(function (p) { return s.totals[p.productId]; }).map(function (p) { return s.totals[p.productId]; });
      return s;
    }).sort(function (a, b) { return (a.id ? 0 : 1) - (b.id ? 0 : 1) || he(a.name, b.name); });
    // סיכום המכירה: לכל מוצר – כמות לכל תחנה וסה"כ
    var totals = prodList.map(function (p) {
      var row = { productId: p.productId, productName: p.productName, unit: p.unit, unitLabel: p.unitLabel, byStation: [], qty: 0, kg: 0 };
      out.forEach(function (s) {
        var t = s.totals.filter(function (x) { return x.productId === p.productId; })[0];
        row.byStation.push(t ? t.qty : 0);
        if (t) { row.qty += t.qty; row.kg = Util.kg(row.kg + t.kg); }
      });
      return row;
    });
    return {
      sale: { id: sale.id, name: sale.name, distributionAtText: sum.distributionAtText || '', weighing: ['WEIGHTS_OPEN', 'COMPLETED'].indexOf(sale.status) >= 0 },
      generatedAtText: Time.fmt(Time.now()), onlyPaid: !!opts.onlyPaid, stations: out, totals: totals, shapes: STATION_SHAPES,
      orderCount: Util.sum(out, function (s) { return s.orders.length; }), skippedUnpaid: skippedUnpaid,
      unpaidIncluded: Util.sum(out, function (s) { return s.orders.filter(function (o) { return o.unpaid; }).length; }),
      missingOrders: missingOrders, missingCartons: missingCartons,
      stationOptions: stationList.map(function (s) { return { id: s.id, name: s.name, shape: s.shape }; }).filter(function (s) { return s.id; })
    };
  }

  /** רישום הפקת דוח ביומן (מי הפיק ומתי). */
  function logPrint(actor, saleId, p) {
    var sale = Sales.getOrThrow(saleId);
    Audit.log(actor, 'PREP_REPORT_PRINTED', 'Sale', sale.id, { kind: Util.str(p.kind, 20), station: Util.str(p.station, 80), saleId: sale.id }, null, sale.id);
    return { ok: true };
  }

  return { data: data, logPrint: logPrint };
})();
