/**
 * לוגיקת תשלומים: תפיסות מסגרת, שחרורים, חיוב סופי, חיוב נוסף מעבר למסגרת,
 * ניסיון חוזר לאחר עדכון אמצעי תשלום וזיכויים.
 *
 * עקרונות:
 * - לכל פעולה מזהה פעולה ייחודי (Payments.id) שנשלח ל-Cardcom כ-ExternalUniqTranId / ReturnValue.
 * - מזהי החיוב דטרמיניסטיים (הזמנה+מסגרת+סבב) – הרצה חוזרת לא תיצור חיוב כפול:
 *   SUCCESS → מדלגים; FAILED → לא מנסים שוב באותו סבב; PENDING (תשובה לא ודאית) → שליחה חוזרת
 *   עם אותו מזהה, ש-Cardcom מזהה ככפילות.
 * - הזמנה מסומנת כמאושרת רק לאחר אימות שרת-לשרת (GetLpResult), לעולם לא לפי פרמטרים מהדפדפן.
 */
var CHARGE_TYPES = ['CHARGE', 'CHARGE_EXTRA', 'CHARGE_RETRY'];
var PAYMENT_TYPE_LABELS = {
  HOLD: 'תפיסת מסגרת', HOLD_INCREASE: 'תפיסת מסגרת נוספת', HOLD_RELEASE: 'שחרור מסגרת', TOKEN_UPDATE: 'עדכון אמצעי תשלום',
  CHARGE: 'חיוב סופי (מתוך המסגרת)', CHARGE_EXTRA: 'חיוב נוסף מעבר למסגרת', CHARGE_RETRY: 'חיוב חוזר לאחר עדכון', REFUND: 'זיכוי'
};
var PAYMENT_OP_STATUS_LABELS = { PENDING: 'ממתין', SUCCESS: 'הצליח', FAILED: 'נכשל', VOIDED: 'בוטל', EXPIRED: 'פג תוקף', CREDITED: 'הועבר לזיכוי' };

var Payments = (function () {

  function activeHolds(orderId) {
    return Db.where('Holds', function (h) { return h.orderId === orderId && h.status === 'ACTIVE'; })
      .sort(function (a, b) { return a.createdAt - b.createdAt; });
  }
  function avail(h) { return Util.money(h.amount - (h.used || 0) - (h.released || 0)); }
  function recalcHoldTotal(orderId) {
    var total = Util.sum(activeHolds(orderId), avail);
    Db.update('Orders', orderId, { holdTotal: total });
    return total;
  }
  function activePaymentMethod(customerId) {
    return Db.where('PaymentMethods', function (p) { return p.customerId === customerId && p.active; })
      .sort(function (a, b) { return b.createdAt - a.createdAt; })[0] || null;
  }
  function chargedTotal(orderId) {
    return Util.sum(Db.where('Payments', function (p) {
      return p.orderId === orderId && p.status === 'SUCCESS' && CHARGE_TYPES.indexOf(p.type) >= 0;
    }), function (p) { return p.amount; });
  }

  // ---------------- תשלום בקישור (נדרים פלוס) ----------------
  /**
   * מצב «תשלום בקישור» – פעיל כשמוגדר קישור לדף התשלום (Settings.paymentLinkUrl):
   * ההזמנה מאושרת ללא תפיסת מסגרת; לאחר אישור המשקלים הלקוח מקבל קישור לתשלום הסכום הסופי
   * בדף המאובטח של נדרים פלוס, והמנהל מסמן «שולם» לאחר שהתשלום מופיע בנדרים פלוס.
   */
  function linkMode() { return !!String(Settings.get('paymentLinkUrl') || '').trim(); }
  /**
   * גבייה מראש (זמני, בגלל מגבלה בנדרים פלוס): בתשלום בקישור הלקוח משלם כבר באישור ההזמנה לפי המשקל המרבי.
   * אחרי השקילה: אם שולם יותר מהסכום הסופי – ההפרש נזקף ליתרת זיכוי של הלקוח ומנוכה אוטומטית בהזמנה הבאה.
   */
  function prepayMode() { return linkMode() && Settings.get('prepayMax') !== false; }
  /** המנהל פטר מתשלום מראש את ההזמנה, או את הלקוח (לקוח קבוע): התשלום אחרי השקילה, כמו כשהגבייה מראש כבויה. */
  function noPrepay(order) {
    if (order.noPrepay || Cards.forOrder(order)) return true;
    var c = Db.get('Customers', order.customerId);
    return !!(c && c.noPrepay);
  }
  /** הסכום שההזמנה צריכה לכסות: הסכום הסופי אחרי השקילה; לפני כן – בגבייה מראש, הסכום המרבי. */
  function targetOf(order) {
    if (order.finalAmount != null) return order.finalAmount;
    return prepayMode() && order.status === 'CONFIRMED' && !noPrepay(order) ? (order.maxTotal || 0) : 0;
  }
  /** יתרה לתשלום: היעד פחות מה ששולם ופחות זיכוי שנוצל. לעולם לא שלילי. */
  function dueOf(order) { return Util.money(Math.max(0, targetOf(order) - chargedTotal(order.id) - (order.creditApplied || 0))); }

  // ---------------- יתרת זיכוי ----------------
  function creditBalance(customerId) {
    return Util.money(Util.sum(Db.where('Credits', function (c) { return c.customerId === customerId; }), function (c) { return c.amount; }));
  }
  function creditRows(customerId) {
    return Db.where('Credits', function (c) { return c.customerId === customerId; }).sort(function (a, b) { return b.createdAt - a.createdAt; });
  }
  /** תנועת זיכוי. id קבוע (אופציונלי) מונע רישום כפול בהרצה חוזרת. */
  function addCredit(customerId, amount, kind, order, actor, note, id) {
    amount = Util.money(amount);
    if (!amount) return null;
    if (id && Db.get('Credits', id)) return Db.get('Credits', id);
    var row = { customerId: customerId, amount: amount, kind: kind, orderId: order ? order.id : '', saleId: order ? order.saleId : '', note: note || '', actorId: actor.id };
    if (id) row.id = id;
    row = Db.insert('Credits', row);
    Audit.log(actor, 'CREDIT_' + kind, 'Customer', customerId,
      { amount: amount, orderId: row.orderId, balance: creditBalance(customerId), note: note || '' }, null, row.saleId || null);
    return row;
  }
  /**
   * אחרי אישור/שינוי הזמנה (לפני השקילה): מתאים את הזיכוי שמנוצל בהזמנה לסכום המרבי, וקובע את מצב התשלום.
   * בגבייה מראש: יתרה לתשלום → «ממתין לתשלום» (עם קישור); אין יתרה → «שולם מראש».
   */
  // ---------------- חוב ממכירה קודמת ----------------
  /**
   * הזמנות קודמות של הלקוח (במכירות אחרות) שנשקלו ונשארה בהן יתרה לתשלום – למשל משקל מעל המרבי,
   * או תיקון משקל מרבי. עד שהלקוח מאשר הזמנה חדשה אפשר לשלם אותן בקישור של ההזמנה הישנה.
   * לא כולל «בבדיקת התשלום מראש» – שם המנהל עוד לא בדק אם שולם.
   */
  function openDebts(customerId, exceptSaleId) {
    return Db.where('Orders', function (o) {
      return o.customerId === customerId && o.saleId !== exceptSaleId && o.status === 'CONFIRMED' &&
        o.finalAmount != null && o.paymentStatus === 'AWAITING_PAYMENT';
    }).filter(function (o) { return dueOf(o) > 0; });
  }
  function debtView(o) {
    var s = Sales.get(o.saleId) || {};
    return { orderId: o.id, orderRef: orderRef(o), saleName: s.name || '', due: dueOf(o), payUrl: payUrl(o) };
  }
  /**
   * אישור הזמנה במכירה חדשה: היתרה שלא שולמה בהזמנות קודמות עוברת לחשבון הלקוח כחוב (יתרה שלילית),
   * וההזמנה הקודמת נסגרת כ«החוב הועבר להזמנה הבאה». syncLinkOrder מוסיף את החוב לתשלום בהזמנה החדשה.
   * אם הלקוח בכל זאת משלם אחר כך בקישור הישן – התשלום נזקף לזכותו (זיכוי), ולא נגבה פעמיים.
   */
  function carryDebts(order, actor) {
    openDebts(order.customerId, order.saleId).forEach(function (old) {
      var due = dueOf(old);
      var s = Sales.get(old.saleId) || {};
      addCredit(old.customerId, -due, 'DEBT', old, actor, 'יתרה לתשלום מ' + (s.name || 'מכירה קודמת') + ' (הזמנה ' + orderRef(old) + ') – נוספה להזמנה הבאה');
      Db.update('Orders', old.id, { creditApplied: Util.money((old.creditApplied || 0) + due), paymentStatus: 'CARRIED', debtCarriedTo: order.id });
      Audit.log(actor, 'DEBT_CARRIED', 'Order', old.id, { amount: due, toOrderId: order.id, toSaleId: order.saleId }, null, old.saleId);
      Sales.markDirty(old.saleId);
    });
  }

  function syncLinkOrder(orderId, actor) {
    var order = Db.get('Orders', orderId);
    if (!linkMode() || order.status !== 'CONFIRMED' || order.finalAmount != null) return order;
    if (Cards.forOrder(order)) return Db.update('Orders', order.id, { paymentStatus: 'PAY_LATER' });   // הכול אחרי השקילה: בלי חוב קודם ובלי ניצול זיכוי מראש
    if (prepayMode()) carryDebts(order, actor);
    var applied = Util.money(order.creditApplied || 0);
    var want = 0;
    if (prepayMode()) {
      // יתרה שלילית = חוב: נכנס כולו להזמנה (מגדיל את הסכום לתשלום). זיכוי – עד גובה ההזמנה.
      var available = Util.money(creditBalance(order.customerId) + applied);
      want = Util.money(Math.min(available, Math.max(0, (order.maxTotal || 0) - chargedTotal(order.id))));
    }
    var delta = Util.money(want - applied);
    if (delta > 0) addCredit(order.customerId, -delta, applied < 0 ? 'DEBT_OFFSET' : 'APPLIED', order, actor, applied < 0 ? 'החוב בהזמנה קוזז מיתרת זיכוי' : 'ניצול זיכוי בהזמנה');
    else if (delta < 0 && want < 0) addCredit(order.customerId, -delta, 'DEBT_APPLIED', order, actor, 'חוב ממכירה קודמת נוסף לתשלום בהזמנה זו');
    else if (delta < 0) addCredit(order.customerId, -delta, 'RETURNED', order, actor, 'החזרת זיכוי שלא נוצל (ההזמנה הוקטנה)');
    Db.update('Orders', order.id, { creditApplied: want });
    order = Db.get('Orders', order.id);
    // פטור מתשלום מראש: «ייגבה אחרי השקילה», אלא אם הלקוח כבר שילם את כל הסכום המרבי
    var status = !prepayMode() ? 'PAY_LATER'
      : noPrepay(order) ? (chargedTotal(order.id) + Math.max(0, order.creditApplied || 0) >= (order.maxTotal || 0) - 0.005 && order.maxTotal > 0 ? 'PREPAID' : 'PAY_LATER')
      : (dueOf(order) > 0 ? 'AWAITING_PAYMENT' : 'PREPAID');
    return Db.update('Orders', order.id, { paymentStatus: status, chargedAmount: chargedTotal(order.id) });
  }
  /**
   * ביטול/מחיקה של הזמנה בתשלום בקישור: הזיכוי שנוצל חוזר ליתרה, ומה ששולם עובר ליתרת הזיכוי
   * (שורות התשלום מסומנות «הועבר לזיכוי» כדי שלא ייספרו שוב אם ההזמנה תאושר מחדש).
   */
  function creditBackOrder(order, actor, reason) {
    if (!linkMode() && !order.creditApplied) return 0;
    var applied = Util.money(order.creditApplied || 0);
    if (applied > 0) addCredit(order.customerId, applied, 'RETURNED', order, actor, 'החזרת זיכוי – ' + reason);
    // חוב ממכירה קודמת שנוסף להזמנה – חוזר לחשבון הלקוח (לא נמחק)
    else if (applied < 0) addCredit(order.customerId, applied, 'DEBT', order, actor, 'החוב ממכירה קודמת חזר לחשבון – ' + reason);
    var paid = Db.where('Payments', function (p) { return p.orderId === order.id && p.status === 'SUCCESS' && CHARGE_TYPES.indexOf(p.type) >= 0; });
    var total = Util.sum(paid, function (p) { return p.amount; });
    if (total > 0) {
      addCredit(order.customerId, total, 'CANCELLED', order, actor, 'תשלום על הזמנה שבוטלה – ' + reason);
      Db.updateMany('Payments', paid.map(function (p) { return { id: p.id, patch: { status: 'CREDITED', responseText: (p.responseText || '') + ' · הועבר ליתרת זיכוי' } }; }));
    }
    Db.update('Orders', order.id, { creditApplied: 0, chargedAmount: 0 });
    return Util.money(applied + total);
  }
  /**
   * פטור מתשלום מראש (המנהל): להזמנה אחת (orderId) או ללקוח קבוע (customerId – כל ההזמנות שלו, גם הבאות).
   * הזמנות פתוחות (מאושרות, לפני השקילה) מתעדכנות מיד: יוצאות מ«ממתין לתשלום», בלי תזכורת ובלי ביטול לפי המועד האחרון.
   */
  function setNoPrepay(actor, p) {
    var on = !!p.on, orders;
    if (p.customerId) {
      var c = Db.getOrThrow('Customers', String(p.customerId), 'הלקוח לא נמצא');
      Db.update('Customers', c.id, { noPrepay: on });
      Audit.log(actor, on ? 'NO_PREPAY_ON' : 'NO_PREPAY_OFF', 'Customer', c.id, null);
      orders = Db.where('Orders', function (o) { return o.customerId === c.id && o.status === 'CONFIRMED' && o.finalAmount == null; });
    } else {
      var o = Db.getOrThrow('Orders', String(p.orderId), 'ההזמנה לא נמצאה');
      Db.update('Orders', o.id, { noPrepay: on });
      Audit.log(actor, on ? 'NO_PREPAY_ON' : 'NO_PREPAY_OFF', 'Order', o.id, { saleId: o.saleId }, null, o.saleId);
      orders = o.status === 'CONFIRMED' && o.finalAmount == null ? [Db.get('Orders', o.id)] : [];
    }
    orders.forEach(function (o) {
      if (linkMode()) syncLinkOrder(o.id, actor);
      if (on) Db.update('Orders', o.id, { payClockAt: Time.now(), payRemindedAt: 0 });   // אם יבוטל הפטור – מועד אחרון חדש מעכשיו
      Sales.markDirty(o.saleId);
    });
    return { on: on, orders: orders.length };
  }
  /** עדכון מצב ההזמנה אחרי שנרשם תשלום (ידני או אוטומטי). */
  function afterPayment(orderId, actor) {
    var o = Db.get('Orders', orderId);
    Cards.clearPending(o.id);
    Db.update('Orders', o.id, { payStartedAt: 0 });
    if (o.finalAmount == null) syncLinkOrder(o.id, actor);            // גבייה מראש, לפני השקילה
    else if (o.paymentStatus === 'PAYMENT_CHECK') requestPayment(o, actor, { force: true });   // נמצא התשלום מראש → אישור/זיכוי או בקשת ההפרש בלבד
    else if (!(dueOf(o) > 0)) settleLink(o.id, actor);
    else Db.update('Orders', o.id, { chargedAmount: chargedTotal(o.id), paymentStatus: 'AWAITING_PAYMENT' });
    Sales.markDirty(o.saleId);
  }

  // ---------------- אישור תשלום אוטומטי מנדרים פלוס (Webhook) ----------------
  /**
   * נדרים פלוס שולחת POST על כל עסקה מוצלחת (הגדרות > API > Webhook > «עדכוני עסקאות»), חתום ב-HMAC-SHA256:
   * X-Nedarim-Timestamp + X-Nedarim-Signature = "v1=" + hex(HMAC(secret, ts + "." + rawBody)).
   * הסוד נשמר ב-Cloudflare בשם NEDARIM_WEBHOOK_SECRET. ההזמנה מזוהה לפי «הזמנה XXXXXXXX» בשדה ההערות
   * (נעול בקישור התשלום). עסקה מזוהה נרשמת כתשלום; כל חריגה – התראה למנהל.
   */
  function nedarimWebhook(raw, ts, sig, meta) {
    ts = String(ts || ''); sig = String(sig || '').trim().replace(/^v1=/i, '').toLowerCase();
    // פרטי אבחון לבקשה שנדחתה – בלי ערכים סודיים ובלי תוכן העסקה
    var diag = {
      ip: Util.str(meta && meta.ip, 64), headers: Util.str(meta && meta.headers, 500), bodyLength: String(raw || '').length,
      timestamp: Util.str(ts, 20), signatureLength: sig.length,
      bodyKeys: (function () { try { var j = JSON.parse(raw); return j && typeof j === 'object' ? Object.keys(j).slice(0, 40).join(',') : ''; } catch (x) { return 'לא JSON'; } })()
    };
    var secret = String(Config.get('NEDARIM_WEBHOOK_SECRET', '') || '');
    if (!secret) {
      Alerts.safeRaise('NEDARIM_WEBHOOK', 'התקבל עדכון מנדרים פלוס, אבל מפתח החתימה לא הוגדר ב-Cloudflare (NEDARIM_WEBHOOK_SECRET) – התשלום לא נרשם אוטומטית. יש לסמן «שולם» ידנית.', 'Webhook', '', diag);
      return { ok: false, reason: 'NOT_CONFIGURED' };
    }
    var sec = /^\d{13}$/.test(ts) ? Number(ts) / 1000 : Number(ts);   // גם אם נשלח באלפיות שנייה
    var fresh = /^(\d{9,11}|\d{13})$/.test(ts) && Math.abs(Time.now() / 1000 - sec) <= 300;
    if (!fresh || !Util.safeEqual(Util.hmacHex(ts + '.' + raw, secret), sig)) {
      var why = !ts ? 'חסרה חותמת זמן (הבקשה לא נחתמה – ייתכן שחתימת HMAC לא הופעלה בנדרים)' : !fresh ? 'חותמת זמן ישנה או לא תקינה' : 'חתימה לא תואמת (המפתח בנדרים שונה מהמפתח ב-Cloudflare)';
      Alerts.safeRaise('NEDARIM_WEBHOOK', 'עדכון שהתקבל בשם נדרים פלוס נדחה: ' + why + '. לא נרשם תשלום.', 'Webhook', '', diag);
      return { ok: false, reason: 'SIGNATURE' };
    }
    var j = null;
    try { j = JSON.parse(raw); } catch (x) { j = null; }
    if (!j || typeof j !== 'object') return { ok: false, reason: 'BAD_JSON' };
    if (j.Status === 'Error') return { ok: true, ignored: 'decline' };          // עדכון סירוב
    var txId = String(j.TransactionId || '').replace(/[^0-9A-Za-z\-]/g, '').slice(0, 40);
    if (!txId) return { ok: true, ignored: 'no-transaction' };                  // הקמת הוראת קבע וכו'
    var amount = Util.money(Number(j.Amount));
    var who = Util.str(j.ClientName, 60), ref = (/הזמנה\s+([A-Z0-9]{4,12})/.exec(String(j.Comments || '')) || [])[1] || '';
    var posRef = ref ? '' : ((/קופה\s+([A-Z0-9]{4,12})/.exec(String(j.Comments || '')) || [])[1] || '');   // עסקת קופה
    var info = { transactionId: txId, amount: amount, clientName: who, comments: Util.str(j.Comments, 200), last4: Util.str(j.LastNum, 4), confirmation: Util.str(j.Confirmation, 40) };
    if (!String(j.Confirmation || '').trim()) {
      Alerts.safeRaise('NEDARIM_UNMATCHED', 'עסקה זמנית בנדרים פלוס (ללא מספר אישור – טרם חויבה): ' + Util.fmtMoney(amount) + ', ' + who + '. לא נרשם תשלום.', 'NedarimTransaction', txId, info);
      return { ok: true, ignored: 'temporary' };
    }
    if (String(j.Currency || '1') !== '1' || !(amount > 0)) {
      Alerts.safeRaise('NEDARIM_UNMATCHED', 'תשלום בנדרים פלוס שלא בשקלים או ללא סכום – לא נרשם אוטומטית (' + who + ', עסקה ' + txId + ').', 'NedarimTransaction', txId, info);
      return { ok: true, ignored: 'currency' };
    }
    return Util.withLock(function () {
      if (posRef) { var r = Pos.applyNedarim(txId, amount, posRef, info); if (r) return r; }
      return applyNedarimPayment(txId, amount, ref, info);
    });
  }
  function applyNedarimPayment(txId, amount, ref, info) {
    var opId = 'ndr_' + txId;
    if (Db.get('Payments', opId)) return { ok: true, duplicate: true };
    var order = ref ? Db.first('Orders', function (o) { return orderRef(o) === ref; }) : null;
    if (!order) {
      Alerts.raise('NEDARIM_UNMATCHED', 'התקבל תשלום בנדרים פלוס שלא זוהה להזמנה: ' + Util.fmtMoney(amount) + ', ' + info.clientName +
        ' (עסקה ' + txId + '). יש לבדוק ולסמן ידנית.', 'NedarimTransaction', txId, info);
      return { ok: true, matched: false };
    }
    var sys = { id: 'nedarim', role: 'system' };
    var conf = normConf(info.confirmation);
    // אותו תשלום כבר רשום בהזמנה (ייבוא מהקובץ או סימון ידני עם מספר האישור) – לא רושמים שוב.
    // הבדיקה מוגבלת להזמנה ולסכום, כי מספר אישור של חברת האשראי יכול לחזור בעסקאות שונות.
    // עדכון אוטומטי קודם לא נבדק כאן: הוא מזוהה לפי מספר העסקה בנדרים (opId), ועסקה אחרת היא תשלום נוסף אמיתי.
    var known = conf ? Db.first('Payments', function (x) {
      return x.orderId === order.id && CHARGE_TYPES.indexOf(x.type) >= 0 && (x.status === 'SUCCESS' || x.status === 'CREDITED') &&
        !(x.payload && x.payload.auto) &&
        Math.abs(x.amount - amount) < 0.005 && (confKey(x.transactionId) === confKey(conf) || confKey(x.payload && x.payload.confirmation) === confKey(conf));
    }) : null;
    if (known) {
      Audit.log(sys, 'PAYMENT_AUTO_ALREADY_RECORDED', 'Order', order.id, { paymentId: known.id, amount: amount, transactionId: txId, confirmation: conf, saleId: order.saleId }, known.id, order.saleId);
      return { ok: true, duplicate: true, orderId: order.id };
    }
    // התשלום כבר סומן «שולם» ידנית באותו סכום בלי מספר אישור – כנראה אותו תשלום. לא רושמים שוב:
    // מספר האישור נשמר על הסימון הידני (כך גם ייבוא עתידי יזהה אותו), והמנהל מקבל התראה לבדיקה.
    var man = unidentifiedManual(order.id).filter(function (m) { return Math.abs(m.amount - amount) < 0.005; })[0];
    if (man) {
      Db.update('Payments', man.id, { payload: Object.assign({}, man.payload, { confirmation: conf, nedarimTransactionId: txId, linkedAuto: true }) });
      Audit.log(sys, 'PAYMENT_AUTO_LINKED_TO_MANUAL', 'Order', order.id, { paymentId: man.id, amount: amount, transactionId: txId, confirmation: conf, saleId: order.saleId }, man.id, order.saleId);
      Alerts.raise('NEDARIM_LINKED_MANUAL', 'התקבל מנדרים פלוס אישור על תשלום של ' + Util.fmtMoney(amount) + ' מ' + Auth.orderCustomerName(order) + ' (הזמנה ' + orderRef(order) +
        '), שכבר סומן «שולם» ידנית באותו סכום. התשלום לא נרשם פעם שנייה, ומספר האישור ' + conf + ' נשמר על הסימון הידני. ' +
        'אם הלקוח באמת שילם פעמיים – יש לבדוק בנדרים פלוס ולסמן את התשלום הנוסף ידנית עם מספר האישור שלו.', 'Order', order.id, info, order.saleId);
      return { ok: true, matched: true, orderId: order.id, linkedToManual: man.id };
    }
    var dueBefore = order.status === 'CONFIRMED' ? dueOf(order) : 0;
    Db.insert('Payments', {
      id: opId, orderId: order.id, customerId: order.customerId, saleId: order.saleId, type: 'CHARGE', amount: amount, status: 'SUCCESS',
      transactionId: txId, responseText: 'שולם בנדרים פלוס – אושר אוטומטית', payload: { auto: true, last4: info.last4, confirmation: info.confirmation }, actorId: sys.id
    });
    Audit.log(sys, 'PAYMENT_RECEIVED_AUTO', 'Order', order.id, { amount: amount, transactionId: txId, due: dueBefore, saleId: order.saleId }, opId, order.saleId);
    if (order.status !== 'CONFIRMED') {
      // תשלום על הזמנה שבוטלה – כל הסכום נשמר ללקוח כזיכוי
      creditBackOrder(Db.get('Orders', order.id), sys, 'תשלום שהתקבל אחרי ביטול ההזמנה');
      Alerts.raise('NEDARIM_OVERPAID', 'התקבל תשלום של ' + Util.fmtMoney(amount) + ' על הזמנה שבוטלה (' + Auth.orderCustomerName(order) + '). הסכום נשמר ללקוח כזיכוי.', 'Order', order.id, info, order.saleId);
      return { ok: true, matched: true, orderId: order.id, credited: true };
    }
    if (amount > dueBefore + 0.009) {
      Alerts.raise('NEDARIM_OVERPAID', 'תשלום עודף בנדרים פלוס: ' + Auth.orderCustomerName(order) + ' שילם/ה ' + Util.fmtMoney(amount) + ' כשהיתרה לתשלום הייתה ' +
        Util.fmtMoney(dueBefore) + '. ההפרש יישמר ללקוח כזיכוי (אפשר גם להחזיר בנדרים ולאפס את הזיכוי).', 'Order', order.id, info, order.saleId);
    }
    afterPayment(order.id, sys);
    return { ok: true, matched: true, orderId: order.id };
  }

  /** הלקוח לחץ על «לתשלום»: עד 30 דקות (או עד שהתשלום נקלט) מוצגת הודעה במקום הכפתור, כדי שלא ישלם פעמיים. */
  function payStarted(user, p) {
    var order = Orders.getOwned(user, Util.str(p.orderId, 64));
    if (['AWAITING_PAYMENT', 'PAYMENT_CHECK', 'CARD_DECLINED'].indexOf(order.paymentStatus) >= 0) Db.update('Orders', order.id, { payStartedAt: Time.now(), payStartedDue: dueOf(order) });
    return { ok: true };
  }
  function payPending(order) {
    return ['AWAITING_PAYMENT', 'PAYMENT_CHECK', 'CARD_DECLINED'].indexOf(order.paymentStatus) >= 0 && order.payStartedAt > Time.now() - 30 * 60000 &&
      Math.abs((order.payStartedDue || 0) - dueOf(order)) < 0.01;
  }

  /** המנהל קובע יתרת זיכוי חדשה ללקוח (למשל 0 אחרי החזר כספי בנדרים). נרשמת תנועת תיקון בהפרש. */
  function setCredit(actor, p) {
    var c = Db.getOrThrow('Customers', Util.str(p.customerId, 64), 'הלקוח לא נמצא');
    var target = Util.money(p.balance);
    Util.assert(isFinite(target) && target >= 0, 'VALIDATION', 'יתרת הזיכוי חייבת להיות 0 או יותר');
    var note = Util.str(p.note, 300);
    Util.assert(note, 'VALIDATION', 'יש לכתוב סיבה (למשל: הוחזר כסף בנדרים פלוס)');
    var delta = Util.money(target - creditBalance(c.id));
    if (delta) addCredit(c.id, delta, 'ADJUST', null, actor, note);
    return { customerId: c.id, balance: creditBalance(c.id), rows: creditRows(c.id) };
  }
  /** אחרי השקילה: אם שולם (כולל זיכוי) יותר מהסכום הסופי – ההפרש נזקף ליתרת הזיכוי. אחרת – אישור תשלום מלא. */
  /** silent – בלי מייל ללקוח (העדכון מוצג לו בדף, או נשלח במייל אחר). */
  function settleLink(orderId, actor, silent) {
    var order = Db.get('Orders', orderId);
    var charged = chargedTotal(order.id);
    var over = Math.max(0, Util.money(charged + (order.creditApplied || 0) - order.finalAmount));
    // תוספת לזיכוי ביחס למה שכבר נזקף (למשל תשלום כפול שהגיע אחרי הסגירה). המזהה תלוי בסכום המצטבר → אידמפוטנטי.
    var add = Util.money(over - (order.creditEarned || 0));
    if (add > 0) addCredit(order.customerId, add, 'EARNED', order, actor,
      (order.creditEarned > 0 ? 'תשלום עודף על הזמנה שכבר הושלמה' : 'הפרש בין המשקל המרבי למשקל בפועל'), 'cre_' + order.id + '_' + Math.round(over * 100) +
      // אחרי תיקון זיכוי (המשקל עודכן הלוך-חזור) – מזהה חדש, כדי שהזיכוי יירשם שוב
      (function (n) { return n ? '_' + n : ''; })(Db.where('Credits', function (c) { return c.orderId === order.id && c.kind === 'ADJUST'; }).length));
    var wasCharged = order.paymentStatus === 'CHARGED';
    Db.update('Orders', orderId, { paymentStatus: 'CHARGED', chargedAmount: charged, creditEarned: over, retryAllowance: 0 });
    if (wasCharged && !(add > 0)) return Db.get('Orders', orderId);
    Audit.log(actor, 'FINAL_CHARGE_COMPLETED', 'Order', orderId,
      { finalAmount: order.finalAmount, charged: charged, creditApplied: order.creditApplied || 0, creditEarned: over, saleId: order.saleId });
    var o = Db.get('Orders', orderId), sale = Sales.get(o.saleId);
    if (silent) { Sales.markDirty(o.saleId); return o; }
    if (add > 0) Notify.creditEarned(o, sale, Util.money(charged + (o.creditApplied || 0)), add, creditBalance(o.customerId));
    else Notify.chargeReceipt(o, sale, Weights.cartons(orderId));
    Sales.markDirty(o.saleId);
    return o;
  }
  /** מספר הזמנה קצר לזיהוי התשלום בנדרים פלוס (מופיע בשדה «עבור»). */
  function orderRef(order) { return String(order.id).replace(/^[a-z]+_/, '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toUpperCase(); }
  /** קישור התשלום ללקוח: סכום נעול, תשלום אחד בשקלים, שם וטלפון ממולאים, ומספר ההזמנה בשדה «עבור». */
  function payUrl(order) {
    var base = String(Settings.get('paymentLinkUrl') || '').trim();
    var due = dueOf(order);
    if (!base || !(due > 0)) return '';
    var c = Db.get('Customers', order.customerId) || {};
    var sale = Sales.get(order.saleId) || {};
    var q = [
      ['Amount', String(due)], ['AmountLock', '1'], ['ClientName', c.name || ''], ['Phone', Util.phoneLocal(c.phone)],
      ['comment', 'הזמנה ' + orderRef(order) + (sale.name ? ' – ' + sale.name : '')],
      // מספר ההזמנה בשדה ההערות, נעול – כך התשלום מזוהה אוטומטית בעדכון מנדרים (Webhook)
      ['Avour', 'הזמנה ' + orderRef(order)], ['AvourLock', '1'],
      ['Redirect', Config.appLink('sale', { sale: order.saleId })],
      ['OnlyShekel', '1'], ['OnlyNormal', '1'], ['PaymentLock', '1'], ['HideParameters', '1']
    ].filter(function (kv) { return kv[1] !== ''; })
      .map(function (kv) { return kv[0] + '=' + encodeURIComponent(kv[1]); }).join('&');
    return base + (base.indexOf('?') >= 0 ? '&' : '?') + q;
  }
  /**
   * המשקלים כבר הוזנו, אבל הלקוח עוד לא אישר אותם: הסכום לפי המשקל בפועל ומה שנשאר לשלם. אחרת null.
   * במצב הזה לא מציעים לשלם לפי המשקל המרבי – קודם מאשרים, ואז משלמים את המחיר המדויק.
   */
  function awaitingApproval(order) {
    if (order.status !== 'CONFIRMED' || order.finalAmount != null || order.weightsStatus !== 'OPEN' || order.paymentStatus !== 'AWAITING_PAYMENT') return null;
    if (Settings.weightsPause()) return null;   // אי אפשר לאשר עכשיו – לא חוסמים את התשלום
    var list = Weights.cartons(order.id).filter(function (c) { return c.status !== 'REMOVED' && !c.unit; });
    var sale = Sales.get(order.saleId);
    if (!sale || sale.status !== 'WEIGHTS_OPEN' || !list.length || Weights.missingCount(order, list)) return null;
    var total = Weights.view(order, sale).runningTotal;
    return { total: total, due: Util.money(Math.max(0, total - chargedTotal(order.id) - (order.creditApplied || 0))) };
  }
  /** מה שהלקוח רואה: קישור לסכום המעודכן, או בקשה לאשר קודם את המשקלים. payCheck – לא רשום אצלנו תשלום מראש. */
  function customerPay(order) {
    var wait = awaitingApproval(order), check = order.paymentStatus === 'PAYMENT_CHECK';
    return { payUrl: !wait && (check || order.paymentStatus === 'AWAITING_PAYMENT' || order.paymentStatus === 'CARD_DECLINED') ? payUrl(order) : '', payWait: wait, payCheck: check };
  }
  function liveKey(id) { return Util.hmacHex('pay:' + id, Config.require('PASSWORD_PEPPER')).slice(0, 32); }
  /** קישור למיילים: דף באתר שמציג תמיד את הסכום הנוכחי (קישור ישיר לנדרים ננעל על הסכום שהיה ביום השליחה). */
  function liveUrl(order) { return payUrl(order) ? Config.appLink('pay', { order: order.id, k: liveKey(order.id) }) : ''; }
  /** דף התשלום מהמייל, בלי התחברות. מחזיר רק את מה שדרוש לתשלום, ורק עם מפתח תקין. */
  function payPage(p) {
    var id = Util.str(p.orderId, 64);
    var order = id && Util.safeEqual(Util.str(p.k, 64), liveKey(id)) ? Db.get('Orders', id) : null;
    Util.assert(order, 'NOT_FOUND', 'הקישור לא תקין. אפשר לשלם מהאזור האישי.');
    var x = customerPay(order), due = dueOf(order), active = order.status === 'CONFIRMED';
    return {
      orderId: order.id, orderRef: orderRef(order), saleName: (Sales.get(order.saleId) || {}).name || '', due: due, finalAmount: order.finalAmount,
      state: !active ? 'CANCELLED' : x.payWait ? 'WAIT' : x.payUrl ? 'PAY' : 'NONE', payUrl: active ? x.payUrl : '', payWait: x.payWait, payCheck: x.payCheck
    };
  }
  function maxInstallments() {
    var n = Math.floor(Number(Settings.get('maxInstallments')));
    return n >= 1 ? Math.min(36, n) : 1;
  }
  /**
   * קישורים לחלוקה לתשלומים, מתוך קישור התשלום הרגיל (תשלום אחד): [{ n, url, each }].
   * בדף של נדרים אין פרמטר «עד X תשלומים», ולכן כל קישור נעול למספר שנבחר (Payment + PaymentLock).
   * נדרים לא מאפשרים פחות מ-10 ₪ לתשלום. אותו חישוב ב-App.html (payButton).
   */
  function installmentLinks(url) {
    var amount = Number((/[?&]Amount=([0-9.]+)/.exec(String(url || '')) || [])[1]), out = [];
    if (!(amount > 0) || url.indexOf('PaymentLock=1') < 0) return out;
    for (var n = 2; n <= maxInstallments() && amount / n >= 10; n++) {
      out.push({ n: n, url: url.replace('PaymentLock=1', 'Payment=' + n + '&PaymentLock=1'), each: Util.money(amount / n) });
    }
    return out;
  }
  /**
   * הגנה: בגבייה מראש, הזמנה שהגיעה לשקילה בלי שום תשלום רשום (ובלי זיכוי) – כנראה התשלום מראש לא נקלט במערכת.
   * לא שולחים ללקוח בקשה על הסכום המלא; המנהל בודק בנדרים ומסמן «שולם» או שולח את הבקשה ידנית.
   * הזמנות שאושרו כשהגבייה מראש לא הייתה פעילה (PAY_LATER) משלמות אחרי השקילה כרגיל.
   */
  function needsPaymentCheck(order) {
    return prepayMode() && order.finalAmount != null && !(chargedTotal(order.id) > 0) && !(order.creditApplied > 0) &&
      order.payBeforeWeights !== 'PAY_LATER';
  }
  /** במקום חיוב: העברת ההזמנה ל«ממתין לתשלום» ושליחת קישור לתשלום ללקוח. אידמפוטנטי. opts.force – בלי עצירה לבדיקה. */
  function requestPayment(order, actor, opts) {
    var charged = chargedTotal(order.id);
    if (!(dueOf(order) > 0)) return settleLink(order.id, actor, !!(opts && opts.silent));
    if (activeHolds(order.id).length) releaseHolds(order, null, actor, 'PAY_BY_LINK');
    if (!(opts && opts.force) && needsPaymentCheck(order)) {
      if (order.paymentStatus !== 'PAYMENT_CHECK') {
        Db.update('Orders', order.id, { paymentStatus: 'PAYMENT_CHECK', chargedAmount: charged });
        Audit.log(actor, 'PAYMENT_CHECK_HELD', 'Order', order.id, { finalAmount: order.finalAmount, saleId: order.saleId }, null, order.saleId);
        Alerts.raise('PAYMENT_CHECK', 'לא נשלחה בקשת תשלום ל' + Auth.orderCustomerName(order) + ': המשקלים אושרו (' + Util.fmtMoney(order.finalAmount) +
          '), אבל לא רשום במערכת תשלום מראש על ההזמנה. יש לבדוק בנדרים פלוס (הזמנה ' + orderRef(order) + '): אם שולם – «סימון כשולם» בסכום ששולם; ' +
          'אם לא שולם – «שליחת בקשת תשלום ללקוח».', 'Sale', order.saleId,
          { orderId: order.id, orderRef: orderRef(order), customerName: Auth.orderCustomerName(order), finalAmount: order.finalAmount, saleId: order.saleId }, order.saleId);
        Sales.markDirty(order.saleId);
      }
      return Db.get('Orders', order.id);
    }
    if (order.paymentStatus !== 'AWAITING_PAYMENT' || (opts && opts.resend)) {
      Db.update('Orders', order.id, { paymentStatus: 'AWAITING_PAYMENT', chargedAmount: charged });
      var o = Db.get('Orders', order.id);
      Audit.log(actor, 'PAYMENT_REQUESTED', 'Order', order.id, { finalAmount: o.finalAmount, due: dueOf(o), saleId: o.saleId }, null, o.saleId);
      if (!(opts && opts.silent)) Notify.paymentRequest(o, Sales.get(o.saleId), dueOf(o), payUrl(o), !!(opts && opts.resend), opts && opts.tag);
      Sales.markDirty(o.saleId);
    }
    return Db.get('Orders', order.id);
  }
  /**
   * הסכום הסופי של הזמנה נעולה השתנה (המנהל הזין משקל בפועל במקום המשקל המרבי): תהליך התשלום ממשיך כרגיל –
   * יתרה לתשלום → בקשת תשלום על ההפרש בלבד; שולם יותר → ההפרש ליתרת הזיכוי.
   * אם כבר נזקף זיכוי גדול מהנדרש עכשיו (המשקל עלה) – הזיכוי העודף מבוטל לפני חישוב היתרה.
   */
  function afterFinalChange(orderId, actor, opts) {
    var o = Db.get('Orders', orderId);
    if (Cards.onFinalChange(o)) return Db.get('Orders', orderId);
    if (o.paymentStatus === 'PAYMENT_CHECK') return o;    // עדיין בבדיקת התשלום מראש – הסכום המעודכן ייכנס בבדיקה
    var over = Math.max(0, Util.money(chargedTotal(o.id) + (o.creditApplied || 0) - o.finalAmount));
    if ((o.creditEarned || 0) > over + 0.009) {
      addCredit(o.customerId, -Util.money(o.creditEarned - over), 'ADJUST', o, actor, 'תיקון זיכוי – עודכן משקל בפועל');
      Db.update('Orders', o.id, { creditEarned: over });
      o = Db.get('Orders', o.id);
    }
    Db.update('Orders', o.id, { payStartedAt: 0 });
    return requestPayment(Db.get('Orders', o.id), actor, { resend: true, silent: !!(opts && opts.silent), force: !!(opts && opts.force) || o.paymentStatus === 'AWAITING_PAYMENT', tag: opts && opts.tag });   // כבר נשלחה בקשה – לא חוזרים לבדיקה
  }
  /** המנהל בדק ולא נמצא תשלום מראש: שליחת בקשת התשלום (עם קישור) ללקוח. */
  function adminRequestPayment(actor, p) {
    var order = Db.getOrThrow('Orders', Util.str(p.orderId, 64), 'ההזמנה לא נמצאה');
    Util.assert(order.status === 'CONFIRMED' && order.finalAmount != null && order.paymentStatus === 'PAYMENT_CHECK', 'STATE',
      'אפשר לשלוח בקשה רק להזמנה שממתינה לבדיקת התשלום');
    Audit.log(actor, 'PAYMENT_CHECK_RELEASED', 'Order', order.id, { due: dueOf(order), saleId: order.saleId }, null, order.saleId);
    requestPayment(order, actor, { force: true });
    return Orders.adminView(order.id);
  }
  // ---------------- ייבוא תשלומים מקובץ (נדרים פלוס) ----------------
  /** תשלום שכבר נרשם במערכת לפי מספר האישור (ייבוא קודם, סימון ידני עם אותה אסמכתה, או עדכון אוטומטי מנדרים). */
  function paymentByConfirmation(conf) {
    return Db.first('Payments', function (x) {
      return CHARGE_TYPES.indexOf(x.type) >= 0 && (x.status === 'SUCCESS' || x.status === 'CREDITED') &&
        (confKey(x.transactionId) === confKey(conf) || confKey(x.payload && x.payload.confirmation) === confKey(conf));
    });
  }
  /** מספר אישור כפי שמגיע מהאקסל או מהמנהל: בלי רווחים ובלי ".0" שאקסל מוסיף למספרים. */
  function normConf(v) { return String(v == null ? '' : v).trim().replace(/\.0+$/, ''); }
  /**
   * מפתח להשוואת מספרי אישור: בלי אפסים בהתחלה. אקסל מוחק אפסים מובילים כשהעמודה נשמרת כמספר,
   * כך שאותו תשלום יכול להגיע פעם כ-010723 ופעם כ-10723 – זה אותו מספר אישור.
   */
  function confKey(v) { var s = normConf(v); return s ? (s.replace(/^0+(?=.)/, '') || '0') : ''; }
  /**
   * תשלומים שסומנו ידנית בלי מספר אישור מזוהה (לפני שהשדה נקרא «מספר אישור בנדרים», או שנשאר ריק).
   * ייבוא לא יכול לדעת אם שורה מהקובץ היא אותו תשלום – לכן הוא לא נרשם בלי אישור מפורש של המנהל.
   */
  /** תשלום שסומן ידנית מחוץ לנדרים פלוס (צ'ק, מזומן, העברה) – לא מושווה לקובץ של נדרים. */
  function isOutside(x) { return !!(x && x.payload && x.payload.manual && x.payload.method && x.payload.method !== 'NEDARIM'); }
  function unidentifiedManual(orderId) {
    return Db.where('Payments', function (x) {
      return x.orderId === orderId && x.status === 'SUCCESS' && CHARGE_TYPES.indexOf(x.type) >= 0 &&
        x.payload && x.payload.manual && !isOutside(x) && !String(x.payload.confirmation || '').trim();
    });
  }
  /**
   * ייבוא תשלומים שהתקבלו בנדרים פלוס (רשימה מהאקסל): כל שורה = מפתח הזמנה, סכום, מספר אישור.
   * dryRun – תצוגה מקדימה בלבד. שורה שמספר האישור שלה כבר רשום מדולגת, כך שאפשר לייבא שוב את אותה רשימה.
   * הזמנה שכבר יש בה תשלום שסומן ידנית בלי מספר אישור – השורה מסומנת «ייתכן שכבר רשום» ולא נרשמת,
   * אלא אם המנהל אישר אותה במפורש (p.force = רשימת מספרי אישור).
   * אחרי הרישום כל הזמנה מתעדכנת פעם אחת: לפני השקילה – «שולם מראש»; אחרי השקילה – אישור/זיכוי, או בקשה חדשה להפרש בלבד.
   */
  /**
   * עסקה שחולקה לתשלומים: בקובץ של נדרים מופיע סכום התשלום הראשון בלבד («1/3»), אבל הלקוח שילם את כל העסקה.
   * n = מספר התשלומים. הסכום המלא = n × הסכום; הפרש אגורות מעיגול – לפי היתרה לתשלום (due).
   */
  function installmentTotal(amount, times, n, due) {
    var t = Util.money(amount * times);
    return due > 0 && Math.abs(t - due) <= 0.01 * n + 0.001 ? due : t;
  }
  function importPayments(actor, p) {
    var list = Array.isArray(p.rows) ? p.rows.slice(0, 2000) : [];
    Util.assert(list.length, 'VALIDATION', 'לא נמצאו שורות לייבוא');
    var dry = p.dryRun === true || p.dryRun === 'true';
    var forced = {};
    (Array.isArray(p.force) ? p.force : []).slice(0, 2000).forEach(function (c) { c = confKey(c); if (c) forced[c] = true; });
    var refs = {};
    Db.all('Orders').forEach(function (o) { refs[orderRef(o)] = o; });
    var out = { dryRun: dry, rows: [], recorded: 0, duplicates: 0, possible: 0, skipped: 0, errors: 0, fixed: 0, orders: [] };
    var touched = {}, seen = {};
    list.forEach(function (r, i) {
      var ref = String(r.ref || '').trim().slice(0, 60).toUpperCase();
      var conf = normConf(r.confirmation);
      var amt = Util.money(Number(String(r.amount == null ? '' : r.amount).replace(/[^0-9.\-]/g, '')));
      var row = { line: Number(r.line) >= 1 ? Math.floor(Number(r.line)) : i + 1, ref: ref, amount: amt, confirmation: conf };
      // שורה שהדפדפן סימן שלא נרשמת (תשלום קופה, עסקה שלא אושרה, לא תשלום על הזמנה) – מוצגת עם הסיבה בלבד.
      if (r.skip) { row.result = Util.str(r.skip, 120); out.skipped++; out.rows.push(row); return; }
      var order = refs[ref];
      if (order) { row.customerName = Auth.orderCustomerName(order); row.orderId = order.id; }
      var n = Math.floor(Number(r.installments) || 1), first = amt, known = null, other = null;
      if (n < 2 || n > 36) n = 1;
      if (n > 1) { row.installments = n; row.each = first; }
      if (order && conf) {
        known = Db.first('Payments', function (x) {
          return x.orderId === order.id && CHARGE_TYPES.indexOf(x.type) >= 0 && (x.status === 'SUCCESS' || x.status === 'CREDITED') &&
            (confKey(x.transactionId) === confKey(conf) || confKey(x.payload && x.payload.confirmation) === confKey(conf));
        });
        other = known ? null : paymentByConfirmation(conf);
      }
      // ייבוא קודם רשם רק את התשלום הראשון מתוך n – משלימים לסכום העסקה
      var partial = n > 1 && known && !(known.payload && known.payload.installments) && !isOutside(known) && Math.abs(known.amount - first) < 0.005 && !seen[confKey(conf)];
      if (partial && known.status === 'SUCCESS' && order.status === 'CONFIRMED') {
        var add = installmentTotal(first, n - 1, n, dueOf(order));
        row.amount = Util.money(first + add); row.fixed = true; row.result = dry ? 'יירשם' : 'נרשם';
        seen[confKey(conf)] = true;
        if (!dry) {
          Db.update('Payments', known.id, { amount: row.amount, payload: Object.assign({}, known.payload, { installments: n, installmentAmount: first }) });
          Audit.log(actor, 'PAYMENT_INSTALLMENTS_FIXED', 'Order', order.id, { paymentId: known.id, before: first, amount: row.amount, installments: n, confirmation: conf, saleId: order.saleId }, known.id, order.saleId);
        }
        out.recorded++; out.fixed++;
        touched[order.id] = Util.money((touched[order.id] || 0) + add);
        out.rows.push(row); return;
      }
      if (n > 1 && order) { amt = installmentTotal(first, n, n, order.status === 'CONFIRMED' ? dueOf(order) : 0); row.amount = amt; }
      if (!order) row.result = 'הזמנה לא נמצאה';
      else if (!(amt > 0)) row.result = 'סכום לא תקין';
      else if (!/^[0-9A-Za-z\-]{1,40}$/.test(conf)) row.result = 'חסר מספר אישור';
      else if (partial) row.result = 'נרשם רק התשלום הראשון מתוך ' + n + ', וההזמנה בוטלה – יש לתקן את הזיכוי ידנית';
      else if (seen[confKey(conf)] || known) row.result = 'כבר רשום';
      // מספר אישור יכול לחזור אצל לקוחות שונים – לא מדלגים בשקט
      else if (other) row.result = 'מספר האישור כבר רשום בהזמנה אחרת (' + orderRef({ id: other.orderId }) + ') – לא נרשם, יש לבדוק';
      else if (!forced[confKey(conf)]) {
        var man = unidentifiedManual(order.id);
        if (man.length) {
          row.result = 'ייתכן שכבר רשום';
          row.possible = true;
          row.manual = man.map(function (m) { return { amount: m.amount, reference: m.transactionId || '', createdAtText: Time.fmt(m.createdAt) }; });
        }
      }
      if (row.result) {
        if (row.result === 'כבר רשום') out.duplicates++; else if (row.possible) out.possible++; else out.errors++;
        out.rows.push(row); return;
      }
      seen[confKey(conf)] = true;
      if (!dry) {
        var id = 'imp_' + conf.replace(/[^0-9A-Za-z]/g, '');
        Db.insert('Payments', {
          id: Db.get('Payments', id) ? Util.id('imp') : id, orderId: order.id, customerId: order.customerId, saleId: order.saleId,
          type: 'CHARGE', amount: amt, status: 'SUCCESS', transactionId: conf, responseText: 'שולם בנדרים פלוס – יובא מקובץ',
          payload: Object.assign({ imported: true, confirmation: conf, payer: Util.str(r.payer, 80) }, n > 1 ? { installments: n, installmentAmount: first } : {}), actorId: actor.id
        });
        Audit.log(actor, 'PAYMENT_IMPORTED', 'Order', order.id, { amount: amt, installments: n > 1 ? n : undefined, confirmation: conf, forced: !!forced[confKey(conf)] || undefined, saleId: order.saleId }, null, order.saleId);
      }
      row.result = dry ? 'יירשם' : 'נרשם';
      out.recorded++;
      touched[order.id] = Util.money((touched[order.id] || 0) + amt);
      out.rows.push(row);
    });
    Object.keys(touched).forEach(function (oid) {
      var o = Db.get('Orders', oid), paid = touched[oid];
      var info = { orderId: oid, customerName: Auth.orderCustomerName(o), ref: orderRef(o), paid: paid };
      if (o.status !== 'CONFIRMED') {
        if (!dry) creditBackOrder(o, actor, 'תשלום על הזמנה שבוטלה (ייבוא)');
        info.result = 'הזמנה מבוטלת – הסכום יישמר ללקוח כזיכוי';
      } else if (dry) {
        var cap = dueOf(o);
        info.result = paid < cap - 0.009
          ? (o.finalAmount == null ? 'שולם חלקית – נותר ' : 'תישלח ללקוח בקשה חדשה להפרש בלבד: ') + Util.fmtMoney(cap - paid)
          : paid > cap + 0.009
            ? (o.finalAmount == null ? 'שולם מראש, יותר מהנדרש – ההפרש יישמר כזיכוי אחרי השקילה' : 'שולם – ' + Util.fmtMoney(paid - cap) + ' יישמרו ללקוח כזיכוי')
            : (o.finalAmount == null ? 'שולם מראש' : 'שולם במלואו');
      } else if (o.finalAmount == null) {
        syncLinkOrder(oid, actor);
        var a = Db.get('Orders', oid);
        info.result = dueOf(a) > 0 ? 'שולם חלקית – נותר ' + Util.fmtMoney(dueOf(a)) : 'שולם מראש';
      } else {
        Db.update('Orders', oid, { payStartedAt: 0 });
        requestPayment(Db.get('Orders', oid), actor, { force: true, resend: true });
        var b = Db.get('Orders', oid);
        info.result = b.paymentStatus === 'CHARGED'
          ? (b.creditEarned > 0 ? 'שולם – ' + Util.fmtMoney(b.creditEarned) + ' נשמרו ללקוח כזיכוי' : 'שולם במלואו')
          : 'נשלחה ללקוח בקשה חדשה להפרש בלבד: ' + Util.fmtMoney(dueOf(b));
      }
      out.orders.push(info);
      if (!dry) Sales.markDirty(o.saleId);
    });
    if (!dry) Audit.log(actor, 'PAYMENTS_IMPORT', 'Payments', '', { recorded: out.recorded, fixed: out.fixed, duplicates: out.duplicates, possible: out.possible, skipped: out.skipped, errors: out.errors });
    return out;
  }

  // ---------------- ביטול תשלומים כפולים מייבוא ----------------
  /**
   * ייבוא קודם רשם שוב תשלומים שכבר סומנו «שולם» ידנית (בלי מספר אישור), והלקוח קיבל זיכוי שגוי.
   * הסריקה מוצאת הזמנות שיש בהן תשלום מיובא ותשלום ידני באותו סכום, ומחשבת מה ישתנה אם המיובא יבוטל.
   * הזמנה נכנסת לרשימת הביטול רק כשהתיקון בטוח: אחרי הביטול אין יתרה לתשלום, ויתרת הזיכוי של הלקוח מכסה את הזיכוי
   * שיבוטל. אחרת – לרשימת «לבדיקה ידנית» (למשל הלקוח כבר ניצל את הזיכוי בהזמנה אחרת, או שההזמנה בוטלה).
   */
  function dupScan(saleId) {
    var byOrder = {};
    Db.where('Payments', function (x) {
      return (!saleId || x.saleId === saleId) && CHARGE_TYPES.indexOf(x.type) >= 0 && (x.status === 'SUCCESS' || x.status === 'CREDITED') &&
        x.payload && (x.payload.imported || x.payload.auto || (x.payload.manual && !isOutside(x)));
    }).sort(function (a, b) { return a.createdAt - b.createdAt; })
      .forEach(function (x) { (byOrder[x.orderId] = byOrder[x.orderId] || []).push(x); });
    var items = [], review = [], balances = {};
    var pub = function (x) {
      return { id: x.id, amount: x.amount, status: x.status, createdAtText: Time.fmt(x.createdAt),
        reference: x.transactionId || '', note: (x.payload && x.payload.note) || '' };
    };
    Object.keys(byOrder).sort().forEach(function (oid) {
      var list = byOrder[oid];
      var imp = list.filter(function (x) { return x.payload.imported || x.payload.auto; });
      var man = list.filter(function (x) { return x.payload.manual; });
      var used = {}, pairs = [];
      imp.forEach(function (i) {
        var conf = String(i.payload.confirmation || i.transactionId || '');
        var m = man.filter(function (x) {
          var mc = String(x.payload.confirmation || '').trim();
          // ידני עם מספר אישור אחר – תשלום אחר, לא כפילות
          return !used[x.id] && Math.abs(x.amount - i.amount) < 0.005 && (!mc || confKey(mc) === confKey(conf));
        })[0];
        if (m) { used[m.id] = true; used[i.id] = true; pairs.push({ imported: i, manual: m, confirmation: conf }); }
      });
      // אותו תשלום נרשם פעמיים מנדרים (למשל אותו דוח יובא פעמיים, ופעם אקסל מחק את האפס שבתחילת מספר האישור):
      // התשלום המאוחר מבוטל, והראשון נשאר.
      imp.forEach(function (later, n) {
        if (used[later.id]) return;
        var lk = confKey(later.payload.confirmation || later.transactionId);
        if (!lk) return;
        var first = imp.slice(0, n).filter(function (x) {
          return !used[x.id] && Math.abs(x.amount - later.amount) < 0.005 && confKey(x.payload.confirmation || x.transactionId) === lk;
        })[0];
        if (first) { used[first.id] = true; used[later.id] = true; pairs.push({ imported: later, manual: first, confirmation: normConf(later.payload.confirmation || later.transactionId), twice: true }); }
      });
      if (!pairs.length) return;
      var o = Db.get('Orders', oid);
      if (!o) return;
      var item = {
        orderId: o.id, saleId: o.saleId, ref: orderRef(o), customerId: o.customerId,
        customerName: Auth.orderCustomerName(o), customerPhone: Auth.orderCustomerPhone(o),
        pairs: pairs.map(function (pr) { return { confirmation: pr.confirmation, twice: !!pr.twice, keptConfirmation: pr.twice ? normConf(pr.manual.payload.confirmation || pr.manual.transactionId) : '', imported: pub(pr.imported), manual: pub(pr.manual) }; }),
        voidAmount: Util.sum(pairs, function (pr) { return pr.imported.amount; }), finalAmount: o.finalAmount, charged: chargedTotal(o.id)
      };
      item.newCharged = Util.money(item.charged - item.voidAmount);
      if (!(o.customerId in balances)) balances[o.customerId] = creditBalance(o.customerId);
      item.balance = balances[o.customerId];
      var applied = Util.money(o.creditApplied || 0);
      var bad = pairs.some(function (pr) { return pr.imported.status !== 'SUCCESS' || pr.manual.status !== 'SUCCESS'; });
      if (o.status !== 'CONFIRMED' || bad) {
        item.reason = 'ההזמנה בוטלה והתשלומים כבר הועברו ליתרת הזיכוי – יש לבדוק ידנית ולקבוע את יתרת הזיכוי';
        review.push(item); return;
      }
      if (o.finalAmount != null) {
        item.newOver = Math.max(0, Util.money(item.newCharged + applied - o.finalAmount));
        item.creditToReverse = Math.max(0, Util.money((o.creditEarned || 0) - item.newOver));
        item.newDue = Math.max(0, Util.money(o.finalAmount - item.newCharged - applied));
      } else {
        item.newOver = 0; item.creditToReverse = 0;
        var target = prepayMode() ? (o.maxTotal || 0) : 0;
        var want = Math.min(Util.money(item.balance + applied), Math.max(0, Util.money(target - item.newCharged)));
        item.newDue = Math.max(0, Util.money(target - item.newCharged - want));
      }
      // אותו מספר אישור יובא פעמיים – ודאי תשלום אחד. אם אחרי השקילה נשארת יתרה, היא חוב אמיתי: מבטלים את הכפילות וההזמנה חוזרת ל«ממתין לתשלום».
      var certain = o.finalAmount != null && pairs.every(function (pr) { return pr.twice; });
      if (item.newDue > 0.009 && !certain) {
        item.reason = 'אחרי הביטול תישאר יתרה לתשלום של ' + Util.fmtMoney(item.newDue) + ' – ייתכן ששולמו באמת שני תשלומים. יש לבדוק בנדרים פלוס';
        review.push(item); return;
      }
      if (item.creditToReverse > balances[o.customerId] + 0.009) {
        item.reason = 'הלקוח כבר השתמש בחלק מהזיכוי (יתרה נוכחית ' + Util.fmtMoney(balances[o.customerId]) + ', זיכוי שגוי ' +
          Util.fmtMoney(item.creditToReverse) + ') – לא מתוקן אוטומטית. יש לבדוק את ההזמנה החדשה של הלקוח';
        item.creditUsed = true;
        review.push(item); return;
      }
      balances[o.customerId] = Util.money(balances[o.customerId] - item.creditToReverse);
      // הלקוח קיבל מייל «נשמרו לזכותך» עם הזיכוי השגוי → מייל תיקון עם הזיכוי הנכון (רק אם המנהל בוחר לשלוח)
      if (o.finalAmount != null && item.creditToReverse > 0) {
        // כשנשאר חוב – בלי «מייל תיקון זיכוי»; המנהל שולח תזכורת מ«חובות פתוחים» עם הסכום הנכון
        var wrong = Db.where('EmailQueue', function (r) { return r.type === 'CREDIT_EARNED' && String(r.dedupeKey || '').indexOf('credit:' + o.id + ':') === 0; });
        var sent = wrong.filter(function (r) { return r.status === 'SENT'; });
        item.wrongEmailPending = wrong.filter(function (r) { return r.status === 'PENDING'; }).length;
        if (sent.length && !(item.newDue > 0.009)) {
          item.notify = true;
          item.correction = {
            paid: Util.money(item.newCharged + applied), finalAmount: o.finalAmount, credit: item.newOver, balance: balances[o.customerId],
            weightBasis: weightBasis(o.id), wrongAt: Math.max.apply(null, sent.map(function (r) { return r.sentAt || r.createdAt || 0; }))
          };
        }
      }
      items.push(item);
    });
    var hash = Util.sha256Hex(JSON.stringify([saleId || '', items.map(function (x) {
      return [x.orderId, x.pairs.map(function (pr) { return [pr.imported.id, pr.manual.id, pr.imported.amount]; }), x.creditToReverse, x.charged, !!x.notify, x.newDue];
    }), review.map(function (x) { return x.orderId; })]));
    var first = items.filter(function (x) { return x.notify; })[0], sample = null;
    if (first) {
      var fo = Db.get('Orders', first.orderId), fc = Db.get('Customers', fo.customerId) || {};
      var tpl = Templates.creditCorrection(fc, Sales.get(fo.saleId) || {}, first.correction);
      sample = { customerName: first.customerName, subject: tpl.subject, html: tpl.html };
    }
    return {
      saleId: saleId || '', items: items, review: review, hash: hash, sample: sample,
      totals: { orders: items.length, payments: Util.sum(items, function (x) { return x.pairs.length; }), amount: Util.sum(items, function (x) { return x.voidAmount; }),
        credit: Util.sum(items, function (x) { return x.creditToReverse; }), emails: items.filter(function (x) { return x.notify; }).length, review: review.length }
    };
  }
  /**
   * בדיקת זיכויים (קריאה בלבד): כל הזמנה שנרשמו בה שני תשלומים או יותר ושולם בה יותר מהסכום הסופי.
   * לכל הזמנה – רשימת התשלומים עם המקור, והסבר אוטומטי:
   * DUP_FIX – אותו תשלום נרשם פעמיים, ואפשר לתקן בכלי «ביטול תשלומים כפולים»; DUP – אותו תשלום פעמיים, תיקון ידני;
   * TWO_PAID – שני תשלומים שונים בנדרים (מספרי אישור שונים) – כנראה הלקוח באמת שילם פעמיים; CHECK – לא ברור, לבדוק.
   */
  function creditCheck() {
    var scan = dupScan(''), fix = {}, rev = {};
    scan.items.forEach(function (x) { fix[x.orderId] = x; });
    scan.review.forEach(function (x) { rev[x.orderId] = x; });
    var byOrder = {};
    Db.where('Payments', function (x) { return CHARGE_TYPES.indexOf(x.type) >= 0 && (x.status === 'SUCCESS' || x.status === 'CREDITED'); })
      .forEach(function (x) { (byOrder[x.orderId] = byOrder[x.orderId] || []).push(x); });
    var srcOf = function (x) {
      var pl = x.payload || {};
      if (pl.auto) return { key: 'AUTO', label: 'נדרים – עדכון אוטומטי' };
      if (pl.imported) return { key: 'IMPORT', label: 'נדרים – ייבוא מקובץ' };
      if (isOutside(x)) return { key: 'OUTSIDE', label: 'סומן ידנית – ' + (PAY_METHODS[pl.method] || 'מחוץ לנדרים') };
      if (pl.manual) return { key: 'MANUAL', label: 'סומן ידנית' };
      return { key: 'OTHER', label: 'אחר' };
    };
    var rows = [];
    Object.keys(byOrder).forEach(function (oid) {
      var list = byOrder[oid];
      if (list.length < 2) return;
      var o = Db.get('Orders', oid);
      if (!o) return;
      var applied = Util.money(o.creditApplied || 0), charged = Util.sum(list, function (x) { return x.amount; });
      var target = o.status === 'CONFIRMED' ? targetOf(o) : 0;
      var extra = Util.money(charged + applied - target);
      if (!(extra > 0.009)) return;
      var pays = list.sort(function (a, b) { return a.createdAt - b.createdAt; }).map(function (x) {
        var s = srcOf(x), pl = x.payload || {};
        return { id: x.id, amount: x.amount, status: x.status, at: x.createdAt, atText: Time.fmt(x.createdAt), source: s.key, sourceLabel: s.label,
          confirmation: String(pl.confirmation || (s.key === 'IMPORT' ? x.transactionId : '') || '').trim() };
      });
      var confs = {}, sameConf = false;
      pays.forEach(function (p) { var k = confKey(p.confirmation); if (k) { if (confs[k]) sameConf = true; confs[k] = true; } });
      var ndr = pays.filter(function (p) { return p.source === 'AUTO' || p.source === 'IMPORT' || (p.source === 'MANUAL' && p.confirmation); });
      var kind, text;
      if (fix[oid]) {
        kind = 'DUP_FIX';
        text = (fix[oid].pairs.some(function (pr) { return pr.twice; }) ?
          'אותו תשלום יובא פעמיים מנדרים – אותו סכום ואותו מספר אישור (פעם עם 0 בהתחלה ופעם בלי: אקסל מוחק את האפס). ' :
          'אותו תשלום נרשם פעמיים (סימון ידני + נדרים, אותו סכום). ') + 'אפשר לתקן אוטומטית בכלי «ביטול תשלומים כפולים».' +
          (Util.money(extra - fix[oid].voidAmount) > 0.009 ? ' גם אחרי התיקון יישאר עודף של ' + Util.fmtMoney(Util.money(extra - fix[oid].voidAmount)) + ' – יש לבדוק אותו.' : '');
      }
      else if (sameConf) { kind = 'DUP'; text = 'אותו מספר אישור רשום פעמיים – אותו תשלום נרשם פעמיים. יש לתקן ידנית.'; }
      else if (rev[oid]) { kind = 'DUP'; text = 'נראה כמו תשלום כפול, אבל לא ניתן לתקן אוטומטית: ' + rev[oid].reason; }
      else if (ndr.length >= 2 && Object.keys(confs).length >= 2) { kind = 'TWO_PAID'; text = 'שני תשלומים שונים בנדרים פלוס (מספרי אישור שונים) – כנראה הלקוח באמת שילם פעמיים. הזיכוי נכון; אפשר להשאיר אותו להזמנה הבאה או להחזיר כסף בנדרים.'; }
      else { kind = 'CHECK'; text = 'לא ניתן לקבוע אוטומטית – יש לבדוק מול נדרים פלוס.'; }
      var c = Db.get('Customers', o.customerId) || {}, sale = Sales.get(o.saleId) || {};
      rows.push({ orderId: o.id, ref: orderRef(o), saleId: o.saleId, saleName: sale.name || '', customerId: o.customerId, customerName: Auth.orderCustomerName(o),
        orderStatus: o.status, finalAmount: o.finalAmount, target: target, charged: Util.money(charged), creditApplied: applied, extra: extra,
        balance: creditBalance(o.customerId), payments: pays, kind: kind, text: text, fixAmount: fix[oid] ? fix[oid].creditToReverse : 0, last: Math.max.apply(null, pays.map(function (p) { return p.at; })) });
    });
    var order = { DUP_FIX: 0, DUP: 1, CHECK: 2, TWO_PAID: 3 };
    rows.sort(function (a, b) { return order[a.kind] - order[b.kind] || b.last - a.last; });
    var count = function (k) { return rows.filter(function (r) { return r.kind === k; }).length; };
    return { rows: rows, totals: { all: rows.length, dupFix: count('DUP_FIX'), dup: count('DUP'), twoPaid: count('TWO_PAID'), check: count('CHECK'),
      extra: Util.sum(rows, function (r) { return r.extra; }) } };
  }
  /** על מה התבסס המחיר הסופי: ENTERED – משקל שהוזן; MAX – משקל מרבי (לא הוזן עד הנעילה); MIXED – גם וגם. */
  function weightBasis(orderId) {
    var cs = Db.where('OrderCartons', function (x) { return x.orderId === orderId && x.status !== 'REMOVED' && !x.unit; });
    var atMax = cs.filter(function (x) { return x.weightSource === 'MAX_DEFAULT'; }).length;
    return !atMax ? 'ENTERED' : atMax === cs.length ? 'MAX' : 'MIXED';
  }
  /**
   * dryRun – תצוגה מקדימה בלבד. ביצוע: דורש את ה-hash של התצוגה המקדימה (אחרת STALE), ומבטל רק את ההזמנות שנבחרו (orderIds).
   * לכל הזמנה: התשלום המיובא מסומן «בוטל», מספר האישור שלו נשמר על התשלום הידני (כדי שייבוא עתידי יזהה אותו),
   * והזיכוי השגוי מקוזז בתנועת תיקון. לא נשלח מייל ללקוח. כל פעולה נרשמת ביומן.
   */
  function voidDupImports(actor, p) {
    var saleId = Util.str(p.saleId, 64);
    if (saleId) Sales.getOrThrow(saleId);
    var res = dupScan(saleId);
    if (p.dryRun === true || p.dryRun === 'true') { res.dryRun = true; return res; }
    Util.assert(Util.str(p.hash, 64) && p.hash === res.hash, 'STALE', 'הנתונים השתנו מאז התצוגה המקדימה. יש להציג תצוגה מקדימה מחדש.');
    var pick = {};
    (Array.isArray(p.orderIds) ? p.orderIds : []).forEach(function (id) { pick[String(id)] = true; });
    var chosen = res.items.filter(function (x) { return pick[x.orderId]; });
    Util.assert(chosen.length, 'VALIDATION', 'לא נבחרה אף הזמנה');
    var now = Time.now();
    chosen.forEach(function (item) {
      var o = Db.get('Orders', item.orderId);
      item.pairs.forEach(function (pr) {
        var imp = Db.get('Payments', pr.imported.id), man = Db.get('Payments', pr.manual.id);
        Db.update('Payments', imp.id, {
          status: 'VOIDED', responseText: (imp.responseText || '') + ' · בוטל: כפילות של תשלום שסומן ידנית',
          payload: Object.assign({}, imp.payload, { voidedAsDupOf: man.id, voidedAt: now, voidedBy: actor.id })
        });
        Db.update('Payments', man.id, {
          payload: Object.assign({}, man.payload, pr.twice ? { dupImportVoided: imp.id } : { confirmation: pr.confirmation, dupImportVoided: imp.id })
        });
        Audit.log(actor, 'PAYMENT_DUP_VOIDED', 'Order', o.id,
          { paymentId: imp.id, manualPaymentId: man.id, amount: imp.amount, confirmation: pr.confirmation, saleId: o.saleId }, imp.id, o.saleId);
      });
      if (item.creditToReverse > 0) {
        addCredit(o.customerId, -item.creditToReverse, 'ADJUST', o, actor, 'ביטול זיכוי שגוי – תשלום שנרשם פעמיים' + (item.pairs.some(function (pr) { return pr.twice; }) ? ' (אותו תשלום יובא פעמיים מנדרים)' : ' (סימון ידני + ייבוא)'));
      }
      if (o.finalAmount != null) {
        Db.update('Orders', o.id, { chargedAmount: chargedTotal(o.id), creditEarned: item.newOver });
        // נשארה יתרה: «ממתין לתשלום», בלי מייל ללקוח
        if (item.newDue > 0.009) requestPayment(Db.get('Orders', o.id), actor, { silent: true, force: true });
      } else {
        syncLinkOrder(o.id, actor);
      }
      // מייל זיכוי שגוי שעוד לא יצא (למשל בהמתנה לסוף השבת) – נמחק מהתור
      if (item.wrongEmailPending) {
        Db.removeWhere('EmailQueue', function (r) { return r.type === 'CREDIT_EARNED' && r.status === 'PENDING' && String(r.dedupeKey || '').indexOf('credit:' + o.id + ':') === 0; });
      }
      Audit.log(actor, 'ORDER_DUP_IMPORT_FIXED', 'Order', o.id,
        { voided: item.voidAmount, creditReversed: item.creditToReverse, charged: chargedTotal(o.id), due: item.newDue, saleId: o.saleId }, null, o.saleId);
      Sales.markDirty(o.saleId);
    });
    // מיילי התיקון – רק אם המנהל סימן «לשלוח», ואחרי שכל ההזמנות עודכנו (כדי שהיתרה הכוללת תהיה הסופית)
    var notify = p.notify === true || p.notify === 'true', emails = 0;
    if (notify) chosen.forEach(function (item) {
      if (!item.notify) return;
      var o = Db.get('Orders', item.orderId);
      var x = Object.assign({}, item.correction, { balance: creditBalance(o.customerId) });
      if (Notify.creditCorrection(o, Sales.get(o.saleId), x)) {
        emails++;
        Audit.log(actor, 'CREDIT_CORRECTION_EMAIL', 'Order', o.id, { credit: x.credit, paid: x.paid, finalAmount: x.finalAmount, saleId: o.saleId }, null, o.saleId);
      }
    });
    var out = { dryRun: false, items: chosen, review: res.review,
      totals: { orders: chosen.length, payments: Util.sum(chosen, function (x) { return x.pairs.length; }), amount: Util.sum(chosen, function (x) { return x.voidAmount; }),
        credit: Util.sum(chosen, function (x) { return x.creditToReverse; }), emails: emails, review: res.review.length } };
    Audit.log(actor, 'PAYMENTS_DUP_CLEANUP', 'Sale', saleId || '', out.totals, null, saleId || null);
    return out;
  }
  /** המנהל מסמן שהתקבל תשלום בנדרים פלוס (מלא או חלקי). */
  function markPaid(actor, p) {
    var order = Db.getOrThrow('Orders', Util.str(p.orderId, 64), 'ההזמנה לא נמצאה');
    Util.assert(order.status === 'CONFIRMED' && (order.finalAmount != null || prepayMode()), 'STATE', 'ניתן לסמן תשלום רק לאחר אישור המשקלים');
    Util.assert(order.paymentStatus !== 'CHARGED', 'STATE', 'ההזמנה כבר שולמה במלואה');
    var due = dueOf(order);
    // אחרי השקילה בגבייה מראש: ייתכן שהלקוח שילם מראש לפי המשקל המרבי (יותר מהסכום הסופי) – מותר לרשום עד המרבי, וההפרש נשמר כזיכוי
    var cap = order.finalAmount != null && prepayMode()
      ? Math.max(due, Util.money((order.maxTotal || 0) - chargedTotal(order.id) - (order.creditApplied || 0))) : due;
    // היתרה הועברה להזמנה הבאה, והלקוח בכל זאת שילם בקישור הישן – מותר לרשום עד הסכום שהועבר; הוא יישמר כזיכוי
    if (order.paymentStatus === 'CARRIED') {
      cap = Math.max(cap, Util.money(-Util.sum(Db.where('Credits', function (c) { return c.orderId === order.id && c.kind === 'DEBT'; }), function (c) { return c.amount; })));
    }
    // אמצעי התשלום: נדרים פלוס (ברירת מחדל) או מחוץ לנדרים – צ'ק, מזומן, העברה בנקאית
    Util.assert(!p.method || PAY_METHODS.hasOwnProperty(p.method), 'VALIDATION', 'אמצעי תשלום לא מוכר');
    var method = p.method || 'NEDARIM';
    var outside = method !== 'NEDARIM';
    var amt = Util.money(p.amount);
    Util.assert(amt > 0 && amt <= cap + 0.009, 'VALIDATION', 'הסכום חייב להיות גדול מ-0 ועד ' + (cap > due ? 'הסכום המרבי של ההזמנה' : 'היתרה לתשלום') + ' (' + Util.fmtMoney(cap) + ')');
    // מספר האישור בנדרים: נשמר כ-confirmation כדי שייבוא מהקובץ יזהה את התשלום ולא ירשום אותו שוב
    // מחוץ לנדרים: מספר הצ'ק / האסמכתה נשמר כהערה בלבד, ולא משתתף בזיהוי תשלומים מנדרים
    var ref = outside ? Util.str(p.reference, 40) : normConf(Util.str(p.reference, 60));
    Util.assert(outside || !ref || /^[0-9A-Za-z\-]{1,40}$/.test(ref), 'VALIDATION', 'מספר האישור יכול להכיל רק ספרות ואותיות');
    Util.assert(outside || !ref || !paymentByConfirmation(ref), 'DUPLICATE', 'תשלום עם מספר האישור ' + ref + ' כבר רשום במערכת');
    // הכיוון ההפוך של אותה תקלה: התשלום כבר נקלט מנדרים (עדכון אוטומטי או ייבוא) באותו סכום, והמנהל מסמן אותו שוב בלי מספר אישור
    if (!ref && !outside) {
      var same = Db.first('Payments', function (x) {
        return x.orderId === order.id && x.status === 'SUCCESS' && CHARGE_TYPES.indexOf(x.type) >= 0 && Math.abs(x.amount - amt) < 0.005 &&
          x.payload && (x.payload.auto || x.payload.imported);
      });
      Util.assert(!same, 'DUPLICATE', 'כבר נקלט מנדרים פלוס תשלום של ' + Util.fmtMoney(amt) + ' על ההזמנה הזו' +
        (same && same.payload.confirmation ? ' (מספר אישור ' + same.payload.confirmation + ')' : '') +
        '. אם זה תשלום נוסף – יש להזין את מספר האישור שלו בנדרים.');
    }
    var id = Util.id('man');
    var payload = { manual: true, method: method, note: Util.str(p.note, 300) };
    if (ref && !outside) payload.confirmation = ref;
    if (ref && outside) payload.reference = ref;
    Db.insert('Payments', {
      id: id, orderId: order.id, customerId: order.customerId, saleId: order.saleId, type: 'CHARGE', amount: amt, status: 'SUCCESS',
      transactionId: ref, responseText: PAY_METHOD_PHRASE[method] + ' – סומן ידנית', payload: payload, actorId: actor.id
    });
    Audit.log(actor, 'PAYMENT_MARKED_PAID', 'Order', order.id, { amount: amt, reference: ref, method: method, saleId: order.saleId }, id, order.saleId);
    afterPayment(order.id, actor);
    return Orders.adminView(order.id);
  }

  // ---------------- דף תשלום מאובטח (LowProfile) ----------------
  /** kind: HOLD | HOLD_INCREASE | TOKEN_UPDATE */
  function startCheckout(kind, order, amount, payload, actor) {
    var opId = Util.id('pay');
    Db.insert('Payments', {
      id: opId, orderId: order.id, customerId: order.customerId, saleId: order.saleId, type: kind,
      amount: Util.money(amount), status: 'PENDING', payload: payload || null, actorId: actor.id
    });
    var customer = Db.get('Customers', order.customerId) || {};
    var sale = Sales.get(order.saleId) || {};
    var res = Gateway().createLowProfile({
      opId: opId, kind: kind, amount: Util.money(amount),
      description: (kind === 'TOKEN_UPDATE' ? 'עדכון אמצעי תשלום – ' : 'תפיסת מסגרת להזמנה – ') + (sale.name || ''),
      customer: { name: customer.name, email: customer.email },
      // הדפדפן חוזר לאתר; ה-Webhook (שרת-לשרת) מגיע ישירות ל-Apps Script
      successUrl: Config.appLink('payreturn', { op: opId }),
      failedUrl: Config.appLink('payreturn', { op: opId, f: '1' }),
      webhookUrl: Config.webAppUrl() + '?hook=cardcom&k=' + encodeURIComponent(Config.require('WEBHOOK_SECRET'))
    });
    if (!res.ok) {
      Db.update('Payments', opId, { status: 'FAILED', responseCode: String(res.code || ''), responseText: res.message || '' });
      Audit.log(actor, 'CHECKOUT_INIT_FAILED', 'Order', order.id, { kind: kind, code: res.code, message: res.message, saleId: order.saleId }, opId);
      Alerts.raise('PAYMENT_INIT_FAILED', 'פתיחת דף תשלום נכשלה: ' + (res.message || ''), 'Order', order.id, { opId: opId, saleId: order.saleId });
      throw new AppError('PAYMENT_INIT', 'לא ניתן לפתוח כרגע את דף התשלום. נסו שוב בעוד מספר דקות.');
    }
    Db.update('Payments', opId, { lowProfileId: res.lowProfileId });
    Audit.log(actor, 'CHECKOUT_STARTED', 'Order', order.id, { kind: kind, amount: amount, saleId: order.saleId }, opId);
    return { opId: opId, url: res.url };
  }

  function savePaymentMethod(customerId, r, opId) {
    Db.where('PaymentMethods', function (p) { return p.customerId === customerId && p.active; })
      .forEach(function (p) { Db.update('PaymentMethods', p.id, { active: false }); });
    return Db.insert('PaymentMethods', {
      customerId: customerId, token: r.token, tokenExpiryMMYY: r.tokenExpiryMMYY || '', last4: r.last4 || '', active: true, sourceOpId: opId
    });
  }

  function summarize(op) {
    return {
      opId: op.id, type: op.type, status: op.status, statusLabel: PAYMENT_OP_STATUS_LABELS[op.status] || op.status,
      orderId: op.orderId, saleId: op.saleId, amount: op.amount, message: op.responseText || ''
    };
  }

  /**
   * אימות תוצאת דף התשלום מול Cardcom (שרת-לשרת) והשלמת הפעולה העסקית.
   * נקרא מה-Webhook, מדף החזרה ומהמשימה המתוזמנת. אידמפוטנטי.
   * ref: { opId } או { lowProfileId }
   */
  function verifyCheckout(ref, source) {
    return Util.withLock(function () {
      var op = ref.opId ? Db.get('Payments', ref.opId)
        : Db.first('Payments', function (p) { return p.lowProfileId && p.lowProfileId === ref.lowProfileId; });
      Util.assert(op && ['HOLD', 'HOLD_INCREASE', 'TOKEN_UPDATE'].indexOf(op.type) >= 0, 'NOT_FOUND', 'פעולת התשלום לא נמצאה');
      if (op.status !== 'PENDING') return summarize(op);
      if (!op.lowProfileId) return summarize(op);

      var r = Gateway().getLowProfileResult(op.lowProfileId);
      if (r.pending || r.uncertain) {
        if (source === 'failedRedirect' && !r.uncertain) {
          Db.update('Payments', op.id, { status: 'FAILED', responseText: 'התשלום לא הושלם' });
          Db.update('Orders', op.orderId, { pendingOpId: '' });
          Audit.log(Actor.system, 'CHECKOUT_FAILED', 'Order', op.orderId, { opId: op.id, source: source, saleId: op.saleId }, op.id);
          return summarize(Db.get('Payments', op.id));
        }
        return summarize(op);
      }
      var fail = function (msg) {
        Db.update('Payments', op.id, { status: 'FAILED', responseCode: String(r.code || ''), responseText: msg });
        var o = Db.get('Orders', op.orderId);
        if (o && o.pendingOpId === op.id) Db.update('Orders', o.id, { pendingOpId: '' });
        Audit.log(Actor.system, 'CHECKOUT_FAILED', 'Order', op.orderId, { opId: op.id, code: r.code, message: msg, source: source, saleId: op.saleId }, op.id);
        return summarize(Db.get('Payments', op.id));
      };
      if (!r.ok) return fail(r.message || 'העסקה לא אושרה');
      // אימותים – לא סומכים על נתוני הדפדפן/ה-Webhook, רק על תשובת Cardcom
      if (String(r.returnValue || '') !== op.id) {
        Alerts.raise('PAYMENT_MISMATCH', 'אי-התאמה במזהה הפעולה מול Cardcom', 'Payment', op.id, { got: r.returnValue, saleId: op.saleId });
        return fail('אי-התאמה במזהה העסקה');
      }
      if (op.type !== 'TOKEN_UPDATE' && Math.abs(Number(r.amount) - op.amount) > 0.009) {
        Alerts.raise('PAYMENT_MISMATCH', 'סכום תפיסת המסגרת שהתקבל אינו תואם', 'Payment', op.id, { expected: op.amount, got: r.amount, saleId: op.saleId });
        return fail('סכום לא תואם');
      }
      if (!r.token) return fail('לא התקבל אסימון תשלום');

      var pm = savePaymentMethod(op.customerId, r, op.id);
      Db.update('Payments', op.id, {
        status: 'SUCCESS', transactionId: r.transactionId || '', approvalNumber: r.approvalNumber || '',
        paymentMethodId: pm.id, responseCode: String(r.code), responseText: r.message || 'אושר'
      });
      Audit.log(Actor.system, op.type === 'TOKEN_UPDATE' ? 'PAYMENT_METHOD_UPDATED' : 'HOLD_APPROVED', 'Order', op.orderId,
        { opId: op.id, amount: op.amount, last4: r.last4, source: source, saleId: op.saleId }, op.id);

      if (op.type === 'TOKEN_UPDATE') {
        onPaymentMethodUpdated(Db.get('Payments', op.id));
      } else {
        var hold = Db.insert('Holds', {
          orderId: op.orderId, customerId: op.customerId, saleId: op.saleId, paymentMethodId: pm.id, amount: op.amount,
          used: 0, released: 0, status: 'ACTIVE', approvalNumber: r.approvalNumber || '', transactionId: r.transactionId || '', opId: op.id
        });
        Db.update('Payments', op.id, { holdId: hold.id });
        Orders.onHoldApproved(Db.get('Payments', op.id), hold);
      }
      return summarize(Db.get('Payments', op.id));
    });
  }

  /** בדיקת דף החזרה ע"י הלקוח – מוודא בעלות ומאמת בשרת. */
  function checkReturn(user, p) {
    var op = Db.get('Payments', Util.str(p.opId, 64));
    Util.assert(op && op.customerId === user.id, 'NOT_FOUND', 'פעולת התשלום לא נמצאה');
    var res = verifyCheckout({ opId: op.id }, p.failed ? 'failedRedirect' : 'returnPage');
    if (res.status === 'SUCCESS' && op.type === 'TOKEN_UPDATE') {
      var o = Db.get('Orders', op.orderId);
      res.orderPaymentStatus = o.paymentStatus;
      res.orderPaymentStatusLabel = PAYMENT_STATUS_LABELS[o.paymentStatus];
    }
    return res;
  }

  // ---------------- תפיסה נוספת / שחרור ----------------
  /** תפיסת מסגרת נוספת בצד השרת באמצעות האסימון השמור (ללא הפניה לדף תשלום). */
  function increaseHold(order, amount, payload, actor) {
    var pm = activePaymentMethod(order.customerId);
    if (!pm || String(Config.get('CARDCOM_HOLD_WITH_TOKEN', 'true')) !== 'true') return { ok: false, needsRedirect: true };
    var opId = Util.id('pay');
    Db.insert('Payments', {
      id: opId, orderId: order.id, customerId: order.customerId, saleId: order.saleId, type: 'HOLD_INCREASE',
      amount: Util.money(amount), status: 'PENDING', paymentMethodId: pm.id, payload: payload, actorId: actor.id
    });
    var r = Gateway().holdWithToken(pm, Util.money(amount), opId);
    if (!r.ok) {
      Db.update('Payments', opId, { status: r.uncertain ? 'PENDING' : 'FAILED', responseCode: String(r.code || ''), responseText: r.message || '' });
      Audit.log(actor, 'HOLD_INCREASE_FAILED', 'Order', order.id, { amount: amount, message: r.message, saleId: order.saleId }, opId);
      if (r.uncertain) Alerts.raise('PAYMENT_UNCERTAIN', 'תשובה לא ודאית בתפיסת מסגרת נוספת', 'Payment', opId, { orderId: order.id, saleId: order.saleId });
      return { ok: false, needsRedirect: true, message: r.message };
    }
    var hold = Db.insert('Holds', {
      orderId: order.id, customerId: order.customerId, saleId: order.saleId, paymentMethodId: pm.id, amount: Util.money(amount),
      used: 0, released: 0, status: 'ACTIVE', approvalNumber: r.approvalNumber || '', transactionId: r.transactionId || '', opId: opId
    });
    Db.update('Payments', opId, { status: 'SUCCESS', holdId: hold.id, transactionId: r.transactionId || '', approvalNumber: r.approvalNumber || '', responseCode: String(r.code), responseText: r.message || '' });
    Audit.log(actor, 'HOLD_INCREASED', 'Order', order.id, { amount: amount, saleId: order.saleId }, opId);
    recalcHoldTotal(order.id);
    return { ok: true, hold: hold };
  }

  /** שחרור (חלקי או מלא) של מסגרת בודדת. amount=null → כל היתרה. */
  function releaseHold(hold, amount, actor, reason) {
    hold = Db.get('Holds', hold.id);
    var a = avail(hold);
    var take = amount == null ? a : Math.min(a, Util.money(amount));
    if (take <= 0) {
      if (hold.status === 'ACTIVE' && a <= 0) Db.update('Holds', hold.id, { status: 'CLOSED' });
      return { ok: true, released: 0 };
    }
    var opId = Util.id('rel');
    Db.insert('Payments', {
      id: opId, orderId: hold.orderId, customerId: hold.customerId, saleId: hold.saleId, type: 'HOLD_RELEASE', amount: take,
      status: 'PENDING', holdId: hold.id, paymentMethodId: hold.paymentMethodId, payload: { reason: reason }, actorId: actor.id
    });
    var r = Gateway().releaseHold(hold, take, opId);
    if (r.ok) {
      Db.update('Payments', opId, { status: 'SUCCESS', responseCode: String(r.code || 0), responseText: r.message || '' });
      Db.update('Holds', hold.id, { released: Util.money((hold.released || 0) + take), status: (a - take) <= 0.009 ? 'CLOSED' : 'ACTIVE' });
      Audit.log(actor, 'HOLD_RELEASED', 'Order', hold.orderId, { holdId: hold.id, amount: take, reason: reason, saleId: hold.saleId }, opId);
      return { ok: true, released: take };
    }
    Db.update('Payments', opId, { status: 'FAILED', responseCode: String(r.code || ''), responseText: r.message || '' });
    Audit.log(actor, 'HOLD_RELEASE_FAILED', 'Order', hold.orderId, { holdId: hold.id, amount: take, message: r.message, saleId: hold.saleId }, opId);
    Alerts.raise('HOLD_RELEASE_FAILED', 'שחרור מסגרת נכשל (' + Util.fmtMoney(take) + ')', 'Order', hold.orderId, { holdId: hold.id, opId: opId, saleId: hold.saleId });
    return { ok: false, released: 0 };
  }

  /** שחרור סכום ממסגרות ההזמנה (מהאחרונה לראשונה). amount=null → הכל. */
  function releaseHolds(order, amount, actor, reason) {
    var remaining = amount == null ? null : Util.money(amount);
    var holds = activeHolds(order.id).reverse();
    for (var i = 0; i < holds.length; i++) {
      if (remaining !== null && remaining <= 0) break;
      var r = releaseHold(holds[i], remaining, actor, reason);
      if (remaining !== null) remaining = Util.money(remaining - r.released);
    }
    return recalcHoldTotal(order.id);
  }

  // ---------------- חיובים ----------------
  function execCharge(s) {
    var op = Db.get('Payments', s.opId);
    if (op && op.status === 'SUCCESS') return { ok: true, op: op, already: true };
    if (op && op.status === 'FAILED') return { ok: false, op: op, already: true, message: op.responseText };
    var order = s.order;
    if (!op) {
      op = Db.insert('Payments', {
        id: s.opId, orderId: order.id, customerId: order.customerId, saleId: order.saleId, type: s.type, amount: Util.money(s.amount),
        status: 'PENDING', holdId: s.hold ? s.hold.id : '', paymentMethodId: s.pmId || '', actorId: s.actor.id
      });
    }
    var pm = op.paymentMethodId ? Db.get('PaymentMethods', op.paymentMethodId) : null;
    if (!pm) {
      Db.update('Payments', op.id, { status: 'FAILED', responseText: 'אין אמצעי תשלום שמור' });
      Audit.log(s.actor, 'CHARGE_FAILED', 'Order', order.id, { opId: op.id, reason: 'no payment method', saleId: order.saleId }, op.id);
      return { ok: false, message: 'אין אמצעי תשלום שמור' };
    }
    Audit.log(s.actor, 'CHARGE_ATTEMPT', 'Order', order.id, { opId: op.id, type: op.type, amount: op.amount, saleId: order.saleId }, op.id);
    var hold = op.holdId ? Db.get('Holds', op.holdId) : null;
    var r = hold ? Gateway().chargeAgainstHold(pm, hold, op.amount, op.id) : Gateway().chargeToken(pm, op.amount, op.id);
    if (r.ok) {
      Db.update('Payments', op.id, { status: 'SUCCESS', transactionId: r.transactionId || '', approvalNumber: r.approvalNumber || '', responseCode: String(r.code), responseText: r.message || '' });
      if (hold) {
        var h = Db.get('Holds', hold.id);
        var used = Util.money((h.used || 0) + op.amount);
        Db.update('Holds', h.id, { used: used, status: Util.money(h.amount - used - (h.released || 0)) <= 0 ? 'CLOSED' : 'ACTIVE' });
      }
      Audit.log(s.actor, 'CHARGE_SUCCESS', 'Order', order.id, { opId: op.id, type: op.type, amount: op.amount, transactionId: r.transactionId, saleId: order.saleId }, op.id);
      return { ok: true, op: Db.get('Payments', op.id) };
    }
    if (r.uncertain) {
      Db.update('Payments', op.id, { responseText: 'תשובה לא ודאית: ' + (r.message || '') });
      Audit.log(s.actor, 'CHARGE_UNCERTAIN', 'Order', order.id, { opId: op.id, message: r.message, saleId: order.saleId }, op.id);
      return { ok: false, uncertain: true, message: r.message };
    }
    Db.update('Payments', op.id, { status: 'FAILED', responseCode: String(r.code || ''), responseText: r.message || 'החיוב נדחה' });
    Audit.log(s.actor, 'CHARGE_FAILED', 'Order', order.id, { opId: op.id, type: op.type, amount: op.amount, code: r.code, message: r.message, saleId: order.saleId }, op.id);
    return { ok: false, message: r.message, code: r.code };
  }

  /**
   * חיוב סופי לאחר נעילת המשקלים: מחייבים מתוך המסגרות שנתפסו, את ההפרש מעבר למסגרת
   * מחייבים באמצעות האסימון, ובסיום משחררים את יתרת המסגרת שלא נוצלה.
   */
  function chargeFinal(orderId, actor) {
    var order = Db.get('Orders', orderId);
    if (order.paymentStatus === 'CHARGED') return order;
    if (Cards.forOrder(order)) return Cards.onFinal(order, actor);
    if (linkMode()) return requestPayment(order, actor);
    var round = order.chargeRound || 1;
    var due = Util.money(order.finalAmount - chargedTotal(order.id));
    var failure = null;
    if (due > 0) {
      var holds = activeHolds(order.id);
      for (var i = 0; i < holds.length && due > 0; i++) {
        var h = holds[i];
        var opId = 'chg_' + order.id + '_' + h.id + '_r' + round;
        var existing = Db.get('Payments', opId);
        if (existing && existing.status === 'SUCCESS') continue;
        var a = avail(h);
        if (!existing && a <= 0) continue;
        var take = existing ? existing.amount : Math.min(a, due);
        var r = execCharge({ opId: opId, type: 'CHARGE', order: order, amount: take, hold: h, pmId: h.paymentMethodId, actor: actor });
        if (!r.ok) { failure = r; break; }
        due = Util.money(due - take);
      }
      if (!failure && due > 0) {
        var xId = 'chx_' + order.id + '_r' + round;
        var ex = Db.get('Payments', xId);
        var pm = activePaymentMethod(order.customerId);
        if (!(ex && ex.status === 'SUCCESS')) {
          var r2 = execCharge({ opId: xId, type: 'CHARGE_EXTRA', order: order, amount: ex ? ex.amount : due, pmId: pm ? pm.id : '', actor: actor });
          if (!r2.ok) failure = r2;
        }
      }
    }
    return settle(order.id, failure, actor, false);
  }

  function settle(orderId, failure, actor, isRetry) {
    var order = Db.get('Orders', orderId);
    var sale = Sales.get(order.saleId);
    var charged = chargedTotal(orderId);
    if (!failure && charged + 0.009 >= order.finalAmount) {
      releaseHolds(order, null, actor, 'FINAL_SETTLEMENT');
      Db.update('Orders', orderId, { paymentStatus: 'CHARGED', chargedAmount: charged, retryAllowance: 0 });
      Audit.log(actor, 'FINAL_CHARGE_COMPLETED', 'Order', orderId, { finalAmount: order.finalAmount, charged: charged, saleId: order.saleId });
      Notify.chargeReceipt(Db.get('Orders', orderId), sale, Weights.cartons(orderId));
    } else if (failure && failure.uncertain) {
      Db.update('Orders', orderId, { paymentStatus: 'CHARGE_PENDING', chargedAmount: charged });
      Alerts.raise('PAYMENT_UNCERTAIN', 'תשובה לא ודאית מ-Cardcom בחיוב הזמנה – יבוצע אימות חוזר אוטומטי', 'Order', orderId, { saleId: order.saleId });
    } else {
      var due = Util.money(order.finalAmount - charged);
      Db.update('Orders', orderId, { paymentStatus: 'CHARGE_FAILED', chargedAmount: charged, retryAllowance: 0 });
      Alerts.raise('CHARGE_FAILED', (isRetry ? 'ניסיון חיוב לאחר עדכון אמצעי תשלום נכשל' : 'חיוב סופי נכשל') + ' – ' + Auth.orderCustomerName(order) + ', יתרה ' + Util.fmtMoney(due),
        'Order', orderId, { message: failure ? failure.message : '', due: due, saleId: order.saleId });
      Notify.chargeFailed(Db.get('Orders', orderId), sale, due, isRetry);
    }
    Sales.markDirty(order.saleId);
    return Db.get('Orders', orderId);
  }

  /** לאחר עדכון אמצעי תשלום – ניסיון חיוב אוטומטי אחד בלבד. */
  function onPaymentMethodUpdated(op) {
    var order = Db.get('Orders', op.orderId);
    if (!order || order.paymentStatus !== 'CHARGE_FAILED') return order;
    Db.update('Orders', order.id, { retryAllowance: 1 });
    return retryAfterUpdate(order.id, { id: op.customerId, role: 'customer' });
  }

  function retryAfterUpdate(orderId, actor) {
    var order = Db.get('Orders', orderId);
    if (order.paymentStatus !== 'CHARGE_FAILED' || !(order.retryAllowance > 0)) return order;
    var round = (order.chargeRound || 1) + 1;
    Db.update('Orders', orderId, { retryAllowance: 0, chargeRound: round, paymentStatus: 'CHARGING' });
    order = Db.get('Orders', orderId);
    var due = Util.money(order.finalAmount - chargedTotal(orderId));
    if (due <= 0) return settle(orderId, null, actor, true);
    var pm = activePaymentMethod(order.customerId);
    var r = execCharge({ opId: 'rty_' + orderId + '_r' + round, type: 'CHARGE_RETRY', order: order, amount: due, pmId: pm ? pm.id : '', actor: actor });
    return settle(orderId, r.ok ? null : r, actor, true);
  }

  /** השלמת חיובים שקיבלו תשובה לא ודאית (שליחה חוזרת עם אותו מזהה – ללא חיוב כפול). */
  function resumePending(orderId) {
    var order = Db.get('Orders', orderId);
    if (order.paymentStatus !== 'CHARGE_PENDING') return order;
    var pend = Db.where('Payments', function (p) { return p.orderId === orderId && p.status === 'PENDING' && CHARGE_TYPES.indexOf(p.type) >= 0; });
    for (var i = 0; i < pend.length; i++) {
      var p = pend[i];
      var r = execCharge({ opId: p.id, type: p.type, order: order, amount: p.amount, hold: p.holdId ? { id: p.holdId } : null, pmId: p.paymentMethodId, actor: Actor.system });
      if (!r.ok) return settle(orderId, r, Actor.system, p.type === 'CHARGE_RETRY');
    }
    Db.update('Orders', orderId, { paymentStatus: 'CHARGING' });
    return chargeFinal(orderId, Actor.system);
  }

  function startPaymentUpdate(user, p) {
    var order = Orders.getOwned(user, p.orderId);
    Util.assert(order.paymentStatus === 'CHARGE_FAILED', 'STATE', 'אין צורך בעדכון אמצעי תשלום להזמנה זו');
    var due = Util.money(order.finalAmount - chargedTotal(order.id));
    var co = startCheckout('TOKEN_UPDATE', order, due, null, { id: user.id, role: user.role });
    return { redirectUrl: co.url, opId: co.opId, due: due };
  }

  function paymentUpdateInfo(user, p) {
    var order = Orders.getOwned(user, p.orderId);
    var sale = Sales.getOrThrow(order.saleId);
    var pm = activePaymentMethod(user.id);
    return {
      orderId: order.id, saleName: sale.name, paymentStatus: order.paymentStatus, paymentStatusLabel: PAYMENT_STATUS_LABELS[order.paymentStatus || ''],
      finalAmount: order.finalAmount, charged: chargedTotal(order.id), due: Util.money((order.finalAmount || 0) - chargedTotal(order.id)),
      last4: pm ? pm.last4 : ''
    };
  }

  // ---------------- זיכוי ----------------
  function refund(actor, p) {
    var op = Db.getOrThrow('Payments', p.paymentId, 'פעולת התשלום לא נמצאה');
    Util.assert(op.status === 'SUCCESS' && CHARGE_TYPES.indexOf(op.type) >= 0, 'STATE', 'ניתן לזכות רק חיוב שהצליח');
    var refunded = Util.sum(Db.where('Payments', function (x) { return x.type === 'REFUND' && x.status === 'SUCCESS' && x.payload && x.payload.refOf === op.id; }), function (x) { return x.amount; });
    var amt = Util.money(p.amount);
    Util.assert(amt > 0 && amt <= Util.money(op.amount - refunded), 'VALIDATION', 'סכום הזיכוי חורג מהסכום שחויב (' + Util.fmtMoney(op.amount - refunded) + ')');
    var rid = Util.id('rfd');
    Db.insert('Payments', {
      id: rid, orderId: op.orderId, customerId: op.customerId, saleId: op.saleId, type: 'REFUND', amount: amt, status: 'PENDING',
      paymentMethodId: op.paymentMethodId, payload: { refOf: op.id, reason: Util.str(p.reason, 300) }, actorId: actor.id
    });
    // תשלום שסומן ידנית (נדרים פלוס) – הזיכוי עצמו מתבצע בממשק נדרים פלוס; כאן הוא נרשם בלבד
    var r = (op.payload && (op.payload.manual || op.payload.card))
      ? { ok: true, code: 0, message: isOutside(op) ? 'זיכוי ידני – יש להחזיר את הכסף ללקוח ישירות (' + PAY_METHODS[op.payload.method] + ')' : 'זיכוי ידני – יש לבצע אותו בממשק נדרים פלוס' }
      : Gateway().refund(op, amt, rid);
    if (!r.ok) {
      Db.update('Payments', rid, { status: r.uncertain ? 'PENDING' : 'FAILED', responseCode: String(r.code || ''), responseText: r.message || '' });
      Audit.log(actor, 'REFUND_FAILED', 'Order', op.orderId, { paymentId: op.id, amount: amt, message: r.message, saleId: op.saleId }, rid);
      Alerts.raise('REFUND_FAILED', 'זיכוי נכשל: ' + (r.message || ''), 'Order', op.orderId, { paymentId: op.id, saleId: op.saleId });
      throw new AppError('REFUND_FAILED', 'הזיכוי נכשל: ' + (r.message || ''));
    }
    Db.update('Payments', rid, { status: 'SUCCESS', transactionId: r.transactionId || '', responseCode: String(r.code), responseText: r.message || '' });
    var order = Db.get('Orders', op.orderId);
    Db.update('Orders', order.id, { refundedAmount: Util.money((order.refundedAmount || 0) + amt) });
    Audit.log(actor, 'REFUND_SUCCESS', 'Order', op.orderId, { paymentId: op.id, amount: amt, reason: p.reason, saleId: op.saleId }, rid);
    Sales.markDirty(op.saleId);
    return Db.get('Payments', rid);
  }

  function decorate(p) {
    var x = Object.assign({}, p);
    x.typeLabel = PAYMENT_TYPE_LABELS[p.type] || p.type;
    x.statusLabel = PAYMENT_OP_STATUS_LABELS[p.status] || p.status;
    x.createdAtText = Time.fmt(p.createdAt);
    x.refundable = p.status === 'SUCCESS' && CHARGE_TYPES.indexOf(p.type) >= 0;
    x.manual = !!(p.payload && p.payload.manual);
    if (x.manual) x.typeLabel = (PAY_METHOD_PHRASE[p.payload.method] || PAY_METHOD_PHRASE.NEDARIM) + ' (סומן ידנית)';
    if (p.payload && p.payload.card) x.typeLabel = 'חיוב הכרטיס השמור (' + (p.payload.last4 || '') + ')';
    x.method = x.manual ? (p.payload.method || 'NEDARIM') : '';
    return x;
  }
  /**
   * תיקון אמצעי התשלום של תשלום שסומן ידנית (למשל סומן «נדרים פלוס» והיה בפועל העברה בנקאית).
   * לא משנה סכום, מצב תשלום או זיכויים, ולא נשלח מייל – רק הרישום. מתועד ביומן.
   */
  function setMethod(actor, p) {
    var pay = Db.getOrThrow('Payments', Util.str(p.paymentId, 64), 'התשלום לא נמצא');
    Util.assert(pay.payload && pay.payload.manual, 'STATE', 'אפשר לשנות אמצעי תשלום רק לתשלום שסומן ידנית');
    Util.assert(pay.status === 'SUCCESS' && CHARGE_TYPES.indexOf(pay.type) >= 0, 'STATE', 'אפשר לשנות רק תשלום שהתקבל');
    Util.assert(PAY_METHODS.hasOwnProperty(p.method), 'VALIDATION', 'אמצעי תשלום לא מוכר');
    var from = pay.payload.method || 'NEDARIM', to = p.method;
    var payload = Object.assign({}, pay.payload, { method: to });
    var ref = Util.str(p.reference, 40);
    if (to !== 'NEDARIM' && ref) payload.reference = ref;
    Db.update('Payments', pay.id, { payload: payload, responseText: PAY_METHOD_PHRASE[to] + ' – סומן ידנית' });
    Audit.log(actor, 'PAYMENT_METHOD_CHANGED', 'Order', pay.orderId, { paymentId: pay.id, from: from, to: to, amount: pay.amount, reference: ref || null, saleId: pay.saleId }, pay.id);
    Sales.markDirty(pay.saleId);
    return decorate(Db.get('Payments', pay.id));
  }
  function listForOrder(orderId) {
    return Db.where('Payments', function (p) { return p.orderId === orderId; }).sort(function (a, b) { return a.createdAt - b.createdAt; }).map(decorate);
  }
  function listForSale(saleId) {
    var names = {}, phones = {};
    Db.where('Orders', function (o) { return o.saleId === saleId; }).forEach(function (o) { names[o.id] = Auth.orderCustomerName(o); phones[o.id] = Auth.orderCustomerPhone(o); });
    return Db.where('Payments', function (p) { return p.saleId === saleId; }).sort(function (a, b) { return b.createdAt - a.createdAt; })
      .map(function (p) { var x = decorate(p); x.customerName = names[p.orderId] || ''; x.customerPhone = phones[p.orderId] || ''; delete x.payload; return x; });
  }

  /** בדיקה מחזורית של דפי תשלום שלא הוחזר עליהם Webhook. */
  function sweepStaleCheckouts() {
    var now = Time.now();
    var stale = Db.where('Payments', function (p) {
      return p.status === 'PENDING' && p.lowProfileId && ['HOLD', 'HOLD_INCREASE', 'TOKEN_UPDATE'].indexOf(p.type) >= 0 && p.createdAt < now - 15 * 60000;
    });
    stale.forEach(function (p) {
      try {
        var res = verifyCheckout({ opId: p.id }, 'sweep');
        if (res.status === 'PENDING' && p.createdAt < now - 24 * 3600000) {
          Util.withLock(function () { Db.update('Payments', p.id, { status: 'EXPIRED', responseText: 'דף התשלום לא הושלם תוך 24 שעות' }); });
        }
      } catch (e) {
        Util.rethrowControl(e);
        Alerts.safeRaise('SWEEP_ERROR', 'שגיאה באימות עסקה ממתינה: ' + e.message, 'Payment', p.id, null);
      }
    });
    return stale.length;
  }

  return {
    activeHolds: activeHolds, recalcHoldTotal: recalcHoldTotal, activePaymentMethod: activePaymentMethod, chargedTotal: chargedTotal,
    startCheckout: startCheckout, verifyCheckout: verifyCheckout, checkReturn: checkReturn, increaseHold: increaseHold,
    releaseHold: releaseHold, releaseHolds: releaseHolds, chargeFinal: chargeFinal, retryAfterUpdate: retryAfterUpdate,
    resumePending: resumePending, startPaymentUpdate: startPaymentUpdate, paymentUpdateInfo: paymentUpdateInfo, refund: refund,
    listForOrder: listForOrder, setMethod: setMethod, listForSale: listForSale, sweepStaleCheckouts: sweepStaleCheckouts,
    linkMode: linkMode, targetOf: targetOf, confKey: confKey, isOutside: isOutside, dueOf: dueOf, orderRef: orderRef, payUrl: payUrl, awaitingApproval: awaitingApproval, addCredit: addCredit, settleLink: settleLink, normConf: normConf, paymentByConfirmation: paymentByConfirmation, customerPay: customerPay, liveUrl: liveUrl, payPage: payPage, maxInstallments: maxInstallments, installmentLinks: installmentLinks, requestPayment: requestPayment, markPaid: markPaid, adminRequestPayment: adminRequestPayment, importPayments: importPayments, voidDupImports: voidDupImports, creditCheck: creditCheck, needsPaymentCheck: needsPaymentCheck,
    prepayMode: prepayMode, noPrepay: noPrepay, setNoPrepay: setNoPrepay, creditBalance: creditBalance, openDebts: openDebts, debtView: debtView, creditRows: creditRows, syncLinkOrder: syncLinkOrder,
    creditBackOrder: creditBackOrder, afterFinalChange: afterFinalChange, paymentByConfirmation: paymentByConfirmation, setCredit: setCredit, nedarimWebhook: nedarimWebhook, payStarted: payStarted, payPending: payPending
  };
})();
