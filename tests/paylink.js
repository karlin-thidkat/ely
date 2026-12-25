'use strict';
/**
 * תשלום בקישור (נדרים פלוס): הזמנה ללא תפיסת מסגרת, קישור לתשלום לאחר אישור המשקלים, סימון «שולם» ע"י מנהל.
 *   node tests/paylink.js            (Apps Script)
 *   RUNTIME=cf node tests/paylink.js (Cloudflare)
 * כל הנתונים סינתטיים (כתובות example.test, שמות כלליים, טלפון לא אמיתי).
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
}
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const queued = (type, to) => rows('EmailQueue').filter((r) => r.type === type && (!to || r.to === to));
const params = (url) => { const u = new URL(url); return Object.fromEntries(u.searchParams.entries()); };

setNow(at(2026, 12, 1, 10, 0));
let admin, c1, c2, saleId, prodA, stationId, o1, o2;
const LINK = 'https://nedar.im/TEST1';

console.log('Running pay-by-link tests (' + (CF ? 'Cloudflare' : 'Apps Script') + (LIVE ? ', live config' : '') + ')…');

test('setting: only a Nedarim Plus https link is accepted; boot exposes the mode', () => {
  admin = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  c1 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח אחד', email: 'c1@example.test', password: 'Passw0rd1', phone: '050-0000000' }).token;
  c2 = ok('auth.register', { city: 'עיר לדוגמה', street: 'רחוב לדוגמה 1', name: 'לקוח שתיים', email: 'c2@example.test', password: 'Passw0rd2', phone: '050-1234567' }).token;
  assert.strictEqual(ok('app.boot', {}, c1).payByLink, false);
  if (LIVE) {
    const dash = ok('admin.dashboard', {}, admin);
    assert.strictEqual(dash.env, 'prod');
    assert.strictEqual(dash.cardcomMode, 'off', 'live config is valid (no CONFIG error)');
    assert.strictEqual(ok('app.boot', {}, c1).mockPayments, false, 'no test-environment banner');
  }
  fails('admin.settings.save', { settings: { paymentLinkUrl: 'https://evil.example/pay' } }, admin, 'VALIDATION');
  fails('admin.settings.save', { settings: { paymentLinkUrl: 'http://nedar.im/TEST1' } }, admin, 'VALIDATION');
  ok('admin.settings.save', { settings: { paymentLinkUrl: LINK, prepayMax: false } }, admin);
  const b = ok('app.boot', {}, c1);
  assert.strictEqual(b.payByLink, true);
  assert.strictEqual(b.mockPayments, false, 'no "demo payments" banner when real payments go to Nedarim');
});

test('order is confirmed immediately – no checkout page, no hold, no payment', () => {
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב לדוגמה 1' }, admin);
  saleId = ok('admin.sales.create', { name: 'מכירת בדיקה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', distributionAt: '2026-12-11T10:00', orderFee: 15 }, admin).id;
  const v = ok('admin.sales.get', { saleId }, admin);
  prodA = v.products[0].id; stationId = v.stations[0].id;
  ok('admin.sales.publish', { saleId }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();

  o1 = ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 2 }], stationId }, c1).id;
  const r = ok('shop.confirm', { saleId }, c1);
  assert.strictEqual(r.status, 'CONFIRMED');
  assert.strictEqual(r.order.status, 'CONFIRMED');
  assert.strictEqual(r.order.paymentStatus, 'PAY_LATER');
  assert.strictEqual(rows('Payments').length, 0);
  assert.strictEqual(rows('Holds').length, 0);
  const mail = queued('ORDER_CONFIRMED', 'c1@example.test');
  assert.strictEqual(mail.length, 1);
  assert.ok(mail[0].html.indexOf('מסגרת') < 0, 'confirmation email does not mention a card hold');
  // increasing the order needs no extra hold either
  ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 3 }], stationId }, c1);
  assert.strictEqual(ok('shop.confirm', { saleId }, c1).status, 'CONFIRMED');
  assert.strictEqual(rows('Holds').length, 0);
  o2 = ok('shop.saveDraft', { saleId, items: [{ saleProductId: prodA, qty: 1 }], stationId }, c2).id;
  ok('shop.confirm', { saleId }, c2);
});

test('after weights are confirmed: awaiting payment, pay link with locked amount, email sent once', () => {
  setNow(at(2026, 12, 10, 8, 3)); tick();
  const w = ok('weights.get', { orderId: o1 }, c1);
  w.cartons.forEach((c, i) => ok('weights.save', { cartonId: c.id, weightKg: [9.5, 8.25, 10][i] }, c1));
  const done = ok('weights.finish', { orderId: o1 }, c1);
  const fin = (9.5 + 8.25 + 10) * 40 + 15;   // 1125
  assert.strictEqual(done.order.finalAmount, fin);
  assert.strictEqual(done.order.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(done.order.due, fin);
  const q = params(done.order.payUrl);
  assert.ok(done.order.payUrl.indexOf(LINK + '?') === 0);
  assert.strictEqual(q.Amount, String(fin));
  assert.strictEqual(q.AmountLock, '1');
  assert.strictEqual(q.ClientName, 'לקוח אחד');
  assert.strictEqual(q.Phone, '0500000000');   // הטלפון נשמר בספרות בלבד (05…)
  assert.ok(q.comment.indexOf(done.order.orderRef) >= 0 && q.comment.indexOf('מכירת בדיקה') >= 0);
  assert.strictEqual(q.OnlyShekel, '1');
  assert.ok(!rows('Payments').some((p) => p.orderId === o1), 'nothing is charged automatically');
  const m = queued('PAYMENT_REQUEST', 'c1@example.test');
  assert.strictEqual(m.length, 1);
  assert.ok(m[0].html.includes('page=pay') && !m[0].html.includes('AmountLock=1'), 'email has the payment button');
  g.Util.withLock(() => g.Payments.chargeFinal(o1, g.Actor.system));
  tick();
  assert.strictEqual(queued('PAYMENT_REQUEST', 'c1@example.test').length, 1, 'idempotent – no second email');
});

test('installments: customer can split up to the setting (default 3), locked per link, at least 10 per payment', () => {
  const url = ok('weights.get', { orderId: o1 }, c1).order.payUrl;
  assert.strictEqual(params(url).Payment, undefined, 'the regular link is one payment');
  let l = J(g.Payments.installmentLinks(url));
  assert.deepStrictEqual(l.map((x) => x.n), [2, 3]);
  assert.strictEqual(params(l[1].url).Payment, '3');
  assert.strictEqual(params(l[1].url).PaymentLock, '1');
  assert.strictEqual(params(l[1].url).Amount, params(url).Amount, 'the total is unchanged');
  assert.deepStrictEqual(J(g.Payments.installmentLinks(url.replace(/Amount=[0-9.]+/, 'Amount=25'))).map((x) => x.n), [2]);
  assert.ok(/עד 3 תשלומים/.test(queued('PAYMENT_REQUEST', 'c1@example.test')[0].html), 'email offers 3 payments');
  assert.strictEqual(ok('app.boot', {}).maxInstallments, 3);
  fails('admin.settings.save', { settings: { maxInstallments: 0 } }, admin, 'VALIDATION');
  ok('admin.settings.save', { settings: { maxInstallments: 1 } }, admin);
  assert.strictEqual(g.Payments.installmentLinks(url).length, 0, 'switched off');
  ok('admin.settings.save', { settings: { maxInstallments: 3 } }, admin);
});

test('another customer cannot see the pay link; customers cannot mark as paid', () => {
  fails('weights.get', { orderId: o1 }, c2, 'NOT_FOUND');
  const r = call('admin.payments.markPaid', { orderId: o1, amount: 1 }, c1);
  assert.ok(!r.ok);
});

test('admin marks paid: partial keeps it open with a smaller link amount, full payment completes + receipt', () => {
  fails('admin.payments.markPaid', { orderId: o1, amount: 2000 }, admin, 'VALIDATION');
  let v = ok('admin.payments.markPaid', { orderId: o1, amount: 125, reference: '000111' }, admin);
  assert.strictEqual(v.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(v.due, 1000);
  assert.strictEqual(params(v.payUrl).Amount, '1000');
  assert.strictEqual(queued('CHARGE_RECEIPT', 'c1@example.test').length, 0);
  v = ok('admin.payments.markPaid', { orderId: o1, amount: 1000, reference: '000112' }, admin);
  assert.strictEqual(v.paymentStatus, 'CHARGED');
  assert.strictEqual(v.chargedAmount, 1125);
  assert.strictEqual(v.payUrl, '');
  const rc = queued('CHARGE_RECEIPT', 'c1@example.test');
  assert.strictEqual(rc.length, 1);
  assert.ok(rc[0].html.indexOf('התשלום התקבל') >= 0);
  fails('admin.payments.markPaid', { orderId: o1, amount: 1 }, admin, 'STATE');
  assert.ok(rows('AuditLog').filter((a) => a.action === 'PAYMENT_MARKED_PAID').length === 2);
});

test('refund of a manually-marked payment is recorded only (done in Nedarim), capped at the amount', () => {
  const pay = rows('Payments').find((p) => p.orderId === o1 && p.transactionId === '000112');
  fails('admin.payments.refund', { paymentId: pay.id, amount: 1001, reason: 'x' }, admin, 'VALIDATION');
  ok('admin.payments.refund', { paymentId: pay.id, amount: 50, reason: 'חוסר' }, admin);
  const rf = rows('Payments').find((p) => p.type === 'REFUND' && p.orderId === o1);
  assert.strictEqual(rf.status, 'SUCCESS');
  assert.ok(/נדרים פלוס/.test(rf.responseText));
  assert.ok(!rows('MockCardcom').some((r) => r.kind === 'TXN'), 'no card gateway call');
});

test('day 4 default lock also ends in a payment request (not a charge)', () => {
  setNow(at(2026, 12, 13, 10, 4)); tick();
  const o = J(g.Db.get('Orders', o2));
  assert.strictEqual(o.weightsStatus, 'DEFAULTED');
  assert.strictEqual(o.paymentStatus, 'AWAITING_PAYMENT');
  assert.strictEqual(queued('PAYMENT_REQUEST', 'c2@example.test').length, 1);
  assert.ok(!queued('CHARGE_FAILED').length);
  const s = ok('admin.sales.get', { saleId }, admin);
  assert.strictEqual(s.counts.awaitingPayment, 1);
  fails('admin.sales.complete', { saleId }, admin, 'STATE');
  ok('admin.payments.markPaid', { orderId: o2, amount: o.finalAmount }, admin);
  ok('admin.sales.complete', { saleId }, admin);
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
