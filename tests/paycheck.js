'use strict';
/**
 * הגנה בגבייה מראש: הזמנה שהגיעה לשקילה בלי תשלום רשום לא מקבלת בקשה על הסכום המלא – המנהל בודק.
 *   node tests/paycheck.js            (Apps Script)
 *   RUNTIME=cf node tests/paycheck.js (Cloudflare)
 * כל הנתונים סינתטיים. קרטון עד 10 ק"ג × 40 ₪; דמי הזמנה 15 ₪ → מרבי 815, ב-9 ק"ג לקרטון 735.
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
let admin, saleId, prod, station;
const cust = {}, ord = {};
const payReqs = (id) => rows('EmailQueue').filter((r) => r.type === 'PAYMENT_REQUEST' && r.dedupeKey === 'payreq:' + id);
const counts = () => ok('admin.sales.get', { saleId }, admin).counts;
const order = (k) => J(g.Db.get('Orders', ord[k].id));
function weigh(k, kg) {
  ok('weights.get', { orderId: ord[k].id }, cust[k]).cartons.forEach((c) => ok('weights.save', { cartonId: c.id, weightKg: kg }, cust[k]));
  return ok('weights.finish', { orderId: ord[k].id }, cust[k]).order;
}

console.log('Running prepay payment-check tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: paid, unpaid and pay-later orders; the sale page counts the unpaid ones', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ['paid', 'unpaid', 'later', 'idle'].forEach((k, i) => {
    cust[k] = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;
  });
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); prod = v.products[0].id; station = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  const confirm = (k) => { ok('shop.saveDraft', { saleId, items: items(prod, 2), stationId: station }, cust[k]); ord[k] = ok('shop.confirm', { saleId }, cust[k]).order; };
  confirm('paid'); confirm('unpaid'); confirm('idle');
  ok('admin.payments.markPaid', { orderId: ord.paid.id, amount: 815 }, admin);
  ok('admin.settings.save', { settings: { prepayMax: false } }, admin);        // הזמנה שאושרה כשהגבייה מראש כבויה
  confirm('later');
  ok('admin.settings.save', { settings: { prepayMax: true } }, admin);
  assert.strictEqual(order('later').paymentStatus, 'PAY_LATER');
  assert.strictEqual(counts().noPrepay, 2, 'unpaid + idle');
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
});

test('no recorded prepayment: no full-amount request; the admin gets an alert', () => {
  const mails = rows('EmailQueue').length;
  const o = weigh('unpaid', 9);
  assert.strictEqual(o.finalAmount, 735);
  assert.strictEqual(o.paymentStatus, 'PAYMENT_CHECK');
  assert.ok(o.payUrl.includes('Amount=735') && o.payCheck, 'no email, but the customer can pay the weighed price on the site');
  assert.strictEqual(payReqs(ord.unpaid.id).length, 0);
  const a = rows('Alerts').filter((x) => x.kind === 'PAYMENT_CHECK');
  assert.strictEqual(a.length, 1);
  assert.strictEqual(a[0].details.orderId, ord.unpaid.id);
  assert.ok(rows('EmailQueue').slice(mails).some((r) => r.type === 'ADMIN_ALERT'));
  assert.strictEqual(counts().paymentCheck, 1);
  fails('weights.finish', { orderId: ord.unpaid.id }, cust.unpaid);              // כבר נעול
});

test('orders that did pay ahead, and pay-later orders, are not affected', () => {
  const p = weigh('paid', 9);
  assert.strictEqual(p.paymentStatus, 'CHARGED');
  assert.strictEqual(p.creditEarned, 80);
  const l = weigh('later', 9);
  assert.strictEqual(l.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(l.due, 735);
  assert.strictEqual(payReqs(ord.later.id).length, 1);
});

test('admin finds a partial prepayment: only the difference is requested, showing what was paid', () => {
  const v = ok('admin.payments.markPaid', { orderId: ord.unpaid.id, amount: 700 }, admin);
  assert.strictEqual(v.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(v.due, 35);
  const m = payReqs(ord.unpaid.id);
  assert.strictEqual(m.length, 1);
  assert.ok(/35/.test(m[0].subject) && /שולם מראש/.test(m[0].html), m[0].subject);
  assert.strictEqual(ok('admin.payments.markPaid', { orderId: ord.unpaid.id, amount: 35 }, admin).paymentStatus, 'CHARGED');
});

test('admin records a full prepayment by max weight (more than the final amount): the extra becomes credit', () => {
  // הזמנה שכבר קיבלה בקשה על הסכום המלא (לפני ההגנה): הלקוח שילם 815 מראש, הסכום הסופי 735
  const id = ord.later.id;
  fails('admin.payments.markPaid', { orderId: id, amount: 900 }, admin, 'VALIDATION');
  const v = ok('admin.payments.markPaid', { orderId: id, amount: 815 }, admin);
  assert.strictEqual(v.paymentStatus, 'CHARGED');
  assert.strictEqual(v.creditEarned, 80);
});

test('default lock on day 4 is guarded too; the admin can then send the full request', () => {
  setNow(at(2026, 12, 13, 12, 0)); tick();
  const o = order('idle');
  assert.strictEqual(o.weightsStatus, 'DEFAULTED');
  assert.strictEqual(o.paymentStatus, 'PAYMENT_CHECK');
  assert.strictEqual(payReqs(ord.idle.id).length, 0);
  fails('admin.payments.requestPayment', { orderId: ord.idle.id }, cust.idle, 'FORBIDDEN');
  fails('admin.payments.requestPayment', { orderId: ord.paid.id }, admin, 'STATE');
  const v = ok('admin.payments.requestPayment', { orderId: ord.idle.id }, admin);
  assert.strictEqual(v.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(v.due, 815);
  assert.strictEqual(payReqs(ord.idle.id).length, 1);
  assert.ok(rows('AuditLog').some((r) => r.action === 'PAYMENT_CHECK_RELEASED'));
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
