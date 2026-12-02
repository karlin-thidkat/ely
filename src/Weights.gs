/**
 * טבלת משקלים אישית.
 * - שורה לכל קרטון; הלקוח מזין משקלים בהדרגה. הזנה כשלעצמה אינה מחייבת ואינה נועלת.
 * - «אישור, סיימתי להזין את כל המשקלים» → בדיקת חוסרים → נעילה → חיוב סופי אחד → שחרור יתרת המסגרת.
 * - ביום הרביעי: הזמנה שלא אושרה ננעלת אוטומטית – קרטון שהוזן לו משקל לפי המשקל שהוזן,
 *   קרטון ללא משקל לפי המשקל המרבי.
 */
var WEIGHT_SOURCE_LABELS = { FIXED: 'מחיר קבוע ליחידה', CUSTOMER: 'אושר ע"י הלקוח', ENTERED_DEFAULT: 'הוזן ע"י הלקוח (נעילה אוטומטית)', MAX_DEFAULT: 'משקל מרבי (לא הוזן)' };

var Weights = (function () {
  function cartons(orderId) {
    return Db.where('OrderCartons', function (c) { return c.orderId === orderId && c.status !== 'REMOVED'; })
      .sort(function (a, b) { return a.seq - b.seq; });
  }
  function isOpen(order, sale) { return sale.status === 'WEIGHTS_OPEN' && order.weightsStatus === 'OPEN'; }
  /** עדכון משקלים חסום זמנית ע"י המנהל (הלקוח לא יכול לשמור או לאשר). */
  function assertNotPaused() {
    var pz = Settings.weightsPause();
    if (pz) throw new AppError('WEIGHTS_PAUSED', pz.message);
  }
  /**
   * מועד החיוב האוטומטי בפועל: אחרי חסימת עדכון משקלים – לא לפני 3 שעות מסיומה,
   * כדי שללקוחות יהיה זמן להשלים את ההזנה.
   */
  var PAUSE_GRACE = 3 * 3600000;
  function defaultChargeAt(sale) {
    var end = Settings.pauseEnd('weightsPauseUntil');
    return sale.defaultChargeAt && end && end + PAUSE_GRACE > sale.defaultChargeAt
      ? end + PAUSE_GRACE : sale.defaultChargeAt;
  }

  function view(order, sale) {
    var cat = Orders.catalog(sale.id);
    var list = cartons(order.id).map(function (c) {
      var p = cat.prods[c.saleProductId];
      var locked = !!c.lockedAt;
      if (c.unit) {
        var up = locked ? c.unitPrice : (p ? p.unitPrice : 0);
        return {
          id: c.id, productName: c.productName, cartonTypeName: c.cartonTypeName, seq: c.seq, unit: true, unitPrice: up, saleProductId: c.saleProductId,
          maxWeightKg: null, weightKg: null, finalWeightKg: null, weightSource: c.weightSource || '', weightSourceLabel: WEIGHT_SOURCE_LABELS.FIXED,
          pricePerKg: null, amount: up, maxAmount: up, overMax: false, locked: locked
        };
      }
      var price = locked ? c.pricePerKg : (p ? p.pricePerKg : 0);
      var w = locked ? c.finalWeightKg : c.weightKg;
      return {
        id: c.id, productName: c.productName, cartonTypeName: c.cartonTypeName, seq: c.seq, maxWeightKg: c.maxWeightKg,
        weightKg: c.weightKg, finalWeightKg: c.finalWeightKg, weightSource: c.weightSource || '',
        weightSourceLabel: WEIGHT_SOURCE_LABELS[c.weightSource] || '', pricePerKg: price,
        amount: w != null ? Util.money(w * price) : null, maxAmount: Util.money(c.maxWeightKg * price),
        overMax: w != null && w > c.maxWeightKg, locked: locked
      };
    });
    var fee = Number(order.orderFee) || 0;
    var est = Util.sum(list, function (c) { return c.amount != null ? c.amount : c.maxAmount; });
    return {
      order: {
        id: order.id, weightsStatus: order.weightsStatus || '', weightsStatusLabel: WEIGHTS_STATUS_LABELS[order.weightsStatus || ''],
        paymentStatus: order.paymentStatus || '', paymentStatusLabel: PAYMENT_STATUS_LABELS[order.paymentStatus || ''],
        finalAmount: order.finalAmount, chargedAmount: order.chargedAmount || 0, holdTotal: order.holdTotal || 0, orderFee: fee,
        due: order.finalAmount != null ? Payments.dueOf(order) : null, orderRef: Payments.orderRef(order),
        payUrl: order.paymentStatus === 'AWAITING_PAYMENT' ? Payments.payUrl(order) : '',
        creditApplied: order.creditApplied || 0, creditEarned: order.creditEarned || 0, payPending: Payments.payPending(order), paid: Orders.paymentsSummary(order)
      },
      sale: { id: sale.id, name: sale.name, defaultChargeAtText: Time.fmtLong(defaultChargeAt(sale)), weightsReminderAtText: Time.fmtLong(sale.weightsReminderAt) },
      paused: (function () { var pz = Settings.weightsPause(); return pz ? pz.message : ''; })(),
      cartons: list,
      total: list.filter(function (c) { return !c.unit; }).length,
      entered: list.filter(function (c) { return !c.unit && c.weightKg != null; }).length,
      open: isOpen(order, sale),
      runningTotal: Util.money(est + fee)
    };
  }

  function get(user, p) {
    var order = Orders.getOwned(user, p.orderId);
    var sale = Sales.getOrThrow(order.saleId);
    Util.assert(order.weightsStatus, 'STATE', 'טבלת המשקלים טרם נפתחה להזמנה זו');
    return view(order, sale);
  }

  /** שמירת משקל לקרטון – לא נועל ולא מחייב. */
  function save(user, p) {
    var c = Db.get('OrderCartons', Util.str(p.cartonId, 64));
    Util.assert(c && c.customerId === user.id && c.status !== 'REMOVED', 'NOT_FOUND', 'הקרטון לא נמצא');
    var order = Db.get('Orders', c.orderId);
    var sale = Sales.getOrThrow(order.saleId);
    Util.assert(isOpen(order, sale), 'WINDOW_CLOSED', 'עדכון המשקלים להזמנה זו סגור');
    Util.assert(!c.lockedAt, 'LOCKED', 'משקל הקרטון כבר אושר');
    assertNotPaused();
    Util.assert(!c.unit, 'VALIDATION', 'מוצר ביחידות נמכר במחיר קבוע – אין צורך בשקילה');
    var w = (p.weightKg === '' || p.weightKg === null || p.weightKg === undefined) ? null : Number(p.weightKg);
    if (w !== null) {
      Util.assert(isFinite(w) && w > 0, 'VALIDATION', 'יש להזין משקל חיובי בק"ג');
      Util.assert(w <= Math.max(c.maxWeightKg * 3, 100), 'VALIDATION', 'המשקל שהוזן חריג מאוד – נא לבדוק');
      w = Util.kg(w);
    }
    Db.update('OrderCartons', c.id, { weightKg: w, weightEnteredAt: Time.now() });
    Db.insert('WeightUpdates', { cartonId: c.id, orderId: order.id, customerId: user.id, weightKg: w, kind: 'ENTER', actorId: user.id, ts: Time.now() });
    return view(Db.get('Orders', order.id), sale);
  }

  function finish(user, p) {
    var order = Orders.getOwned(user, p.orderId);
    var sale = Sales.getOrThrow(order.saleId);
    Util.assert(isOpen(order, sale), 'WINDOW_CLOSED', 'עדכון המשקלים להזמנה זו סגור');
    assertNotPaused();
    var missing = cartons(order.id).filter(function (c) { return !c.unit && c.weightKg == null; });
    if (missing.length) {
      throw new AppError('MISSING_WEIGHTS', 'לא הוזן משקל ל-' + missing.length + ' קרטונים. יש להשלים לפני האישור.', {
        missing: missing.map(function (c) { return { id: c.id, productName: c.productName, seq: c.seq }; })
      });
    }
    finalize(order.id, 'CUSTOMER', { id: user.id, role: user.role });
    return view(Db.get('Orders', order.id), sale);
  }

  /** נעילת המשקלים וחיוב סופי. mode: CUSTOMER | DEFAULT. אידמפוטנטי. */
  function finalize(orderId, mode, actor) {
    var order = Db.get('Orders', orderId);
    if (order.weightsStatus !== 'OPEN' || order.status !== 'CONFIRMED') return order;
    var sale = Sales.getOrThrow(order.saleId);
    var cat = Orders.catalog(sale.id);
    var now = Time.now();
    var sum = 0, updates = [], logs = [];
    cartons(order.id).forEach(function (c) {
      var p = cat.prods[c.saleProductId];
      if (c.unit) {
        var up = p ? p.unitPrice : (c.unitPrice || 0);
        sum += Util.money(up);
        updates.push({ id: c.id, patch: { unitPrice: up, finalAmount: Util.money(up), weightSource: 'FIXED', lockedAt: now, status: 'LOCKED' } });
        return;
      }
      var price = p ? p.pricePerKg : (c.pricePerKg || 0);
      var w, src;
      if (c.weightKg != null) { w = c.weightKg; src = mode === 'CUSTOMER' ? 'CUSTOMER' : 'ENTERED_DEFAULT'; }
      else { w = c.maxWeightKg; src = 'MAX_DEFAULT'; }
      var amt = Util.money(w * price);
      sum += amt;
      updates.push({ id: c.id, patch: { finalWeightKg: w, weightSource: src, pricePerKg: price, finalAmount: amt, lockedAt: now, status: 'LOCKED' } });
      logs.push({ cartonId: c.id, orderId: order.id, customerId: order.customerId, weightKg: w, kind: mode === 'CUSTOMER' ? 'FINISH_LOCK' : 'DEFAULT_LOCK', actorId: actor.id, ts: now });
    });
    Db.updateMany('OrderCartons', updates);
    Db.insertMany('WeightUpdates', logs);
    var finalAmount = Util.money(sum + (Number(order.orderFee) || 0));
    Db.update('Orders', order.id, {
      weightsStatus: mode === 'CUSTOMER' ? 'FINISHED' : 'DEFAULTED', weightsFinishedAt: now, finalAmount: finalAmount,
      chargeRound: 1, paymentStatus: 'CHARGING', payBeforeWeights: order.paymentStatus || ''
    });
    Audit.log(actor, mode === 'CUSTOMER' ? 'WEIGHTS_CONFIRMED' : 'WEIGHTS_DEFAULT_LOCKED', 'Order', order.id,
      { saleId: sale.id, finalAmount: finalAmount, cartons: updates.length, holdTotal: order.holdTotal }, null, sale.id);
    Sales.markDirty(sale.id);
    return Payments.chargeFinal(order.id, actor);
  }

  /** חיוב ברירת מחדל ביום הרביעי – כל הזמנה בנעילה נפרדת. מחזיר כמה נותרו. */
  function runDefault(saleId, deadline) {
    var ids = Db.where('Orders', function (o) { return o.saleId === saleId && o.status === 'CONFIRMED' && o.weightsStatus === 'OPEN'; })
      .map(function (o) { return o.id; });
    var done = 0;
    for (var i = 0; i < ids.length; i++) {
      if (Date.now() > deadline) break;
      try {
        Util.withLock(function () { finalize(ids[i], 'DEFAULT', Actor.system); });
      } catch (e) {
        Alerts.safeRaise('DEFAULT_CHARGE_ERROR', 'שגיאה בחיוב ברירת מחדל: ' + e.message, 'Order', ids[i], { saleId: saleId });
      }
      done++;
    }
    return ids.length - done;
  }

  return { defaultChargeAt: defaultChargeAt, cartons: cartons, view: view, get: get, save: save, finish: finish, finalize: finalize, runDefault: runDefault };
})();
