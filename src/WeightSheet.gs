/**
 * «משקלים מהדף»: הזנת משקלים מרוכזת מדף שמולא ביד (גיליונות המדבקות) – הקלדה מהירה או הדבקת רשימה.
 * - list: כל הקרטונים לשקילה, בדיוק בסדר של המדבקות.
 * - match: מתאים שורות של רשימה (מספר הזמנה / טלפון / שם, מוצר, קרטון, משקל) לקרטונים. לא מנחש: כל ספק חוזר עם סיבה.
 * - preview: מה יישמר ומה יקרה בכסף לכל הזמנה. לא משנה דבר.
 * - apply: שומר רק הזמנות שלא השתנו מאז התצוגה המקדימה (hash לכל הזמנה), דרך Weights.adminSave.
 * משקל שכבר נשמר (של הלקוח או של המנהל) לא משתנה כאן לעולם; הפרש רק מוצג (התיקון – Weights.adminFix).
 * finish=false (ברירת המחדל במסך): ההזמנה נשארת פתוחה, הלקוח מקבל מייל, בודק ומאשר או מדווח «לא תואם».
 */
var WeightSheet = (function () {
  function norm(v) { return String(v == null ? '' : v).toLowerCase().replace(/["'׳״\-–.,()]/g, '').replace(/\s+/g, ' ').trim(); }
  /** ספרות בלבד; אקסל מוחק את ה-0 שבתחילת המספר, ולכן הוא מוחזר. */
  function digits(v) { var d = Util.phoneLocal(v).replace(/\D/g, ''); return /^[1-9]\d{7,8}$/.test(d) ? '0' + d : d; }
  function labelsOf(saleId) { return Labels.list(saleId).labels.filter(function (l) { return !l.unit; }); }

  function list(saleId) {
    var sale = Sales.getOrThrow(Util.str(saleId, 64)), orders = {};
    var rows = labelsOf(sale.id).map(function (l) {
      var c = Db.get('OrderCartons', l.key), o = orders[l.orderId] = orders[l.orderId] || Db.get('Orders', l.orderId);
      return { cartonId: c.id, orderId: o.id, orderRef: l.orderRef, name: l.name, phone: l.phone, stationName: l.stationName, stationNumber: l.stationNumber,
        productId: l.productId, productName: l.productName, n: l.n, of: l.of, maxWeightKg: c.maxWeightKg, weightKg: c.weightKg == null ? null : c.weightKg,
        byAdmin: c.weightSource === 'ADMIN', ready: !!o.weightsStatus };
    });
    return { sale: { id: sale.id, name: sale.name }, rows: rows, open: rows.some(function (r) { return r.ready; }), deadlineText: sale.defaultChargeAt ? Time.fmtLong(Weights.defaultChargeAt(sale)) : '', linkMode: Payments.linkMode() };
  }

  /** «1», «1/2», «1 מתוך 2», «קרטון 1 מתוך 2» → { n, of } */
  function cartonNo(v) { var m = String(v == null ? '' : v).match(/\d+/g) || []; return { n: m[0] ? Number(m[0]) : 0, of: m[1] ? Number(m[1]) : 0 }; }
  function weightNo(v) {
    var s = String(v == null ? '' : v).replace(/ק["'״׳]?ג|קילו|kg/gi, '').replace(',', '.').trim();
    return /^\d+(\.\d+)?$/.test(s) && Number(s) > 0 ? Util.kg(Number(s)) : null;
  }

  function match(p) {
    var sale = Sales.getOrThrow(Util.str(p.saleId, 64)), all = labelsOf(sale.id);
    var rows = Array.isArray(p.rows) ? p.rows : [];
    Util.assert(rows.length > 0 && rows.length <= 2000, 'VALIDATION', 'לא נמצאו שורות ברשימה');
    var found = {};
    var out = rows.map(function (r, i) {
      r = r || {};
      var res = { line: Number(r.line) || i + 1, text: [r.ref, r.phone, r.name, r.product, r.carton, r.weight].map(function (x) { return Util.str(x, 80); }).filter(Boolean).join(' · ') };
      var bad = function (why) { res.problem = why; return res; };
      var ref = Util.str(r.ref, 40).toUpperCase().replace(/[^A-Z0-9]/g, ''), ph = digits(r.phone), name = norm(r.name);
      var words = name ? name.split(' ') : [], hit = all;
      if (!ref && !ph && !name) return bad('אין מספר הזמנה, טלפון או שם');
      if (ref) { hit = hit.filter(function (l) { return l.orderRef === ref; }); if (!hit.length) return bad('מספר ההזמנה לא נמצא במכירה'); }
      if (ph) { hit = hit.filter(function (l) { return digits(l.phone) === ph || (l.phone2 && digits(l.phone2) === ph); }); if (!hit.length) return bad(ref ? 'הטלפון לא שייך להזמנה הזאת' : 'הטלפון לא נמצא במכירה'); }
      if (name) {
        // כשיש טלפון או מספר הזמנה השם רק מאמת (מילה משותפת אחת); בלעדיהם – כל המילים חייבות להתאים
        var strict = !ref && !ph;
        hit = hit.filter(function (l) {
          var t = norm(l.name).split(' '), same = words.filter(function (w) { return t.indexOf(w) >= 0; }).length;
          return strict ? same === words.length : same > 0;
        });
        if (!hit.length) return bad(strict ? 'השם לא נמצא במכירה' : 'השם לא מתאים לטלפון או למספר ההזמנה');
      }
      var ids = {}; hit.forEach(function (l) { ids[l.orderId] = 1; });
      if (Object.keys(ids).length > 1) return bad('מתאים ליותר מהזמנה אחת – צריך טלפון או מספר הזמנה');
      var prod = norm(r.product);
      if (prod) {
        var exact = hit.filter(function (l) { return norm(l.productName) === prod; });
        hit = exact.length ? exact : hit.filter(function (l) { return norm(l.productName).indexOf(prod) >= 0; });
        if (!hit.length) return bad('המוצר לא נמצא בהזמנה של ' + all.filter(function (l) { return ids[l.orderId]; })[0].name);
      }
      var pids = {}; hit.forEach(function (l) { pids[l.productId] = 1; });
      if (Object.keys(pids).length > 1) return bad('יש ללקוח כמה מוצרים – חסר שם המוצר');
      var cn = cartonNo(r.carton);
      if (cn.of && cn.of !== hit[0].of) return bad('ברשימה ' + cn.of + ' קרטונים, ובהזמנה ' + hit[0].of);
      if (cn.n) hit = hit.filter(function (l) { return l.n === cn.n; });
      if (!hit.length) return bad('אין קרטון מספר ' + cn.n + ' בהזמנה');
      if (hit.length > 1) return bad('יש ללקוח ' + hit.length + ' קרטונים – חסר מספר הקרטון');
      var l = hit[0], w = weightNo(r.weight);
      res.label = l.name + ' · ' + l.productName + ' · קרטון ' + l.n + ' מתוך ' + l.of;
      (found[l.key] = found[l.key] || []).push(res);
      if (w == null) return bad('המשקל לא ברור');
      res.cartonId = l.key; res.weightKg = w;
      return res;
    });
    Object.keys(found).forEach(function (k) {
      if (found[k].length > 1) found[k].forEach(function (r) { r.problem = 'אותו קרטון מופיע ברשימה ' + found[k].length + ' פעמים'; delete r.cartonId; });
    });
    out.forEach(function (r) {
      if (!r.cartonId) return;
      var c = Db.get('OrderCartons', r.cartonId);
      if (c.weightKg != null) { r.saved = c.weightKg; if (Math.abs(c.weightKg - r.weightKg) > 0.0005) r.problem = 'כבר שמור משקל אחר: ' + c.weightKg + ' ק"ג (לתיקון: בדף ההזמנה)'; }
    });
    return { rows: out, matched: out.filter(function (r) { return r.cartonId && !r.problem; }).length, problems: out.filter(function (r) { return r.problem; }).length };
  }

  /** בדיקת הזמנה אחת: שורות לשמירה, שורות שנעצרו, והתוצאה הכספית הצפויה. */
  function planOrder(orderId, rows, finish) {
    var o = Db.get('Orders', orderId), cs = Weights.cartons(o.id), byId = {}, seen = {};
    cs.forEach(function (c) { byId[c.id] = c; });
    var prods = Orders.catalog(o.saleId).prods, open = o.weightsStatus === 'OPEN';
    var plan = { orderId: o.id, orderRef: Payments.orderRef(o), name: Auth.orderCustomerName(o), rows: [], save: 0, finish: false, action: 'NONE' };
    var stop = o.status !== 'CONFIRMED' ? 'ההזמנה לא מאושרת' : !o.weightsStatus ? 'טבלת המשקלים עוד לא נפתחה' : '';
    var put = {}, held = false;
    rows.forEach(function (r) {
      var c = byId[r.cartonId], w = Number(r.weightKg);
      Util.assert(c && !c.unit, 'NOT_FOUND', 'הקרטון לא נמצא בהזמנה');
      Util.assert(!seen[c.id], 'VALIDATION', 'אותו קרטון הופיע פעמיים');
      seen[c.id] = 1;
      var x = { cartonId: c.id, productName: c.productName, seq: c.seq, weightKg: w, maxWeightKg: c.maxWeightKg, state: 'OK', why: '' };
      var set = function (st, why) { x.state = st; x.why = why; };
      if (stop) set('BLOCKED', stop);
      else if (r.weightKg === '' || r.weightKg == null || !isFinite(w) || w <= 0) set('BLOCKED', 'המשקל לא תקין');
      else if (c.weightKg != null) {
        x.saved = c.weightKg;
        if (Math.abs(c.weightKg - w) <= 0.0005) set('SAME', 'כבר שמור אותו משקל');
        else set('DIFF', 'שמור משקל אחר: ' + c.weightKg + ' ק"ג (לתיקון: בדף ההזמנה)');
      } else if (!open && c.weightSource !== 'MAX_DEFAULT') set('BLOCKED', 'הקרטון נעול');
      else if (w > Math.max(c.maxWeightKg * 3, 100)) set('BLOCKED', 'משקל לא הגיוני – אולי חסרה נקודה');
      else if (r.checked !== true && w > c.maxWeightKg) set('CHECK', 'מעל המשקל המרבי (' + c.maxWeightKg + ' ק"ג)');
      else if (r.checked !== true && w < c.maxWeightKg / 2) set('CHECK', 'נמוך מחצי מהמשקל המרבי (' + c.maxWeightKg + ' ק"ג)');
      if (x.state === 'OK') { x.weightKg = Util.kg(w); put[c.id] = x.weightKg; plan.save++; }
      else if (x.state !== 'SAME') held = true;
      plan.rows.push(x);
    });
    plan.missing = cs.filter(function (c) { return Weights.isMissing(c) && put[c.id] === undefined; }).length;
    if (plan.save) {
      var full = open && !plan.missing && !held;
      if (Cards.forOrder(o)) finish = false;   // הלקוח מאשר קודם
      plan.finish = full && !!finish;
      plan.action = 'SAVE';
      if (!open || full) {
        var sum = Util.sum(cs, function (c) {
          var p = prods[c.saleProductId];
          if (!open) return put[c.id] !== undefined ? Util.money(put[c.id] * (c.pricePerKg || 0)) : (Number(c.finalAmount) || 0);
          if (c.unit) return Util.money(p ? p.unitPrice : (c.unitPrice || 0));
          return Util.money((put[c.id] !== undefined ? put[c.id] : c.weightKg) * (p ? p.pricePerKg : (c.pricePerKg || 0)));
        });
        var charged = Payments.chargedTotal(o.id), applied = o.creditApplied || 0;
        plan.finalAmount = Util.money(sum + (Number(o.orderFee) || 0));
        plan.paid = Util.money(charged + applied);
        var net = Util.money(plan.finalAmount - plan.paid), over = Math.max(0, -net);
        plan.due = Math.max(0, net);
        plan.credit = Util.money(over - (o.creditEarned || 0));        // תוספת לזיכוי (שלילי = זיכוי שכבר נרשם קטן)
        var before = open ? o.paymentStatus : o.payBeforeWeights;
        // כמו Payments.needsPaymentCheck: לא רשום תשלום מראש → ההזמנה תיעצר לבדיקה, ולא תישלח בקשה ללקוח
        var noPay = Payments.prepayMode() && !(charged > 0) && !(applied > 0) && before !== 'PAY_LATER' && (open || o.paymentStatus !== 'AWAITING_PAYMENT');
        plan.action = o.paymentStatus === 'PAYMENT_CHECK' || (plan.due > 0 && noPay) ? 'PAY_CHECK' : plan.due > 0 ? 'PAY' : plan.credit > 0 ? 'CREDIT' : 'EVEN';
        if (full && !finish) { plan.expect = plan.action; plan.action = 'WAIT'; }   // הסכום רק צפוי – הלקוח בודק קודם
      }
    }
    plan.hash = Util.sha256Hex(JSON.stringify([o.id, o.status, o.weightsStatus || '', o.paymentStatus || '', plan.save, plan.finish, plan.action,
      plan.finalAmount == null ? '' : plan.finalAmount, plan.paid == null ? '' : plan.paid, plan.credit || 0, plan.rows.map(function (x) { return [x.cartonId, x.weightKg, x.state]; }).sort()]));
    return plan;
  }

  function groupRows(saleId, rows) {
    rows = Array.isArray(rows) ? rows : [];
    Util.assert(rows.length > 0 && rows.length <= 2000, 'VALIDATION', 'לא הוזנו משקלים');
    var by = {}, order = [];
    rows.forEach(function (r) {
      var c = Db.get('OrderCartons', Util.str(r && r.cartonId, 64));
      Util.assert(c && c.saleId === saleId && c.status !== 'REMOVED', 'NOT_FOUND', 'אחד הקרטונים לא נמצא במכירה (ייתכן שההזמנה השתנתה). יש לרענן את המסך.');
      if (!by[c.orderId]) { by[c.orderId] = []; order.push(c.orderId); }
      by[c.orderId].push(r);
    });
    return order.map(function (id) { return { orderId: id, rows: by[id] }; });
  }

  function preview(p) {
    var sale = Sales.getOrThrow(Util.str(p.saleId, 64));
    Util.assert(Payments.linkMode(), 'STATE', 'הזנה מרוכזת אפשרית רק בתשלום בקישור (נדרים פלוס)');
    var plans = groupRows(sale.id, p.rows).map(function (g) { return planOrder(g.orderId, g.rows, p.finish === true); });
    var cnt = function (st) { return Util.sum(plans, function (x) { return x.rows.filter(function (r) { return r.state === st; }).length; }); };
    var act = function (a) { return plans.filter(function (x) { return (x.expect || x.action) === a; }); };
    return { orders: plans, totals: {
      save: Util.sum(plans, function (x) { return x.save; }), orders: plans.filter(function (x) { return x.save; }).length,
      check: cnt('CHECK'), diff: cnt('DIFF'), blocked: cnt('BLOCKED'), same: cnt('SAME'),
      credit: act('CREDIT').length, creditSum: Util.money(Util.sum(act('CREDIT'), function (x) { return x.credit; })),
      pay: act('PAY').length, paySum: Util.money(Util.sum(act('PAY'), function (x) { return x.due; })),
      even: act('EVEN').length, payCheck: act('PAY_CHECK').length, partial: act('SAVE').length } };
  }

  /** orders: [{ hash, rows }] – כפי שחזרו מהתצוגה המקדימה. הזמנה שהשתנתה בינתיים מדולגת ומוחזרת ב-stale. */
  function apply(actor, p) {
    var sale = Sales.getOrThrow(Util.str(p.saleId, 64));
    Util.assert(Payments.linkMode(), 'STATE', 'הזנה מרוכזת אפשרית רק בתשלום בקישור (נדרים פלוס)');
    var list = Array.isArray(p.orders) ? p.orders : [];
    Util.assert(list.length > 0 && list.length <= 50, 'VALIDATION', 'אין מה לשמור');
    var res = { orders: 0, cartons: 0, saved: [], stale: [] };
    list.forEach(function (x) {
      var g = groupRows(sale.id, x && x.rows);
      Util.assert(g.length === 1, 'VALIDATION', 'כל פריט חייב להיות הזמנה אחת');
      var plan = planOrder(g[0].orderId, g[0].rows, p.finish === true);
      if (!plan.save || plan.hash !== Util.str(x.hash, 64)) { res.stale.push({ orderId: plan.orderId, name: plan.name }); return; }
      var rows = plan.rows.filter(function (r) { return r.state === 'OK'; }).map(function (r) { return { cartonId: r.cartonId, weightKg: r.weightKg }; });
      Weights.adminSave(actor, { orderId: plan.orderId, weights: rows, finish: plan.finish });
      if (plan.action === 'WAIT') Notify.weightsReady(Db.get('Orders', plan.orderId), sale);
      res.orders++; res.cartons += rows.length;
      rows.forEach(function (r) { res.saved.push(r.cartonId); });
    });
    if (res.orders) Audit.log(actor, 'WEIGHT_SHEET_SAVED', 'Sale', sale.id, { orders: res.orders, cartons: res.cartons }, null, sale.id);
    return res;
  }

  return { list: list, match: match, preview: preview, apply: apply };
})();
