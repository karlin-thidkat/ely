/**
 * האתר הישן (Apps Script + Google Sheets) הוחלף באתר ב-Cloudflare.
 * קובץ זה קיים רק בגרסת Apps Script (לא נכלל בבנייה של Cloudflare ולא בבדיקות):
 * - דף האתר והקריאות לשרת מפנים לכתובת החדשה;
 * - התזמונים האוטומטיים (tick / dailyMaintenance) מוחקים את עצמם בהפעלה הבאה;
 * - נשאר פעיל רק שליח הדוא"ל (?hook=mail), שדרכו האתר ב-Cloudflare שולח מיילים מ-Gmail.
 * הנתונים בגיליון נשארים כמו שהם (לקריאה בלבד).
 */
var RETIRED_TO = 'https://orders.karlin-ofot.workers.dev/';

/** מוחק את כל התזמונים של הפרויקט (נקרא מהתזמונים עצמם). */
function retiredStopTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
}

/** דף קצר עם קישור לאתר החדש. */
function retiredPage_() {
  var url = Util.escapeHtml(RETIRED_TO);
  return HtmlService.createHtmlOutput(
    '<div dir="rtl" style="font-family:Arial,sans-serif;text-align:center;margin-top:60px">' +
    '<h2>המערכת עברה לכתובת חדשה</h2><p><a href="' + url + '" target="_top" style="font-size:18px">' + url + '</a></p></div>')
    .setTitle('המערכת עברה לכתובת חדשה');
}
