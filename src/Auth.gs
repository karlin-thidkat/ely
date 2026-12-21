/**
 * חשבונות לקוחות: הרשמה/כניסה בדוא"ל וסיסמה או באמצעות Google (זיהוי בלבד),
 * שחזור סיסמה בקוד חד-פעמי, מניעת חשבונות כפולים וקישור Google בטוח.
 */
var Auth = (function () {
  var HASH_ITER = 300;
  var RESET_MINUTES = 15;
  var RESET_MAX_ATTEMPTS = 5;
  var RESET_MAX_PER_HOUR = 3;
  var LOGIN_MAX_FAILS = 8;
  var GENERIC_RESET_MSG = 'אם הכתובת רשומה במערכת, יישלח אליה קוד לשחזור סיסמה.';

  function cache() { return CacheService.getScriptCache(); }

  function hashPassword(pw, salt) {
    var pepper = Config.require('PASSWORD_PEPPER');
    var h = salt + ':' + pw;
    for (var i = 0; i < HASH_ITER; i++) h = Util.hmacHex(h + ':' + salt, pepper);
    return h;
  }
  function checkPasswordPolicy(pw) {
    pw = String(pw || '');
    Util.assert(pw.length >= 8 && pw.length <= 128, 'VALIDATION', 'הסיסמה חייבת להכיל לפחות 8 תווים');
    Util.assert(/[A-Za-z֐-׿]/.test(pw) && /\d/.test(pw), 'VALIDATION', 'הסיסמה חייבת לכלול אותיות וספרות');
    return pw;
  }
  function roleFor(email) { return Config.adminEmails().indexOf(email) >= 0 ? 'admin' : 'customer'; }
  function byEmail(email) {
    email = Util.normEmail(email);
    return Db.first('Customers', function (c) { return c.email === email; });
  }

  /** טלפון חובה: ספרות, רווחים ומקפים (ו-+ בהתחלה); 9–15 ספרות. */
  function requirePhone(v) {
    var phone = Util.str(v, 20);
    Util.assert(phone, 'VALIDATION', 'יש להזין מספר טלפון');
    Util.assert(/^\+?[0-9]{9,15}$/.test(phone.replace(/[\s\-]/g, '')), 'VALIDATION', 'מספר טלפון לא תקין');
    return Util.phoneLocal(phone);
  }
  function hasPhone(c) { return !!(c && String(c.phone || '').trim()); }
  /** שם מלא: לפחות שתי מילים (פרטי ומשפחה), ולא כתובת דוא"ל (Google לפעמים לא מחזירה שם). */
  function isFullName(v) { var s = String(v || '').trim(); return /\S+\s+\S+/.test(s) && s.indexOf('@') < 0; }
  function requireFullName(v) {
    var name = Util.str(v, 80);
    Util.assert(isFullName(name), 'VALIDATION', 'יש להזין שם מלא (שם פרטי ושם משפחה)');
    return name;
  }
  /** פיצול שם מלא ישן (לקוחות מלפני השדות הנפרדים): המילה הראשונה = שם פרטי, השאר = שם משפחה. */
  function splitName(v) {
    var s = String(v || '').trim();
    if (!s || s.indexOf('@') >= 0) return { first: '', last: '' };
    var i = s.search(/\s/);
    return i < 0 ? { first: s, last: '' } : { first: s.slice(0, i), last: s.slice(i).trim() };
  }
  function firstNameOf(c) { return String((c && c.firstName) || '').trim() || splitName(c && c.name).first; }
  function lastNameOf(c) { return String((c && c.lastName) || '').trim() || splitName(c && c.name).last; }
  /** שם לתצוגה בכל מסכי הניהול, הדוחות והמדבקות: שם משפחה ואחריו שם פרטי. */
  function displayName(c) {
    if (!c) return '';
    var s = (lastNameOf(c) + ' ' + firstNameOf(c)).trim();
    return s || String(c.name || '').trim();
  }
  /** שם הלקוח של הזמנה (מהכרטיס העדכני; אם הלקוח נמחק – השם שנשמר בהזמנה). */
  function orderCustomerName(o) {
    var c = o && o.customerId ? Db.get('Customers', o.customerId) : null;
    return c ? displayName(c) : String((o && o.customerName) || '');
  }
  function orderCustomerPhone(o) { var c = o && o.customerId ? Db.get('Customers', o.customerId) : null; return c ? Util.phoneLocal(c.phone) : ''; }
  // ---------- תחנת חלוקה קבועה ללקוח (מקטלוג התחנות) ----------
  function activeStations() {
    return Db.where('Stations', function (s) { return s.active; })
      .sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'he'); });
  }
  /** התחנה של הלקוח: שנבחרה בפרטים האישיים (אם עדיין פעילה). כשיש רק תחנה פעילה אחת – היא, בלי צורך לבחור. */
  function stationOf(c) {
    var all = activeStations();
    var mine = c && c.stationId ? all.filter(function (s) { return s.id === c.stationId; })[0] : null;
    return mine || (all.length === 1 ? all[0] : null);
  }
  /** אין תחנות בקטלוג – אין מה לבחור; אחרת חייבת להיות ללקוח תחנה פעילה. */
  function hasStation(c) { return c.role === 'admin' || !activeStations().length || !!stationOf(c); }
  /** פרטים חובה לפני הזמנה: שם הבעל, שם משפחה, טלפון הבעל, כתובת, עיר ותחנת חלוקה. */
  function profileComplete(c) {
    return !!c && hasPhone(c) && !!firstNameOf(c) && !!lastNameOf(c) && String(c.name || '').indexOf('@') < 0 &&
      !!String(c.city || '').trim() && !!String(c.street || '').trim() && hasStation(c);
  }
  /** טלפון האישה – רשות; אם הוזן, בבדיקה כמו הטלפון הראשי. */
  function optionalPhone(v) {
    var s = Util.str(v, 20);
    if (!s) return '';
    Util.assert(/^\+?[0-9]{9,15}$/.test(s.replace(/[\s\-]/g, '')), 'VALIDATION', 'מספר הטלפון של האישה לא תקין');
    return Util.phoneLocal(s);
  }
  /**
   * שם מהטופס: שם פרטי ושם משפחה בשדות נפרדים (או שם מלא – תאימות לאחור).
   * מחזיר { firstName, lastName, name } כש-name הוא «פרטי משפחה» (משמש בכל המסכים והדוחות).
   */
  function readName(p) {
    var first = Util.str(p.firstName, 40), last = Util.str(p.lastName, 60);
    if (!first && !last && p.name != null) { var sp = splitName(requireFullName(p.name)); first = sp.first; last = sp.last; }
    Util.assert(first && first.indexOf('@') < 0, 'VALIDATION', 'יש להזין את שם הבעל');
    Util.assert(last && last.indexOf('@') < 0, 'VALIDATION', 'יש להזין שם משפחה');
    return { firstName: first, lastName: last, name: first + ' ' + last };
  }
  /** עיר, כתובת, שם וטלפון האישה ותחנה – רק השדות שנשלחו (שדה שלא נשלח נשאר כמו שהוא). */
  function readAddress(p, out) {
    if (p.city !== undefined) out.city = Util.str(p.city, 60);
    if (p.street !== undefined) out.street = Util.str(p.street, 100);
    if (p.phone2 !== undefined) out.phone2 = optionalPhone(p.phone2);
    if (p.wifeName !== undefined) out.wifeName = Util.str(p.wifeName, 40);
    if (p.stationId !== undefined) {
      var sid = Util.str(p.stationId, 64);
      Util.assert(!sid || activeStations().some(function (s) { return s.id === sid; }), 'VALIDATION', 'יש לבחור תחנת חלוקה מהרשימה');
      out.stationId = sid;
    }
    return out;
  }
  /** כשיש כמה תחנות פעילות – חובה לבחור אחת (כשיש אחת בלבד היא נקבעת אוטומטית). */
  function requireStation(c) {
    Util.assert(activeStations().length < 2 || (c.stationId && stationOf(c)), 'VALIDATION', 'יש לבחור תחנת חלוקה');
  }

  function publicUser(c) {
    if (!c) return null;
    var st = stationOf(c);
    return {
      id: c.id, name: c.name, email: c.email, phone: Util.phoneLocal(c.phone), role: c.role, hasPassword: !!c.passwordHash, hasGoogle: !!c.googleSub,
      firstName: firstNameOf(c), lastName: lastNameOf(c), displayName: displayName(c), city: c.city || '', street: c.street || '', phone2: Util.phoneLocal(c.phone2),
      wifeName: c.wifeName || '', stationId: st ? st.id : '', stationName: st ? st.name : '',
      profileComplete: profileComplete(c)
    };
  }

  function createSession(c) {
    var tok = Util.token();
    Db.insert('Sessions', {
      tokenHash: Util.sha256Hex(tok), customerId: c.id, createdAt: Time.now(),
      expiresAt: Time.now() + Number(Settings.get('sessionDays') || 30) * 86400000, revoked: false
    });
    var patch = { lastLoginAt: Time.now() };
    var role = roleFor(c.email);
    if (role === 'admin' && c.role !== 'admin') patch.role = 'admin';   // הרשאת מנהל נקבעת רק מ-ADMIN_EMAILS
    Db.update('Customers', c.id, patch);
    return tok;
  }

  /** זיהוי המשתמש לפי אסימון הסשן – נבדק בשרת בכל פעולה. */
  function resolve(token) {
    if (!token || typeof token !== 'string' || token.length < 32 || token.length > 128) return null;
    var h = Util.sha256Hex(token);
    var find = function () { return Db.first('Sessions', function (x) { return x.tokenHash === h; }); };
    var s = find();
    if (!s && Db.isCached('Sessions')) { Db.reload('Sessions'); s = find(); }   // התחברות טרייה שעוד לא במטמון
    if (!s || s.revoked || s.expiresAt < Time.now()) return null;
    var c = Db.get('Customers', s.customerId);
    if (!c && Db.isCached('Customers')) { Db.reload('Customers'); c = Db.get('Customers', s.customerId); }
    if (!c || c.status === 'BLOCKED') return null;
    // מנהל שהוסר מ-ADMIN_EMAILS מאבד הרשאה מיד
    if (c.role === 'admin' && roleFor(c.email) !== 'admin') c.role = 'customer';
    c._sessionId = s.id;
    return c;
  }

  function register(p) {
    var email = Util.normEmail(p.email);
    var nm = readName(p);
    Util.assert(Util.isEmail(email), 'VALIDATION', 'כתובת דוא"ל לא תקינה');
    var phone = requirePhone(p.phone);
    var pw = checkPasswordPolicy(p.password);
    Util.assert(!byEmail(email), 'EMAIL_EXISTS', 'לא ניתן להירשם עם כתובת זו. אם כבר יש לך חשבון – התחבר/י או שחזר/י סיסמה.');
    var salt = Util.uuid();
    var rec = readAddress(p, {
      email: email, name: nm.name, firstName: nm.firstName, lastName: nm.lastName, phone: phone, role: roleFor(email), status: 'ACTIVE',
      passwordSalt: salt, passwordHash: hashPassword(pw, salt)
    });
    if (rec.role !== 'admin') requireStation(rec);
    var c = Db.insert('Customers', rec);
    Audit.log({ id: c.id, role: c.role }, 'CUSTOMER_REGISTERED', 'Customer', c.id, { method: 'password' });
    return { token: createSession(c), user: publicUser(Db.get('Customers', c.id)) };
  }

  function login(p) {
    var email = Util.normEmail(p.email);
    var key = 'lf:' + Util.sha256Hex(email);
    var fails = Number(cache().get(key) || 0);
    Util.assert(fails < LOGIN_MAX_FAILS, 'LOCKED', 'יותר מדי ניסיונות כניסה. נסו שוב בעוד 15 דקות או שחזרו סיסמה.');
    var c = byEmail(email);
    var ok = c && c.passwordHash && c.status !== 'BLOCKED' &&
      Util.safeEqual(hashPassword(String(p.password || ''), c.passwordSalt), c.passwordHash);
    if (!ok) {
      cache().put(key, String(fails + 1), 900);
      throw new AppError('INVALID_LOGIN', 'דוא"ל או סיסמה שגויים');
    }
    cache().remove(key);
    return { token: createSession(c), user: publicUser(Db.get('Customers', c.id)) };
  }

  function logout(user) {
    if (user && user._sessionId) Db.update('Sessions', user._sessionId, { revoked: true });
    return true;
  }

  function requestReset(p) {
    var email = Util.normEmail(p.email);
    if (!Util.isEmail(email)) return { message: GENERIC_RESET_MSG };
    var now = Time.now();
    var recent = Db.where('PasswordResets', function (r) { return r.email === email && r.createdAt > now - 3600000; });
    if (recent.length >= RESET_MAX_PER_HOUR) return { message: GENERIC_RESET_MSG };   // הגבלה שקטה
    var c = byEmail(email);
    if (!c || c.status === 'BLOCKED') {
      // רישום ניסיון גם לכתובת שאינה קיימת, כדי שזמני התגובה וההגבלה יהיו זהים
      Db.insert('PasswordResets', { email: email, codeHash: '', createdAt: now, expiresAt: now, attempts: RESET_MAX_ATTEMPTS, used: true });
      return { message: GENERIC_RESET_MSG };
    }
    issueReset(email, now);
    return { message: GENERIC_RESET_MSG };
  }
  /** קוד חדש: מבטל קודים קודמים, שומר רק hash, ושולח מייל (בעדיפות בתור). מחזיר { row, sendAt }. */
  function issueReset(email, now) {
    // ממתינים קודמים מבוטלים
    Db.where('PasswordResets', function (r) { return r.email === email && !r.used; })
      .forEach(function (r) { Db.update('PasswordResets', r.id, { used: true }); });
    var code = Util.randomDigits(6);
    var sendAt = Time.nextAllowed(now);   // בחלון השבת – הקוד יישלח במוצאי שבת ותוקפו יחושב משם
    Db.insert('PasswordResets', {
      email: email, codeHash: Util.hmacHex(code + ':' + email, Config.require('PASSWORD_PEPPER')),
      createdAt: now, expiresAt: sendAt + RESET_MINUTES * 60000, attempts: 0, used: false
    });
    var row = Email.enqueue('PASSWORD_RESET', email, Templates.passwordReset(code, RESET_MINUTES), { sendNow: true, dueAt: sendAt });
    return { row: row, sendAt: sendAt };
  }
  /**
   * המנהל שולח ללקוח קוד שחזור חדש (כשהקוד לא הגיע). הקוד נשלח רק ללקוח ולא מוצג למנהל.
   * בלי ההגבלה של 3 בשעה, אבל עד 6 קודים בשעה לכתובת. מחזיר את מצב השליחה, למעקב במסך.
   */
  function adminSendReset(actor, p) {
    var c = Db.getOrThrow('Customers', Util.str(p.customerId, 64), 'הלקוח לא נמצא');
    Util.assert(c.status !== 'BLOCKED', 'STATE', 'הלקוח חסום – לא נשלח קוד');
    var email = Util.normEmail(c.email);
    Util.assert(Util.isEmail(email), 'VALIDATION', 'ללקוח אין כתובת דוא"ל תקינה');
    var now = Time.now();
    var recent = Db.where('PasswordResets', function (r) { return r.email === email && r.createdAt > now - 3600000; });
    Util.assert(recent.length < 6, 'RATE_LIMIT', 'נשלחו כבר ' + recent.length + ' קודים לכתובת הזו בשעה האחרונה – כדאי לבדוק קודם את הכתובת ואת תיקיית הספאם, ולנסות שוב מאוחר יותר.');
    var r = issueReset(email, now);
    Util.assert(r.row, 'STATE', 'שליחת מיילי שחזור סיסמה כבויה בהגדרות הדוא"ל');
    Audit.log(actor, 'PASSWORD_RESET_SENT_BY_ADMIN', 'Customer', c.id, null);
    var q = Db.get('EmailQueue', r.row.id) || r.row;
    return { email: email, queued: q.status, outboxId: q.outboxId || 0, lastError: q.lastError || '',
      held: r.sendAt > now, sendAtText: Time.fmt(r.sendAt), minutes: RESET_MINUTES };
  }

  function resetPassword(p) {
    var email = Util.normEmail(p.email);
    var code = Util.str(p.code, 12);
    var now = Time.now();
    var r = Db.where('PasswordResets', function (x) { return x.email === email && !x.used && x.expiresAt > now; })
      .sort(function (a, b) { return b.createdAt - a.createdAt; })[0];
    var invalid = new AppError('INVALID_CODE', 'הקוד שגוי או שפג תוקפו');
    if (!r) throw invalid;
    var attempts = (r.attempts || 0) + 1;
    var match = Util.safeEqual(Util.hmacHex(code + ':' + email, Config.require('PASSWORD_PEPPER')), r.codeHash);
    if (!match) {
      Db.update('PasswordResets', r.id, { attempts: attempts, used: attempts >= RESET_MAX_ATTEMPTS });
      throw invalid;
    }
    var pw = checkPasswordPolicy(p.newPassword);
    var c = byEmail(email);
    if (!c) throw invalid;
    var salt = Util.uuid();
    Db.update('PasswordResets', r.id, { used: true, attempts: attempts });
    Db.update('Customers', c.id, { passwordSalt: salt, passwordHash: hashPassword(pw, salt) });
    Db.where('Sessions', function (s) { return s.customerId === c.id && !s.revoked; })
      .forEach(function (s) { Db.update('Sessions', s.id, { revoked: true }); });
    Audit.log({ id: c.id, role: c.role }, 'PASSWORD_RESET', 'Customer', c.id, null);
    return { token: createSession(c), user: publicUser(Db.get('Customers', c.id)) };
  }

  function updateProfile(user, p) {
    var nm = readName(p);
    var phone = requirePhone(p.phone);
    var before = Db.get('Customers', user.id);
    var patch = readAddress(p, { name: nm.name, firstName: nm.firstName, lastName: nm.lastName, phone: phone });
    if (before.role !== 'admin') requireStation(Object.assign({}, before, patch));
    var c = Db.update('Customers', user.id, patch);
    // החלפת תחנה: ההזמנות במכירות שעדיין פתוחות עוברות לתחנה החדשה
    var oldSt = stationOf(before), newSt = stationOf(c);
    if (newSt && (!oldSt || oldSt.id !== newSt.id)) Orders.applyProfileStation(c, { id: c.id, role: c.role });
    return publicUser(c);
  }

  // ---------- Google (Sign In With Google) – זיהוי והתחברות בלבד ----------
  // הכפתור באתר מחזיר אסימון זהות (ID token) חתום ע"י Google, והשרת מאמת אותו מול Google.
  // נדרש רק Client ID (ציבורי). אין סוד שנשמר במערכת.
  function googleClientId() { return Config.get('GOOGLE_CLIENT_ID', ''); }
  function googleEnabled() { return !!googleClientId(); }

  /** מאמת אסימון זהות של Google בצד השרת. מחזיר פרטי זהות מאומתים. */
  function verifyGoogleIdToken(idToken) {
    Util.assert(googleEnabled(), 'GOOGLE', 'התחברות עם Google אינה מוגדרת');
    idToken = Util.str(idToken, 4096);
    Util.assert(/^[\w-]+\.[\w-]+\.[\w-]+$/.test(idToken), 'GOOGLE', 'אסימון Google לא תקין');
    var resp = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken), { muteHttpExceptions: true });
    Util.assert(resp.getResponseCode() === 200, 'GOOGLE', 'ההתחברות עם Google נכשלה');
    var info = JSON.parse(resp.getContentText() || '{}');
    Util.assert(info.aud === googleClientId(), 'GOOGLE', 'אסימון Google לא תקין');
    Util.assert(info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com', 'GOOGLE', 'אסימון Google לא תקין');
    Util.assert(Number(info.exp) * 1000 > Time.now(), 'GOOGLE', 'פג תוקף אסימון Google');
    Util.assert(String(info.email_verified) === 'true', 'GOOGLE', 'כתובת הדוא"ל בחשבון Google אינה מאומתת');
    Util.assert(info.sub && info.email, 'GOOGLE', 'אסימון Google לא תקין');
    return { sub: String(info.sub), email: Util.normEmail(info.email), name: Util.str(info.name || info.email, 80),
      firstName: Util.str(info.given_name, 40), lastName: Util.str(info.family_name, 60) };
  }

  /**
   * התחברות לאחר אימות Google.
   * - חשבון מקושר → כניסה.
   * - קיים חשבון עם אותה כתובת ללא קישור → נדרש אישור בסיסמה של החשבון הקיים (מניעת השתלטות).
   * - אחרת → יצירת חשבון חדש.
   */
  function googleSignIn(identity) {
    var c = Db.first('Customers', function (x) { return x.googleSub === identity.sub; });
    if (c) {
      Util.assert(c.status !== 'BLOCKED', 'BLOCKED', 'החשבון חסום');
      return { token: createSession(c) };
    }
    var existing = byEmail(identity.email);
    if (existing) {
      var linkToken = Util.token();
      cache().put('glink:' + linkToken, JSON.stringify(identity), 600);
      return { linkToken: linkToken, email: identity.email };
    }
    c = Db.insert('Customers', { email: identity.email, name: identity.name, firstName: identity.firstName || '', lastName: identity.lastName || '',
      role: roleFor(identity.email), status: 'ACTIVE', googleSub: identity.sub });
    Audit.log({ id: c.id, role: c.role }, 'CUSTOMER_REGISTERED', 'Customer', c.id, { method: 'google' });
    return { token: createSession(c) };
  }

  function linkGoogle(p) {
    var raw = cache().get('glink:' + Util.str(p.linkToken, 128));
    Util.assert(raw, 'LINK_EXPIRED', 'פג תוקף בקשת הקישור. התחברו שוב עם Google.');
    var identity = JSON.parse(raw);
    var c = byEmail(identity.email);
    Util.assert(c && c.passwordHash, 'LINK_FAILED', 'לא ניתן לקשר את החשבון');
    var key = 'lf:' + Util.sha256Hex(identity.email);
    var fails = Number(cache().get(key) || 0);
    Util.assert(fails < LOGIN_MAX_FAILS, 'LOCKED', 'יותר מדי ניסיונות. נסו שוב מאוחר יותר.');
    if (!Util.safeEqual(hashPassword(String(p.password || ''), c.passwordSalt), c.passwordHash)) {
      cache().put(key, String(fails + 1), 900);
      throw new AppError('INVALID_LOGIN', 'הסיסמה שגויה');
    }
    Util.assert(!c.googleSub || c.googleSub === identity.sub, 'LINK_FAILED', 'החשבון כבר מקושר לחשבון Google אחר');
    cache().remove('glink:' + p.linkToken);
    Db.update('Customers', c.id, { googleSub: identity.sub });
    Audit.log({ id: c.id, role: c.role }, 'GOOGLE_LINKED', 'Customer', c.id, null);
    return { token: createSession(c), user: publicUser(Db.get('Customers', c.id)) };
  }

  function cleanup() {
    var now = Time.now();
    Db.removeWhere('Sessions', function (s) { return s.expiresAt < now - 86400000 || (s.revoked && s.createdAt < now - 7 * 86400000); });
    Db.removeWhere('PasswordResets', function (r) { return r.createdAt < now - 86400000; });
  }

  /**
   * «לבדיקת שם»: שם משפחה של שתי מילים או יותר, שהמנהל עוד לא בדק. לרוב זה שם ישן שפוצל אוטומטית
   * («שמואל מאיר שיין» → פרטי «שמואל», משפחה «מאיר שיין»).
   */
  function nameCheck(c) {
    if (!c || c.role === 'admin' || c.nameChecked) return false;
    return lastNameOf(c).split(/\s+/).filter(Boolean).length >= 2;
  }
  /** תיקון שם על ידי המנהל: שם פרטי ושם משפחה. השם המתוקן מוצג מיד בכל המסכים, המדבקות והדוחות. */
  function adminSetName(actor, p) {
    var c = Db.getOrThrow('Customers', Util.str(p.customerId, 64), 'הלקוח לא נמצא');
    var nm = readName({ firstName: p.firstName, lastName: p.lastName });
    var before = { firstName: firstNameOf(c), lastName: lastNameOf(c) };
    Db.update('Customers', c.id, { name: nm.name, firstName: nm.firstName, lastName: nm.lastName, nameChecked: true, updatedAt: Time.now() });
    Audit.log(actor, 'CUSTOMER_NAME_FIXED', 'Customer', c.id, { before: before, after: { firstName: nm.firstName, lastName: nm.lastName } });
    return publicUser(Db.get('Customers', c.id));
  }
  function listCustomers() {
    return Db.all('Customers').map(function (c) {
      var u = publicUser(c);
      u.createdAtText = Time.fmt(c.createdAt);
      u.status = c.status;
      u.noPrepay = !!c.noPrepay;
      u.nameCheck = nameCheck(c);
      return u;
    }).sort(function (a, b) { return String(a.displayName).localeCompare(String(b.displayName), 'he'); });
  }

  return {
    register: register, login: login, logout: logout, resolve: resolve, requestReset: requestReset,
    resetPassword: resetPassword, updateProfile: updateProfile, publicUser: publicUser,
    googleEnabled: googleEnabled, googleClientId: googleClientId, verifyGoogleIdToken: verifyGoogleIdToken,
    hasPhone: hasPhone, profileComplete: profileComplete, activeStations: activeStations, stationOf: stationOf, firstNameOf: firstNameOf, lastNameOf: lastNameOf, displayName: displayName, orderCustomerName: orderCustomerName, orderCustomerPhone: orderCustomerPhone, googleSignIn: googleSignIn, linkGoogle: linkGoogle, cleanup: cleanup, listCustomers: listCustomers, adminSetName: adminSetName, adminSendReset: adminSendReset,
    _hashPassword: hashPassword
  };
})();
