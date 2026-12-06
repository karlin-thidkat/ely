'use strict';
/**
 * ייבוא תשלומים מנדרים פלוס (הדבקה מהאקסל): רישום, עדכון ההזמנות, דילוג על כפולים.
 *   node tests/import.js            (Apps Script)
 *   RUNTIME=cf node tests/import.js (Cloudflare)
 * כל הנתונים סינתטיים. קרטון עד 10 ק"ג × 40 ₪; דמי הזמנה 15 ₪ → מרבי לקרטון אחד 415.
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
const ref = (k) => g.Payments.orderRef(g.Db.get('Orders', ord[k].id));
const order = (k) => J(g.Db.get('Orders', ord[k].id));
const payReqs = (id) => rows('EmailQueue').filter((r) => r.type === 'PAYMENT_REQUEST' && r.dedupeKey.indexOf('payreq:' + id) === 0);
const imp = (list, dryRun) => ok('admin.payments.import', { rows: list, dryRun: !!dryRun }, admin);
function weigh(k, kg) {
  ok('weights.get', { orderId: ord[k].id }, cust[k]).cartons.forEach((c) => ok('weights.save', { cartonId: c.id, weightKg: kg }, cust[k]));
  return ok('weights.finish', { orderId: ord[k].id }, cust[k]).order;
}
let list;

console.log('Running payments-import tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: nothing recorded; two orders already weighed and got a full-amount request', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ['pre', 'twice', 'light', 'heavy', 'none'].forEach((k, i) => {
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
  Object.keys(cust).forEach((k) => { ok('shop.saveDraft', { saleId, items: items(prod, 1), stationId: station }, cust[k]); ord[k] = ok('shop.confirm', { saleId }, cust[k]).order; });
  assert.strictEqual(ord.pre.due, 415);
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  ['light', 'heavy'].forEach((k) => { weigh(k, k === 'light' ? 9 : 12); ok('admin.payments.requestPayment', { orderId: ord[k].id }, admin); });
  assert.strictEqual(order('light').paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(payReqs(ord.heavy.id).length, 1);
  list = [
    { ref: ref('pre'), payer: 'משלם א', confirmation: '1001', amount: '415' },
    { ref: ref('twice'), payer: 'משלם ב', confirmation: '1002', amount: '₪415.00' },
    { ref: ref('twice'), payer: 'משלם ב', confirmation: '1003', amount: '415' },
    { ref: ref('light'), payer: 'משלם ג', confirmation: '1004', amount: '415' },
    { ref: ref('heavy'), payer: 'משלם ד', confirmation: '1005', amount: '415' },
    { ref: 'ZZZZ9999', payer: 'לא ידוע', confirmation: '1006', amount: '100' },
    { ref: ref('none'), payer: 'בלי אישור', confirmation: '', amount: '415' }
  ];
});

test('preview changes nothing and explains every order', () => {
  const r = imp(list, true);
  assert.strictEqual(r.recorded, 5);
  assert.strictEqual(r.errors, 2);
  assert.strictEqual(rows('Payments').filter((p) => p.status === 'SUCCESS').length, 0);
  const res = (k) => r.orders.find((o) => o.orderId === ord[k].id).result;
  assert.strictEqual(res('pre'), 'שולם מראש');
  assert.ok(/זיכוי/.test(res('twice')), res('twice'));
  assert.ok(/40/.test(res('light')) && /זיכוי/.test(res('light')), res('light'));
  assert.ok(/הפרש/.test(res('heavy')) && /80/.test(res('heavy')), res('heavy'));
});

test('import records the payments and updates every order once', () => {
  const r = imp(list);
  assert.strictEqual(r.recorded, 5);
  assert.strictEqual(order('pre').paymentStatus, 'PREPAID');
  assert.strictEqual(order('twice').chargedAmount, 830);
  assert.strictEqual(order('light').paymentStatus, 'CHARGED');
  assert.strictEqual(order('light').creditEarned, 40);
  assert.ok(rows('EmailQueue').some((m) => m.type === 'CREDIT_EARNED'), 'light gets a credit email');
  const h = order('heavy');
  assert.strictEqual(h.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(g.Payments.dueOf(h), 80);
  const m = payReqs(ord.heavy.id);
  assert.strictEqual(m.length, 2, 'a new request for the difference only');
  assert.ok(/הפרש משקל לתשלום/.test(m[1].subject) && /80/.test(m[1].subject), m[1].subject);
  assert.strictEqual(order('none').paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(ok('admin.sales.get', { saleId }, admin).counts.noPrepay, 1);
});

test('importing the same list again records nothing', () => {
  const before = rows('Payments').length, mails = rows('EmailQueue').length;
  const r = imp(list);
  assert.strictEqual(r.recorded, 0);
  assert.strictEqual(r.duplicates, 5);
  assert.strictEqual(rows('Payments').length, before);
  assert.strictEqual(rows('EmailQueue').length, mails);
});

test('a payment already recorded by the Nedarim webhook is skipped by its confirmation number', () => {
  g.Db.insert('Payments', { id: 'ndr_T77', orderId: ord.none.id, customerId: order('none').customerId, saleId, type: 'CHARGE', amount: 415, status: 'SUCCESS',
    transactionId: 'T77', payload: { auto: true, confirmation: '2001' }, actorId: 'nedarim' });
  const r = imp([{ ref: ref('none'), confirmation: '2001', amount: '415' }]);
  assert.strictEqual(r.duplicates, 1);
  fails('admin.payments.import', { rows: list }, cust.pre, 'FORBIDDEN');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
