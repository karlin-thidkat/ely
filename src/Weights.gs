/**
 * טבלת משקלים אישית.
 * - שורה לכל קרטון; הלקוח מזין משקלים בהדרגה. הזנה כשלעצמה אינה מחייבת ואינה נועלת.
 * - «אישור, סיימתי להזין את כל המשקלים» → בדיקת חוסרים → נעילה → חיוב סופי אחד → שחרור יתרת המסגרת.
 * - ביום הרביעי: הזמנה שלא אושרה ננעלת אוטומטית – קרטון שהוזן לו משקל לפי המשקל שהוזן,
 *   קרטון ללא משקל לפי המשקל המרבי.
 */
var WEIGHT_SOURCE_LABELS = { FIXED: 'מחיר קבוע ליחידה', CUSTOMER: 'אושר ע"י הלקוח', ENTERED_DEFAULT: 'הוזן ע"י הלקוח (נעילה אוטומטית)', MAX_DEFAULT: 'משקל מרבי (לא הוזן)', ADMIN: 'הוזן ע"י המנהל', ENTERED: 'הוזן ע"י הלקוח (אושר ע"י המנהל)', CUSTOMER_FIX: 'עודכן ע"י הלקוח (אחרי תיקון המשקל המרבי)' };

var Weights = (function () {
  function cartons(orderId) {
    return Db.where('OrderCartons', function (c) { return c.orderId === orderId && c.status !== 'REMOVED'; })
      .sort(function (a, b) { return a.seq - b.seq; });
  }
  function isOpen(order, sale) { return sale.status === 'WEIGHTS_OPEN' && order.weightsStatus === 'OPEN'; }
  /** חלון עדכון אחרי תיקון המשקל המרבי (WeightFix): הזמנה נעולה, עד המועד שקבע המנהל. */
  function fixOpen(order) {
    return order.status === 'CONFIRMED' && !!order.weightsFixUntil && order.weightsFixUntil > Time.now() &&
      (order.weightsStatus === 'FINISHED' || order.weightsStatus === 'DEFAULTED') && Payments.linkMode();
  }
  /** קרטון שהלקוח יכול לעדכן בחלון התיקון: ננעל לפי המשקל המרבי, או שהלקוח כבר עדכן אותו בחלון. */
  function fixable(order, c) { return fixOpen(order) && !c.unit && !!c.lockedAt && (c.weightSource === 'MAX_DEFAULT' || c.weightSource === 'CUSTOMER_FIX'); }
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

  /** plain – רק הסכומים (Cards שואל דרך כאן, בלי מעגל). */
  function view(order, sale, plain) {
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
      var byAdmin = c.weightSource === 'ADMIN';   // משקל שהזין המנהל – סופי, הלקוח לא יכול לשנות
      return {
        id: c.id, productName: c.productName, cartonTypeName: c.cartonTypeName, seq: c.seq, maxWeightKg: c.maxWeightKg,
        weightKg: c.weightKg, finalWeightKg: c.finalWeightKg != null ? c.finalWeightKg : (byAdmin ? c.weightKg : null), weightSource: c.weightSource || '',
        weightSourceLabel: WEIGHT_SOURCE_LABELS[c.weightSource] || '', pricePerKg: price,
        amount: w != null ? Util.money(w * price) : null, maxAmount: Util.money(c.maxWeightKg * price),
        overMax: w != null && w > c.maxWeightKg, locked: locked || byAdmin, byAdmin: byAdmin, fixable: fixable(order, c),
        canReport: canReport(order, sale, c), disputeState: c.disputeState || '', disputeKg: c.disputeKg == null ? null : c.disputeKg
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
        payUrl: ['AWAITING_PAYMENT', 'PAYMENT_CHECK', 'CARD_DECLINED'].indexOf(order.paymentStatus) >= 0 ? Payments.payUrl(order) : '', card: plain ? null : Cards.view(order, sale), payCheck: order.paymentStatus === 'PAYMENT_CHECK',
        creditApplied: order.creditApplied || 0, creditEarned: order.creditEarned || 0, payPending: Payments.payPending(order), paid: Orders.paymentsSummary(order)
      },
      sale: { id: sale.id, name: sale.name, payMode: sale.payMode || '', defaultChargeAtText: Time.fmtLong(defaultChargeAt(sale)), weightsReminderAtText: Time.fmtLong(sale.weightsReminderAt) },
      paused: (function () { var pz = Settings.weightsPause(); return pz ? pz.message : ''; })(),
      cartons: list,
      total: list.filter(function (c) { return !c.unit; }).length,
      entered: list.filter(function (c) { return !c.unit && c.weightKg != null; }).length,
      open: isOpen(order, sale),
      runningTotal: Util.money(est + fee),
      fixOpen: fixOpen(order), fixUntilText: fixOpen(order) ? Time.fmtLong(order.weightsFixUntil) : ''
    };
  }

  function get(user, p) {
    var order = Orders.getOwned(user, p.orderId);
    var sale = Sales.getOrThrow(order.saleId);
    Util.assert(order.weightsStatus, 'STATE', 'טבלת המשקלים טרם נפתחה להזמנה זו');
    return view(order, sale);
  }

  /** «לא תואם»: רק כשהלקוח לא יכול לתקן בעצמו (המנהל הזין, או שההזמנה ננעלה), וכל עוד המכירה לא הושלמה. */
  function canReport(order, sale, c) {
    return Payments.linkMode() && order.status === 'CONFIRMED' && !!order.weightsStatus && !c.unit && (!!c.lockedAt || c.weightSource === 'ADMIN') &&
      !fixable(order, c) && Sales.phase(sale) !== 'completed';
  }
  /** הלקוח מדווח איזה משקל קיבל. שום משקל או סכום לא משתנה עד שהמנהל מאשר. weightKg ריק = ביטול הדיווח. */
  function report(user, p) {
    var c = Db.get('OrderCartons', Util.str(p.cartonId, 64));
    Util.assert(c && c.customerId === user.id && c.status !== 'REMOVED', 'NOT_FOUND', 'הקרטון לא נמצא');
    var order = Db.get('Orders', c.orderId), sale = Sales.getOrThrow(order.saleId), actor = { id: user.id, role: user.role };
    if (p.weightKg === '' || p.weightKg == null) {
      if (c.disputeState === 'OPEN') {
        Db.update('OrderCartons', c.id, { disputeState: '', disputeKg: null, disputeNote: '', disputeAt: 0 });
        Audit.log(actor, 'WEIGHT_DISPUTE_CANCELLED', 'Order', order.id, { cartonId: c.id, productName: c.productName, seq: c.seq }, null, sale.id);
        Sales.markDirty(sale.id);
      }
      return view(order, sale);
    }
    Util.assert(canReport(order, sale, c), 'STATE', 'אי אפשר לדווח על הקרטון הזה');
    var w = Number(p.weightKg), now = c.finalWeightKg != null ? c.finalWeightKg : c.weightKg;
    Util.assert(isFinite(w) && w > 0, 'VALIDATION', 'יש להזין משקל חיובי בק"ג');
    Util.assert(w <= Math.max(c.maxWeightKg * 3, 100), 'VALIDATION', 'המשקל שהוזן חריג מאוד – נא לבדוק');
    w = Util.kg(w);
    Util.assert(w !== now, 'VALIDATION', 'זה המשקל שכבר רשום');
    var first = !cartons(order.id).some(function (x) { return x.disputeState === 'OPEN'; });
    Db.update('OrderCartons', c.id, { disputeState: 'OPEN', disputeKg: w, disputeNote: Util.str(p.note, 300), disputeAt: Time.now() });
    Audit.log(actor, 'WEIGHT_DISPUTED', 'Order', order.id, { cartonId: c.id, productName: c.productName, seq: c.seq, saved: now, reported: w }, null, sale.id);
    if (first) Alerts.raise('WEIGHT_DISPUTE', Auth.orderCustomerName(order) + ' דיווח/ה שמשקל לא תואם (' + c.productName + ': רשום ' + now + ' ק"ג, לפי הדיווח ' + w + ' ק"ג). לבדיקה: דף ההזמנה.',
      'Sale', sale.id, { orderId: order.id, saleId: sale.id }, sale.id);
    Sales.markDirty(sale.id);
    return view(order, sale);
  }
  function disputesBySale(saleId) {
    var out = {};
    Db.where('OrderCartons', function (c) { return c.saleId === saleId && c.status !== 'REMOVED' && c.disputeState === 'OPEN'; }).forEach(function (c) { out[c.orderId] = (out[c.orderId] || 0) + 1; });
    return out;
  }
  /**
   * המנהל מתקן משקל שכבר שמור (טעות הקלדה, או אחרי דיווח של לקוח). reject=true – הדיווח נדחה והמשקל נשאר.
   * expected – המשקל שהמנהל ראה על המסך; אם השתנה בינתיים, התיקון נעצר.
   * אחרי נעילה: הסכום הסופי מחושב מחדש, וההפרש הולך לזיכוי או לבקשת תשלום (Payments.afterFinalChange).
   */
  function adminFix(actor, p) {
    var c = Db.get('OrderCartons', Util.str(p.cartonId, 64));
    Util.assert(c && c.status !== 'REMOVED' && !c.unit, 'NOT_FOUND', 'הקרטון לא נמצא');
    var order = Db.get('Orders', c.orderId), old = c.finalWeightKg != null ? c.finalWeightKg : c.weightKg;
    if (p.reject === true) {
      Util.assert(c.disputeState === 'OPEN', 'STATE', 'אין דיווח פתוח על הקרטון');
      Db.update('OrderCartons', c.id, { disputeState: 'REJECTED' });
      Audit.log(actor, 'WEIGHT_DISPUTE_REJECTED', 'Order', order.id, { cartonId: c.id, productName: c.productName, seq: c.seq, kept: old, reported: c.disputeKg }, null, order.saleId);
      Sales.markDirty(order.saleId);
      return Orders.adminView(order.id);
    }
    Util.assert(order.status === 'CONFIRMED' && order.weightsStatus, 'STATE', 'אפשר לתקן משקל רק בהזמנה מאושרת בשלב המשקלים');
    Util.assert(old != null, 'STATE', 'לקרטון עוד אין משקל – יש להזין אותו ב«הזנת משקלים חסרים»');
    Util.assert(Number(p.expected) === old, 'STALE', 'המשקל השתנה בינתיים. יש לרענן את הדף.');
    var finalized = order.weightsStatus !== 'OPEN', w = Number(p.weightKg), now = Time.now(), before = order.finalAmount;
    Cards.assertNotChecking(order);
    if (finalized) Util.assert(Payments.linkMode(), 'STATE', 'תיקון משקל אחרי נעילת ההזמנה אפשרי רק בתשלום בקישור (נדרים פלוס)');
    Util.assert(p.weightKg !== '' && p.weightKg != null && isFinite(w) && w > 0, 'VALIDATION', 'יש להזין משקל חיובי בק"ג');
    Util.assert(w <= Math.max(c.maxWeightKg * 3, 100), 'VALIDATION', 'המשקל חריג מאוד – נא לבדוק');
    w = Util.kg(w);
    Util.assert(w !== old, 'VALIDATION', 'זה המשקל שכבר רשום');
    var patch = { weightKg: w, weightEnteredAt: now, weightSource: 'ADMIN', weightBy: actor.id };
    if (c.disputeState === 'OPEN') patch.disputeState = 'FIXED';
    if (finalized) { patch.finalWeightKg = w; patch.finalAmount = Util.money(w * (c.pricePerKg || 0)); }
    Db.update('OrderCartons', c.id, patch);
    Db.insert('WeightUpdates', { cartonId: c.id, orderId: order.id, customerId: order.customerId, weightKg: w, kind: 'ADMIN_FIX', actorId: actor.id, ts: now });
    if (finalized && c.addedAfterLock) Stock.adjust(actor, order.saleId, c.saleProductId, old - w, { orderId: order.id, customerName: Auth.orderCustomerName(order), note: 'תיקון משקל' });
    if (finalized) Db.update('Orders', order.id, { finalAmount: Util.money(Util.sum(cartons(order.id), function (x) { return Number(x.finalAmount) || 0; }) + (Number(order.orderFee) || 0)) });
    Audit.log(actor, 'WEIGHT_CORRECTED_BY_ADMIN', 'Order', order.id, { cartonId: c.id, productName: c.productName, seq: c.seq, from: old, to: w,
      reported: c.disputeState === 'OPEN' ? c.disputeKg : null, finalBefore: before, finalAfter: Db.get('Orders', order.id).finalAmount }, null, order.saleId);
    Sales.markDirty(order.saleId);
    if (finalized) Payments.afterFinalChange(order.id, actor);
    return Orders.adminView(order.id);
  }

  /** שמירת משקל לקרטון – לא נועל ולא מחייב. */
  function save(user, p) {
    var c = Db.get('OrderCartons', Util.str(p.cartonId, 64));
    Util.assert(c && c.customerId === user.id && c.status !== 'REMOVED', 'NOT_FOUND', 'הקרטון לא נמצא');
    var order = Db.get('Orders', c.orderId);
    var sale = Sales.getOrThrow(order.saleId);
    if (!isOpen(order, sale) && fixable(order, c)) return fixSave(user, order, sale, c, p);
    Util.assert(isOpen(order, sale), 'WINDOW_CLOSED', 'עדכון המשקלים להזמנה זו סגור');
    Util.assert(!c.lockedAt, 'LOCKED', 'משקל הקרטון כבר אושר');
    Util.assert(c.weightSource !== 'ADMIN', 'LOCKED', 'המשקל של קרטון זה הוזן על ידי המנהל ואי אפשר לשנות אותו');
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

  /**
   * עדכון משקל בפועל אחרי תיקון המשקל המרבי (הזמנה נעולה, בחלון שקבע המנהל).
   * כל שמירה מחשבת מחדש את הסכום הסופי; התשלום ממשיך כרגיל (יתרה → קישור לתשלום בדף; עודף → זיכוי), בלי מייל על כל שמירה.
   * מחיקת המשקל מחזירה את הקרטון למשקל המרבי (המתוקן).
   */
  function fixSave(user, order, sale, c, p) {
    assertNotPaused();
    var w = (p.weightKg === '' || p.weightKg === null || p.weightKg === undefined) ? null : Number(p.weightKg);
    if (w !== null) {
      Util.assert(isFinite(w) && w > 0, 'VALIDATION', 'יש להזין משקל חיובי בק"ג');
      Util.assert(w <= Math.max(c.maxWeightKg * 3, 100), 'VALIDATION', 'המשקל שהוזן חריג מאוד – נא לבדוק');
      w = Util.kg(w);
    }
    var fw = w === null ? c.maxWeightKg : w, now = Time.now();
    var before = order.finalAmount;
    Db.update('OrderCartons', c.id, { weightKg: w, weightEnteredAt: now, finalWeightKg: fw, finalAmount: Util.money(fw * (c.pricePerKg || 0)),
      weightSource: w === null ? 'MAX_DEFAULT' : 'CUSTOMER_FIX' });
    Db.insert('WeightUpdates', { cartonId: c.id, orderId: order.id, customerId: user.id, weightKg: w, kind: 'FIX_ENTER', actorId: user.id, ts: now });
    var sum = Util.sum(cartons(order.id), function (x) { return Number(x.finalAmount) || 0; });
    Db.update('Orders', order.id, { finalAmount: Util.money(sum + (Number(order.orderFee) || 0)) });
    var actor = { id: user.id, role: user.role };
    Payments.afterFinalChange(order.id, actor, { silent: true });
    var o = Db.get('Orders', order.id);
    Audit.log(actor, 'WEIGHT_FIX_CUSTOMER_ENTER', 'Order', order.id, {
      saleId: sale.id, cartonId: c.id, productName: c.productName, seq: c.seq, weightKg: w, maxWeightKg: c.maxWeightKg,
      finalBefore: before, finalAfter: o.finalAmount, due: Payments.dueOf(o), paymentStatus: o.paymentStatus, creditEarned: o.creditEarned || 0
    }, null, sale.id);
    Sales.markDirty(sale.id);
    return view(o, sale);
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

  /** נעילת המשקלים וחיוב סופי. mode: CUSTOMER | DEFAULT | ADMIN (המנהל אישר בשם הלקוח). אידמפוטנטי. */
  function finalize(orderId, mode, actor) {
    var order = Db.get('Orders', orderId);
    if (order.weightsStatus !== 'OPEN' || order.status !== 'CONFIRMED') return order;
    var sale = Sales.getOrThrow(order.saleId);
    if (Cards.isCard(sale)) Cards.assertFinalize(order, sale, mode);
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
      if (c.weightKg != null) { w = c.weightKg; src = c.weightSource === 'ADMIN' ? 'ADMIN' : (mode === 'CUSTOMER' ? 'CUSTOMER' : (mode === 'ADMIN' ? 'ENTERED' : 'ENTERED_DEFAULT')); }
      else { w = c.maxWeightKg; src = 'MAX_DEFAULT'; }
      var amt = Util.money(w * price);
      sum += amt;
      updates.push({ id: c.id, patch: { finalWeightKg: w, weightSource: src, pricePerKg: price, finalAmount: amt, lockedAt: now, status: 'LOCKED' } });
      logs.push({ cartonId: c.id, orderId: order.id, customerId: order.customerId, weightKg: w, kind: mode === 'CUSTOMER' ? 'FINISH_LOCK' : (mode === 'ADMIN' ? 'ADMIN_LOCK' : 'DEFAULT_LOCK'), actorId: actor.id, ts: now });
    });
    Db.updateMany('OrderCartons', updates);
    Db.insertMany('WeightUpdates', logs);
    var finalAmount = Util.money(sum + (Number(order.orderFee) || 0));
    Db.update('Orders', order.id, {
      weightsStatus: mode === 'DEFAULT' ? 'DEFAULTED' : 'FINISHED', weightsFinishedAt: now, finalAmount: finalAmount, cardOkAmount: Cards.isCard(sale) ? finalAmount : null,
      chargeRound: 1, paymentStatus: 'CHARGING', payBeforeWeights: order.paymentStatus || ''
    });
    Audit.log(actor, mode === 'CUSTOMER' ? 'WEIGHTS_CONFIRMED' : (mode === 'ADMIN' ? 'WEIGHTS_CONFIRMED_BY_ADMIN' : 'WEIGHTS_DEFAULT_LOCKED'), 'Order', order.id,
      { saleId: sale.id, finalAmount: finalAmount, cartons: updates.length, holdTotal: order.holdTotal }, null, sale.id);
    Sales.markDirty(sale.id);
    return Payments.chargeFinal(order.id, actor);
  }

  // ---------------- הזנת משקל ע"י המנהל ----------------
  /** קרטון שחסר בו משקל בפועל: מוצר במשקל, שלא הוזן לו משקל (לא ע"י הלקוח ולא ע"י המנהל). */
  function isMissing(c) { return !c.unit && c.status !== 'REMOVED' && c.weightKg == null; }
  /** כמה קרטונים חסרי משקל בהזמנה – רק משלב המשקלים (לפני כן אף קרטון עוד לא נשקל). */
  function missingCount(order, list) {
    if (order.status !== 'CONFIRMED' || !order.weightsStatus) return 0;
    return (list || cartons(order.id)).filter(isMissing).length;
  }
  /** לכל הזמנה מאושרת בשלב המשקלים – כמה קרטונים חסרי משקל (מעבר אחד על הקרטונים של המכירה). */
  function missingBySale(saleId) {
    var out = {};
    Db.where('Orders', function (o) { return o.saleId === saleId && o.status === 'CONFIRMED' && o.weightsStatus; }).forEach(function (o) { out[o.id] = 0; });
    Db.where('OrderCartons', function (c) { return c.saleId === saleId && out[c.orderId] !== undefined && isMissing(c); }).forEach(function (c) { out[c.orderId]++; });
    return out;
  }
  /**
   * המנהל מזין משקל בפועל לקרטונים שהלקוח לא הזין להם משקל – גם אחרי סגירת חלון ההזנה ללקוחות.
   * - רק לקרטון שעדיין אין לו משקל: משקל שכבר נשמר (של הלקוח או של המנהל) לא משתנה כאן.
   * - לפני הנעילה: המשקל נשמר כסופי (הלקוח לא יכול לשנות אותו) ונכנס לחישוב בנעילה.
   *   finish=true – המנהל גם מאשר את ההזמנה בשם הלקוח (כשאין עוד קרטונים חסרים).
   * - אחרי נעילה לפי המשקל המרבי: הסכום הסופי מחושב מחדש, ותהליך התשלום ממשיך (בקשה להפרש או זיכוי).
   * כל הזנה נרשמת ביומן המשקלים וביומן הפעולות (מי ומתי).
   */
  function adminSave(actor, p) {
    var order = Db.getOrThrow('Orders', Util.str(p.orderId, 64), 'ההזמנה לא נמצאה');
    Util.assert(order.status === 'CONFIRMED', 'STATE', 'אפשר להזין משקלים רק להזמנה מאושרת');
    Util.assert(order.weightsStatus, 'STATE', 'טבלת המשקלים להזמנה זו טרם נפתחה');
    var rows = Array.isArray(p.weights) ? p.weights : [];
    Util.assert(rows.length > 0 && rows.length <= 300, 'VALIDATION', 'לא הוזנו משקלים');
    var finalized = order.weightsStatus !== 'OPEN';
    if (finalized) Util.assert(Payments.linkMode(), 'STATE', 'עדכון משקל אחרי נעילת ההזמנה אפשרי רק בתשלום בקישור (נדרים פלוס)');
    var now = Time.now(), seen = {}, updates = [], logs = [], done = [], stockFix = [];
    rows.forEach(function (r) {
      var id = Util.str(r && r.cartonId, 64);
      var c = Db.get('OrderCartons', id);
      Util.assert(c && c.orderId === order.id && c.status !== 'REMOVED', 'NOT_FOUND', 'הקרטון לא נמצא בהזמנה');
      Util.assert(!seen[id], 'VALIDATION', 'אותו קרטון הופיע פעמיים');
      seen[id] = 1;
      var name = c.productName + ' #' + c.seq;
      Util.assert(!c.unit, 'VALIDATION', '«' + c.productName + '» נמכר ביחידות במחיר קבוע – אין צורך בשקילה');
      Util.assert(c.weightKg == null && (!finalized || c.weightSource === 'MAX_DEFAULT'), 'LOCKED',
        'לקרטון ' + name + ' כבר נשמר משקל (' + (WEIGHT_SOURCE_LABELS[c.weightSource] || 'הוזן ע"י הלקוח') + '). לשינוי: «תיקון משקל» בדף ההזמנה.');
      var w = Number(r.weightKg);
      Util.assert(r.weightKg !== '' && r.weightKg != null && isFinite(w) && w > 0, 'VALIDATION', 'יש להזין משקל חיובי בק"ג לקרטון ' + name);
      Util.assert(w <= Math.max(c.maxWeightKg * 3, 100), 'VALIDATION', 'המשקל של קרטון ' + name + ' חריג מאוד – נא לבדוק');
      w = Util.kg(w);
      var patch = { weightKg: w, weightEnteredAt: now, weightSource: 'ADMIN', weightBy: actor.id };
      if (finalized) { patch.finalWeightKg = w; patch.finalAmount = Util.money(w * (c.pricePerKg || 0)); }
      if (finalized && c.addedAfterLock) stockFix.push({ id: c.saleProductId, delta: (Number(c.finalWeightKg) || 0) - w });   // נוסף מהמלאי לפי המרבי – מתקנים לפי המשקל בפועל
      updates.push({ id: c.id, patch: patch });
      logs.push({ cartonId: c.id, orderId: order.id, customerId: order.customerId, weightKg: w, kind: 'ADMIN_ENTER', actorId: actor.id, ts: now });
      done.push({ cartonId: c.id, productName: c.productName, seq: c.seq, weightKg: w, maxWeightKg: c.maxWeightKg });
    });
    var finish = !finalized && (p.finish === true || p.finish === 'true');
    if (finish) {
      var left = cartons(order.id).filter(function (c) { return isMissing(c) && !seen[c.id]; }).length;
      Util.assert(!Cards.forOrder(order), 'STATE', 'במכירה הזו הלקוח מאשר את המשקל בעצמו. אפשר לשמור את המשקלים, והוא יקבל הודעה.');
      Util.assert(!left, 'MISSING_WEIGHTS', 'עדיין חסר משקל ל-' + left + ' קרטונים – אי אפשר לאשר את ההזמנה. אפשר לשמור בלי האישור.');
    }
    Db.updateMany('OrderCartons', updates);
    Db.insertMany('WeightUpdates', logs);
    stockFix.forEach(function (f) { Stock.adjust(actor, order.saleId, f.id, f.delta, { orderId: order.id, customerName: Auth.orderCustomerName(order), note: 'תיקון לפי משקל בפועל' }); });
    var before = order.finalAmount;
    if (finalized) {
      var sum = Util.sum(cartons(order.id), function (c) { return Number(c.finalAmount) || 0; });
      Db.update('Orders', order.id, { finalAmount: Util.money(sum + (Number(order.orderFee) || 0)) });
    }
    Audit.log(actor, 'WEIGHTS_ENTERED_BY_ADMIN', 'Order', order.id, {
      saleId: order.saleId, cartons: done, afterLock: finalized, finalBefore: before, finalAfter: Db.get('Orders', order.id).finalAmount
    }, null, order.saleId);
    Sales.markDirty(order.saleId);
    if (finalized) Payments.afterFinalChange(order.id, actor);
    else if (finish) finalize(order.id, 'ADMIN', actor);
    return Orders.adminView(order.id);
  }

  /** חיוב ברירת מחדל ביום הרביעי – כל הזמנה בנעילה נפרדת. מחזיר כמה נותרו. */
  function runDefault(saleId, deadline) {
    if (Cards.isCard(Sales.get(saleId))) return 0;   // חיוב רק אחרי אישור – אין נעילה אוטומטית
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

  /**
   * תזכורת משקלים חוזרת (המנהל, מדף המכירה): מייל לכל הזמנה מאושרת שהמשקלים בה עוד לא אושרו (weightsStatus OPEN).
   * - remindPreview לא משנה דבר. remindSend מחייב את ה-hash של התצוגה המקדימה (STALE אם הרשימה השתנתה בינתיים).
   * - פעם אחת ביום לכל הזמנה: מפתח המייל wrem:<הזמנה>:<יום>, כך שלחיצה כפולה לא שולחת פעמיים.
   *   הזמנה שכבר קיבלה היום תזכורת (האוטומטית או ידנית) מוצגת ולא נשלחת שוב.
   */
  /** orderId – תזכורת להזמנה אחת בלבד (הכפתור ליד השם ברשימת ההזמנות). */
  function remindPreview(saleId, orderId) {
    var sale = Sales.getOrThrow(Util.str(saleId, 64)), now = Time.now(), day = Time.dayKey(now), deadline = defaultChargeAt(sale);
    var res = { saleId: sale.id, saleName: sale.name, day: day, deadline: deadline, deadlineText: deadline ? Time.fmtLong(deadline) : '', problems: [], orders: [] };
    if (sale.status !== 'WEIGHTS_OPEN') res.problems.push('טבלאות המשקלים של המכירה לא פתוחות');
    if (Settings.weightsPause()) res.problems.push('עדכון המשקלים חסום כרגע בהגדרות – הלקוחות לא יכולים להזין משקלים');
    if (!Settings.emailEnabled('WEIGHTS_REMINDER')) res.problems.push('המייל «' + EMAIL_TYPES.WEIGHTS_REMINDER + '» כבוי בהגדרות');
    if (deadline && now >= deadline && !Cards.isCard(sale)) res.problems.push('מועד החיוב האוטומטי כבר עבר');
    var sentToday = {};
    Db.where('EmailQueue', function (m) { return m.type === 'WEIGHTS_REMINDER' && (m.status === 'SENT' || m.status === 'PENDING'); }).forEach(function (m) {
      var k = String(m.dedupeKey || '').split(':');
      if (k[0] === 'wrem' && (k[2] === day || (!k[2] && m.createdAt && Time.dayKey(m.createdAt) === day))) sentToday[k[1]] = true;
    });
    Db.where('Orders', function (o) { return o.saleId === sale.id && (!orderId || o.id === orderId) && o.status === 'CONFIRMED' && o.weightsStatus === 'OPEN'; }).forEach(function (o) {
      var c = Db.get('Customers', o.customerId), list = cartons(o.id).filter(function (x) { return !x.unit; });
      var row = { orderId: o.id, ref: Payments.orderRef(o), customerName: Auth.orderCustomerName(o), cartons: list.length,
        entered: list.filter(function (x) { return x.weightKg != null; }).length };
      row.state = !c || !Util.isEmail(c.email) ? 'NO_EMAIL' : sentToday[o.id] ? 'SENT_TODAY' : 'SEND';
      res.orders.push(row);
    });
    res.orders.sort(function (a, b) { return a.state === b.state ? String(a.customerName).localeCompare(String(b.customerName), 'he') : a.state === 'SEND' ? -1 : b.state === 'SEND' ? 1 : 0; });
    var send = res.orders.filter(function (r) { return r.state === 'SEND'; });
    res.totals = { send: send.length, sentToday: res.orders.filter(function (r) { return r.state === 'SENT_TODAY'; }).length,
      noEmail: res.orders.filter(function (r) { return r.state === 'NO_EMAIL'; }).length };
    res.hash = Util.sha256Hex(JSON.stringify([sale.id, day, send.map(function (r) { return r.orderId; }).sort()]));
    return res;
  }
  function remindSend(actor, p) {
    var one = Util.str(p.orderId, 64), res = remindPreview(p.saleId, one);
    Util.assert(!res.problems.length, 'STATE', res.problems[0]);
    Util.assert(Util.str(p.hash, 64) && p.hash === res.hash, 'STALE', 'רשימת הנמענים השתנתה מאז התצוגה המקדימה. יש להציג אותה מחדש.');
    Util.assert(res.totals.send > 0, 'VALIDATION', 'אין למי לשלוח תזכורת');
    var sale = Sales.get(res.saleId), queued = 0;
    res.orders.forEach(function (r) {
      if (r.state !== 'SEND') return;
      var o = Db.get('Orders', r.orderId), c = Db.get('Customers', o.customerId);
      if (Email.enqueue('WEIGHTS_REMINDER', c.email, Templates.weightsReminder(c, sale, res.deadline), { dedupeKey: 'wrem:' + o.id + ':' + res.day })) { queued++; r.state = 'QUEUED'; }
    });
    Audit.log(actor, 'WEIGHTS_REMINDER_RESENT', one ? 'Order' : 'Sale', one || sale.id, { queued: queued, sentToday: res.totals.sentToday, noEmail: res.totals.noEmail }, null, sale.id);
    res.queued = queued;
    return res;
  }

  /**
   * דוח משקלים למנהל (להדפסה / PDF): לכל הזמנה מאושרת עם קרטונים לשקילה – כמה קרטונים, כמה הוזן להם משקל
   * (ע"י הלקוח / ע"י המנהל), כמה חסרים, האם הלקוח אישר, הסכום הסופי והיתרה.
   * state: NONE – לא הוזן אף משקל, PARTIAL – הוזן חלק, ALL – הוזנו כולם.
   */
  function adminReport(saleId) {
    var sale = Sales.getOrThrow(saleId);
    var stations = {};
    Sales.stations(saleId).forEach(function (s) { stations[s.id] = s.name; });
    var byOrder = {};
    Db.where('OrderCartons', function (c) { return c.saleId === saleId && c.status !== 'REMOVED' && !c.unit; }).forEach(function (c) {
      var r = byOrder[c.orderId] = byOrder[c.orderId] || { cartons: 0, byCustomer: 0, byAdmin: 0, missing: 0 };
      r.cartons++;
      if (c.weightKg == null) r.missing++;
      else if (c.weightSource === 'ADMIN') r.byAdmin++;
      else r.byCustomer++;
    });
    var he = function (a, b) { return String(a || '').localeCompare(String(b || ''), 'he'); };
    var rows = Db.where('Orders', function (o) { return o.saleId === saleId && o.status === 'CONFIRMED' && byOrder[o.id]; }).map(function (o) {
      var r = byOrder[o.id], entered = r.byCustomer + r.byAdmin;
      return {
        orderId: o.id, orderRef: Payments.orderRef(o), customerName: Auth.orderCustomerName(o), customerPhone: Auth.orderCustomerPhone(o),
        stationName: stations[o.stationId] || '', cartons: r.cartons, byCustomer: r.byCustomer, byAdmin: r.byAdmin, missing: r.missing,
        state: !entered ? 'NONE' : r.missing ? 'PARTIAL' : 'ALL',
        weightsStatus: o.weightsStatus || '', weightsStatusLabel: WEIGHTS_STATUS_LABELS[o.weightsStatus || ''],
        finalAmount: o.finalAmount, due: o.finalAmount != null ? Payments.dueOf(o) : null,
        paymentStatusLabel: PAYMENT_STATUS_LABELS[o.paymentStatus || ''] || ''
      };
    }).sort(function (a, b) { return he(a.stationName, b.stationName) || he(a.customerName, b.customerName); });
    var count = function (st) { return rows.filter(function (x) { return x.state === st; }).length; };
    return {
      sale: Sales.summary(sale), generatedAtText: Time.fmt(Time.now()), rows: rows,
      totals: { orders: rows.length, all: count('ALL'), partial: count('PARTIAL'), none: count('NONE'),
        cartons: rows.reduce(function (t, x) { return t + x.cartons; }, 0), missingCartons: rows.reduce(function (t, x) { return t + x.missing; }, 0) }
    };
  }

  return { report: report, disputesBySale: disputesBySale, adminFix: adminFix, adminReport: adminReport, adminSave: adminSave, isMissing: isMissing, missingBySale: missingBySale, missingCount: missingCount, defaultChargeAt: defaultChargeAt, cartons: cartons, view: view, get: get, save: save, finish: finish, finalize: finalize, runDefault: runDefault,
    remindPreview: remindPreview, remindSend: remindSend };
})();
