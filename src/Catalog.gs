/**
 * קטלוג ראשי: סוגי קרטונים (עם משקל מרבי), מוצרים ומחירי בסיס, תחנות חלוקה.
 * מכירה חדשה נבנית מהקטלוג (אלא אם נבחרה במפורש מכירה להעתקה).
 */
var Catalog = (function () {
  function positive(v, label) {
    var n = Number(v);
    Util.assert(isFinite(n) && n > 0, 'VALIDATION', label + ' חייב להיות מספר חיובי');
    return n;
  }

  /** מוצר שנמכר ביחידות במחיר קבוע (למשל כבד) – ללא קרטון וללא שקילה. */
  function isUnit(p) { return !!p && p.soldBy === 'UNIT'; }
  /** המחיר המוצג/המשמש: ליחידה או לק"ג. */
  function priceOf(p) { return isUnit(p) ? p.unitPrice : p.pricePerKg; }
  /** שדות התמחור של מוצר לפי אופן המכירה (ק"ג בקרטונים / יחידות במחיר קבוע). */
  function pricing(p) {
    if (p.soldBy === 'UNIT') {
      return { soldBy: 'UNIT', unitPrice: Util.money(positive(p.unitPrice, 'מחיר ליחידה')), unitLabel: Util.str(p.unitLabel, 40), pricePerKg: null };
    }
    return { soldBy: 'KG', pricePerKg: Util.money(positive(p.pricePerKg, 'מחיר לק"ג')), unitPrice: null, unitLabel: '' };
  }

  function get() {
    var sortName = function (a, b) { return String(a.name).localeCompare(String(b.name), 'he'); };
    return {
      cartonTypes: Db.all('CartonTypes').sort(sortName),
      products: Db.all('Products').sort(function (a, b) { return (a.sortOrder || 0) - (b.sortOrder || 0) || sortName(a, b); }),
      stations: Db.all('Stations').sort(sortName),
      shapes: STATION_SHAPES
    };
  }

  function saveCartonType(actor, p) {
    var rec = {
      name: Util.str(p.name, 80),
      maxWeightKg: Util.kg(positive(p.maxWeightKg, 'משקל מרבי')),
      estWeightKg: p.estWeightKg === '' || p.estWeightKg == null ? null : Util.kg(positive(p.estWeightKg, 'משקל משוער')),
      active: p.active !== false
    };
    Util.assert(rec.name, 'VALIDATION', 'יש להזין שם לסוג הקרטון');
    if (rec.estWeightKg) Util.assert(rec.estWeightKg <= rec.maxWeightKg, 'VALIDATION', 'משקל משוער לא יכול לעלות על המשקל המרבי');
    var out = p.id ? Db.update('CartonTypes', Db.getOrThrow('CartonTypes', p.id).id, rec) : Db.insert('CartonTypes', rec);
    Audit.log(actor, p.id ? 'CARTON_TYPE_UPDATED' : 'CARTON_TYPE_CREATED', 'CartonType', out.id, rec);
    return out;
  }

  function saveProduct(actor, p) {
    var rec = {
      name: Util.str(p.name, 100),
      description: Util.str(p.description, 300),
      category: Util.str(p.category, 60),
      icon: Util.str(p.icon, 8),
      cartonTypeId: p.soldBy === 'UNIT' ? '' : Util.str(p.cartonTypeId, 64),
      active: p.active !== false,
      sortOrder: Number(p.sortOrder) || 0
    };
    Object.assign(rec, pricing(p));
    Util.assert(rec.name, 'VALIDATION', 'יש להזין שם מוצר');
    if (!isUnit(rec)) Util.assert(Db.get('CartonTypes', rec.cartonTypeId), 'VALIDATION', 'יש לבחור סוג קרטון');
    var out = p.id ? Db.update('Products', Db.getOrThrow('Products', p.id).id, rec) : Db.insert('Products', rec);
    Audit.log(actor, p.id ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED', 'Product', out.id, rec);
    return out;
  }

  /** מחיקת מוצר מהקטלוג. מכירות קיימות לא מושפעות – לכל מכירה עותק משלה של המוצר. */
  function deleteProduct(actor, id) {
    var row = Db.getOrThrow('Products', id, 'המוצר לא נמצא');
    Db.removeWhere('Products', function (r) { return r.id === id; });
    Audit.log(actor, 'PRODUCT_DELETED', 'Product', id, { name: row.name });
    return { deleted: true };
  }

  function saveStation(actor, p) {
    var rec = { name: Util.str(p.name, 80), address: Util.str(p.address, 200), notes: Util.str(p.notes, 300), active: p.active !== false };
    Util.assert(rec.name, 'VALIDATION', 'יש להזין שם תחנה');
    if (p.city !== undefined) rec.city = Util.str(p.city, 60);
    Sales.readDist(p, rec);
    var cur = p.id ? Db.getOrThrow('Stations', p.id) : null;
    if (p.shape !== undefined || !cur || !cur.shape) {
      rec.shape = rec.active ? Labels.pickShape(p.shape !== undefined ? p.shape : (cur && cur.shape),
        Db.where('Stations', function (s) { return s.active && (!cur || s.id !== cur.id); })) : Util.str(p.shape, 20);
    }
    var out = p.id ? Db.update('Stations', Db.getOrThrow('Stations', p.id).id, rec) : Db.insert('Stations', rec);
    Audit.log(actor, p.id ? 'STATION_UPDATED' : 'STATION_CREATED', 'Station', out.id, rec);
    return out;
  }

  /** קביעת העיר לכמה תחנות יחד (לשונית «תזכורות»). p.cities = { stationId: עיר }. שאר פרטי התחנה לא משתנים. */
  function saveCities(actor, p) {
    var m = p.cities && typeof p.cities === 'object' ? p.cities : {}, ids = Object.keys(m).slice(0, 500);
    ids.forEach(function (id) { Db.getOrThrow('Stations', id); });
    var done = ids.filter(function (id) {
      var city = Util.str(m[id], 60), was = Db.get('Stations', id);
      if ((was.city || '') === city) return false;
      Db.update('Stations', id, { city: city });
      return true;
    });
    if (done.length) Audit.log(actor, 'STATION_CITIES_UPDATED', 'Station', '', { stations: done.length });
    return { updated: done.length };
  }

  return { get: get, saveCities: saveCities, saveCartonType: saveCartonType, saveProduct: saveProduct, deleteProduct: deleteProduct, saveStation: saveStation, positive: positive, isUnit: isUnit, priceOf: priceOf, pricing: pricing };
})();
