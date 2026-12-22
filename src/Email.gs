/**
 * תור הודעות דוא"ל.
 * - לפני כל שליחה נבדק ה-Toggle העדכני; הודעה מסוג כבוי נמחקת מהתור ללא תיעוד.
 * - בחלון השבת (שישי בצהריים עד שבת 22:00) לא נשלחת אף הודעה – כולל למנהל.
 *   ההודעות נשארות בתור ונשלחות במוצאי שבת.
 */
var Email = (function () {
  var MAX_ATTEMPTS = 5;

  /**
   * opts.dueAt       – מועד יעד (ברירת מחדל: עכשיו)
   * opts.dedupeKey   – מונע שליחה כפולה של אותה הודעה
   * opts.replacePending – אם קיימת הודעה ממתינה עם אותו מפתח, עדכן את תוכנה במקום ליצור חדשה
   * opts.sendNow     – נסה לשלוח מיד (אם מותר כרגע)
   */
  function enqueue(type, to, tpl, opts) {
    opts = opts || {};
    if (!EMAIL_TYPES[type]) throw new Error('Unknown email type ' + type);
    if (!Settings.emailEnabled(type)) return null;
    to = Util.normEmail(to);
    if (!Util.isEmail(to)) return null;
    var due = opts.dueAt || Time.now();
    if (opts.dedupeKey) {
      var pending = Db.first('EmailQueue', function (r) { return r.dedupeKey === opts.dedupeKey && r.status === 'PENDING'; });
      if (pending) {
        if (opts.replacePending) return Db.update('EmailQueue', pending.id, { subject: tpl.subject, html: tpl.html, dueAt: due });
        return pending;
      }
      if (!opts.replacePending) {
        var sent = Db.first('EmailQueue', function (r) { return r.dedupeKey === opts.dedupeKey && r.status === 'SENT'; });
        if (sent) return sent;
      }
    }
    var row = Db.insert('EmailQueue', {
      type: type, to: to, subject: tpl.subject, html: tpl.html, dueAt: due,
      status: 'PENDING', attempts: 0, dedupeKey: opts.dedupeKey || ''
    });
    if (opts.sendNow && due <= Time.now()) trySend(row);
    return row;
  }

  function send(row) {
    var opts = {
      to: row.to,
      subject: row.subject,
      htmlBody: row.html,
      name: Settings.get('mailFromName') || APP.NAME
    };
    var replyTo = Settings.get('replyTo');
    if (replyTo) opts.replyTo = replyTo;
    if (row.type === 'PASSWORD_RESET') opts.__priority = true;   // קוד שחזור תקף 15 דקות – לפני כל התור
    return MailApp.sendEmail(opts);
  }

  /** @return 'SENT' | 'HELD' | 'DROPPED' | 'ERROR' */
  function trySend(row) {
    if (!Settings.emailEnabled(row.type)) {
      Db.removeWhere('EmailQueue', function (r) { return r.id === row.id; });
      return 'DROPPED';
    }
    var now = Time.now();
    if (Time.isQuiet(now) || row.dueAt > now) return 'HELD';
    try {
      var oid = send(row);
      Db.update('EmailQueue', row.id, { status: 'SENT', sentAt: now, attempts: (row.attempts || 0) + 1, lastError: '', outboxId: typeof oid === 'number' ? oid : 0 });
      return 'SENT';
    } catch (e) {
      var attempts = (row.attempts || 0) + 1;
      var failed = attempts >= MAX_ATTEMPTS;
      Db.update('EmailQueue', row.id, {
        attempts: attempts, lastError: String(e).slice(0, 300),
        status: failed ? 'FAILED' : 'PENDING',
        dueAt: now + Math.min(60, Math.pow(2, attempts) * 5) * 60000
      });
      if (failed && row.type !== 'ADMIN_ALERT') {
        Alerts.raise('EMAIL_FAILED', 'שליחת דוא"ל נכשלה לאחר ' + attempts + ' ניסיונות', 'Email', row.id, { type: row.type });
      }
      return 'ERROR';
    }
  }

  /** הודעות המוניות (לכל הלקוחות) – נשלחות רק כשנשאר מקום במכסה היומית מעבר לשמורה. */
  var BULK = { SALE_OPENED: true };
  var BULK_RESERVE = 40;

  /** עיבוד התור – נקרא מהמשימה המתוזמנת. */
  function processQueue(maxCount) {
    var now = Time.now();
    if (Time.isQuiet(now)) return { sent: 0, quiet: true };
    var disabled = Object.keys(EMAIL_TYPES).filter(function (t) { return !Settings.emailEnabled(t); });
    if (disabled.length) {
      // הודעות מסוג שכובה – לא יישלחו ולא נשמר להן תיעוד
      Db.removeWhere('EmailQueue', function (r) { return r.status === 'PENDING' && disabled.indexOf(r.type) >= 0; });
    }
    // הודעות רגילות קודם; הודעות המוניות (פתיחת מכירה) בסוף התור
    var due = Db.where('EmailQueue', function (r) { return r.status === 'PENDING' && r.dueAt <= now; })
      .sort(function (a, b) { return (BULK[a.type] ? 1 : 0) - (BULK[b.type] ? 1 : 0) || a.dueAt - b.dueAt; })
      .slice(0, maxCount || 40);
    var quota = 100;
    try { quota = MailApp.getRemainingDailyQuota(); } catch (e) { /* ignore */ }
    var sent = 0;
    for (var i = 0; i < due.length; i++) {
      if (quota - sent <= 0) {
        var key = 'quota:' + Time.dayKey(now);
        if (!Db.first('Alerts', function (a) { return a.kind === 'EMAIL_QUOTA' && a.entityId === key; })) {
          Db.insert('Alerts', { ts: now, kind: 'EMAIL_QUOTA', message: 'מכסת הדוא"ל היומית של Google נוצלה; ההודעות ימתינו בתור', entity: 'Email', entityId: key });
        }
        break;
      }
      // שמירת מקום: הודעה המונית לא משתמשת ב-BULK_RESERVE ההודעות האחרונות של היום – הן נשמרות לאישורי הזמנה ולקישורי תשלום.
      // מה שלא נשלח היום ממתין בתור ויוצא כשהמכסה מתחדשת.
      if (BULK[due[i].type] && quota - sent <= BULK_RESERVE) continue;
      if (trySend(due[i]) === 'SENT') sent++;
    }
    return { sent: sent, quiet: false };
  }

  function stats() {
    var rows = Db.all('EmailQueue');
    var out = { pending: 0, sent: 0, failed: 0 };
    rows.forEach(function (r) {
      if (r.status === 'PENDING') out.pending++;
      else if (r.status === 'SENT') out.sent++;
      else if (r.status === 'FAILED') out.failed++;
    });
    return out;
  }

  /** יומן הודעות למסך הניהול (ללא גוף ההודעה). */
  function list(limit) {
    var LABELS = { PENDING: 'ממתינה', SENT: 'נשלחה', FAILED: 'נכשלה' };
    var names = {}, real = typeof MailApp.__outboxStatus === 'function';
    Db.all('Customers').forEach(function (c) { if (c.email) names[Util.normEmail(c.email)] = Auth.displayName(c); });
    return Db.all('EmailQueue').sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); })
      .slice(0, Math.min(Number(limit) || 200, 500)).map(function (r) {
        // «נשלחה» בתור = עברה לתיבת היוצא. ב-Cloudflare המצב האמיתי (יצאה / ממתינה / נכשלה, ומאיזה חשבון Gmail) נמצא בתיבת היוצא.
        var o = real && r.status === 'SENT' && r.outboxId ? MailApp.__outboxStatus(r.outboxId) : null;
        var st = !o ? r.status : o.status === 'SENDING' ? 'PENDING' : o.status;
        return {
          customerName: names[Util.normEmail(r.to)] || '', via: o && o.status === 'SENT' ? (o.via || 1) : 0,
          id: r.id, type: r.type, typeLabel: EMAIL_TYPES[r.type] || r.type, to: r.to, subject: r.subject,
          status: st, statusLabel: LABELS[st] || st, attempts: r.attempts || 0, lastError: (o && o.status !== 'SENT' && o.error) || r.lastError || '',
          createdAtText: Time.fmt(r.createdAt), dueAtText: Time.fmt(r.dueAt), sentAtText: st === 'SENT' ? Time.fmt((o && o.sentAt) || r.sentAt) : '', recent: (r.createdAt || 0) >= Time.now() - 86400000,
          heldForShabbat: r.status === 'PENDING' && Time.isQuiet(Time.now())
        };
      });
  }

  /**
   * מייל בדיקה מהמנהל, דרך חשבון Gmail מסוים (1, 2, 3…) – בגרסת Cloudflare בלבד.
   * לא עובר בתור ההודעות; התוצאה נבדקת ב-testStatus.
   */
  function testSend(actor, to, relay) {
    to = Util.normEmail(to);
    if (!Util.isEmail(to)) throw new AppError('VALIDATION', 'כתובת דוא"ל לא תקינה');
    relay = Math.floor(Number(relay));
    if (!(relay >= 1 && relay <= 6)) relay = 1;   // חשבון שלא מוגדר – נכשל מיד עם הודעה ברורה
    if (typeof MailApp.__outboxStatus !== 'function') throw new AppError('VALIDATION', 'בדיקת חשבון שליחה זמינה רק באתר ב-Cloudflare');
    var opts = {
      to: to,
      subject: 'בדיקת שליחת מיילים – חשבון ' + relay,
      htmlBody: '<div dir="rtl" style="font-family:Arial,sans-serif">זהו מייל בדיקה מאתר ההזמנות, שנשלח דרך חשבון ה-Gmail מספר ' + relay + '.<br>אם הוא הגיע – השליחה מהחשבון הזה תקינה.</div>',
      name: Settings.get('mailFromName') || APP.NAME,
      __relay: relay
    };
    var replyTo = Settings.get('replyTo');
    if (replyTo) opts.replyTo = replyTo;
    var id = MailApp.sendEmail(opts);
    Audit.log(actor, 'EMAIL_TEST', 'Email', String(id || ''), { relay: relay });
    return { id: id, relay: relay };
  }

  function testStatus(id) {
    if (typeof MailApp.__outboxStatus !== 'function') return null;
    return MailApp.__outboxStatus(Number(id));
  }

  /** סיכום לכל חשבון Gmail (גרסת Cloudflare בלבד; אחרת null). */
  function relayStats() {
    if (typeof MailApp.__relayStats !== 'function') return null;
    var s = MailApp.__relayStats();
    s.relays.forEach(function (r) {
      r.freesAtText = Time.fmt(r.freesAt); r.pausedUntilText = Time.fmt(r.pausedUntil); r.quotaAtText = Time.fmt(r.quotaAt);
    });
    s.nextAtText = Time.fmt(s.nextAt);
    return s;
  }

  return { enqueue: enqueue, trySend: trySend, processQueue: processQueue, stats: stats, list: list, testSend: testSend, testStatus: testStatus, relayStats: relayStats };
})();
