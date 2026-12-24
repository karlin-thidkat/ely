/**
 * הגשת האתר (Web App) וקבלת Webhook מ-Cardcom.
 */
function doGet(e) { return typeof RETIRED_TO !== 'undefined' ? retiredPage_() : Web.get(e || {}); }
function doPost(e) { return Web.post(e || {}); }

/** הכללת קובץ HTML בתבנית. */
function include(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }

var Web = (function () {
  var BACKSLASH = String.fromCharCode(92);

  function safe(fn, def) { try { return fn(); } catch (e) { return def; } }

  /** JSON בטוח להטמעה בתוך <script> (ללא "</script>" וללא מפרידי שורה של Unicode). */
  function bootJson(boot) {
    return JSON.stringify(boot)
      .replace(/</g, BACKSLASH + 'u003c')
      .split(String.fromCharCode(0x2028)).join('')
      .split(String.fromCharCode(0x2029)).join('');
  }

  /** מחליט מה להציג עבור בקשת GET (משמש גם את שרת התצוגה המקומי). */
  function page(e) {
    var p = e.parameter || {};
    var boot = { page: '', params: {} };
    try {
      if (p.page) {
        boot.page = String(p.page).replace(/[^a-z]/g, '').slice(0, 20);
        ['op', 'order', 'sale', 'f', 'lp', 'k'].forEach(function (k) {
          if (p[k]) boot.params[k] = String(p[k]).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 64);
        });
      }
    } catch (err) {
      boot.flash = (err && err.name === 'AppError') ? err.message : 'אירעה שגיאה';
    }
    boot.businessName = safe(function () { return Settings.get('businessName'); }, APP.NAME);
    return { kind: 'app', boot: boot };
  }

  function get(e) {
    var r = page(e);
    var t = HtmlService.createTemplateFromFile('ui/Index');
    t.bootJson = bootJson(r.boot);
    return t.evaluate()
      .setTitle(r.boot.businessName || APP.NAME)
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }

  /**
   * POST:
   * 1. ?hook=cardcom – Webhook מ-Cardcom (ראו cardcomHook).
   * 2. גוף JSON {a, p, t} – קריאת API מהאתר החיצוני. נשלחת כ-text/plain וללא עוגיות,
   *    ולכן אינה תלויה בחשבונות ה-Google שמחוברים בדפדפן. ההרשאה נבדקת ב-Api.handle לפי האסימון.
   */
  function post(e) {
    var p = e.parameter || {};
    if (p.hook === 'mail') return mailRelay(e);
    if (p.hook === 'nedarim') return nedarimHook(e);
    if (p.hook) return cardcomHook(e);
    if (typeof RETIRED_TO !== 'undefined') {
      // האתר הישן הוחלף – קריאות API מפנות לכתובת החדשה (קיים רק בגרסת Apps Script)
      return ContentService.createTextOutput(JSON.stringify({ ok: false, error: { code: 'MOVED', message: 'המערכת עברה לכתובת חדשה: ' + RETIRED_TO } }))
        .setMimeType(ContentService.MimeType.JSON);
    }
    var t0 = Date.now();
    var req = null;
    try { req = JSON.parse((e.postData && e.postData.contents) || ''); } catch (x) { req = null; }
    var result = (req && typeof req.a === 'string')
      ? Api.handle(req.a, req.p, req.t)
      : { ok: false, error: { code: 'BAD_REQUEST', message: 'בקשה לא תקינה' } };
    result.ms = Date.now() - t0;   // זמן עיבוד בשרת (לאבחון ביצועים)
    return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
  }

  /**
   * עדכון עסקה מנדרים פלוס (?hook=nedarim). כותרות החתימה מועברות מה-Worker כפרמטרים nts / nsig
   * (ב-Cloudflare בלבד – מכתובת הבקשה הם נמחקים, ומחליפים אותם הערכים מהכותרות). האימות ב-Payments.nedarimWebhook.
   */
  function nedarimHook(e) {
    var p = e.parameter || {};
    var res;
    try { res = Payments.nedarimWebhook((e.postData && e.postData.contents) || '', p.nts, p.nsig, { ip: p.nip, headers: p.nhdr }); }
    catch (err) {
      Util.rethrowControl(err);
      Alerts.safeRaise('NEDARIM_WEBHOOK', 'שגיאה בעיבוד עדכון מנדרים פלוס: ' + (err && err.message), 'Webhook', '', null);
      res = { ok: false, reason: 'ERROR' };
    }
    return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
  }

  /** Webhook מ-Cardcom. מאומת בסוד בכתובת, ותוכן ההודעה לעולם לא נחשב אמין – תמיד מאמתים מול Cardcom. */
  function cardcomHook(e) {
    var p = e.parameter || {};
    var out = function (s) { return ContentService.createTextOutput(s).setMimeType(ContentService.MimeType.TEXT); };
    if (p.hook !== 'cardcom') return out('not found');
    if (!Util.safeEqual(String(p.k || ''), String(Config.get('WEBHOOK_SECRET', '')))) return out('forbidden');
    var lp = '';
    try {
      var body = (e.postData && e.postData.contents) || '';
      var j = null;
      try { j = JSON.parse(body); } catch (x) { j = null; }
      lp = (j && (j.LowProfileId || j.lowProfileId)) || p.LowProfileId || p.lowprofilecode || '';
      lp = String(lp).replace(/[^a-zA-Z0-9\-_]/g, '').slice(0, 64);
      if (!lp) return out('missing');
      Payments.verifyCheckout({ lowProfileId: lp }, 'webhook');
      return out('OK');
    } catch (err) {
      Util.rethrowControl(err);
      Alerts.safeRaise('WEBHOOK_ERROR', 'שגיאה בעיבוד Webhook מ-Cardcom: ' + (err && err.message), 'LowProfile', lp, null);
      return out('ERROR');
    }
  }

  /**
   * שליח דוא"ל עבור גרסת Cloudflare: הבקשה חתומה ב-HMAC עם סוד משותף (MAIL_RELAY_SECRET ב-Script Properties
   * ו-GAS_RELAY_SECRET ב-Cloudflare), ותקפה 10 דקות בלבד. בלי הסוד – כבוי.
   * גוף: { ts, to, subject, html, name, replyTo, sig }  sig = HMAC-SHA256 של ts, to, subject, html מופרדים בשורה חדשה
   */
  function mailRelay(e) {
    var reply = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
    var secret = Config.get('MAIL_RELAY_SECRET', '');
    if (!secret) return reply({ ok: false, error: 'disabled' });
    var b = null;
    try { b = JSON.parse((e.postData && e.postData.contents) || ''); } catch (x) { b = null; }
    if (!b || !b.sig || !b.ts) return reply({ ok: false, error: 'bad request' });
    var NL = String.fromCharCode(10);
    // קידוד UTF-8 מפורש – הנושא והתוכן בעברית, ו-Cloudflare חותם ב-UTF-8
    var raw = Utilities.computeHmacSha256Signature([String(b.ts), String(b.to), String(b.subject), String(b.html)].join(NL), secret, Utilities.Charset.UTF_8);
    var expect = raw.map(function (x) { var v = (x + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16); }).join('');
    if (!Util.safeEqual(String(b.sig), expect)) return reply({ ok: false, error: 'forbidden' });
    if (Math.abs(Time.now() - Number(b.ts)) > 10 * 60000) return reply({ ok: false, error: 'expired' });
    var cache = CacheService.getScriptCache();
    if (cache.get('relay:' + expect.slice(0, 40))) return reply({ ok: true, duplicate: true });
    if (!Util.isEmail(Util.normEmail(b.to))) return reply({ ok: false, error: 'bad recipient' });
    if (MailApp.getRemainingDailyQuota() <= 0) return reply({ ok: false, error: 'quota' });
    var opts = { to: Util.normEmail(b.to), subject: String(b.subject).slice(0, 250), htmlBody: String(b.html), name: String(b.name || APP.NAME).slice(0, 100) };
    if (b.replyTo && Util.isEmail(b.replyTo)) opts.replyTo = String(b.replyTo);
    MailApp.sendEmail(opts);
    cache.put('relay:' + expect.slice(0, 40), '1', 1200);
    return reply({ ok: true });
  }

  return { get: get, post: post, page: page, bootJson: bootJson };
})();
