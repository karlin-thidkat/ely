/**
 * גיבוי יומי של קובץ ה-DB לתיקיית הגיבויים ב-Drive, עם שמירת N העותקים האחרונים.
 * שחזור: ראו docs/OPERATIONS.md.
 */
var Backup = (function () {
  function run() {
    var folderId = Config.get('BACKUP_FOLDER_ID');
    if (!folderId) throw new AppError('CONFIG', 'BACKUP_FOLDER_ID לא הוגדר – יש להריץ setup()');
    var folder = DriveApp.getFolderById(folderId);
    var src = DriveApp.getFileById(Config.require('DB_SPREADSHEET_ID'));
    var name = 'DB-backup-' + Config.env() + '-' + Time.format(Time.now(), 'yyyy-MM-dd_HHmm');
    var copy = src.makeCopy(name, folder);
    prune(folder);
    return { id: copy.getId(), name: name };
  }
  function prune(folder) {
    var keep = Number(Settings.get('backupKeep')) || 30;
    var files = [];
    var it = folder.getFiles();
    while (it.hasNext()) {
      var f = it.next();
      if (/^DB-backup-/.test(f.getName())) files.push(f);
    }
    files.sort(function (a, b) { return b.getDateCreated().getTime() - a.getDateCreated().getTime(); });
    files.slice(keep).forEach(function (f) { f.setTrashed(true); });
  }
  return { run: run };
})();
