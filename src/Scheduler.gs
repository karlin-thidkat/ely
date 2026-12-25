/**
 * משימה מתוזמנת (טריגר כל 5 דקות). כל שלב בטוח להרצה חוזרת: לפני פתיחת טבלה,
 * שליחת דוא"ל או חיוב נבדקת רשומת הסטטוס, כך שהפעולה לא תבוצע פעמיים.
 *
 * ⚠️ טריגרים של Apps Script אינם מבטיחים דקה מדויקת. עם טריגר של 5 דקות, "21:30" הוא
 *    יעד – בפועל ההודעה תיצא בדרך כלל עד כ-5–15 דקות אחריו.
 */
function tick() { if (typeof RETIRED_TO !== 'undefined') return retiredStopTriggers_(); Scheduler.run(); }
function dailyMaintenance() { if (typeof RETIRED_TO !== 'undefined') return retiredStopTriggers_(); Scheduler.daily(); }

var Scheduler = (function () {
  var BUDGET_MS = 4.5 * 60 * 1000;

  function step(name, fn) {
    try { fn(); }
    catch (e) {
      Util.rethrowControl(e);
      try { console.error('Scheduler step ' + name + ' failed: ' + (e && e.stack || e)); } catch (x) { /* ignore */ }
      Alerts.safeRaise('SCHEDULER_ERROR', 'שגיאה במשימה המתוזמנת (' + name + '): ' + (e && e.message), 'Scheduler', name, null);
    }
  }

  function salesTransitions() {
    var now = Time.now();
    Db.reset();
    Db.where('Sales', function (s) { return s.status === 'SCHEDULED' || s.status === 'OPEN'; }).forEach(function (s) {
      if (now >= s.closeAt) {
        try {
          Util.withLock(function () { Sales.close(s.id, Actor.system, s.closeAt); });
        } catch (e) {
          Util.rethrowControl(e);
          Alerts.safeRaise('SALE_CLOSE_FAILED', 'סגירת המכירה "' + s.name + '" נכשלה: ' + e.message, 'Sale', s.id, { saleId: s.id });
        }
      } else if (s.status === 'SCHEDULED' && now >= s.openAt) {
        Util.withLock(function () {
          var x = Sales.get(s.id);
          if (x.status === 'SCHEDULED') {
            Db.update('Sales', s.id, { status: 'OPEN' }); Audit.log(Actor.system, 'SALE_OPENED', 'Sale', s.id, null, null, s.id);
            Notify.saleOpened(Sales.get(s.id));
          }
        });
      }
    });
  }

  function closingReminders() {
    var hours = Number(Settings.get('closingReminderHoursBefore')) || 0;
    if (!hours) return;
    var now = Time.now();
    Db.where('Sales', function (s) { return Sales.phase(s) === 'open' && !s.closingReminderDone && now >= s.closeAt - hours * 3600000; })
      .forEach(function (s) {
        Util.withLock(function () {
          var sale = Sales.get(s.id);
          if (sale.closingReminderDone) return;
          Db.where('Orders', function (o) {
            return o.saleId === s.id && (o.status === 'CONFIRMED' || (o.status === 'DRAFT' && (o.draftItems || []).length));
          }).forEach(function (o) { Notify.closingReminder(o, sale); });
          Db.update('Sales', s.id, { closingReminderDone: true });
        });
      });
  }

  function weightsOpening() {
    var now = Time.now();
    Db.where('Sales', function (s) { return s.status === 'CLOSED' && s.weightsOpenAt && now >= s.weightsOpenAt; }).forEach(function (s) {
      try {
        Util.withLock(function () { Sales.openWeights(s.id, Actor.system, s.weightsOpenAt); });
      } catch (e) {
        Util.rethrowControl(e);
        Alerts.safeRaise('WEIGHTS_OPEN_FAILED', 'פתיחת טבלאות המשקלים נכשלה: ' + e.message, 'Sale', s.id, { saleId: s.id });
      }
    });
  }

  function weightsReminders() {
    var now = Time.now();
    if (Settings.weightsPause()) return;   // עדכון משקלים חסום – התזכורת תצא אחרי החסימה
    Db.where('Sales', function (s) { return s.status === 'WEIGHTS_OPEN' && !s.weightsReminderDone && s.weightsReminderAt && now >= s.weightsReminderAt; })
      .forEach(function (s) {
        Util.withLock(function () {
          var sale = Sales.get(s.id);
          if (sale.weightsReminderDone) return;
          Db.where('Orders', function (o) { return o.saleId === s.id && o.status === 'CONFIRMED' && o.weightsStatus === 'OPEN'; })
            .forEach(function (o) { Notify.weightsReminder(o, sale); });
          Db.update('Sales', s.id, { weightsReminderDone: true });
          Audit.log(Actor.system, 'WEIGHTS_REMINDER_QUEUED', 'Sale', s.id, null, null, s.id);
        });
      });
  }

  function defaultCharges(deadline) {
    var now = Time.now();
    if (Settings.weightsPause()) return;   // לא נועלים ולא מחייבים בזמן שהלקוחות לא יכולים לעדכן משקלים
    Db.where('Sales', function (s) { return s.status === 'WEIGHTS_OPEN' && !s.defaultChargeDone && s.defaultChargeAt && now >= Weights.defaultChargeAt(s); })
      .forEach(function (s) {
        var left = Weights.runDefault(s.id, deadline);
        if (left === 0) Util.withLock(function () { Db.update('Sales', s.id, { defaultChargeDone: true }); });
      });
  }

  function pendingPayments() {
    Db.reset();
    Db.where('Orders', function (o) { return o.paymentStatus === 'CHARGE_PENDING'; }).forEach(function (o) {
      Util.withLock(function () { Payments.resumePending(o.id); });
    });
    // הזמנות שנעצרו באמצע חיוב (למשל קריסה) – המשך עם אותם מזהי פעולה
    Db.where('Orders', function (o) { return o.paymentStatus === 'CHARGING' && o.updatedAt < Time.now() - 10 * 60000; }).forEach(function (o) {
      Util.withLock(function () { Payments.chargeFinal(o.id, Actor.system); });
    });
    Payments.sweepStaleCheckouts();
  }

  function morningReminders() {
    var now = Time.now();
    var today = Time.dayKey(now);
    var t = Time.hhmm(Settings.get('morningReminderTime'));
    if (Time.minutesOfDay(now) < t.h * 60 + t.m) return;
    // אישור הזמנות חסום זמנית – לא מזכירים לאשר בזמן החסימה
    if (Settings.confirmPause()) return;
    // חסימה שהסתיימה: תזכורת אחת לכל מי שהסל שלו לא אושר, מיד בסיום החסימה (גם אם תזכורת הבוקר כבר יצאה היום)
    var pauseKey = String(Settings.get('confirmPauseUntil') || '');
    var pauseDue = function () { return !!pauseKey && Settings.get('pauseReminderSentFor') !== pauseKey; };
    var morningDue = function () { return Settings.get('lastMorningReminderDay') !== today; };
    if (!morningDue() && !pauseDue()) return;
    Util.withLock(function () {
      var m = morningDue(), pz = pauseDue();
      if (!m && !pz) return;
      Db.all('Sales').filter(function (s) { return Sales.phase(s) === 'open'; }).forEach(function (sale) {
        Db.where('Orders', function (o) {
          if (o.saleId !== sale.id) return false;
          if (o.status === 'DRAFT') return (o.draftItems || []).length > 0;
          return o.status === 'CONFIRMED' && (o.draftItems != null || !!o.draftStationId);   // שינויים שלא אושרו
        }).forEach(function (o) { Notify.draftReminder(o, sale, pz ? pauseKey : ''); });
      });
      if (m) Settings.setRaw('lastMorningReminderDay', today, Actor.system);
      if (pz) Settings.setRaw('pauseReminderSentFor', pauseKey, Actor.system);
    });
  }

  function emails() { Util.withLock(function () { Email.processQueue(40); }); }

  function reports(deadline) {
    Db.reset();
    var dirty = Db.where('Sales', function (s) { return s.reportDirty && s.status !== 'DRAFT'; });
    for (var i = 0; i < dirty.length && i < 2; i++) {
      if (Date.now() > deadline) break;
      var id = dirty[i].id;
      Util.withLock(function () { Reports.build(id); });
    }
  }

  function run() {
    var cache = CacheService.getScriptCache();
    if (cache.get('tick-running')) return;
    cache.put('tick-running', '1', 330);
    var start = Date.now();
    var deadline = start + BUDGET_MS;
    try {
      step('salesTransitions', salesTransitions);
      step('closingReminders', closingReminders);
      step('weightsOpening', weightsOpening);
      step('weightsReminders', weightsReminders);
      step('cards', function () { Util.withLock(function () { Cards.tick(); }); });
      step('defaultCharges', function () { defaultCharges(deadline); });
      step('pendingPayments', pendingPayments);
      step('unpaidOrders', function () { Unpaid.tick(); });
      step('stationMin', function () { StationMin.tick(); });
      step('morningReminders', morningReminders);
      step('emails', emails);
      if (Date.now() < deadline) step('reports', function () { reports(deadline); });
    } finally {
      cache.remove('tick-running');
    }
  }

  function daily() {
    step('backup', function () { Backup.run(); });
    step('cleanup', function () { Util.withLock(function () { Auth.cleanup(); }); });
  }

  return { run: run, daily: daily };
})();
