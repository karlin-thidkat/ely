/**
 * «מה נשאר לעשות» – רשימת השלבים של מכירה למנהל, מסגירת ההזמנות ועד סיום המכירה.
 * המצב מחושב מהנתונים ומיומן הפעולות (הדפסות והורדות). אין כאן שליחה או שינוי של הזמנות.
 *   state: done | open (לטיפול) | stale (נעשה, ומאז השתנו הזמנות) | wait (עוד לא הגיע הזמן)
 * שלב שנעשה מחוץ למערכת – המנהל מסמן ידנית (Sales.todoMarks: { key: זמן }).
 */
var Todo = (function () {
  var MANUAL = { factory: 1, labels: 1, reps: 1, units: 1, supplier: 1 };

  function list(s, counts) {
    var ph = Sales.phase(s), now = Time.now();
    if ((ph !== 'closed' && ph !== 'weights') || !counts.confirmed) return [];
    var marks = s.todoMarks || {}, out = [];
    var orders = {};
    Db.where('Orders', function (o) { return o.saleId === s.id; }).forEach(function (o) { orders[o.id] = o; });
    var cartons = Db.where('OrderCartons', function (c) { return c.saleId === s.id; });
    var live = cartons.filter(function (c) { return c.status !== 'REMOVED' && (orders[c.orderId] || {}).status === 'CONFIRMED'; });
    var logs = Db.where('AuditLog', function (r) { return r.saleId === s.id && (r.action === 'PREP_REPORT_PRINTED' || r.action === 'LABELS_PRINTED'); });
    var last = function (fn) { return logs.reduce(function (t, r) { return fn(r.details || {}, r.action) && r.ts > t ? r.ts : t; }, 0); };
    /** בכמה הזמנות נוספו או ירדו קרטונים מאז הרגע הנתון. */
    var changed = function (ts, fn) {
      var ids = {};
      cartons.forEach(function (c) { if ((c.createdAt > ts || (c.status === 'REMOVED' && c.updatedAt > ts)) && fn(c)) ids[c.orderId] = true; });
      return ids;
    };
    var add = function (key, title, state, detail, extra) {
      var it = { key: key, title: title, state: state, detail: detail || '', manual: !!MANUAL[key], marked: !!marks[key] };
      Object.keys(extra || {}).forEach(function (k) { it[k] = extra[k]; });
      out.push(it);
    };
    /** שלב הדפסה שמורכב מכמה חלקים (תחנות / מוצרים): parts = [{ name, ts, has(carton) }] */
    var printStep = function (key, title, parts, tab, todoText) {
      if (!parts.length) return;
      parts.forEach(function (p) { p.ts = Math.max(p.ts, marks[key] || 0); });
      var left = parts.filter(function (p) { return !p.ts; });
      if (left.length) return add(key, title, 'open', left.length === parts.length ? todoText : 'נשאר: ' + left.map(function (p) { return p.name; }).join(', '), { tab: tab });
      var ids = {}, first = Math.min.apply(null, parts.map(function (p) { return p.ts; }));
      parts.forEach(function (p) { Object.keys(changed(p.ts, p.has)).forEach(function (id) { ids[id] = true; }); });
      var n = Object.keys(ids).length;
      add(key, title, n ? 'stale' : 'done', n ? (n === 1 ? 'הזמנה אחת השתנתה' : n + ' הזמנות השתנו') + ' מאז ' + Time.fmt(first) : Time.fmt(Math.max.apply(null, parts.map(function (p) { return p.ts; }))), { tab: tab });
    };

    var prods = {}, stations = {};
    live.forEach(function (c) {
      prods[c.saleProductId] = prods[c.saleProductId] || { id: c.saleProductId, name: c.productName, unit: !!c.unit, stations: {} };
      var st = orders[c.orderId].stationId || '';
      stations[st] = true; prods[c.saleProductId].stations[st] = true;
    });
    var prodList = Object.keys(prods).map(function (k) { var p = prods[k], sp = Db.get('SaleProducts', k); if (sp) { p.name = sp.name; p.unit = Catalog.isUnit(sp); } return p; });
    var stationName = function (id) { var x = id ? Db.get('SaleStations', id) : null; return x ? x.name : 'ללא תחנה'; };
    var inStation = function (id) { return function (c) { return ((orders[c.orderId] || {}).stationId || '') === id; }; };

    add('close', 'ההזמנות נסגרו', 'done', Time.fmt(s.closedAt || s.closeAt));
    printStep('factory', 'דוח או אקסל למפעל', [{ name: '', ts: last(function (d, a) { return a === 'PREP_REPORT_PRINTED' && (d.kind === 'factory' || d.kind === 'factory-xlsx'); }), has: function () { return true; } }], 'reports', 'עוד לא ירד');
    printStep('labels', 'מדבקות', prodList.map(function (p) {
      return { name: p.name, has: function (c) { return c.saleProductId === p.id; },
        ts: last(function (d, a) { return a === 'LABELS_PRINTED' && (d.product === 'הכול' || d.product === p.name || (d.product === 'כל הקרטונים' && !p.unit)); }) };
    }), 'labels', 'עוד לא הודפסו');
    printStep('reps', 'דוחות נציגים', Object.keys(stations).map(function (id) {
      var name = stationName(id);
      return { name: name, has: inStation(id), ts: last(function (d, a) { return a === 'PREP_REPORT_PRINTED' && (d.kind === 'stations' || (d.kind === 'station' && d.station === name)); }) };
    }), 'reports', 'עוד לא ירדו');
    var unitParts = [], units = prodList.filter(function (p) { return p.unit; });
    units.forEach(function (p) {
      Object.keys(p.stations).forEach(function (id) {
        var name = stationName(id), here = inStation(id);
        unitParts.push({ name: (units.length > 1 ? p.name + ' – ' : '') + name, has: function (c) { return c.saleProductId === p.id && here(c); },
          ts: last(function (d, a) { return a === 'PREP_REPORT_PRINTED' && d.product === p.name && (d.kind === 'stations-unit' || (d.kind === 'station-unit' && d.station === name)); }) });
      });
    });
    printStep('units', 'דוחות ' + units.map(function (p) { return p.name; }).join(', ') + ' לנציגים', unitParts, 'reports', 'עוד לא ירדו');

    var weightsDone = false;
    if (ph === 'closed') add('weights', 'משקלים', 'wait', s.weightsOpenAt ? 'ייפתחו ללקוחות ' + Time.fmtLong(s.weightsOpenAt) : '');
    else {
      weightsDone = !counts.missingWeights && !counts.weightsOpen && !counts.disputes;
      add('weights', 'משקלים', weightsDone ? 'done' : 'open', counts.disputes ? counts.disputes + ' לקוחות דיווחו שהמשקל לא תואם' : counts.missingWeights ? 'חסר משקל ב-' + counts.missingWeights + ' הזמנות' : counts.weightsOpen ? counts.weightsOpen + ' הזמנות שהלקוח עוד לא אישר בהן' : 'כל המשקלים הוזנו',
        { tab: 'orders', filter: counts.disputes ? 'DISPUTES' : counts.missingWeights ? 'MISSING_WEIGHTS' : 'OPEN' });
    }
    var owing = counts.awaitingPayment + counts.paymentCheck + counts.chargeFailed;
    if (Cards.isCard(s) && (counts.cardOpen || !weightsDone)) { owing += counts.cardOpen; add('payments', 'חיוב הכרטיסים', counts.cardOpen ? 'open' : 'wait', counts.cardOpen ? counts.cardOpen + ' הזמנות מחכות לטיפול שלכם' : 'אחרי שהלקוחות יאשרו', { tab: 'cards' }); }
    else if (!owing && !weightsDone && !Payments.prepayMode()) add('payments', 'תשלומים', 'wait', 'אחרי המשקלים');
    else add('payments', 'תשלומים', owing ? 'open' : 'done', owing ? owing + ' הזמנות שעוד לא נסגר בהן התשלום' : 'אין הזמנות שממתינות לתשלום',
      { tab: 'orders', filter: counts.awaitingPayment ? 'AWAITING_PAYMENT' : counts.paymentCheck ? 'PAYMENT_CHECK' : counts.chargeFailed ? 'CHARGE_FAILED' : '' });

    var past = !!s.distributionAt && now >= s.distributionAt;
    if (s.distributionAt) add('distribution', 'חלוקה', past ? 'done' : 'wait', Time.fmtLong(s.distributionAt));
    var sup = !!s.supplier || !!marks.supplier;
    add('supplier', 'קובץ החברה לסיכום הכספי', sup ? 'done' : past ? 'open' : 'wait', sup ? 'נקלט' : past ? 'עוד לא הועלה' : 'אחרי החלוקה', { tab: 'finance' });
    var ready = weightsDone && !owing;
    add('complete', 'סימון המכירה כהושלמה', ready ? 'open' : 'wait', ready ? 'הכול מוכן' : 'אחרי שכל המשקלים והתשלומים ייסגרו', { op: 'complete' });
    return out;
  }

  /** סימון ידני של שלב שנעשה מחוץ למערכת, או ביטול הסימון. */
  function mark(actor, saleId, key, done) {
    var s = Sales.getOrThrow(saleId);
    Util.assert(MANUAL[key] === 1, 'VALIDATION', 'את השלב הזה המערכת מעדכנת לבד');
    var m = {}, old = s.todoMarks || {};
    Object.keys(old).forEach(function (k) { if (k !== key) m[k] = old[k]; });
    if (done) m[key] = Time.now();
    Db.update('Sales', s.id, { todoMarks: m });
    Audit.log(actor, 'SALE_TODO_MARKED', 'Sale', s.id, { key: key, done: !!done }, null, s.id);
  }
  return { list: list, mark: mark };
})();
