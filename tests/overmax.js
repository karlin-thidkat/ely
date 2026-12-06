'use strict';
/**
 * משקל בפועל גבוה מהמשקל המרבי בגבייה מראש: נגבה רק ההפרש, בקישור נדרים, עם הסבר ללקוח.
 *   node tests/overmax.js            (Apps Script)
 *   RUNTIME=cf node tests/overmax.js (Cloudflare)
 * כל הנתונים סינתטיים. קרטון עד 10 ק"ג × 40 ₪; דמי הזמנה 15 ₪.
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
let admin, c1, saleId, prod, station, o;

console.log('Running over-max weight tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: order paid in advance by max weight; weights open', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  c1 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח אחד', email: 'c1@example.test', password: 'Passw0rd1', phone: '050-0000000' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); prod = v.products[0].id; station = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  ok('shop.saveDraft', { saleId, items: items(prod, 2), stationId: station }, c1);
  o = ok('shop.confirm', { saleId }, c1).order;
  assert.strictEqual(o.due, 815);
  ok('admin.payments.markPaid', { orderId: o.id, amount: 815, reference: 'T1' }, admin);
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
});

test('heavier than max: cartons are marked, the extra is shown while entering', () => {
  const w = ok('weights.get', { orderId: o.id }, c1);
  w.cartons.forEach((c, i) => ok('weights.save', { cartonId: c.id, weightKg: [12, 11.5][i] }, c1));
  const w2 = ok('weights.get', { orderId: o.id }, c1);
  assert.deepStrictEqual(w2.cartons.map((c) => c.overMax), [true, true]);
  assert.strictEqual(w2.runningTotal, 955);
  assert.strictEqual(w2.order.chargedAmount + w2.order.creditApplied, 815, 'prepaid amount is available to the page');
});

test('after confirming: only the difference is requested, by Nedarim link, with an explanation', () => {
  const done = ok('weights.finish', { orderId: o.id }, c1).order;
  assert.strictEqual(done.finalAmount, 955);
  assert.strictEqual(done.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(done.due, 140);
  assert.strictEqual(new URL(done.payUrl).searchParams.get('Amount'), '140');
  const m = rows('EmailQueue').filter((r) => r.type === 'PAYMENT_REQUEST');
  assert.strictEqual(m.length, 1);
  assert.ok(/הפרש משקל לתשלום/.test(m[0].subject), m[0].subject);
  assert.ok(/לא<\/b> תשלום כפול/.test(m[0].html) && /שולם מראש/.test(m[0].html));
});

test('paying the difference completes the order; nothing is credited', () => {
  const v = ok('admin.payments.markPaid', { orderId: o.id, amount: 140, reference: 'T2' }, admin);
  assert.strictEqual(v.paymentStatus, 'CHARGED');
  assert.strictEqual(ok('shop.home', {}, c1).creditBalance, 0);
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
