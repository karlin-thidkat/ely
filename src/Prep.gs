/**
 * דוחות הכנה וחלוקה (להדפסה / שמירה כ-PDF מהדפדפן):
 * - דוח המפעל המאוחד: כל התחנות, לפי תחנה ← לקוח (שם משפחה), עם סיכום לכל תחנה ולכל המכירה.
 * - דוח הנציג: תחנה אחת בלבד, לפי שם משפחה, עם סיכום כמויות לפי מוצר בסוף.
 * הנתונים כאן; העימוד (עמוד חדש לכל תחנה, כותרת חוזרת) נבנה בממשק.
 * סינון (כל האפשרויות):
 *   statuses – מצבי הזמנה: CONFIRMED (ברירת מחדל), DRAFT (סל שלא אושר), CANCELLED. רק מאושרות נספרות בסיכומים.
 *   pay – ALL | PAID_ANY (שולם משהו) | PAID_FULL (שולם במלואו) | OWING (נשארה יתרה) | UNPAID (לא שולם דבר).
 *   weights – ALL | MISSING (חסר משקל) | COMPLETE (כל המשקלים ידועים).
 */
var PREP_PAY_FILTERS = { ALL: 'כל מצבי התשלום', PAID_ANY: 'ששולמו (גם חלקית)', PAID_FULL: 'ששולמו במלואן', OWING: 'שנשארה בהן יתרה לתשלום', UNPAID: 'שלא שולם בהן דבר' };
var PREP_WEIGHT_FILTERS = { ALL: 'כל ההזמנות', MISSING: 'רק הזמנות שחסר בהן משקל', COMPLETE: 'רק הזמנות שכל המשקלים בהן ידועים' };
var PREP_STATUSES = ['CONFIRMED', 'DRAFT', 'CANCELLED'];
var Prep = (function () {
  var he = function (a, b) { return String(a || '').localeCompare(String(b || ''), 'he'); };

  function normOpts(opts) {
    opts = opts || {};
    var st = Array.isArray(opts.statuses) ? opts.statuses.filter(function (x) { return PREP_STATUSES.indexOf(x) >= 0; }) : [];
    var pay = PREP_PAY_FILTERS[opts.pay] ? opts.pay : (opts.onlyPaid ? 'PAID_ANY' : 'ALL');
    return { stationId: opts.stationId || '', statuses: st.length ? st : ['CONFIRMED'], pay: pay, weights: PREP_WEIGHT_FILTERS[opts.weights] ? opts.weights : 'ALL' };
  }
  /** מצב התשלום של הזמנה: PAID | PARTIAL | UNPAID | NONE (אין חיוב – למשל לא במצב תשלום בקישור / הזמנה לא מאושרת). */
  function payState(o, linkMode) {
    if (o.status !== 'CONFIRMED') return { state: 'NONE', due: 0, label: '' };
    if (!linkMode) return { state: 'PAID', due: 0, label: '' };
    if (o.paymentStatus === 'CARRIED') return { state: 'CARRIED', due: 0, label: 'היתרה הועברה להזמנה הבאה' };
    var due = Payments.dueOf(o), charged = Payments.chargedTotal(o.id) > 0 || (o.creditApplied || 0) > 0;
    if (due <= 0) return { state: 'PAID', due: 0, label: 'שולם' };
    return charged ? { state: 'PARTIAL', due: due, label: 'יתרה ' + Util.fmtMoney(due) } : { state: 'UNPAID', due: due, label: 'לא שולם' };
  }
  function payMatch(filter, st) {
    if (filter === 'ALL' || st === 'NONE') return true;
    if (filter === 'PAID_ANY') return st !== 'UNPAID';
    if (filter === 'PAID_FULL') return st === 'PAID';
    if (filter === 'OWING') return st === 'PARTIAL' || st === 'UNPAID';
    return st === 'UNPAID';
  }

  /** opts: { stationId, statuses, pay, weights } (onlyPaid – תאימות: = pay PAID_ANY) */
  function data(saleId, opts) {
    opts = normOpts(opts);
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
      return o.saleId === saleId && opts.statuses.indexOf(o.status) >= 0 && (!opts.stationId || (o.stationId || o.draftStationId) === opts.stationId);
    });
    var byOrder = {};
    Db.where('OrderCartons', function (c) { return c.saleId === saleId && c.status !== 'REMOVED'; })
      .forEach(function (c) { (byOrder[c.orderId] = byOrder[c.orderId] || []).push(c); });

    var products = {};   // productId → { productId, productName, sort, unit, unitLabel }
    var skippedUnpaid = 0, skippedPay = 0, skippedWeights = 0, missingOrders = 0, missingCartons = 0;
    orders.forEach(function (o) {
      var ps = payState(o, linkMode), unpaid = ps.state === 'UNPAID';
      if (!payMatch(opts.pay, ps.state)) { skippedPay++; if (unpaid) skippedUnpaid++; return; }
      var confirmed = o.status === 'CONFIRMED';
      var st = stations[o.stationId || o.draftStationId] || noStation;
      var c = Db.get('Customers', o.customerId) || {};
      var weighing = !!o.weightsStatus;
      var group = {};
      (byOrder[o.id] || []).sort(function (a, b) { return a.seq - b.seq; }).forEach(function (x) { (group[x.saleProductId] = group[x.saleProductId] || []).push(x); });
      var items = [], miss = 0;
      if (!confirmed) {
        // סל שלא אושר: הכמויות מהסל (בלי קרטונים ומשקלים). הזמנה שבוטלה: בלי פריטים.
        (o.status === 'DRAFT' ? (o.draftItems || []) : []).forEach(function (i) {
          var p = cat.prods[i.saleProductId] || {}, unit = Catalog.isUnit(p);
          products[i.saleProductId] = products[i.saleProductId] || { productId: i.saleProductId, productName: p.name || '', sort: p.sortOrder || 0, unit: unit, unitLabel: unit ? (p.unitLabel || 'יחידה') : '' };
          items.push({ productId: i.saleProductId, productName: p.name || '', unit: unit, unitLabel: unit ? (p.unitLabel || 'יחידה') : '', qty: i.qty, sort: p.sortOrder || 0 });
        });
      }
      if (confirmed) Object.keys(group).forEach(function (pid) {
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
      if ((opts.weights === 'MISSING' && !miss) || (opts.weights === 'COMPLETE' && (miss || !confirmed))) {
        // ההזמנה לא נכללת – לבטל את מה שנספר לסיכומים
        items.forEach(function (it) { var t = st.totals[it.productId]; if (t && confirmed) { t.qty -= it.qty; if (it.kg != null) t.kg = Util.kg(t.kg - it.kg); if (it.cartons) t.missing -= it.cartons.filter(function (k) { return k.missing; }).length; if (!t.qty) delete st.totals[it.productId]; } });
        skippedWeights++; return;
      }
      if (miss) { missingOrders++; missingCartons += miss; }
      st.orders.push({
        orderId: o.id, orderRef: Payments.orderRef(o), firstName: Auth.firstNameOf(c), lastName: Auth.lastNameOf(c), name: Auth.displayName(c) || o.customerName || '',
        status: o.status, statusLabel: confirmed ? '' : (o.status === 'DRAFT' ? 'סל שלא אושר – לא למסור' : 'בוטלה – לא למסור'), payState: ps.state, payLabel: ps.label, due: ps.due,
        phone: Util.phoneLocal(c.phone), phone2: Util.phoneLocal(c.phone2), wifeName: c.wifeName || '', city: c.city || '', street: c.street || '',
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
    }).filter(function (r) { return r.qty > 0; });
    return {
      sale: { id: sale.id, name: sale.name, distributionAtText: sum.distributionAtText || '', weighing: ['WEIGHTS_OPEN', 'COMPLETED'].indexOf(sale.status) >= 0 },
      generatedAtText: Time.fmt(Time.now()), onlyPaid: opts.pay === 'PAID_ANY', filters: opts, skippedPay: skippedPay, skippedWeights: skippedWeights,
      payFilters: PREP_PAY_FILTERS, weightFilters: PREP_WEIGHT_FILTERS, statusLabels: ORDER_STATUS_LABELS, stations: out, totals: totals, shapes: STATION_SHAPES,
      orderCount: Util.sum(out, function (s) { return s.orders.filter(function (o) { return o.status === 'CONFIRMED'; }).length; }), otherCount: Util.sum(out, function (s) { return s.orders.filter(function (o) { return o.status !== 'CONFIRMED'; }).length; }), skippedUnpaid: skippedUnpaid,
      unpaidIncluded: Util.sum(out, function (s) { return s.orders.filter(function (o) { return o.unpaid; }).length; }),
      missingOrders: missingOrders, missingCartons: missingCartons,
      stationOptions: stationList.map(function (s) { return { id: s.id, name: s.name, shape: s.shape }; }).filter(function (s) { return s.id; })
    };
  }

  /**
   * אקסל למפעל (בלי פרטי לקוחות): גיליון ראשון – סה"כ לכל סוג עוף; גיליון שני – לכל תחנה, כמה קרטונים מכל סוג.
   * מוצרים ביחידות (כבד) בעמודות נפרדות אחרי סה"כ הקרטונים, ולא נספרים כקרטונים. הזמנות מאושרות בלבד.
   */
  function factorySheets(saleId, opts) {
    var d = data(saleId, { pay: opts && opts.pay, weights: opts && opts.weights });
    var boxes = d.totals.filter(function (t) { return !t.unit; }), units = d.totals.filter(function (t) { return t.unit; });
    var total = Util.sum(boxes, function (t) { return t.qty; });
    var unitName = function (t) { return t.productName + ' (' + t.unitLabel + ')'; };
    var byType = [['סוג', 'כמות', 'נמכר לפי']]
      .concat(boxes.map(function (t) { return [t.productName, t.qty, 'קרטון']; }), [['סה"כ קרטונים', total, '']],
        units.map(function (t) { return [t.productName, t.qty, t.unitLabel]; }));
    var numOf = function (s) { var ss = s.id ? Db.get('SaleStations', s.id) : null, n = ss ? Labels.stationNumber(ss) : ''; return /^[1-9]\d*$/.test(n) ? Number(n) : n; };
    var byStation = [['מספר תחנה', 'תחנה'].concat(boxes.map(function (t) { return t.productName; }), ['סה"כ קרטונים'], units.map(unitName))];
    d.stations.forEach(function (s, i) {
      if (!d.totals.some(function (t) { return t.byStation[i]; })) return;
      byStation.push([numOf(s), s.name].concat(boxes.map(function (t) { return t.byStation[i] || ''; }),
        [Util.sum(boxes, function (t) { return t.byStation[i]; })], units.map(function (t) { return t.byStation[i] || ''; })));
    });
    byStation.push(['', 'סה"כ'].concat(boxes.map(function (t) { return t.qty; }), [total], units.map(function (t) { return t.qty; })));
    return {
      saleName: d.sale.name,
      sheets: [
        { name: 'לפי סוגי עופות', data: byType, boldHeader: true, boldRows: [boxes.length + 1], frozen: 1, rtl: true, widths: [32, 12, 16] },
        { name: 'לפי תחנות', data: byStation, boldHeader: true, boldRows: [byStation.length - 1], frozen: 1, rtl: true,
          widths: byStation[0].map(function (h, i) { return i === 1 ? 32 : Math.max(12, String(h).length + 3); }) }
      ]
    };
  }
  function factoryXlsx(actor, saleId, opts) {
    Util.assert(typeof Xlsx !== 'undefined', 'UNAVAILABLE', 'האקסל למפעל זמין רק באתר החדש');
    var f = factorySheets(saleId, opts);
    logPrint(actor, saleId, { kind: 'factory-xlsx' });
    return { filename: 'למפעל-' + f.saleName.replace(/[\\/:*?"<>|]/g, '') + '.xlsx', mime: XLSX_MIME, base64: Xlsx.toBase64(Xlsx.build(f.sheets)) };
  }

  /** רישום הפקת דוח ביומן (מי הפיק ומתי). */
  function logPrint(actor, saleId, p) {
    var sale = Sales.getOrThrow(saleId);
    Audit.log(actor, 'PREP_REPORT_PRINTED', 'Sale', sale.id, { kind: Util.str(p.kind, 20), station: Util.str(p.station, 80), product: Util.str(p.product, 80), saleId: sale.id }, null, sale.id);
    return { ok: true };
  }

  return { data: data, logPrint: logPrint, factorySheets: factorySheets, factoryXlsx: factoryXlsx };
})();
