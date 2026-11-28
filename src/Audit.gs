/**
 * יומן פעולות והתראות למנהל.
 * כל שינוי מנהל, אישור משקל, ניסיון חיוב, הצלחה, כישלון וזיכוי נרשמים עם
 * תאריך, מזהה משתמש ומזהה פעולה.
 */
var Audit = {
  log: function (actor, action, entity, entityId, details, opId, saleId) {
    actor = actor || Actor.system;
    return Db.insert('AuditLog', {
      ts: Time.now(),
      actorId: actor.id,
      actorRole: actor.role,
      action: action,
      entity: entity || '',
      entityId: entityId || '',
      saleId: saleId || (details && details.saleId) || '',
      opId: opId || Util.id('op'),
      details: details || null
    });
  },
  list: function (filter) {
    filter = filter || {};
    var q = Util.str(filter.q).toLowerCase();
    var rows = Db.all('AuditLog').filter(function (r) {
      if (filter.entityId && r.entityId !== filter.entityId) return false;
      if (filter.saleId && r.saleId !== filter.saleId) return false;
      if (q) {
        var hay = [r.action, r.entity, r.entityId, r.actorId, JSON.stringify(r.details || '')].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    rows.sort(function (a, b) { return b.ts - a.ts; });
    return rows.slice(0, Math.min(Number(filter.limit) || 200, 1000)).map(function (r) {
      r.tsText = Time.fmt(r.ts);
      return r;
    });
  }
};

var Alerts = {
  /** רישום תקלה והתראה בדוא"ל למנהל (התראה זהה תישלח לכל היותר פעם בשעה). */
  raise: function (kind, message, entity, entityId, details, saleId) {
    try { console.error('[ALERT] ' + kind + ': ' + message); } catch (e) { /* ignore */ }
    var row = Db.insert('Alerts', {
      ts: Time.now(), kind: kind, message: message, entity: entity || '', entityId: entityId || '',
      saleId: saleId || (details && details.saleId) || '', details: details || null, acknowledged: false
    });
    var dedupe = 'alert:' + kind + ':' + (entityId || '') + ':' + Time.format(Time.now(), 'yyyyMMddHH');
    Settings.alertRecipients().forEach(function (to) {
      Email.enqueue('ADMIN_ALERT', to, Templates.adminAlert(row), { dedupeKey: dedupe + ':' + to });
    });
    return row;
  },
  list: function (onlyOpen) {
    var rows = Db.all('Alerts').filter(function (a) { return !onlyOpen || !a.acknowledged; });
    rows.sort(function (a, b) { return b.ts - a.ts; });
    return rows.slice(0, 300).map(function (a) { a.tsText = Time.fmt(a.ts); return a; });
  },
  ack: function (actor, id) {
    var a = Db.getOrThrow('Alerts', id);
    Db.update('Alerts', a.id, { acknowledged: true, ackBy: actor.id, ackAt: Time.now() });
    Audit.log(actor, 'ALERT_ACK', 'Alert', a.id, { kind: a.kind });
    return true;
  },
  /** רישום תקלה בטוח – גם מחוץ לנעילה וגם אם הרישום עצמו נכשל. */
  safeRaise: function (kind, message, entity, entityId, details) {
    try {
      Util.withLock(function () { Alerts.raise(kind, message, entity, entityId, details); }, 10000);
    } catch (e) {
      try { console.error('Failed to raise alert ' + kind + ': ' + e); } catch (e2) { /* ignore */ }
    }
  }
};
