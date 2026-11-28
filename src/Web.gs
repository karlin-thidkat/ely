/**
 * הגשת האתר (Web App) וקבלת Webhook מ-Cardcom.
 */
function doGet(e) { return Web.get(e || {}); }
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
      if (p.code && p.state) {
        // חזרה מ-Google OAuth – אימות הקוד מול Google בצד השרת
        var identity = Auth.verifyGoogleCode(String(p.code), String(p.state));
        var res = Util.withLock(function () { return Auth.googleSignIn(identity); });
        if (res.token) boot.sessionToken = res.token;
        else boot.googleLink = { linkToken: res.linkToken, email: res.email };
      } else if (p.error && p.state) {
        boot.flash = 'ההתחברות עם Google בוטלה';
      } else if (p.page === 'mockpay') {
        return { kind: 'mockpay', lp: String(p.lp || '').replace(/[^a-zA-Z0-9_]/g, '') };
      } else if (p.page) {
        boot.page = String(p.page).replace(/[^a-z]/g, '').slice(0, 20);
        ['op', 'order', 'sale', 'f'].forEach(function (k) {
          if (p[k]) boot.params[k] = String(p[k]).replace(/[^a-zA-Z0-9_]/g, '').slice(0, 64);
        });
      }
    } catch (err) {
      boot.flash = (err && err.name === 'AppError') ? err.message : 'אירעה שגיאה';
    }
    boot.businessName = safe(function () { return Settings.get('businessName'); }, APP.NAME);
    boot.googleUrl = safe(function () { return Auth.googleAuthUrl(); }, '');
    return { kind: 'app', boot: boot };
  }

  function get(e) {
    var r = page(e);
    if (r.kind === 'mockpay') {
      var mt = HtmlService.createTemplateFromFile('ui/MockPay');
      mt.lp = r.lp;
      return mt.evaluate().setTitle('סימולטור תשלום').addMetaTag('viewport', 'width=device-width, initial-scale=1');
    }
    var t = HtmlService.createTemplateFromFile('ui/Index');
    t.bootJson = bootJson(r.boot);
    return t.evaluate()
      .setTitle(r.boot.businessName || APP.NAME)
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }

  /** Webhook מ-Cardcom. מאומת בסוד בכתובת, ותוכן ההודעה לעולם לא נחשב אמין – תמיד מאמתים מול Cardcom. */
  function post(e) {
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
      Alerts.safeRaise('WEBHOOK_ERROR', 'שגיאה בעיבוד Webhook מ-Cardcom: ' + (err && err.message), 'LowProfile', lp, null);
      return out('ERROR');
    }
  }

  return { get: get, post: post, page: page, bootJson: bootJson };
})();
