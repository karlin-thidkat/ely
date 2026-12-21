/**
 * סיכום כספי של מכירה (קריאה בלבד – לא משנה הזמנות או תשלומים):
 * - מה נמכר בפועל לכל מוצר: ק"ג (משקל סופי; קרטון בלי משקל סופי – לפי המשקל המרבי, ומסומן) או יחידות; כולל הקופה.
 * - רווח לפי הכלל: profitPerKg ₪ לכל ק"ג ו-profitPerUnit ₪ לכל יחידה (הגדרות).
 * - השוואה לקובץ הספק (משלוחים מהחברה), שהמנהל מעלה: כמה ק"ג הגיעו ובכמה, ומה ההפרש.
 * - כמה נגבה ובאיזה אמצעי, כמה חייבים למנהל (חובות פתוחים במכירה), וכמה המנהל חייב (תשלום עודף / זיכויים פתוחים).
 */
var Finance = (function () {
  var r2 = function (x) { return Math.round((Number(x) || 0) * 100) / 100; };
  var r3 = function (x) { return Math.round((Number(x) || 0) * 1000) / 1000; };
  /** השוואת שמות מוצרים: בלי רווחים כפולים, גרשיים ומקפים. */
  function norm(s) { return String(s || '').replace(/["'״׳\-–]/g, ' ').replace(/\s+/g, ' ').trim(); }

  /** התאמה אוטומטית של שם מוצר בקובץ הספק למוצר במכירה: שם זהה, ואחרת – שם שמכיל את השני (הקצר ביותר). */
  function autoMatch(name, prods) {
    var n = norm(name);
    var same = prods.filter(function (p) { return norm(p.name) === n; });
    if (same.length) return same[0].id;
    var part = prods.filter(function (p) { var m = norm(p.name); return m && n && (m.indexOf(n) >= 0 || n.indexOf(m) >= 0); });
    part.sort(function (a, b) { return norm(a.name).length - norm(b.name).length; });
    return part.length === 1 ? part[0].id : '';
  }

  /** שמירת קובץ הספק אחרי תצוגה מקדימה. lines: [{station, product, cartons, kg, price, amount}]; map: {שם בקובץ: מזהה מוצר במכירה | ''}. */
  function saveSupplier(actor, p) {
    var sale = Sales.getOrThrow(Util.str(p.saleId, 64));
    var raw = Array.isArray(p.lines) ? p.lines.slice(0, 2000) : [];
    var lines = raw.map(function (l) {
      return {
        station: Util.str(l && l.station, 60), product: Util.str(l && l.product, 80),
        cartons: l && l.cartons !== '' && l.cartons != null && isFinite(Number(l.cartons)) ? Number(l.cartons) : null,
        kg: r3(l && l.kg), price: r2(l && l.price), amount: r2(l && l.amount)
      };
    }).filter(function (l) { return l.product && l.kg > 0; });
    Util.assert(lines.length, 'VALIDATION', 'לא נמצאו בקובץ שורות מוצרים עם משקל');
    var ids = {};
    Sales.products(sale.id).forEach(function (sp) { ids[sp.id] = 1; });
    var map = {};
    Object.keys(p.map || {}).slice(0, 200).forEach(function (k) { var v = Util.str(p.map[k], 64); map[Util.str(k, 80)] = ids[v] ? v : ''; });
    var data = { fileName: Util.str(p.fileName, 120), uploadedAt: Time.now(), by: actor.id, lines: lines, map: map };
    Db.update('Sales', sale.id, { supplier: data });
    Audit.log(actor, 'SUPPLIER_FILE_SAVED', 'Sale', sale.id, { fileName: data.fileName, lines: lines.length, kg: r3(Util.sum(lines, function (l) { return l.kg; })),
      amount: r2(Util.sum(lines, function (l) { return l.amount; })) }, null, sale.id);
    return summary(sale.id);
  }
  /** הוצאות המכירה (משגיח, הובלה וכו'): [{name, amount}] – מחליף את הרשימה כולה. */
  function saveExpenses(actor, p) {
    var sale = Sales.getOrThrow(Util.str(p.saleId, 64));
    var list = (Array.isArray(p.expenses) ? p.expenses : []).slice(0, 50).map(function (x) {
      return { name: Util.str(x && x.name, 80), amount: r2(x && x.amount) };
    }).filter(function (x) { return x.name || x.amount; });
    list.forEach(function (x) {
      Util.assert(x.name, 'VALIDATION', 'חסר שם להוצאה');
      Util.assert(x.amount >= 0 && x.amount < 10000000, 'VALIDATION', 'סכום לא תקין בהוצאה «' + x.name + '»');
    });
    Db.update('Sales', sale.id, { expenses: list });
    Audit.log(actor, 'SALE_EXPENSES_SAVED', 'Sale', sale.id, { expenses: list }, null, sale.id);
    return summary(sale.id);
  }
  function clearSupplier(actor, p) {
    var sale = Sales.getOrThrow(Util.str(p.saleId, 64));
    Db.update('Sales', sale.id, { supplier: null });
    Audit.log(actor, 'SUPPLIER_FILE_REMOVED', 'Sale', sale.id, null, null, sale.id);
    return summary(sale.id);
  }
  /** התאמה אוטומטית לתצוגה המקדימה (לפני השמירה). */
  function suggestMap(p) {
    var sale = Sales.getOrThrow(Util.str(p.saleId, 64));
    var prods = Sales.products(sale.id);
    var out = {};
    [].concat(p.names || []).slice(0, 200).forEach(function (n) { n = Util.str(n, 80); out[n] = autoMatch(n, prods); });
    return { map: out, products: prods.map(function (sp) { return { id: sp.id, name: sp.name, unit: Catalog.isUnit(sp) }; }) };
  }

  function summary(saleId) {
    var sale = Sales.getOrThrow(saleId);
    var perKg = Number(Settings.get('profitPerKg')), perUnit = Number(Settings.get('profitPerUnit'));
    if (!isFinite(perKg)) perKg = 0; if (!isFinite(perUnit)) perUnit = 0;
    var prods = Sales.products(sale.id);
    var byId = {}, rows = [];
    prods.forEach(function (sp) {
      var r = { id: sp.id, name: sp.name, unit: Catalog.isUnit(sp), unitLabel: sp.unitLabel || '', cartons: 0, kg: 0, kgAtMax: 0, cartonsAtMax: 0, units: 0,
        posKg: 0, posUnits: 0, revenue: 0, supplier: { kg: 0, cartons: 0, amount: 0, names: [] } };
      byId[sp.id] = r; rows.push(r);
    });
    var orders = Db.where('Orders', function (o) { return o.saleId === sale.id && o.status === 'CONFIRMED'; });
    var oid = {};
    orders.forEach(function (o) { oid[o.id] = o; });
    // קרטונים: משקל סופי; אחרת המשקל שהוזן; אחרת המשקל המרבי (מסומן «לפי משקל מרבי»)
    Db.where('OrderCartons', function (c) { return c.saleId === sale.id && c.status !== 'REMOVED' && oid[c.orderId]; }).forEach(function (c) {
      var r = byId[c.saleProductId];
      if (!r) return;
      if (c.unit) { r.units++; r.revenue += Number(c.finalAmount != null ? c.finalAmount : c.unitPrice) || 0; return; }
      r.cartons++;
      var w = c.finalWeightKg != null ? c.finalWeightKg : c.weightKg;
      if (w == null || c.weightSource === 'MAX_DEFAULT') { r.cartonsAtMax++; if (w == null) w = c.maxWeightKg || 0; r.kgAtMax += Number(w) || 0; }
      r.kg += Number(w) || 0;
      r.revenue += Number(c.finalAmount != null ? c.finalAmount : (Number(w) || 0) * (Number(c.pricePerKg) || 0)) || 0;
    });
    // קופה: מכירות ששולמו. הפריטים שם לפי מוצר הקטלוג – מתאימים לפי שם
    var byName = {};
    rows.forEach(function (r) { byName[norm(r.name)] = r; });
    var pos = Db.where('PosSales', function (x) { return x.saleId === sale.id && x.status === 'PAID'; });
    var posOther = { kg: 0, units: 0, amount: 0 };
    pos.forEach(function (x) {
      (x.items || []).forEach(function (l) {
        var r = byName[norm(l.name)] || (function () { var sp = prods.filter(function (s) { return s.productId === l.productId; })[0]; return sp ? byId[sp.id] : null; })();
        if (!r) { if (l.unit) posOther.units += l.qty || 0; else posOther.kg += l.weightKg || 0; posOther.amount += l.amount || 0; return; }
        if (l.unit) r.posUnits += l.qty || 0; else r.posKg += l.weightKg || 0;
        r.revenue += l.amount || 0;
      });
    });
    // קובץ הספק
    var sup = sale.supplier || null, supUnmatched = [], supTotals = { kg: 0, cartons: 0, amount: 0, cartonsMissing: 0, stations: {} };
    if (sup && sup.lines) {
      var agg = {};
      sup.lines.forEach(function (l) {
        supTotals.kg += l.kg; supTotals.amount += l.amount;
        if (l.cartons == null) supTotals.cartonsMissing++; else supTotals.cartons += l.cartons;
        var st = supTotals.stations[l.station] = supTotals.stations[l.station] || { kg: 0, amount: 0, cartons: 0 };
        st.kg += l.kg; st.amount += l.amount; st.cartons += l.cartons || 0;
        var a = agg[l.product] = agg[l.product] || { name: l.product, kg: 0, cartons: 0, amount: 0, price: l.price };
        a.kg += l.kg; a.cartons += l.cartons || 0; a.amount += l.amount;
      });
      Object.keys(agg).forEach(function (k) {
        var a = agg[k], pid = sup.map && Object.prototype.hasOwnProperty.call(sup.map, k) ? sup.map[k] : autoMatch(k, prods);
        var r = pid && byId[pid];
        if (!r) { supUnmatched.push({ name: a.name, kg: r3(a.kg), cartons: a.cartons, amount: r2(a.amount), price: a.price }); return; }
        r.supplier.kg += a.kg; r.supplier.cartons += a.cartons; r.supplier.amount += a.amount; r.supplier.names.push(a.name);
      });
    }
    var T = { kg: 0, units: 0, revenue: 0, profit: 0, supplierAmount: 0, supplierKg: 0, kgAtMax: 0 };
    rows.forEach(function (r) {
      var kgSold = r.kg + r.posKg, unitsSold = r.units + r.posUnits;
      r.kgSold = r3(kgSold); r.unitsSold = unitsSold;
      r.profit = r2(r.unit ? unitsSold * perUnit : kgSold * perKg);
      r.kg = r3(r.kg); r.posKg = r3(r.posKg); r.kgAtMax = r3(r.kgAtMax); r.revenue = r2(r.revenue);
      r.supplier.kg = r3(r.supplier.kg); r.supplier.amount = r2(r.supplier.amount);
      r.diffKg = r.unit || !r.supplier.kg ? null : r3(r.supplier.kg - kgSold);
      T.kg += r.unit ? 0 : kgSold; T.units += r.unit ? unitsSold : 0; T.revenue += r.revenue; T.profit += r.profit;
      T.supplierAmount += r.supplier.amount; T.supplierKg += r.supplier.kg; T.kgAtMax += r.kgAtMax;
    });
    rows = rows.filter(function (r) { return r.cartons || r.units || r.posKg || r.posUnits || r.supplier.kg; });
    // כמה נגבה, ובאיזה אמצעי
    var METHOD = { NEDARIM: 'אשראי / נדרים פלוס', TRANSFER: 'העברה בנקאית', CHECK: 'צ\'ק', CASH: 'מזומן', OTHER: 'אחר' };
    var paid = { NEDARIM: 0, TRANSFER: 0, CHECK: 0, CASH: 0, OTHER: 0 };
    Db.where('Payments', function (x) { return x.saleId === sale.id && x.status === 'SUCCESS' && CHARGE_TYPES.indexOf(x.type) >= 0 && oid[x.orderId]; }).forEach(function (x) {
      var pl = x.payload || {}, m = pl.manual && pl.method && paid.hasOwnProperty(pl.method) ? pl.method : 'NEDARIM';
      paid[m] += Number(x.amount) || 0;
    });
    var posPaid = r2(Util.sum(pos, function (x) { return x.paidAmount || 0; }));
    paid.NEDARIM += posPaid;
    var collected = Object.keys(METHOD).map(function (k) { return { key: k, label: METHOD[k], amount: r2(paid[k]) }; }).filter(function (x) { return x.amount; });
    // זיכוי שנוצל בהזמנות המכירה (כסף ששולם קודם, במכירה אחרת) ויתרות חוב ממכירות קודמות שנוספו
    var creditUsed = r2(Util.sum(orders, function (o) { return Math.max(0, o.creditApplied || 0); }));
    var debtCarried = r2(Util.sum(orders, function (o) { return Math.max(0, -(o.creditApplied || 0)); }));
    // חייבים לי: חובות פתוחים בהזמנות של המכירה
    var owed = Payments.linkMode() ? Debts.list().rows.filter(function (r) { return r.saleId === sale.id; }).map(function (r) {
      return { orderId: r.orderId, customerName: r.customerName, phone: r.phone, due: r.due, stageLabel: r.stageLabel };
    }) : [];
    // אני חייב: יתרות זיכוי שנוצרו במכירה (שילמו יותר מהסכום הסופי, הזמנה ששולמה ובוטלה) ועוד לא נוצלו.
    // תשלום עודף אחרי השקילה הופך לזיכוי אוטומטית, ולכן הוא כלול כאן.
    var credits = [];
    var custs = {};
    Db.where('Credits', function (c) { return c.saleId === sale.id && c.amount > 0 && ['EARNED', 'CANCELLED', 'ADJUST'].indexOf(c.kind) >= 0; })
      .forEach(function (c) { custs[c.customerId] = (custs[c.customerId] || 0) + c.amount; });
    Object.keys(custs).forEach(function (cid) {
      var bal = Payments.creditBalance(cid);
      if (bal > 0.009) {
        var c = Db.get('Customers', cid);
        credits.push({ customerId: cid, customerName: c ? Auth.displayName(c) : '', fromSale: r2(custs[cid]), balance: r2(bal), open: r2(Math.min(bal, custs[cid])) });
      }
    });
    var dups = Payments.creditCheck().rows.filter(function (r) { return r.saleId === sale.id && (r.kind === 'DUP_FIX' || r.kind === 'DUP'); })
      .map(function (r) { return { orderId: r.orderId, customerName: r.customerName, extra: r.extra, kindLabel: r.kind === 'DUP_FIX' ? 'נרשם פעמיים – אפשר לתקן בכלי «ביטול תשלומים כפולים»' : 'נרשם פעמיים – לתקן ידנית', text: r.text }; });
    // נציגי התחנות: סכום קבוע לכל הזמנה מאושרת (חלק מדמי ההזמנה שהלקוח שילם)
    var perOrder = Number(Settings.get('stationFeePerOrder'));
    if (!isFinite(perOrder)) perOrder = 0;
    var st = {};
    orders.forEach(function (o) {
      var k = o.stationId || '';
      if (!st[k]) { var ss = k ? Db.get('SaleStations', k) : null; st[k] = { name: ss ? ss.name : 'ללא תחנה', orders: 0 }; }
      st[k].orders++;
    });
    var stationPay = Object.keys(st).map(function (k) { return { name: st[k].name, orders: st[k].orders, amount: r2(st[k].orders * perOrder) }; })
      .sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
    var expenses = Array.isArray(sale.expenses) ? sale.expenses : [];
    var expensesTotal = r2(Util.sum(expenses, function (x) { return x.amount; }));
    // תשלומים שסומנו ידנית – לבדיקת אמצעי התשלום (נדרים / העברה / צ'ק / מזומן)
    var manualPays = Db.where('Payments', function (x) { return x.saleId === sale.id && x.status === 'SUCCESS' && CHARGE_TYPES.indexOf(x.type) >= 0 && x.payload && x.payload.manual && oid[x.orderId]; })
      .sort(function (a, b) { return a.createdAt - b.createdAt; })
      .map(function (x) { return { id: x.id, orderId: x.orderId, customerName: Auth.orderCustomerName(oid[x.orderId]), amount: x.amount, method: x.payload.method || 'NEDARIM',
        reference: x.payload.reference || x.payload.confirmation || '', createdAtText: Time.fmt(x.createdAt) }; });
    var owedTotal = r2(Util.sum(owed, function (x) { return x.due; }));
    var iOweTotal = r2(Util.sum(credits, function (x) { return x.open; }));
    return {
      sale: { id: sale.id, name: sale.name, phase: Sales.phase(sale) },
      settings: { profitPerKg: perKg, profitPerUnit: perUnit },
      products: rows,
      totals: { kg: r3(T.kg), units: T.units, revenue: r2(T.revenue), profit: r2(T.profit), kgAtMax: r3(T.kgAtMax), supplierAmount: r2(T.supplierAmount), supplierKg: r3(T.supplierKg),
        orders: orders.length, posSales: pos.length },
      posOther: { kg: r3(posOther.kg), units: posOther.units, amount: r2(posOther.amount) },
      supplier: sup ? { fileName: sup.fileName, uploadedAtText: Time.fmt(sup.uploadedAt), lines: sup.lines.length, kg: r3(supTotals.kg), amount: r2(supTotals.amount),
        cartons: supTotals.cartons, cartonsMissing: supTotals.cartonsMissing, unmatched: supUnmatched,
        stations: Object.keys(supTotals.stations).map(function (k) { var s = supTotals.stations[k]; return { name: k, kg: r3(s.kg), cartons: s.cartons, amount: r2(s.amount) }; }) } : null,
      collected: collected, collectedTotal: r2(Util.sum(collected, function (x) { return x.amount; })), posPaid: posPaid, creditUsed: creditUsed, debtCarried: debtCarried,
      owed: owed, owedTotal: owedTotal,
      supplierMap: sup && sup.map ? sup.map : {},
      stationFeePerOrder: perOrder, stations: stationPay, stationsTotal: r2(Util.sum(stationPay, function (x) { return x.amount; })),
      expenses: expenses, expensesTotal: expensesTotal, profitAfterExpenses: r2(T.profit - expensesTotal), manualPayments: manualPays,
      credits: credits, dups: dups, iOweTotal: iOweTotal
    };
  }

  return { summary: summary, saveSupplier: saveSupplier, saveExpenses: saveExpenses, clearSupplier: clearSupplier, suggestMap: suggestMap, _autoMatch: autoMatch };
})();
