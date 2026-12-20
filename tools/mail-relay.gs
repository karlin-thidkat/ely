/**
 * שליח דוא"ל נוסף (חשבון Gmail שני) לאתר ההזמנות ב-Cloudflare.
 * קובץ עצמאי: מדביקים אותו בפרויקט Apps Script חדש בחשבון ה-Gmail הנוסף (script.google.com ← פרויקט חדש).
 *
 * התקנה (פעם אחת):
 *  1. להדביק את כל הקובץ במקום התוכן של Code.gs ולשמור.
 *  2. להריץ את הפונקציה setupRelay (לאשר את ההרשאות לשליחת מייל). ביומן הביצוע יופיע סוד – להעתיק אותו.
 *  3. פריסה ← פריסה חדשה ← סוג: אפליקציית אינטרנט. «הפעלה בתור»: אני. «למי יש גישה»: כל אחד. לפרוס ולהעתיק את כתובת ה-/exec.
 *  4. באתר: GAS_RELAY_URL_2 = כתובת ה-/exec (ב-cf/wrangler.jsonc), והסוד – בפקודה:
 *       cd cf  →  npx wrangler secret put GAS_RELAY_SECRET_2  → להדביק את הסוד
 *
 * אבטחה: כל בקשה חתומה ב-HMAC-SHA256 עם הסוד המשותף ותקפה 10 דקות; בלי חתימה נכונה לא נשלח כלום.
 * התשובה {ok:false, error:'quota'} כשהמכסה היומית של החשבון נגמרה – האתר עובר אז לחשבון האחר.
 * פרוטוקול זהה לשליח שבאתר הישן (Web.gs → mailRelay).
 */

function setupRelay() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('MAIL_RELAY_SECRET');
  if (!s) {
    s = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    props.setProperty('MAIL_RELAY_SECRET', s);
  }
  // בדיקת הרשאה לשליחת מייל (לא שולח כלום)
  var left = MailApp.getRemainingDailyQuota();
  Logger.log('השליח מוכן. מכסה שנותרה היום: ' + left + '\nהסוד (להדביק ב-npx wrangler secret put GAS_RELAY_SECRET_<מספר החשבון: 2, 3, 4…>):\n' + s);
}

function doGet() {
  return ContentService.createTextOutput('mail relay');
}

function doPost(e) {
  var reply = function (o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); };
  if (!e || !e.parameter || e.parameter.hook !== 'mail') return reply({ ok: false, error: 'not found' });
  var secret = PropertiesService.getScriptProperties().getProperty('MAIL_RELAY_SECRET');
  if (!secret) return reply({ ok: false, error: 'disabled' });
  var b = null;
  try { b = JSON.parse((e.postData && e.postData.contents) || ''); } catch (x) { b = null; }
  if (!b || !b.sig || !b.ts) return reply({ ok: false, error: 'bad request' });
  var NL = String.fromCharCode(10);
  var raw = Utilities.computeHmacSha256Signature([String(b.ts), String(b.to), String(b.subject), String(b.html)].join(NL), secret, Utilities.Charset.UTF_8);
  var expect = raw.map(function (x) { var v = (x + 256) % 256; return (v < 16 ? '0' : '') + v.toString(16); }).join('');
  if (!safeEqual_(String(b.sig), expect)) return reply({ ok: false, error: 'forbidden' });
  if (Math.abs(Date.now() - Number(b.ts)) > 10 * 60000) return reply({ ok: false, error: 'expired' });
  var cache = CacheService.getScriptCache();
  if (cache.get('relay:' + expect.slice(0, 40))) return reply({ ok: true, duplicate: true });
  var to = String(b.to || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return reply({ ok: false, error: 'bad recipient' });
  if (MailApp.getRemainingDailyQuota() <= 0) return reply({ ok: false, error: 'quota' });
  var opts = { to: to, subject: String(b.subject).slice(0, 250), htmlBody: String(b.html), name: String(b.name || '').slice(0, 100) || 'מכירת עופות' };
  if (b.replyTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(b.replyTo))) opts.replyTo = String(b.replyTo);
  try {
    MailApp.sendEmail(opts);
  } catch (err) {
    if (/too many times|quota/i.test(String(err))) return reply({ ok: false, error: 'quota' });
    return reply({ ok: false, error: String(err).slice(0, 200) });
  }
  cache.put('relay:' + expect.slice(0, 40), '1', 1200);
  return reply({ ok: true });
}

function safeEqual_(a, b) {
  if (a.length !== b.length) return false;
  var r = 0;
  for (var i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
