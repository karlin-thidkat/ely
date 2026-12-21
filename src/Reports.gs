/**
 * קובץ דוח נפרד לכל מכירה (Google Sheets – ניתן להורדה כ-Excel).
 * מתעדכן במהלך המכירה (המשימה המתוזמנת בונה מחדש דוחות שסומנו כ"מלוכלכים") ונשאר זמין לאחריה.
 * הקובץ כולל שם (משפחה ואז פרטי) וטלפון ראשי של הלקוח, לצורכי חלוקה; אינו מכיל אסימוני אשראי.
 */
var Reports = (function () {
  var SHEETS = [
    'הזמנות ולקוחות', 'פירוט מוצרים וכמויות', 'ריכוז לפי תחנות', 'ריכוז לפי מוצרים',
    'תשלומים ותפיסות מסגרת', 'משקלים וחיובים סופיים', 'תקלות והיסטוריית פעולות', 'קופה – מכירות מזדמנות'
  ];

  function ensureFile(sale) {
    if (sale.reportFileId) {
      try { return SpreadsheetApp.openById(sale.reportFileId); } catch (e) { /* נוצר מחדש */ }
    }
    var ss = SpreadsheetApp.create('מכירה – ' + sale.name + ' (' + Time.fmtDate(sale.openAt) + ')');
    try {
      var folderId = Config.get('SALES_FOLDER_ID');
      if (folderId) DriveApp.getFileById(ss.getId()).moveTo(DriveApp.getFolderById(folderId));
    } catch (e) { /* ignore */ }
    try { ss.setSpreadsheetTimeZone(APP.TZ); } catch (e) { /* ignore */ }
    Db.update('Sales', sale.id, { reportFileId: ss.getId() });
    return ss;
  }

  function cell(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string' && v.charAt(0) === '=') return "'" + v;
    return v;
  }
  /**
   * סיכום מפורט בסוף גיליון: מספר שורות, סכומים של עמודות מספריות וספירה לפי ערכים (סטטוס, תחנה...).
   * spec: { only: פונקציה – אילו שורות נכללות, onlyLabel, sums: [עמודות], counts: [עמודות], extra: [[תווית, ערך]...] }
   */
  function summaryRows(header, rows, spec) {
    var w = header.length;
    var line = function (a, b, c) { var r = [a, b === undefined ? '' : b, c === undefined ? '' : c]; while (r.length < w) r.push(''); return r.slice(0, Math.max(w, 3)); };
    var inc = rows.filter(function (r) { return r && r.some(function (v) { return v !== '' && v != null; }); });
    var only = spec.only ? inc.filter(spec.only) : inc;
    var out = [line(''), line('סיכום')];
    out.push(line('מספר שורות', inc.length));
    if (spec.only) out.push(line(spec.onlyLabel, only.length));
    (spec.sums || []).forEach(function (i) {
      var s = 0, n = 0;
      only.forEach(function (r) { var v = Number(r[i]); if (r[i] !== '' && r[i] != null && isFinite(v)) { s += v; n++; } });
      out.push(line('סה"כ ' + header[i] + (spec.only ? ' (' + spec.onlyLabel + ')' : ''), Math.round(s * 100) / 100, n ? 'ממוצע: ' + Math.round(s / n * 100) / 100 : ''));
    });
    (spec.counts || []).forEach(function (i) {
      var m = {}, order = [];
      inc.forEach(function (r) { var k = r[i] == null ? '' : String(r[i]); if (k === '') return; if (!(k in m)) { m[k] = 0; order.push(k); } m[k]++; });
      if (!order.length) return;
      out.push(line('לפי ' + header[i] + ':'));
      order.sort(function (a, b) { return m[b] - m[a] || a.localeCompare(b, 'he'); }).forEach(function (k) { out.push(line('   ' + k, m[k])); });
    });
    (spec.extra || []).forEach(function (x) { out.push(line(x[0], x[1], x[2])); });
    return out;
  }

  function writeSheet(ss, name, header, rows, spec) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.clear();
    var sum = spec ? summaryRows(header, rows, spec) : [];
    var width = Math.max(header.length, sum.length ? sum[0].length : 0);
    var pad = function (r) { r = r.slice(); while (r.length < width) r.push(''); return r; };
    var data = [header].concat(rows, sum).map(function (r) { return pad(r).map(cell); });
    sh.getRange(1, 1, data.length, width).setValues(data);
    sh.getRange(1, 1, 1, header.length).setFontWeight('bold').setBackground('#f3e8d8');
    if (sum.length) sh.getRange(rows.length + 3, 1, 1, width).setFontWeight('bold').setBackground('#f3e8d8');
    sh.setFrozenRows(1);
    try { sh.setRightToLeft(true); } catch (e) { /* ignore */ }
  }

  function build(saleId) {
    var sale = Sales.getOrThrow(saleId);
    var ss = ensureFile(sale);
    var stations = {};
    Sales.stations(saleId).forEach(function (s) { stations[s.id] = s.name; });
    var cat = Orders.catalog(saleId);
    var orders = Db.where('Orders', function (o) { return o.saleId === saleId && o.status !== 'DRAFT'; });
    var orderIds = {}, NM = {}, PH = {};
    orders.forEach(function (o) { orderIds[o.id] = o; NM[o.id] = Auth.orderCustomerName(o); PH[o.id] = Auth.orderCustomerPhone(o); });
    var nm = function (id) { return NM[id] || ''; }, ph = function (id) { return PH[id] || ''; };
    orders.sort(function (a, b) { return nm(a.id).localeCompare(nm(b.id), 'he'); });

    // מוצרים שנמכרים ביחידות (כבד וכו'): עמודה לכל מוצר, אחרי הקרטונים – כדי שבסיכום יופיע כמה קרטונים וכמה מכל מוצר כזה
    var unitProds = Object.keys(cat.prods).map(function (k) { return cat.prods[k]; }).filter(function (p) { return Catalog.isUnit(p); })
      .sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
    var U = unitProds.length, sh = function (i) { return i + U; };
    writeSheet(ss, SHEETS[0],
      ['מזהה הזמנה', 'מזהה לקוח', 'שם לקוח (משפחה פרטי)', 'טלפון', 'תחנה', 'סטטוס', 'קרטונים']
        .concat(unitProds.map(function (p) { return p.name + ' (' + (p.unitLabel || 'יחידות') + ')'; }))
        .concat(['סכום משוער', 'סכום מרבי', 'מסגרת פעילה', 'דמי הזמנה', 'מועד אישור', 'סטטוס משקלים', 'סכום סופי', 'נגבה', 'זוכה', 'סטטוס תשלום']),
      orders.map(function (o) {
        // רק קרטונים: מוצר שנמכר ביחידות (כבד וכו') לא נספר כקרטון
        var cartons = 0, units = {};
        (o.items || []).forEach(function (i) { if (Catalog.isUnit(cat.prods[i.saleProductId])) units[i.saleProductId] = (units[i.saleProductId] || 0) + i.qty; else cartons += i.qty; });
        return [o.id, o.customerId, nm(o.id), ph(o.id), stations[o.stationId] || '', ORDER_STATUS_LABELS[o.status] || o.status, cartons]
          .concat(unitProds.map(function (p) { return units[p.id] || 0; }))
          .concat([o.estimatedTotal, o.maxTotal, o.holdTotal, o.orderFee, Time.fmt(o.confirmedAt), WEIGHTS_STATUS_LABELS[o.weightsStatus || ''],
            o.finalAmount, o.chargedAmount, o.refundedAmount, PAYMENT_STATUS_LABELS[o.paymentStatus || ''] || o.paymentStatus]);
      }),
      { only: function (r) { return r[5] === ORDER_STATUS_LABELS.CONFIRMED; }, onlyLabel: 'הזמנות מאושרות',
        sums: [6].concat(unitProds.map(function (p, i) { return 7 + i; })).concat([7, 8, 9, 10, 13, 14, 15].map(sh)), counts: [5, 4, sh(12), sh(16)] });

    var detail = [];
    var byProduct = {};
    orders.filter(function (o) { return o.status === 'CONFIRMED'; }).forEach(function (o) {
      (o.items || []).forEach(function (i) {
        var p = cat.prods[i.saleProductId] || {};
        var ct = cat.cts[p.saleCartonTypeId] || {};
        if (Catalog.isUnit(p)) {
          detail.push([o.id, nm(o.id), ph(o.id), stations[o.stationId] || '', p.name, 'יחידות' + (p.unitLabel ? ' (' + p.unitLabel + ')' : ''), i.qty,
            p.unitPrice + ' ליחידה', '', Util.money(i.qty * p.unitPrice)]);
          byProduct[p.id] = byProduct[p.id] || { name: p.name, ct: 'יחידות', price: p.unitPrice + ' ליחידה', qty: 0, orders: {} };
        } else {
          detail.push([o.id, nm(o.id), ph(o.id), stations[o.stationId] || '', p.name, ct.name, i.qty, p.pricePerKg, ct.maxWeightKg,
            Util.money(i.qty * Util.money(ct.maxWeightKg * p.pricePerKg))]);
          byProduct[p.id] = byProduct[p.id] || { name: p.name, ct: ct.name, price: p.pricePerKg, qty: 0, orders: {} };
        }
        byProduct[p.id].qty += i.qty; byProduct[p.id].orders[o.id] = 1;
      });
    });
    writeSheet(ss, SHEETS[1], ['הזמנה', 'לקוח', 'טלפון', 'תחנה', 'מוצר', 'סוג קרטון / יחידות', 'כמות', 'מחיר (לק"ג / ליחידה)', 'משקל מרבי לקרטון', 'סכום מרבי'], detail,
      { sums: [6, 9], counts: [4, 3] });
    // ריכוז לפי תחנות: לכל תחנה – שורה לכל לקוח ומוצר (לחלוקה), ואחריהן סה"כ לתחנה לפי מוצר
    var stationRows = [];
    var byStationCust = {};
    orders.filter(function (o) { return o.status === 'CONFIRMED'; }).forEach(function (o) {
      var st = stations[o.stationId] || '';
      (byStationCust[st] = byStationCust[st] || []).push(o);
    });
    Object.keys(byStationCust).sort(function (a, b) { return a.localeCompare(b, 'he'); }).forEach(function (st) {
      var stOrders = byStationCust[st].sort(function (a, b) { return nm(a.id).localeCompare(nm(b.id), 'he'); });
      var totals = {}, totalOrder = [], stCartons = 0;
      stOrders.forEach(function (o) {
        (o.items || []).forEach(function (i) {
          var p = cat.prods[i.saleProductId] || {};
          stationRows.push([st, nm(o.id), ph(o.id), p.name, i.qty]);
          if (totals[p.name] === undefined) { totals[p.name] = 0; totalOrder.push(p.name); }
          totals[p.name] += i.qty;
          stCartons += i.qty;
        });
      });
      totalOrder.forEach(function (name) { stationRows.push([st, 'סה"כ לתחנה', '', name, totals[name]]); });
      stationRows.push([st, 'סה"כ פריטים בתחנה (' + (stOrders.length === 1 ? 'הזמנה אחת' : stOrders.length + ' הזמנות') + ')', '', '', stCartons]);
      stationRows.push(['', '', '', '', '']);
    });
    var stExtra = [['סה"כ תחנות', Object.keys(byStationCust).length]];
    Object.keys(byStationCust).sort(function (a, b) { return a.localeCompare(b, 'he'); }).forEach(function (st) {
      var q = 0; byStationCust[st].forEach(function (o) { (o.items || []).forEach(function (i) { q += i.qty; }); });
      stExtra.push(['   ' + (st || 'ללא תחנה'), byStationCust[st].length + ' הזמנות', q + ' פריטים']);
    });
    writeSheet(ss, SHEETS[2], ['תחנה', 'לקוח', 'טלפון', 'מוצר', 'כמות'], stationRows,
      { only: function (r) { return r[1] && String(r[1]).indexOf('סה"כ') !== 0; }, onlyLabel: 'שורות לקוח', sums: [4], counts: [3], extra: stExtra });

    var cartonsAll = Db.where('OrderCartons', function (c) { return c.saleId === saleId && c.status !== 'REMOVED'; });
    var weightByProduct = {};
    cartonsAll.forEach(function (c) { if (c.finalWeightKg != null) weightByProduct[c.saleProductId] = (weightByProduct[c.saleProductId] || 0) + c.finalWeightKg; });
    writeSheet(ss, SHEETS[3], ['מוצר', 'סוג קרטון / יחידות', 'מחיר', 'סה"כ כמות', 'מספר הזמנות', 'סה"כ משקל סופי (ק"ג)'],
      Object.keys(byProduct).map(function (k) { var x = byProduct[k]; return [x.name, x.ct, x.price, x.qty, Object.keys(x.orders).length, Util.kg(weightByProduct[k] || 0)]; }),
      { sums: [3, 5], extra: [['מספר מוצרים', Object.keys(byProduct).length], ['הזמנות מאושרות', orders.filter(function (o) { return o.status === 'CONFIRMED'; }).length]] });

    var pays = Payments.listForSale(saleId);
    var holds = Db.where('Holds', function (h) { return h.saleId === saleId; });
    var payRows = pays.map(function (p) {
      return [p.createdAtText, p.id, p.orderId, nm(p.orderId) || p.customerName, ph(p.orderId), p.typeLabel, p.amount, p.statusLabel, p.transactionId, p.approvalNumber, p.responseCode, p.responseText];
    });
    var posReceipts = Pos.receiptRows(saleId);
    if (posReceipts.length) {
      payRows.push(['', '', '', '', '', '', '', '', '', '', '', '']);
      payRows.push(['תקבולי קופה', 'עסקה', '', 'לקוח', 'טלפון', 'סוג', 'סכום', 'סטטוס', '', 'מספר אישור', '', 'אופן האישור']);
      posReceipts.forEach(function (r) { payRows.push(r); });
    }
    payRows.push(['', '', '', '', '', '', '', '', '', '', '', '']);
    payRows.push(['תפיסות מסגרת', 'מזהה', 'הזמנה', '', '', 'סכום', 'נוצל', 'שוחרר', 'יתרה', 'סטטוס', 'מספר אישור', '']);
    holds.forEach(function (h) {
      payRows.push(['', h.id, h.orderId, nm(h.orderId), ph(h.orderId), h.amount, h.used, h.released,
        Util.money(h.amount - h.used - h.released), h.status, h.approvalNumber, '']);
    });
    var payExtra = [['מספר פעולות תשלום', pays.length]], pg = {}, pgo = [];
    pays.forEach(function (p) { var k = p.typeLabel + ' – ' + p.statusLabel; if (!pg[k]) { pg[k] = { n: 0, s: 0 }; pgo.push(k); } pg[k].n++; pg[k].s += Number(p.amount) || 0; });
    pgo.forEach(function (k) { payExtra.push(['   ' + k, pg[k].n + ' פעולות', 'סכום: ' + Util.money(pg[k].s)]); });
    if (posReceipts.length) payExtra.push(['תקבולי קופה', posReceipts.length, 'סכום: ' + Util.money(posReceipts.reduce(function (t, r) { return t + (Number(r[6]) || 0); }, 0))]);
    if (holds.length) payExtra.push(['תפיסות מסגרת', holds.length, 'סכום: ' + Util.money(holds.reduce(function (t, h) { return t + (Number(h.amount) || 0); }, 0)) + ' · נוצל: ' + Util.money(holds.reduce(function (t, h) { return t + (Number(h.used) || 0); }, 0))]);
    writeSheet(ss, SHEETS[4], ['מועד', 'מזהה פעולה', 'הזמנה', 'לקוח', 'טלפון', 'סוג', 'סכום', 'סטטוס', 'מספר עסקה', 'מספר אישור', 'קוד תשובה', 'תיאור'], payRows, { extra: payExtra });

    writeSheet(ss, SHEETS[5], ['הזמנה', 'לקוח', 'טלפון', 'מוצר', 'קרטון #', 'משקל מרבי', 'משקל שהוזן', 'משקל סופי', 'מקור המשקל', 'מחיר לק"ג', 'סכום', 'סטטוס', 'מועד נעילה'],
      cartonsAll.sort(function (a, b) { return String(a.orderId).localeCompare(b.orderId) || a.seq - b.seq; }).map(function (c) {
        return [c.orderId, nm(c.orderId), ph(c.orderId), c.productName, c.seq, c.maxWeightKg, c.weightKg, c.finalWeightKg,
          WEIGHT_SOURCE_LABELS[c.weightSource] || '', c.unit ? (c.unitPrice != null ? c.unitPrice + ' ליחידה' : '') : c.pricePerKg, c.finalAmount, c.status, Time.fmt(c.lockedAt)];
      }),
      { sums: [5, 6, 7, 10], counts: [3, 8, 11], extra: [['קרטונים בלי משקל סופי', cartonsAll.filter(function (c) { return !c.unit && c.finalWeightKg == null; }).length], ['הזמנות עם קרטונים', Object.keys(cartonsAll.reduce(function (m, c) { m[c.orderId] = 1; return m; }, {})).length]] });

    writeSheet(ss, SHEETS[7], ['מועד', 'מספר עסקה', 'סטטוס', 'בוצע ע"י', 'לקוח', 'טלפון', 'מוצר', 'כמות / משקל', 'מחיר', 'סכום שורה', 'סה"כ עסקה', 'שולם', 'מספר אישור', 'מועד תשלום', 'סיבת ביטול'],
      Pos.reportRows(saleId), { sums: [9], counts: [2, 3, 6] });

    var logRows = [];
    Db.where('Alerts', function (a) { return a.saleId === saleId || orderIds[a.entityId]; }).forEach(function (a) {
      logRows.push([a.ts, Time.fmt(a.ts), 'תקלה', a.kind, a.entity, a.entityId, '', a.message, a.acknowledged ? 'טופל' : 'פתוח']);
    });
    Db.where('AuditLog', function (r) { return r.saleId === saleId || orderIds[r.entityId]; }).forEach(function (r) {
      logRows.push([r.ts, Time.fmt(r.ts), 'פעולה', r.action, r.entity, r.entityId, r.actorId + ' (' + r.actorRole + ')', JSON.stringify(r.details || '').slice(0, 1000), r.opId]);
    });
    logRows.sort(function (a, b) { return b[0] - a[0]; });
    writeSheet(ss, SHEETS[6], ['מועד', 'סוג רשומה', 'פעולה/תקלה', 'ישות', 'מזהה', 'מבצע', 'פרטים', 'מזהה פעולה/סטטוס'],
      logRows.map(function (r) { return r.slice(1); }), { counts: [1, 2] });

    ['Sheet1', 'גיליון1'].forEach(function (n) { var s = ss.getSheetByName(n); if (s && ss.getSheets().length > 1) ss.deleteSheet(s); });
    Db.update('Sales', saleId, { reportDirty: false, reportBuiltAt: Time.now() });
    return { fileId: ss.getId(), url: 'https://docs.google.com/spreadsheets/d/' + ss.getId() + '/edit' };
  }

  /** הורדת הדוח כקובץ Excel (xlsx) – מוחזר כ-base64 לדפדפן. */
  function download(saleId) {
    var sale = Sales.getOrThrow(saleId);
    var info = Util.withLock(function () {
      var s = Sales.getOrThrow(saleId);
      if (s.reportDirty || !s.reportFileId) return build(saleId);
      return { fileId: s.reportFileId };
    });
    var resp = UrlFetchApp.fetch('https://docs.google.com/spreadsheets/d/' + info.fileId + '/export?format=xlsx', {
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
    });
    Util.assert(resp.getResponseCode() === 200, 'EXPORT', 'הייצוא ל-Excel נכשל');
    return {
      filename: 'מכירה-' + sale.name.replace(/[\\/:*?"<>|]/g, '') + '.xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      base64: Utilities.base64Encode(resp.getBlob().getBytes())
    };
  }

  return { build: build, download: download, SHEETS: SHEETS };
})();
