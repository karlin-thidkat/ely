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

  function publicUser(c) {
    return c ? { id: c.id, name: c.name, email: c.email, phone: c.phone, role: c.role, hasPassword: !!c.passwordHash, hasGoogle: !!c.googleSub } : null;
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
    var s = Db.first('Sessions', function (x) { return x.tokenHash === h; });
    if (!s || s.revoked || s.expiresAt < Time.now()) return null;
    var c = Db.get('Customers', s.customerId);
    if (!c || c.status === 'BLOCKED') return null;
    // מנהל שהוסר מ-ADMIN_EMAILS מאבד הרשאה מיד
    if (c.role === 'admin' && roleFor(c.email) !== 'admin') c.role = 'customer';
    c._sessionId = s.id;
    return c;
  }

  function register(p) {
    var email = Util.normEmail(p.email);
    var name = Util.str(p.name, 80);
    var phone = Util.str(p.phone, 20);
    Util.assert(name.length >= 2, 'VALIDATION', 'יש להזין שם מלא');
    Util.assert(Util.isEmail(email), 'VALIDATION', 'כתובת דוא"ל לא תקינה');
    if (phone) Util.assert(/^[0-9+\-\s]{7,20}$/.test(phone), 'VALIDATION', 'מספר טלפון לא תקין');
    var pw = checkPasswordPolicy(p.password);
    Util.assert(!byEmail(email), 'EMAIL_EXISTS', 'לא ניתן להירשם עם כתובת זו. אם כבר יש לך חשבון – התחבר/י או שחזר/י סיסמה.');
    var salt = Util.uuid();
    var c = Db.insert('Customers', {
      email: email, name: name, phone: phone, role: roleFor(email), status: 'ACTIVE',
      passwordSalt: salt, passwordHash: hashPassword(pw, salt)
    });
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
    // ממתינים קודמים מבוטלים
    Db.where('PasswordResets', function (r) { return r.email === email && !r.used; })
      .forEach(function (r) { Db.update('PasswordResets', r.id, { used: true }); });
    var code = Util.randomDigits(6);
    var sendAt = Time.nextAllowed(now);   // בחלון השבת – הקוד יישלח במוצאי שבת ותוקפו יחושב משם
    Db.insert('PasswordResets', {
      email: email, codeHash: Util.hmacHex(code + ':' + email, Config.require('PASSWORD_PEPPER')),
      createdAt: now, expiresAt: sendAt + RESET_MINUTES * 60000, attempts: 0, used: false
    });
    Email.enqueue('PASSWORD_RESET', email, Templates.passwordReset(code, RESET_MINUTES), { sendNow: true, dueAt: sendAt });
    return { message: GENERIC_RESET_MSG };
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
    var name = Util.str(p.name, 80);
    var phone = Util.str(p.phone, 20);
    Util.assert(name.length >= 2, 'VALIDATION', 'יש להזין שם מלא');
    if (phone) Util.assert(/^[0-9+\-\s]{7,20}$/.test(phone), 'VALIDATION', 'מספר טלפון לא תקין');
    var c = Db.update('Customers', user.id, { name: name, phone: phone });
    return publicUser(c);
  }

  // ---------- Google (OAuth 2.0 Authorization Code) – זיהוי והתחברות בלבד ----------
  function googleEnabled() { return !!(Config.get('GOOGLE_CLIENT_ID') && Config.get('GOOGLE_CLIENT_SECRET')); }

  function googleAuthUrl() {
    if (!googleEnabled()) return '';
    var state = Util.token();
    cache().put('gst:' + state, '1', 1800);
    return 'https://accounts.google.com/o/oauth2/v2/auth?response_type=code' +
      '&client_id=' + encodeURIComponent(Config.get('GOOGLE_CLIENT_ID')) +
      '&redirect_uri=' + encodeURIComponent(Config.frontendUrl()) +
      '&scope=' + encodeURIComponent('openid email profile') +
      '&state=' + state + '&prompt=select_account';
  }

  /** מאמת את קוד ה-OAuth מול Google בצד השרת. מחזיר פרטי זהות מאומתים. */
  function verifyGoogleCode(code, state) {
    Util.assert(state && cache().get('gst:' + state), 'GOOGLE', 'פג תוקף בקשת ההתחברות. נסו שוב.');
    cache().remove('gst:' + state);
    var tokenResp = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
      method: 'post', muteHttpExceptions: true,
      payload: {
        code: code, client_id: Config.require('GOOGLE_CLIENT_ID'), client_secret: Config.require('GOOGLE_CLIENT_SECRET'),
        redirect_uri: Config.frontendUrl(), grant_type: 'authorization_code'
      }
    });
    var tj = JSON.parse(tokenResp.getContentText() || '{}');
    Util.assert(tokenResp.getResponseCode() === 200 && tj.id_token, 'GOOGLE', 'ההתחברות עם Google נכשלה');
    var info = JSON.parse(UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(tj.id_token), { muteHttpExceptions: true }).getContentText() || '{}');
    Util.assert(info.aud === Config.get('GOOGLE_CLIENT_ID'), 'GOOGLE', 'אסימון Google לא תקין');
    Util.assert(info.iss === 'accounts.google.com' || info.iss === 'https://accounts.google.com', 'GOOGLE', 'אסימון Google לא תקין');
    Util.assert(Number(info.exp) * 1000 > Time.now(), 'GOOGLE', 'פג תוקף אסימון Google');
    Util.assert(String(info.email_verified) === 'true', 'GOOGLE', 'כתובת הדוא"ל בחשבון Google אינה מאומתת');
    return { sub: String(info.sub), email: Util.normEmail(info.email), name: Util.str(info.name || info.email, 80) };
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
    c = Db.insert('Customers', { email: identity.email, name: identity.name, role: roleFor(identity.email), status: 'ACTIVE', googleSub: identity.sub });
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

  function listCustomers() {
    return Db.all('Customers').map(function (c) {
      var u = publicUser(c);
      u.createdAtText = Time.fmt(c.createdAt);
      u.status = c.status;
      return u;
    }).sort(function (a, b) { return a.name.localeCompare(b.name, 'he'); });
  }

  return {
    register: register, login: login, logout: logout, resolve: resolve, requestReset: requestReset,
    resetPassword: resetPassword, updateProfile: updateProfile, publicUser: publicUser,
    googleEnabled: googleEnabled, googleAuthUrl: googleAuthUrl, verifyGoogleCode: verifyGoogleCode,
    googleSignIn: googleSignIn, linkGoogle: linkGoogle, cleanup: cleanup, listCustomers: listCustomers,
    _hashPassword: hashPassword
  };
})();
