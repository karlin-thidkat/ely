/**
 * התקנה ותחזוקה – להרצה ידנית מעורך Apps Script ע"י בעל המערכת.
 *   setup()            – יוצר/מעדכן את קובץ ה-DB, הגיליונות, התיקיות, הסודות והטריגרים. בטוח להרצה חוזרת.
 *   checkConfig()      – מציג מצב הגדרות (ללא חשיפת ערכי סודות).
 *   installTriggers()  – מתקין מחדש את הטריגרים.
 */
function setup() {
  var props = PropertiesService.getScriptProperties();
  var env = props.getProperty('ENV') || 'dev';
  if (!props.getProperty('ENV')) props.setProperty('ENV', env);
  if (!props.getProperty('CARDCOM_MODE')) props.setProperty('CARDCOM_MODE', env === 'prod' ? 'production' : 'mock');

  var root = ensureFolder_('ROOT_FOLDER_ID', 'מערכת מכירת עופות (' + env + ')', null);
  ensureFolder_('SALES_FOLDER_ID', 'דוחות מכירות', root);
  ensureFolder_('BACKUP_FOLDER_ID', 'גיבויים', root);

  if (!props.getProperty('DB_SPREADSHEET_ID')) {
    var created = SpreadsheetApp.create('DB – מכירת עופות (' + env + ')');
    try { DriveApp.getFileById(created.getId()).moveTo(root); } catch (e) { /* ignore */ }
    props.setProperty('DB_SPREADSHEET_ID', created.getId());
  }
  if (!props.getProperty('PASSWORD_PEPPER')) props.setProperty('PASSWORD_PEPPER', Util.token());
  if (!props.getProperty('WEBHOOK_SECRET')) props.setProperty('WEBHOOK_SECRET', Util.token());
  Config.reset();
  Db.resetAll();

  var ss = SpreadsheetApp.openById(props.getProperty('DB_SPREADSHEET_ID'));
  try { ss.setSpreadsheetTimeZone(APP.TZ); } catch (e) { /* ignore */ }
  var defs = Db.parsedDefs();
  Object.keys(defs).forEach(function (name) {
    var cols = defs[name].map(function (c) { return c.name; });
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var lastCol = sh.getLastColumn();
    var headers = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
    var missing = cols.filter(function (c) { return headers.indexOf(c) < 0; });
    if (missing.length) {
      var startCol = headers.length + 1;
      if (sh.getMaxColumns() < headers.length + missing.length) sh.insertColumnsAfter(sh.getMaxColumns(), headers.length + missing.length - sh.getMaxColumns());
      sh.getRange(1, startCol, 1, missing.length).setValues([missing]);
    }
    var total = headers.length + missing.length;
    sh.getRange(1, 1, sh.getMaxRows(), total).setNumberFormat('@');
    sh.getRange(1, 1, 1, total).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  ['Sheet1', 'גיליון1'].forEach(function (n) {
    var s = ss.getSheetByName(n);
    if (s && s.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s);
  });

  installTriggers();
  Logger.log('ההתקנה הושלמה. סביבה: %s. קובץ DB: %s', env, ss.getUrl());
  checkConfig();
}

function ensureFolder_(prop, name, parent) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(prop);
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* נוצר מחדש */ }
  }
  var f = parent ? parent.createFolder(name) : DriveApp.createFolder(name);
  props.setProperty(prop, f.getId());
  return f;
}

function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var fn = t.getHandlerFunction();
    if (fn === 'tick' || fn === 'dailyMaintenance') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('dailyMaintenance').timeBased().atHour(3).everyDays(1).inTimezone(APP.TZ).create();
}

function checkConfig() {
  var p = PropertiesService.getScriptProperties().getProperties();
  var secret = ['PASSWORD_PEPPER', 'WEBHOOK_SECRET', 'CARDCOM_API_PASSWORD', 'CARDCOM_API_NAME'];
  var keys = ['ENV', 'DB_SPREADSHEET_ID', 'ROOT_FOLDER_ID', 'SALES_FOLDER_ID', 'BACKUP_FOLDER_ID', 'WEBAPP_URL', 'ADMIN_EMAILS',
    'PASSWORD_PEPPER', 'WEBHOOK_SECRET', 'GOOGLE_CLIENT_ID', 'FRONTEND_URL', 'CARDCOM_MODE', 'CARDCOM_TERMINAL',
    'CARDCOM_API_NAME', 'CARDCOM_API_PASSWORD', 'CARDCOM_API_BASE', 'CARDCOM_HOLD_WITH_TOKEN'];
  var lines = keys.map(function (k) {
    var v = p[k];
    var shown = !v ? '— לא מוגדר —' : (secret.indexOf(k) >= 0 ? '✔ מוגדר (מוסתר)' : v);
    return k + ': ' + shown;
  });
  try { Config.reset(); lines.push('מצב סליקה: ' + Config.cardcomMode()); } catch (e) { lines.push('⚠️ ' + e.message); }
  Logger.log(lines.join('\n'));
  return lines;
}

/**
 * הפעלת שליחת דוא"ל עבור גרסת Cloudflare (דרך Gmail של חשבון זה).
 * יוצר סוד משותף (פעם אחת) ומציג אותו ביומן הביצוע – יש להעתיק אותו ל-Cloudflare:
 *   cd cf  →  npx wrangler secret put GAS_RELAY_SECRET  → להדביק את הערך
 * הרצה חוזרת מציגה את אותו סוד. למחיקה/החלפה: למחוק את MAIL_RELAY_SECRET ב-Script Properties ולהריץ שוב.
 */
function setupMailRelay() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('MAIL_RELAY_SECRET');
  if (!s) { s = Util.token(); props.setProperty('MAIL_RELAY_SECRET', s); }
  Logger.log('שליחת מיילים מ-Cloudflare פעילה.\nהעתיקו את השורה הבאה במלואה והדביקו ב-npx wrangler secret put GAS_RELAY_SECRET:\n' + s);
}
