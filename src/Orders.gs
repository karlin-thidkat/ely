/**
 * סל קניות והזמנות.
 * - סל = טיוטה (draftItems) שנשמרת בשרת ללא סליקה. טיוטה לעולם אינה הופכת להזמנה אוטומטית.
 * - «אישור הזמנה» → תפיסת מסגרת ב-Cardcom לפי הסכום המרבי → רק לאחר אימות שרת-לשרת ההזמנה מאושרת.
 * - עריכת הזמנה מאושרת: הגדלה = תפיסה נוספת (נכנסת לתוקף רק לאחר אישור Cardcom), הקטנה = שחרור.
 */
var ORDER_STATUS_LABELS = { DRAFT: 'טיוטה (לא אושרה)', CONFIRMED: 'מאושרת', CANCELLED: 'בוטלה' };
var WEIGHTS_STATUS_LABELS = { '': '—', OPEN: 'ממתין להזנת משקלים', FINISHED: 'המשקלים אושרו', DEFAULTED: 'חויב אוטומטית (יום רביעי)' };
var PAYMENT_STATUS_LABELS = {
  '': '—', HELD: 'מסגרת נתפסה', RELEASED: 'המסגרת שוחררה', CHARGING: 'בתהליך חיוב', CHARGED: 'שולם',
  CHARGE_FAILED: 'החיוב נכשל – נדרש עדכון אמצעי תשלום', CHARGE_PENDING: 'ממתין לאימות חיוב',
  PAY_LATER: 'ייגבה לאחר עדכון המשקלים', AWAITING_PAYMENT: 'ממתין לתשלום', PREPAID: 'שולם מראש (לפי משקל מרבי)',
  PAYMENT_CHECK: 'בבדיקת התשלום מראש',
  CARD_READY: 'המשקל אושר, ממתין לחיוב', CARD_DECLINED: 'הכרטיס סורב', CARD_UNSURE: 'החיוב בבדיקה',
  CARRIED: 'היתרה הועברה לתשלום בהזמנה הבאה',
  CREDITED: 'הסכום הועבר לזיכוי'
};

var Orders = (function () {
  function catalog(saleId) {
    var cts = {}, prods = {};
    Sales.cartonTypes(saleId).forEach(function (c) { cts[c.id] = c; });
    Sales.products(saleId).forEach(function (p) { prods[p.id] = p; });
    return { cts: cts, prods: prods };
  }

  function forCustomerSale(saleId, customerId) {
    return Db.first('Orders', function (o) { return o.saleId === saleId && o.customerId === customerId; });
  }
  function getOwned(user, orderId) {
    var o = Db.get('Orders', orderId);
    Util.assert(o && o.customerId === user.id, 'NOT_FOUND', 'ההזמנה לא נמצאה');
    return o;
  }

  /**
   * אחרי שנרשם תשלום (גבייה מראש, לפני השקילה) הלקוח יכול רק להוסיף: לא להפחית כמויות ולא לבטל.
   * שינוי אחר – דרך המנהל.
   */
  function paidLock(order) {
    return !!order && order.status === 'CONFIRMED' && order.finalAmount == null && Payments.linkMode() && Payments.chargedTotal(order.id) > 0;
  }
  var PAID_LOCK_MSG = 'ההזמנה כבר שולמה – אפשר רק להוסיף מוצרים. להפחתה או לביטול יש לפנות אלינו.';
  function assertOnlyAdds(order, items) {
    if (!paidLock(order)) return;
    var want = {};
    items.forEach(function (i) { want[i.saleProductId] = i.qty; });
    (order.items || []).forEach(function (i) {
      Util.assert((want[i.saleProductId] || 0) >= i.qty, 'PAID_LOCKED', PAID_LOCK_MSG);
    });
  }
  /** תשלומים שנקלטו (לתצוגה ללקוח – «התשלום התקבל»). */
  function paymentsSummary(order) {
    var list = Db.where('Payments', function (p) { return p.orderId === order.id && p.status === 'SUCCESS' && CHARGE_TYPES.indexOf(p.type) >= 0; })
      .sort(function (a, b) { return a.createdAt - b.createdAt; });
    return list.map(function (p) { return { amount: p.amount, atText: Time.fmt(p.createdAt) }; });
  }

  function normalizeItems(items) {
    var m = {}, order = [];
    (Array.isArray(items) ? items : []).forEach(function (it) {
      if (!it) return;
      var id = Util.str(it.saleProductId, 64);
      var q = Math.floor(Number(it.qty));
      if (!id || !(q > 0)) return;
      if (m[id] === undefined) { m[id] = 0; order.push(id); }
      m[id] += q;
    });
    return order.map(function (k) { return { saleProductId: k, qty: m[k] }; });
  }

  function validateItems(sale, items, existing, cat, isAdmin) {
    var maxQ = Number(Settings.get('maxCartonsPerProduct')) || 30;
    var ex = {};
    (existing || []).forEach(function (i) { ex[i.saleProductId] = i.qty; });
    items.forEach(function (it) {
      var p = cat.prods[it.saleProductId];
      Util.assert(p && p.saleId === sale.id, 'VALIDATION', 'מוצר לא קיים במכירה');
      if (!p.active && !isAdmin) {
        Util.assert((ex[p.id] || 0) >= it.qty, 'VALIDATION', 'המוצר "' + p.name + '" אינו זמין עוד; ניתן רק להקטין את הכמות');
      }
      var unit = Catalog.isUnit(p);
      if (!unit) {
        var ct = cat.cts[p.saleCartonTypeId];
        Util.assert(ct && ct.maxWeightKg > 0, 'VALIDATION', 'חסרה הגדרת קרטון למוצר ' + p.name);
      }
      Util.assert(it.qty <= maxQ, 'VALIDATION', 'כמות מרבית למוצר היא ' + maxQ + (unit ? ' יחידות' : ' קרטונים'));
    });
  }

  /**
   * חישוב סכומים. סכום מרבי = לכל קרטון: משקל מרבי לסוג הקרטון × מחיר לק"ג, בתוספת דמי הזמנה.
   */
  function calc(sale, items, cat) {
    cat = cat || catalog(sale.id);
    var lines = [], est = 0, max = 0, cartons = 0, units = 0;
    (items || []).forEach(function (it) {
      var p = cat.prods[it.saleProductId];
      if (!p) return;
      if (Catalog.isUnit(p)) {
        // יחידות במחיר קבוע: הסכום ידוע מראש (משוער = מרבי = סופי)
        var amt = Util.money(it.qty * p.unitPrice);
        lines.push({ saleProductId: p.id, name: p.name, qty: it.qty, unit: true, unitPrice: p.unitPrice, unitLabel: p.unitLabel || '',
          cartonTypeName: '', maxWeightKg: null, estWeightKg: null, pricePerKg: null, estAmount: amt, maxAmount: amt, active: p.active });
        est += amt; max += amt; units += it.qty;
        return;
      }
      var ct = cat.cts[p.saleCartonTypeId] || {};
      var maxW = Number(ct.maxWeightKg) || 0;
      var estW = Number(ct.estWeightKg) || maxW;
      var perCartonMax = Util.money(maxW * p.pricePerKg);
      var line = {
        saleProductId: p.id, name: p.name, qty: it.qty, cartonTypeName: ct.name || '', maxWeightKg: maxW, estWeightKg: estW,
        pricePerKg: p.pricePerKg, estAmount: Util.money(it.qty * estW * p.pricePerKg), maxAmount: Util.money(it.qty * perCartonMax),
        active: p.active
      };
      est += line.estAmount; max += line.maxAmount; cartons += it.qty;
      lines.push(line);
    });
    var fee = lines.length ? (Number(sale.orderFee) || 0) : 0;
    return { lines: lines, cartons: cartons, units: units, count: cartons + units, fee: fee, estTotal: Util.money(est + fee), maxTotal: Util.money(max + fee) };
  }

  function validStation(saleId, stationId) {
    var s = stationId ? Db.get('SaleStations', stationId) : null;
    return !!(s && s.saleId === saleId && s.active);
  }
  /** התחנה במכירה שמתאימה לתחנה הקבועה של הלקוח (מהפרטים האישיים). null – אין ללקוח תחנה, או שהיא לא פעילה במכירה. */
  function saleStationFor(saleId, customer) {
    var st = Auth.stationOf(customer);
    return st ? Db.first('SaleStations', function (s) { return s.saleId === saleId && s.stationId === st.id && s.active; }) : null;
  }
  /** התחנה של הלקוח במכירה: של ההזמנה (כולל שינוי שעוד לא אושר), ואם אין – התחנה הקבועה מהפרטים האישיים. */
  function myStation(sale, user, order) {
    var id = order && (order.draftStationId || order.stationId);
    return (id && Db.get('SaleStations', id)) || saleStationFor(sale.id, user);
  }
  /** מועד החלוקה כפי שהלקוח צריך לראות: לפי התחנה שלו. */
  function myDistributionText(sale, user, order) {
    return Time.fmtLong(Sales.stationDistributionAt(sale, myStation(sale, user, order)));
  }
  /**
   * תחנה קבועה: ללקוח שיש לו תחנה בפרטים האישיים, ההזמנה תמיד לתחנה הזו (מה שנשלח מהדפדפן לא משנה).
   * מחזיר את מזהה התחנה במכירה, או '' ללקוח ותיק בלי תחנה (אז נשארת הבחירה בהזמנה).
   */
  function fixedStation(sale, customer) {
    var st = Auth.stationOf(customer);
    if (!st) return '';
    var ss = saleStationFor(sale.id, customer);
    Util.assert(ss, 'STATION_NOT_IN_SALE', 'תחנת החלוקה שלך (' + st.name + ') לא פעילה במכירה הזו. אפשר לבחור תחנה אחרת ב«הפרופיל שלי», או לפנות אלינו.');
    return ss.id;
  }
  /** הלקוח החליף תחנה בפרטים האישיים: ההזמנות שלו במכירות שעדיין פתוחות עוברות לתחנה החדשה. */
  function applyProfileStation(customer, actor) {
    Db.where('Orders', function (o) { return o.customerId === customer.id && (o.status === 'CONFIRMED' || o.status === 'DRAFT'); }).forEach(function (o) {
      var sale = Sales.get(o.saleId);
      if (!sale || Sales.phase(sale) !== 'open') return;
      var ss = saleStationFor(sale.id, customer);
      if (!ss) return;
      if (o.status === 'CONFIRMED') {
        if (o.stationId === ss.id && !o.draftStationId) return;
        Db.update('Orders', o.id, { stationId: ss.id, draftStationId: '' });
        Audit.log(actor, 'ORDER_STATION_FROM_PROFILE', 'Order', o.id, { saleId: sale.id, before: o.stationId, after: ss.id }, null, sale.id);
        Sales.markDirty(sale.id);
      } else if (o.draftStationId !== ss.id) {
        Db.update('Orders', o.id, { draftStationId: ss.id });
      }
    });
  }

  function view(order, sale, cat) {
    cat = cat || catalog(sale.id);
    var ph = Sales.phase(sale);
    var isConfirmed = order.status === 'CONFIRMED';
    var working = order.draftItems != null ? order.draftItems : (isConfirmed ? order.items : []);
    var stationId = order.draftStationId || order.stationId || '';
    var st = order.stationId ? Db.get('SaleStations', order.stationId) : null;
    var pay = Payments.customerPay(order);
    return {
      id: order.id, saleId: order.saleId, status: order.status, statusLabel: ORDER_STATUS_LABELS[order.status] || order.status,
      items: working || [], stationId: stationId, confirmedItems: order.items || [], confirmedStationId: order.stationId || '',
      confirmedStationName: st ? st.name : '',
      hasPendingChanges: isConfirmed && (order.draftItems != null || !!order.draftStationId),
      working: calc(sale, working || [], cat),
      confirmed: isConfirmed ? calc(sale, order.items, cat) : null,
      holdTotal: order.holdTotal || 0, maxTotal: order.maxTotal || 0,
      canEdit: ph === 'open', phase: ph,
      confirmedAtText: Time.fmt(order.confirmedAt),
      weightsStatus: order.weightsStatus || '', weightsStatusLabel: WEIGHTS_STATUS_LABELS[order.weightsStatus || ''],
      finalAmount: order.finalAmount, chargedAmount: order.chargedAmount || 0,
      paymentStatus: order.paymentStatus || '', paymentStatusLabel: PAYMENT_STATUS_LABELS[order.paymentStatus || ''] || order.paymentStatus,
      due: (order.finalAmount != null || (isConfirmed && Payments.prepayMode() && !Cards.isCard(sale))) ? Payments.dueOf(order) : null,
      card: Cards.view(order, sale), payUrl: pay.payUrl, payWait: pay.payWait, payCheck: pay.payCheck,
      payDeadlineText: Unpaid.hasDeadline(order) && Unpaid.isUnpaid(order) ? Time.fmtLong(Unpaid.deadlineOf(order, sale)) : '',
      creditApplied: order.creditApplied || 0, creditEarned: order.creditEarned || 0,
      payPending: Payments.payPending(order), paidLock: paidLock(order), paid: paymentsSummary(order),
      orderRef: Payments.orderRef(order)
    };
  }

  function saveDraft(user, p) {
    var sale = Sales.getOrThrow(p.saleId);
    Util.assert(Sales.phase(sale) === 'open', 'SALE_CLOSED', 'המכירה אינה פתוחה לשינויים');
    var cat = catalog(sale.id);
    var items = normalizeItems(p.items);
    var stationId = fixedStation(sale, user) || Util.str(p.stationId, 64);
    if (stationId) Util.assert(validStation(sale.id, stationId), 'VALIDATION', 'תחנת חלוקה לא תקינה');
    var order = forCustomerSale(sale.id, user.id);
    validateItems(sale, items, order && order.status === 'CONFIRMED' ? order.items : [], cat, false);
    if (order) assertOnlyAdds(order, items);
    if (!order) {
      order = Db.insert('Orders', {
        saleId: sale.id, customerId: user.id, customerName: user.name, status: 'DRAFT', items: [], draftItems: items,
        draftStationId: stationId, chargedAmount: 0, holdTotal: 0, refundedAmount: 0, chargeRound: 0, retryAllowance: 0,
        weightsStatus: '', paymentStatus: ''
      });
    } else if (order.status === 'CONFIRMED') {
      var sameItems = Util.sameItems(items, order.items);
      order = Db.update('Orders', order.id, {
        draftItems: sameItems ? null : items,
        draftStationId: (stationId && stationId !== order.stationId) ? stationId : '',
        pendingOpId: ''   // שינוי הסל מבטל תהליך תשלום שטרם הושלם
      });
    } else {
      order = Db.update('Orders', order.id, { status: 'DRAFT', draftItems: items, draftStationId: stationId, customerName: user.name, pendingOpId: '' });
    }
    return view(order, sale, cat);
  }

  function discardChanges(user, p) {
    var order = getOwned(user, p.orderId);
    var sale = Sales.getOrThrow(order.saleId);
    Util.assert(Sales.phase(sale) === 'open', 'SALE_CLOSED', 'המכירה סגורה');
    if (order.status === 'CONFIRMED') order = Db.update('Orders', order.id, { draftItems: null, draftStationId: '', pendingOpId: '' });
    else order = Db.update('Orders', order.id, { draftItems: [], pendingOpId: '' });
    return view(order, sale);
  }

  /** «אישור הזמנה» / «אישור שינויים» */
  function confirm(user, p) {
    var sale = Sales.getOrThrow(p.saleId);
    var pause = Settings.confirmPause();
    Util.assert(!pause, 'CONFIRM_PAUSED', pause && pause.message);
    Util.assert(Sales.phase(sale) === 'open', 'SALE_CLOSED', 'המכירה סגורה – לא ניתן לאשר הזמנה');
    var order = forCustomerSale(sale.id, user.id);
    Util.assert(order && order.status !== 'CANCELLED', 'VALIDATION', 'הסל ריק');
    if (p.priceVersion !== undefined && p.priceVersion !== null) {
      Util.assert(Number(p.priceVersion) === Number(sale.priceVersion), 'PRICES_CHANGED', 'המחירים במכירה עודכנו. אנא בדקו את הסל ואשרו שוב.');
    }
    var cat = catalog(sale.id);
    var fixed = fixedStation(sale, user);
    if (order.status === 'CONFIRMED' && order.draftItems == null && !order.draftStationId && (!fixed || fixed === order.stationId)) {
      return { status: 'CONFIRMED', unchanged: true, order: view(order, sale, cat) };
    }
    var items = normalizeItems(order.draftItems != null ? order.draftItems : order.items);
    var stationId = fixed || order.draftStationId || order.stationId;
    Util.assert(items.length, 'VALIDATION', order.status === 'CONFIRMED' ? 'להסרת כל הפריטים יש להשתמש בביטול הזמנה' : 'הסל ריק');
    Util.assert(validStation(sale.id, stationId), 'VALIDATION', 'יש לבחור תחנת חלוקה');
    validateItems(sale, items, order.status === 'CONFIRMED' ? order.items : [], cat, false);
    assertOnlyAdds(order, items);
    var c = calc(sale, items, cat);
    var actor = { id: user.id, role: user.role };
    if (Cards.isCard(sale)) Cards.assertReady(order, user);

    if (order.status === 'DRAFT' && Payments.linkMode()) {
      // תשלום בקישור: ההזמנה מאושרת מיד, ללא תפיסת מסגרת. התשלום – לאחר אישור המשקלים.
      applyItems(order, sale, items, stationId, actor, true, cat);
      return { status: 'CONFIRMED', order: view(Db.get('Orders', order.id), sale, cat) };
    }
    if (order.status === 'DRAFT') {
      var co = Payments.startCheckout('HOLD', order, c.maxTotal, { items: items, stationId: stationId, maxTotal: c.maxTotal, priceVersion: sale.priceVersion }, actor);
      Db.update('Orders', order.id, { pendingOpId: co.opId });
      return { status: 'REDIRECT', redirectUrl: co.url, opId: co.opId, maxTotal: c.maxTotal };
    }
    return applyChangeWithHold(order, sale, items, stationId, actor, { allowRedirect: true, cat: cat });
  }

  /** שינוי הזמנה מאושרת עם התאמת תפיסת המסגרת. */
  function applyChangeWithHold(order, sale, items, stationId, actor, opts) {
    opts = opts || {};
    var cat = opts.cat || catalog(sale.id);
    var c = calc(sale, items, cat);
    var delta = Payments.linkMode() ? 0 : Util.money(c.maxTotal - (order.holdTotal || 0));
    var payload = { items: items, stationId: stationId, maxTotal: c.maxTotal };
    if (delta > 0) {
      var r = Payments.increaseHold(order, delta, payload, actor);
      if (!r.ok) {
        if (opts.allowRedirect) {
          var co = Payments.startCheckout('HOLD_INCREASE', order, delta, payload, actor);
          Db.update('Orders', order.id, { pendingOpId: co.opId });
          return { status: 'REDIRECT', redirectUrl: co.url, opId: co.opId, maxTotal: c.maxTotal, delta: delta };
        }
        throw new AppError('HOLD_FAILED', 'תפיסת המסגרת הנוספת (' + Util.fmtMoney(delta) + ') נכשלה – השינוי לא נשמר. ' + (r.message || ''));
      }
    } else if (delta < 0) {
      Payments.releaseHolds(Db.get('Orders', order.id), -delta, actor, 'ORDER_REDUCED');
    }
    applyItems(Db.get('Orders', order.id), sale, items, stationId, actor, false, cat);
    return { status: 'CONFIRMED', order: view(Db.get('Orders', order.id), sale, cat) };
  }

  function applyItems(order, sale, items, stationId, actor, isNew, cat, silent) {
    cat = cat || catalog(sale.id);
    var c = calc(sale, items, cat);
    var draftLeft = order.draftItems != null && !Util.sameItems(order.draftItems, items) && !isNew ? order.draftItems : null;
    Db.update('Orders', order.id, {
      status: 'CONFIRMED', items: items, stationId: stationId, draftItems: isNew ? null : draftLeft, draftStationId: '',
      maxTotal: c.maxTotal, estimatedTotal: c.estTotal, orderFee: c.fee,
      confirmedAt: order.confirmedAt || Time.now(), cancelledAt: null,
      payClockAt: order.status === 'CONFIRMED' ? (order.payClockAt || order.confirmedAt || Time.now()) : Time.now(),
      payRemindedAt: order.status === 'CONFIRMED' ? (order.payRemindedAt || 0) : 0, pendingOpId: '', paymentStatus: Payments.linkMode() ? 'PAY_LATER' : 'HELD', updatedBy: actor.id
    });
    syncCartons(Db.get('Orders', order.id), items, sale, cat);
    Payments.recalcHoldTotal(order.id);
    if (Payments.linkMode()) Payments.syncLinkOrder(order.id, actor);   // גבייה מראש: זיכוי קודם + יתרה לתשלום
    Audit.log(actor, isNew ? 'ORDER_CONFIRMED' : 'ORDER_CHANGED', 'Order', order.id,
      { saleId: sale.id, before: isNew ? null : order.items, after: items, stationId: stationId, maxTotal: c.maxTotal }, null, sale.id);
    Sales.markDirty(sale.id);
    if (!silent) Notify.orderConfirmed(Db.get('Orders', order.id), sale, c, !isNew);
  }

  /** הביטול האחרון של ההזמנה מיומן הפעולות, אם היה «לא שולמה במועד» – שם נשמרו המוצרים והכמויות. */
  function unpaidCancels(saleId) {
    var last = {};
    Db.where('AuditLog', function (a) { return a.action === 'ORDER_CANCELLED' && a.saleId === saleId; }).forEach(function (a) {
      if (!last[a.entityId] || a.ts >= last[a.entityId].ts) last[a.entityId] = a;
    });
    return Object.keys(last).map(function (k) { return last[k]; }).filter(function (a) {
      var o = Db.get('Orders', a.entityId);
      return o && o.status === 'CANCELLED' && a.details && a.details.reason === 'UNPAID' && (a.details.items || []).length;
    });
  }
  /** החזרת הזמנה שבוטלה כי לא שולמה, עם אותם מוצרים, כמויות ותחנה. בלי מייל (השולח: Unpaid.restore). */
  function restoreUnpaid(order, sale, items, actor) {
    var cat = catalog(sale.id);
    validateItems(sale, items, items, cat, true);
    Util.assert(validStation(sale.id, order.stationId), 'VALIDATION', 'התחנה של ההזמנה כבר לא פעילה במכירה');
    applyItems(order, sale, items, order.stationId, actor, false, cat, true);
    Db.update('Orders', order.id, { draftItems: null, draftStationId: '' });
    Audit.log(actor, 'ORDER_RESTORED', 'Order', order.id, { saleId: sale.id, items: items }, null, sale.id);
    return { order: Db.get('Orders', order.id), calc: calc(sale, items, cat) };
  }

  /** מסנכרן את שורות הקרטונים (קרטון = שורה) לכמויות בהזמנה. */
  function syncCartons(order, items, sale, cat) {
    cat = cat || catalog(sale.id);
    var existing = Db.where('OrderCartons', function (x) { return x.orderId === order.id && x.status !== 'REMOVED'; });
    var maxSeq = 0;
    Db.where('OrderCartons', function (x) { return x.orderId === order.id; }).forEach(function (x) { if (x.seq > maxSeq) maxSeq = x.seq; });
    var want = {};
    items.forEach(function (i) { want[i.saleProductId] = i.qty; });
    var byProd = {};
    existing.forEach(function (x) { (byProd[x.saleProductId] = byProd[x.saleProductId] || []).push(x); });
    var removes = [], adds = [];
    Object.keys(byProd).forEach(function (pid) {
      var have = byProd[pid];
      var extra = have.length - (want[pid] || 0);
      if (extra > 0) {
        have.sort(function (a, b) {
          var aw = a.weightKg != null ? 1 : 0, bw = b.weightKg != null ? 1 : 0;
          return aw - bw || b.seq - a.seq;   // קודם קרטונים ללא משקל, מהאחרון
        });
        have.slice(0, extra).forEach(function (x) {
          Util.assert(!x.lockedAt, 'LOCKED', 'לא ניתן להסיר קרטון שמשקלו כבר אושר');
          removes.push({ id: x.id, patch: { status: 'REMOVED' } });
        });
      }
    });
    Object.keys(want).forEach(function (pid) {
      var have = (byProd[pid] || []).length;
      var p = cat.prods[pid];
      var unit = Catalog.isUnit(p);
      var ct = cat.cts[p.saleCartonTypeId] || {};
      for (var i = have; i < want[pid]; i++) {
        adds.push({
          orderId: order.id, saleId: sale.id, customerId: order.customerId, saleProductId: pid, productName: p.name,
          cartonTypeName: unit ? (p.unitLabel || 'יחידה') : (ct.name || ''), seq: ++maxSeq, maxWeightKg: unit ? null : ct.maxWeightKg,
          unit: unit, status: 'ACTIVE'
        });
      }
    });
    Db.updateMany('OrderCartons', removes);
    Db.insertMany('OrderCartons', adds);
  }

  /** נקרא לאחר אימות שרת-לשרת של תפיסת מסגרת שבוצעה דרך דף התשלום. */
  function onHoldApproved(op, hold) {
    var order = Db.get('Orders', op.orderId);
    var sale = Sales.getOrThrow(order.saleId);
    var actor = { id: op.actorId || order.customerId, role: 'customer' };
    var valid = Sales.phase(sale) === 'open' && order.pendingOpId === op.id &&
      (op.type === 'HOLD' ? order.status === 'DRAFT' : order.status === 'CONFIRMED');
    if (!valid) {
      // המכירה נסגרה או שהסל שונה בזמן התשלום – לא נוצרת הזמנה; משחררים את המסגרת
      Payments.releaseHold(hold, null, Actor.system, 'STALE_CHECKOUT');
      Db.update('Payments', op.id, { status: 'VOIDED', responseText: 'בוטל: המכירה נסגרה או שהסל שונה לפני השלמת התשלום' });
      Audit.log(Actor.system, 'CHECKOUT_VOIDED', 'Order', order.id, { opId: op.id, saleId: sale.id }, op.id, sale.id);
      Payments.recalcHoldTotal(order.id);
      return { applied: false };
    }
    Payments.recalcHoldTotal(order.id);
    applyItems(Db.get('Orders', order.id), sale, op.payload.items, op.payload.stationId, actor, op.type === 'HOLD');
    return { applied: true };
  }

  function doCancel(order, sale, actor, reason, unpaidDeadline, station) {
    Payments.releaseHolds(order, null, actor, 'ORDER_CANCELLED');
    // תשלום בקישור: מה ששולם (וזיכוי שנוצל) עובר ליתרת הזיכוי של הלקוח
    var credited = Payments.creditBackOrder(Db.get('Orders', order.id), actor, reason === 'CUSTOMER' ? 'ביטול ע"י הלקוח' : reason === 'UNPAID' ? 'ביטול – לא התקבל תשלום במועד' : reason === 'STATION_MIN' ? 'ביטול – בתחנה לא הושלם מינימום הקרטונים' : 'ביטול ע"י המנהל');
    syncCartons(order, [], sale);
    Db.update('Orders', order.id, {
      status: 'CANCELLED', items: [], draftItems: null, draftStationId: '', cancelledAt: Time.now(),
      maxTotal: 0, estimatedTotal: 0, pendingOpId: '', paymentStatus: credited > 0 ? 'CREDITED' : 'RELEASED', weightsStatus: '', updatedBy: actor.id
    });
    Audit.log(actor, 'ORDER_CANCELLED', 'Order', order.id, { saleId: sale.id, reason: reason, items: order.items, credited: credited }, null, sale.id);
    Sales.markDirty(sale.id);
    Notify.orderCancelled(order, sale, credited, reason === 'UNPAID' ? unpaidDeadline : 0, station);
  }
  /** ביטול הזמנה בתחנה שלא הגיעה למינימום הקרטונים (StationMin.gs). */
  function cancelStationMin(order, sale, actor, station) { doCancel(order, sale, actor, 'STATION_MIN', 0, station); }
  /** ביטול הזמנה שלא שולמה עד המועד האחרון (Unpaid.gs). */
  function cancelUnpaid(order, sale, actor, deadline) { doCancel(order, sale, actor, 'UNPAID', deadline); }

  function cancel(user, p) {
    var order = getOwned(user, p.orderId);
    var sale = Sales.getOrThrow(order.saleId);
    Util.assert(Sales.phase(sale) === 'open', 'SALE_CLOSED', 'המכירה נסגרה – לא ניתן לבטל את ההזמנה');
    Util.assert(!paidLock(order), 'PAID_LOCKED', PAID_LOCK_MSG);
    if (order.status === 'CONFIRMED') doCancel(order, sale, { id: user.id, role: user.role }, 'CUSTOMER');
    else if (order.status === 'DRAFT') Db.update('Orders', order.id, { status: 'CANCELLED', draftItems: null, pendingOpId: '' });
    return view(Db.get('Orders', order.id), sale);
  }

  // ---------------- מנהל ----------------
  /**
   * הזמנה חדשה עבור לקוח רשום (מנהל), גם במכירה שנסגרה – עד פתיחת המשקלים, בתשלום בקישור בלבד.
   * טיוטה או הזמנה שבוטלה של אותו לקוח מוחלפות. להזמנה אין מועד אחרון ואין ביטול אוטומטי (payKeepAt).
   */
  function adminCreate(actor, p) {
    var sale = Sales.getOrThrow(p.saleId), phase = Sales.phase(sale);
    Util.assert(phase === 'open' || phase === 'closed', 'STATE', 'אפשר להוסיף הזמנה רק אחרי פתיחת המכירה ולפני פתיחת המשקלים');
    Util.assert(Payments.linkMode(), 'STATE', 'הוספת הזמנה על ידי המנהל פועלת רק בתשלום בקישור (נדרים פלוס)');
    var c = Db.getOrThrow('Customers', Util.str(p.customerId, 64), 'הלקוח לא נמצא');
    var order = forCustomerSale(sale.id, c.id);
    Util.assert(!order || order.status !== 'CONFIRMED', 'STATE', 'ללקוח כבר יש הזמנה מאושרת במכירה – יש לפתוח אותה ולערוך');
    var cat = catalog(sale.id), items = normalizeItems(p.items), stationId = Util.str(p.stationId, 64);
    Util.assert(items.length, 'VALIDATION', 'לא נבחרו מוצרים');
    Util.assert(validStation(sale.id, stationId), 'VALIDATION', 'יש לבחור תחנת חלוקה');
    validateItems(sale, items, [], cat, true);
    if (!order) {
      order = Db.insert('Orders', {
        saleId: sale.id, customerId: c.id, customerName: c.name, status: 'DRAFT', items: [], draftItems: items,
        draftStationId: stationId, chargedAmount: 0, holdTotal: 0, refundedAmount: 0, chargeRound: 0, retryAllowance: 0,
        weightsStatus: '', paymentStatus: ''
      });
    }
    applyItems(order, sale, items, stationId, actor, true, cat, true);
    order = Db.update('Orders', order.id, { payKeepAt: Time.now(), cardExempt: Cards.isCard(sale) && !Cards.saved(c.id) });
    Audit.log(actor, 'ADMIN_ORDER_CREATED', 'Order', order.id, { saleId: sale.id, items: items, stationId: stationId }, null, sale.id);
    Notify.orderConfirmed(order, sale, calc(sale, items, cat), false);
    return adminView(order.id);
  }

  function adminUpdate(actor, p) {
    var order = Db.getOrThrow('Orders', p.orderId, 'ההזמנה לא נמצאה');
    var sale = Sales.getOrThrow(order.saleId);
    Util.assert(Sales.phase(sale) !== 'completed', 'LOCKED', 'המכירה הושלמה');
    Util.assert(['FINISHED', 'DEFAULTED'].indexOf(order.weightsStatus) < 0, 'LOCKED', 'המשקלים בהזמנה זו כבר אושרו וחויבו – לא ניתן לערוך');
    if (p.adminNotes !== undefined) Db.update('Orders', order.id, { adminNotes: Util.str(p.adminNotes, 1000) });
    if (p.items === undefined && p.stationId === undefined) return adminView(order.id);
    Util.assert(order.status === 'CONFIRMED', 'STATE', 'ניתן לערוך רק הזמנה מאושרת');
    var cat = catalog(sale.id);
    var items = p.items === undefined ? order.items : normalizeItems(p.items);
    var stationId = p.stationId ? Util.str(p.stationId, 64) : order.stationId;
    Util.assert(validStation(sale.id, stationId) || stationId === order.stationId, 'VALIDATION', 'תחנת חלוקה לא תקינה');
    if (!items.length) {
      doCancel(order, sale, actor, 'ADMIN');
    } else {
      validateItems(sale, items, order.items, cat, true);
      applyChangeWithHold(order, sale, items, stationId, actor, { allowRedirect: false, cat: cat });
      // עריכת מנהל גוברת: שינויים שהלקוח לא אישר נמחקים, כדי שהלקוח יראה בדיוק את מה שבמייל ולא יחזיר את הישן באישור
      Db.update('Orders', order.id, { draftItems: null, draftStationId: '' });
    }
    Audit.log(actor, 'ADMIN_ORDER_EDIT', 'Order', order.id, { saleId: sale.id, before: { items: order.items, stationId: order.stationId }, after: { items: items, stationId: stationId } }, null, sale.id);
    return adminView(order.id);
  }

  /**
   * הוספת פריטים להזמנה שהמשקלים בה כבר אושרו (מנהל, תשלום בקישור בלבד) – גם במכירה שהושלמה.
   * - רק הוספה. הקרטונים החדשים נכנסים נעולים: מוצר ביחידות – במחיר הקבוע; מוצר במשקל – לפי המשקל המרבי
   *   (המנהל יכול אחר כך להזין משקל בפועל ב«הזנת משקלים חסרים», והסכום יחושב מחדש).
   * - הסכום הסופי מתעדכן, ולתשלום נשאר רק מה שנוסף (זיכוי שנוצר מההזמנה מקוזז קודם). ללקוח נשלחת בקשת תשלום.
   */
  function adminAddLocked(actor, p) {
    var order = Db.getOrThrow('Orders', Util.str(p.orderId, 64), 'ההזמנה לא נמצאה');
    Util.assert(Payments.linkMode(), 'STATE', 'הוספה להזמנה שנסגרה אפשרית רק בתשלום בקישור (נדרים פלוס)');
    Util.assert(order.status === 'CONFIRMED' && ['FINISHED', 'DEFAULTED'].indexOf(order.weightsStatus) >= 0 && order.finalAmount != null, 'STATE',
      'אפשר להוסיף כאן רק להזמנה שהמשקלים בה כבר אושרו. בהזמנה פתוחה – בכרטיס «עריכת הזמנה».');
    Util.assert(order.paymentStatus !== 'CHARGING', 'STATE', 'החיוב של ההזמנה עדיין בתהליך – נסו שוב בעוד רגע');
    var sale = Sales.getOrThrow(order.saleId);
    var cat = catalog(sale.id);
    var add = normalizeItems(p.items);
    // weighed: [{saleProductId, weightKg}] – מוצר במשקל, לפי משקל ידוע (גם 0.25 / 0.5 ק"ג): קרטון אחד במשקל הזה
    var weighed = (Array.isArray(p.weighed) ? p.weighed : []).filter(function (w) { return w && String(w.weightKg == null ? '' : w.weightKg).trim() !== ''; });
    Util.assert(add.length + weighed.length > 0, 'VALIDATION', 'לא נבחר אף פריט להוספה');
    Util.assert(weighed.length <= 50, 'VALIDATION', 'יותר מדי שורות');
    var maxQ = Number(Settings.get('maxCartonsPerProduct')) || 30;
    var cur = {};
    (order.items || []).forEach(function (i) { cur[i.saleProductId] = i.qty; });
    var maxSeq = 0;
    Db.where('OrderCartons', function (x) { return x.orderId === order.id; }).forEach(function (x) { if (x.seq > maxSeq) maxSeq = x.seq; });
    var now = Time.now(), inserts = [], lines = [], needs = {};
    var need = function (id, n) { needs[id] = (needs[id] || 0) + n; };
    add.forEach(function (it) {
      var pr = cat.prods[it.saleProductId];
      Util.assert(pr && pr.saleId === sale.id, 'VALIDATION', 'מוצר לא קיים במכירה');
      Util.assert((cur[pr.id] || 0) + it.qty <= maxQ, 'VALIDATION', 'כמות מרבית למוצר היא ' + maxQ);
      var unit = Catalog.isUnit(pr);
      var ct = unit ? null : cat.cts[pr.saleCartonTypeId];
      Util.assert(unit || (ct && ct.maxWeightKg > 0), 'VALIDATION', 'חסרה הגדרת קרטון למוצר ' + pr.name);
      for (var i = 0; i < it.qty; i++) {
        var row = {
          orderId: order.id, saleId: sale.id, customerId: order.customerId, saleProductId: pr.id, productName: pr.name,
          cartonTypeName: unit ? (pr.unitLabel || 'יחידה') : (ct.name || ''), seq: ++maxSeq, maxWeightKg: unit ? null : ct.maxWeightKg,
          unit: unit, status: 'LOCKED', lockedAt: now, addedAfterLock: true
        };
        if (unit) { row.unitPrice = pr.unitPrice; row.finalAmount = Util.money(pr.unitPrice); row.weightSource = 'FIXED'; }
        else { row.pricePerKg = pr.pricePerKg; row.finalWeightKg = ct.maxWeightKg; row.finalAmount = Util.money(ct.maxWeightKg * pr.pricePerKg); row.weightSource = 'MAX_DEFAULT'; }
        inserts.push(row);
      }
      cur[pr.id] = (cur[pr.id] || 0) + it.qty;
      need(pr.id, unit ? it.qty : it.qty * ct.maxWeightKg);
      lines.push({ productName: pr.name, qty: it.qty });
    });
    weighed.forEach(function (it) {
      var pr = cat.prods[Util.str(it.saleProductId, 64)];
      Util.assert(pr && pr.saleId === sale.id, 'VALIDATION', 'מוצר לא קיים במכירה');
      Util.assert(!Catalog.isUnit(pr), 'VALIDATION', '«' + pr.name + '» נמכר ביחידות – יש להזין כמות, לא משקל');
      var ct = cat.cts[pr.saleCartonTypeId];
      Util.assert(ct && ct.maxWeightKg > 0, 'VALIDATION', 'חסרה הגדרת קרטון למוצר ' + pr.name);
      var w = Number(it.weightKg);
      Util.assert(isFinite(w) && w > 0, 'VALIDATION', 'יש להזין משקל חיובי בק"ג ל' + pr.name);
      Util.assert(w <= Math.max(ct.maxWeightKg * 3, 100), 'VALIDATION', 'המשקל של ' + pr.name + ' חריג מאוד – נא לבדוק');
      Util.assert((cur[pr.id] || 0) + 1 <= maxQ, 'VALIDATION', 'כמות מרבית למוצר היא ' + maxQ);
      w = Util.kg(w);
      inserts.push({
        orderId: order.id, saleId: sale.id, customerId: order.customerId, saleProductId: pr.id, productName: pr.name,
        cartonTypeName: ct.name || '', seq: ++maxSeq, maxWeightKg: ct.maxWeightKg, unit: false, status: 'LOCKED', lockedAt: now, addedAfterLock: true,
        pricePerKg: pr.pricePerKg, weightKg: w, finalWeightKg: w, finalAmount: Util.money(w * pr.pricePerKg),
        weightSource: 'ADMIN', weightBy: actor.id, weightEnteredAt: now
      });
      cur[pr.id] = (cur[pr.id] || 0) + 1;
      need(pr.id, w);
      lines.push({ productName: pr.name, qty: 1, weightKg: w });
    });
    Stock.take(actor, sale.id, needs, { orderId: order.id, customerName: Auth.orderCustomerName(order) });   // חסר מלאי → שגיאה לפני כל כתיבה
    Db.insertMany('OrderCartons', inserts);
    var items = Object.keys(cur).map(function (k) { return { saleProductId: k, qty: cur[k] }; });
    var c = calc(sale, items, cat);
    var sum = Util.sum(Db.where('OrderCartons', function (x) { return x.orderId === order.id && x.status !== 'REMOVED'; }), function (x) { return Number(x.finalAmount) || 0; });
    var finalAmount = Util.money(sum + (Number(order.orderFee) || 0));
    Db.update('Orders', order.id, { items: items, maxTotal: c.maxTotal, estimatedTotal: c.estTotal, finalAmount: finalAmount, updatedBy: actor.id });
    Audit.log(actor, 'ADMIN_ADD_AFTER_LOCK', 'Order', order.id, { saleId: sale.id, added: lines, finalBefore: order.finalAmount, finalAfter: finalAmount }, null, sale.id);
    Sales.markDirty(sale.id);
    Payments.afterFinalChange(order.id, actor, { force: order.paymentStatus !== 'PAYMENT_CHECK' });
    return adminView(order.id);
  }

  /**
   * הסרת קרטון/יחידה שנוספו אחרי הנעילה (adminAddLocked) – למשל הוספה בטעות. רק שורות שנוספו כך; שאר ההזמנה לא משתנה.
   * הסכום הסופי מחושב מחדש; ללקוח נשלחת בקשת תשלום מתוקנת (או, אם כבר שילם יותר – ההפרש נרשם כזיכוי).
   */
  function adminRemoveAdded(actor, p) {
    var order = Db.getOrThrow('Orders', Util.str(p.orderId, 64), 'ההזמנה לא נמצאה');
    Util.assert(Payments.linkMode() && order.status === 'CONFIRMED' && order.finalAmount != null, 'STATE', 'אפשר להסיר רק מהזמנה שנסגרה, בתשלום בקישור');
    Util.assert(order.paymentStatus !== 'CHARGING', 'STATE', 'החיוב של ההזמנה עדיין בתהליך – נסו שוב בעוד רגע');
    var ids = (Array.isArray(p.cartonIds) ? p.cartonIds : []).map(function (x) { return Util.str(x, 64); });
    Util.assert(ids.length > 0 && ids.length <= 100, 'VALIDATION', 'לא נבחר קרטון להסרה');
    var cur = {}, seen = {}, removed = [], back = {};
    (order.items || []).forEach(function (i) { cur[i.saleProductId] = i.qty; });
    ids.forEach(function (id) {
      var c = Db.get('OrderCartons', id);
      Util.assert(c && c.orderId === order.id && c.status !== 'REMOVED' && !seen[id], 'NOT_FOUND', 'הקרטון לא נמצא בהזמנה');
      Util.assert(c.addedAfterLock, 'LOCKED', 'אפשר להסיר כאן רק פריט שנוסף אחרי סגירת ההזמנה. לשאר ההזמנה – זיכוי.');
      seen[id] = 1;
      cur[c.saleProductId] = Math.max(0, (cur[c.saleProductId] || 0) - 1);
      back[c.saleProductId] = (back[c.saleProductId] || 0) + (c.unit ? 1 : (Number(c.finalWeightKg) || 0));
      removed.push({ cartonId: c.id, productName: c.productName, seq: c.seq, amount: c.finalAmount });
    });
    Db.updateMany('OrderCartons', ids.map(function (id) { return { id: id, patch: { status: 'REMOVED' } }; }));
    var sale = Sales.getOrThrow(order.saleId), cat = catalog(sale.id);
    Object.keys(back).forEach(function (k) { Stock.adjust(actor, sale.id, k, back[k], { orderId: order.id, customerName: Auth.orderCustomerName(order), note: 'הוסר מההזמנה' }); });
    var items = Object.keys(cur).filter(function (k) { return cur[k] > 0; }).map(function (k) { return { saleProductId: k, qty: cur[k] }; });
    var c2 = calc(sale, items, cat);
    var sum = Util.sum(Db.where('OrderCartons', function (x) { return x.orderId === order.id && x.status !== 'REMOVED'; }), function (x) { return Number(x.finalAmount) || 0; });
    var finalAmount = Util.money(sum + (Number(order.orderFee) || 0));
    Db.update('Orders', order.id, { items: items, maxTotal: c2.maxTotal, estimatedTotal: c2.estTotal, finalAmount: finalAmount, updatedBy: actor.id });
    Audit.log(actor, 'ADMIN_REMOVE_ADDED', 'Order', order.id, { saleId: sale.id, removed: removed, finalBefore: order.finalAmount, finalAfter: finalAmount }, null, sale.id);
    Sales.markDirty(sale.id);
    Payments.afterFinalChange(order.id, actor, { force: order.paymentStatus !== 'PAYMENT_CHECK', tag: 'rm' + Time.now() });
    return adminView(order.id);
  }

  function adminCancel(actor, p) {
    var order = Db.getOrThrow('Orders', p.orderId, 'ההזמנה לא נמצאה');
    var sale = Sales.getOrThrow(order.saleId);
    Util.assert(order.status === 'CONFIRMED', 'STATE', 'ניתן לבטל רק הזמנה מאושרת');
    Util.assert(['FINISHED', 'DEFAULTED'].indexOf(order.weightsStatus) < 0, 'LOCKED', 'ההזמנה כבר חויבה – יש לבצע זיכוי');
    doCancel(order, sale, actor, 'ADMIN');
    return adminView(order.id);
  }

  /**
   * מחיקה לצמיתות של הזמנה (מנהל) – כולל הקרטונים והמשקלים שלה. ללקוח לא נשלחת הודעה.
   * חסום כשיש כסף רשום (תשלום או מסגרת פעילה) – שם יש לבטל/לזכות, כדי לשמור על תיעוד כספי.
   */
  function adminDelete(actor, p) {
    var order = Db.getOrThrow('Orders', p.orderId, 'ההזמנה לא נמצאה');
    var paid = (Number(order.chargedAmount) || 0) > 0 ||
      Db.first('Payments', function (x) { return x.orderId === order.id && x.status === 'SUCCESS'; });
    Util.assert(!paid, 'LOCKED', 'להזמנה יש תשלום רשום – לא ניתן למחוק אותה. ניתן לבטל אותה או לבצע זיכוי.');
    var hold = Db.first('Holds', function (h) { return h.orderId === order.id && h.status === 'ACTIVE'; });
    Util.assert(!hold, 'LOCKED', 'להזמנה יש תפיסת מסגרת פעילה – יש לבטל אותה קודם (המסגרת תשוחרר), ואז למחוק.');
    if (order.creditApplied > 0) Payments.creditBackOrder(order, actor, 'מחיקת הזמנה');   // זיכוי שנוצל חוזר ליתרה
    var mine = function (r) { return r.orderId === order.id; };
    Db.removeWhere('OrderCartons', mine);
    Db.removeWhere('WeightUpdates', mine);
    Db.removeWhere('Holds', mine);
    Db.removeWhere('Payments', mine);
    Db.removeWhere('Orders', function (r) { return r.id === order.id; });
    Audit.log(actor, 'ORDER_DELETED', 'Order', order.id, {
      customerName: order.customerName, status: order.status, items: order.items, estimatedTotal: order.estimatedTotal
    }, null, order.saleId);
    Sales.markDirty(order.saleId);
    return { deleted: true, saleId: order.saleId };
  }

  function adminList(saleId) {
    var sale = Sales.getOrThrow(saleId);
    var stations = {};
    Sales.stations(saleId).forEach(function (s) { stations[s.id] = s.name; });
    var missing = Weights.missingBySale(saleId), disputes = Weights.disputesBySale(saleId);
    var cat = catalog(saleId);
    return Db.where('Orders', function (o) { return o.saleId === saleId; }).map(function (o) {
      // מוצר שנמכר ביחידות (כבד וכו') נספר בנפרד – הוא לא קרטון
      var cartons = 0, units = 0;
      (o.items || []).forEach(function (i) { if (Catalog.isUnit(cat.prods[i.saleProductId])) units += i.qty; else cartons += i.qty; });
      return {
        id: o.id, customerId: o.customerId, customerName: Auth.orderCustomerName(o), customerPhone: Auth.orderCustomerPhone(o), status: o.status, statusLabel: ORDER_STATUS_LABELS[o.status],
        stationName: stations[o.stationId] || '', cartons: cartons, units: units, estimatedTotal: o.estimatedTotal, maxTotal: o.maxTotal,
        holdTotal: o.holdTotal, weightsStatus: o.weightsStatus || '', weightsStatusLabel: WEIGHTS_STATUS_LABELS[o.weightsStatus || ''],
        finalAmount: o.finalAmount, chargedAmount: o.chargedAmount, paymentStatus: o.paymentStatus || '',
        paymentStatusLabel: PAYMENT_STATUS_LABELS[o.paymentStatus || ''], hasDraft: o.draftItems != null && (o.draftItems || []).length > 0,
        confirmedAtText: Time.fmt(o.confirmedAt), missingWeights: missing[o.id] || 0, disputes: disputes[o.id] || 0
      };
    }).sort(function (a, b) { return String(a.customerName).localeCompare(String(b.customerName), 'he'); });
  }

  function adminView(orderId) {
    var o = Db.getOrThrow('Orders', orderId, 'ההזמנה לא נמצאה');
    var sale = Sales.getOrThrow(o.saleId);
    var cat = catalog(sale.id);
    var c = Db.get('Customers', o.customerId);
    var v = view(o, sale, cat);
    v.customer = c ? { id: c.id, name: Auth.displayName(c), firstName: Auth.firstNameOf(c), lastName: Auth.lastNameOf(c), email: c.email, phone: Util.phoneLocal(c.phone), phone2: Util.phoneLocal(c.phone2), wifeName: c.wifeName || '' } : null;
    v.adminNotes = o.adminNotes || '';
    v.noPrepay = !!o.noPrepay; v.customerNoPrepay = !!(c && c.noPrepay);
    v.sale = Sales.summary(sale);
    v.products = Sales.products(sale.id).map(function (p) {
      return { id: p.id, name: p.name, pricePerKg: p.pricePerKg, active: p.active, soldBy: p.soldBy || 'KG', unitPrice: p.unitPrice, unitLabel: p.unitLabel || '',
        cartonTypeName: Catalog.isUnit(p) ? (p.unitLabel || 'יחידה') : (cat.cts[p.saleCartonTypeId] || {}).name,
        maxWeightKg: Catalog.isUnit(p) ? null : (cat.cts[p.saleCartonTypeId] || {}).maxWeightKg, stockQty: p.stockQty == null || p.stockQty === '' ? null : p.stockQty };
    });
    v.stations = Sales.stations(sale.id);
    var admins = {};
    v.cartons = Weights.cartons(o.id).map(function (x) {
      var r = Object.assign({}, x);
      r.weightSourceLabel = x.unit ? 'מחיר קבוע' : (WEIGHT_SOURCE_LABELS[x.weightSource] || (x.weightKg != null ? 'הוזן ע"י הלקוח' : ''));
      r.canFix = !x.unit && o.status === 'CONFIRMED' && !!o.weightsStatus && (x.finalWeightKg != null || x.weightKg != null) && (o.weightsStatus === 'OPEN' || Payments.linkMode());
      if (o.weightsStatus === 'OPEN') r.priceNow = (cat.prods[x.saleProductId] || {}).pricePerKg;
      r.missing = !!o.weightsStatus && o.status === 'CONFIRMED' && Weights.isMissing(x);
      if (x.weightSource === 'ADMIN') {
        if (!(x.weightBy in admins)) { var a = Db.get('Customers', x.weightBy); admins[x.weightBy] = a ? a.name : ''; }
        r.weightByName = admins[x.weightBy];
        r.weightEnteredAtText = Time.fmt(x.weightEnteredAt);
      }
      return r;
    });
    v.missingWeights = v.cartons.filter(function (x) { return x.missing; }).length;
    v.adminWeightsAfterLock = Payments.linkMode();
    v.payments = Payments.listForOrder(o.id);
    v.customerCredit = c ? Payments.creditBalance(c.id) : 0;
    v.holds = Db.where('Holds', function (h) { return h.orderId === o.id; });
    v.audit = Audit.list({ entityId: o.id, limit: 100 });
    v.editable = o.status === 'CONFIRMED' && ['FINISHED', 'DEFAULTED'].indexOf(o.weightsStatus) < 0 && Sales.phase(sale) !== 'completed';
    v.canAddLocked = Payments.linkMode() && o.status === 'CONFIRMED' && ['FINISHED', 'DEFAULTED'].indexOf(o.weightsStatus) >= 0 && o.finalAmount != null;
    v.otherDebts = c ? Payments.openDebts(c.id, o.saleId).map(Payments.debtView) : [];
    return v;
  }

  // ---------------- לקוח: רשימות ----------------
  function customerHome(user) {
    var mine = Db.where('Orders', function (o) { return o.customerId === user.id; });
    var mineBySale = {};
    mine.forEach(function (o) { mineBySale[o.saleId] = o; });
    var sales = Db.all('Sales').filter(function (s) {
      var ph = Sales.phase(s);
      return ph === 'open' || ph === 'upcoming' || (mineBySale[s.id] && mineBySale[s.id].status !== 'DRAFT' && ph !== 'draft');
    }).sort(function (a, b) { return b.openAt - a.openAt; });
    return {
      sales: sales.map(function (s) {
        var x = Sales.summary(s);
        var o = mineBySale[s.id];
        x.myOrder = o ? view(o, s) : null;
        x.distributionAtText = myDistributionText(s, user, o) || x.distributionAtText;
        return x;
      }),
      creditBalance: Payments.creditBalance(user.id)
    };
  }

  /**
   * «כמו בפעם הקודמת»: ההזמנה המאושרת האחרונה של הלקוח במכירה אחרת, מתורגמת למוצרים של המכירה הזו.
   * missing – מוצרים שלא קיימים או לא פעילים עכשיו. רק הצעה: הסל נשמר והזמנה מאושרת רק בפעולה של הלקוח.
   */
  function lastOrder(user, sale) {
    var prev = Db.where('Orders', function (o) { return o.customerId === user.id && o.saleId !== sale.id && o.status === 'CONFIRMED' && (o.items || []).length > 0; })
      .sort(function (a, b) { return (b.confirmedAt || b.createdAt || 0) - (a.confirmedAt || a.createdAt || 0); })[0];
    if (!prev) return null;
    var now = {}, max = Number(Settings.get('maxCartonsPerProduct')) || 30, items = [], missing = [];
    Sales.products(sale.id).forEach(function (p) { if (p.active && p.productId && !now[p.productId]) now[p.productId] = p; });
    prev.items.forEach(function (i) {
      var old = Db.get('SaleProducts', i.saleProductId) || {}, p = now[old.productId];
      if (!p) { if (old.name) missing.push(old.name); return; }
      var same = items.filter(function (x) { return x.saleProductId === p.id; })[0];
      if (same) same.qty = Math.min(max, same.qty + i.qty);
      else items.push({ saleProductId: p.id, name: p.name, unit: Catalog.isUnit(p), qty: Math.min(max, i.qty) });
    });
    return items.length ? { saleName: (Sales.get(prev.saleId) || {}).name || '', items: items, missing: missing } : null;
  }

  function customerSale(user, p) {
    var sale = Sales.getOrThrow(p.saleId);
    var ph = Sales.phase(sale);
    Util.assert(ph !== 'draft', 'NOT_FOUND', 'המכירה לא נמצאה');
    var cat = catalog(sale.id);
    var order = forCustomerSale(sale.id, user.id);
    var inOrder = {};
    if (order) (order.items || []).concat(order.draftItems || []).forEach(function (i) { inOrder[i.saleProductId] = true; });
    var summary = Sales.summary(sale);
    summary.distributionAtText = myDistributionText(sale, user, order) || summary.distributionAtText;
    return {
      sale: summary,
      products: Sales.products(sale.id).filter(function (pr) { return pr.active || inOrder[pr.id]; }).map(function (pr) {
        var ct = cat.cts[pr.saleCartonTypeId] || {};
        return {
          id: pr.id, name: pr.name, description: pr.description, category: pr.category || '', icon: pr.icon || '', active: pr.active, pricePerKg: pr.pricePerKg,
          soldBy: pr.soldBy || 'KG', unitPrice: pr.unitPrice, unitLabel: pr.unitLabel || '',
          cartonTypeName: ct.name, maxWeightKg: ct.maxWeightKg, estWeightKg: ct.estWeightKg || ct.maxWeightKg
        };
      }),
      stations: Sales.stations(sale.id).filter(function (s) { return s.active; }).map(function (s) { return { id: s.id, name: s.name, address: s.address, minCartons: StationMin.minOf(s) }; }),
      // תחנה קבועה מהפרטים האישיים: fixedStationId – התחנה במכירה; myStationName בלי fixedStationId – התחנה לא פעילה במכירה
      fixedStationId: (function () { var ss = saleStationFor(sale.id, user); return ss ? ss.id : ''; })(),
      myStationName: (function () { var st = Auth.stationOf(user); return st ? st.name : ''; })(),
      order: order ? view(order, sale, cat) : null,
      lastOrder: ph === 'open' && !(order && order.status === 'CONFIRMED') ? lastOrder(user, sale) : null,
      maxCartonsPerProduct: Number(Settings.get('maxCartonsPerProduct')) || 30,
      confirmPause: Settings.confirmPause(),
      creditBalance: Payments.creditBalance(user.id),
      card: Cards.saleView(user, sale),
      // יתרות שלא שולמו ממכירות קודמות: אפשר לשלם עכשיו בקישור; אחרת הן נוספות לתשלום באישור ההזמנה
      debts: Payments.prepayMode() ? Payments.openDebts(user.id, sale.id).map(Payments.debtView) : []
    };
  }

  return {
    paymentsSummary: paymentsSummary, catalog: catalog, calc: calc, normalizeItems: normalizeItems, view: view, forCustomerSale: forCustomerSale, getOwned: getOwned,
    saveDraft: saveDraft, discardChanges: discardChanges, confirm: confirm, cancel: cancel, onHoldApproved: onHoldApproved,
    adminCreate: adminCreate, adminUpdate: adminUpdate, adminAddLocked: adminAddLocked, adminRemoveAdded: adminRemoveAdded, adminCancel: adminCancel, cancelUnpaid: cancelUnpaid, unpaidCancels: unpaidCancels, restoreUnpaid: restoreUnpaid, cancelStationMin: cancelStationMin, adminDelete: adminDelete, adminList: adminList, adminView: adminView,
    customerHome: customerHome, customerSale: customerSale, saleStationFor: saleStationFor, myStation: myStation, syncCartons: syncCartons, applyProfileStation: applyProfileStation
  };
})();
