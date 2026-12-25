/**
 * הגדרות עסקיות הניתנות לעריכה בממשק הניהול (נשמרות בגיליון Settings).
 * הגדרות אלו קבועות בין מכירות ושינוי חל מיד.
 */
/** אמצעי תשלום לסימון ידני של תשלום שהתקבל (המנהל). NEDARIM – תשלום שמופיע בנדרים פלוס; השאר – מחוץ לנדרים. */
var PAY_METHODS = { NEDARIM: 'נדרים פלוס', CHECK: 'צ\'ק', CASH: 'מזומן', TRANSFER: 'העברה בנקאית', OTHER: 'אחר' };
var PAY_METHOD_PHRASE = { NEDARIM: 'תשלום בנדרים פלוס', CHECK: 'תשלום בצ\'ק', CASH: 'תשלום במזומן', TRANSFER: 'תשלום בהעברה בנקאית', OTHER: 'תשלום מחוץ לנדרים פלוס' };

var EMAIL_TYPES = {
  ORDER_CONFIRMED: 'אישור הזמנה ללקוח',
  ORDER_UPDATED: 'עדכון הזמנה (שינוי פריטים/תחנה)',
  ORDER_CANCELLED: 'ביטול הזמנה',
  PRICE_CHANGE: 'הודעה על שינוי מחירים',
  SALE_OPENED: 'הודעה לכל הלקוחות על פתיחת מכירה (כולל יתרת זיכוי או חוב)',
  DRAFT_REMINDER: 'תזכורת בוקר – סל שלא אושר',
  CLOSING_REMINDER: 'תזכורת לקראת סגירת המכירה',
  WEIGHTS_OPENED: 'הודעה על פתיחת טבלת המשקלים',
  WEIGHTS_REMINDER: 'תזכורת להשלמת עדכון משקלים (יום שלישי)',
  WEIGHTS_READY: 'המשקלים נרשמו – נא לבדוק שהם תואמים (אחרי «משקלים מהדף»)',
  CHARGE_RECEIPT: 'סיכום חיוב סופי',
  CHARGE_FAILED: 'כישלון חיוב + קישור לעדכון אמצעי תשלום',
  PAYMENT_REQUEST: 'בקשת תשלום בקישור (נדרים פלוס) לאחר אישור המשקלים',
  PAY_DEADLINE_REMINDER: 'תזכורת לפני המועד האחרון לתשלום מראש (הזמנה שלא שולמה תבוטל)',
  ORDER_KEPT_UNPAID: 'ההזמנה נקלטה אף שלא שולמה – נא לשלם בהקדם (נשלח רק כשהמנהל שולח)',
  STATION_MIN_WARNING: 'אזהרה: בתחנה חסרים קרטונים למינימום וההזמנות בה עלולות להתבטל',
  ORDER_ARRIVED: 'העופות או הכבד הגיעו לתחנה (נשלח רק כשהמנהל שולח)',
  DEBT_REMINDER: 'תזכורת על יתרה לתשלום (נשלח רק כשהמנהל שולח ממסך «חובות פתוחים»)',
  CREDIT_EARNED: 'הפרש משקל שנשמר כזיכוי (גבייה מראש)',
  CREDIT_CORRECTION: 'תיקון הודעת זיכוי שגויה – תשלום שנרשם פעמיים (נשלח רק באישור המנהל)',
  CARD_APPROVE: 'חיוב אחרי השקילה: המשקלים מוכנים, נא לאשר (כולל תזכורות)',
  CARD_DECLINED: 'חיוב אחרי השקילה: הכרטיס סורב, נא להחליף כרטיס או לשלם בקישור',
  WEIGHT_FIX: 'עדכון המשקל המרבי אחרי טעות (נשלח רק באישור המנהל)',
  PASSWORD_RESET: 'קוד חד-פעמי לשחזור סיסמה',
  ADMIN_ALERT: 'התראות למנהל (תקלות סגירה/תשלום)'
};

var Settings = (function () {
  var DEFAULTS = {
    businessName: 'מכירת עופות',
    subtitle: '',
    contactEmail: '',
    whatsappNumber: '',            // וואטסאפ עסקי: כפתור «כתבו לנו בוואטסאפ» באתר ובמיילים. ריק = ללא כפתור
    footerText: '',
    termsUrl: '',
    accessibilityUrl: '',
    mailFromName: 'מכירת עופות',
    replyTo: '',
    adminAlertEmails: '',
    defaultOrderFee: 0,
    posStationFee: 3,              // קופה: דמי תחנה שמתווספים לכל עסקה (שורה נפרדת; המנהל יכול לבטל בעסקה)
    maxCartonsPerProduct: 30,
    morningReminderTime: '08:00',
    closingReminderHoursBefore: 24,
    weightsOpenTime: '08:00',
    weightsReminderDayOffset: 2,   // היום השלישי (יום הפתיחה = יום 1)
    weightsReminderTime: '21:30',
    defaultChargeDayOffset: 3,     // היום הרביעי
    defaultChargeTime: '10:00',
    quietStartDow: 5,              // שישי (1=שני ... 7=ראשון)
    quietStartTime: '12:00',
    quietEndDow: 6,                // שבת
    quietEndTime: '22:00',
    sessionDays: 30,
    backupKeep: 30,
    paymentLinkUrl: '',            // קישור לדף התשלום בנדרים פלוס. ריק = סליקת אשראי (Cardcom/סימולציה)
    maxInstallments: 3,            // בקישור לנדרים פלוס: עד כמה תשלומים הלקוח יכול לבחור (1 = תשלום אחד בלבד)
    prepayMax: true,
    profitPerKg: 1,                // סיכום כספי: רווח ל-1 ק"ג שנמכר (₪)
    profitPerUnit: 3,              // סיכום כספי: רווח ליחידה שנמכרה, למשל חבילת כבד (₪)
    stationFeePerOrder: 3,         // סיכום כספי: כמה מדמי ההזמנה עוברים לנציג התחנה על כל הזמנה מאושרת (₪)
    payDeadlineHours: 0,           // גבייה מראש: תוך כמה שעות מאישור ההזמנה צריך לשלם (0 = ללא מועד אחרון). ראו Unpaid.gs
    payReminderHoursBefore: 6,     // תזכורת במייל – כמה שעות לפני המועד האחרון (0 = ללא)
    stationMinEnabled: false,      // מתג ראשי: האם מינימום הקרטונים לתחנה פעיל. כבוי = אין אזהרות, התראות או ביטולים
    stationMinWarnHours: 24,       // מינימום קרטונים לתחנה: אזהרה ללקוחות – כמה שעות לפני הסגירה (0 = ללא). ראו StationMin.gs
    stationMinCheckHours: 2,       // בדיקת המינימום – כמה שעות לפני הסגירה (0 = ללא)
    autoCancelStations: false,     // בבדיקה: ביטול אוטומטי של תחנה שלא הגיעה למינימום. כבוי = התראה, והמנהל מבטל
    autoCancelUnpaid: false,       // אחרי המועד: ביטול אוטומטי. כבוי = התראה, והמנהל מבטל מהרשימה               // בתשלום בקישור: גבייה באישור ההזמנה לפי המשקל המרבי; ההפרש אחרי השקילה נשמר כזיכוי למכירה הבאה
    confirmPauseUntil: '',         // חסימה זמנית של אישור הזמנות עד מועד זה (yyyy-MM-ddTHH:mm, שעון ישראל). ריק = ללא חסימה
    weightsPauseUntil: '',         // חסימה זמנית של עדכון המשקלים ללקוחות עד מועד זה. ריק = ללא חסימה
    labelLayout: '',               // כיול הדפסת המדבקות (מ"מ) על גיליון A4 של 15 מדבקות 70×50.8 – ראו LABEL_LAYOUT
    lastMorningReminderDay: '',
    pauseReminderSentFor: ''       // פנימי: לאיזו חסימה כבר נשלחה התזכורת שבסיומה
  };
  var TIME_KEYS = ['morningReminderTime', 'weightsOpenTime', 'weightsReminderTime', 'defaultChargeTime', 'quietStartTime', 'quietEndTime'];
  var INTERNAL = ['lastMorningReminderDay', 'pauseReminderSentFor'];
  var EDITABLE = Object.keys(DEFAULTS).filter(function (k) { return INTERNAL.indexOf(k) < 0; });

  function get(key) {
    var row = Db.get('Settings', key);
    if (row && row.value !== null && row.value !== undefined) return row.value;
    return DEFAULTS[key];
  }
  function setRaw(key, value, actor) {
    Db.upsert('Settings', { key: key, value: value, updatedAt: Time.now(), updatedBy: actor ? actor.id : 'system' });
  }
  function emailEnabled(type) {
    var row = Db.get('Settings', 'email.' + type);
    return !(row && row.value === false);   // ברירת מחדל: מופעל
  }
  function all() {
    var out = {};
    EDITABLE.forEach(function (k) { out[k] = get(k); });
    return out;
  }
  function emailToggles() {
    return Object.keys(EMAIL_TYPES).map(function (t) {
      return { type: t, label: EMAIL_TYPES[t], enabled: emailEnabled(t) };
    });
  }
  function validate(key, v) {
    var def = DEFAULTS[key];
    if (TIME_KEYS.indexOf(key) >= 0) { Time.hhmm(v); return String(v).trim(); }
    if (typeof def === 'number') {
      var n = Number(v);
      Util.assert(isFinite(n) && n >= 0, 'VALIDATION', 'ערך לא תקין עבור ' + key);
      if (key === 'maxInstallments') Util.assert(n >= 1 && n <= 36 && Math.floor(n) === n, 'VALIDATION', 'מספר התשלומים חייב להיות בין 1 ל-36');
      if (key === 'quietStartDow' || key === 'quietEndDow') Util.assert(n >= 1 && n <= 7, 'VALIDATION', 'יום בשבוע 1–7');
      return n;
    }
    if ((key === 'termsUrl' || key === 'accessibilityUrl') && v) Util.assert(/^https:\/\/[^\s"'<>]+$/.test(String(v).trim()), 'VALIDATION', 'כתובת קישור חייבת להתחיל ב-https://');
    if (key === 'paymentLinkUrl' && v) {
      v = String(v).trim();
      Util.assert(/^https:\/\/(nedar\.im|(www\.)?matara\.pro)\/[^\s"'<>#]+$/.test(v), 'VALIDATION', 'קישור התשלום חייב להיות קישור של נדרים פלוס (https://nedar.im/...)');
      return v.slice(0, 300);
    }
    if (key === 'labelLayout') return labelLayout(v);
    if (typeof def === 'boolean') return v === true || v === 'true' || v === 1 || v === '1' || v === 'on';
    if (key === 'confirmPauseUntil' || key === 'weightsPauseUntil') {
      if (v === null || v === undefined || String(v).trim() === '') return '';
      return Time.toInput(Time.fromInput(String(v).trim()));
    }
    if (key === 'contactEmail' && v) Util.assert(Util.isEmail(String(v).trim()), 'VALIDATION', 'כתובת מייל ליצירת קשר לא תקינה');
    if (key === 'whatsappNumber') {
      v = String(v || '').replace(/[^\d]/g, '').replace(/^972/, '0');
      if (v) Util.assert(/^0\d{8,9}$/.test(v), 'VALIDATION', 'מספר הוואטסאפ לא תקין. כותבים מספר ישראלי מלא, למשל 05X-XXXXXXX');
      return v;
    }
    if (key === 'replyTo' && v) Util.assert(Util.isEmail(v), 'VALIDATION', 'כתובת Reply-To לא תקינה');
    if (key === 'adminAlertEmails' && v) {
      String(v).split(',').forEach(function (e) { Util.assert(Util.isEmail(e.trim()), 'VALIDATION', 'כתובת מנהל לא תקינה: ' + e); });
    }
    return Util.str(v, 500);
  }
  /** כיול המדבקות: רק שדות מוכרים, מספרים בטווח (מ"מ). */
  /**
   * גיליון A4 עם 15 מדבקות: 3 לרוחב × 5 לאורך, כל מדבקה 70×50.8 מ"מ (TopStick 8738, בלי רווח ביניהן):
   * המדבקות מגיעות עד קצה הדף לרוחב, ומלמעלה ומלמטה 21.5 מ"מ. שטח ההדפסה (60×50) ממורכז במדבקה – 5 מ"מ מכל צד,
   * כי רוב המדפסות לא מדפיסות עד קצה הדף.
   * [מינימום, מקסימום, ברירת מחדל] במ"מ. offsetX/offsetY – הזזה כללית של כל הדף לתיקון סטייה של המדפסת.
   * sheet – סוג הגיליון; כיול שנשמר לגיליון אחר (8 מדבקות, או 15 של 60×50) לא נטען.
   */
  var LABEL_SHEET = '70x50.8';
  var LABEL_LAYOUT = {
    offsetX: [-15, 15, 0], offsetY: [-15, 15, 0], top: [0, 40, 21.5], side: [0, 30, 0], pitchX: [56, 70, 70], pitchY: [46, 54, 50.8]
  };
  var LABEL_COLS = 3, LABEL_ROWS = 5, LABEL_NET_W = 60, LABEL_NET_H = 50;
  function labelLayout(v) {
    if (v === '' || v == null) return '';
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { throw new AppError('VALIDATION', 'כיול המדבקות לא תקין'); } }
    Util.assert(v && typeof v === 'object', 'VALIDATION', 'כיול המדבקות לא תקין');
    var out = {};
    Object.keys(LABEL_LAYOUT).forEach(function (k) {
      var r = LABEL_LAYOUT[k], n = v[k] === '' || v[k] == null ? r[2] : Number(v[k]);
      Util.assert(isFinite(n) && n >= r[0] && n <= r[1], 'VALIDATION', 'ערך כיול מחוץ לטווח (' + r[0] + ' עד ' + r[1] + ' מ"מ)');
      out[k] = Math.round(n * 10) / 10;
    });
    Util.assert(out.top + LABEL_ROWS * out.pitchY <= 297.05, 'VALIDATION', 'המדבקות לא נכנסות לגובה דף A4 – הקטינו את השוליים העליונים או את גובה המשבצת');
    Util.assert(out.side + LABEL_COLS * out.pitchX <= 210.05, 'VALIDATION', 'המדבקות לא נכנסות לרוחב דף A4 – הקטינו את השוליים או את רוחב המשבצת');
    out.sheet = LABEL_SHEET;
    return out;
  }
  /** הכיול השמור, ולכל שדה חסר (או כיול ישן במבנה אחר) – ברירת המחדל. כולל את קבועי הגיליון. */
  function labelLayoutOrDefault() {
    var v = get('labelLayout'), out = {};
    if (!v || typeof v !== 'object' || v.sheet !== LABEL_SHEET) v = {};
    Object.keys(LABEL_LAYOUT).forEach(function (k) { var n = Number(v[k]); out[k] = v[k] != null && v[k] !== '' && isFinite(n) ? n : LABEL_LAYOUT[k][2]; });
    out.cols = LABEL_COLS; out.rows = LABEL_ROWS; out.netW = LABEL_NET_W; out.netH = LABEL_NET_H;
    return out;
  }
  function save(actor, values, toggles) {
    var changed = {};
    Object.keys(values || {}).forEach(function (k) {
      if (EDITABLE.indexOf(k) < 0) return;
      var v = validate(k, values[k]);
      if ((k === 'confirmPauseUntil' || k === 'weightsPauseUntil') && v && v !== get(k)) Util.assert(Time.fromInput(v) > Time.now(), 'VALIDATION', 'מועד סיום החסימה חייב להיות בעתיד');
      if (v !== get(k)) { setRaw(k, v, actor); changed[k] = v; }
    });
    Object.keys(toggles || {}).forEach(function (t) {
      if (!EMAIL_TYPES[t]) return;
      var on = !!toggles[t];
      if (on !== emailEnabled(t)) { setRaw('email.' + t, on, actor); changed['email.' + t] = on; }
    });
    if (Object.keys(changed).length) Audit.log(actor, 'SETTINGS_CHANGED', 'Settings', '', changed);
    return { settings: all(), toggles: emailToggles() };
  }
  /** חסימה זמנית של אישור הזמנות: null כשאין חסימה (או שהמועד עבר), אחרת המועד והודעה ללקוח. */
  function confirmPause() {
    var s = get('confirmPauseUntil');
    if (!s) return null;
    var until;
    try { until = Time.fromInput(s); } catch (e) { return null; }
    if (!until || Time.now() >= until) return null;
    var when = Time.fmtLong(until).replace(/ (\d{2}:\d{2})$/, ' בשעה $1');
    return { until: until, untilText: when, message: 'אישור הזמנות חסום כרגע. החל מ' + when + ' ניתן יהיה לסגור הזמנות. הסל שלך נשמר, ובמועד זה תישלח אליך הודעה בדוא"ל לסגירת ההזמנה.' };
  }
  /** מועד סיום של חסימה (גם אם כבר עברה); 0 כשלא הוגדרה. */
  function pauseEnd(key) {
    var s = get(key);
    if (!s) return 0;
    try { return Time.fromInput(s) || 0; } catch (e) { return 0; }
  }
  /** חסימה זמנית של עדכון המשקלים (ללקוחות): null כשאין חסימה פעילה. */
  function weightsPause() {
    var until = pauseEnd('weightsPauseUntil');
    if (!until || Time.now() >= until) return null;
    var when = Time.fmtLong(until).replace(/ (\d{2}:\d{2})$/, ' בשעה $1');
    return { until: until, untilText: when, message: 'עדכון המשקלים מושהה כרגע. החל מ' + when + ' ניתן יהיה להמשיך. המשקלים שכבר הזנת נשמרו.' };
  }
  function alertRecipients() {
    var list = String(get('adminAlertEmails') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    return list.length ? list : Config.adminEmails();
  }

  return {
    DEFAULTS: DEFAULTS, get: get, setRaw: setRaw, emailEnabled: emailEnabled, all: all,
    emailToggles: emailToggles, save: save, alertRecipients: alertRecipients, confirmPause: confirmPause, weightsPause: weightsPause, pauseEnd: pauseEnd, labelLayout: labelLayoutOrDefault
  };
})();
