/**
 * ניהול מכירות: יצירה (מהקטלוג, או העתקה ממכירה שנבחרה), עריכה, פרסום, פתיחה, סגירה
 * (אוטומטית או ידנית), פתיחת טבלאות משקלים והשלמה.
 *
 * מחזור חיים: DRAFT → SCHEDULED → OPEN → CLOSED → WEIGHTS_OPEN → COMPLETED
 */
var SALE_STATUS_LABELS = {
  DRAFT: 'בהכנה', SCHEDULED: 'מתוזמנת', OPEN: 'פתוחה', CLOSED: 'סגורה',
  WEIGHTS_OPEN: 'עדכון משקלים', COMPLETED: 'הושלמה'
};
var SALE_PHASE_LABELS = {
  draft: 'בהכנה', upcoming: 'טרם נפתחה', open: 'פתוחה להזמנות', closed: 'סגורה',
  weights: 'עדכון משקלים', completed: 'הושלמה'
};

var Sales = (function () {
  function get(id) { return Db.get('Sales', id); }
  function getOrThrow(id) { return Db.getOrThrow('Sales', id, 'המכירה לא נמצאה'); }

  /** שלב אפקטיבי לפי הזמן הנוכחי – גם אם המשימה המתוזמנת טרם רצה. */
  function phase(s, now) {
    now = now || Time.now();
    switch (s.status) {
      case 'DRAFT': return 'draft';
      case 'SCHEDULED':
      case 'OPEN':
        if (now < s.openAt) return s.status === 'OPEN' ? 'open' : 'upcoming';
        return now < s.closeAt ? 'open' : 'closed';
      case 'CLOSED': return 'closed';
      case 'WEIGHTS_OPEN': return 'weights';
      case 'COMPLETED': return 'completed';
    }
    return 'unknown';
  }
  function beforeOpen(s) { var ph = phase(s); return ph === 'draft' || ph === 'upcoming'; }

  function cartonTypes(saleId) { return Db.where('SaleCartonTypes', function (r) { return r.saleId === saleId; }); }
  function products(saleId) {
    return Db.where('SaleProducts', function (r) { return r.saleId === saleId; })
      .sort(function (a, b) { return (a.sortOrder || 0) - (b.sortOrder || 0) || String(a.name).localeCompare(String(b.name), 'he'); });
  }
  function stations(saleId) { return Db.where('SaleStations', function (r) { return r.saleId === saleId; }); }

  function validateDates(openAt, closeAt) {
    Util.assert(openAt && closeAt, 'VALIDATION', 'יש להגדיר מועד פתיחה ומועד סגירה');
    Util.assert(openAt < closeAt, 'VALIDATION', 'מועד הסגירה חייב להיות אחרי מועד הפתיחה');
  }

  /** CARD – כרטיס שמור וחיוב אחרי השקילה (Cards.gs). ריק – השיטה הרגילה לפי ההגדרות. */
  function payMode(v) {
    if (v !== 'CARD') return '';
    Util.assert(Cards.enabled(), 'STATE', 'חיוב אחרי השקילה בכרטיס שמור עוד לא הופעל');
    return 'CARD';
  }
  function create(actor, p) {
    var name = Util.str(p.name, 100);
    Util.assert(name, 'VALIDATION', 'יש להזין שם למכירה');
    var openAt = Time.fromInput(p.openAt), closeAt = Time.fromInput(p.closeAt);
    validateDates(openAt, closeAt);
    // ברירת מחדל: הכל מהקטלוג (מוצרים פעילים, מחירים, קרטונים ותחנות). העתקה ממכירה – רק אם נבחרה במפורש.
    var src = p.copyFromSaleId ? getOrThrow(p.copyFromSaleId) : null;
    var fee = (p.orderFee !== undefined && p.orderFee !== '' && p.orderFee !== null) ? Number(p.orderFee)
      : (src ? src.orderFee : Settings.get('defaultOrderFee'));
    Util.assert(isFinite(fee) && fee >= 0, 'VALIDATION', 'דמי הזמנה לא תקינים');
    var sale = Db.insert('Sales', {
      name: name, status: 'DRAFT', openAt: openAt, closeAt: closeAt,
      distributionAt: Time.fromInput(p.distributionAt), orderFee: Util.money(fee), priceVersion: 1,
      payMode: payMode(p.payMode), reportDirty: true, copiedFromSaleId: src ? src.id : '', notes: Util.str(p.notes, 500)
    });
    if (src) copyFromSale(src.id, sale.id); else copyFromCatalog(sale.id);
    Audit.log(actor, 'SALE_CREATED', 'Sale', sale.id, { name: name, copiedFrom: src ? src.id : 'catalog' }, null, sale.id);
    return sale;
  }

  function copyFromSale(fromId, toId) {
    var map = {};
    Db.insertMany('SaleCartonTypes', cartonTypes(fromId).map(function (c) {
      var nid = Util.id('sct'); map[c.id] = nid;
      return { id: nid, saleId: toId, cartonTypeId: c.cartonTypeId, name: c.name, maxWeightKg: c.maxWeightKg, estWeightKg: c.estWeightKg, active: c.active };
    }));
    Db.insertMany('SaleProducts', products(fromId).map(function (p) {
      return { saleId: toId, productId: p.productId, name: p.name, description: p.description, category: p.category, icon: p.icon, saleCartonTypeId: map[p.saleCartonTypeId] || '', pricePerKg: p.pricePerKg, active: p.active, sortOrder: p.sortOrder,
        soldBy: p.soldBy || 'KG', unitPrice: p.unitPrice, unitLabel: p.unitLabel || '' };
    }));
    Db.insertMany('SaleStations', stations(fromId).map(function (s) {
      return { saleId: toId, stationId: s.stationId, name: s.name, address: s.address, notes: s.notes, active: s.active || !!s.minClosedAt, shape: s.shape || '', distDelayDays: s.distDelayDays || 0, distTime: s.distTime || '', minCartons: s.minCartons || 0 };
    }));
  }
  function copyFromCatalog(toId) {
    var map = {};
    Db.insertMany('SaleCartonTypes', Db.where('CartonTypes', function (c) { return c.active; }).map(function (c) {
      var nid = Util.id('sct'); map[c.id] = nid;
      return { id: nid, saleId: toId, cartonTypeId: c.id, name: c.name, maxWeightKg: c.maxWeightKg, estWeightKg: c.estWeightKg, active: true };
    }));
    Db.insertMany('SaleProducts', Db.where('Products', function (p) { return p.active && (map[p.cartonTypeId] || Catalog.isUnit(p)); }).map(function (p) {
      return { saleId: toId, productId: p.id, name: p.name, description: p.description, category: p.category, icon: p.icon, saleCartonTypeId: map[p.cartonTypeId] || '', pricePerKg: p.pricePerKg, active: true, sortOrder: p.sortOrder,
        soldBy: p.soldBy || 'KG', unitPrice: p.unitPrice, unitLabel: p.unitLabel || '' };
    }));
    Db.insertMany('SaleStations', Db.where('Stations', function (s) { return s.active; }).map(function (s) {
      return { saleId: toId, stationId: s.id, name: s.name, address: s.address, notes: s.notes, active: true, shape: s.shape || '', distDelayDays: s.distDelayDays || 0, distTime: s.distTime || '', minCartons: s.minCartons || 0 };
    }));
  }

  /** טעינה מחדש של מוצרים, קרטונים ותחנות מהקטלוג – רק לפני פתיחה ורק כשאין הזמנות (גם לא טיוטות). */
  function reloadFromCatalog(actor, saleId) {
    var s = getOrThrow(saleId);
    Util.assert(beforeOpen(s), 'LOCKED', 'ניתן לטעון מהקטלוג רק לפני פתיחת המכירה');
    Util.assert(!Db.first('Orders', function (o) { return o.saleId === saleId; }), 'LOCKED', 'כבר יש הזמנות במכירה – לא ניתן לטעון אותה מחדש מהקטלוג');
    var mine = function (r) { return r.saleId === saleId; };
    Db.removeWhere('SaleProducts', mine);
    Db.removeWhere('SaleCartonTypes', mine);
    Db.removeWhere('SaleStations', mine);
    copyFromCatalog(saleId);
    Db.update('Sales', saleId, { copiedFromSaleId: '' });
    Audit.log(actor, 'SALE_RELOADED_FROM_CATALOG', 'Sale', saleId, {}, null, saleId);
    markDirty(saleId);
  }

  /** מחיקת מוצר מהמכירה – רק אם אף הזמנה (כולל טיוטות ומבוטלות) לא כוללת אותו; אחרת מסתירים אותו. */
  function deleteProduct(actor, saleId, saleProductId) {
    var s = getOrThrow(saleId);
    Util.assert(['weights', 'completed'].indexOf(phase(s)) < 0, 'LOCKED', 'לא ניתן למחוק מוצרים לאחר פתיחת טבלאות המשקלים');
    var row = Db.getOrThrow('SaleProducts', saleProductId, 'המוצר לא נמצא');
    Util.assert(row.saleId === saleId, 'FORBIDDEN', 'אין הרשאה');
    var has = function (list) { return (list || []).some(function (i) { return i.saleProductId === saleProductId; }); };
    var used = Db.first('Orders', function (o) { return o.saleId === saleId && (has(o.items) || has(o.draftItems)); }) ||
      Db.first('OrderCartons', function (c) { return c.saleProductId === saleProductId; });
    Util.assert(!used, 'LOCKED', 'המוצר כבר נמצא בהזמנות או בסלים של לקוחות – לא ניתן למחוק אותו. כדי שלא יוצג יותר, יש לבטל את «זמין להזמנה».');
    Db.removeWhere('SaleProducts', function (r) { return r.id === saleProductId; });
    Audit.log(actor, 'SALE_PRODUCT_DELETED', 'SaleProduct', saleProductId, { name: row.name }, null, saleId);
    markDirty(saleId);
  }

  function update(actor, saleId, p) {
    var s = getOrThrow(saleId);
    var ph = phase(s);
    Util.assert(ph !== 'completed', 'LOCKED', 'מכירה שהושלמה אינה ניתנת לעריכה');
    var patch = {};
    if (p.name !== undefined) { patch.name = Util.str(p.name, 100); Util.assert(patch.name, 'VALIDATION', 'יש להזין שם'); }
    if (p.notes !== undefined) patch.notes = Util.str(p.notes, 500);
    if (p.distributionAt !== undefined) patch.distributionAt = Time.fromInput(p.distributionAt);
    if (p.openAt !== undefined && Time.fromInput(p.openAt) !== s.openAt) {
      Util.assert(ph === 'draft' || ph === 'upcoming', 'LOCKED', 'לא ניתן לשנות מועד פתיחה לאחר שהמכירה נפתחה');
      patch.openAt = Time.fromInput(p.openAt);
    }
    if (p.closeAt !== undefined && Time.fromInput(p.closeAt) !== s.closeAt) {
      Util.assert(['DRAFT', 'SCHEDULED', 'OPEN'].indexOf(s.status) >= 0 && ph !== 'closed', 'LOCKED', 'לא ניתן לשנות מועד סגירה למכירה סגורה');
      patch.closeAt = Time.fromInput(p.closeAt);
      patch.closingReminderDone = false;
      patch.stationWarnDone = false; patch.stationCheckDone = false;
    }
    if (p.payMode !== undefined && p.payMode !== (s.payMode || '')) {
      Util.assert(ph === 'draft' || ph === 'upcoming', 'LOCKED', 'לא ניתן לשנות את שיטת התשלום לאחר פתיחת המכירה');
      patch.payMode = payMode(p.payMode);
    }
    if (p.orderFee !== undefined && Util.money(p.orderFee) !== s.orderFee) {
      Util.assert(ph === 'draft' || ph === 'upcoming', 'LOCKED', 'לא ניתן לשנות דמי הזמנה לאחר פתיחת המכירה');
      var fee = Number(p.orderFee);
      Util.assert(isFinite(fee) && fee >= 0, 'VALIDATION', 'דמי הזמנה לא תקינים');
      patch.orderFee = Util.money(fee);
    }
    validateDates(patch.openAt || s.openAt, patch.closeAt || s.closeAt);
    patch.reportDirty = true;
    var out = Db.update('Sales', s.id, patch);
    Audit.log(actor, 'SALE_UPDATED', 'Sale', s.id, patch, null, s.id);
    return out;
  }

  function saveCartonType(actor, saleId, p) {
    var s = getOrThrow(saleId);
    var row = p.id ? Db.getOrThrow('SaleCartonTypes', p.id) : null;
    if (row) Util.assert(row.saleId === saleId, 'FORBIDDEN', 'אין הרשאה');
    var before = beforeOpen(s);
    var rec = { name: Util.str(p.name, 80), active: p.active !== false };
    Util.assert(rec.name, 'VALIDATION', 'יש להזין שם לסוג הקרטון');
    var maxW = Util.kg(Catalog.positive(p.maxWeightKg, 'משקל מרבי'));
    var estW = (p.estWeightKg === '' || p.estWeightKg == null) ? null : Util.kg(Catalog.positive(p.estWeightKg, 'משקל משוער'));
    if (estW) Util.assert(estW <= maxW, 'VALIDATION', 'משקל משוער לא יכול לעלות על המשקל המרבי');
    if (row && !before && (maxW !== row.maxWeightKg || estW !== row.estWeightKg)) {
      throw new AppError('LOCKED', 'המשקל המרבי ניתן לשינוי רק לפני פתיחת המכירה');
    }
    Util.assert(['weights', 'completed'].indexOf(phase(s)) < 0, 'LOCKED', 'לא ניתן לערוך קרטונים בשלב זה');
    rec.maxWeightKg = maxW; rec.estWeightKg = estW;
    var out;
    if (row) out = Db.update('SaleCartonTypes', row.id, rec);
    else {
      rec.saleId = saleId;
      rec.cartonTypeId = Util.str(p.cartonTypeId, 64);
      out = Db.insert('SaleCartonTypes', rec);
    }
    markDirty(saleId);
    Audit.log(actor, row ? 'SALE_CARTON_UPDATED' : 'SALE_CARTON_CREATED', 'SaleCartonType', out.id, rec, null, saleId);
    return out;
  }

  function saveProduct(actor, saleId, p) {
    var s = getOrThrow(saleId);
    var ph = phase(s);
    Util.assert(['weights', 'completed'].indexOf(ph) < 0, 'LOCKED', 'לא ניתן לשנות מוצרים ומחירים לאחר פתיחת טבלאות המשקלים');
    var row = p.id ? Db.getOrThrow('SaleProducts', p.id) : null;
    if (row) Util.assert(row.saleId === saleId, 'FORBIDDEN', 'אין הרשאה');
    var unit = p.soldBy === 'UNIT';
    var ct = unit ? null : Db.get('SaleCartonTypes', p.saleCartonTypeId);
    if (!unit) Util.assert(ct && ct.saleId === saleId, 'VALIDATION', 'יש לבחור סוג קרטון');
    var rec = {
      name: Util.str(p.name, 100), description: Util.str(p.description, 300), category: Util.str(p.category, 60), icon: Util.str(p.icon, 8), saleCartonTypeId: ct ? ct.id : '',
      active: p.active !== false, sortOrder: Number(p.sortOrder) || 0
    };
    Object.assign(rec, Catalog.pricing(p));
    Util.assert(rec.name, 'VALIDATION', 'יש להזין שם מוצר');
    if (row && !beforeOpen(s) && (row.saleCartonTypeId !== rec.saleCartonTypeId || (row.soldBy || 'KG') !== rec.soldBy)) {
      throw new AppError('LOCKED', 'לא ניתן לשנות סוג קרטון או אופן מכירה (קרטונים/יחידות) של מוצר לאחר פתיחת המכירה');
    }
    var out;
    var priceChanged = row && Catalog.priceOf(row) !== Catalog.priceOf(rec);
    if (row) out = Db.update('SaleProducts', row.id, rec);
    else { rec.saleId = saleId; rec.productId = Util.str(p.productId, 64); out = Db.insert('SaleProducts', rec); }
    Audit.log(actor, row ? 'SALE_PRODUCT_UPDATED' : 'SALE_PRODUCT_CREATED', 'SaleProduct', out.id,
      { name: rec.name, soldBy: rec.soldBy, price: Catalog.priceOf(rec), oldPrice: row ? Catalog.priceOf(row) : null, active: rec.active }, null, saleId);
    if (priceChanged) {
      Db.update('Sales', saleId, { priceVersion: (s.priceVersion || 1) + 1 });
      if (ph === 'open' || ph === 'closed') Notify.priceChanged(getOrThrow(saleId), [out.id]);
    }
    markDirty(saleId);
    return out;
  }

  function addFromCatalog(actor, saleId, productId) {
    var s = getOrThrow(saleId);
    Util.assert(['draft', 'upcoming', 'open'].indexOf(phase(s)) >= 0, 'LOCKED', 'לא ניתן להוסיף מוצרים בשלב זה');
    var prod = Db.getOrThrow('Products', productId, 'המוצר לא נמצא');
    var unit = Catalog.isUnit(prod);
    var ct = unit ? null : Db.first('SaleCartonTypes', function (c) { return c.saleId === saleId && c.cartonTypeId === prod.cartonTypeId; });
    if (!ct && !unit) {
      var master = Db.getOrThrow('CartonTypes', prod.cartonTypeId);
      ct = Db.insert('SaleCartonTypes', { saleId: saleId, cartonTypeId: master.id, name: master.name, maxWeightKg: master.maxWeightKg, estWeightKg: master.estWeightKg, active: true });
    }
    var out = Db.insert('SaleProducts', { saleId: saleId, productId: prod.id, name: prod.name, description: prod.description, category: prod.category, icon: prod.icon, saleCartonTypeId: ct ? ct.id : '', pricePerKg: prod.pricePerKg, active: true, sortOrder: prod.sortOrder,
      soldBy: prod.soldBy || 'KG', unitPrice: prod.unitPrice, unitLabel: prod.unitLabel || '' });
    Audit.log(actor, 'SALE_PRODUCT_CREATED', 'SaleProduct', out.id, { fromCatalog: prod.id }, null, saleId);
    markDirty(saleId);
    return out;
  }

  function saveStation(actor, saleId, p) {
    var s = getOrThrow(saleId);
    Util.assert(phase(s) !== 'completed', 'LOCKED', 'המכירה הושלמה');
    var row = p.id ? Db.getOrThrow('SaleStations', p.id) : null;
    if (row) Util.assert(row.saleId === saleId, 'FORBIDDEN', 'אין הרשאה');
    var rec = { name: Util.str(p.name, 80), address: Util.str(p.address, 200), notes: Util.str(p.notes, 300), active: p.active !== false };
    Util.assert(rec.name, 'VALIDATION', 'יש להזין שם תחנה');
    readDist(p, rec);
    if (rec.active) rec.minClosedAt = 0;   // המנהל פתח מחדש תחנה שנסגרה בגלל המינימום
    if (p.shape !== undefined) {
      var others = stations(saleId).filter(function (x) { return x.active && (!row || x.id !== row.id); })
        .map(function (x) { return { name: x.name, shape: Labels.saleStationShape(x) }; });
      rec.shape = rec.active ? Labels.pickShape(p.shape, others) : Util.str(p.shape, 20);
    }
    var out;
    if (row) out = Db.update('SaleStations', row.id, rec);
    else { rec.saleId = saleId; rec.stationId = Util.str(p.stationId, 64); out = Db.insert('SaleStations', rec); }
    Audit.log(actor, row ? 'SALE_STATION_UPDATED' : 'SALE_STATION_CREATED', 'SaleStation', out.id, rec, null, saleId);
    markDirty(saleId);
    return out;
  }

  function validateReady(s) {
    validateDates(s.openAt, s.closeAt);
    Util.assert(s.closeAt > Time.now(), 'VALIDATION', 'מועד הסגירה כבר עבר');
    var cts = {};
    cartonTypes(s.id).forEach(function (c) { cts[c.id] = c; });
    var prods = products(s.id).filter(function (p) { return p.active; });
    Util.assert(prods.length, 'VALIDATION', 'אין מוצרים פעילים במכירה');
    prods.forEach(function (p) {
      if (Catalog.isUnit(p)) { Util.assert(p.unitPrice > 0, 'VALIDATION', 'למוצר "' + p.name + '" אין מחיר ליחידה'); return; }
      var ct = cts[p.saleCartonTypeId];
      Util.assert(ct && ct.maxWeightKg > 0, 'VALIDATION', 'למוצר "' + p.name + '" אין סוג קרטון עם משקל מרבי');
      Util.assert(p.pricePerKg > 0, 'VALIDATION', 'למוצר "' + p.name + '" אין מחיר');
    });
    Util.assert(stations(s.id).some(function (x) { return x.active; }), 'VALIDATION', 'אין תחנות חלוקה פעילות');
  }

  function publish(actor, saleId) {
    var s = getOrThrow(saleId);
    Util.assert(s.status === 'DRAFT', 'STATE', 'ניתן לפרסם רק מכירה בהכנה');
    validateReady(s);
    var status = s.openAt <= Time.now() ? 'OPEN' : 'SCHEDULED';
    var out = Db.update('Sales', s.id, { status: status, reportDirty: true });
    Audit.log(actor, 'SALE_PUBLISHED', 'Sale', s.id, { status: status }, null, s.id);
    return out;
  }

  function openNow(actor, saleId) {
    var s = getOrThrow(saleId);
    Util.assert(s.status === 'DRAFT' || s.status === 'SCHEDULED', 'STATE', 'המכירה אינה במצב שמאפשר פתיחה');
    validateReady(s);
    var out = Db.update('Sales', s.id, { status: 'OPEN', openAt: Math.min(s.openAt, Time.now()), reportDirty: true });
    Audit.log(actor, 'SALE_OPENED', 'Sale', s.id, { manual: true }, null, s.id);
    Notify.saleOpened(out);
    return out;
  }

  /** סגירת מכירה – אוטומטית במועד הסגירה או ידנית (חלה מיד). אידמפוטנטי. */
  function close(saleId, actor, at) {
    var s = getOrThrow(saleId);
    if (['CLOSED', 'WEIGHTS_OPEN', 'COMPLETED'].indexOf(s.status) >= 0) return s;
    Util.assert(s.status === 'SCHEDULED' || s.status === 'OPEN', 'STATE', 'לא ניתן לסגור מכירה שלא פורסמה');
    at = at || Time.now();
    var out = Db.update('Sales', s.id, {
      status: 'CLOSED', closedAt: at, closedBy: actor.id,
      weightsOpenAt: Time.atDay(at, 1, Settings.get('weightsOpenTime')),
      reportDirty: true
    });
    var drafts = Db.where('Orders', function (o) { return o.saleId === s.id && o.status === 'DRAFT'; }).length;
    Audit.log(actor, 'SALE_CLOSED', 'Sale', s.id, { at: at, manual: actor.id !== 'system', unconfirmedDraftsKept: drafts }, null, s.id);
    return out;
  }

  /**
   * הארכת ההזמנות (מנהל): מכירה שנסגרה להזמנות – וטבלאות המשקלים טרם נפתחו – חוזרת להיות פתוחה עד המועד החדש.
   * הזמנות וטיוטות נשמרות כמות שהן; לקוחות יכולים שוב להזמין, לערוך ולאשר. תזכורת הסגירה לא נשלחת שוב.
   */
  function reopen(actor, saleId, p) {
    var s = getOrThrow(saleId);
    Util.assert(['SCHEDULED', 'OPEN', 'CLOSED'].indexOf(s.status) >= 0 && phase(s) === 'closed', 'LOCKED',
      'ניתן להאריך רק מכירה שנסגרה להזמנות ועוד לא נפתחו בה טבלאות המשקלים');
    var closeAt = Time.fromInput(p && p.closeAt);
    Util.assert(closeAt && closeAt > Time.now() + 60000, 'VALIDATION', 'מועד הסגירה החדש חייב להיות בעתיד');
    validateDates(s.openAt, closeAt);
    var out = Db.update('Sales', s.id, {
      status: 'OPEN', closeAt: closeAt, closedAt: 0, closedBy: '', weightsOpenAt: 0, closingReminderDone: true, stationWarnDone: true, stationCheckDone: true, reportDirty: true
    });
    Audit.log(actor, 'SALE_REOPENED', 'Sale', s.id, { previousCloseAt: s.closeAt, closedAt: s.closedAt || null, closeAt: closeAt }, null, s.id);
    return out;
  }

  /**
   * פתיחת טבלאות המשקלים לכל ההזמנות המאושרות בבת אחת.
   * נפתח אוטומטית ביום שאחרי הסגירה; המנהל יכול גם לפתוח מוקדם.
   * התזכורת (היום השלישי) וחיוב ברירת המחדל (היום הרביעי) נספרים ממועד הפתיחה.
   */
  function openWeights(saleId, actor, at) {
    var s = getOrThrow(saleId);
    if (s.status === 'WEIGHTS_OPEN' || s.status === 'COMPLETED') return s;
    Util.assert(s.status === 'CLOSED', 'STATE', 'ניתן לפתוח טבלאות משקלים רק לאחר סגירת המכירה');
    at = at || Time.now();
    var out = Db.update('Sales', s.id, {
      status: 'WEIGHTS_OPEN', weightsOpenedAt: at,
      weightsReminderAt: Time.atDay(at, Number(Settings.get('weightsReminderDayOffset')), Settings.get('weightsReminderTime')),
      defaultChargeAt: Time.atDay(at, Number(Settings.get('defaultChargeDayOffset')), Settings.get('defaultChargeTime')),
      weightsReminderDone: false, defaultChargeDone: false, reportDirty: true
    });
    var orders = Db.where('Orders', function (o) { return o.saleId === s.id && o.status === 'CONFIRMED' && !o.weightsStatus; });
    Db.updateMany('Orders', orders.map(function (o) { return { id: o.id, patch: { weightsStatus: 'OPEN' } }; }));
    orders.forEach(function (o) { Notify.weightsOpened(o, out); });
    Audit.log(actor, 'WEIGHTS_OPENED', 'Sale', s.id, { orders: orders.length, manual: actor.id !== 'system', defaultChargeAt: out.defaultChargeAt }, null, s.id);
    return out;
  }

  function complete(actor, saleId) {
    var s = getOrThrow(saleId);
    Util.assert(s.status === 'WEIGHTS_OPEN', 'STATE', 'ניתן להשלים רק מכירה בשלב עדכון משקלים');
    var open = Db.where('Orders', function (o) { return o.saleId === s.id && o.status === 'CONFIRMED' && (o.weightsStatus === 'OPEN' || (o.paymentStatus !== 'CHARGED' && o.paymentStatus !== 'CARRIED')); });
    Util.assert(!open.length, 'STATE', 'יש ' + open.length + ' הזמנות שטרם חויבו במלואן');
    var out = Db.update('Sales', s.id, { status: 'COMPLETED', reportDirty: true });
    Audit.log(actor, 'SALE_COMPLETED', 'Sale', s.id, null, null, s.id);
    return out;
  }

  function markDirty(saleId) {
    var s = get(saleId);
    if (s && !s.reportDirty) Db.update('Sales', saleId, { reportDirty: true });
  }

  /** שדות החלוקה בתחנה מטופס: מספר ימים אחרי המועד הכללי (0–14) ושעה (HH:MM, או ריק = אותה שעה). */
  function readDist(p, rec) {
    if (p.distDelayDays !== undefined) {
      var d = p.distDelayDays === '' || p.distDelayDays == null ? 0 : Number(p.distDelayDays);
      Util.assert(isFinite(d) && d >= 0 && d <= 14 && Math.floor(d) === d, 'VALIDATION', 'מספר הימים לחלוקה בתחנה צריך להיות 0 עד 14');
      rec.distDelayDays = d;
    }
    if (p.distTime !== undefined) {
      var t = Util.str(p.distTime, 5);
      if (t) { var x = Time.hhmm(t); t = ('0' + x.h).slice(-2) + ':' + ('0' + x.m).slice(-2); }
      rec.distTime = t;
    }
    if (p.minCartons !== undefined) {
      var mn = p.minCartons === '' || p.minCartons == null ? 0 : Number(p.minCartons);
      Util.assert(isFinite(mn) && mn >= 0 && mn <= 1000 && Math.floor(mn) === mn, 'VALIDATION', 'מינימום הקרטונים בתחנה צריך להיות מספר שלם (ריק = ללא מינימום)');
      rec.minCartons = mn;
    }
    return rec;
  }
  /** מועד החלוקה בתחנה: המועד הכללי של המכירה, או – לתחנה עם עיכוב/שעה משלה – אותו יום + ימים, בשעה של התחנה. */
  function stationDistributionAt(sale, ss) {
    var base = sale && sale.distributionAt;
    if (!base) return null;
    var days = ss ? Number(ss.distDelayDays) || 0 : 0, t = ss ? ss.distTime || '' : '';
    if (!days && !t) return base;
    return Time.atDay(base, days, t || Time.format(base, 'HH:mm'));
  }
  function summary(s) {
    var ph = phase(s);
    return {
      id: s.id, name: s.name, status: s.status, statusLabel: SALE_STATUS_LABELS[s.status], phase: ph, phaseLabel: SALE_PHASE_LABELS[ph],
      openAt: s.openAt, closeAt: s.closeAt, distributionAt: s.distributionAt,
      openAtText: Time.fmtLong(s.openAt), closeAtText: Time.fmtLong(s.closeAt), distributionAtText: Time.fmtLong(s.distributionAt),
      orderFee: s.orderFee, priceVersion: s.priceVersion, payMode: s.payMode || '',
      weightsOpenAtText: Time.fmtLong(s.weightsOpenAt), weightsOpenedAtText: Time.fmtLong(s.weightsOpenedAt),
      weightsReminderAtText: Time.fmtLong(s.weightsReminderAt), defaultChargeAtText: Time.fmtLong(Weights.defaultChargeAt(s))
    };
  }

  /** תצוגת מנהל מלאה של מכירה. */
  function adminView(saleId) {
    var s = getOrThrow(saleId);
    var orders = Db.where('Orders', function (o) { return o.saleId === saleId; });
    var count = function (st) { return orders.filter(function (o) { return o.status === st; }).length; };
    var sum = summary(s);
    sum.input = { openAt: Time.toInput(s.openAt), closeAt: Time.toInput(s.closeAt), distributionAt: Time.toInput(s.distributionAt) };
    sum.notes = s.notes;
    sum.reportUrl = s.reportFileId ? 'https://docs.google.com/spreadsheets/d/' + s.reportFileId + '/edit' : '';
    sum.reportBuiltAtText = Time.fmt(s.reportBuiltAt);
    sum.closedAtText = Time.fmt(s.closedAt);
    var out = {
      sale: sum,
      cartonTypes: cartonTypes(saleId),
      products: products(saleId),
      stations: (function () {
        var st = StationMin.status(saleId);
        return stations(saleId).map(function (x) { x.shape = Labels.saleStationShape(x); x.orders = st[x.id].orders; x.cartons = st[x.id].cartons; x.missing = st[x.id].missing; x.minActive = st[x.id].min; return x; });
      })(),
      shapes: STATION_SHAPES,
      counts: {
        confirmed: count('CONFIRMED'), drafts: count('DRAFT'), cancelled: count('CANCELLED'),
        weightsOpen: orders.filter(function (o) { return o.weightsStatus === 'OPEN'; }).length,
        weightsDone: orders.filter(function (o) { return o.weightsStatus === 'FINISHED' || o.weightsStatus === 'DEFAULTED'; }).length,
        cardOpen: orders.filter(function (o) { return o.status === 'CONFIRMED' && ['CARD_READY', 'CARD_DECLINED', 'CARD_UNSURE'].indexOf(o.paymentStatus) >= 0; }).length,
        chargeFailed: orders.filter(function (o) { return o.paymentStatus === 'CHARGE_FAILED'; }).length,
        awaitingPayment: orders.filter(function (o) { return o.status === 'CONFIRMED' && o.paymentStatus === 'AWAITING_PAYMENT'; }).length,
        paymentCheck: orders.filter(function (o) { return o.status === 'CONFIRMED' && o.paymentStatus === 'PAYMENT_CHECK'; }).length,
        // הזמנות בשלב המשקלים שחסר בהן משקל בפועל לקרטון אחד לפחות (המנהל יכול להשלים)
        missingWeights: (function () { var m = Weights.missingBySale(saleId); return Object.keys(m).filter(function (k) { return m[k] > 0; }).length; })(),
        disputes: Object.keys(Weights.disputesBySale(saleId)).length,   // לקוחות שדיווחו שמשקל לא תואם
        // גבייה מראש: הזמנות מאושרות לפני השקילה בלי תשלום רשום (וגם בלי זיכוי) – כדאי להשוות לנדרים פלוס לפני פתיחת המשקלים
        noPrepay: Payments.prepayMode() ? orders.filter(function (o) { return o.status === 'CONFIRMED' && o.finalAmount == null && o.paymentStatus === 'AWAITING_PAYMENT' && !(Payments.chargedTotal(o.id) > 0) && !(o.creditApplied > 0); }).length : 0
      },
      canEditMaxWeight: beforeOpen(s)
    };
    out.openMail = s.openMail || null;   // המודעה שמצורפת למייל הפתיחה
    out.arrived = Arrived.kinds(saleId);   // «העופות הגיעו» / «הכבד הגיע»
    out.todo = Todo.list(s, out.counts);   // «מה נשאר לעשות»
    return out;
  }

  function listAll() {
    return Db.all('Sales').sort(function (a, b) { return b.createdAt - a.createdAt; }).map(function (s) {
      var x = summary(s);
      x.confirmedOrders = Db.where('Orders', function (o) { return o.saleId === s.id && o.status === 'CONFIRMED'; }).length;
      return x;
    });
  }

  return {
    get: get, getOrThrow: getOrThrow, phase: phase, beforeOpen: beforeOpen, cartonTypes: cartonTypes, products: products,
    stations: stations, create: create, update: update, saveCartonType: saveCartonType, saveProduct: saveProduct,
    addFromCatalog: addFromCatalog, reloadFromCatalog: reloadFromCatalog, deleteProduct: deleteProduct, saveStation: saveStation, publish: publish, openNow: openNow, close: close, reopen: reopen,
    openWeights: openWeights, complete: complete, markDirty: markDirty, summary: summary, adminView: adminView, listAll: listAll,
    readDist: readDist, stationDistributionAt: stationDistributionAt
  };
})();
