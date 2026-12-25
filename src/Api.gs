/**
 * נקודת הכניסה היחידה מהדפדפן (google.script.run.api).
 * בדיקות ההרשאה מתבצעות כאן בצד השרת לכל פעולה – לא רק בהסתרת כפתורים בממשק.
 *   role: public | customer | admin
 *   lock: פעולות כתיבה רצות תחת LockService
 */
function api(action, payload, token) {
  return Api.handle(action, payload, token);
}

var Api = (function () {
  var R = {};
  function route(name, role, lock, fn) { R[name] = { role: role, lock: lock, fn: fn }; }

  // ---------- ציבורי ----------
  route('pay.page', 'public', false, function (ctx, p) { return Payments.payPage(p); });
  route('app.boot', 'public', false, function (ctx, p) {
    // withHome: נתוני מסך הבית באותה קריאה – חוסך סבב שלם לשרת בטעינה הראשונה
    var home = (p.withHome && ctx.user) ? Orders.customerHome(ctx.user) : undefined;
    return {
      home: home,
      user: ctx.user ? Auth.publicUser(ctx.user) : null,
      businessName: Settings.get('businessName'),
      subtitle: Settings.get('subtitle'),
      footerText: Settings.get('footerText'),
      contactEmail: Settings.get('contactEmail'),
      whatsappNumber: Settings.get('whatsappNumber'),
      termsUrl: Settings.get('termsUrl'),
      accessibilityUrl: Settings.get('accessibilityUrl'),
      googleEnabled: Auth.googleEnabled(),
      googleClientId: Auth.googleClientId(),
      env: Config.env(),
      payByLink: Payments.linkMode(),
      prepay: Payments.prepayMode(), cardMode: Cards.enabled(),
      maxInstallments: Payments.maxInstallments(),
      // תחנות החלוקה הפעילות – לבחירת תחנה קבועה בהרשמה ובפרטים האישיים
      stations: Auth.activeStations().map(function (s) { return { id: s.id, name: s.name, address: s.address || '' }; }),
      mockPayments: (function () { try { return !Payments.linkMode() && Config.cardcomMode() === 'mock'; } catch (e) { return false; } })()
    };
  });
  route('auth.register', 'public', true, function (ctx, p) { return Auth.register(p); });
  route('auth.login', 'public', true, function (ctx, p) { return Auth.login(p); });
  route('auth.logout', 'public', true, function (ctx) { return Auth.logout(ctx.user); });
  route('auth.requestReset', 'public', true, function (ctx, p) { return Auth.requestReset(p); });
  route('auth.resetPassword', 'public', true, function (ctx, p) { return Auth.resetPassword(p); });
  route('auth.linkGoogle', 'public', true, function (ctx, p) { return Auth.linkGoogle(p); });
  // התחברות עם Google: הדפדפן שולח את אסימון הזהות שקיבל מ-Google, והשרת מאמת אותו מול Google
  route('auth.googleIdToken', 'public', false, function (ctx, p) {
    var identity = Auth.verifyGoogleIdToken(p.credential);
    return Util.withLock(function () {
      var res = Auth.googleSignIn(identity);
      if (res.token) return { token: res.token, user: Auth.publicUser(Auth.resolve(res.token)) };
      return { linkToken: res.linkToken, email: res.email };
    });
  });
  route('mock.info', 'public', false, function (ctx, p) { return MockGateway.info(Util.str(p.lp, 64)); });
  route('mock.complete', 'public', false, function (ctx, p) {
    var r = Util.withLock(function () { return MockGateway.complete(Util.str(p.lp, 64), p.card); });
    // סימולציית Webhook מ-Cardcom
    try { Payments.verifyCheckout({ lowProfileId: Util.str(p.lp, 64) }, 'webhook'); } catch (e) { Util.rethrowControl(e); }
    return r;
  });

  // ---------- לקוח ----------
  route('profile.update', 'customer', true, function (ctx, p) { return Auth.updateProfile(ctx.user, p); });
  route('shop.home', 'customer', false, function (ctx) { return Orders.customerHome(ctx.user); });
  route('shop.sale', 'customer', false, function (ctx, p) { return Orders.customerSale(ctx.user, p); });
  route('shop.saveDraft', 'customer', true, function (ctx, p) { return Orders.saveDraft(ctx.user, p); });
  route('shop.discardChanges', 'customer', true, function (ctx, p) { return Orders.discardChanges(ctx.user, p); });
  route('shop.confirm', 'customer', true, function (ctx, p) { return Orders.confirm(ctx.user, p); });
  route('shop.cancel', 'customer', true, function (ctx, p) { return Orders.cancel(ctx.user, p); });
  route('shop.payStarted', 'customer', true, function (ctx, p) { return Payments.payStarted(ctx.user, p); });
  route('shop.card.save', 'customer', true, function (ctx, p) { return Cards.save(ctx.user, p); });
  route('shop.card.remove', 'customer', true, function (ctx) { return Cards.remove(ctx.user); });
  route('shop.card.approve', 'customer', true, function (ctx, p) { return Cards.approve(ctx.user, p); });
  route('admin.cards.list', 'admin', false, function (ctx, p) { return Cards.list(p.saleId); });
  route('admin.cards.charge', 'admin', true, function (ctx, p) { return Cards.charge(ctx.actor, p); });
  route('admin.cards.approve', 'admin', true, function (ctx, p) { return Cards.adminApprove(ctx.actor, p); });
  route('admin.cards.resolve', 'admin', true, function (ctx, p) { return Cards.resolve(ctx.actor, p); });
  route('weights.get', 'customer', false, function (ctx, p) { return Weights.get(ctx.user, p); });
  route('weights.save', 'customer', true, function (ctx, p) { return Weights.save(ctx.user, p); });
  route('weights.report', 'customer', true, function (ctx, p) { return Weights.report(ctx.user, p); });
  route('weights.finish', 'customer', true, function (ctx, p) { return Weights.finish(ctx.user, p); });
  route('payment.check', 'customer', false, function (ctx, p) { return Payments.checkReturn(ctx.user, p); });
  route('payment.updateInfo', 'customer', false, function (ctx, p) { return Payments.paymentUpdateInfo(ctx.user, p); });
  route('payment.startUpdate', 'customer', true, function (ctx, p) { return Payments.startPaymentUpdate(ctx.user, p); });

  // ---------- מנהל ----------
  route('admin.dashboard', 'admin', false, function () {
    return {
      sales: Sales.listAll().slice(0, 20),
      alerts: Alerts.list(true).slice(0, 50),
      email: Email.stats(),
      env: Config.env(),
      cardcomMode: (function () { try { return Config.cardcomMode(); } catch (e) { return 'שגיאה: ' + e.message; } })()
    };
  });
  route('admin.catalog', 'admin', false, function () { return Catalog.get(); });
  route('admin.catalog.saveCartonType', 'admin', true, function (ctx, p) { return Catalog.saveCartonType(ctx.actor, p); });
  route('admin.catalog.saveProduct', 'admin', true, function (ctx, p) { return Catalog.saveProduct(ctx.actor, p); });
  route('admin.catalog.deleteProduct', 'admin', true, function (ctx, p) { return Catalog.deleteProduct(ctx.actor, p.id); });
  route('admin.catalog.saveCities', 'admin', true, function (ctx, p) { return Catalog.saveCities(ctx.actor, p); });
  route('admin.catalog.saveStation', 'admin', true, function (ctx, p) { return Catalog.saveStation(ctx.actor, p); });

  route('admin.sales.list', 'admin', false, function () { return Sales.listAll(); });
  route('admin.sales.get', 'admin', false, function (ctx, p) { return Sales.adminView(p.saleId); });
  route('admin.sales.create', 'admin', true, function (ctx, p) { return Sales.create(ctx.actor, p); });
  route('admin.sales.update', 'admin', true, function (ctx, p) { Sales.update(ctx.actor, p.saleId, p); return Sales.adminView(p.saleId); });
  route('admin.sales.saveCartonType', 'admin', true, function (ctx, p) { Sales.saveCartonType(ctx.actor, p.saleId, p); return Sales.adminView(p.saleId); });
  route('admin.sales.saveProduct', 'admin', true, function (ctx, p) { Sales.saveProduct(ctx.actor, p.saleId, p); return Sales.adminView(p.saleId); });
  route('admin.sales.addFromCatalog', 'admin', true, function (ctx, p) { Sales.addFromCatalog(ctx.actor, p.saleId, p.productId); return Sales.adminView(p.saleId); });
  route('admin.sales.deleteProduct', 'admin', true, function (ctx, p) { Sales.deleteProduct(ctx.actor, p.saleId, p.id); return Sales.adminView(p.saleId); });
  route('admin.sales.reloadFromCatalog', 'admin', true, function (ctx, p) { Sales.reloadFromCatalog(ctx.actor, p.saleId); return Sales.adminView(p.saleId); });
  route('admin.sales.saveStation', 'admin', true, function (ctx, p) { Sales.saveStation(ctx.actor, p.saleId, p); return Sales.adminView(p.saleId); });
  route('admin.sales.publish', 'admin', true, function (ctx, p) { Sales.publish(ctx.actor, p.saleId); return Sales.adminView(p.saleId); });
  route('admin.sales.openNow', 'admin', true, function (ctx, p) { Sales.openNow(ctx.actor, p.saleId); return Sales.adminView(p.saleId); });
  route('admin.sales.closeNow', 'admin', true, function (ctx, p) { Sales.close(p.saleId, ctx.actor); return Sales.adminView(p.saleId); });
  route('admin.sales.reopen', 'admin', true, function (ctx, p) { Sales.reopen(ctx.actor, p.saleId, p); return Sales.adminView(p.saleId); });
  route('admin.sales.openWeightsNow', 'admin', true, function (ctx, p) { Sales.openWeights(p.saleId, ctx.actor); return Sales.adminView(p.saleId); });
  route('admin.sales.complete', 'admin', true, function (ctx, p) { Sales.complete(ctx.actor, p.saleId); return Sales.adminView(p.saleId); });

  route('admin.orders.list', 'admin', false, function (ctx, p) { return Orders.adminList(p.saleId); });
  route('admin.orders.get', 'admin', false, function (ctx, p) { return Orders.adminView(p.orderId); });
  route('admin.orders.create', 'admin', true, function (ctx, p) { return Orders.adminCreate(ctx.actor, p); });
  route('admin.orders.update', 'admin', true, function (ctx, p) { return Orders.adminUpdate(ctx.actor, p); });
  route('admin.orders.addLocked', 'admin', true, function (ctx, p) { return Orders.adminAddLocked(ctx.actor, p); });
  route('admin.orders.removeAdded', 'admin', true, function (ctx, p) { return Orders.adminRemoveAdded(ctx.actor, p); });
  route('admin.debts.list', 'admin', false, function (ctx, p) { return Debts.list(); });
  route('admin.debts.reconcile', 'admin', false, function (ctx, p) { return Reconcile.run(p); });
  route('admin.debts.remind', 'admin', true, function (ctx, p) { return Debts.remind(ctx.actor, p); });
  route('admin.stock.list', 'admin', false, function (ctx, p) { return Stock.list(p.saleId); });
  route('admin.stock.set', 'admin', true, function (ctx, p) { return Stock.set(ctx.actor, p); });
  route('admin.orders.cancel', 'admin', true, function (ctx, p) { return Orders.adminCancel(ctx.actor, p); });
  route('admin.orders.delete', 'admin', true, function (ctx, p) { return Orders.adminDelete(ctx.actor, p); });
  route('admin.payments.list', 'admin', false, function (ctx, p) { return Payments.listForSale(p.saleId); });
  route('admin.payments.refund', 'admin', true, function (ctx, p) { return Payments.refund(ctx.actor, p); });
  route('admin.weights.save', 'admin', true, function (ctx, p) { return Weights.adminSave(ctx.actor, p); });
  route('admin.weights.fix', 'admin', true, function (ctx, p) { return Weights.adminFix(ctx.actor, p); });
  route('admin.weights.report', 'admin', false, function (ctx, p) { return Weights.adminReport(p.saleId); });
  route('admin.weights.remindPreview', 'admin', false, function (ctx, p) { return Weights.remindPreview(p.saleId, Util.str(p.orderId, 64)); });
  route('admin.weights.remindSend', 'admin', true, function (ctx, p) { return Weights.remindSend(ctx.actor, p); });
  route('admin.weightSheet.list', 'admin', false, function (ctx, p) { return WeightSheet.list(p.saleId); });
  route('admin.weightSheet.match', 'admin', false, function (ctx, p) { return WeightSheet.match(p); });
  route('admin.weightSheet.preview', 'admin', false, function (ctx, p) { return WeightSheet.preview(p); });
  route('admin.weightSheet.apply', 'admin', true, function (ctx, p) { return WeightSheet.apply(ctx.actor, p); });
  route('admin.weightFix.preview', 'admin', false, function (ctx, p) { return WeightFix.preview(ctx.actor, p); });
  route('admin.weightFix.apply', 'admin', true, function (ctx, p) { return WeightFix.apply(ctx.actor, p); });
  route('admin.weightFix.report', 'admin', false, function (ctx, p) { return WeightFix.report(p.saleId); });
  route('admin.payments.requestPayment', 'admin', true, function (ctx, p) { return Payments.adminRequestPayment(ctx.actor, p); });
  route('admin.payments.import', 'admin', true, function (ctx, p) { return Payments.importPayments(ctx.actor, p); });
  route('admin.payments.creditCheck', 'admin', false, function () { return Payments.creditCheck(); });
  route('admin.payments.voidDupImports', 'admin', true, function (ctx, p) { return Payments.voidDupImports(ctx.actor, p); });
  route('admin.payments.markPaid', 'admin', true, function (ctx, p) { return Payments.markPaid(ctx.actor, p); });

  route('admin.settings.get', 'admin', false, function () { return { settings: Settings.all(), toggles: Settings.emailToggles() }; });
  route('admin.settings.save', 'admin', true, function (ctx, p) { return Settings.save(ctx.actor, p.settings, p.toggles); });
  route('admin.payments.setNoPrepay', 'admin', true, function (ctx, p) { return Payments.setNoPrepay(ctx.actor, { orderId: p.orderId, customerId: p.customerId, on: !!p.on }); });
  route('admin.openMail.preview', 'admin', false, function (ctx, p) { return OpenMail.preview(ctx.actor, p); });
  route('admin.openMail.upload', 'admin', true, function (ctx, p) { return OpenMail.upload(p); });
  route('admin.openMail.save', 'admin', true, function (ctx, p) { return OpenMail.save(ctx.actor, p); });
  route('admin.openMail.test', 'admin', true, function (ctx, p) { return OpenMail.test(ctx.user, p); });
  route('admin.arrived.preview', 'admin', false, function (ctx, p) { return Arrived.preview(p); });
  route('admin.arrived.stations', 'admin', false, function (ctx, p) { return Arrived.stations(p); });
  route('admin.arrived.sendMany', 'admin', true, function (ctx, p) { return Arrived.sendMany(ctx.actor, p); });
  route('admin.arrived.send', 'admin', true, function (ctx, p) { return Arrived.send(ctx.actor, p); });
  route('admin.orders.unpaid', 'admin', false, function (ctx, p) { return Unpaid.list(Util.str(p.saleId, 64)); });
  route('admin.stations.cancelUnderMin', 'admin', true, function (ctx, p) {
    return StationMin.adminCancel(ctx.actor, { saleId: Util.str(p.saleId, 64), stationId: Util.str(p.stationId, 64), orderIds: [].concat(p.orderIds || []).slice(0, 1000), dryRun: !!p.dryRun });
  });
  route('admin.orders.unpaidRestore', 'admin', true, function (ctx, p) { return Unpaid.restore(ctx.actor, { saleId: Util.str(p.saleId, 64), orderIds: [].concat(p.orderIds || []).slice(0, 500) }); });
  route('admin.orders.unpaidKeep', 'admin', true, function (ctx, p) { return Unpaid.keep(ctx.actor, { saleId: Util.str(p.saleId, 64), orderIds: [].concat(p.orderIds || []).slice(0, 500) }); });
  route('admin.orders.unpaidNotice', 'admin', true, function (ctx, p) { return Unpaid.notice(ctx.actor, { saleId: Util.str(p.saleId, 64), orderIds: [].concat(p.orderIds || []).slice(0, 500), until: p.until }); });
  route('admin.orders.cancelUnpaid', 'admin', true, function (ctx, p) { return Unpaid.adminCancel(ctx.actor, { saleId: Util.str(p.saleId, 64), orderIds: [].concat(p.orderIds || []).slice(0, 500), dryRun: !!p.dryRun }); });
  route('admin.emails.list', 'admin', false, function (ctx, p) { return Email.list(p.limit); });
  route('admin.emails.test', 'admin', true, function (ctx, p) { return Email.testSend(ctx.actor, p.to, p.relay); });
  route('admin.emails.relayStats', 'admin', false, function () { return Email.relayStats(); });
  route('admin.emails.testStatus', 'admin', false, function (ctx, p) { return Email.testStatus(p.id); });
  route('admin.notices.list', 'admin', false, function () { return Notices.list(); });
  route('admin.notices.save', 'admin', true, function (ctx, p) { return Notices.save(ctx.actor, p); });
  route('admin.notices.remove', 'admin', true, function (ctx, p) { return Notices.remove(ctx.actor, p); });
  route('admin.audit.list', 'admin', false, function (ctx, p) { return Audit.list(p); });
  route('admin.alerts.list', 'admin', false, function (ctx, p) { return Alerts.list(!p.all); });
  route('admin.alerts.ack', 'admin', true, function (ctx, p) { return Alerts.ack(ctx.actor, p.alertId); });
  route('admin.customers.list', 'admin', false, function () {
    return Auth.listCustomers().map(function (c) { c.creditBalance = Payments.creditBalance(c.id); return c; });
  });
  route('admin.customers.credits', 'admin', false, function (ctx, p) {
    var id = Util.str(p.customerId, 64);
    return { balance: Payments.creditBalance(id), rows: Payments.creditRows(id).map(function (r) { r.createdAtText = Time.fmt(r.createdAt); return r; }) };
  });
  route('admin.finance.summary', 'admin', false, function (ctx, p) { return Finance.summary(Util.str(p.saleId, 64)); });
  route('admin.finance.suggestMap', 'admin', false, function (ctx, p) { return Finance.suggestMap(p); });
  route('admin.finance.saveExpenses', 'admin', true, function (ctx, p) { return Finance.saveExpenses(ctx.actor, p); });
  route('admin.payments.setMethod', 'admin', true, function (ctx, p) { return Payments.setMethod(ctx.actor, p); });
  route('admin.finance.saveSupplier', 'admin', true, function (ctx, p) { return Finance.saveSupplier(ctx.actor, p); });
  route('admin.finance.clearSupplier', 'admin', true, function (ctx, p) { return Finance.clearSupplier(ctx.actor, p); });
  route('admin.customers.sendReset', 'admin', true, function (ctx, p) { return Auth.adminSendReset(ctx.actor, p); });
  route('admin.customers.setName', 'admin', true, function (ctx, p) { return Auth.adminSetName(ctx.actor, p); });
  route('admin.customers.setCredit', 'admin', true, function (ctx, p) { return Payments.setCredit(ctx.actor, p); });
  route('admin.labels.list', 'admin', false, function (ctx, p) { return Labels.list(Util.str(p.saleId, 64), { onlyPaid: p.onlyPaid === true }); });
  route('admin.prep.data', 'admin', false, function (ctx, p) {
    return Prep.data(Util.str(p.saleId, 64), { onlyPaid: p.onlyPaid === true, stationId: Util.str(p.stationId, 64), statuses: Array.isArray(p.statuses) ? p.statuses.slice(0, 5).map(function (x) { return Util.str(x, 20); }) : null, pay: Util.str(p.pay, 20), weights: Util.str(p.weights, 20) });
  });
  route('admin.prep.factoryXlsx', 'admin', true, function (ctx, p) { return Prep.factoryXlsx(ctx.actor, Util.str(p.saleId, 64), { pay: Util.str(p.pay, 20), weights: Util.str(p.weights, 20) }); });
  route('admin.sales.todoMark', 'admin', true, function (ctx, p) { var id = Util.str(p.saleId, 64); Todo.mark(ctx.actor, id, Util.str(p.key, 20), p.done === true); return Sales.adminView(id); });
  route('admin.prep.logPrint', 'admin', true, function (ctx, p) { return Prep.logPrint(ctx.actor, Util.str(p.saleId, 64), p); });
  route('admin.pos.setup', 'admin', false, function () { return Pos.setup(); });
  route('admin.pos.list', 'admin', false, function (ctx, p) { return Pos.list(p); });
  route('admin.pos.get', 'admin', false, function (ctx, p) { return Pos.get(p.id); });
  route('admin.pos.create', 'admin', true, function (ctx, p) { return Pos.create(ctx.actor, p); });
  route('admin.pos.markPaid', 'admin', true, function (ctx, p) { return Pos.markPaid(ctx.actor, p); });
  route('admin.pos.setStatus', 'admin', true, function (ctx, p) { return Pos.setStatus(ctx.actor, p); });
  route('admin.labels.setNumbers', 'admin', true, function (ctx, p) { return Labels.setNumbers(ctx.actor, Util.str(p.saleId, 64), p.numbers || {}); });
  route('admin.labels.logPrint', 'admin', true, function (ctx, p) { return Labels.logPrint(ctx.actor, Util.str(p.saleId, 64), p); });
  route('admin.report.rebuild', 'admin', true, function (ctx, p) { var r = Reports.build(p.saleId); Audit.log(ctx.actor, 'REPORT_BUILT', 'Sale', p.saleId, null, null, p.saleId); return r; });
  route('admin.report.download', 'admin', false, function (ctx, p) { return Reports.download(p.saleId); });
  route('admin.backup.now', 'admin', false, function (ctx) {
    var r = Backup.run();
    Util.withLock(function () { Audit.log(ctx.actor, 'BACKUP_CREATED', 'Backup', r.id, { name: r.name }); });
    return r;
  });

  var NEEDS_PROFILE = { 'shop.saveDraft': 1, 'shop.confirm': 1 };

  function handle(action, payload, token) {
    var reqId = Util.id('req');
    try {
      var r = R[action];
      if (!r) throw new AppError('UNKNOWN_ACTION', 'פעולה לא מוכרת');
      payload = (payload && typeof payload === 'object') ? payload : {};
      var exec = function () {
        var user = Auth.resolve(token);
        if (r.role !== 'public' && !user) throw new AppError('AUTH', 'יש להתחבר מחדש');
        if (r.role === 'admin' && user.role !== 'admin') throw new AppError('FORBIDDEN', 'אין הרשאה לפעולה זו');
        // שם מלא וטלפון חובה: בלי שניהם בפרופיל לא ניתן למלא או לאשר הזמנה
        if (NEEDS_PROFILE[action] && !Auth.profileComplete(user)) throw new AppError('PROFILE_INCOMPLETE', 'יש להשלים פרטים אישיים (שם הבעל, שם משפחה, טלפון, כתובת, עיר ותחנת חלוקה) לפני המשך ההזמנה');
        var ctx = { user: user, actor: user ? { id: user.id, role: user.role } : Actor.system, reqId: reqId };
        return r.fn(ctx, payload);
      };
      var data = r.lock ? Util.withLock(exec) : exec();
      Db.flushCache();
      return { ok: true, data: data === undefined ? null : JSON.parse(JSON.stringify(data)) };
    } catch (e) {
      Util.rethrowControl(e);
      if (e && (e instanceof AppError || e.name === 'AppError')) {
        return { ok: false, error: { code: e.code, message: e.message, data: e.data || null } };
      }
      try { console.error('API ' + action + ' ' + reqId + ': ' + (e && e.stack || e)); } catch (x) { /* ignore */ }
      Alerts.safeRaise('SERVER_ERROR', 'שגיאת שרת בפעולה ' + action + ': ' + (e && e.message), 'Request', reqId, null);
      return { ok: false, error: { code: 'SERVER', message: 'אירעה שגיאה. מספר אירוע: ' + reqId } };
    }
  }

  return { handle: handle, routes: R };
})();
