/**
 * כל חישובי הזמן במערכת לפי שעון ישראל (Asia/Jerusalem), כולל מעבר שעון קיץ/חורף.
 * זמנים נשמרים כ-epoch ms.
 */
var Time = (function () {
  var TZ = 'Asia/Jerusalem';
  var override = null;
  var DAY_NAMES = ['', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת', 'ראשון'];

  function now() { return override !== null ? override : Date.now(); }
  /** לשימוש בבדיקות בלבד. */
  function setNow(ms) { override = (ms === null || ms === undefined) ? null : ms; }

  function format(ms, pattern) { return Utilities.formatDate(new Date(ms), TZ, pattern); }

  /** רכיבי תאריך מקומיים. dow: 1=שני ... 5=שישי, 6=שבת, 7=ראשון */
  function parts(ms) {
    var a = format(ms, 'yyyy-MM-dd-HH-mm-ss-u').split('-').map(Number);
    return { y: a[0], m: a[1], d: a[2], h: a[3], mi: a[4], s: a[5], dow: a[6] };
  }

  /** ממיר זמן מקומי בישראל ל-epoch ms. */
  function fromLocal(y, m, d, h, mi) {
    var target = Date.UTC(y, m - 1, d, h || 0, mi || 0);
    var guess = target;
    for (var i = 0; i < 4; i++) {
      var p = parts(guess);
      var asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
      var diff = asUtc - target;
      if (diff === 0) break;
      guess -= diff;
    }
    return guess;
  }

  function hhmm(s) {
    var m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(s || '').trim());
    if (!m) throw new AppError('VALIDATION', 'שעה לא תקינה: ' + s);
    return { h: Number(m[1]), m: Number(m[2]) };
  }

  /** היום המקומי של ms + dayOffset ימים, בשעה hh:mm (שעון ישראל). */
  function atDay(ms, dayOffset, time) {
    var p = parts(ms);
    var d = new Date(Date.UTC(p.y, p.m - 1, p.d + (dayOffset || 0)));
    var t = hhmm(time);
    return fromLocal(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), t.h, t.m);
  }

  function minutesOfDay(ms) { var p = parts(ms); return p.h * 60 + p.mi; }
  function dayKey(ms) { return format(ms, 'yyyy-MM-dd'); }

  /** חלון השבת: מיום שישי בצהריים ועד שבת 22:00 (ניתן להגדרה). */
  function quietWindow() {
    return {
      startDow: Number(Settings.get('quietStartDow')),
      start: hhmm(Settings.get('quietStartTime')),
      endDow: Number(Settings.get('quietEndDow')),
      end: hhmm(Settings.get('quietEndTime'))
    };
  }
  function isQuiet(ms) {
    var w = quietWindow();
    var p = parts(ms);
    var mins = p.h * 60 + p.mi;
    var startMins = w.start.h * 60 + w.start.m;
    var endMins = w.end.h * 60 + w.end.m;
    // מיקום ביחס לתחילת החלון, בדקות שבועיות
    var pos = (((p.dow - w.startDow + 7) % 7) * 1440) + mins - startMins;
    var len = (((w.endDow - w.startDow + 7) % 7) * 1440) + endMins - startMins;
    if (pos < 0) pos += 7 * 1440;
    return pos >= 0 && pos < len;
  }
  /** המועד המוקדם ביותר >= ms שבו מותר לשלוח דוא"ל. */
  function nextAllowed(ms) {
    if (!isQuiet(ms)) return ms;
    var w = quietWindow();
    var p = parts(ms);
    var days = (w.endDow - p.dow + 7) % 7;
    return atDay(ms, days, ('0' + w.end.h).slice(-2) + ':' + ('0' + w.end.m).slice(-2));
  }

  function fmt(ms) { return ms ? format(ms, 'dd/MM/yyyy HH:mm') : ''; }
  function fmtDate(ms) { return ms ? format(ms, 'dd/MM/yyyy') : ''; }
  function fmtLong(ms) {
    if (!ms) return '';
    return 'יום ' + DAY_NAMES[parts(ms).dow] + ', ' + fmt(ms);
  }
  /** ערך עבור <input type="datetime-local"> */
  function toInput(ms) { return ms ? format(ms, 'yyyy-MM-dd') + 'T' + format(ms, 'HH:mm') : ''; }
  function fromInput(s) {
    if (s === null || s === undefined || s === '') return null;
    if (typeof s === 'number') return s;
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(s));
    if (!m) throw new AppError('VALIDATION', 'תאריך/שעה לא תקינים');
    return fromLocal(+m[1], +m[2], +m[3], +m[4], +m[5]);
  }

  return {
    TZ: TZ, now: now, setNow: setNow, format: format, parts: parts, fromLocal: fromLocal, hhmm: hhmm,
    atDay: atDay, minutesOfDay: minutesOfDay, dayKey: dayKey, isQuiet: isQuiet, nextAllowed: nextAllowed,
    fmt: fmt, fmtDate: fmtDate, fmtLong: fmtLong, toInput: toInput, fromInput: fromInput
  };
})();
