/**
 * קופה למכירות מזדמנות (סחורה שנותרה / מכירה שאינה חלק מהזמנה רגילה).
 * - עסקה = רשומה נפרדת (PosSales), לא משנה הזמנות קיימות. משויכת למכירה כדי להיכלל בדוח המכירה.
 * - התשלום: בדף המאובטח של נדרים פלוס (קישור עם סכום נעול ו«קופה XXXXXXXX» בשדה «עבור»). פרטי אשראי לא עוברים במערכת.
 *   נדרים פלוס מחוברת למערכת רק בקישור לתשלום + עדכון עסקאות (Webhook) – אין חיוב ישיר מתוך מסך הניהול.
 * - «שולמה» רק אחרי אישור מנדרים: עדכון חתום (Webhook), או המנהל רושם את מספר האישור מנדרים.
 * - סטטוסים: PENDING ממתינה לתשלום · PAID שולמה · FAILED נכשלה · CANCELLED בוטלה (לפני תשלום) · REFUNDED בוטלה אחרי תשלום (הוחזר בנדרים).
 * - עסקה לא נמחקת. כל שינוי ביומן. יצירה עם מפתח חד-פעמי מהטופס – רענון או שליחה חוזרת לא יוצרים עסקה כפולה.
 */
var POS_STATUS_LABELS = { PENDING: 'ממתינה לתשלום', PAID: 'שולמה', FAILED: 'נכשלה', CANCELLED: 'בוטלה', REFUNDED: 'בוטלה אחרי תשלום (הוחזר)' };

var Pos = (function () {
  function ref(pos) { return String(pos.id).replace(/^[a-z]+_/, '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase(); }
  function nameOf(id) { var c = id ? Db.get('Customers', id) : null; return c ? Auth.displayName(c) : ''; }
  /** דמי התחנה לעסקה (מההגדרות; ברירת מחדל ₪3). */
  function stationFee() { var n = Number(Settings.get('posStationFee')); return isFinite(n) && n > 0 ? Util.money(n) : 0; }

  /** קטלוג לקופה: מוצרים פעילים ומחירם, ומכירות לשיוך (האחרונה ראשונה). */
  function setup() {
    var products = Db.where('Products', function (p) { return p.active; })
      .sort(function (a, b) { return (a.sortOrder || 0) - (b.sortOrder || 0) || String(a.name).localeCompare(String(b.name), 'he'); })
      .map(function (p) {
        var unit = Catalog.isUnit(p);
        return { id: p.id, name: p.name, unit: unit, price: unit ? p.unitPrice : p.pricePerKg, unitLabel: unit ? (p.unitLabel || 'יחידה') : 'ק"ג' };
      });
    var sales = Db.where('Sales', function (s) { return s.status !== 'DRAFT'; })
      .sort(function (a, b) { return (b.openAt || 0) - (a.openAt || 0); })
      .map(function (s) { return { id: s.id, name: s.name }; });
    return { products: products, sales: sales, payByLink: Payments.linkMode(), stationFee: stationFee() };
  }

  function linesOf(items) {
    Util.assert(Array.isArray(items) && items.length > 0 && items.length <= 50, 'VALIDATION', 'יש לבחור לפחות מוצר אחד');
    return items.map(function (it) {
      var p = Db.get('Products', Util.str(it && it.productId, 64));
      Util.assert(p && p.active, 'VALIDATION', 'מוצר לא נמצא או לא פעיל');
      var unit = Catalog.isUnit(p);
      var price = Util.money(unit ? p.unitPrice : p.pricePerKg);
      Util.assert(price > 0, 'VALIDATION', 'למוצר «' + p.name + '» אין מחיר בקטלוג');
      if (unit) {
        var q = Number(it.qty);
        Util.assert(isFinite(q) && q >= 1 && q <= 999 && Math.floor(q) === q, 'VALIDATION', 'כמות לא תקינה עבור «' + p.name + '» (מספר שלם)');
        return { productId: p.id, name: p.name, unit: true, unitLabel: p.unitLabel || 'יחידה', qty: q, price: price, amount: Util.money(q * price) };
      }
      var w = Number(it.weightKg);
      Util.assert(isFinite(w) && w > 0 && w <= 500, 'VALIDATION', 'משקל לא תקין עבור «' + p.name + '» (ק"ג)');
      w = Util.kg(w);
      return { productId: p.id, name: p.name, unit: false, weightKg: w, price: price, amount: Util.money(w * price) };
    });
  }

  /**
   * p: { opKey, saleId, items:[{productId, qty | weightKg}], customerId? | customerFirstName? + customerLastName?, customerPhone?, note?, stationFee? }
   * דמי התחנה: מתווספים כברירת מחדל (stationFee !== false), פעם אחת לעסקה – הסכום נקבע כאן בשרת ונשמר בעסקה.
   */
  function create(actor, p) {
    var opKey = Util.str(p.opKey, 64);
    Util.assert(/^[A-Za-z0-9_-]{8,64}$/.test(opKey), 'VALIDATION', 'חסר מפתח עסקה – רעננו את הדף ונסו שוב');
    var existing = Db.first('PosSales', function (x) { return x.opKey === opKey; });
    if (existing) return view(existing);                                   // שליחה חוזרת / רענון – אותה עסקה
    Util.assert(Payments.linkMode(), 'STATE', 'הקופה פועלת עם קישור התשלום של נדרים פלוס – יש להגדיר אותו במסך ההגדרות');
    var sale = Sales.getOrThrow(Util.str(p.saleId, 64));
    var lines = linesOf(p.items);
    var fee = p.stationFee === false || p.stationFee === 'false' ? 0 : stationFee();
    var total = Util.money(Util.sum(lines, function (l) { return l.amount; }) + fee);
    Util.assert(total > 0 && total <= 100000, 'VALIDATION', 'סכום העסקה לא תקין');
    var customerId = Util.str(p.customerId, 64), customerName = '', customerPhone = '', first = '', last = '';
    if (customerId) {
      var c = Db.getOrThrow('Customers', customerId, 'הלקוח לא נמצא');
      first = Auth.firstNameOf(c); last = Auth.lastNameOf(c); customerName = Auth.displayName(c); customerPhone = Util.phoneLocal(c.phone);
    } else {
      first = Util.str(p.customerFirstName, 40); last = Util.str(p.customerLastName, 60);
      Util.assert(!!first === !!last, 'VALIDATION', 'ללקוח יש להזין גם שם פרטי וגם שם משפחה');
      customerName = (last + ' ' + first).trim();
      customerPhone = Util.phoneLocal(Util.str(p.customerPhone, 20));
      if (customerPhone) Util.assert(/^\+?[0-9]{9,15}$/.test(customerPhone.replace(/[\s\-]/g, '')), 'VALIDATION', 'מספר הטלפון לא תקין');
    }
    var needs = {}, spOf = {};
    lines.forEach(function (l) {
      var sp = Stock.saleProductFor(sale.id, l.productId);
      if (sp) { needs[sp.id] = (needs[sp.id] || 0) + (l.unit ? l.qty : l.weightKg); spOf[l.productId] = sp.id; }
    });
    Stock.take(actor, sale.id, needs, null, true);   // בדיקה בלבד – חסר מלאי → שגיאה לפני שנוצרת עסקה
    var row = Db.insert('PosSales', {
      opKey: opKey, saleId: sale.id, status: 'PENDING', items: lines, fee: fee, total: total, customerId: customerId,
      customerName: customerName, customerFirstName: first, customerLastName: last, customerPhone: customerPhone, note: Util.str(p.note, 300), createdBy: actor.id
    });
    Audit.log(actor, 'POS_CREATED', 'PosSale', row.id, { total: total, fee: fee, lines: lines.length, saleId: sale.id, ref: ref(row) }, null, sale.id);
    Stock.take(actor, sale.id, needs, { posRef: ref(row), customerName: customerName });
    return view(row);
  }

  function payUrl(pos) {
    var base = String(Settings.get('paymentLinkUrl') || '').trim();
    if (!base || pos.status !== 'PENDING') return '';
    var q = [
      ['Amount', String(pos.total)], ['AmountLock', '1'], ['ClientName', pos.customerFirstName || pos.customerLastName ? ((pos.customerFirstName || '') + ' ' + (pos.customerLastName || '')).trim() : (pos.customerName || '')], ['Phone', pos.customerPhone || ''],
      ['comment', 'קופה ' + ref(pos)], ['Avour', 'קופה ' + ref(pos)], ['AvourLock', '1'],
      ['OnlyShekel', '1'], ['OnlyNormal', '1'], ['PaymentLock', '1'], ['HideParameters', '1']
    ].filter(function (kv) { return kv[1] !== ''; }).map(function (kv) { return kv[0] + '=' + encodeURIComponent(kv[1]); }).join('&');
    return base + (base.indexOf('?') >= 0 ? '&' : '?') + q;
  }

  function view(x) {
    var sale = Sales.get(x.saleId) || {};
    return {
      id: x.id, ref: ref(x), status: x.status, statusLabel: POS_STATUS_LABELS[x.status] || x.status, items: x.items || [], total: x.total,
      fee: x.fee || 0, subtotal: Util.money(x.total - (x.fee || 0)),
      saleId: x.saleId, saleName: sale.name || '', customerId: x.customerId || '', customerName: x.customerName || '', customerPhone: Util.phoneLocal(x.customerPhone),
      note: x.note || '', createdAt: x.createdAt, createdAtText: Time.fmt(x.createdAt), createdByName: nameOf(x.createdBy),
      paidAmount: x.paidAmount || 0, paidAtText: Time.fmt(x.paidAt), confirmation: x.confirmation || '', paymentSource: x.paymentSource || '',
      paymentSourceLabel: x.paymentSource === 'NEDARIM_AUTO' ? 'אושר אוטומטית מנדרים פלוס' : (x.paymentSource === 'MANUAL' ? 'נרשם ידנית לפי מספר אישור מנדרים' : ''),
      cancelReason: x.cancelReason || '', cancelledAtText: Time.fmt(x.cancelledAt), cancelledByName: nameOf(x.cancelledBy),
      extraPayments: x.extraPayments || [], payUrl: payUrl(x)
    };
  }
  function get(id) { return view(Db.getOrThrow('PosSales', Util.str(id, 64), 'העסקה לא נמצאה')); }
  function list(p) {
    var saleId = Util.str(p && p.saleId, 64);
    return Db.where('PosSales', function (x) { return !saleId || x.saleId === saleId; })
      .sort(function (a, b) { return b.createdAt - a.createdAt; }).map(view);
  }

  /** מספר אישור שכבר נרשם – בהזמנה או בעסקת קופה אחרת. */
  function confirmationUsed(conf, exceptId) {
    return !!Payments.paymentByConfirmation(conf) || !!Db.first('PosSales', function (x) {
      return x.id !== exceptId && (x.confirmation === conf || (x.extraPayments || []).some(function (e) { return e.confirmation === conf; }));
    });
  }

  /** המנהל רושם תשלום שמופיע בנדרים פלוס – חובה מספר אישור, והסכום הוא סכום העסקה. */
  function markPaid(actor, p) {
    var x = Db.getOrThrow('PosSales', Util.str(p.id, 64), 'העסקה לא נמצאה');
    Util.assert(x.status === 'PENDING' || x.status === 'FAILED', 'STATE', 'אפשר לסמן תשלום רק לעסקה שממתינה לתשלום');
    var conf = Util.str(p.confirmation, 40);
    Util.assert(/^[0-9A-Za-z\-]{3,40}$/.test(conf), 'VALIDATION', 'יש להזין את מספר האישור של העסקה בנדרים פלוס');
    Util.assert(!confirmationUsed(conf, x.id), 'DUPLICATE', 'מספר האישור הזה כבר רשום במערכת – ייתכן שהתשלום כבר נקלט');
    Db.update('PosSales', x.id, { status: 'PAID', paidAmount: x.total, paidAt: Time.now(), confirmation: conf, paymentSource: 'MANUAL', paidBy: actor.id });
    Audit.log(actor, 'POS_PAID', 'PosSale', x.id, { total: x.total, confirmation: conf, source: 'MANUAL', saleId: x.saleId }, null, x.saleId);
    Sales.markDirty(x.saleId);
    return get(x.id);
  }

  /** תשלום מנדרים (Webhook חתום) עם «קופה XXXXXXXX». מחזיר null אם אין עסקה כזו. */
  function applyNedarim(txId, amount, posRef, info) {
    var x = Db.first('PosSales', function (r) { return ref(r) === posRef; });
    if (!x) return null;
    var sys = { id: 'nedarim', role: 'system' };
    var conf = info.confirmation || txId;
    if (x.transactionId === txId || (x.extraPayments || []).some(function (e) { return e.transactionId === txId; })) return { ok: true, duplicate: true };
    if (x.status === 'PAID' || x.status === 'REFUNDED' || x.status === 'CANCELLED') {
      // חיוב נוסף על עסקה שכבר שולמה / בוטלה – לא נרשם שוב; המנהל מחליט על החזר בנדרים
      var extra = (x.extraPayments || []).concat([{ transactionId: txId, confirmation: conf, amount: amount, at: Time.now() }]);
      Db.update('PosSales', x.id, { extraPayments: extra });
      Audit.log(sys, 'POS_EXTRA_PAYMENT', 'PosSale', x.id, { amount: amount, transactionId: txId, status: x.status, saleId: x.saleId }, null, x.saleId);
      Alerts.raise('POS_DUPLICATE', 'התקבל תשלום נוסף בנדרים פלוס על עסקת קופה ' + ref(x) + ' שכבר ' + (x.status === 'PAID' ? 'שולמה' : 'בוטלה') + ': ' +
        Util.fmtMoney(amount) + '. התשלום לא נרשם שוב – יש לבדוק ולהחזיר בנדרים פלוס אם זה חיוב כפול.', 'PosSale', x.id, info, x.saleId);
      return { ok: true, matched: true, extra: true };
    }
    if (amount < x.total - 0.009) {
      Db.update('PosSales', x.id, { extraPayments: (x.extraPayments || []).concat([{ transactionId: txId, confirmation: conf, amount: amount, at: Time.now() }]) });
      Alerts.raise('POS_PARTIAL', 'עסקת קופה ' + ref(x) + ': התקבל בנדרים ' + Util.fmtMoney(amount) + ' במקום ' + Util.fmtMoney(x.total) + '. העסקה לא סומנה כשולמה – יש לבדוק.', 'PosSale', x.id, info, x.saleId);
      return { ok: true, matched: true, partial: true };
    }
    Db.update('PosSales', x.id, { status: 'PAID', paidAmount: amount, paidAt: Time.now(), confirmation: conf, transactionId: txId, paymentSource: 'NEDARIM_AUTO' });
    Audit.log(sys, 'POS_PAID', 'PosSale', x.id, { total: x.total, amount: amount, transactionId: txId, source: 'NEDARIM_AUTO', saleId: x.saleId }, null, x.saleId);
    if (amount > x.total + 0.009) Alerts.raise('POS_OVERPAID', 'עסקת קופה ' + ref(x) + ': שולם ' + Util.fmtMoney(amount) + ' במקום ' + Util.fmtMoney(x.total) + '.', 'PosSale', x.id, info, x.saleId);
    Sales.markDirty(x.saleId);
    return { ok: true, matched: true, posId: x.id };
  }

  /** שינוי סטטוס ע"י המנהל: fail (התשלום נכשל) · retry (חזרה להמתנה) · cancel (לפני תשלום) · refund (אחרי תשלום – הוחזר בנדרים). */
  function setStatus(actor, p) {
    var x = Db.getOrThrow('PosSales', Util.str(p.id, 64), 'העסקה לא נמצאה');
    var op = String(p.op || ''), reason = Util.str(p.reason, 300);
    var to, action;
    if (op === 'fail') { Util.assert(x.status === 'PENDING', 'STATE', 'רק עסקה שממתינה לתשלום'); to = 'FAILED'; action = 'POS_FAILED'; }
    else if (op === 'retry') { Util.assert(x.status === 'FAILED', 'STATE', 'רק עסקה שנכשלה'); to = 'PENDING'; action = 'POS_RETRY'; }
    else if (op === 'cancel') {
      Util.assert(x.status === 'PENDING' || x.status === 'FAILED', 'STATE', 'עסקה ששולמה לא מבטלים כאן – יש להחזיר בנדרים פלוס ולסמן «בוטלה אחרי תשלום»');
      Util.assert(reason, 'VALIDATION', 'יש לכתוב סיבת ביטול'); to = 'CANCELLED'; action = 'POS_CANCELLED';
    } else if (op === 'refund') {
      Util.assert(x.status === 'PAID', 'STATE', 'רק עסקה ששולמה');
      Util.assert(reason, 'VALIDATION', 'יש לכתוב סיבה ופרטי ההחזר בנדרים פלוס'); to = 'REFUNDED'; action = 'POS_REFUNDED';
    } else throw new AppError('VALIDATION', 'פעולה לא מוכרת');
    var patch = { status: to };
    if (to === 'CANCELLED' || to === 'REFUNDED') { patch.cancelledAt = Time.now(); patch.cancelledBy = actor.id; patch.cancelReason = reason; }
    Db.update('PosSales', x.id, patch);
    if ((to === 'CANCELLED' || to === 'REFUNDED') && !x.stockReturned) {   // הסחורה חוזרת למלאי
      (x.items || []).forEach(function (l) {
        var sp = Stock.saleProductFor(x.saleId, l.productId);
        if (sp) Stock.adjust(actor, x.saleId, sp.id, l.unit ? l.qty : l.weightKg, { posRef: ref(x), customerName: x.customerName, note: to === 'CANCELLED' ? 'עסקת קופה בוטלה' : 'החזר בקופה' });
      });
      Db.update('PosSales', x.id, { stockReturned: true });
    }
    Audit.log(actor, action, 'PosSale', x.id, { from: x.status, to: to, reason: reason, total: x.total, saleId: x.saleId }, null, x.saleId);
    Sales.markDirty(x.saleId);
    return get(x.id);
  }

  /** שורות לדוח המכירה (גיליון «קופה»). */
  function reportRows(saleId) {
    var out = [];
    list({ saleId: saleId }).slice().reverse().forEach(function (x) {
      x.items.forEach(function (l, i) {
        out.push([i ? '' : x.createdAtText, i ? '' : x.ref, i ? '' : x.statusLabel, i ? '' : x.createdByName, i ? '' : x.customerName, i ? '' : x.customerPhone,
          l.name, l.unit ? l.qty + ' × ' + l.unitLabel : l.weightKg + ' ק"ג', l.price, l.amount, i ? '' : x.total,
          i ? '' : (x.status === 'PAID' || x.status === 'REFUNDED' ? x.paidAmount : 0), i ? '' : x.confirmation, i ? '' : x.paidAtText, i ? '' : x.cancelReason]);
      });
      if (x.fee) out.push(['', '', '', '', '', '', 'דמי תחנה', '', '', x.fee, '', '', '', '', '']);
    });
    return out;
  }

  /** תקבולים בקופה (עסקאות ששולמו) – לגיליון התשלומים בדוח המכירה. */
  function receiptRows(saleId) {
    return list({ saleId: saleId }).filter(function (x) { return x.status === 'PAID' || x.status === 'REFUNDED'; }).reverse().map(function (x) {
      return [x.paidAtText, x.ref, 'קופה', x.customerName, x.customerPhone, x.status === 'REFUNDED' ? 'קופה – הוחזר' : 'קופה', x.paidAmount, x.statusLabel, '', x.confirmation, '', x.paymentSourceLabel];
    });
  }

  return { receiptRows: receiptRows, stationFee: stationFee, setup: setup, create: create, get: get, list: list, markPaid: markPaid, applyNedarim: applyNedarim, setStatus: setStatus, reportRows: reportRows, ref: ref };
})();
