'use strict';
/**
 * לקוח שלא שילם מראש ומשקלי ההזמנה כבר הוזנו: משלם את המחיר לפי המשקל, לא לפי המרבי; והקישור במייל מציג תמיד את הסכום הנוכחי.
 *   node tests/paynow.js · RUNTIME=cf node tests/paynow.js
 * כל הנתונים סינתטיים. קרטון עד 10 ק"ג × 40 ₪; דמי הזמנה 15 ₪ → 2 קרטונים: מרבי 815.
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

setNow(at(2026, 12, 1, 10, 0));
let admin, saleId, prod, station;
const cust = {}, ord = {};
const order = (k) => J(g.Db.get('Orders', ord[k].id));
const cartons = (k) => J(g.Weights.cartons(ord[k].id));
const adminSave = (k, weights, extra) => ok('admin.weights.save', Object.assign({ orderId: ord[k].id, weights }, extra || {}), admin);
const missingOf = () => { const m = {}; ok('admin.orders.list', { saleId }, admin).forEach((o) => { m[o.id] = o.missingWeights; }); return m; };
const credit = (k) => rows('Credits').filter((c) => c.orderId === ord[k].id).reduce((t, c) => t + c.amount, 0);

const amount = (u) => new URL(u).searchParams.get('Amount');
const saleOrder = (k) => ok('shop.sale', { saleId }, cust[k]).order;
const lastMail = (type, k) => rows('EmailQueue').filter((r) => r.type === type && r.to === k + '@example.test').pop();
const linkOf = (html) => { const m = /href="([^"]*page=pay[^"]*)"/.exec(html); assert.ok(m, 'live link in the mail'); const u = new URL(m[1].replace(/&amp;/g, '&')); return { orderId: u.searchParams.get('order'), k: u.searchParams.get('k') }; };
let link;

console.log('Running pay-by-actual-weight tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: unpaid orders, weights open', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'כתובת' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin); prod = v.products[0].id; station = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  ['a', 'b', 'paid'].forEach((k, i) => {
    cust[k] = ok('auth.register', { city: 'עיר', street: 'רחוב ' + i, name: 'לקוח ' + k, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;
    ok('shop.saveDraft', { saleId, items: [{ saleProductId: prod, qty: 2 }], stationId: station }, cust[k]);
    ord[k] = ok('shop.confirm', { saleId }, cust[k]).order;
    if (k === 'paid') ok('admin.payments.markPaid', { orderId: ord[k].id, amount: 815 }, admin);
  });
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
});

test('before weighing: the reminder link opens without login and shows the max price', () => {
  assert.strictEqual(amount(saleOrder('a').payUrl), '815');
  assert.strictEqual(ok('admin.debts.remind', { orderIds: [ord.a.id] }, admin).emails, 1);
  const m = lastMail('DEBT_REMINDER', 'a');
  assert.ok(m.html.includes('לפי משקל מרבי') && !m.html.includes('Amount='), 'no amount is locked inside the mail');
  link = linkOf(m.html);
  const p = ok('pay.page', link);
  assert.strictEqual(p.state, 'PAY'); assert.strictEqual(p.due, 815); assert.strictEqual(amount(p.payUrl), '815');
});

test('the link needs its own key', () => {
  fails('pay.page', { orderId: ord.a.id }, null, 'NOT_FOUND');
  fails('pay.page', { orderId: ord.b.id, k: link.k }, null, 'NOT_FOUND');
  fails('pay.page', { orderId: ord.a.id, k: link.k.slice(1) }, null, 'NOT_FOUND');
});

test('weights entered, not approved: no payment by the max price, approval first', () => {
  adminSave('a', [{ cartonId: cartons('a')[0].id, weightKg: 9 }]);
  assert.strictEqual(amount(saleOrder('a').payUrl), '815', 'one carton still missing');
  adminSave('a', [{ cartonId: cartons('a')[1].id, weightKg: 8 }]);
  const o = saleOrder('a');
  assert.strictEqual(o.payUrl, ''); assert.deepStrictEqual(o.payWait, { total: 695, due: 695 });
  const p = ok('pay.page', link);
  assert.strictEqual(p.state, 'WAIT'); assert.strictEqual(p.payUrl, ''); assert.strictEqual(p.payWait.due, 695);
  setNow(at(2026, 12, 11, 9, 0)); g.Db.reset();
  ok('admin.debts.remind', { orderIds: [ord.a.id] }, admin);
  const m = lastMail('DEBT_REMINDER', 'a');
  assert.ok(m.subject.includes('695') && !m.html.includes('815') && m.html.includes('לפי המשקל בפועל'), m.subject);
});

test('after approval: the old mail link and the site both charge the actual price', () => {
  const r = ok('weights.finish', { orderId: ord.a.id }, cust.a).order;
  assert.strictEqual(r.paymentStatus, 'PAYMENT_CHECK'); assert.strictEqual(amount(r.payUrl), '695'); assert.ok(r.payCheck);
  const p = ok('pay.page', link);
  assert.strictEqual(p.state, 'PAY'); assert.strictEqual(amount(p.payUrl), '695'); assert.ok(p.payCheck);
  ok('shop.payStarted', { orderId: ord.a.id }, cust.a);
  assert.strictEqual(saleOrder('a').payPending, true, 'the button is replaced while the payment is being checked');
});

test('paid: the link says there is nothing left to pay', () => {
  ok('admin.payments.markPaid', { orderId: ord.a.id, amount: 695 }, admin);
  const p = ok('pay.page', link);
  assert.strictEqual(p.state, 'NONE'); assert.strictEqual(p.payUrl, ''); assert.strictEqual(order('a').paymentStatus, 'CHARGED');
});

test('the order-confirmation mail: after a payment was recorded its button no longer leads to a second payment', () => {
  const l = linkOf(lastMail('ORDER_CONFIRMED', 'paid').html);
  assert.strictEqual(l.orderId, ord.paid.id);
  const p = ok('pay.page', l);
  assert.strictEqual(p.state, 'NONE'); assert.strictEqual(p.payUrl, '');
  assert.strictEqual(ok('pay.page', linkOf(lastMail('ORDER_CONFIRMED', 'b').html)).state, 'PAY', 'an unpaid order can still be paid');
});

test('no mail links straight to Nedarim', () => {
  const direct = rows('EmailQueue').filter((r) => /nedar\.im|AmountLock=/.test(r.html)).map((r) => r.type);
  assert.deepStrictEqual(direct, []);
});

test('an order that was paid in advance is not affected', () => {
  adminSave('paid', cartons('paid').map((c) => ({ cartonId: c.id, weightKg: 9 })));
  const o = saleOrder('paid');
  assert.strictEqual(o.payWait, null); assert.strictEqual(o.payUrl, ''); assert.strictEqual(o.paymentStatus, 'PREPAID');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
