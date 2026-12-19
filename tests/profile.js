'use strict';
/**
 * פרטי הרשמה: שם הבעל, שם האישה (רשות), משפחה, טלפון הבעל, טלפון האישה (רשות), כתובת, עיר ותחנה קבועה.
 *   node tests/profile.js            (Apps Script)
 *   RUNTIME=cf node tests/profile.js (Cloudflare)
 * כל הנתונים סינתטיים.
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
const g = load({ props: { ENV: 'prod', CARDCOM_MODE: 'off', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec', FRONTEND_URL: 'https://shop.example.test/' } });
if (!CF) g.setup();
const at = (y, m, d, h, mi) => g.Time.fromLocal(y, m, d, h, mi || 0);
const setNow = (ms) => g.Time.setNow(ms);
const call = (a, p, t) => J(g.Api.handle(a, p || {}, t));
function ok(a, p, t) { const r = call(a, p, t); if (!r.ok) throw new Error(a + ' failed: ' + JSON.stringify(r.error)); return r.data; }
function fails(a, p, t, code) {
  const r = call(a, p, t);
  assert.ok(!r.ok, a + ' should fail' + (code ? ' with ' + code : ''));
  if (code) assert.strictEqual(r.error.code, code, a + ': expected ' + code + ' got ' + r.error.code + ' (' + r.error.message + ')');
  return r.error;
}
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };

setNow(at(2026, 12, 1, 10, 0));
let admin, saleId, whole, stA, stB, stC, catA, catB, catC;
const base = (k, extra) => Object.assign({ firstName: 'יוסף', lastName: 'משפחה' + k, city: 'ביתר', street: 'רחוב ' + k,
  email: k + '@example.test', password: 'Passw0rd' + k.length, phone: '050-0000001' }, extra || {});

console.log('Running registration details tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('one station only: registering without choosing a station gets it automatically', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  catA = ok('admin.catalog.saveStation', { name: 'תחנה א', address: 'כתובת 1' }, admin).id;
  const u = ok('auth.register', base('solo')).user;
  assert.strictEqual(u.stationId, catA);
  assert.strictEqual(u.profileComplete, true);
  const boot = ok('app.boot', {});
  assert.deepStrictEqual(boot.stations.map((s) => s.id), [catA], 'boot lists the active stations for the registration form');
});

test('several stations: station is required, must be an active catalog station; wife fields are optional', () => {
  catB = ok('admin.catalog.saveStation', { name: 'תחנה ב', address: 'כתובת 2' }, admin).id;
  catC = ok('admin.catalog.saveStation', { name: 'תחנה ג', address: 'כתובת 3' }, admin).id;
  const inactive = ok('admin.catalog.saveStation', { name: 'תחנה סגורה', active: false }, admin).id;
  assert.match(fails('auth.register', base('nost'), null, 'VALIDATION').message, /תחנת חלוקה/);
  fails('auth.register', base('bad', { stationId: 'stn_nope' }), null, 'VALIDATION');
  fails('auth.register', base('inact', { stationId: inactive }), null, 'VALIDATION');
  assert.match(fails('auth.register', base('nofirst', { firstName: '', stationId: catA }), null, 'VALIDATION').message, /שם הבעל/);
  fails('auth.register', base('badwife', { stationId: catA, phone2: '12' }), null, 'VALIDATION');
  const u = ok('auth.register', base('full', { stationId: catB, wifeName: 'רחל', phone2: '052-0000002' })).user;
  assert.strictEqual(u.stationId, catB);
  assert.strictEqual(u.stationName, 'תחנה ב');
  assert.strictEqual(u.wifeName, 'רחל');
  assert.strictEqual(u.phone2, '052-0000002');
  assert.strictEqual(u.displayName, 'משפחהfull יוסף', 'display name = family + husband');
  const plain = ok('auth.register', base('plain', { stationId: catA })).user;
  assert.strictEqual(plain.wifeName, '');
  assert.strictEqual(plain.profileComplete, true);
});

test('setup: a sale with three stations', () => {
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40, sortOrder: 1 }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 0 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  whole = v.products[0].id;
  stA = v.stations.find((s) => s.stationId === catA); stB = v.stations.find((s) => s.stationId === catB); stC = v.stations.find((s) => s.stationId === catC);
  assert.ok(stA && stB && stC);
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
});

test('the order goes to the customer\'s fixed station, whatever the browser sends', () => {
  const t = ok('auth.login', { email: 'full@example.test', password: 'Passw0rd4' }).token;
  const d = ok('shop.sale', { saleId }, t);
  assert.strictEqual(d.fixedStationId, stB.id);
  assert.strictEqual(d.myStationName, 'תחנה ב');
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: whole, qty: 1 }], stationId: stA.id }, t);
  const r = ok('shop.confirm', { saleId }, t);
  assert.strictEqual(r.order.confirmedStationId, stB.id);
});

test('changing the station in the profile moves the open order; the admin can still set another station', () => {
  const t = ok('auth.login', { email: 'full@example.test', password: 'Passw0rd4' }).token;
  const me = ok('profile.update', base('full', { stationId: catC, wifeName: 'רחל', phone2: '052-0000002' }), t);
  assert.strictEqual(me.stationId, catC);
  const o = ok('shop.sale', { saleId }, t).order;
  assert.strictEqual(o.confirmedStationId, stC.id, 'the confirmed order moved to the new station');
  assert.ok(g.Db.all('AuditLog').some((a) => a.action === 'ORDER_STATION_FROM_PROFILE'));
  // שינוי סל אחר כך לא מחזיר לתחנה הישנה
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: whole, qty: 2 }], stationId: stA.id }, t);
  assert.strictEqual(ok('shop.confirm', { saleId }, t).order.confirmedStationId, stC.id);
  fails('profile.update', base('full', { stationId: '' }), t, 'VALIDATION');
});

test('existing customer without a station: must complete details before ordering', () => {
  const t = ok('auth.login', { email: 'plain@example.test', password: 'Passw0rd5' }).token;
  const cid = g.Db.all('Customers').find((c) => c.email === 'plain@example.test').id;
  g.Db.update('Customers', cid, { stationId: '' }); g.Db.reset();   // כמו לקוח ותיק שנרשם לפני השינוי
  const boot = ok('app.boot', {}, t);
  assert.strictEqual(boot.user.profileComplete, false);
  fails('shop.saveDraft', { saleId, items: [{ saleProductId: whole, qty: 1 }], stationId: stA.id }, t, 'PROFILE_INCOMPLETE');
  // השלמת פרטים: פרטים קיימים נשמרים, ונבחרת תחנה
  const me = ok('profile.update', base('plain', { stationId: catA }), t);
  assert.strictEqual(me.profileComplete, true);
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: whole, qty: 1 }] }, t);
  assert.strictEqual(ok('shop.confirm', { saleId }, t).order.confirmedStationId, stA.id);
});

test('the customer\'s station is closed in this sale: clear message, nothing confirmed', () => {
  ok('admin.sales.saveStation', { saleId, id: stA.id, name: stA.name, address: stA.address, active: false }, admin);
  const t = ok('auth.register', base('late', { stationId: catA })).token;
  const d = ok('shop.sale', { saleId }, t);
  assert.strictEqual(d.fixedStationId, '');
  assert.strictEqual(d.myStationName, 'תחנה א');
  fails('shop.saveDraft', { saleId, items: [{ saleProductId: whole, qty: 1 }], stationId: stB.id }, t, 'STATION_NOT_IN_SALE');
});

test('the admin is not asked to choose a station', () => {
  assert.strictEqual(ok('app.boot', {}, admin).user.profileComplete, true);
});

test('admin customer list shows wife name, phones and station', () => {
  const list = ok('admin.customers.list', {}, admin);
  const c = list.find((x) => x.email === 'full@example.test');
  assert.strictEqual(c.wifeName, 'רחל');
  assert.strictEqual(c.stationName, 'תחנה ג');
  assert.strictEqual(c.phone2, '052-0000002');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
