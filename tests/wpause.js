'use strict';
/**
 * חסימת עדכון משקלים (מנהל): הלקוחות לא יכולים להזין או לאשר; התזכורת והחיוב האוטומטי נדחים.
 *   node tests/wpause.js            (Apps Script)
 *   RUNTIME=cf node tests/wpause.js (Cloudflare)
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
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const sale = () => ok('admin.sales.get', { saleId }, admin).sale;
const items = (pid, qty) => [{ saleProductId: pid, qty }];

setNow(at(2026, 12, 1, 10, 0));
let admin, c1, saleId, o, cartons;

console.log('Running weights-pause tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: confirmed order, weights open (auto-charge on day 4 at 10:00)', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  c1 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח אחד', email: 'c1@example.test', password: 'Passw0rd1', phone: '050-0000000' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  ok('shop.saveDraft', { saleId, items: items(v.products[0].id, 2), stationId: v.stations[0].id }, c1);
  o = ok('shop.confirm', { saleId }, c1).order;
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  assert.strictEqual(sale().status, 'WEIGHTS_OPEN');
  cartons = ok('weights.get', { orderId: o.id }, c1).cartons;
  ok('weights.save', { cartonId: cartons[0].id, weightKg: 9 }, c1);
});

test('only an admin sets the pause, and only to a future time', () => {
  setNow(at(2026, 12, 13, 9, 30));
  fails('admin.settings.save', { settings: { weightsPauseUntil: '2026-12-13T10:30' } }, c1, 'FORBIDDEN');
  fails('admin.settings.save', { settings: { weightsPauseUntil: '2026-12-13T09:00' } }, admin, 'VALIDATION');
  ok('admin.settings.save', { settings: { weightsPauseUntil: '2026-12-13T10:30' } }, admin);
});

test('during the pause: customer sees the notice, cannot enter or confirm; entered weights are kept', () => {
  const w = ok('weights.get', { orderId: o.id }, c1);
  assert.ok(/עדכון המשקלים מושהה/.test(w.paused) && / בשעה 10:30 /.test(w.paused), w.paused);
  assert.strictEqual(w.cartons[0].weightKg, 9);
  fails('weights.save', { cartonId: cartons[1].id, weightKg: 9.5 }, c1, 'WEIGHTS_PAUSED');
  fails('weights.finish', { orderId: o.id }, c1, 'WEIGHTS_PAUSED');
});

test('the day-4 auto-charge does not run during the pause, nor in the 3 hours after it', () => {
  setNow(at(2026, 12, 13, 10, 5)); tick();
  assert.strictEqual(rows('Orders')[0].weightsStatus, 'OPEN');
  setNow(at(2026, 12, 13, 10, 31)); tick();
  assert.strictEqual(ok('weights.get', { orderId: o.id }, c1).paused, '');
  assert.strictEqual(rows('Orders')[0].weightsStatus, 'OPEN');
  assert.ok(/13:30/.test(ok('weights.get', { orderId: o.id }, c1).sale.defaultChargeAtText), 'new auto-charge time is shown');
  assert.ok(/13:30/.test(sale().defaultChargeAtText), 'admin sees it too');
  ok('weights.save', { cartonId: cartons[1].id, weightKg: 9.5 }, c1);
});

test('after the grace period the auto-lock runs as usual', () => {
  setNow(at(2026, 12, 13, 13, 31)); tick();
  const ord = rows('Orders')[0];
  assert.strictEqual(ord.weightsStatus, 'DEFAULTED');
  assert.strictEqual(ord.finalAmount, Math.round(((9 + 9.5) * 40 + 15) * 100) / 100);
});

test('a pause before the reminder holds it until the pause ends', () => {
  const id = ok('admin.sales.create', { name: 'מכירה ב', openAt: '2026-12-14T08:00', closeAt: '2026-12-15T20:00' }, admin).id;
  const v = ok('admin.sales.get', { saleId: id }, admin);
  ok('admin.sales.publish', { saleId: id }, admin);
  setNow(at(2026, 12, 14, 8, 1)); tick();
  ok('shop.saveDraft', { saleId: id, items: items(v.products[0].id, 1), stationId: v.stations[0].id }, c1);
  ok('shop.confirm', { saleId: id }, c1);
  setNow(at(2026, 12, 15, 20, 5)); tick(); setNow(at(2026, 12, 16, 8, 5)); tick();
  const s = ok('admin.sales.get', { saleId: id }, admin).sale;
  const reminders = () => rows('EmailQueue').filter((r) => r.type === 'WEIGHTS_REMINDER').length;
  const before = reminders();
  setNow(at(2026, 12, 18, 21, 0));
  ok('admin.settings.save', { settings: { weightsPauseUntil: '2026-12-18T22:00' } }, admin);
  setNow(at(2026, 12, 18, 21, 35)); tick();
  assert.strictEqual(reminders(), before, 'no reminder during the pause (' + s.weightsReminderAtText + ')');
  setNow(at(2026, 12, 18, 22, 1)); tick();
  assert.strictEqual(reminders(), before + 1, 'sent after the pause');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
