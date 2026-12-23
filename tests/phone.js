'use strict';
/**
 * שם מלא וטלפון חובה: ברישום, בעדכון פרופיל, וחסימת מילוי/אישור הזמנה למשתמש שחסר לו אחד מהם
 * (משתמש ותיק בלי טלפון, או כניסה ראשונה עם Google בלי שם מלא).
 *   node tests/phone.js            (Apps Script)
 *   RUNTIME=cf node tests/phone.js (Cloudflare)
 * כל הנתונים סינתטיים (כתובות example.test, מספרים לדוגמה).
 */
const assert = require('assert');
const CF = process.env.RUNTIME === 'cf';
const { load } = require(CF ? './harness-cf' : './harness');

let passed = 0, failed = 0;
const results = [];
function test(name, fn) {
  try { fn(); passed++; results.push('  ✓ ' + name); }
  catch (e) { failed++; results.push('  ✗ ' + name + '\n      ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join('\n      ') : e)); }
}
const J = (x) => JSON.parse(JSON.stringify(x));
const ADMIN = 'admin@example.test';
const g = load({ props: { ENV: 'prod', CARDCOM_MODE: 'off', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec', GOOGLE_CLIENT_ID: 'test-client' } });
if (!CF) g.setup();
const at = (y, m, d, h, mi) => g.Time.fromLocal(y, m, d, h, mi || 0);
const setNow = (ms) => g.Time.setNow(ms);
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
function ok(a, p, t) { const r = call(a, p, t); if (!r.ok) throw new Error(a + ' failed: ' + JSON.stringify(r.error)); return r.data; }
function fails(a, p, t, code) {
  const r = call(a, p, t);
  assert.ok(!r.ok, a + ' should fail with ' + code);
  assert.strictEqual(r.error.code, code, a + ': expected ' + code + ' got ' + r.error.code + ' (' + r.error.message + ')');
  return r.error;
}
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };

setNow(at(2026, 12, 1, 10, 0));
let admin, c1, c1Id, saleId, item, stationId;

console.log('Running phone tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('register: phone is required and validated', () => {
  const base = { name: 'לקוח אחד', email: 'c1@example.test', password: 'Passw0rd1', city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1' };
  assert.ok(/טלפון/.test(fails('auth.register', base, null, 'VALIDATION').message));
  fails('auth.register', Object.assign({}, base, { phone: '   ' }), null, 'VALIDATION');
  fails('auth.register', Object.assign({}, base, { phone: '123' }), null, 'VALIDATION');
  fails('auth.register', Object.assign({}, base, { phone: 'abc-defghij' }), null, 'VALIDATION');
  const r = ok('auth.register', Object.assign({}, base, { phone: '050-1234567' }));
  assert.strictEqual(r.user.phone, '0501234567', 'saved as digits only');
  c1 = r.token; c1Id = r.user.id;
  ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח שתיים', email: 'c2@example.test', password: 'Passw0rd2', phone: '+972 50 123 4567' });
});

test('register: a full name (first and last) is required', () => {
  const base = { email: 'n1@example.test', password: 'Passw0rd1', phone: '050-1234567' };
  assert.ok(/שם מלא/.test(fails('auth.register', Object.assign({ name: 'משה' }, base), null, 'VALIDATION').message));
  fails('auth.register', Object.assign({ name: 'someone@example.test' }, base), null, 'VALIDATION');
  fails('auth.register', Object.assign({ name: '  ' }, base), null, 'VALIDATION');
  fails('profile.update', { name: 'משה', phone: '050-1234567' }, c1, 'VALIDATION');
});

test('profile: phone cannot be removed', () => {
  fails('profile.update', { name: 'לקוח אחד', phone: '' }, c1, 'VALIDATION');
  assert.strictEqual(ok('profile.update', { name: 'לקוח אחד', phone: '052-7654321' }, c1).phone, '0527654321');
});

test('setup: open sale', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-0000000' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00' }, admin).id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  const v = ok('admin.sales.get', { saleId }, admin);
  item = v.products[0].id; stationId = v.stations[0].id;
});

test('existing customer without a phone: cannot fill or confirm an order until a phone is added', () => {
  g.Db.update('Customers', c1Id, { phone: '' }); g.Db.reset();
  assert.ok(!ok('app.boot', {}, c1).user.phone, 'the UI sees the missing phone');
  ok('shop.home', {}, c1);                     // reading still works (the page behind the popup)
  const e = fails('shop.saveDraft', { saleId, items: [{ saleProductId: item, qty: 1 }], stationId }, c1, 'PROFILE_INCOMPLETE');
  assert.ok(/טלפון/.test(e.message));
  fails('shop.confirm', { saleId }, c1, 'PROFILE_INCOMPLETE');
  ok('profile.update', { name: 'לקוח אחד', phone: '050-1234567' }, c1);
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: item, qty: 1 }], stationId }, c1);
  assert.strictEqual(ok('shop.confirm', { saleId }, c1).order.status, 'CONFIRMED');
});

test('first Google sign-in without a full name: ordering is blocked until name and phone are filled', () => {
  ['no-name', 'יוסי'].forEach((kind, i) => {   // Google returned no name (the email is used), or only a first name
    const email = 'g' + i + '@example.test';
    const r = g.Util.withLock(() => g.Auth.googleSignIn({ email, name: kind === 'no-name' ? email : kind, sub: 'sub-' + i, emailVerified: true }));
    const u = ok('app.boot', {}, r.token).user;
    assert.ok(!u.phone, 'no phone from Google');
    fails('shop.saveDraft', { saleId, items: [{ saleProductId: item, qty: 1 }], stationId }, r.token, 'PROFILE_INCOMPLETE');
    fails('profile.update', { name: u.name, phone: '050-1234567', city: 'עיר', street: 'רחוב 2' }, r.token, 'VALIDATION');   // still not a full name
    ok('profile.update', { name: 'יוסי כהן', phone: '050-1234567' }, r.token);
    fails('shop.saveDraft', { saleId, items: [{ saleProductId: item, qty: 1 }], stationId }, r.token, 'PROFILE_INCOMPLETE');   // עדיין חסרים עיר ורחוב
    ok('profile.update', { firstName: 'יוסי', lastName: 'כהן', phone: '050-1234567', city: 'עיר', street: 'רחוב 2' }, r.token);
    ok('shop.saveDraft', { saleId, items: [{ saleProductId: item, qty: 1 }], stationId }, r.token);
  });
});

test('existing customer with a one-word name (and a phone) is also asked to complete it', () => {
  const r = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'דוד לוי', email: 'old@example.test', password: 'Passw0rd7', phone: '050-1234567' });
  g.Db.update('Customers', r.user.id, { name: 'דוד', firstName: '', lastName: '' }); g.Db.reset();   // לקוח ישן: רק שם מלא, בלי שדות נפרדים
  fails('shop.saveDraft', { saleId, items: [{ saleProductId: item, qty: 1 }], stationId }, r.token, 'PROFILE_INCOMPLETE');
});


test('separate first and last name, city, street and an optional second phone', () => {
  const base = { email: 'sep@example.test', password: 'Passw0rd8', phone: '050-1234567' };
  fails('auth.register', Object.assign({ firstName: 'שרה' }, base), null, 'VALIDATION');                 // חסר שם משפחה
  fails('auth.register', Object.assign({ firstName: 'שרה', lastName: 'לוי', phone2: '12' }, base), null, 'VALIDATION');
  const r = ok('auth.register', Object.assign({ firstName: 'שרה', lastName: 'בן דוד', phone2: '02-6543210' }, base));
  assert.strictEqual(r.user.name, 'שרה בן דוד');
  assert.strictEqual(r.user.lastName, 'בן דוד');
  assert.strictEqual(r.user.phone2, '026543210');
  assert.strictEqual(r.user.profileComplete, false, 'city and street are still missing');
  fails('shop.saveDraft', { saleId, items: [{ saleProductId: item, qty: 1 }], stationId }, r.token, 'PROFILE_INCOMPLETE');
  const u = ok('profile.update', { firstName: 'שרה', lastName: 'בן דוד', phone: '050-1234567', city: 'ביתר עילית', street: 'הרב 5' }, r.token);
  assert.strictEqual(u.profileComplete, true);
  assert.strictEqual(u.phone2, '026543210', 'a field that was not sent is kept');
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: item, qty: 1 }], stationId }, r.token);
});

test('existing customer with a full name only: first and last name are split for the form', () => {
  const r = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'אברהם יצחק כהן', email: 'legacy@example.test', password: 'Passw0rd9', phone: '050-1234567' });
  g.Db.update('Customers', r.user.id, { firstName: '', lastName: '' }); g.Db.reset();
  const u = ok('app.boot', {}, r.token).user;
  assert.strictEqual(u.firstName, 'אברהם');
  assert.strictEqual(u.lastName, 'יצחק כהן');
  assert.strictEqual(u.profileComplete, true);
});

test('whatsappNumber: validated, public in boot, link in emails, empty = none', () => {
  const html = () => J(g.Templates.debtReminder({ name: 'לקוח' }, [], 0)).html;
  assert.ok(!/wa\.me/.test(html()));
  const adm = admin;
  fails('admin.settings.save', { settings: { whatsappNumber: '123' } }, adm, 'VALIDATION');
  ok('admin.settings.save', { settings: { whatsappNumber: '+972 50-000-0000' } }, adm);
  assert.strictEqual(ok('app.boot').whatsappNumber, '0500000000');
  assert.ok(html().indexOf('https://wa.me/972500000000') > 0);
  ok('admin.settings.save', { settings: { whatsappNumber: '' } }, adm);
  assert.ok(!/wa\.me/.test(html()));
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
