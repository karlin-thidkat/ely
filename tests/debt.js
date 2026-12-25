'use strict';
/**
 * יתרה שלא שולמה ממכירה קודמת (גבייה מראש): מוצגת ללקוח עם קישור לתשלום מיידי, ואם לא שולמה –
 * נוספת לתשלום באישור ההזמנה במכירה הבאה. ההזמנה הישנה נסגרת «היתרה הועברה להזמנה הבאה».
 *   node tests/debt.js            (Apps Script)
 *   RUNTIME=cf node tests/debt.js (Cloudflare)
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
  assert.ok(!r.ok, a + ' should fail with ' + code);
  assert.strictEqual(r.error.code, code, a + ': expected ' + code + ' got ' + r.error.code + ' (' + r.error.message + ')');
}
const rows = (t) => J(g.Db.all(t));
const tick = () => { g.Db.reset(); g.Scheduler.run(); g.Db.reset(); };
const items = (pid, qty) => [{ saleProductId: pid, qty }];

setNow(at(2026, 12, 1, 10, 0));
let admin, sale1, sale2, prod1, prod2;
const cust = {}, old = {};
const reg = (k, i) => ok('auth.register', { firstName: 'לקוח', lastName: k, city: 'עיר', street: 'רחוב ' + i, email: k + '@example.test', password: 'Passw0rd' + i, phone: '050-000000' + i }).token;

console.log('Running carried-debt tests (' + (CF ? 'Cloudflare' : 'Apps Script') + ')…');

test('setup: previous sale – prepaid by max weight, cartons heavier than max, difference not paid', () => {
  admin = ok('auth.register', { city: 'עיר', street: 'רחוב 1', name: 'מנהל בדיקה', email: ADMIN, password: 'Admin1234', phone: '050-1234567' }).token;
  ok('admin.settings.save', { settings: { paymentLinkUrl: 'https://nedar.im/TEST1' } }, admin);
  const ct = ok('admin.catalog.saveCartonType', { name: 'קרטון', maxWeightKg: 10, estWeightKg: 9 }, admin).id;
  ok('admin.catalog.saveProduct', { name: 'עוף שלם', cartonTypeId: ct, pricePerKg: 40 }, admin);
  ok('admin.catalog.saveStation', { name: 'תחנה', address: 'רחוב 1' }, admin);
  sale1 = ok('admin.sales.create', { name: 'מכירה ראשונה', openAt: '2026-12-06T08:00', closeAt: '2026-12-09T20:00', orderFee: 15 }, admin).id;
  prod1 = ok('admin.sales.get', { saleId: sale1 }, admin).products[0].id;
  ok('admin.sales.publish', { saleId: sale1 }, admin);
  setNow(at(2026, 12, 6, 8, 1)); tick();
  ['a', 'b', 'c', 'd'].forEach((k, i) => {
    cust[k] = reg(k, i + 1);
    ok('shop.saveDraft', { saleId: sale1, items: items(prod1, 2) }, cust[k]);
    const o = ok('shop.confirm', { saleId: sale1 }, cust[k]).order;
    assert.strictEqual(o.due, 815);
    ok('admin.payments.markPaid', { orderId: o.id, amount: 815, reference: 'P' + k }, admin);
    old[k] = o.id;
  });
  setNow(at(2026, 12, 9, 20, 5)); tick(); setNow(at(2026, 12, 10, 8, 5)); tick();
  Object.keys(cust).forEach((k) => {
    const w = ok('weights.get', { orderId: old[k] }, cust[k]);
    w.cartons.forEach((c, i) => ok('weights.save', { cartonId: c.id, weightKg: [12, 11.5][i] }, cust[k]));
    const done = ok('weights.finish', { orderId: old[k] }, cust[k]).order;
    assert.strictEqual(done.due, 140);
    assert.strictEqual(done.paymentStatus, 'AWAITING_PAYMENT');
  });
  const m = rows('EmailQueue').filter((r) => r.type === 'PAYMENT_REQUEST');
  assert.ok(m.length >= 4 && /בלי להמתין למכירה הבאה/.test(m[0].html), 'the payment request says it can be paid now');
});

test('finance summary: station reps (₪3 per order), expenses, owed; payment method can be corrected without touching the order', () => {
  let f = ok('admin.finance.summary', { saleId: sale1 }, admin);
  assert.strictEqual(f.stations.length, 1);
  assert.strictEqual(f.stations[0].orders, 4);
  assert.strictEqual(f.stationsTotal, 12);
  assert.strictEqual(f.owedTotal, 4 * 140);
  assert.strictEqual(f.manualPayments.length, 4);
  assert.deepStrictEqual(f.collected.map((c) => [c.key, c.amount]), [['NEDARIM', 4 * 815]]);
  const before = J(g.Db.get('Orders', old.a));
  const pid = f.manualPayments.find((x) => x.orderId === old.a).id;
  fails('admin.payments.setMethod', { paymentId: pid, method: 'BITCOIN' }, admin, 'VALIDATION');
  fails('admin.payments.setMethod', { paymentId: pid, method: 'TRANSFER' }, cust.a, 'FORBIDDEN');
  const mails = rows('EmailQueue').length;
  const p = ok('admin.payments.setMethod', { paymentId: pid, method: 'TRANSFER', reference: 'REF1' }, admin);
  assert.strictEqual(p.method, 'TRANSFER');
  assert.strictEqual(rows('EmailQueue').length, mails, 'no email');
  assert.deepStrictEqual(J(g.Db.get('Orders', old.a)), before, 'order untouched');
  f = ok('admin.finance.summary', { saleId: sale1 }, admin);
  assert.deepStrictEqual(f.collected.map((c) => [c.key, c.amount]), [['NEDARIM', 3 * 815], ['TRANSFER', 815]]);
  assert.ok(rows('AuditLog').some((r) => r.action === 'PAYMENT_METHOD_CHANGED'));
  fails('admin.finance.saveExpenses', { saleId: sale1, expenses: [{ name: '', amount: 50 }] }, admin, 'VALIDATION');
  f = ok('admin.finance.saveExpenses', { saleId: sale1, expenses: [{ name: 'משגיח', amount: 400 }, { name: 'הובלה', amount: 100.5 }, { name: '', amount: '' }] }, admin);
  assert.strictEqual(f.expenses.length, 2);
  assert.strictEqual(f.expensesTotal, 500.5);
  assert.strictEqual(f.profitAfterExpenses, Math.round((f.totals.profit - 500.5) * 100) / 100);
});

test('new sale: the unpaid balance is shown with a link to pay it now', () => {
  sale2 = ok('admin.sales.create', { name: 'מכירה שנייה', openAt: '2026-12-13T08:00', closeAt: '2026-12-16T20:00', orderFee: 15 }, admin).id;
  prod2 = ok('admin.sales.get', { saleId: sale2 }, admin).products[0].id;
  ok('admin.sales.publish', { saleId: sale2 }, admin);
  setNow(at(2026, 12, 13, 8, 1)); tick();
  const d = ok('shop.sale', { saleId: sale2 }, cust.a);
  assert.strictEqual(d.debts.length, 1);
  assert.strictEqual(d.debts[0].due, 140);
  assert.strictEqual(d.debts[0].saleName, 'מכירה ראשונה');
  assert.strictEqual(new URL(d.debts[0].payUrl).searchParams.get('Amount'), '140');
});

test('sale opened: every customer gets one email with the dates, the order link and their unpaid balance with a pay link', () => {
  const m = rows('EmailQueue').filter((r) => r.type === 'SALE_OPENED');
  assert.deepStrictEqual(m.map((r) => r.to).sort(), ['a@example.test', 'b@example.test', 'c@example.test', 'd@example.test'], 'all customers, not the admin');
  const x = m.find((r) => r.to === 'a@example.test');
  assert.ok(/המכירה נפתחה – מכירה שנייה/.test(x.subject), x.subject);
  assert.ok(/מכירה ראשונה/.test(x.html) && /140/.test(x.html) && /page=pay/.test(x.html) && !/nedar\.im/.test(x.html) && /לתשלום היתרה עכשיו/.test(x.html), 'debt with a pay link');
  const s2 = J(g.Db.get('Sales', sale2));
  assert.ok(x.html.indexOf(g.Time.fmtLong(s2.closeAt)) >= 0 && /להזמנה/.test(x.html), 'close date and order button');
  tick();
  assert.strictEqual(rows('EmailQueue').filter((r) => r.type === 'SALE_OPENED').length, 4, 'not sent twice');
});

test('not paid: confirming the new order adds the balance to its payment; the old order is closed as carried', () => {
  ok('shop.saveDraft', { saleId: sale2, items: items(prod2, 1) }, cust.a);
  const o = ok('shop.confirm', { saleId: sale2 }, cust.a).order;
  assert.strictEqual(o.due, 415 + 140);
  assert.strictEqual(o.creditApplied, -140);
  assert.strictEqual(new URL(o.payUrl).searchParams.get('Amount'), '555');
  const prev = ok('admin.orders.get', { orderId: old.a }, admin);
  assert.strictEqual(prev.paymentStatus, 'CARRIED');
  assert.strictEqual(prev.due, 0);
  assert.strictEqual(ok('shop.home', {}, cust.a).creditBalance, 0);
  assert.strictEqual(ok('shop.sale', { saleId: sale2 }, cust.a).debts.length, 0, 'not shown twice');
  const mail = rows('EmailQueue').filter((r) => r.type === 'ORDER_CONFIRMED' && r.to === 'a@example.test').pop();
  assert.ok(/יתרה לתשלום ממכירה קודמת/.test(mail.html) && /15\.5/.test(mail.html), 'confirmation email shows the carried balance and the new notice');
  assert.ok(rows('AuditLog').some((x) => x.action === 'DEBT_CARRIED'));
  // ההזמנה הקודמת לא חוסמת את השלמת המכירה הקודמת
  const prevPrep = ok('admin.prep.data', { saleId: sale1 }, admin);
  assert.ok(JSON.stringify(prevPrep).indexOf('היתרה הועברה להזמנה הבאה') >= 0);
});

test('paying the new order covers both; after weighing, the credit counts only the new order', () => {
  const o = ok('shop.sale', { saleId: sale2 }, cust.a).order;
  ok('admin.payments.markPaid', { orderId: o.id, amount: 555, reference: 'NA' }, admin);
  assert.strictEqual(ok('shop.sale', { saleId: sale2 }, cust.a).order.paymentStatus, 'PREPAID');
  // שקילה: 9 ק"ג במקום 10 → 360+15=375; שולם 555 שמתוכם 140 חוב → זיכוי 40
  g.Db.where('OrderCartons', (c) => c.orderId === o.id).forEach((c) => g.Db.update('OrderCartons', c.id, { status: 'FINAL', weightKg: 9, finalWeightKg: 9, weightSource: 'CUSTOMER', finalAmount: 360 }));
  g.Db.update('Orders', o.id, { finalAmount: 375, weightsStatus: 'FINISHED' }); g.Db.reset();
  g.Payments.afterFinalChange(o.id, { id: 'test', role: 'admin' }, { silent: true }); g.Db.reset();
  assert.strictEqual(ok('shop.home', {}, cust.a).creditBalance, 40);
});

test('paid the old link before ordering: nothing is carried', () => {
  ok('admin.payments.markPaid', { orderId: old.b, amount: 140, reference: 'OB' }, admin);
  assert.strictEqual(ok('shop.sale', { saleId: sale2 }, cust.b).debts.length, 0);
  ok('shop.saveDraft', { saleId: sale2, items: items(prod2, 1) }, cust.b);
  assert.strictEqual(ok('shop.confirm', { saleId: sale2 }, cust.b).order.due, 415);
});

test('cancelling the new order puts the debt back on the account (not lost); ordering again adds it again', () => {
  ok('shop.saveDraft', { saleId: sale2, items: items(prod2, 1) }, cust.c);
  const o = ok('shop.confirm', { saleId: sale2 }, cust.c).order;
  assert.strictEqual(o.due, 555);
  ok('shop.cancel', { orderId: o.id }, cust.c);
  assert.strictEqual(ok('shop.home', {}, cust.c).creditBalance, -140);
  const list = ok('admin.customers.list', {}, admin);
  assert.strictEqual(list.find((x) => x.email === 'c@example.test').creditBalance, -140);
  ok('shop.saveDraft', { saleId: sale2, items: items(prod2, 1) }, cust.c);
  const again = ok('shop.confirm', { saleId: sale2 }, cust.c).order;
  assert.strictEqual(again.due, 555);
  assert.strictEqual(ok('shop.home', {}, cust.c).creditBalance, 0);
});

test('paying the old link after it was carried: the money is credited, not lost', () => {
  ok('shop.saveDraft', { saleId: sale2, items: items(prod2, 1) }, cust.d);
  assert.strictEqual(ok('shop.confirm', { saleId: sale2 }, cust.d).order.due, 555);
  ok('admin.payments.markPaid', { orderId: old.d, amount: 140, reference: 'OD' }, admin);
  assert.strictEqual(ok('admin.orders.get', { orderId: old.d }, admin).paymentStatus, 'CHARGED');
  assert.strictEqual(ok('shop.home', {}, cust.d).creditBalance, 140);
});

test('sale opened by hand: emails go out; a customer with credit sees it; switched off – nothing is sent', () => {
  const s3 = ok('admin.sales.create', { name: 'מכירה שלישית', openAt: '2026-12-30T08:00', closeAt: '2027-01-02T20:00', orderFee: 15 }, admin).id;
  ok('admin.sales.openNow', { saleId: s3 }, admin);
  const m = rows('EmailQueue').filter((r) => r.type === 'SALE_OPENED' && /מכירה שלישית/.test(r.subject));
  assert.strictEqual(m.length, 4);
  const d = m.find((r) => r.to === 'd@example.test');
  assert.ok(/יש לזכותך/.test(d.html) && /140/.test(d.html), 'credit shown');
  ok('admin.settings.save', { settings: {}, toggles: { SALE_OPENED: false } }, admin);
  const s4 = ok('admin.sales.create', { name: 'מכירה רביעית', openAt: '2027-01-05T08:00', closeAt: '2027-01-08T20:00', orderFee: 15 }, admin).id;
  ok('admin.sales.openNow', { saleId: s4 }, admin);
  assert.strictEqual(rows('EmailQueue').filter((r) => /מכירה רביעית/.test(r.subject)).length, 0);
});

if (!CF) test('daily quota reserve: sale-opened emails leave the last 40 of the day for confirmations and payment links', () => {
  ok('admin.settings.save', { settings: {}, toggles: { SALE_OPENED: true } }, admin);
  const s5 = ok('admin.sales.create', { name: 'מכירה חמישית', openAt: '2027-01-10T08:00', closeAt: '2027-01-12T20:00', orderFee: 15 }, admin).id;
  ok('admin.sales.openNow', { saleId: s5 }, admin);
  const bulk = () => rows('EmailQueue').filter((r) => r.type === 'SALE_OPENED');
  const sentBefore = bulk().filter((r) => r.status === 'SENT').length, pendingBefore = bulk().filter((r) => r.status === 'PENDING').length;
  assert.ok(pendingBefore >= 4);
  g.__store.mailQuota = 42;
  tick();
  assert.strictEqual(bulk().filter((r) => r.status === 'SENT').length - sentBefore, 2, 'only down to the reserve');
  assert.strictEqual(bulk().filter((r) => r.status === 'PENDING').length, pendingBefore - 2, 'the rest wait in the queue');
  g.__store.mailQuota = 100;
  for (let i = 0; i < 3; i++) tick();
  assert.strictEqual(bulk().filter((r) => r.status === 'PENDING').length, 0, 'sent when the quota renews');
});

console.log(results.join('\n'));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
