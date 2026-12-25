/**
 * חיוב אחרי השקילה בכרטיס שמור (טוקן של נדרים פלוס). כבוי כברירת מחדל.
 *
 * מכירה בשיטה הזו מסומנת payMode='CARD' (נקבע לפני הפתיחה). בהזמנה הלקוח שומר כרטיס בלי חיוב; אין תשלום מראש.
 * מחייבים רק אחרי ששני הצדדים אישרו: הלקוח את המשקל, והמנהל את החיוב. לקוח שלא ענה 4 ימים – המנהל יכול לאשר במקומו.
 *
 * CARD_CHARGE_MODE (הגדרת שרת): off (ברירת מחדל) | mock (הדגמה, חסום בייצור) | live
 *   live דורש NEDARIM_MOSAD, NEDARIM_API_VALID (סוד!) ושרת עם IP קבוע (NEDARIM_CHARGE_URL + NEDARIM_RELAY_KEY).
 *   שמירת הכרטיס ב-live עוד לא ממומשת: חסר התיעוד של האייפרם עם PaymentType=CreateToken.
 *
 * מניעת חיוב כפול: לנדרים אין (לפי התיעוד שבידינו) מזהה ייחודי לעסקה. לכן כל פעולה נשלחת לכל היותר פעם אחת
 * (once – נרשם במסד לפני השליחה, ראו cf/runtime/core.js), ותשובה לא ברורה לא נשלחת שוב לעולם: CARD_UNSURE עד שהמנהל
 * בודק בנדרים (resolve) או שמגיע עדכון תשלום אוטומטי.
 */
var CARD_APPROVE_DAYS = 4;

/** שליחת חיוב לנדרים (DebitCard.aspx, תיעוד 06/2026). מחזיר { ok, uncertain, message, id, confirmation, last4 }. */
var NedarimCard = (function () {
  function charge(x) {
    var headers = {}, key = Config.get('NEDARIM_RELAY_KEY');
    if (key) headers['X-Relay-Key'] = key;
    var j = null, code = 0;
    try {
      var resp = UrlFetchApp.fetch(Config.get('NEDARIM_CHARGE_URL', 'https://matara.pro/nedarimplus/V6/Files/WebServices/DebitCard.aspx'), {
        method: 'post', muteHttpExceptions: true, headers: headers, once: x.opId,
        payload: {
          Mosad: Config.require('NEDARIM_MOSAD'), ApiValid: Config.require('NEDARIM_API_VALID'), Token: x.pm.token, Tokef: x.pm.tokenExpiryMMYY,
          Amount: String(x.amount), Tashloumim: '1', Currency: '1', ClientName: x.customer.name || '', Mail: x.customer.email || '',
          Phone: Util.phoneLocal(x.customer.phone) || '', Groupe: Config.get('NEDARIM_GROUPE', ''), Avour: 'הזמנה ' + x.ref
        }
      });
      code = resp.getResponseCode();
      j = JSON.parse(resp.getContentText());
    } catch (e) {
      Util.rethrowControl(e);
      if (e && e.name === 'AppError') throw e;   // חסרה הגדרה – לא נשלח דבר
      return { ok: false, uncertain: true, message: 'לא התקבלה תשובה ברורה מנדרים פלוס' };
    }
    return parse(j, code, x.amount);
  }
  /** רק תשובה מפורשת של נדרים היא הצלחה או סירוב. כל דבר אחר – לא ודאי. */
  function parse(j, code, amount) {
    if (j && j.Status === 'Error') return { ok: false, message: Util.str(j.Message, 200) || 'הכרטיס סורב' };
    if (!j || code >= 400 || j.Status !== 'OK') return { ok: false, uncertain: true, message: 'לא התקבלה תשובה ברורה מנדרים פלוס' };
    var id = String(j.TransactionId || j.ID || ''), conf = String(j.Confirmation || '').trim();
    if (!id || !conf) return { ok: false, uncertain: true, message: 'נדרים החזירו עסקה זמנית, בלי מספר אישור', id: id };
    if (Math.abs(Number(j.Amount) - amount) > 0.005) return { ok: false, uncertain: true, message: 'נדרים החזירו סכום אחר: ' + Util.str(j.Amount, 20), id: id };
    return { ok: true, message: 'אושר', id: id, confirmation: conf, last4: Util.str(j.LastNum, 4) };
  }
  return { charge: charge, parse: parse };
})();

/** כרטיסי הדגמה, בלי שום פרט אמיתי: ok – מאושר, decline – מסורב בחיוב, lost – אין תשובה. */
var MockCard = {
  charge: function (x) {
    var kind = String(x.pm.token).split('_')[1];
    if (kind === 'decline') return { ok: false, message: 'שגיאת סליקה מחברת האשראי (הדגמה)' };
    if (kind === 'lost') return { ok: false, uncertain: true, message: 'לא התקבלה תשובה (הדגמה)' };
    return { ok: true, message: 'אושר (הדגמה)', id: Util.randomDigits(8), confirmation: Util.randomDigits(7), last4: x.pm.last4 };
  }
};

var Cards = (function () {
  function mode() {
    var m = String(Config.get('CARD_CHARGE_MODE', 'off'));
    if (m === 'live') return 'live';
    return m === 'mock' && !Config.isProd() ? 'mock' : 'off';
  }
  function enabled() { return mode() !== 'off' && Payments.linkMode(); }
  function isCard(sale) { return !!sale && sale.payMode === 'CARD'; }
  function forOrder(order) { return !!order && isCard(Sales.get(order.saleId)); }

  // ---------------- הכרטיס השמור ----------------
  function saved(customerId) {
    return Db.where('PaymentMethods', function (p) { return p.customerId === customerId && p.active && !!p.token && !!p.consentAt; })
      .sort(function (a, b) { return b.createdAt - a.createdAt; })[0] || null;
  }
  /** תוקף MMYY: הכרטיס תקף עד סוף החודש. */
  function expired(pm, at) {
    var m = /^(\d\d)(\d\d)$/.exec(String(pm.tokenExpiryMMYY || ''));
    if (!m || m[1] < '01' || m[1] > '12') return true;
    var y = 2000 + Number(m[2]), mo = Number(m[1]);
    return (at || Time.now()) >= (mo === 12 ? Time.fromLocal(y + 1, 1, 1, 0, 0) : Time.fromLocal(y, mo + 1, 1, 0, 0));
  }
  function usable(customerId) { var pm = saved(customerId); return pm && !expired(pm) ? pm : null; }
  function cardView(pm) { return pm ? { last4: pm.last4, expiry: pm.tokenExpiryMMYY.slice(0, 2) + '/' + pm.tokenExpiryMMYY.slice(2), expired: expired(pm) } : null; }
  /** אפשר לאשר הזמנה: יש כרטיס תקף, או שהמנהל אישר הזמנה בלי כרטיס. */
  function assertReady(order, user) {
    if (order.cardExempt || usable(user.id)) return;
    throw new AppError('CARD_REQUIRED', 'כדי לאשר את ההזמנה יש לשמור כרטיס אשראי. הכרטיס לא יחויב עכשיו.');
  }
  function openOrders(customerId) {
    return Db.where('Orders', function (o) { return o.customerId === customerId && o.status === 'CONFIRMED' && o.paymentStatus !== 'CHARGED'; }).filter(forOrder);
  }
  function drop(pm) { Db.update('PaymentMethods', pm.id, { active: false, token: '' }); }
  function save(user, p) {
    Util.assert(enabled(), 'STATE', 'שמירת כרטיס לא פעילה כרגע');
    Util.assert(p.consent === true, 'VALIDATION', 'יש לאשר את תנאי שמירת הכרטיס והחיוב');
    if (mode() !== 'mock') throw new AppError('CONFIG', 'שמירת כרטיס בנדרים פלוס עוד לא הופעלה');
    var kind = ['ok', 'decline', 'lost'].indexOf(p.demo) >= 0 ? p.demo : 'ok';
    var pm = store(user, { token: 'mock_' + kind + '_' + Util.uuid().slice(0, 12), expiry: '1230', last4: { ok: '1111', decline: '2222', lost: '3333' }[kind] });
    return cardView(pm);
  }
  function store(user, t) {
    Db.where('PaymentMethods', function (x) { return x.customerId === user.id && x.active; }).forEach(drop);
    var pm = Db.insert('PaymentMethods', { customerId: user.id, token: t.token, tokenExpiryMMYY: t.expiry, last4: t.last4, active: true, sourceOpId: '', consentAt: Time.now() });
    Audit.log({ id: user.id, role: user.role }, 'CARD_SAVED', 'Customer', user.id, { last4: t.last4, consent: true, approveDays: CARD_APPROVE_DAYS });
    // כרטיס חדש אחרי סירוב: ההזמנה חוזרת לתור החיוב של המנהל. לא מחייבים לבד.
    openOrders(user.id).forEach(function (o) {
      if (o.paymentStatus !== 'CARD_DECLINED' || Payments.payPending(o)) return;
      Db.update('Orders', o.id, { paymentStatus: 'CARD_READY' });
      Sales.markDirty(o.saleId);
    });
    return pm;
  }
  function remove(user) {
    Util.assert(!openOrders(user.id).length, 'STATE', 'יש הזמנה פתוחה שתחויב בכרטיס הזה. אפשר להחליף כרטיס, או לבטל קודם את ההזמנה.');
    Db.where('PaymentMethods', function (x) { return x.customerId === user.id && x.active; }).forEach(drop);
    Audit.log({ id: user.id, role: user.role }, 'CARD_REMOVED', 'Customer', user.id, null);
    return { removed: true };
  }

  // ---------------- אישור המשקל ----------------
  function disputes(order) { return Weights.cartons(order.id).filter(function (c) { return c.status !== 'REMOVED' && c.disputeState === 'OPEN'; }).length; }
  /**
   * על מה הלקוח צריך לענות עכשיו: { total, key }. null – אין על מה.
   * גם אחרי שאישר: אם המנהל תיקן משקל והסכום עלה, צריך אישור חדש לסכום החדש.
   */
  function asking(order, sale) {
    if (order.status !== 'CONFIRMED' || !order.weightsStatus || disputes(order)) return null;
    var list = Weights.cartons(order.id), total;
    if (order.weightsStatus === 'OPEN') {
      if (list.some(Weights.isMissing)) return null;
      total = Weights.view(order, sale, true).runningTotal;
    } else {
      if (order.paymentStatus !== 'CARD_READY' && order.paymentStatus !== 'CARD_DECLINED') return null;
      if (!(order.finalAmount > (order.cardOkAmount || 0) + 0.004)) return null;
      total = order.finalAmount;
    }
    // דיווח שנבדק ונדחה פותח ספירה חדשה, גם כשהסכום לא השתנה
    return { total: total, key: total + '|' + list.filter(function (c) { return c.disputeState === 'REJECTED'; }).length };
  }
  /** מתי המנהל יכול לאשר במקום הלקוח: 4 ימים אחרי ההודעה הראשונה על הסכום הזה. 0 – עוד לא נשלחה הודעה. */
  function overrideAt(order, ask) { return ask && order.cardAskAt && order.cardAskKey === ask.key ? order.cardAskAt + CARD_APPROVE_DAYS * 86400000 : 0; }
  /** נקרא מ-Weights.finalize לפני הנעילה. */
  function assertFinalize(order, sale, mode) {
    Util.assert(mode !== 'DEFAULT', 'STATE', 'במכירה הזו אין נעילה אוטומטית של משקלים');
    Util.assert(!disputes(order), 'STATE', 'יש דיווח פתוח על משקל לא תואם. קודם בודקים אותו (או שהלקוח מבטל אותו).');
    Util.assert(!Weights.cartons(order.id).some(Weights.isMissing), 'MISSING_WEIGHTS', 'עדיין חסרים משקלים בהזמנה');
    if (mode === 'ADMIN') assertOverride(order, sale);
  }
  function assertOverride(order, sale) {
    var at = overrideAt(order, asking(order, sale));
    Util.assert(at && Time.now() >= at, 'STATE', at
      ? 'אפשר לאשר במקום הלקוח רק אם לא ענה ' + CARD_APPROVE_DAYS + ' ימים. המועד: ' + Time.fmtLong(at)
      : 'הלקוח עוד לא קיבל הודעה על הסכום הזה. ההודעה יוצאת לבד בדקות הקרובות, ומאז נספרים ' + CARD_APPROVE_DAYS + ' ימים.');
  }
  /** הלקוח מאשר סכום שהשתנה אחרי שכבר אישר. */
  function approve(user, p) {
    var order = Orders.getOwned(user, p.orderId), sale = Sales.getOrThrow(order.saleId), ask = isCard(sale) ? asking(order, sale) : null;
    Util.assert(ask && order.weightsStatus !== 'OPEN', 'STATE', 'אין סכום שמחכה לאישור');
    Util.assert(Util.money(p.expected) === Util.money(ask.total), 'STALE', 'הסכום השתנה בינתיים. יש לרענן את הדף ולבדוק שוב.');
    ok(order, ask.total, { id: user.id, role: user.role });
    return Weights.view(Db.get('Orders', order.id), sale);
  }
  function ok(order, total, actor) {
    Db.update('Orders', order.id, { cardOkAmount: total });
    Audit.log(actor, actor.role === 'admin' ? 'CARD_AMOUNT_APPROVED_BY_ADMIN' : 'CARD_AMOUNT_APPROVED', 'Order', order.id, { amount: total, saleId: order.saleId }, null, order.saleId);
    Sales.markDirty(order.saleId);
  }
  /** המנהל מאשר במקום לקוח שלא ענה 4 ימים. לא מחייב. */
  function adminApprove(actor, p) {
    var order = Db.getOrThrow('Orders', Util.str(p.orderId, 64), 'ההזמנה לא נמצאה'), sale = Sales.getOrThrow(order.saleId);
    Util.assert(isCard(sale), 'STATE', 'ההזמנה לא במכירה של חיוב אחרי השקילה');
    var ask = asking(order, sale);
    Util.assert(ask, 'STATE', 'ההזמנה לא מחכה לאישור של הלקוח');
    Util.assert(Util.money(p.expected) === Util.money(ask.total), 'STALE', 'הסכום השתנה בינתיים. יש לרענן את הדף.');
    assertOverride(order, sale);
    if (order.weightsStatus === 'OPEN') Weights.finalize(order.id, 'ADMIN', actor);
    else ok(order, ask.total, actor);
    return list(sale.id);
  }

  // ---------------- חיוב ----------------
  /** אחרי נעילת המשקלים (במקום בקשת תשלום): ניצול זיכוי, ואז תור החיוב. שום דבר לא מחויב כאן. */
  function onFinal(order, actor) {
    var charged = Payments.chargedTotal(order.id), balance = Payments.creditBalance(order.customerId);
    var use = Util.money(Math.min(Math.max(0, balance), Math.max(0, order.finalAmount - charged - (order.creditApplied || 0))));
    if (use > 0) {
      Payments.addCredit(order.customerId, -use, 'APPLIED', order, actor, 'ניצול זיכוי בהזמנה');
      order = Db.update('Orders', order.id, { creditApplied: Util.money((order.creditApplied || 0) + use) });
    }
    if (!(Payments.dueOf(order) > 0)) return Payments.settleLink(order.id, actor);
    if (charged > 0 || !saved(order.customerId)) return Payments.requestPayment(order, actor, { force: true });   // בלי כרטיס: קישור על הסכום הסופי
    Sales.markDirty(order.saleId);
    return Db.update('Orders', order.id, { paymentStatus: 'CARD_READY' });
  }
  /** נקרא לפני תיקון משקל. */
  function assertNotChecking(order) {
    Util.assert(order.paymentStatus !== 'CARD_UNSURE', 'STATE', 'החיוב של ההזמנה בבדיקה מול נדרים. קודם מסיימים את הבדיקה, ואז מתקנים משקל.');
  }
  /** הסכום הסופי השתנה (תיקון משקל). true – טופל כאן. אחרי שכבר חויב – ההפרש בזיכוי או בקישור, כרגיל. */
  function onFinalChange(order) {
    if (!forOrder(order)) return false;
    if (order.paymentStatus === 'CARD_UNSURE') return true;   // ההפרש ייסגר כשהבדיקה תסתיים (success / resolve)
    if (order.paymentStatus !== 'CARD_READY' && order.paymentStatus !== 'CARD_DECLINED') return false;
    // זיכוי שנוצל מעבר לסכום החדש חוזר ללקוח
    var over = Util.money((order.creditApplied || 0) - order.finalAmount);
    if (over > 0) {
      Payments.addCredit(order.customerId, over, 'RETURNED', order, Actor.system, 'החזרת זיכוי – הסכום הסופי קטן');
      order = Db.update('Orders', order.id, { creditApplied: order.finalAmount });
    }
    if (!(Payments.dueOf(order) > 0)) Payments.settleLink(order.id, Actor.system);
    return true;
  }
  function pendingOp(orderId) { return Db.first('Payments', function (p) { return p.orderId === orderId && p.status === 'PENDING' && p.payload && p.payload.card; }); }
  /** תשלום אחר נרשם להזמנה (עדכון מנדרים, ייבוא או ידני): פעולה שחיכתה לבדיקה נסגרת, כדי שלא תיספר פעמיים. */
  function clearPending(orderId) {
    var op = pendingOp(orderId);
    if (op) Db.update('Payments', op.id, { status: 'VOIDED', responseText: 'התשלום נרשם מעדכון של נדרים פלוס' });
  }
  /** המנהל אישר: חיוב הזמנה אחת. expected – הסכום שהמנהל ראה. */
  function charge(actor, p) {
    Util.assert(enabled(), 'STATE', 'החיוב בכרטיס שמור כבוי');
    var order = Db.getOrThrow('Orders', Util.str(p.orderId, 64), 'ההזמנה לא נמצאה'), sale = Sales.getOrThrow(order.saleId);
    Util.assert(isCard(sale) && order.status === 'CONFIRMED', 'STATE', 'אי אפשר לחייב את ההזמנה הזו');
    Util.assert(order.paymentStatus !== 'CARD_UNSURE' && !pendingOp(order.id), 'STATE', 'חיוב קודם של ההזמנה בבדיקה. אסור לחייב שוב לפני שבודקים בנדרים פלוס.');
    Util.assert(order.paymentStatus === 'CARD_READY' || order.paymentStatus === 'CARD_DECLINED', 'STATE', 'ההזמנה לא מחכה לחיוב');
    Util.assert(!disputes(order), 'STATE', 'יש דיווח פתוח על משקל לא תואם');
    Util.assert(order.finalAmount != null && order.finalAmount <= (order.cardOkAmount || 0) + 0.004, 'STATE', 'הלקוח עוד לא אישר את הסכום הזה');
    Util.assert(!(Payments.chargedTotal(order.id) > 0), 'STATE', 'כבר רשום תשלום על ההזמנה');
    Util.assert(!Payments.payPending(order), 'STATE', 'הלקוח פתח עכשיו את קישור התשלום. יש להמתין חצי שעה ולבדוק שוב, כדי לא לחייב פעמיים.');
    var due = Payments.dueOf(order);
    Util.assert(due > 0 && Util.money(p.expected) === due, 'STALE', 'הסכום השתנה בינתיים. יש לרענן את הדף.');
    var pm = saved(order.customerId);
    Util.assert(pm, 'STATE', 'ללקוח אין כרטיס שמור');
    Util.assert(!expired(pm), 'STATE', 'תוקף הכרטיס השמור עבר. הלקוח צריך לשמור כרטיס חדש.');
    if (mode() === 'live') ['NEDARIM_MOSAD', 'NEDARIM_API_VALID'].forEach(Config.require);

    var round = order.chargeRound || 1, opId = 'crd_' + order.id + '_r' + round, c = Db.get('Customers', order.customerId) || {};
    Db.insert('Payments', { id: opId, orderId: order.id, customerId: order.customerId, saleId: order.saleId, type: 'CHARGE', amount: due, status: 'PENDING',
      paymentMethodId: pm.id, payload: { card: true, last4: pm.last4 }, actorId: actor.id });
    Db.update('Orders', order.id, { paymentStatus: 'CARD_UNSURE' });   // נשמר לפני השליחה: אם משהו ייפול באמצע, לא יחויב שוב
    Audit.log(actor, 'CARD_CHARGE_SENT', 'Order', order.id, { opId: opId, amount: due, last4: pm.last4, saleId: order.saleId }, opId, order.saleId);
    var r = (mode() === 'mock' ? MockCard : NedarimCard).charge({ opId: opId, pm: pm, amount: due, ref: Payments.orderRef(order), customer: c });
    if (r.ok) success(opId, r, actor);
    else if (r.uncertain) {
      Db.update('Payments', opId, { responseText: r.message, transactionId: r.id || '' });
      Alerts.raise('CARD_UNSURE', 'לא ברור אם החיוב של ' + Auth.orderCustomerName(order) + ' (' + Util.fmtMoney(due) + ', הזמנה ' + Payments.orderRef(order) + ') בוצע: ' + r.message +
        '. יש לבדוק בנדרים פלוס ולסמן במסך «חיוב כרטיסים». החיוב לא יישלח שוב לבד.', 'Order', order.id, { opId: opId, saleId: order.saleId }, order.saleId);
    } else failed(opId, r.message, actor);
    Sales.markDirty(order.saleId);
    return row(Db.get('Orders', order.id), sale);
  }
  function success(opId, r, actor) {
    var op = Db.get('Payments', opId);
    Db.update('Payments', opId, { status: 'SUCCESS', transactionId: r.id || r.confirmation, approvalNumber: r.confirmation, responseText: 'חויב בכרטיס השמור',
      payload: Object.assign({}, op.payload, { confirmation: r.confirmation, nedarimTransactionId: r.id || '' }) });
    Audit.log(actor, 'CARD_CHARGED', 'Order', op.orderId, { opId: opId, amount: op.amount, confirmation: r.confirmation, saleId: op.saleId }, opId, op.saleId);
    Payments.requestPayment(Db.get('Orders', op.orderId), actor, { force: true });   // שולם הכול → קבלה; הסכום השתנה בינתיים → זיכוי או קישור להפרש
  }
  function failed(opId, message, actor) {
    var op = Db.get('Payments', opId), order = Db.get('Orders', op.orderId);
    Db.update('Payments', opId, { status: 'FAILED', responseText: message });
    order = Db.update('Orders', order.id, { paymentStatus: 'CARD_DECLINED', chargeRound: (order.chargeRound || 1) + 1 });
    Audit.log(actor, 'CARD_DECLINED', 'Order', order.id, { opId: opId, amount: op.amount, message: message, saleId: op.saleId }, opId, op.saleId);
    Notify.cardDeclined(order, Sales.get(order.saleId), op.amount, opId);
  }
  /** המנהל בדק בנדרים פלוס חיוב שלא ברור אם בוצע. */
  function resolve(actor, p) {
    var order = Db.getOrThrow('Orders', Util.str(p.orderId, 64), 'ההזמנה לא נמצאה'), op = pendingOp(order.id);
    Util.assert(order.paymentStatus === 'CARD_UNSURE' && op, 'STATE', 'אין להזמנה חיוב שמחכה לבדיקה');
    if (p.charged === true) {
      var conf = Payments.normConf(Util.str(p.confirmation, 60));
      Util.assert(/^[0-9A-Za-z\-]{1,40}$/.test(conf), 'VALIDATION', 'יש להזין את מספר האישור שמופיע בנדרים פלוס');
      Util.assert(!Payments.paymentByConfirmation(conf), 'DUPLICATE', 'תשלום עם מספר האישור הזה כבר רשום במערכת');
      success(op.id, { id: op.transactionId, confirmation: conf }, actor);
    } else {
      Util.assert(p.charged === false, 'VALIDATION', 'יש לבחור אם החיוב מופיע בנדרים');
      Db.update('Payments', op.id, { status: 'FAILED', responseText: 'נבדק בנדרים פלוס: לא חויב' });
      Db.update('Orders', order.id, { paymentStatus: 'CARD_READY', chargeRound: (order.chargeRound || 1) + 1 });
      Audit.log(actor, 'CARD_NOT_CHARGED', 'Order', order.id, { opId: op.id, saleId: order.saleId }, op.id, order.saleId);
    }
    Sales.markDirty(order.saleId);
    return list(order.saleId);
  }

  // ---------------- תצוגות ----------------
  function row(o, sale) {
    var pm = saved(o.customerId), ask = asking(o, sale), at = overrideAt(o, ask), op = pendingOp(o.id), st = o.paymentStatus;
    var state = st === 'CHARGED' ? 'CHARGED' : st === 'CARD_UNSURE' ? 'UNSURE' : disputes(o) ? 'DISPUTE'
      : ask ? (at && Time.now() >= at ? 'OVERDUE' : 'WAIT')
      : o.weightsStatus === 'OPEN' || !o.weightsStatus ? 'MISSING' : st === 'CARD_DECLINED' ? 'DECLINED' : st === 'CARD_READY' ? 'READY' : 'LINK';
    var why = '';
    if (state === 'READY' || state === 'DECLINED') why = !pm ? 'אין כרטיס שמור' : expired(pm) ? 'תוקף הכרטיס עבר' : Payments.payPending(o) ? 'הלקוח פתח עכשיו את קישור התשלום' : '';
    return {
      orderId: o.id, orderRef: Payments.orderRef(o), customerName: Auth.orderCustomerName(o), phone: Auth.orderCustomerPhone(o), state: state, canCharge: (state === 'READY' || state === 'DECLINED') && !why, why: why,
      total: ask ? ask.total : o.finalAmount, due: o.finalAmount != null ? Payments.dueOf(o) : null, amount: op ? op.amount : null, last4: pm ? pm.last4 : '',
      askedText: ask && at ? Time.fmt(o.cardAskAt) : '', overrideText: at ? Time.fmtLong(at) : '',
      message: state === 'DECLINED' || state === 'UNSURE' ? (Db.where('Payments', function (p) { return p.orderId === o.id && p.payload && p.payload.card; }).sort(function (a, b) { return b.createdAt - a.createdAt; })[0] || {}).responseText || '' : ''
    };
  }
  function list(saleId) {
    var sale = Sales.getOrThrow(Util.str(saleId, 64));
    Util.assert(isCard(sale), 'STATE', 'המכירה לא בשיטה של חיוב אחרי השקילה');
    var rows = Db.where('Orders', function (o) { return o.saleId === sale.id && o.status === 'CONFIRMED'; }).map(function (o) { return row(o, sale); })
      .sort(function (a, b) { return a.customerName.localeCompare(b.customerName, 'he'); });
    var ready = rows.filter(function (r) { return r.canCharge && r.state === 'READY'; });
    return { saleId: sale.id, days: CARD_APPROVE_DAYS, mock: mode() === 'mock', enabled: enabled(), rows: rows, ready: ready.length, readySum: Util.money(Util.sum(ready, function (r) { return r.due; })) };
  }
  /** מה שהלקוח רואה בהזמנה. null – מכירה רגילה. */
  function view(order, sale) {
    if (!isCard(sale)) return null;
    var pm = saved(order.customerId), ask = order.weightsStatus ? asking(order, sale) : null;
    return { last4: pm ? pm.last4 : '', exempt: !!order.cardExempt && !pm, ask: ask ? ask.total : null, again: !!ask && order.weightsStatus !== 'OPEN',
      declined: order.paymentStatus === 'CARD_DECLINED', ready: order.paymentStatus === 'CARD_READY' && !ask, unsure: order.paymentStatus === 'CARD_UNSURE' };
  }
  function saleView(user, sale) { return isCard(sale) ? { card: cardView(saved(user.id)), days: CARD_APPROVE_DAYS, mock: mode() === 'mock' } : null; }

  // ---------------- משימה מתוזמנת ----------------
  /** הודעה ללקוח שהמשקלים מוכנים ותזכורות (אחרי יומיים ושלושה), ומחיקת כרטיסים שלא צריך יותר. לא מחייבת לעולם. */
  function tick() {
    var now = Time.now();
    if (!Settings.weightsPause()) Db.where('Sales', function (s) { return isCard(s) && s.status === 'WEIGHTS_OPEN'; }).forEach(function (sale) {
      Db.where('Orders', function (o) { return o.saleId === sale.id && o.status === 'CONFIRMED' && !!o.weightsStatus && o.paymentStatus !== 'CHARGED'; }).forEach(function (o) {
        var ask = asking(o, sale);
        if (!ask) return;
        if (o.cardAskKey !== ask.key || !o.cardAskAt) o = Db.update('Orders', o.id, { cardAskKey: ask.key, cardAskAt: now });
        var days = Math.floor((now - o.cardAskAt) / 86400000), n = days >= CARD_APPROVE_DAYS ? -1 : days >= 3 ? 3 : days >= 2 ? 2 : 0;
        if (n >= 0) Notify.cardApprove(o, sale, ask.total, overrideAt(o, ask), n);
      });
    });
    Db.where('PaymentMethods', function (p) { return p.active && !!p.consentAt && p.createdAt < now - 86400000; }).forEach(function (pm) {
      var needed = Db.where('Orders', function (o) { return o.customerId === pm.customerId && o.status !== 'CANCELLED'; }).some(function (o) {
        var s = Sales.get(o.saleId);
        if (!isCard(s)) return false;
        return o.status === 'DRAFT' ? Sales.phase(s, now) === 'open' : o.paymentStatus !== 'CHARGED' || s.status !== 'COMPLETED';
      });
      if (!needed) { drop(pm); Audit.log(Actor.system, 'CARD_PURGED', 'Customer', pm.customerId, null); }
    });
  }

  return {
    mode: mode, enabled: enabled, isCard: isCard, forOrder: forOrder, saved: saved, assertReady: assertReady, save: save, remove: remove, approve: approve, adminApprove: adminApprove,
    assertFinalize: assertFinalize, assertNotChecking: assertNotChecking, onFinal: onFinal, onFinalChange: onFinalChange, clearPending: clearPending, charge: charge, resolve: resolve, list: list, view: view, saleView: saleView, tick: tick
  };
})();
