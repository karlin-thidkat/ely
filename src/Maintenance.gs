/**
 * איפוס נתונים – להרצה ידנית מעורך Apps Script בלבד (אין לכך כפתור באתר).
 *
 *   resetSalesData()  – מוחק מכירות, הזמנות, תשלומים, משקלים, תור דוא"ל, יומנים ותקלות.
 *                       נשמרים: לקוחות, מוצרים / סוגי קרטון / תחנות (הקטלוג) והגדרות.
 *   resetAllData()    – מוחק הכול חוץ מההגדרות (כולל לקוחות וקטלוג). כולם יצטרכו להירשם מחדש,
 *                       כולל המנהל (ההרשאה נשמרת לפי ADMIN_EMAILS).
 *
 * לפני המחיקה נלקח גיבוי מלא של קובץ ה-DB לתיקיית הגיבויים, וקבצי הדוחות של המכירות מועברים לאשפה
 * של Drive (ניתנים לשחזור 30 יום). אם הסליקה במצב ייצור וקיימות מסגרות אשראי פעילות – האיפוס נחסם,
 * כדי לא לאבד מעקב אחרי כסף אמיתי שתפוס אצל לקוחות.
 */
var RESET_KEEP_SALES_ONLY_ = ['Settings', 'Customers', 'CartonTypes', 'Products', 'Stations', 'Notices'];
var RESET_KEEP_ALL_ = ['Settings'];

function resetSalesData() { return resetData_(RESET_KEEP_SALES_ONLY_); }
function resetAllData() { return resetData_(RESET_KEEP_ALL_); }

function resetData_(keep) {
  return Util.withLock(function () {
    var mode = Config.cardcomMode();
    if (mode === 'production') {
      var active = Db.where('Holds', function (h) { return h.status === 'ACTIVE'; });
      if (active.length) {
        throw new Error('האיפוס נחסם: יש ' + active.length + ' מסגרות אשראי פעילות בסליקה אמיתית. יש לסיים/לשחרר אותן קודם.');
      }
    }

    var backup = Backup.run();

    // העברת קבצי הדוחות של המכירות לאשפה (רק כשמוחקים מכירות)
    var trashed = 0;
    if (keep.indexOf('Sales') < 0) {
      Db.all('Sales').forEach(function (s) {
        if (!s.reportFileId) return;
        try { DriveApp.getFileById(s.reportFileId).setTrashed(true); trashed++; } catch (e) { /* כבר לא קיים */ }
      });
    }

    var ss = Db.spreadsheet();
    var cache = null;
    try { cache = CacheService.getScriptCache(); } catch (e) { /* ignore */ }
    var cleared = [];
    Object.keys(Db.parsedDefs()).forEach(function (name) {
      if (keep.indexOf(name) >= 0) return;
      var sh = ss.getSheetByName(name);
      if (sh && sh.getMaxRows() > 1 && sh.getLastRow() > 1) {
        sh.getRange(2, 1, sh.getMaxRows() - 1, sh.getMaxColumns()).clearContent();
        cleared.push(name);
      }
      if (cache) try { cache.remove('dbm:' + name); } catch (e) { /* ignore */ }
    });
    Db.resetAll();

    var msg = 'האיפוס הושלם.\n' +
      'גיבוי לפני האיפוס: ' + backup.name + ' (בתיקיית הגיבויים)\n' +
      'טבלאות שנוקו: ' + (cleared.join(', ') || 'אין – כבר היו ריקות') + '\n' +
      'נשמרו: ' + keep.join(', ') + '\n' +
      'דוחות מכירה שהועברו לאשפה: ' + trashed;
    Logger.log(msg);
    return msg;
  }, 60000);
}
