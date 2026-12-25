/**
 * תיקון משקל ברירת המחדל (המשקל המרבי) של מוצרים במכירה – גם אחרי פתיחת טבלאות המשקלים.
 *
 * - המנהל קובע משקל מתוקן לכל מוצר בנפרד. השינוי חל רק על קרטונים שאין להם משקל שהוזן בפועל
 *   (לא ע"י הלקוח ולא ע"י המנהל). משקל שכבר הוזן לא משתנה לעולם.
 * - תצוגה מקדימה (preview) לא משנה דבר. הביצוע (apply) מחייב את קוד התצוגה המקדימה (hash):
 *   אם משהו השתנה מאז (לקוח הזין משקל, הזמנה ננעלה) – הביצוע נדחה ויש להציג תצוגה מקדימה מחדש.
 * - הזמנה פתוחה: הקרטונים מקבלים את המשקל המרבי החדש; אם הלקוח לא יזין משקל עד הנעילה – החיוב לפיו.
 * - הזמנה שננעלה לפי ברירת המחדל: המשקל והסכום מתעדכנים, התשלום ממשיך (בקשה להפרש / זיכוי),
 *   והלקוח יכול להזין משקל בפועל לקרטונים האלה עד מועד היעד (Orders.weightsFixUntil – ראו Weights.save).
 * - לכל הזמנה שהושפעה נשלח מייל «עדכון חשוב לגבי משקל הקרטונים והחיוב», ונרשם ביומן הפעולות.
 */
var WeightFix = (function () {

  function parseWeights(p) {
    var map = {}, src = p && p.weights && typeof p.weights === 'object' ? p.weights : {};
    Object.keys(src).slice(0, 200).forEach(function (id) {
      var v = src[id];
      if (v === '' || v === null || v === undefined) return;
      var w = Number(v);
      Util.assert(isFinite(w) && w > 0 && w <= 200, 'VALIDATION', 'משקל מתוקן לא תקין (בק"ג)');
      map[Util.str(id, 64)] = Util.kg(w);
    });
    return map;
  }

  /** חישוב מלא של מה שיקרה – בלי לשנות דבר. */
  function compute(saleId, p) {
    var sale = Sales.getOrThrow(saleId);
    Util.assert(sale.status === 'WEIGHTS_OPEN' || sale.status === 'COMPLETED', 'STATE', 'תיקון משקל אפשרי רק אחרי פתיחת טבלאות המשקלים');
    var cat = Orders.catalog(sale.id);
    var want = parseWeights(p);
    var products = Sales.products(sale.id).filter(function (sp) { return (sp.soldBy || 'KG') !== 'UNIT'; }).map(function (sp) {
      var ct = cat.cts[sp.saleCartonTypeId];
      return { id: sp.id, name: sp.name, currentMaxKg: sp.maxWeightFixKg || (ct ? ct.maxWeightKg : null), newMaxKg: want[sp.id] != null ? want[sp.id] : null,
        openCartons: 0, lockedCartons: 0 };
    });
    var byId = {};
    products.forEach(function (x) { byId[x.id] = x; });
    Object.keys(want).forEach(function (id) { Util.assert(byId[id], 'VALIDATION', 'מוצר לא נמצא במכירה'); });

    var orders = {};
    Db.where('Orders', function (o) { return o.saleId === sale.id && o.status === 'CONFIRMED' && !!o.weightsStatus; })
      .forEach(function (o) { orders[o.id] = o; });
    var hits = Db.where('OrderCartons', function (c) {
      return c.saleId === sale.id && orders[c.orderId] && !c.unit && c.status !== 'REMOVED' && c.weightKg == null &&
        want[c.saleProductId] != null && c.maxWeightKg !== want[c.saleProductId] &&
        (!c.lockedAt || c.weightSource === 'MAX_DEFAULT');
    }).sort(function (a, b) { return a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : a.seq - b.seq; });

    var out = {}, list = [];
    hits.forEach(function (c) {
      var o = orders[c.orderId];
      var locked = o.weightsStatus !== 'OPEN';
      var r = out[o.id];
      if (!r) {
        r = out[o.id] = {
          orderId: o.id, orderRef: Payments.orderRef(o), customerName: Auth.orderCustomerName(o), locked: locked,
          weightsStatusLabel: WEIGHTS_STATUS_LABELS[o.weightsStatus] || '', paymentStatus: o.paymentStatus || '',
          paymentStatusLabel: PAYMENT_STATUS_LABELS[o.paymentStatus || ''] || '', cartons: [], extra: 0,
          finalBefore: locked ? o.finalAmount : null, finalAfter: null, dueAfter: null
        };
        list.push(r);
      }
      var price = locked ? (c.pricePerKg || 0) : ((cat.prods[c.saleProductId] || {}).pricePerKg || c.pricePerKg || 0);
      var oldW = locked ? c.finalWeightKg : c.maxWeightKg, newW = want[c.saleProductId];
      var add = Util.money(newW * price) - Util.money(oldW * price);
      r.extra = Util.money(r.extra + add);
      r.cartons.push({ cartonId: c.id, productName: c.productName, seq: c.seq, oldKg: oldW, newKg: newW, pricePerKg: price, extra: Util.money(add) });
      var pr = byId[c.saleProductId];
      if (locked) pr.lockedCartons++; else pr.openCartons++;
    });
    list.forEach(function (r) {
      if (!r.locked) return;
      var o = orders[r.orderId];
      r.finalAfter = Util.money(o.finalAmount + r.extra);
      r.dueAfter = Util.money(Math.max(0, r.finalAfter - Payments.chargedTotal(o.id) - (o.creditApplied || 0)));
    });
    var lockedOrders = list.filter(function (r) { return r.locked; }).length;
    var deadline = Time.fromInput(p && p.deadline);
    var res = {
      saleId: sale.id, saleName: sale.name, defaultChargeAtText: Time.fmtLong(Weights.defaultChargeAt(sale)),
      products: products, orders: list, deadline: deadline || null, deadlineText: deadline ? Time.fmtLong(deadline) : '',
      totals: {
        orders: list.length, openOrders: list.length - lockedOrders, lockedOrders: lockedOrders,
        cartons: hits.length, extra: Util.money(Util.sum(list, function (r) { return r.extra; }))
      },
      needsDeadline: lockedOrders > 0, linkMode: Payments.linkMode()
    };
    // קוד התצוגה המקדימה: כל מה שנקבע בה (קרטונים, משקלים, סכומים, מועד היעד)
    res.hash = Util.sha256Hex(JSON.stringify([sale.id, res.deadline, list.map(function (r) {
      return [r.orderId, r.locked, r.finalBefore, r.cartons.map(function (c) { return [c.cartonId, c.oldKg, c.newKg, c.pricePerKg]; })];
    })])).slice(0, 24);
    return res;
  }

  function preview(actor, p) {
    var res = compute(Util.str(p.saleId, 64), p);
    if (res.needsDeadline && res.deadline) Util.assert(res.deadline > Time.now(), 'VALIDATION', 'מועד היעד לעדכון המשקלים חייב להיות בעתיד');
    return res;
  }

  function apply(actor, p) {
    var res = compute(Util.str(p.saleId, 64), p);
    Util.assert(res.orders.length, 'VALIDATION', 'אין קרטונים לעדכון – לא נקבע משקל חדש, או שהמשקל כבר עודכן');
    Util.assert(Util.str(p.hash, 64) && p.hash === res.hash, 'STALE',
      'הנתונים השתנו מאז התצוגה המקדימה (למשל לקוח הזין משקל). יש להציג תצוגה מקדימה מחדש לפני הביצוע.');
    if (res.needsDeadline) {
      Util.assert(res.linkMode, 'STATE', 'עדכון הזמנות שכבר ננעלו אפשרי רק בתשלום בקישור (נדרים פלוס)');
      Util.assert(res.deadline && res.deadline > Time.now(), 'VALIDATION', 'יש לקבוע מועד יעד עתידי לעדכון המשקלים בהזמנות שכבר ננעלו');
    }
    var sale = Sales.getOrThrow(res.saleId);
    var now = Time.now(), updates = [], logs = [];
    res.orders.forEach(function (r) {
      r.cartons.forEach(function (c) {
        var patch = { maxWeightKg: c.newKg };
        if (r.locked) { patch.finalWeightKg = c.newKg; patch.finalAmount = Util.money(c.newKg * c.pricePerKg); }
        updates.push({ id: c.cartonId, patch: patch });
        var o = Db.get('Orders', r.orderId);
        logs.push({ cartonId: c.cartonId, orderId: r.orderId, customerId: o.customerId, weightKg: c.newKg, kind: 'MAX_FIX', actorId: actor.id, ts: now });
      });
    });
    Db.updateMany('OrderCartons', updates);
    Db.insertMany('WeightUpdates', logs);
    res.products.forEach(function (pr) {
      if (pr.newMaxKg != null && pr.openCartons + pr.lockedCartons > 0) Db.update('SaleProducts', pr.id, { maxWeightFixKg: pr.newMaxKg });
    });
    Audit.log(actor, 'WEIGHT_FIX_APPLIED', 'Sale', sale.id, {
      products: res.products.filter(function (x) { return x.newMaxKg != null; }).map(function (x) {
        return { id: x.id, name: x.name, fromKg: x.currentMaxKg, toKg: x.newMaxKg, openCartons: x.openCartons, lockedCartons: x.lockedCartons };
      }),
      orders: res.totals.orders, openOrders: res.totals.openOrders, lockedOrders: res.totals.lockedOrders, cartons: res.totals.cartons,
      extra: res.totals.extra, deadline: res.deadline, hash: res.hash
    }, null, sale.id);

    res.orders.forEach(function (r) {
      var o = Db.get('Orders', r.orderId);
      // סימון לדוח «מי שילם את ההפרש»: מועד התיקון הראשון, מה ששולם עד אז, והתוספת המצטברת
      Db.update('Orders', o.id, {
        weightFixAt: o.weightFixAt || now, weightFixPaidBefore: o.weightFixAt ? o.weightFixPaidBefore : Payments.chargedTotal(o.id),
        weightFixExtra: Util.money((Number(o.weightFixExtra) || 0) + r.extra), weightFixLocked: !!(o.weightFixLocked || r.locked)
      });
      o = Db.get('Orders', o.id);
      if (r.locked) {
        var sum = Util.sum(Weights.cartons(o.id), function (c) { return Number(c.finalAmount) || 0; });
        Db.update('Orders', o.id, { finalAmount: Util.money(sum + (Number(o.orderFee) || 0)), weightsFixUntil: res.deadline });
        Payments.afterFinalChange(o.id, actor, { silent: true });   // בקשת ההפרש / זיכוי – בלי מייל נפרד; הקישור נשלח במייל התיקון
      }
      o = Db.get('Orders', o.id);
      var deadline = r.locked ? res.deadline : Weights.defaultChargeAt(sale);
      var url = o.paymentStatus === 'AWAITING_PAYMENT' ? Payments.liveUrl(o) : '';
      Notify.weightFix(o, sale, r.cartons, deadline, url, res.hash);
      Audit.log(actor, 'WEIGHT_FIX_ORDER', 'Order', o.id, {
        saleId: sale.id, locked: r.locked, cartons: r.cartons.map(function (c) { return { productName: c.productName, seq: c.seq, fromKg: c.oldKg, toKg: c.newKg }; }),
        extra: r.extra, finalBefore: r.finalBefore, finalAfter: o.finalAmount, due: o.finalAmount != null ? Payments.dueOf(o) : null,
        paymentStatus: o.paymentStatus, deadline: deadline, emailQueued: true, payLinkInEmail: !!url
      }, null, sale.id);
    });
    Sales.markDirty(sale.id);
    res.applied = true;
    return res;
  }

  var PAY_SOURCE = { auto: 'אושר אוטומטית מנדרים', manual: 'סומן ידנית', imported: 'ייבוא מקובץ נדרים' };
  /**
   * דוח מעקב אחרי התיקון: כל הזמנה שהמשקל המרבי שלה תוקן – כמה נוסף, אם הלקוח עדכן משקל אחר כך,
   * כמה שולם אחרי התיקון (ובאיזו דרך אושר התשלום), והאם נשארה יתרה.
   */
  function report(saleId) {
    var sale = Sales.getOrThrow(Util.str(saleId, 64));
    var stations = {};
    Sales.stations(sale.id).forEach(function (s) { stations[s.id] = s.name; });
    var now = Time.now();
    var rows = Db.where('Orders', function (o) { return o.saleId === sale.id && o.weightFixAt; }).map(function (o) {
      var pays = Db.where('Payments', function (p) {
        return p.orderId === o.id && p.status === 'SUCCESS' && CHARGE_TYPES.indexOf(p.type) >= 0 && p.createdAt >= o.weightFixAt;
      }).sort(function (a, b) { return a.createdAt - b.createdAt; });
      var paidTotal = Payments.chargedTotal(o.id);
      // קרטונים שהתיקון שינה ושהלקוח (או המנהל) הזין להם אחר כך משקל בפועל
      var fixed = {};
      Db.where('WeightUpdates', function (u) { return u.orderId === o.id && u.kind === 'MAX_FIX'; }).forEach(function (u) { fixed[u.cartonId] = true; });
      var updatedCartons = {};
      Weights.cartons(o.id).forEach(function (c) {
        if (fixed[c.id] && (c.weightKg != null || c.weightSource === 'CUSTOMER_FIX')) updatedCartons[c.id] = true;
      });
      var due = o.status === 'CONFIRMED' && o.finalAmount != null ? Payments.dueOf(o) : null;
      var state = o.status !== 'CONFIRMED' ? 'CANCELLED'
        : o.finalAmount == null ? 'WAITING_LOCK'
          : due > 0 ? 'UNPAID' : 'PAID';
      var last = pays[pays.length - 1];
      return {
        orderId: o.id, orderRef: Payments.orderRef(o), customerName: Auth.orderCustomerName(o), stationName: stations[o.stationId] || '',
        lockedAtFix: !!o.weightFixLocked, fixAtText: Time.fmt(o.weightFixAt), extra: Util.money(o.weightFixExtra || 0),
        customerUpdatedCartons: Object.keys(updatedCartons).length,
        fixOpen: !!(o.weightsFixUntil && o.weightsFixUntil > now), fixUntilText: o.weightsFixUntil ? Time.fmt(o.weightsFixUntil) : '',
        weightsStatusLabel: WEIGHTS_STATUS_LABELS[o.weightsStatus || ''] || '', paymentStatusLabel: PAYMENT_STATUS_LABELS[o.paymentStatus || ''] || '',
        finalAmount: o.finalAmount, paidTotal: paidTotal, paidAfterFix: Util.sum(pays, function (p) { return p.amount; }),
        payments: pays.map(function (p) {
          var pl = p.payload || {};
          return { amount: p.amount, atText: Time.fmt(p.createdAt), source: pl.auto ? PAY_SOURCE.auto : pl.imported ? PAY_SOURCE.imported : pl.manual ? (pl.method && pl.method !== 'NEDARIM' ? 'סומן ידנית – ' + PAY_METHODS[pl.method] : PAY_SOURCE.manual) : 'תשלום', reference: p.transactionId || '' };
        }),
        lastPaidAtText: last ? Time.fmt(last.createdAt) : '',
        creditApplied: Util.money(o.creditApplied || 0), creditEarned: Util.money(o.creditEarned || 0), due: due, state: state
      };
    }).sort(function (a, b) { return a.customerName.localeCompare(b.customerName, 'he'); });
    var count = function (st) { return rows.filter(function (r) { return r.state === st; }).length; };
    return {
      saleId: sale.id, saleName: sale.name, rows: rows,
      totals: {
        orders: rows.length, paid: count('PAID'), unpaid: count('UNPAID'), waitingLock: count('WAITING_LOCK'), cancelled: count('CANCELLED'),
        extra: Util.money(Util.sum(rows, function (r) { return r.extra; })),
        paidAfterFix: Util.money(Util.sum(rows, function (r) { return r.paidAfterFix; })),
        due: Util.money(Util.sum(rows, function (r) { return r.due || 0; })),
        creditEarned: Util.money(Util.sum(rows, function (r) { return r.creditEarned; }))
      }
    };
  }

  return { preview: preview, apply: apply, report: report };
})();
