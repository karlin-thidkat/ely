/**
 * מינימום קרטונים לתחנה (תחנה שיש בה עלות משלוח).
 *
 * SaleStations.minCartons – כמה קרטונים צריך בתחנה כדי שתתקיים בה חלוקה. ריק / 0 = ללא מינימום.
 * נספרים קרטונים בהזמנות מאושרות בלבד; מוצרים ביחידות (כבד) לא נחשבים קרטון.
 * הכול פעיל רק כש-stationMinEnabled מופעל בהגדרות (ברירת המחדל: כבוי).
 *   - stationMinWarnHours שעות לפני הסגירה: מייל אזהרה ללקוחות בתחנות שחסר בהן (פעם אחת למועד סגירה).
 *   - stationMinCheckHours שעות לפני הסגירה: בדיקה (פעם אחת).
 *       autoCancelStations כבוי (ברירת המחדל) – התראה למנהל, והמנהל מבטל מלשונית «תחנות» אחרי תצוגה מקדימה.
 *       autoCancelStations פעיל – ההזמנות בתחנה מתבטלות והתחנה נסגרת. אם האזהרה לא נשלחה (למשל מועד הסגירה הוקדם) – רק התראה.
 * תחנה שנסגרה כך מסומנת minClosedAt: היא לא פעילה במכירה הזו בלבד, ובהעתקה למכירה הבאה היא חוזרת להיות פעילה.
 */
var StationMin = (function () {
  var HOUR = 3600000;

  /** המתג הראשי בהגדרות. כבוי – המינימום שנרשם בתחנות נשמר, אבל לא משפיע על כלום. */
  function enabled() { return Settings.get('stationMinEnabled') === true; }
  function minOf(ss) { return enabled() ? Math.max(0, Number(ss && ss.minCartons) || 0) : 0; }

  /** מצב כל התחנות במכירה: { stationId: { orders, cartons, min, missing } }. */
  function status(saleId) {
    var cat = Orders.catalog(saleId), out = {};
    Sales.stations(saleId).forEach(function (s) { out[s.id] = { orders: 0, cartons: 0, min: minOf(s), missing: 0 }; });
    Db.where('Orders', function (o) { return o.saleId === saleId && o.status === 'CONFIRMED'; }).forEach(function (o) {
      var x = out[o.stationId];
      if (!x) return;
      x.orders++;
      (o.items || []).forEach(function (i) {
        var p = cat.prods[i.saleProductId];
        if (p && !Catalog.isUnit(p)) x.cartons += Number(i.qty) || 0;
      });
    });
    Object.keys(out).forEach(function (k) { out[k].missing = Math.max(0, out[k].min - out[k].cartons); });
    return out;
  }
  /** התחנות הפעילות שלא הגיעו למינימום. */
  function under(saleId) {
    var st = status(saleId);
    return Sales.stations(saleId).filter(function (s) { return s.active && st[s.id].missing > 0; })
      .map(function (s) { return { station: s, orders: st[s.id].orders, cartons: st[s.id].cartons, min: st[s.id].min, missing: st[s.id].missing }; });
  }
  function ordersAt(saleId, stationId) {
    return Db.where('Orders', function (o) { return o.saleId === saleId && o.status === 'CONFIRMED' && o.stationId === stationId; });
  }

  /** סגירת התחנה במכירה וביטול כל ההזמנות בה. קודם סוגרים – כדי שלא תיכנס הזמנה חדשה. */
  function cancelStation(actor, sale, x) {
    var list = ordersAt(sale.id, x.station.id);
    Db.update('SaleStations', x.station.id, { active: false, minClosedAt: Time.now() });
    list.forEach(function (o) { Orders.cancelStationMin(o, sale, actor, { name: x.station.name, min: x.min }); });
    Audit.log(actor, 'STATION_MIN_CANCELLED', 'SaleStation', x.station.id,
      { name: x.station.name, cartons: x.cartons, min: x.min, orders: list.map(function (o) { return o.id; }) }, null, sale.id);
    Sales.markDirty(sale.id);
    return list.length;
  }

  /** המנהל מבטל תחנה שלא הגיעה למינימום. dryRun – תצוגה מקדימה: מי יבוטל וכמה כל אחד שילם. */
  function adminCancel(actor, p) {
    var sale = Sales.getOrThrow(p.saleId);
    Util.assert(sale.status === 'OPEN' || sale.status === 'SCHEDULED' || sale.status === 'CLOSED', 'LOCKED', 'אפשר לבטל תחנה רק לפני פתיחת טבלאות המשקלים');
    var x = under(sale.id).filter(function (u) { return u.station.id === p.stationId; })[0];
    Util.assert(x, 'STATE', 'התחנה כבר הגיעה למינימום, או שהיא כבר סגורה');
    var list = ordersAt(sale.id, x.station.id).map(function (o) {
      return { orderId: o.id, customerName: Auth.orderCustomerName(o), phone: Auth.orderCustomerPhone(o), paid: Payments.chargedTotal(o.id) };
    });
    var out = { stationId: x.station.id, name: x.station.name, cartons: x.cartons, min: x.min, orders: list,
      paidTotal: Util.sum(list, function (r) { return r.paid; }), open: Sales.phase(sale) === 'open' };
    if (p.dryRun) return out;
    // מה שהמנהל ראה בתצוגה המקדימה הוא מה שמבוטל
    Util.assert(list.map(function (r) { return r.orderId; }).sort().join() === [].concat(p.orderIds || []).map(String).sort().join(),
      'STALE', 'ההזמנות בתחנה השתנו בינתיים. יש לפתוח שוב את התצוגה המקדימה.');
    cancelStation(actor, sale, x);
    return out;
  }

  /** משימה מתוזמנת: אזהרה ללקוחות, ואחר כך בדיקה – התראה למנהל או ביטול אוטומטי. */
  function tick() {
    if (!enabled()) return;
    var warnH = Math.max(0, Number(Settings.get('stationMinWarnHours')) || 0);
    var checkH = Math.max(0, Number(Settings.get('stationMinCheckHours')) || 0);
    var now = Time.now();
    Db.where('Sales', function (s) {
      return Sales.phase(s) === 'open' && (!s.stationWarnDone || !s.stationCheckDone) && now >= s.closeAt - Math.max(warnH, checkH) * HOUR;
    }).forEach(function (s) {
      Util.withLock(function () {
        var sale = Sales.get(s.id), checkTime = checkH > 0 && now >= sale.closeAt - checkH * HOUR;
        if (!sale.stationWarnDone && warnH > 0 && !checkTime && now >= sale.closeAt - warnH * HOUR) {
          under(sale.id).forEach(function (x) {
            ordersAt(sale.id, x.station.id).forEach(function (o) {
              Notify.stationMinWarning(o, sale, x, checkH > 0 ? sale.closeAt - checkH * HOUR : sale.closeAt);
            });
          });
          Db.update('Sales', sale.id, { stationWarnDone: true });
          sale = Sales.get(s.id);
        }
        if (!checkTime || sale.stationCheckDone) return;
        var list = under(sale.id);
        var auto = Settings.get('autoCancelStations') === true && (sale.stationWarnDone || !warnH);
        if (auto) {
          list.forEach(function (x) { cancelStation(Actor.system, sale, x); });
        }
        var shown = list.filter(function (x) { return x.orders > 0; });
        if (shown.length) {
          var names = shown.map(function (x) { return x.station.name + ' (' + x.cartons + ' מתוך ' + x.min + ' קרטונים, ' + x.orders + ' הזמנות)'; }).join(', ');
          Alerts.raise('STATION_MIN', auto
            ? 'במכירה "' + sale.name + '" בוטלו אוטומטית ההזמנות בתחנות שלא הגיעו למינימום: ' + names + '.'
            : 'במכירה "' + sale.name + '" יש תחנות שלא הגיעו למינימום: ' + names + '. שום הזמנה לא בוטלה. לביטול: במכירה, לשונית «תחנות», «ביטול ההזמנות בתחנה…».',
          'Sale', sale.id, { saleId: sale.id }, sale.id);
        }
        Db.update('Sales', sale.id, { stationWarnDone: true, stationCheckDone: true });
      });
    });
  }

  return { minOf: minOf, status: status, under: under, adminCancel: adminCancel, tick: tick };
})();
