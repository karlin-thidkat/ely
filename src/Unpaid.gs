/**
 * מועד אחרון לתשלום מראש (גבייה מראש בקישור נדרים פלוס).
 *
 * הזמנה מאושרת שלא שולם עליה דבר צריכה להיות משולמת עד מועד אחרון:
 *   - המועד: payDeadlineHours שעות מאישור ההזמנה, אבל לא יותר משעתיים אחרי סגירת המכירה
 *     (ולפחות שעה מהאישור – כדי שמי שמזמין ברגע האחרון יספיק לשלם). 0 = הכלי כבוי.
 *   - payReminderHoursBefore שעות לפני המועד – מייל תזכורת עם כפתור התשלום (פעם אחת להזמנה).
 *   - אחרי המועד:
 *       autoCancelUnpaid כבוי (ברירת המחדל) – התראה למנהל, והמנהל מבטל מהרשימה «הזמנות שלא שולמו בזמן» אחרי תצוגה מקדימה.
 *       autoCancelUnpaid פעיל – ההזמנה מתבטלת אוטומטית, והלקוח מקבל מייל.
 * המנהל יכול גם לשלוח מהרשימה הודעה «לשלם עד שעה… אחרת ההזמנה תבוטל» (notice), כמה פעמים שצריך. המועד שבהודעה
 * מחליף את המועד הרגיל של ההזמנה (payNoticeUntil), עד שההזמנה מאושרת מחדש.
 * «ההזמנה נקלטה» (keep): המנהל החליט לא לבטל. להזמנה כזו אין מועד אחרון, אין תזכורת ואין ביטול אוטומטי (payKeepAt),
 * והיא נשארת ברשימה עד שתשולם. הודעה חדשה לפני ביטול, או אישור מחדש אחרי ביטול, מחזירים אותה למועד רגיל.
 * הזמנה ששולמה בה חלק מהסכום (למשל הלקוח הוסיף קרטון) לא נחשבת «לא שולמה» – היא מופיעה רק במסך החובות.
 */
var Unpaid = (function () {
  var HOUR = 3600000;

  function hours() { return Math.max(0, Number(Settings.get('payDeadlineHours')) || 0); }
  function enabled() { return Payments.prepayMode() && hours() > 0; }

  function startOf(o) { return o.payClockAt || o.confirmedAt || 0; }
  /** ההודעה האחרונה של המנהל תקפה רק אם נשלחה אחרי שההזמנה אושרה (ולא לפני ביטול ואישור מחדש). */
  function noticeOf(o) { return o.payNoticeUntil && (o.payNoticeAt || 0) >= startOf(o) ? o.payNoticeUntil : 0; }
  /** המנהל קלט את ההזמנה אף שלא שולמה (ולא שלח אחר כך הודעה חדשה לפני ביטול). */
  function isKept(o) { return !!o.payKeepAt && o.payKeepAt >= startOf(o) && o.payKeepAt >= (o.payNoticeAt || 0); }
  function hasDeadline(o) { return !isKept(o) && Payments.prepayMode() && (hours() > 0 || noticeOf(o) > 0); }
  function deadlineOf(o, sale) {
    if (noticeOf(o)) return noticeOf(o);
    var start = startOf(o);
    var d = start + hours() * HOUR;
    if (sale && sale.closeAt) d = Math.min(d, Math.max(sale.closeAt + 2 * HOUR, start + HOUR));
    return d;
  }
  /** הזמנה מאושרת, לפני השקילה, עם יתרה לתשלום – ולא שולם עליה שום סכום. */
  function isUnpaid(o) {
    return o.status === 'CONFIRMED' && o.finalAmount == null && o.paymentStatus === 'AWAITING_PAYMENT' &&
      !(Payments.chargedTotal(o.id) > 0) && Payments.dueOf(o) > 0;
  }
  function row(o, sale, now) {
    var dl = deadlineOf(o, sale), c = Db.get('Customers', o.customerId) || {};
    return {
      orderId: o.id, orderRef: Payments.orderRef(o), customerName: Auth.orderCustomerName(o), phone: Util.phoneLocal(c.phone),
      due: Payments.dueOf(o), confirmedAtText: Time.fmt(startOf(o)), deadline: dl, deadlineText: Time.fmt(dl),
      kept: isKept(o), keptText: isKept(o) ? Time.fmt(o.payKeepAt) : '', overdue: !isKept(o) && now >= dl, remindedAtText: Time.fmt(o.payRemindedAt), noticeText: noticeOf(o) ? Time.fmt(noticeOf(o)) : '', payUrl: Payments.payUrl(o)
    };
  }

  /** הזמנות שבוטלו כי לא שולמו (אוטומטית או מהרשימה), ואפשר להחזיר אותן. */
  function cancelledRows(sale) {
    var names = {}, phase = Sales.phase(sale);
    if (phase !== 'open' && phase !== 'closed') return [];
    Sales.products(sale.id).forEach(function (p) { names[p.id] = p.name; });
    return Orders.unpaidCancels(sale.id).sort(function (a, b) { return b.ts - a.ts; }).map(function (a) {
      var o = Db.get('Orders', a.entityId), st = Db.get('SaleStations', o.stationId) || {};
      return {
        orderId: o.id, orderRef: Payments.orderRef(o), customerName: Auth.orderCustomerName(o), stationName: st.name || '', cancelledAtText: Time.fmt(a.ts), auto: a.actorId === Actor.system.id,
        itemsText: a.details.items.map(function (i) { return (names[i.saleProductId] || '?') + ' × ' + i.qty; }).join(', ')
      };
    });
  }

  /** רשימה למנהל: כל ההזמנות במכירה שלא שולם עליהן דבר, עם המועד האחרון. */
  function list(saleId) {
    var sale = Sales.getOrThrow(saleId), now = Time.now();
    var rows = Db.where('Orders', function (o) { return o.saleId === saleId && isUnpaid(o); })
      .map(function (o) { return row(o, sale, now); })
      .sort(function (a, b) { return a.deadline - b.deadline; });
    return {
      enabled: enabled(), hours: hours(), auto: Settings.get('autoCancelUnpaid') === true, prepay: Payments.prepayMode(), replyTo: Settings.get('replyTo') || '',
      cancelled: cancelledRows(sale), rows: rows, overdue: rows.filter(function (r) { return r.overdue; }).length
    };
  }

  /**
   * הודעה ללקוחות שנבחרו: לשלם עד until (yyyy-mm-ddThh:mm), אחרת ההזמנה תבוטל. לא מבטלת דבר.
   * אותו מועד לא נשלח פעמיים לאותה הזמנה; מועד חדש – כן, גם באותו יום. כל הזמנה נבדקת שוב: מי ששילם לא מקבל.
   */
  function notice(actor, p) {
    var sale = Sales.getOrThrow(p.saleId), now = Time.now();
    Util.assert(Payments.prepayMode(), 'STATE', 'ההודעה פועלת רק בגבייה מראש בקישור התשלום');
    Util.assert(Settings.emailEnabled('PAY_DEADLINE_REMINDER'), 'STATE', 'המייל «' + EMAIL_TYPES.PAY_DEADLINE_REMINDER + '» כבוי בהגדרות');
    Util.assert(!Time.isQuiet(now), 'STATE', 'לא נשלחים מיילים בשבת');
    var ids = (p.orderIds || []).map(String), until = Time.fromInput(p.until);
    Util.assert(ids.length, 'VALIDATION', 'לא נבחרו הזמנות');
    Util.assert(until && until >= now + 15 * 60000, 'VALIDATION', 'המועד צריך להיות לפחות רבע שעה מעכשיו');
    Util.assert(until <= now + 7 * 24 * HOUR, 'VALIDATION', 'המועד רחוק מדי – עד שבוע מהיום');
    Util.assert(!Time.isQuiet(until), 'VALIDATION', 'המועד שנבחר חל בשבת');
    var out = { sent: 0, skipped: [], untilText: Time.fmt(until) }, done = [];
    ids.forEach(function (id) {
      var o = Db.get('Orders', id), skip = function (r) { out.skipped.push({ orderId: id, customerName: o ? Auth.orderCustomerName(o) : '', reason: r }); };
      if (!o || o.saleId !== sale.id) return skip('ההזמנה לא נמצאה במכירה');
      if (!isUnpaid(o)) return skip('כבר לא ממתינה לתשלום (אולי נרשם תשלום בינתיים)');
      if (noticeOf(o) === until) return skip('כבר נשלחה הודעה עם המועד הזה');
      if (!Notify.payNotice(o, sale, until, noticeOf(o) > 0)) return skip('ללקוח אין כתובת מייל תקינה');
      Db.update('Orders', id, { payNoticeAt: now, payNoticeUntil: until, payRemindedAt: now });   // payRemindedAt – בלי תזכורת אוטומטית נוספת
      out.sent++; done.push(id);
    });
    if (done.length) Audit.log(actor, 'UNPAID_NOTICE_SENT', 'Sale', sale.id, { until: until, orders: done }, null, sale.id);
    return out;
  }

  /** קליטת הזמנות שלא שולמו, בלי לבטל: מייל «ההזמנה נקלטה, נא לשלם בהקדם», וביטול המועד האחרון שלהן. פעם אחת להזמנה. */
  function keep(actor, p) {
    var sale = Sales.getOrThrow(p.saleId), now = Time.now();
    Util.assert(Payments.prepayMode(), 'STATE', 'ההודעה פועלת רק בגבייה מראש בקישור התשלום');
    Util.assert(Settings.emailEnabled('ORDER_KEPT_UNPAID'), 'STATE', 'המייל «' + EMAIL_TYPES.ORDER_KEPT_UNPAID + '» כבוי בהגדרות');
    Util.assert(!Time.isQuiet(now), 'STATE', 'לא נשלחים מיילים בשבת');
    var ids = (p.orderIds || []).map(String), out = { sent: 0, noEmail: [], skipped: [] }, done = [];
    Util.assert(ids.length, 'VALIDATION', 'לא נבחרו הזמנות');
    ids.forEach(function (id) {
      var o = Db.get('Orders', id), name = o ? Auth.orderCustomerName(o) : '', skip = function (r) { out.skipped.push({ orderId: id, customerName: name, reason: r }); };
      if (!o || o.saleId !== sale.id) return skip('ההזמנה לא נמצאה במכירה');
      if (!isUnpaid(o)) return skip('כבר לא ממתינה לתשלום (אולי נרשם תשלום או שההזמנה בוטלה)');
      if (isKept(o)) return skip('כבר נשלחה הודעה שההזמנה נקלטה');
      if (Notify.orderKept(o, sale, now)) out.sent++; else out.noEmail.push({ orderId: id, customerName: name });
      Db.update('Orders', id, { payKeepAt: now });   // גם בלי כתובת מייל – ההזמנה לא תבוטל לפי מועד
      done.push(id);
    });
    if (done.length) Audit.log(actor, 'UNPAID_KEPT', 'Sale', sale.id, { orders: done }, null, sale.id);
    return out;
  }

  /**
   * החזרת הזמנות שבוטלו כי לא שולמו. ההזמנה חוזרת כמו שהייתה ומסומנת «נקלטה» (בלי מועד ובלי ביטול אוטומטי).
   * תשלום שנרשם אחרי הביטול נשמר כזיכוי, והוא מנוצל כאן. הלקוח מקבל מייל אחד: «ההזמנה נקלטה, נא לשלם», ואם אין יתרה – אישור הזמנה.
   */
  function restore(actor, p) {
    var sale = Sales.getOrThrow(p.saleId), phase = Sales.phase(sale), now = Time.now();
    Util.assert(Payments.prepayMode(), 'STATE', 'ההחזרה פועלת רק בגבייה מראש בקישור התשלום');
    Util.assert(phase === 'open' || phase === 'closed', 'STATE', 'אפשר להחזיר הזמנות רק לפני פתיחת המשקלים');
    Util.assert(!Time.isQuiet(now), 'STATE', 'לא נשלחים מיילים בשבת');
    var ids = (p.orderIds || []).map(String), byId = {}, out = { restored: 0, sent: 0, paid: 0, noEmail: [], skipped: [] };
    Util.assert(ids.length, 'VALIDATION', 'לא נבחרו הזמנות');
    Orders.unpaidCancels(sale.id).forEach(function (a) { byId[a.entityId] = a; });
    ids.forEach(function (id) {
      var o = Db.get('Orders', id), name = o ? Auth.orderCustomerName(o) : '', r;
      if (!byId[id]) { out.skipped.push({ orderId: id, customerName: name, reason: 'ההזמנה כבר לא ברשימת המבוטלות' }); return; }
      try { r = Orders.restoreUnpaid(o, sale, byId[id].details.items, actor); }
      catch (e) { if (!(e instanceof AppError)) throw e; out.skipped.push({ orderId: id, customerName: name, reason: e.message }); return; }
      out.restored++;
      o = Db.update('Orders', id, { payKeepAt: Time.now() });
      if (!isUnpaid(o)) { out.paid++; Notify.orderConfirmed(o, sale, r.calc, false); }
      else if (Settings.emailEnabled('ORDER_KEPT_UNPAID') && Notify.orderKept(o, sale, now)) out.sent++;
      else out.noEmail.push({ orderId: id, customerName: name });
    });
    if (out.restored) Audit.log(actor, 'UNPAID_RESTORED', 'Sale', sale.id, { restored: out.restored, skipped: out.skipped.length }, null, sale.id);
    return out;
  }

  /**
   * ביטול הזמנות שלא שולמו (המנהל, מתוך הרשימה). כל הזמנה נבדקת שוב ברגע הביטול: אם בינתיים נרשם תשלום – היא לא מבוטלת.
   * dryRun – רק מחזיר מה יבוטל.
   */
  function adminCancel(actor, p) {
    var sale = Sales.getOrThrow(p.saleId);
    var ids = (p.orderIds || []).map(String);
    Util.assert(ids.length, 'VALIDATION', 'לא נבחרו הזמנות');
    var out = { cancelled: [], skipped: [] };
    ids.forEach(function (id) {
      var o = Db.get('Orders', id);
      if (!o || o.saleId !== sale.id) { out.skipped.push({ orderId: id, reason: 'ההזמנה לא נמצאה במכירה' }); return; }
      if (!isUnpaid(o)) { out.skipped.push({ orderId: id, customerName: Auth.orderCustomerName(o), reason: 'כבר לא ממתינה לתשלום (אולי נרשם תשלום בינתיים)' }); return; }
      if (!p.dryRun) Orders.cancelUnpaid(o, sale, actor, deadlineOf(o, sale));
      out.cancelled.push({ orderId: id, customerName: Auth.orderCustomerName(o), orderRef: Payments.orderRef(o) });
    });
    if (!p.dryRun && out.cancelled.length) Audit.log(actor, 'UNPAID_CANCELLED', 'Sale', sale.id, { orders: out.cancelled.map(function (x) { return x.orderId; }) }, null, sale.id);
    return out;
  }

  /** משימה מתוזמנת: תזכורות לפני המועד, ואחריו – ביטול אוטומטי או התראה למנהל. */
  function tick() {
    if (!enabled()) return;
    var now = Time.now(), before = Math.max(0, Number(Settings.get('payReminderHoursBefore')) || 0) * HOUR;
    var auto = Settings.get('autoCancelUnpaid') === true;
    Db.where('Sales', function (s) { return s.status === 'OPEN' || s.status === 'CLOSED'; }).forEach(function (s) {
      Util.withLock(function () {
        var sale = Sales.get(s.id), overdue = [];
        Db.where('Orders', function (o) { return o.saleId === s.id && isUnpaid(o) && !isKept(o); }).forEach(function (o) {
          var dl = deadlineOf(o, sale);
          if (now >= dl) { overdue.push(o); return; }
          if (before && !o.payRemindedAt && now >= dl - before) {
            Notify.payDeadlineReminder(o, sale, dl);
            Db.update('Orders', o.id, { payRemindedAt: now });
          }
        });
        if (!overdue.length) return;
        if (auto) {
          overdue.forEach(function (o) { Orders.cancelUnpaid(o, sale, Actor.system, deadlineOf(o, sale)); });
          Audit.log(Actor.system, 'UNPAID_CANCELLED', 'Sale', sale.id, { orders: overdue.map(function (o) { return o.id; }), auto: true }, null, sale.id);
        } else {
          var key = sale.id + ':' + Time.dayKey(now);
          if (!Db.first('Alerts', function (a) { return a.kind === 'UNPAID_OVERDUE' && a.entityId === key; })) {
            Alerts.raise('UNPAID_OVERDUE', overdue.length + ' הזמנות במכירה "' + sale.name + '" לא שולמו עד המועד האחרון. ' +
              'לפני ביטול כדאי לייבא את קובץ התשלומים מנדרים, ואז לפתוח במכירה את «הזמנות שלא שולמו בזמן…».', 'Sale', key, { saleId: sale.id }, sale.id);
          }
        }
      });
    });
  }

  return { enabled: enabled, hasDeadline: hasDeadline, notice: notice, keep: keep, restore: restore, deadlineOf: deadlineOf, isUnpaid: isUnpaid, list: list, adminCancel: adminCancel, tick: tick };
})();
