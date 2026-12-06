'use strict';
/**
 * חסימה זמנית של אישור הזמנות (Settings.confirmPauseUntil): הלקוחות ממלאים סל בלבד,
 * האישור נחסם עד המועד, ובסיום החסימה יוצאת תזכורת בדוא"ל לכל סל שלא אושר.
 *   node tests/pause.js            (Apps Script)
 *   RUNTIME=cf node tests/pause.js (Cloudflare)
 * כל הנתונים סינתטיים (כתובות example.test, שמות כלליים).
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
// --live: אותן בדיקות בתצורת האתר החי (ENV=prod, ללא סליקה באתר – תשלום בקישור בלבד)
const LIVE = process.argv.includes('--live');
const g = load({ props: Object.assign({ ENV: 'dev', ADMIN_EMAILS: ADMIN, WEBAPP_URL: 'https://app.test/exec' }, LIVE ? { ENV: 'prod', CARDCOM_MODE: 'off' } : {}) });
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
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const queued = (type, to) => rows('EmailQueue').filter((r) => r.type === type && (!to || r.to === to));

setNow(at(2026, 12, 1, 10, 0));
let admin, c1, c2, saleId, prodA, stationId;

console.log('Running confirm-pause tests (' + (CF ? 'Cloudflare' : 'Apps Script') + (LIVE ? ', live config' : '') + ')…');

test('setup: open sale with link payments', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  c1 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח אחד', email: 'c1@example.test', password: 'Passw0rd1', phone: '050-1234567' }).token;
  c2 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח שתיים', email: 'c2@example.test', password: 'Passw0rd2', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירת בדיקה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', distributionAt: '2026-12-11T10:00', orderFee: 0 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  prodA = v.products[0].id; stationId = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();   // המכירה נפתחה; תזכורת הבוקר של היום כבר רצה (אין עדיין סלים)
});

test('setting: a past time is rejected; a future time is saved; empty clears', () => {
  fails('admin.settings.save', { settings: { confirmPauseUntil: '2026-12-05T18:00' } }, admin, 'VALIDATION');
  fails('admin.settings.save', { settings: { confirmPauseUntil: 'tomorrow' } }, admin, 'VALIDATION');
  const s = ok('admin.settings.save', { settings: { confirmPauseUntil: '2026-12-07T18:00' } }, admin).settings;
  assert.strictEqual(s.confirmPauseUntil, '2026-12-07T18:00');
  // re-saving the form with the unchanged value later is fine
  ok('admin.settings.save', { settings: { confirmPauseUntil: '2026-12-07T18:00', businessName: 'מכירת עופות' } }, admin);
});

test('while paused: the cart can be filled, confirming is blocked with a clear message', () => {
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 2 }], stationId }, c1);
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 1 }], stationId }, c2);
  const d = ok('shop.sale', { saleId }, c1);
  assert.ok(d.confirmPause, 'sale screen gets the pause');
  assert.ok(/בשעה 18:00/.test(d.confirmPause.message), d.confirmPause.message);
  assert.ok(/07\/12\/2026/.test(d.confirmPause.message), d.confirmPause.message);
  assert.ok(/הודעה בדוא"ל/.test(d.confirmPause.message), 'tells the customer an email will be sent');
  const e = fails('shop.confirm', { saleId }, c1, 'CONFIRM_PAUSED');
  assert.ok(/חסום/.test(e.message));
  assert.strictEqual(rows('Orders').filter((o) => o.status === 'CONFIRMED').length, 0);
});

test('no "confirm your cart" reminder while confirming is blocked (morning of the pause day)', () => {
  setNow(at(2026, 12, 7, 8, 5)); tick();
  assert.strictEqual(queued('DRAFT_REMINDER').length, 0);
  setNow(at(2026, 12, 7, 17, 55)); tick();
  assert.strictEqual(queued('DRAFT_REMINDER').length, 0);
});

test('when the pause ends: one reminder per unconfirmed cart, and confirming works', () => {
  setNow(at(2026, 12, 7, 18, 0)); tick();
  assert.strictEqual(queued('DRAFT_REMINDER', 'c1@example.test').length, 1);
  assert.strictEqual(queued('DRAFT_REMINDER', 'c2@example.test').length, 1);
  setNow(at(2026, 12, 7, 18, 10)); tick();
  assert.strictEqual(queued('DRAFT_REMINDER').length, 2, 'not sent twice');
  assert.strictEqual(ok('shop.sale', { saleId }, c1).confirmPause, null);
  assert.strictEqual(ok('shop.confirm', { saleId }, c1).status, 'CONFIRMED');
  // next morning: the regular reminder only for the cart that is still unconfirmed
  setNow(at(2026, 12, 8, 8, 5)); tick();
  assert.strictEqual(queued('DRAFT_REMINDER', 'c1@example.test').length, 1);
  assert.strictEqual(queued('DRAFT_REMINDER', 'c2@example.test').length, 2);
});

test('a pause that ends later the same day still sends its reminder after the morning one', () => {
  ok('admin.settings.save', { settings: { confirmPauseUntil: '2026-12-08T13:00' } }, admin);
  fails('shop.confirm', { saleId }, c2, 'CONFIRM_PAUSED');
  setNow(at(2026, 12, 8, 13, 0)); tick();
  assert.strictEqual(queued('DRAFT_REMINDER', 'c2@example.test').length, 3);
  assert.strictEqual(queued('DRAFT_REMINDER', 'c1@example.test').length, 1, 'confirmed order gets no reminder');
  assert.strictEqual(ok('shop.confirm', { saleId }, c2).status, 'CONFIRMED');
});

test('clearing the setting removes the block immediately', () => {
  ok('admin.settings.save', { settings: { confirmPauseUntil: '2026-12-09T10:00' } }, admin);
  assert.ok(ok('shop.sale', { saleId }, c1).confirmPause);
  ok('admin.settings.save', { settings: { confirmPauseUntil: '' } }, admin);
  assert.strictEqual(ok('shop.sale', { saleId }, c1).confirmPause, null);
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
