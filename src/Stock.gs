/**
 * «מלאי ביד» לכל מוצר במכירה (מנהל) – למשל כבד שנשאר אחרי החלוקה.
 * - SaleProducts.stockQty: הכמות שנשארה. מוצר במשקל – בק"ג; מוצר ביחידות – ביחידות. ריק = לא עוקבים (אין הגבלה).
 * - יורד כשהמנהל מוסיף להזמנה שנסגרה (Orders.adminAddLocked) או בעסקת קופה; חוזר בהסרה / ביטול / החזר.
 * - כל תנועה נרשמת ביומן (STOCK_SET / STOCK_USED / STOCK_RETURNED) עם המכירה – זו גם ההיסטוריה שבמסך.
 */
var Stock = (function () {
  var ACTIONS = { STOCK_SET: 'עדכון ידני', STOCK_USED: 'ירד מהמלאי', STOCK_RETURNED: 'חזר למלאי' };

  function unitText(sp) { return Catalog.isUnit(sp) ? (sp.unitLabel || 'יחידות') : 'ק"ג'; }
  function round(n) { return Math.round(Number(n) * 1000) / 1000; }
  function tracked(sp) { return sp && sp.stockQty != null && sp.stockQty !== ''; }

  function list(saleId) {
    var sale = Sales.getOrThrow(Util.str(saleId, 64));
    var names = {};
    var products = Sales.products(sale.id).map(function (sp) {
      names[sp.id] = sp.name;
      return { id: sp.id, name: sp.name, active: sp.active, unit: Catalog.isUnit(sp), unitText: unitText(sp), stockQty: tracked(sp) ? round(sp.stockQty) : null };
    });
    var users = {};
    var history = Db.where('AuditLog', function (a) { return a.saleId === sale.id && ACTIONS[a.action]; })
      .sort(function (a, b) { return b.ts - a.ts; }).slice(0, 300).map(function (a) {
        var d = a.details || {};
        if (!(a.actorId in users)) { var u = Db.get('Customers', a.actorId); users[a.actorId] = u ? Auth.displayName(u) : ''; }
        return { at: a.ts, atText: Time.fmt(a.ts), action: a.action, actionLabel: ACTIONS[a.action], productName: d.name || names[d.saleProductId] || '',
          amount: d.amount, before: d.before, after: d.after, unitText: d.unitText || '', who: d.customerName || '', orderId: d.orderId || '', posRef: d.posRef || '',
          note: d.note || '', by: users[a.actorId] || '' };
      });
    return { saleId: sale.id, saleName: sale.name, products: products, history: history };
  }

  /** items: [{saleProductId, qty}] – qty ריק = הפסקת מעקב. */
  function set(actor, p) {
    var sale = Sales.getOrThrow(Util.str(p.saleId, 64));
    var items = Array.isArray(p.items) ? p.items.slice(0, 200) : [];
    Util.assert(items.length, 'VALIDATION', 'לא שונתה אף כמות');
    var note = Util.str(p.note, 200);
    var updates = [];
    items.forEach(function (it) {
      var sp = Db.get('SaleProducts', Util.str(it && it.saleProductId, 64));
      Util.assert(sp && sp.saleId === sale.id, 'VALIDATION', 'מוצר לא קיים במכירה');
      var raw = it.qty == null ? '' : String(it.qty).trim();
      var q = null;
      if (raw !== '') {
        q = Number(raw);
        Util.assert(isFinite(q) && q >= 0 && q <= 100000, 'VALIDATION', 'כמות לא תקינה עבור ' + sp.name);
        if (Catalog.isUnit(sp)) Util.assert(Math.floor(q) === q, 'VALIDATION', sp.name + ' נמכר ביחידות – יש להזין מספר שלם');
        q = round(q);
      }
      var before = tracked(sp) ? round(sp.stockQty) : null;
      if (before === q) return;
      updates.push({ sp: sp, before: before, after: q });
    });
    updates.forEach(function (u) {
      Db.update('SaleProducts', u.sp.id, { stockQty: u.after });
      Audit.log(actor, 'STOCK_SET', 'SaleProduct', u.sp.id, { saleProductId: u.sp.id, name: u.sp.name, before: u.before, after: u.after, unitText: unitText(u.sp), note: note }, null, sale.id);
    });
    return list(sale.id);
  }

  /**
   * needs: {saleProductId: כמות} – מוריד מהמלאי (רק מוצרים שעוקבים אחריהם). קודם בודק הכל, ורק אז כותב:
   * אם חסר מלאי – שגיאה ושום דבר לא נכתב. ctx: {orderId?, posRef?, customerName?}
   */
  function take(actor, saleId, needs, ctx, dryRun) {
    var rows = [];
    Object.keys(needs || {}).forEach(function (id) {
      var amt = round(needs[id]);
      if (!(amt > 0)) return;
      var sp = Db.get('SaleProducts', id);
      if (!tracked(sp)) return;
      var have = round(sp.stockQty);
      Util.assert(amt <= have + 0.0005, 'STOCK', 'אין מספיק מלאי של ' + sp.name + ': נשאר ' + have + ' ' + unitText(sp) + ', וביקשת ' + amt + ' ' + unitText(sp) +
        '. אפשר לעדכן את הכמות בלשונית «מלאי ביד» במכירה.');
      rows.push({ sp: sp, amt: amt, have: have });
    });
    if (!dryRun) rows.forEach(function (r) { move(actor, saleId, r.sp, -r.amt, 'STOCK_USED', ctx); });
  }
  /** החזרה למלאי (או תיקון בשני הכיוונים, בלי חסימה – למשל משקל בפועל שונה מהמרבי). */
  function adjust(actor, saleId, saleProductId, delta, ctx) {
    var sp = Db.get('SaleProducts', saleProductId);
    delta = round(delta);
    if (!tracked(sp) || !delta) return;
    move(actor, saleId, sp, delta, delta > 0 ? 'STOCK_RETURNED' : 'STOCK_USED', ctx);
  }
  function move(actor, saleId, sp, delta, action, ctx) {
    var before = round(sp.stockQty), after = round(before + delta);
    Db.update('SaleProducts', sp.id, { stockQty: after });
    ctx = ctx || {};
    Audit.log(actor, action, 'SaleProduct', sp.id, { saleProductId: sp.id, name: sp.name, amount: Math.abs(delta), before: before, after: after, unitText: unitText(sp),
      orderId: ctx.orderId || '', posRef: ctx.posRef || '', customerName: ctx.customerName || '', note: ctx.note || '' }, null, saleId);
  }
  /** מוצר הקטלוג (קופה) → המוצר במכירה. */
  function saleProductFor(saleId, productId) {
    return Db.first('SaleProducts', function (x) { return x.saleId === saleId && x.productId === productId; });
  }

  return { list: list, set: set, take: take, adjust: adjust, saleProductFor: saleProductFor };
})();
