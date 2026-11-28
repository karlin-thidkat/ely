/**
 * הגדרות סביבה. כל הסודות (מפתחות Cardcom, Google OAuth, Pepper) נשמרים אך ורק
 * ב-Script Properties – לעולם לא בקוד ולא בגיליונות.
 *
 * Script Properties נתמכים:
 *   ENV                  dev | prod                (ברירת מחדל dev)
 *   DB_SPREADSHEET_ID    נוצר ע"י setup()
 *   ROOT_FOLDER_ID / SALES_FOLDER_ID / BACKUP_FOLDER_ID  נוצרים ע"י setup()
 *   WEBAPP_URL           כתובת ה-Web App (exec). אם ריק – ScriptApp.getService().getUrl()
 *   ADMIN_EMAILS         רשימת כתובות מנהלים מופרדת בפסיקים
 *   PASSWORD_PEPPER      נוצר ע"י setup()
 *   WEBHOOK_SECRET       נוצר ע"י setup()
 *   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET  להתחברות עם Google (OAuth Web client)
 *   CARDCOM_MODE         mock | sandbox | production   (ברירת מחדל mock)
 *   CARDCOM_TERMINAL / CARDCOM_API_NAME / CARDCOM_API_PASSWORD
 *   CARDCOM_API_BASE     ברירת מחדל https://secure.cardcom.solutions/api/v11
 *   CARDCOM_HOLD_WITH_TOKEN  true | false – תפיסת מסגרת נוספת בשרת באמצעות Token
 */
var APP = {
  NAME: 'מערכת מכירת עופות',
  TZ: 'Asia/Jerusalem',
  VERSION: '1.0.0'
};

var Config = (function () {
  var cache = null;

  function all() {
    if (!cache) cache = PropertiesService.getScriptProperties().getProperties() || {};
    return cache;
  }
  function get(key, def) {
    var v = all()[key];
    return (v === undefined || v === null || v === '') ? def : v;
  }
  function require_(key) {
    var v = get(key);
    if (v === undefined) throw new AppError('CONFIG', 'חסרה הגדרת מערכת: ' + key);
    return v;
  }
  function set(key, value) {
    PropertiesService.getScriptProperties().setProperty(key, String(value));
    cache = null;
  }
  function env() { return get('ENV', 'dev'); }
  function isProd() { return env() === 'prod'; }

  /** מצב הסליקה, עם הגנה מפני שימוש בייצור בסביבת פיתוח ולהפך. */
  function cardcomMode() {
    var m = get('CARDCOM_MODE', 'mock');
    if (['mock', 'sandbox', 'production'].indexOf(m) < 0) throw new AppError('CONFIG', 'ערך CARDCOM_MODE לא תקין');
    if (m === 'production' && !isProd()) throw new AppError('CONFIG', 'אסור להשתמש במסוף Cardcom של ייצור מחוץ לסביבת ייצור (ENV=prod)');
    if (m !== 'production' && isProd()) throw new AppError('CONFIG', 'בסביבת ייצור חובה CARDCOM_MODE=production');
    return m;
  }
  function webAppUrl() {
    return get('WEBAPP_URL') || ScriptApp.getService().getUrl();
  }
  function adminEmails() {
    return String(get('ADMIN_EMAILS', '')).split(',')
      .map(function (s) { return s.trim().toLowerCase(); })
      .filter(function (s) { return !!s; });
  }
  function reset() { cache = null; }

  return {
    get: get, require: require_, set: set, env: env, isProd: isProd,
    cardcomMode: cardcomMode, webAppUrl: webAppUrl, adminEmails: adminEmails, reset: reset
  };
})();
